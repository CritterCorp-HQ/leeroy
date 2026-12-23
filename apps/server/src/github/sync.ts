/**
 * Syncing one repository connection (docs/domain/github.md, ADR 0112): job kind `github.sync`,
 * enqueued every five minutes by {@link scheduleGitHubSyncs}. A run is safe to repeat: the link
 * between issue and work item is unique and is written in the same transaction as the work item.
 */
import { createHash } from "node:crypto";
import {
  GITHUB_SYNC_INTERVAL_MS,
  type GitHubErrorCode,
  githubDescription,
  githubTitle,
  type IssueState,
  issueStateOfGitHub,
  issueStateOfGroup,
  issueUrl,
  MAX_COMMENT_LENGTH,
  parseClassifyOptions,
  reconcileIssueState,
  type StatusGroup,
  shortenGitHubText,
} from "@leeroy/core";
import { and, asc, eq, inArray, isNull, lte, notExists, or, sql } from "drizzle-orm";
import type { Logger } from "pino";
import { githubActor } from "../activity/actor.ts";
import {
  recordArchived,
  recordCreated,
  recordSystemComment,
  trackChanges,
} from "../activity/record.ts";
import type { Database } from "../db/client.ts";
import {
  areas,
  comments,
  githubAccesses,
  githubComments,
  githubConnections,
  githubIssues,
  jobs,
  statuses,
  subAreas,
  workItems,
} from "../db/schema.ts";
import {
  createGitHubClient,
  type GitHubClient,
  type GitHubComment,
  GitHubError,
  type GitHubIssue,
  isBot,
  isPullRequest,
  loginOf,
} from "../integrations/github/client.ts";
import { imagesAsLinks } from "../integrations/github/markdown.ts";
import { enqueueJob } from "../jobs/queue.ts";
import type { JobHandler } from "../jobs/worker.ts";
import type { SecretBox } from "../lib/secret-box.ts";
import { findType, isAllowedInArea, loadConfig } from "../types/config.ts";
import { GITHUB_EVALUATE_JOB } from "./evaluation.ts";

export const GITHUB_SYNC_JOB = "github.sync";

/** Closed, linked issues asked for one by one per run, to notice deletions and transfers. */
const CLOSED_CHECKS_PER_RUN = 5;
/** Asked again for changes a little earlier than the last run began: clocks differ. */
const OVERLAP_MS = 10 * 60_000;

export type Connection = typeof githubConnections.$inferSelect;
export type IssueLink = typeof githubIssues.$inferSelect;

/**
 * Enqueues a sync for every connection that is due: not paused, its area and sub-area not
 * archived, its token not waiting for GitHub's rate limit, and no sync of it already queued.
 */
export async function scheduleGitHubSyncs(db: Database, now: Date) {
  await db.transaction(async (tx) => {
    const due = await tx
      .select({ id: githubConnections.id, workspaceId: githubConnections.workspaceId })
      .from(githubConnections)
      .innerJoin(areas, eq(areas.id, githubConnections.areaId))
      .innerJoin(githubAccesses, eq(githubAccesses.id, githubConnections.accessId))
      .leftJoin(subAreas, eq(subAreas.id, githubConnections.subAreaId))
      .where(
        and(
          eq(githubConnections.paused, false),
          lte(githubConnections.nextSyncAt, now),
          isNull(areas.archivedAt),
          isNull(subAreas.archivedAt),
          or(isNull(githubAccesses.waitUntil), lte(githubAccesses.waitUntil, now)),
          notExists(
            tx
              .select({ id: jobs.id })
              .from(jobs)
              .where(
                and(
                  eq(jobs.kind, GITHUB_SYNC_JOB),
                  inArray(jobs.status, ["pending", "running"]),
                  sql`${jobs.payload}->>'connectionId' = ${githubConnections.id}::text`,
                ),
              ),
          ),
        ),
      )
      .for("update", { of: githubConnections, skipLocked: true });
    for (const connection of due) {
      await enqueueJob(tx as unknown as Database, {
        workspaceId: connection.workspaceId,
        kind: GITHUB_SYNC_JOB,
        payload: { connectionId: connection.id },
        runAfter: now,
      });
      await tx
        .update(githubConnections)
        .set({ nextSyncAt: new Date(now.getTime() + GITHUB_SYNC_INTERVAL_MS) })
        .where(eq(githubConnections.id, connection.id));
    }
  });
}

/** A failure the owner can fix in the connection or the workspace's configuration. */
class ConfigurationFailure extends Error {}

const contentHash = (issue: GitHubIssue) =>
  createHash("sha256")
    .update(`${issue.title}\0${issue.body ?? ""}`)
    .digest("hex");

/** The text of an issue as it becomes the description. */
const description = (repository: string, issue: GitHubIssue) =>
  githubDescription(imagesAsLinks(issue.body ?? ""), issueUrl(repository, issue.number));

/**
 * The link and the new work item in one transaction: an issue becomes a work item once, also
 * when a run dies halfway or two processes meet.
 */
async function importIssue(db: Database, connection: Connection, issue: GitHubIssue, now: Date) {
  const config = await loadConfig(db, connection.workspaceId);
  const type = findType(config, connection.typeId);
  const status = type?.statuses.find((s) => s.id === connection.statusId);
  if (!type || !status || !isAllowedInArea(config, connection.areaId, type.id))
    throw new ConfigurationFailure("The type or status is not allowed in the area any more.");

  // Evaluated after the import, in a job of its own: a slow or failing AI delays no sync.
  const evaluate =
    connection.aiDuplicateMode !== null ||
    Object.values(parseClassifyOptions(connection.aiClassify)).some(Boolean);
  await db.transaction(async (tx) => {
    const [link] = await tx
      .insert(githubIssues)
      .values({
        workspaceId: connection.workspaceId,
        repoId: connection.repoId,
        number: issue.number,
        repository: connection.repository,
        authorLogin: loginOf(issue.user),
        // Open until the work item has followed: an issue closed before its import moves it.
        state: "open",
        commentsPending: (issue.comments ?? 0) > 0,
        aiPending: evaluate,
        contentHash: contentHash(issue),
        checkedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: githubIssues.id });
    if (!link) return;
    const [counter] = await tx
      .update(areas)
      .set({ workItemCounter: sql`${areas.workItemCounter} + 1` })
      .where(eq(areas.id, connection.areaId))
      .returning({ number: areas.workItemCounter });
    if (!counter) throw new ConfigurationFailure("The area is gone.");
    const [item] = await tx
      .insert(workItems)
      .values({
        workspaceId: connection.workspaceId,
        areaId: connection.areaId,
        subAreaId: connection.subAreaId,
        number: counter.number,
        typeId: type.id,
        statusId: status.id,
        title: githubTitle(issue.title),
        description: description(connection.repository, issue),
        createdBy: null,
      })
      .returning({ id: workItems.id });
    if (!item) throw new Error("work item insert returned no row");
    await tx.update(githubIssues).set({ workItemId: item.id }).where(eq(githubIssues.id, link.id));
    await recordCreated(tx, connection.workspaceId, item.id, githubActor(), now);
    if (evaluate)
      await enqueueJob(tx as unknown as Database, {
        workspaceId: connection.workspaceId,
        kind: GITHUB_EVALUATE_JOB,
        payload: { connectionId: connection.id, issueId: link.id },
        runAfter: now,
      });
  });
}

/** What changed on GitHub for an issue that already has its work item. */
async function updateIssue(db: Database, link: IssueLink, issue: GitHubIssue) {
  const hash = contentHash(issue);
  await db.transaction(async (tx) => {
    await tx
      .update(githubIssues)
      .set({ authorLogin: loginOf(issue.user), contentHash: hash })
      .where(eq(githubIssues.id, link.id));
    // Title and text belong to Leeroy: a later edit is only mentioned.
    if (link.workItemId && hash !== link.contentHash)
      await recordSystemComment(
        tx,
        link.workspaceId,
        link.workItemId,
        githubActor(),
        "github.edited",
        { url: issueUrl(link.repository, link.number) },
      );
  });
}

/** The issue was deleted or transferred: the work item stays and is no longer synced. */
async function loseIssue(db: Database, link: IssueLink, reason: "deleted" | "transferred") {
  await db.transaction(async (tx) => {
    await tx.update(githubIssues).set({ gone: reason }).where(eq(githubIssues.id, link.id));
    if (link.workItemId)
      await recordSystemComment(
        tx,
        link.workspaceId,
        link.workItemId,
        githubActor(),
        `github.${reason}`,
        { repository: link.repository, number: link.number },
      );
  });
}

/** The work items of a repository's links, with what decides about their state. */
const linkedItems = (db: Pick<Database, "select">, workspaceId: string, repoId: string) =>
  db
    .select({
      link: githubIssues,
      typeId: workItems.typeId,
      group: statuses.group,
      archivedAt: workItems.archivedAt,
      areaArchivedAt: areas.archivedAt,
    })
    .from(githubIssues)
    .innerJoin(workItems, eq(workItems.id, githubIssues.workItemId))
    .innerJoin(statuses, eq(statuses.id, workItems.statusId))
    .innerJoin(areas, eq(areas.id, workItems.areaId))
    .where(
      and(
        eq(githubIssues.workspaceId, workspaceId),
        eq(githubIssues.repoId, repoId),
        isNull(githubIssues.gone),
      ),
    );

/**
 * The work item follows its issue: closed to the configured status, reopened to the start status
 * (restored if archived). Decided again with the work item locked, so a change made in Leeroy in
 * the meantime wins.
 */
async function moveWorkItem(
  db: Database,
  connection: Connection,
  link: IssueLink,
  to: { issue: IssueState; reason: string | null },
  now: Date,
) {
  const config = await loadConfig(db, connection.workspaceId);
  const workItemId = link.workItemId as string;
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ typeId: workItems.typeId, archivedAt: workItems.archivedAt, group: statuses.group })
      .from(workItems)
      .innerJoin(statuses, eq(statuses.id, workItems.statusId))
      .where(eq(workItems.id, workItemId))
      .for("update", { of: workItems });
    if (!row || issueStateOfGroup(row.group) !== link.syncedItemState) return;
    let synced: IssueState = issueStateOfGroup(row.group);
    const type = findType(config, row.typeId);
    // Only reopening brings an archived work item back; a closed one stays as it is.
    if (type && (!row.archivedAt || to.issue === "open")) {
      const group: StatusGroup | null =
        to.issue === "open" ? null : to.issue === "completed" ? "completed" : "cancelled";
      const configured =
        to.issue === "open"
          ? connection.statusId
          : to.issue === "completed"
            ? connection.completedStatusId
            : connection.cancelledStatusId;
      // The type may have changed: then the first status of the group, or the type's default.
      const status =
        type.statuses.find((s) => s.id === configured) ??
        type.statuses.find((s) => (group ? s.group === group : s.isDefault));
      if (status) {
        if (row.archivedAt) {
          await tx.update(workItems).set({ archivedAt: null }).where(eq(workItems.id, workItemId));
          await recordArchived(
            tx,
            connection.workspaceId,
            workItemId,
            githubActor(),
            "restored",
            now,
          );
        }
        await trackChanges(
          tx,
          connection.workspaceId,
          githubActor(),
          [workItemId],
          () =>
            tx.update(workItems).set({ statusId: status.id }).where(eq(workItems.id, workItemId)),
          { now: new Date(now.getTime() + 1) },
        );
        synced = issueStateOfGroup(status.group);
      }
    }
    await tx
      .update(githubIssues)
      .set({
        state: to.issue === "open" ? "open" : "closed",
        stateReason: to.reason,
        syncedItemState: synced,
      })
      .where(eq(githubIssues.id, link.id));
  });
}

/** Brings issues and work items to the same open or closed state (see `reconcileIssueState`). */
async function syncStates(
  db: Database,
  github: GitHubClient,
  connection: Connection,
  issues: ReadonlyMap<number, GitHubIssue>,
  now: Date,
) {
  for (const row of await linkedItems(db, connection.workspaceId, connection.repoId)) {
    // Read-only in Leeroy: nothing moves until the area is restored.
    if (row.areaArchivedAt) continue;
    const { link } = row;
    const found = issues.get(link.number);
    const state = found?.state ?? (link.state as "open" | "closed");
    const reason = found ? (found.state_reason ?? null) : link.stateReason;
    const item = issueStateOfGroup(row.group);
    const issue = issueStateOfGitHub(state, reason);
    const action = reconcileIssueState({
      synced: link.syncedItemState as IssueState,
      seen: issueStateOfGitHub(link.state as "open" | "closed", link.stateReason),
      item,
      issue,
    });
    if (action === "move_work_item") {
      await moveWorkItem(db, connection, link, { issue, reason }, now);
      continue;
    }
    let next = { state, stateReason: reason, syncedItemState: item };
    if (action === "close_or_reopen_issue") {
      try {
        await github.setIssueState(connection.repository, link.number, item);
      } catch (error) {
        if (!(error instanceof GitHubError) || error.code !== "not_found") throw error;
        await loseIssue(db, link, "deleted");
        continue;
      }
      next = {
        state: item === "open" ? "open" : "closed",
        stateReason: item === "open" ? "reopened" : item,
        syncedItemState: item,
      };
    }
    if (
      next.state !== link.state ||
      next.stateReason !== link.stateReason ||
      next.syncedItemState !== link.syncedItemState
    )
      await db.update(githubIssues).set(next).where(eq(githubIssues.id, link.id));
  }
}

/** A comment of GitHub as a comment of the work item, once. */
async function addComment(db: Database, link: IssueLink, comment: GitHubComment) {
  if (isBot(comment.user)) return;
  const body = shortenGitHubText(
    imagesAsLinks(comment.body ?? "").trim(),
    comment.html_url,
    MAX_COMMENT_LENGTH,
  );
  if (body === "") return;
  await db.transaction(async (tx) => {
    const [first] = await tx
      .insert(githubComments)
      .values({ workspaceId: link.workspaceId, issueId: link.id, githubId: String(comment.id) })
      .onConflictDoNothing()
      .returning({ id: githubComments.githubId });
    if (!first) return;
    await tx.insert(comments).values({
      workspaceId: link.workspaceId,
      workItemId: link.workItemId as string,
      actorKind: "github",
      actorName: loginOf(comment.user),
      body,
      params: { url: comment.html_url },
      createdAt: new Date(comment.created_at),
    });
  });
}

/**
 * New comments of linked issues, and all comments of those still waiting for them. While a work
 * item is read-only (archived, or its area), its issue only notes that comments wait.
 */
async function syncComments(db: Database, github: GitHubClient, connection: Connection) {
  const rows = await linkedItems(db, connection.workspaceId, connection.repoId);
  const readOnly = (row: (typeof rows)[number]) => !!row.archivedAt || !!row.areaArchivedAt;
  const byNumber = new Map(rows.map((row) => [row.link.number, row]));

  const updated = connection.syncedUntil
    ? await github.updatedComments(connection.repository, connection.syncedUntil)
    : [];
  for (const comment of updated) {
    const row = byNumber.get(Number(comment.issue_url.split("/").pop()));
    if (!row || row.link.commentsPending) continue;
    if (!readOnly(row)) await addComment(db, row.link, comment);
    else if (!isBot(comment.user)) {
      await db
        .update(githubIssues)
        .set({ commentsPending: true })
        .where(eq(githubIssues.id, row.link.id));
      row.link.commentsPending = true;
    }
  }

  for (const row of rows) {
    if (!row.link.commentsPending || readOnly(row)) continue;
    for (const comment of await github.comments(connection.repository, row.link.number))
      await addComment(db, row.link, comment);
    await db
      .update(githubIssues)
      .set({ commentsPending: false })
      .where(eq(githubIssues.id, row.link.id));
  }
}

/** One run of a connection; throws `GitHubError` or `ConfigurationFailure`. */
async function syncRepository(
  db: Database,
  github: GitHubClient,
  connection: Connection,
  now: Date,
) {
  // The current name first: a repository may have been renamed since.
  const repository = await github.repository(connection.repository);
  if (repository.id !== connection.repoId)
    throw new GitHubError("not_found", "Another repository now has this name.");
  const name = repository.fullName;
  const renamed = name !== connection.repository;
  if (renamed) {
    await db
      .update(githubConnections)
      .set({ repository: name })
      .where(eq(githubConnections.id, connection.id));
  }
  const current = { ...connection, repository: name };
  const ofRepository = and(
    eq(githubIssues.workspaceId, connection.workspaceId),
    eq(githubIssues.repoId, connection.repoId),
  );
  if (renamed) await db.update(githubIssues).set({ repository: name }).where(ofRepository);
  // Connected (again): the comments of work items that are there already are caught up.
  if (!connection.syncedUntil)
    await db.update(githubIssues).set({ commentsPending: true }).where(ofRepository);

  const open = await github.openIssues(name);
  const updated = connection.syncedUntil
    ? await github.updatedIssues(name, connection.syncedUntil)
    : [];
  const issues = new Map(
    [...open, ...updated]
      .filter((entry) => !isPullRequest(entry))
      .map((entry) => [entry.number, entry]),
  );

  const links = await db.select().from(githubIssues).where(ofRepository);
  const linked = new Map(links.map((link) => [link.number, link]));

  // Linked issues the lists don't show: still there, deleted or transferred?
  const missing = links.filter(
    (link) => !link.gone && link.workItemId && !issues.has(link.number) && link.state === "open",
  );
  const closed = await db
    .select()
    .from(githubIssues)
    .where(and(ofRepository, eq(githubIssues.state, "closed"), isNull(githubIssues.gone)))
    .orderBy(asc(githubIssues.checkedAt))
    .limit(CLOSED_CHECKS_PER_RUN);
  for (const link of [...missing, ...closed.filter((l) => l.workItemId && !issues.has(l.number))]) {
    const found = await github.issue(name, link.number);
    await db.update(githubIssues).set({ checkedAt: now }).where(eq(githubIssues.id, link.id));
    if (found.kind === "gone") await loseIssue(db, link, found.reason);
    else issues.set(link.number, found.issue);
  }

  for (const issue of [...issues.values()].sort((a, b) => a.number - b.number)) {
    const link = linked.get(issue.number);
    if (link) {
      // A deleted work item stays deleted, and nothing happens to a lost issue.
      if (link.workItemId && !link.gone)
        await updateIssue(db, { ...link, repository: name }, issue);
      continue;
    }
    // Closed issues are not imported, except ones opened since the repository was connected.
    const isNew = new Date(issue.created_at) >= connection.createdAt;
    if (isBot(issue.user) || (issue.state === "closed" && !isNew)) continue;
    await importIssue(db, current, issue, now);
  }

  await syncStates(db, github, current, issues, now);
  await syncComments(db, github, current);
}

export interface SyncDeps {
  db: Database;
  secrets: SecretBox;
  fetch: typeof globalThis.fetch;
  log?: Pick<Logger, "warn"> | undefined;
}

/** Syncs a connection and notes on it how that went. */
export async function syncConnection(
  { db, secrets, fetch, log }: SyncDeps,
  connectionId: string,
  now = new Date(),
) {
  const [row] = await db
    .select({
      connection: githubConnections,
      access: githubAccesses,
      areaArchivedAt: areas.archivedAt,
      subAreaArchivedAt: subAreas.archivedAt,
    })
    .from(githubConnections)
    .innerJoin(areas, eq(areas.id, githubConnections.areaId))
    .innerJoin(githubAccesses, eq(githubAccesses.id, githubConnections.accessId))
    .leftJoin(subAreas, eq(subAreas.id, githubConnections.subAreaId))
    .where(eq(githubConnections.id, connectionId));
  if (!row || row.connection.paused || row.areaArchivedAt || row.subAreaArchivedAt) return;
  const { connection, access } = row;
  if (access.waitUntil && access.waitUntil > now) return;

  const note = (code: GitHubErrorCode, message: string) =>
    db
      .update(githubConnections)
      .set({ lastErrorCode: code, lastError: message.slice(0, 500), lastErrorAt: now })
      .where(eq(githubConnections.id, connection.id));

  let token: string;
  try {
    token = secrets.open(access.tokenCipher);
  } catch {
    await note("token_unreadable", "The stored token can't be read any more.");
    return;
  }
  try {
    const github = createGitHubClient({ token, fetch, now: () => now });
    await syncRepository(db, github, connection, now);
    await db
      .update(githubConnections)
      .set({
        syncedUntil: new Date(now.getTime() - OVERLAP_MS),
        lastSyncAt: now,
        lastErrorCode: null,
        lastError: null,
        lastErrorAt: null,
      })
      .where(eq(githubConnections.id, connection.id));
    await db
      .update(githubAccesses)
      .set({ rejectedAt: null, waitUntil: null })
      .where(eq(githubAccesses.id, access.id));
  } catch (error) {
    if (error instanceof GitHubError) {
      await note(error.code, error.message);
      if (error.code === "unauthorized")
        await db
          .update(githubAccesses)
          .set({ rejectedAt: access.rejectedAt ?? now })
          .where(eq(githubAccesses.id, access.id));
      if (error.retryAt)
        await db
          .update(githubAccesses)
          .set({ waitUntil: error.retryAt })
          .where(eq(githubAccesses.id, access.id));
    } else if (error instanceof ConfigurationFailure) {
      await note("configuration", error.message);
    } else {
      log?.warn({ error, connection: connection.id }, "GitHub sync failed");
      await note("internal", error instanceof Error ? error.message : String(error));
    }
  }
}

/** No retries of its own: the next scheduled run is the retry. */
export function githubSyncJobHandler(deps: SyncDeps): JobHandler {
  return {
    concurrency: 2,
    retry: { maxAttempts: 1, baseDelayMs: 0 },
    async run(job) {
      const { connectionId } = job.payload as { connectionId?: string };
      if (connectionId) await syncConnection(deps, connectionId);
    },
  };
}

/**
 * Records the activity of work items (ADR 0108, docs/domain/activity.md). Every code path that
 * changes work items runs its writes inside {@link trackChanges}: the work items it may touch are
 * snapshotted before and after, the difference becomes entries in the same transaction. Nothing
 * records by hand, so a new field or path can't be forgotten in one place only.
 */
import { createHash } from "node:crypto";
import {
  type ActivityField,
  type Change,
  diffSnapshots,
  mergeChange,
  withinMergeWindow,
} from "@leeroy/core";
import { and, desc, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { activityEntries, comments, workItemRelations, workItems } from "../db/schema.ts";
import type { Actor } from "./actor.ts";
import { takeSnapshots } from "./snapshot.ts";

export type Tx = Pick<Database, "select" | "insert" | "update" | "delete">;

export interface TrackOptions {
  /** A consequence of another change, not aimed at the work item (never merged, set apart). */
  cascaded?: boolean;
  /** What caused a cascaded change, where the call site has it for free. */
  cause?: { kind: string; name: string | null };
  now?: Date;
}

const sha256 = (value: unknown) =>
  value === null ? null : createHash("sha256").update(String(value)).digest("hex");

/** The description is never stored: its entries only say it changed (compared by hash). */
const forStorage = (change: Change): Change =>
  change.field === "description"
    ? { ...change, from: sha256(change.from), to: sha256(change.to) }
    : change;

const sameActor = (entry: typeof activityEntries.$inferSelect, actor: Actor) =>
  entry.actorKind === actor.kind &&
  entry.userId === actor.userId &&
  entry.apiTokenId === actor.apiTokenId &&
  entry.identityName === actor.identityName &&
  entry.intakeId === actor.intakeId;

/** Writes one change, merging it into the last entry of the field when that is the same actor's. */
async function writeChange(
  tx: Tx,
  workspaceId: string,
  workItemId: string,
  actor: Actor,
  change: Change,
  options: TrackOptions,
) {
  const now = options.now ?? new Date();
  const stored = forStorage(change);
  const perItem = stored.field === "relation" || stored.field === "child";
  const mergeable =
    !options.cascaded && actor.kind === "member" && (!perItem || stored.refItemId !== null);
  if (mergeable) {
    const [last] = await tx
      .select()
      .from(activityEntries)
      .where(
        and(
          eq(activityEntries.workItemId, workItemId),
          eq(activityEntries.kind, "change"),
          eq(activityEntries.field, stored.field),
          stored.refItemId === null
            ? isNull(activityEntries.refItemId)
            : eq(activityEntries.refItemId, stored.refItemId),
        ),
      )
      .orderBy(desc(activityEntries.createdAt), desc(activityEntries.id))
      .limit(1);
    if (
      last &&
      !last.cascaded &&
      sameActor(last, actor) &&
      withinMergeWindow(last.field as ActivityField, last.touchedAt, now)
    ) {
      const merged = mergeChange(
        {
          field: stored.field,
          refItemId: last.refItemId,
          from: last.fromValue,
          to: last.toValue,
        },
        stored,
      );
      if (merged === null) {
        await tx.delete(activityEntries).where(eq(activityEntries.id, last.id));
      } else {
        await tx
          .update(activityEntries)
          .set({ fromValue: merged.from, toValue: merged.to, touchedAt: now })
          .where(eq(activityEntries.id, last.id));
      }
      return;
    }
  }
  await tx.insert(activityEntries).values({
    workspaceId,
    workItemId,
    kind: "change",
    field: stored.field,
    refItemId: stored.refItemId,
    fromValue: stored.from,
    toValue: stored.to,
    cascaded: options.cascaded ?? false,
    cause: options.cause ?? null,
    actorKind: actor.kind,
    userId: actor.userId,
    apiTokenId: actor.apiTokenId,
    intakeId: actor.intakeId,
    actorName: actor.name,
    apiTokenName: actor.apiTokenName,
    identityName: actor.identityName,
    createdAt: now,
    touchedAt: now,
  });
}

/**
 * Runs `mutate` and records what it changed on the work items `ids`. Ids that are `null`,
 * duplicates or work items that don't exist (afterwards) are skipped; a deleted work item's
 * activity goes with it. Returns what `mutate` returns.
 */
export async function trackChanges<T>(
  tx: Tx,
  workspaceId: string,
  actor: Actor,
  ids: Iterable<string | null | undefined>,
  mutate: () => Promise<T>,
  options: TrackOptions = {},
): Promise<T> {
  const tracking = await beginTracking(tx, workspaceId, actor, ids, options);
  const result = await mutate();
  await tracking.finish();
  return result;
}

/**
 * The two halves of {@link trackChanges} for code that is easier to bracket than to wrap:
 * snapshot now, `finish()` after the writes.
 */
export async function beginTracking(
  tx: Tx,
  workspaceId: string,
  actor: Actor,
  ids: Iterable<string | null | undefined>,
  options: TrackOptions = {},
) {
  const list = [...new Set([...ids].filter((id): id is string => !!id))];
  const before = await takeSnapshots(tx, list);
  return {
    async finish() {
      if (before.size === 0) return;
      const after = await takeSnapshots(tx, [...before.keys()]);
      const changes = [...before].flatMap(([id, was]) => {
        const now = after.get(id);
        return now ? diffSnapshots(was, now).map((change) => ({ id, change })) : [];
      });
      // The other work item may be what was just deleted: the entry keeps its snapshot only.
      const refs = [
        ...new Set(changes.flatMap((c) => (c.change.refItemId ? [c.change.refItemId] : []))),
      ];
      const alive = new Set(
        await itemIdsWhere(tx, refs.length > 0 ? inArray(workItems.id, refs) : sql`false`),
      );
      // One millisecond apart, so the entries of one change keep their order in the stream.
      let tick = (options.now ?? new Date()).getTime();
      for (const { id, change } of changes) {
        const refItemId = change.refItemId && alive.has(change.refItemId) ? change.refItemId : null;
        await writeChange(
          tx,
          workspaceId,
          id,
          actor,
          { ...change, refItemId },
          {
            ...options,
            now: new Date(tick++),
          },
        );
      }
    },
  };
}

/** Ids of the work items matching a condition. */
export async function itemIdsWhere(tx: Pick<Database, "select">, where: SQL | undefined) {
  const rows = await tx.select({ id: workItems.id }).from(workItems).where(where);
  return rows.map((row) => row.id);
}

/** The "created" entry of a new work item; it carries no initial values. */
export async function recordCreated(
  tx: Pick<Database, "insert">,
  workspaceId: string,
  workItemId: string,
  actor: Actor,
  now = new Date(),
) {
  await tx.insert(activityEntries).values({
    workspaceId,
    workItemId,
    kind: "created",
    actorKind: actor.kind,
    userId: actor.userId,
    apiTokenId: actor.apiTokenId,
    intakeId: actor.intakeId,
    actorName: actor.name,
    apiTokenName: actor.apiTokenName,
    identityName: actor.identityName,
    createdAt: now,
    touchedAt: now,
  });
}

/** "Anna archived the work item" / "restored it": no values, the kind says what happened. */
export async function recordArchived(
  tx: Pick<Database, "insert">,
  workspaceId: string,
  workItemId: string,
  actor: Actor,
  kind: "archived" | "restored",
  now = new Date(),
) {
  await tx.insert(activityEntries).values({
    workspaceId,
    workItemId,
    kind,
    actorKind: actor.kind,
    userId: actor.userId,
    apiTokenId: actor.apiTokenId,
    intakeId: actor.intakeId,
    actorName: actor.name,
    apiTokenName: actor.apiTokenName,
    identityName: actor.identityName,
    createdAt: now,
    touchedAt: now,
  });
}

/**
 * The work items that refer to any of `ids` (children and related ones), without `ids`
 * themselves: the ones whose activity a deletion of `ids` has to record.
 */
export async function relatedIds(tx: Pick<Database, "select">, ids: readonly string[]) {
  if (ids.length === 0) return [];
  const list = [...ids];
  const [children, relations] = await Promise.all([
    tx.select({ id: workItems.id }).from(workItems).where(inArray(workItems.parentId, list)),
    tx
      .select({ sourceId: workItemRelations.sourceId, targetId: workItemRelations.targetId })
      .from(workItemRelations)
      .where(
        or(inArray(workItemRelations.sourceId, list), inArray(workItemRelations.targetId, list)),
      ),
  ]);
  const found = new Set([
    ...children.map((c) => c.id),
    ...relations.flatMap((r) => [r.sourceId, r.targetId]),
  ]);
  for (const id of list) found.delete(id);
  return [...found];
}

/**
 * "Anna deleted a comment": the content is gone for good; the entry says only whether it was the
 * deleter's own, someone else's (the author is deliberately not named) or a system comment.
 */
export async function recordCommentDeleted(
  tx: Pick<Database, "insert">,
  workspaceId: string,
  workItemId: string,
  actor: Actor,
  whose: "own" | "other" | "system",
  now = new Date(),
) {
  await tx.insert(activityEntries).values({
    workspaceId,
    workItemId,
    kind: "comment_deleted",
    toValue: { whose },
    actorKind: actor.kind,
    userId: actor.userId,
    apiTokenId: actor.apiTokenId,
    intakeId: actor.intakeId,
    actorName: actor.name,
    apiTokenName: actor.apiTokenName,
    identityName: actor.identityName,
    createdAt: now,
    touchedAt: now,
  });
}

/**
 * A system comment (intake, AI, system; LR-4): a message key with parameters, rendered in the
 * viewer's language. Parameters that are work items are `{ item: { id, identifier, title } }` and
 * become links; other values are shown as written. Only the server writes these.
 */
export async function recordSystemComment(
  tx: Pick<Database, "insert">,
  workspaceId: string,
  workItemId: string,
  actor: Actor,
  messageKey: string,
  params: Record<string, unknown> = {},
) {
  await tx.insert(comments).values({
    workspaceId,
    workItemId,
    actorKind: actor.kind,
    userId: actor.userId,
    apiTokenId: actor.apiTokenId,
    intakeId: actor.intakeId,
    actorName: actor.name,
    apiTokenName: actor.apiTokenName,
    identityName: actor.identityName,
    messageKey,
    params,
  });
}

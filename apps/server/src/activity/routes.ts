/**
 * The timeline of a work item (docs/domain/activity.md, ADR 0108): its activity (and, with
 * comments, the comments), newest first, under `/workspaces/:workspaceId/work-items/:id/timeline`.
 * Everyone who can read the work item reads it. References to work items outside an area-limited
 * token's scope come back without identifier and title (`item: null`), as `blocked`/`blocking`.
 */
import {
  type AreaScope,
  deletesWithoutTrace,
  inScope,
  isEditedMarkerShown,
  normalizeComment,
  workItemIdentifier,
} from "@leeroy/core";
import { type AnyColumn, and, desc, eq, inArray, lt, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { type ApiEnv, type authMiddleware, canSeeAccountPicture } from "../auth/middleware.ts";
import { claimRefusal } from "../auth/tokens.ts";
import type { Database } from "../db/client.ts";
import { activityEntries, areas, comments, users, workItems } from "../db/schema.ts";
import { revalidate } from "../lib/revalidate.ts";
import { areaCondition } from "../lib/scope.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody, queryParams } from "../lib/validate.ts";
import { workItemArchived } from "../work-items/relations.ts";
import { memberActor } from "./actor.ts";
import { identityResolver } from "./identities.ts";
import { recordCommentDeleted } from "./record.ts";

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 100;

const timelineQuery = z.object({
  /** The `nextBefore` of the previous page. */
  before: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
});

const commentBody = z.object({
  body: z
    .string()
    .max(100_000)
    .transform((value, ctx) => {
      const text = normalizeComment(value);
      if (text === null) {
        ctx.addIssue({ code: "custom", message: "comment must be 1–10,000 characters" });
        return z.NEVER;
      }
      return text;
    }),
});

const notFound = { error: "not_found" as const };
const areaArchived = {
  error: "area_archived" as const,
  message: "The area is archived; its comments are read-only.",
};
const notYours = {
  error: "forbidden" as const,
  message: "Only the author edits a comment; only owners delete the comments of others.",
};

/** A cursor is the position of an entry: its time and id. */
export const encodeCursor = (createdAt: Date, id: string) => `${createdAt.toISOString()}_${id}`;
export function decodeCursor(cursor: string): { createdAt: Date; id: string } | null {
  const [time, id] = cursor.split("_");
  const createdAt = new Date(time ?? "");
  if (!id || !isUuid(id) || Number.isNaN(createdAt.getTime())) return null;
  return { createdAt, id };
}

/** A work item a value refers to: current identifier and title, or the snapshot if it is gone. */
export interface ResolvedItem {
  id: string;
  identifier: string;
  title: string;
  deleted: boolean;
}
interface Snapshot {
  id: string;
  identifier: string;
  title: string;
}

/** Resolves snapshots of work items against the current ones, honouring the token's scope. */
export async function itemResolver(
  db: Pick<Database, "select">,
  workspaceId: string,
  scope: AreaScope,
  snapshots: readonly Snapshot[],
) {
  const ids = [...new Set(snapshots.map((s) => s.id))];
  const rows =
    ids.length === 0
      ? []
      : await db
          .select({
            id: workItems.id,
            title: workItems.title,
            number: workItems.number,
            areaKey: areas.key,
            areaId: workItems.areaId,
          })
          .from(workItems)
          .innerJoin(areas, eq(areas.id, workItems.areaId))
          .where(and(eq(workItems.workspaceId, workspaceId), inArray(workItems.id, ids)));
  const current = new Map(rows.map((row) => [row.id, row]));
  return (snapshot: Snapshot): ResolvedItem | null => {
    const row = current.get(snapshot.id);
    if (!row) return { ...snapshot, deleted: true };
    if (!inScope(scope, row.areaId)) return null;
    return {
      id: row.id,
      identifier: workItemIdentifier(row.areaKey, row.number),
      title: row.title,
      deleted: false,
    };
  };
}

type Entry = typeof activityEntries.$inferSelect;

const isSnapshot = (value: unknown): value is Snapshot =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Snapshot).id === "string" &&
  typeof (value as Snapshot).identifier === "string";

/** The item snapshots an entry's values carry (`parent`, `child`, `relation`). */
function snapshotsOf(entry: Entry): Snapshot[] {
  const found: Snapshot[] = [];
  for (const value of [entry.fromValue, entry.toValue]) {
    if (entry.field === "parent" || entry.field === "child") {
      if (isSnapshot(value)) found.push(value);
    } else if (entry.field === "relation") {
      const item = (value as { item?: unknown } | null)?.item;
      if (isSnapshot(item)) found.push(item);
    }
  }
  return found;
}

/** The API shape of the actor of an entry or comment. */
export const presentActor = (entry: {
  actorKind: string;
  userId: string | null;
  apiTokenName: string | null;
  apiTokenId: string | null;
  intakeId: string | null;
  actorName: string;
}) => ({
  kind: entry.actorKind,
  name: entry.actorName,
  userId: entry.userId,
  viaToken: entry.apiTokenName ?? (entry.apiTokenId ? "" : null),
  intakeId: entry.intakeId,
});

async function actorImages(
  db: Pick<Database, "select">,
  entries: readonly {
    userId: string | null;
    apiTokenId: string | null;
    identityName: string | null;
  }[],
  viewerId: string | undefined,
) {
  const ids = [...new Set(entries.flatMap(({ userId }) => (userId ? [userId] : [])))];
  const rows =
    viewerId && ids.length
      ? await db
          .select({ id: users.id, image: users.image })
          .from(users)
          .where(and(inArray(users.id, ids), canSeeAccountPicture(db, users.id, viewerId)))
      : [];
  const images = new Map(rows.map(({ id, image }) => [id, image]));
  const identityOf = await identityResolver(db, entries, viewerId !== undefined);
  return (entry: Parameters<typeof presentActor>[0] & { identityName: string | null }) => {
    const image = entry.userId ? images.get(entry.userId) : undefined;
    return { ...presentActor(entry), identity: identityOf(entry), ...(image && { image }) };
  };
}

export async function presentEntries(
  db: Pick<Database, "select">,
  workspaceId: string,
  scope: AreaScope,
  entries: Entry[],
  viewerId?: string,
) {
  const [resolve, actor] = await Promise.all([
    itemResolver(db, workspaceId, scope, entries.flatMap(snapshotsOf)),
    actorImages(db, entries, viewerId),
  ]);
  const value = (entry: Entry, raw: unknown) => {
    if (raw === null || raw === undefined) return null;
    if (entry.field === "parent" || entry.field === "child")
      return { item: isSnapshot(raw) ? resolve(raw) : null };
    if (entry.field === "relation") {
      const relation = raw as { view: string; item: unknown };
      return {
        view: relation.view,
        item: isSnapshot(relation.item) ? resolve(relation.item) : null,
      };
    }
    // A milestone of an area outside the token's scope isn't named.
    if (entry.field === "milestone")
      return inScope(scope, (raw as { areaId: string }).areaId) ? raw : null;
    return raw;
  };
  return entries.map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    at: entry.createdAt.toISOString(),
    actor: actor(entry),
    cascaded: entry.cascaded,
    ...(entry.cause && { cause: entry.cause }),
    ...(entry.kind === "comment_deleted" && { to: entry.toValue }),
    ...(entry.field && {
      field: entry.field,
      from: value(entry, entry.fromValue),
      to: value(entry, entry.toValue),
    }),
  }));
}

type CommentRow = typeof comments.$inferSelect;

/**
 * The API shape of comments; items in system comments' parameters are resolved like entries'.
 * API tokens don't get the e-mail address a system comment quotes (intake repeat report, LR-41).
 */
export async function presentComments(
  db: Pick<Database, "select">,
  workspaceId: string,
  scope: AreaScope,
  userId: string,
  rows: CommentRow[],
  viewerId?: string,
  forToken = false,
) {
  const snapshotsOfParams = (row: CommentRow) =>
    Object.values(row.params ?? {}).flatMap((value) => {
      const item = (value as { item?: unknown } | null)?.item;
      return isSnapshot(item) ? [item] : [];
    });
  const [resolve, actor] = await Promise.all([
    itemResolver(db, workspaceId, scope, rows.flatMap(snapshotsOfParams)),
    actorImages(db, rows, viewerId),
  ]);
  return rows.map((row) => ({
    id: row.id,
    kind: "comment" as const,
    at: row.createdAt.toISOString(),
    actor: actor(row),
    mine: row.userId === userId,
    edited: isEditedMarkerShown(row.createdAt, row.editedAt),
    ...(row.editedAt && { editedAt: row.editedAt.toISOString() }),
    ...(row.messageKey === null
      ? {
          body: row.body ?? "",
          // Where a comment from GitHub was written.
          ...(typeof row.params?.url === "string" && { sourceUrl: row.params.url }),
        }
      : {
          system: {
            key: row.messageKey,
            params: Object.fromEntries(
              Object.entries(row.params ?? {}).map(([name, value]) => {
                const item = (value as { item?: unknown } | null)?.item;
                if (forToken && name === "email") return [name, ""];
                return [name, isSnapshot(item) ? { item: resolve(item) } : value];
              }),
            ),
          },
        }),
  }));
}

export function activityRoutes({
  db,
  mw: { requireUser, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  /** A work item the request can reach, with whether its area is archived. */
  const findItem = async (workspaceId: string, itemId: string, scope: AreaScope) => {
    if (!isUuid(itemId)) return null;
    const [row] = await db
      .select({
        id: workItems.id,
        areaArchivedAt: areas.archivedAt,
        archivedAt: workItems.archivedAt,
      })
      .from(workItems)
      .innerJoin(areas, eq(areas.id, workItems.areaId))
      .where(
        and(
          eq(workItems.workspaceId, workspaceId),
          eq(workItems.id, itemId),
          areaCondition(workItems.areaId, scope),
        ),
      );
    return row ?? null;
  };

  /** A comment of a work item the request can reach. */
  const findComment = async (workspaceId: string, commentId: string, scope: AreaScope) => {
    if (!isUuid(commentId)) return null;
    const [row] = await db
      .select({
        comment: comments,
        areaArchivedAt: areas.archivedAt,
        archivedAt: workItems.archivedAt,
      })
      .from(comments)
      .innerJoin(workItems, eq(workItems.id, comments.workItemId))
      .innerJoin(areas, eq(areas.id, workItems.areaId))
      .where(
        and(
          eq(comments.workspaceId, workspaceId),
          eq(comments.id, commentId),
          areaCondition(workItems.areaId, scope),
        ),
      );
    return row ?? null;
  };

  return new Hono<ApiEnv>()
    .use("*", requireUser)
    .get(
      "/:workspaceId/work-items/:workItemId/timeline",
      requireWorkspaceRole("viewer", "work_items:read"),
      revalidate,
      queryParams(timelineQuery),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const scope = c.get("areaScope");
        const item = await findItem(workspaceId, c.req.param("workItemId"), scope);
        if (!item) return c.json(notFound, 404);
        const { before, limit } = c.req.valid("query");
        const cursor = before ? decodeCursor(before) : null;
        if (before && !cursor)
          return c.json({ error: "invalid_request" as const, message: "Unknown cursor." }, 400);
        const after = (createdAt: AnyColumn, id: AnyColumn) =>
          cursor
            ? or(
                lt(createdAt, cursor.createdAt),
                and(eq(createdAt, cursor.createdAt), lt(id, cursor.id)),
              )
            : undefined;

        const [entryRows, commentRows] = await Promise.all([
          db
            .select()
            .from(activityEntries)
            .where(
              and(
                eq(activityEntries.workItemId, item.id),
                after(activityEntries.createdAt, activityEntries.id),
              ),
            )
            .orderBy(desc(activityEntries.createdAt), desc(activityEntries.id))
            .limit(limit + 1),
          db
            .select()
            .from(comments)
            .where(and(eq(comments.workItemId, item.id), after(comments.createdAt, comments.id)))
            .orderBy(desc(comments.createdAt), desc(comments.id))
            .limit(limit + 1),
        ]);
        // Entries and comments in one stream; the next page starts after the last one shown.
        const merged = [
          ...entryRows.map((row) => ({ at: row.createdAt, id: row.id, entry: row })),
          ...commentRows.map((row) => ({ at: row.createdAt, id: row.id, comment: row })),
        ].sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : -1));
        const page = merged.slice(0, limit);
        const last = page.at(-1);
        const [entries, presentedComments] = await Promise.all([
          presentEntries(
            db,
            workspaceId,
            scope,
            page.flatMap((p) => ("entry" in p ? [p.entry] : [])),
            c.get("token") ? undefined : c.get("user").id,
          ),
          presentComments(
            db,
            workspaceId,
            scope,
            c.get("user").id,
            page.flatMap((p) => ("comment" in p ? [p.comment] : [])),
            c.get("token") ? undefined : c.get("user").id,
            c.get("token") !== undefined,
          ),
        ]);
        const byId = new Map<string, unknown>(
          [...entries, ...presentedComments].map((e) => [e.id, e]),
        );
        return c.json({
          entries: page.map((p) => byId.get(p.id)) as (
            | (typeof entries)[number]
            | (typeof presentedComments)[number]
          )[],
          nextBefore: merged.length > limit && last ? encodeCursor(last.at, last.id) : null,
        });
      },
    )
    .post(
      "/:workspaceId/work-items/:workItemId/comments",
      requireWorkspaceRole("editor", "work_items:write"),
      jsonBody(commentBody),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const scope = c.get("areaScope");
        const item = await findItem(workspaceId, c.req.param("workItemId"), scope);
        if (!item) return c.json(notFound, 404);
        if (item.areaArchivedAt) return c.json(areaArchived, 409);
        if (item.archivedAt) return c.json(workItemArchived, 409);
        const actor = await memberActor(db, c.get("user"), c.get("token"));
        const [created] = await db
          .insert(comments)
          .values({
            workspaceId,
            workItemId: item.id,
            actorKind: actor.kind,
            userId: actor.userId,
            apiTokenId: actor.apiTokenId,
            actorName: actor.name,
            apiTokenName: actor.apiTokenName,
            identityName: actor.identityName,
            body: c.req.valid("json").body,
          })
          .returning();
        if (!created) throw new Error("comment insert returned no row");
        const [shaped] = await presentComments(
          db,
          workspaceId,
          scope,
          c.get("user").id,
          [created],
          c.get("token") ? undefined : c.get("user").id,
        );
        return c.json(shaped, 201);
      },
    )
    .patch(
      "/:workspaceId/comments/:commentId",
      requireWorkspaceRole("editor", "work_items:write"),
      jsonBody(commentBody),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const scope = c.get("areaScope");
        const found = await findComment(workspaceId, c.req.param("commentId"), scope);
        if (!found) return c.json(notFound, 404);
        // Only the author edits, and not system comments.
        if (found.comment.messageKey !== null || found.comment.userId !== c.get("user").id)
          return c.json(notYours, 403);
        if (found.areaArchivedAt) return c.json(areaArchived, 409);
        if (found.archivedAt) return c.json(workItemArchived, 409);
        const [updated] = await db
          .update(comments)
          .set({ body: c.req.valid("json").body, editedAt: new Date() })
          .where(eq(comments.id, found.comment.id))
          .returning();
        if (!updated) throw new Error("comment update returned no row");
        const [shaped] = await presentComments(
          db,
          workspaceId,
          scope,
          c.get("user").id,
          [updated],
          c.get("token") ? undefined : c.get("user").id,
        );
        return c.json(shaped);
      },
    )
    .delete(
      "/:workspaceId/comments/:commentId",
      requireWorkspaceRole("editor", "work_items:write"),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const found = await findComment(workspaceId, c.req.param("commentId"), c.get("areaScope"));
        if (!found) return c.json(notFound, 404);
        const { comment } = found;
        const own = comment.userId === c.get("user").id && comment.messageKey === null;
        if (!own) {
          // Others' and system comments: owners only, through a token only with its own claim.
          const grant = c.get("tokenGrant");
          const refused = grant && claimRefusal(grant, "work_items:delete");
          if (refused?.error === "claim_not_allowed" && c.get("role") === "owner")
            return c.json(refused, 403);
          if (c.get("role") !== "owner" || refused) return c.json(notYours, 403);
        }
        // An archived area is read-only; only owners can still delete.
        if (found.areaArchivedAt && c.get("role") !== "owner") return c.json(areaArchived, 409);
        // Likewise an archived work item.
        if (found.archivedAt && c.get("role") !== "owner") return c.json(workItemArchived, 409);
        const actor = await memberActor(db, c.get("user"), c.get("token"));
        const now = new Date();
        await db.transaction(async (tx) => {
          await tx.delete(comments).where(eq(comments.id, comment.id));
          // After the first hour only the fact that it happened stays, not whose or what.
          if (!deletesWithoutTrace(comment.createdAt, now))
            await recordCommentDeleted(
              tx,
              workspaceId,
              comment.workItemId,
              actor,
              comment.messageKey !== null ? "system" : own ? "own" : "other",
              now,
            );
        });
        return c.body(null, 204);
      },
    );
}

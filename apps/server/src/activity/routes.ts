/**
 * The timeline of a work item (docs/domain/activity.md, ADR 0108): its activity (and, with
 * comments, the comments), newest first, under `/workspaces/:workspaceId/work-items/:id/timeline`.
 * Everyone who can read the work item reads it. References to work items outside an area-limited
 * token's scope come back without identifier and title (`item: null`), as `blocked`/`blocking`.
 */
import { type AreaScope, inScope, workItemIdentifier } from "@leeroy/core";
import { and, desc, eq, inArray, lt, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { activityEntries, areas, workItems } from "../db/schema.ts";
import { areaCondition } from "../lib/scope.ts";
import { isUuid } from "../lib/uuid.ts";
import { queryParams } from "../lib/validate.ts";

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 100;

const timelineQuery = z.object({
  /** The `nextBefore` of the previous page. */
  before: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
});

const notFound = { error: "not_found" as const };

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

export async function presentEntries(
  db: Pick<Database, "select">,
  workspaceId: string,
  scope: AreaScope,
  entries: Entry[],
) {
  const resolve = await itemResolver(db, workspaceId, scope, entries.flatMap(snapshotsOf));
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
    return raw;
  };
  return entries.map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    at: entry.createdAt.toISOString(),
    actor: presentActor(entry),
    cascaded: entry.cascaded,
    ...(entry.cause && { cause: entry.cause }),
    ...(entry.field && {
      field: entry.field,
      from: value(entry, entry.fromValue),
      to: value(entry, entry.toValue),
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
  return new Hono<ApiEnv>()
    .use("*", requireUser)
    .get(
      "/:workspaceId/work-items/:workItemId/timeline",
      requireWorkspaceRole("viewer", "work_items:read"),
      queryParams(timelineQuery),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const scope = c.get("areaScope");
        const itemId = c.req.param("workItemId");
        if (!isUuid(itemId)) return c.json(notFound, 404);
        const [item] = await db
          .select({ id: workItems.id })
          .from(workItems)
          .where(
            and(
              eq(workItems.workspaceId, workspaceId),
              eq(workItems.id, itemId),
              areaCondition(workItems.areaId, scope),
            ),
          );
        if (!item) return c.json(notFound, 404);
        const { before, limit } = c.req.valid("query");
        const cursor = before ? decodeCursor(before) : null;
        if (before && !cursor)
          return c.json({ error: "invalid_request" as const, message: "Unknown cursor." }, 400);

        const rows = await db
          .select()
          .from(activityEntries)
          .where(
            and(
              eq(activityEntries.workItemId, itemId),
              cursor
                ? or(
                    lt(activityEntries.createdAt, cursor.createdAt),
                    and(
                      eq(activityEntries.createdAt, cursor.createdAt),
                      lt(activityEntries.id, cursor.id),
                    ),
                  )
                : undefined,
            ),
          )
          .orderBy(desc(activityEntries.createdAt), desc(activityEntries.id))
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return c.json({
          entries: await presentEntries(db, workspaceId, scope, page),
          nextBefore: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
        });
      },
    );
}

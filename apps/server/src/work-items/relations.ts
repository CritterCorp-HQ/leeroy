/**
 * Parents and relations between work items (docs/domain/work-items.md#relations): the derived
 * values (blocked, blocking, progress), the summaries shown next to a work item, and the routes
 * that set relations. The parent itself is set through `PATCH /work-items/:workItemId`.
 */
import {
  type AreaScope,
  canonicalRelation,
  childProgress,
  createsCycle,
  inScope,
  isBlocked,
  isBlocking,
  isDirectedKind,
  parentCreatesCycle,
  RELATION_KINDS,
  type RelationKind,
  type RelationView,
  relationView,
  type StatusGroup,
  workItemIdentifier,
} from "@leeroy/core";
import { and, eq, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { memberActor } from "../activity/actor.ts";
import { trackChanges } from "../activity/record.ts";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { areas, statuses, workItemRelations, workItems } from "../db/schema.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody } from "../lib/validate.ts";

const notFound = { error: "not_found" as const };
const areaArchived = {
  error: "area_archived" as const,
  message: "The area is archived; its relations are read-only.",
};
export const workItemArchived = {
  error: "work_item_archived" as const,
  message: "The work item is archived; restore it first.",
};
const selfRelation = {
  error: "self_relation" as const,
  message: "A work item can't be related to itself.",
};

export interface ItemSummary {
  id: string;
  identifier: string;
  title: string;
  typeId: string;
  statusId: string;
  statusGroup: StatusGroup;
  assigneeId: string | null;
  areaId: string;
  areaArchived: boolean;
  archived: boolean;
}

interface Node extends ItemSummary {
  parentId: string | null;
}

/** All work items of a workspace with their relations: small enough to hold in memory. */
export async function loadGraph(db: Pick<Database, "select">, workspaceId: string) {
  const [rows, relations] = await Promise.all([
    db
      .select({
        id: workItems.id,
        parentId: workItems.parentId,
        number: workItems.number,
        title: workItems.title,
        typeId: workItems.typeId,
        statusId: workItems.statusId,
        statusGroup: statuses.group,
        assigneeId: workItems.assigneeId,
        areaId: workItems.areaId,
        areaKey: areas.key,
        areaArchivedAt: areas.archivedAt,
        archivedAt: workItems.archivedAt,
      })
      .from(workItems)
      .innerJoin(areas, eq(areas.id, workItems.areaId))
      .innerJoin(statuses, eq(statuses.id, workItems.statusId))
      .where(eq(workItems.workspaceId, workspaceId)),
    db
      .select({
        sourceId: workItemRelations.sourceId,
        targetId: workItemRelations.targetId,
        kind: workItemRelations.kind,
      })
      .from(workItemRelations)
      .where(eq(workItemRelations.workspaceId, workspaceId)),
  ]);
  const nodes = new Map<string, Node>();
  for (const row of rows) {
    nodes.set(row.id, {
      id: row.id,
      parentId: row.parentId,
      identifier: workItemIdentifier(row.areaKey, row.number),
      title: row.title,
      typeId: row.typeId,
      statusId: row.statusId,
      statusGroup: row.statusGroup,
      assigneeId: row.assigneeId,
      areaId: row.areaId,
      areaArchived: row.areaArchivedAt !== null,
      archived: row.archivedAt !== null,
    });
  }
  // Indexes, so deriving the values of every work item of a workspace-wide list stays linear.
  const children = new Map<string, Node[]>();
  for (const node of nodes.values()) {
    if (node.parentId) children.set(node.parentId, [...(children.get(node.parentId) ?? []), node]);
  }
  const blockersOf = new Map<string, string[]>();
  const blockedBy = new Map<string, string[]>();
  for (const rel of relations) {
    if (rel.kind !== "blocks") continue;
    blockersOf.set(rel.targetId, [...(blockersOf.get(rel.targetId) ?? []), rel.sourceId]);
    blockedBy.set(rel.sourceId, [...(blockedBy.get(rel.sourceId) ?? []), rel.targetId]);
  }
  return { nodes, relations, children, blockersOf, blockedBy };
}
export type Graph = Awaited<ReturnType<typeof loadGraph>>;

const summary = ({ parentId: _parentId, ...rest }: Node): ItemSummary => rest;

/**
 * The derived values of the list: parent, children progress, blocked and blocking. Parent and
 * children count only work items in `scope`; blocked and blocking come from all relations, without
 * saying which work item blocks (LR-18).
 */
export function derived(graph: Graph, itemId: string, scope: AreaScope = null) {
  const node = graph.nodes.get(itemId);
  const parent = node?.parentId ? graph.nodes.get(node.parentId) : undefined;
  // Archived children are out of sight like everywhere else: they don't count for the progress.
  const children = (graph.children.get(itemId) ?? []).filter(
    (n) => inScope(scope, n.areaId) && !n.archived,
  );
  const progress = childProgress(children.map((c) => c.statusGroup));
  const groupOf = (id: string): StatusGroup => graph.nodes.get(id)?.statusGroup ?? "cancelled";
  const blockers = (graph.blockersOf.get(itemId) ?? []).map(groupOf);
  const blocked = (graph.blockedBy.get(itemId) ?? []).map(groupOf);
  return {
    parentId: parent && inScope(scope, parent.areaId) ? parent.id : null,
    childCount: progress.total,
    childCompletedCount: progress.completed,
    blocked: isBlocked(blockers),
    blocking: node ? isBlocking(node.statusGroup, blocked) : false,
  };
}

/** Parent, children, relations and the open blockers of one work item. */
export function detailExtras(graph: Graph, itemId: string, scope: AreaScope = null) {
  const node = graph.nodes.get(itemId);
  const parent = node?.parentId ? graph.nodes.get(node.parentId) : undefined;
  const children = [...graph.nodes.values()]
    .filter((n) => n.parentId === itemId && inScope(scope, n.areaId))
    .sort((a, b) => a.identifier.localeCompare(b.identifier, undefined, { numeric: true }));
  const relations: { kind: RelationView; item: ItemSummary }[] = [];
  for (const rel of graph.relations) {
    const seen = relationView(rel, itemId);
    const other = seen && graph.nodes.get(seen.otherId);
    if (seen && other && inScope(scope, other.areaId))
      relations.push({ kind: seen.view, item: summary(other) });
  }
  return {
    ...derived(graph, itemId, scope),
    parent: parent && inScope(scope, parent.areaId) ? summary(parent) : null,
    children: children.map(summary),
    relations,
  };
}

const kindBody = z.object({ kind: z.enum(RELATION_KINDS) });

export type ParentCheck =
  | { ok: true }
  | { ok: false; status: 404 | 409 | 422; body: Record<string, unknown> };

/** Whether `parentId` (or none) can become the parent of `itemId`. */
export function checkParent(
  graph: Graph,
  itemId: string,
  parentId: string | null,
  scope: AreaScope = null,
): ParentCheck {
  const item = graph.nodes.get(itemId);
  const current = item?.parentId ? graph.nodes.get(item.parentId) : undefined;
  // An out-of-scope parent doesn't exist for the token: it can't be replaced or detached.
  if (current && !inScope(scope, current.areaId)) return { ok: false, status: 404, body: notFound };
  if (parentId === item?.parentId) return { ok: true };
  if (current?.areaArchived) return { ok: false, status: 409, body: areaArchived };
  if (current?.archived) return { ok: false, status: 409, body: workItemArchived };
  if (parentId === null) return { ok: true };
  if (parentId === itemId)
    return {
      ok: false,
      status: 422,
      body: { error: "self_parent", message: "A work item can't be its own parent." },
    };
  const parent = graph.nodes.get(parentId);
  if (!parent || !inScope(scope, parent.areaId)) return { ok: false, status: 404, body: notFound };
  if (parent.areaArchived) return { ok: false, status: 409, body: areaArchived };
  if (parent.archived) return { ok: false, status: 409, body: workItemArchived };
  const parentOf = new Map([...graph.nodes.values()].map((n) => [n.id, n.parentId]));
  if (parentCreatesCycle(parentOf, itemId, parentId))
    return {
      ok: false,
      status: 409,
      body: {
        error: "cycle",
        message: `${item?.identifier ?? "This work item"} is already an ancestor of ${parent.identifier}.`,
      },
    };
  return { ok: true };
}

export function relationRoutes({
  db,
  mw: { requireUser, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const pair = (a: string, b: string) =>
    or(
      and(eq(workItemRelations.sourceId, a), eq(workItemRelations.targetId, b)),
      and(eq(workItemRelations.sourceId, b), eq(workItemRelations.targetId, a)),
    );

  return new Hono<ApiEnv>()
    .use("*", requireUser)
    .put(
      "/:workspaceId/work-items/:workItemId/relations/:otherWorkItemId",
      requireWorkspaceRole("editor", "work_items:write"),
      jsonBody(kindBody),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const itemId = c.req.param("workItemId");
        const otherId = c.req.param("otherWorkItemId");
        if (!isUuid(itemId) || !isUuid(otherId)) return c.json(notFound, 404);
        if (itemId === otherId) return c.json(selfRelation, 422);
        const { kind } = c.req.valid("json");
        const graph = await loadGraph(db, workspaceId);
        const item = graph.nodes.get(itemId);
        const other = graph.nodes.get(otherId);
        // Both must be in scope: anything else doesn't exist for the caller.
        const scope = c.get("areaScope");
        if (!item || !other || !inScope(scope, item.areaId) || !inScope(scope, other.areaId))
          return c.json(notFound, 404);
        if (item.areaArchived || other.areaArchived) return c.json(areaArchived, 409);
        if (item.archived || other.archived) return c.json(workItemArchived, 409);

        const relation = canonicalRelation(kind, itemId, otherId);
        if (isDirectedKind(kind)) {
          const edges = graph.relations
            .filter(
              (r) =>
                r.kind === kind &&
                !(
                  (r.sourceId === itemId && r.targetId === otherId) ||
                  (r.sourceId === otherId && r.targetId === itemId)
                ),
            )
            .map((r) => [r.sourceId, r.targetId] as const);
          if (createsCycle(edges, relation.sourceId, relation.targetId)) {
            const s = graph.nodes.get(relation.sourceId)?.identifier;
            const t = graph.nodes.get(relation.targetId)?.identifier;
            return c.json(
              {
                error: "cycle" as const,
                message: `${s} and ${t} are already related the other way round (directly or through other work items).`,
              },
              409,
            );
          }
        }
        const actor = await memberActor(db, c.get("user"), c.get("token"));
        await db.transaction((tx) =>
          trackChanges(tx, workspaceId, actor, [itemId, otherId], async () => {
            await tx.delete(workItemRelations).where(pair(itemId, otherId));
            await tx.insert(workItemRelations).values({ workspaceId, ...relation });
          }),
        );
        return c.json(detailExtras(await loadGraph(db, workspaceId), itemId, scope));
      },
    )
    .delete(
      "/:workspaceId/work-items/:workItemId/relations/:otherWorkItemId",
      requireWorkspaceRole("editor", "work_items:write"),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const itemId = c.req.param("workItemId");
        const otherId = c.req.param("otherWorkItemId");
        if (!isUuid(itemId) || !isUuid(otherId)) return c.json(notFound, 404);
        const graph = await loadGraph(db, workspaceId);
        const item = graph.nodes.get(itemId);
        const other = graph.nodes.get(otherId);
        // Both must be in scope: anything else doesn't exist for the caller.
        const scope = c.get("areaScope");
        if (!item || !other || !inScope(scope, item.areaId) || !inScope(scope, other.areaId))
          return c.json(notFound, 404);
        if (item.areaArchived || other.areaArchived) return c.json(areaArchived, 409);
        if (item.archived || other.archived) return c.json(workItemArchived, 409);
        const actor = await memberActor(db, c.get("user"), c.get("token"));
        const deleted = await db.transaction((tx) =>
          trackChanges(tx, workspaceId, actor, [itemId, otherId], () =>
            tx
              .delete(workItemRelations)
              .where(and(eq(workItemRelations.workspaceId, workspaceId), pair(itemId, otherId)))
              .returning({ sourceId: workItemRelations.sourceId }),
          ),
        );
        if (deleted.length === 0) return c.json(notFound, 404);
        return c.body(null, 204);
      },
    );
}

export type { RelationKind };

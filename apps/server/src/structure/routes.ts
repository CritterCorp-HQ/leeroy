/**
 * Areas and sub-areas of a workspace (docs/domain/structure.md, ADR 0102), under
 * `/workspaces/:workspaceId/…`.
 *
 * Roles: viewers read (the archive included) and order for themselves; owners and editors create,
 * edit, archive and restore areas and sub-areas and delete sub-areas; only owners delete an area.
 * Nothing in an archived area changes, except restoring the area and members' own order.
 */
import {
  type AreaScope,
  COLOR_NAMES,
  inScope,
  isSingleEmoji,
  MAX_DESCRIPTION_LENGTH,
  mergeOrder,
  normalizeAreaKey,
  normalizeName,
} from "@leeroy/core";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { memberActor } from "../activity/actor.ts";
import { itemIdsWhere, relatedIds, trackChanges } from "../activity/record.ts";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import {
  areaOrders,
  areas,
  areaTypes,
  subAreaOrders,
  subAreas,
  workItems,
  workItemTypes,
} from "../db/schema.ts";
import { uniqueViolation } from "../lib/db-errors.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody, queryParams } from "../lib/validate.ts";
import { applyAreaTypes, areaTypeFields, hasAreaTypeChange } from "../types/area-types.ts";
import { rememberAreaKey } from "../work-items/identifiers.ts";

const name = z
  .string()
  .max(1000)
  .transform((value, ctx) => {
    const normalized = normalizeName(value);
    if (normalized === null) {
      ctx.addIssue({ code: "custom", message: "name must be 1–80 characters" });
      return z.NEVER;
    }
    return normalized;
  });
const key = z.string().transform((value, ctx) => {
  const normalized = normalizeAreaKey(value);
  if (normalized === null) {
    ctx.addIssue({ code: "custom", message: "key must be 2–5 uppercase letters or digits" });
    return z.NEVER;
  }
  return normalized;
});
const description = z.string().max(MAX_DESCRIPTION_LENGTH);
const emoji = z.string().refine(isSingleEmoji, "must be exactly one emoji");
const color = z.enum(COLOR_NAMES);

const createArea = z.object({
  name,
  key,
  description: description.optional(),
  emoji: emoji.nullish(),
  color: color.nullish(),
});
const patchArea = z.object({
  name: name.optional(),
  key: key.optional(),
  description: description.optional(),
  emoji: emoji.nullable().optional(),
  color: color.nullable().optional(),
  archived: z.boolean().optional(),
  ...areaTypeFields,
});
const createSubArea = z.object({ name, description: description.optional() });
const patchSubArea = z.object({
  name: name.optional(),
  description: description.optional(),
  archived: z.boolean().optional(),
});
const idList = z.object({ ids: z.array(z.string()).max(1000) });
const listQuery = z.object({ archived: z.enum(["true", "false"]).optional() });

const notFound = { error: "not_found" as const };
const areaArchived = {
  error: "area_archived" as const,
  message: "The area is archived; restore it first.",
};

/** 409 for the unique index a write ran into. */
const conflictFor = (index: string | null) =>
  index === "areas_workspace_key"
    ? {
        error: "key_taken" as const,
        message: "Another area in this workspace already uses this key.",
      }
    : {
        error: "name_taken" as const,
        message: "An entry with this name already exists here.",
      };

export function structureRoutes({
  db,
  mw: { requireUser, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const areaFields = {
    id: areas.id,
    name: areas.name,
    key: areas.key,
    description: areas.description,
    emoji: areas.emoji,
    color: areas.color,
    defaultTypeId: areas.defaultTypeId,
    archivedAt: areas.archivedAt,
    createdAt: areas.createdAt,
  };
  const subAreaFields = {
    id: subAreas.id,
    areaId: subAreas.areaId,
    name: subAreas.name,
    description: subAreas.description,
    archivedAt: subAreas.archivedAt,
    createdAt: subAreas.createdAt,
  };

  /** An area of the workspace; with a `scope`, one outside of it doesn't exist. */
  const findArea = async (workspaceId: string, areaId: string, scope: AreaScope = null) => {
    if (!isUuid(areaId) || !inScope(scope, areaId)) return null;
    const [row] = await db
      .select(areaFields)
      .from(areas)
      .where(and(eq(areas.workspaceId, workspaceId), eq(areas.id, areaId)));
    return row ?? null;
  };
  const findSubArea = async (areaId: string, subAreaId: string) => {
    if (!isUuid(subAreaId)) return null;
    const [row] = await db
      .select(subAreaFields)
      .from(subAreas)
      .where(and(eq(subAreas.areaId, areaId), eq(subAreas.id, subAreaId)));
    return row ?? null;
  };

  /** The types each area allows, with the area's weight scale override (`null` = as the type). */
  const allowedTypesByArea = async (workspaceId: string) => {
    const rows = await db
      .select({
        areaId: areaTypes.areaId,
        typeId: areaTypes.typeId,
        weightScaleId: areaTypes.weightScaleId,
      })
      .from(areaTypes)
      .innerJoin(workItemTypes, eq(workItemTypes.id, areaTypes.typeId))
      .where(eq(areaTypes.workspaceId, workspaceId))
      .orderBy(asc(workItemTypes.position));
    const grouped = new Map<string, { typeId: string; weightScaleId: string | null }[]>();
    for (const { areaId, ...row } of rows)
      grouped.set(areaId, [...(grouped.get(areaId) ?? []), row]);
    return grouped;
  };

  /** Work items per area, or per sub-area: those shown, and the archived ones (not counted in `n`). */
  const itemCounts = async (workspaceId: string, by: "area" | "subArea") => {
    const column = by === "area" ? workItems.areaId : workItems.subAreaId;
    const rows = await db
      .select({
        id: column,
        n: sql<number>`(count(*) filter (where ${workItems.archivedAt} is null))::int`,
        archived: sql<number>`(count(*) filter (where ${workItems.archivedAt} is not null))::int`,
      })
      .from(workItems)
      .where(and(eq(workItems.workspaceId, workspaceId), isNotNull(column)))
      .groupBy(column);
    return new Map(rows.map((row) => [row.id, { n: row.n, archived: row.archived }]));
  };
  const countsOf = (counts: Map<string | null, { n: number; archived: number }>, id: string) => ({
    workItemCount: counts.get(id)?.n ?? 0,
    archivedWorkItemCount: counts.get(id)?.archived ?? 0,
  });

  /** The caller's sub-areas of the workspace in their order, grouped by area. */
  const subAreasByArea = async (workspaceId: string, userId: string, areaId?: string) => {
    const where = areaId
      ? and(eq(subAreas.workspaceId, workspaceId), eq(subAreas.areaId, areaId))
      : eq(subAreas.workspaceId, workspaceId);
    const [rows, order, counts] = await Promise.all([
      db
        .select(subAreaFields)
        .from(subAreas)
        .where(where)
        .orderBy(asc(subAreas.createdAt), asc(subAreas.id)),
      db
        .select({ id: subAreaOrders.subAreaId })
        .from(subAreaOrders)
        .where(and(eq(subAreaOrders.workspaceId, workspaceId), eq(subAreaOrders.userId, userId)))
        .orderBy(asc(subAreaOrders.position)),
      itemCounts(workspaceId, "subArea"),
    ]);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered = mergeOrder(
      rows.map((row) => row.id),
      order.map((o) => o.id),
    );
    const grouped = new Map<string, ((typeof rows)[number] & ReturnType<typeof countsOf>)[]>();
    for (const id of ordered) {
      const row = byId.get(id);
      if (!row) continue;
      const list = grouped.get(row.areaId) ?? [];
      list.push({ ...row, ...countsOf(counts, id) });
      grouped.set(row.areaId, list);
    }
    return grouped;
  };

  return (
    new Hono<ApiEnv>()
      .use("*", requireUser)

      // --- Areas -----------------------------------------------------------------
      .get(
        "/:workspaceId/areas",
        requireWorkspaceRole("viewer", "structure:read"),
        queryParams(listQuery),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const userId = c.get("user").id;
          const scope = c.get("areaScope");
          const archived = c.req.valid("query").archived === "true";
          const [rows, order, counts, subs, allowed] = await Promise.all([
            db
              .select(areaFields)
              .from(areas)
              .where(
                and(
                  eq(areas.workspaceId, workspaceId),
                  archived ? isNotNull(areas.archivedAt) : isNull(areas.archivedAt),
                ),
              )
              .orderBy(asc(areas.createdAt), asc(areas.id)),
            db
              .select({ id: areaOrders.areaId })
              .from(areaOrders)
              .where(and(eq(areaOrders.workspaceId, workspaceId), eq(areaOrders.userId, userId)))
              .orderBy(asc(areaOrders.position)),
            itemCounts(workspaceId, "area"),
            subAreasByArea(workspaceId, userId),
            allowedTypesByArea(workspaceId),
          ]);
          const byId = new Map(rows.map((row) => [row.id, row]));
          const ordered = mergeOrder(
            rows.map((row) => row.id),
            order.map((o) => o.id),
          );
          return c.json(
            ordered.flatMap((id) => {
              const row = byId.get(id);
              return row && inScope(scope, id)
                ? [
                    {
                      ...row,
                      ...countsOf(counts, id),
                      subAreas: subs.get(id) ?? [],
                      allowedTypes: allowed.get(id) ?? [],
                    },
                  ]
                : [];
            }),
          );
        },
      )
      .post(
        "/:workspaceId/areas",
        requireWorkspaceRole("editor", { claim: "structure:write", wholeWorkspace: true }),
        jsonBody(createArea),
        async (c) => {
          const input = c.req.valid("json");
          const workspaceId = c.get("workspace").id;
          try {
            // A new area allows all types; the first in the workspace order is its default.
            const created = await db.transaction(async (tx) => {
              const types = await tx
                .select({ id: workItemTypes.id })
                .from(workItemTypes)
                .where(eq(workItemTypes.workspaceId, workspaceId))
                .orderBy(asc(workItemTypes.position));
              const [row] = await tx
                .insert(areas)
                .values({
                  workspaceId,
                  name: input.name,
                  key: input.key,
                  description: input.description ?? "",
                  emoji: input.emoji ?? null,
                  color: input.color ?? null,
                  defaultTypeId: types[0]?.id ?? null,
                })
                .returning(areaFields);
              if (!row) throw new Error("area insert returned no row");
              if (types.length > 0)
                await tx
                  .insert(areaTypes)
                  .values(types.map((t) => ({ workspaceId, areaId: row.id, typeId: t.id })));
              return row;
            });
            const allowed = await allowedTypesByArea(workspaceId);
            return c.json(
              {
                ...created,
                workItemCount: 0,
                archivedWorkItemCount: 0,
                subAreas: [],
                allowedTypes: allowed.get(created.id) ?? [],
              },
              201,
            );
          } catch (error) {
            const index = uniqueViolation(error);
            if (index === null) throw error;
            return c.json(conflictFor(index), 409);
          }
        },
      )
      .get(
        "/:workspaceId/areas/:areaId",
        requireWorkspaceRole("viewer", "structure:read"),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const area = await findArea(workspaceId, c.req.param("areaId"), c.get("areaScope"));
          if (!area) return c.json(notFound, 404);
          const [counts, subs, allowed] = await Promise.all([
            itemCounts(workspaceId, "area"),
            subAreasByArea(workspaceId, c.get("user").id, area.id),
            allowedTypesByArea(workspaceId),
          ]);
          return c.json({
            ...area,
            ...countsOf(counts, area.id),
            subAreas: subs.get(area.id) ?? [],
            allowedTypes: allowed.get(area.id) ?? [],
          });
        },
      )
      .patch(
        "/:workspaceId/areas/:areaId",
        requireWorkspaceRole("editor", { claim: "structure:write", wholeWorkspace: true }),
        jsonBody(patchArea),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const area = await findArea(workspaceId, c.req.param("areaId"));
          if (!area) return c.json(notFound, 404);
          const {
            archived,
            allowedTypeIds,
            defaultTypeId,
            typeMigrations,
            weightScaleOverrides,
            stepMapping,
            ...fields
          } = c.req.valid("json");
          // An archived area only comes back through restoring.
          if (area.archivedAt && archived !== false) return c.json(areaArchived, 409);
          const typeInput = {
            allowedTypeIds,
            defaultTypeId,
            typeMigrations,
            weightScaleOverrides,
            stepMapping,
          };
          if (hasAreaTypeChange(typeInput)) {
            const failure = await applyAreaTypes(
              db,
              workspaceId,
              area.id,
              typeInput,
              c.get("role"),
              await memberActor(db, c.get("user"), c.get("token")),
            );
            if (failure) return c.json(failure.body, failure.status);
          }
          try {
            const changes = {
              ...(fields.name !== undefined && { name: fields.name }),
              ...(fields.key !== undefined && { key: fields.key }),
              ...(fields.description !== undefined && { description: fields.description }),
              ...(fields.emoji !== undefined && { emoji: fields.emoji }),
              ...(fields.color !== undefined && { color: fields.color }),
              ...(archived !== undefined && { archivedAt: archived ? new Date() : null }),
            };
            const thisArea = and(eq(areas.workspaceId, workspaceId), eq(areas.id, area.id));
            const [updated] = await db.transaction(async (tx) => {
              if (fields.key !== undefined) {
                // Locked, so two key changes can't both remember the same old one.
                const [before] = await tx
                  .select({ key: areas.key })
                  .from(areas)
                  .where(thisArea)
                  .for("update");
                if (before && before.key !== fields.key)
                  await rememberAreaKey(tx, workspaceId, area.id, before.key);
              }
              return (
                tx
                  .update(areas)
                  // Only types changed: touch `updatedAt` so the statement has something to set.
                  .set(Object.keys(changes).length > 0 ? changes : { updatedAt: new Date() })
                  .where(thisArea)
                  .returning(areaFields)
              );
            });
            const allowed = await allowedTypesByArea(workspaceId);
            return c.json({ ...updated, allowedTypes: allowed.get(area.id) ?? [] });
          } catch (error) {
            const index = uniqueViolation(error);
            if (index === null) throw error;
            return c.json(conflictFor(index), 409);
          }
        },
      )
      // Permanent: takes the sub-areas and all work items of the area with it.
      .delete(
        "/:workspaceId/areas/:areaId",
        requireWorkspaceRole("owner", { claim: "structure:write", wholeWorkspace: true }),
        async (c) => {
          const areaId = c.req.param("areaId");
          if (!isUuid(areaId)) return c.json(notFound, 404);
          const workspaceId = c.get("workspace").id;
          const actor = await memberActor(db, c.get("user"), c.get("token"));
          const deleted = await db.transaction(async (tx) => {
            // Work items elsewhere lose parents and relations that were in this area.
            const inArea = await itemIdsWhere(tx, eq(workItems.areaId, areaId));
            const outside = await relatedIds(tx, inArea);
            return trackChanges(
              tx,
              workspaceId,
              actor,
              outside,
              () =>
                tx
                  .delete(areas)
                  .where(and(eq(areas.workspaceId, workspaceId), eq(areas.id, areaId)))
                  .returning({ id: areas.id }),
              { cascaded: true, cause: { kind: "area_deleted", name: null } },
            );
          });
          if (deleted.length === 0) return c.json(notFound, 404);
          return c.body(null, 204);
        },
      )

      // --- Sub-areas -------------------------------------------------------------
      .get(
        "/:workspaceId/areas/:areaId/sub-areas",
        requireWorkspaceRole("viewer", "structure:read"),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const area = await findArea(workspaceId, c.req.param("areaId"), c.get("areaScope"));
          if (!area) return c.json(notFound, 404);
          const subs = await subAreasByArea(workspaceId, c.get("user").id, area.id);
          return c.json(subs.get(area.id) ?? []);
        },
      )
      .post(
        "/:workspaceId/areas/:areaId/sub-areas",
        requireWorkspaceRole("editor", "structure:write"),
        jsonBody(createSubArea),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const area = await findArea(workspaceId, c.req.param("areaId"), c.get("areaScope"));
          if (!area) return c.json(notFound, 404);
          if (area.archivedAt) return c.json(areaArchived, 409);
          const input = c.req.valid("json");
          try {
            const [created] = await db
              .insert(subAreas)
              .values({
                workspaceId,
                areaId: area.id,
                name: input.name,
                description: input.description ?? "",
              })
              .returning(subAreaFields);
            if (!created) throw new Error("sub-area insert returned no row");
            return c.json({ ...created, workItemCount: 0, archivedWorkItemCount: 0 }, 201);
          } catch (error) {
            const index = uniqueViolation(error);
            if (index === null) throw error;
            return c.json(conflictFor(index), 409);
          }
        },
      )
      .patch(
        "/:workspaceId/areas/:areaId/sub-areas/:subAreaId",
        requireWorkspaceRole("editor", "structure:write"),
        jsonBody(patchSubArea),
        async (c) => {
          const area = await findArea(
            c.get("workspace").id,
            c.req.param("areaId"),
            c.get("areaScope"),
          );
          if (!area) return c.json(notFound, 404);
          const subArea = await findSubArea(area.id, c.req.param("subAreaId"));
          if (!subArea) return c.json(notFound, 404);
          if (area.archivedAt) return c.json(areaArchived, 409);
          const { archived, ...fields } = c.req.valid("json");
          try {
            const [updated] = await db
              .update(subAreas)
              .set({
                ...(fields.name !== undefined && { name: fields.name }),
                ...(fields.description !== undefined && { description: fields.description }),
                ...(archived !== undefined && { archivedAt: archived ? new Date() : null }),
              })
              .where(eq(subAreas.id, subArea.id))
              .returning(subAreaFields);
            return c.json(updated);
          } catch (error) {
            const index = uniqueViolation(error);
            if (index === null) throw error;
            return c.json(conflictFor(index), 409);
          }
        },
      )
      // Its work items stay in the area, without a sub-area (`ON DELETE SET NULL`).
      .delete(
        "/:workspaceId/areas/:areaId/sub-areas/:subAreaId",
        requireWorkspaceRole("editor", "structure:write"),
        async (c) => {
          const area = await findArea(
            c.get("workspace").id,
            c.req.param("areaId"),
            c.get("areaScope"),
          );
          if (!area) return c.json(notFound, 404);
          const subArea = await findSubArea(area.id, c.req.param("subAreaId"));
          if (!subArea) return c.json(notFound, 404);
          if (area.archivedAt) return c.json(areaArchived, 409);
          const actor = await memberActor(db, c.get("user"), c.get("token"));
          await db.transaction(async (tx) =>
            trackChanges(
              tx,
              c.get("workspace").id,
              actor,
              await itemIdsWhere(tx, eq(workItems.subAreaId, subArea.id)),
              () => tx.delete(subAreas).where(eq(subAreas.id, subArea.id)),
              { cascaded: true, cause: { kind: "sub_area_deleted", name: subArea.name } },
            ),
          );
          return c.body(null, 204);
        },
      )

      // --- Personal order (every member, viewers included) -----------------------
      .put(
        "/:workspaceId/area-order",
        requireWorkspaceRole("viewer"),
        jsonBody(idList),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const userId = c.get("user").id;
          const { ids } = c.req.valid("json");
          if (new Set(ids).size !== ids.length || !ids.every(isUuid)) {
            return c.json({ error: "invalid_request" as const }, 400);
          }
          const known =
            ids.length === 0
              ? []
              : await db
                  .select({ id: areas.id })
                  .from(areas)
                  .where(and(eq(areas.workspaceId, workspaceId), inArray(areas.id, ids)));
          if (known.length !== ids.length) return c.json({ error: "unknown_id" as const }, 400);
          await db.transaction(async (tx) => {
            await tx
              .delete(areaOrders)
              .where(and(eq(areaOrders.workspaceId, workspaceId), eq(areaOrders.userId, userId)));
            if (ids.length > 0) {
              await tx
                .insert(areaOrders)
                .values(ids.map((areaId, position) => ({ workspaceId, userId, areaId, position })));
            }
          });
          return c.body(null, 204);
        },
      )
      .put(
        "/:workspaceId/areas/:areaId/sub-area-order",
        requireWorkspaceRole("viewer"),
        jsonBody(idList),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const userId = c.get("user").id;
          const area = await findArea(workspaceId, c.req.param("areaId"));
          if (!area) return c.json(notFound, 404);
          const { ids } = c.req.valid("json");
          if (new Set(ids).size !== ids.length || !ids.every(isUuid)) {
            return c.json({ error: "invalid_request" as const }, 400);
          }
          const own = await db
            .select({ id: subAreas.id })
            .from(subAreas)
            .where(eq(subAreas.areaId, area.id));
          const ownIds = new Set(own.map((row) => row.id));
          // Only this area's sub-areas: an id of another area or workspace is refused.
          if (!ids.every((id) => ownIds.has(id)))
            return c.json({ error: "unknown_id" as const }, 400);
          await db.transaction(async (tx) => {
            if (ownIds.size > 0) {
              await tx
                .delete(subAreaOrders)
                .where(
                  and(
                    eq(subAreaOrders.userId, userId),
                    inArray(subAreaOrders.subAreaId, [...ownIds]),
                  ),
                );
            }
            if (ids.length > 0) {
              await tx
                .insert(subAreaOrders)
                .values(
                  ids.map((subAreaId, position) => ({ workspaceId, userId, subAreaId, position })),
                );
            }
          });
          return c.body(null, 204);
        },
      )
  );
}

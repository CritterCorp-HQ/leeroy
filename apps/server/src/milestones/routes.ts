/**
 * Milestones within an area (docs/domain/structure.md, "Milestones", ADR 0112), under
 * `/workspaces/:workspaceId/…`.
 *
 * A milestone belongs to one area or sub-area and never reaches beyond it, so a token limited to
 * areas works with the milestones of its areas. Roles: viewers read; owners and editors create,
 * edit, archive, restore and delete. Milestones of an archived area or sub-area are read-only.
 * Putting a work item into a milestone is a work item edit (`work-items/routes.ts`).
 */
import {
  type AreaScope,
  emptyGroupCounts,
  type GroupCounts,
  inScope,
  isClosedGroup,
  isDateOrderValid,
  MAX_DESCRIPTION_LENGTH,
  milestoneAccepts,
  milestoneCounts,
  normalizeName,
  PROJECT_STATUSES,
  type StatusGroup,
} from "@leeroy/core";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { memberActor } from "../activity/actor.ts";
import { itemIdsWhere, trackChanges } from "../activity/record.ts";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { areas, milestones, statuses, subAreas, workItems } from "../db/schema.ts";
import { uniqueViolation } from "../lib/db-errors.ts";
import { calendarDate } from "../lib/schemas.ts";
import { areaCondition } from "../lib/scope.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody, queryParams } from "../lib/validate.ts";

const id = z.string().refine(isUuid, "not an id");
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
const description = z.string().max(MAX_DESCRIPTION_LENGTH);
const status = z.enum(PROJECT_STATUSES);

const createMilestone = z.object({
  areaId: id,
  subAreaId: id.nullish(),
  name,
  description: description.optional(),
  status: status.optional(),
  startDate: calendarDate.nullish(),
  targetDate: calendarDate.nullish(),
});
// Area and sub-area are fixed: strict, so asking to change them is an error, not silently ignored.
const patchMilestone = z.strictObject({
  name: name.optional(),
  description: description.optional(),
  status: status.optional(),
  startDate: calendarDate.nullable().optional(),
  targetDate: calendarDate.nullable().optional(),
  archived: z.boolean().optional(),
});
const openItemsBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("remove") }),
  z.object({ action: z.literal("move"), targetId: id }),
]);
const listQuery = z.object({
  areaId: id.optional(),
  /** `true`: only archived ones; `all`: both (names are shown for either). */
  archived: z.enum(["true", "false", "all"]).optional(),
});

const notFound = { error: "not_found" as const };
const nameTaken = {
  error: "name_taken" as const,
  message: "A milestone with this name already exists in this area (archived ones included).",
};
const invalidDates = {
  error: "invalid_dates" as const,
  message: "The target date can't be before the start date.",
};
const areaArchived = {
  error: "area_archived" as const,
  message: "The area or sub-area is archived; its milestones are read-only.",
};
const invalid = (field: string) => ({
  error: "invalid_reference" as const,
  field,
  message: "Unknown or not allowed here.",
});

export function milestoneRoutes({
  db,
  mw: { requireUser, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const fields = {
    id: milestones.id,
    areaId: milestones.areaId,
    subAreaId: milestones.subAreaId,
    name: milestones.name,
    description: milestones.description,
    status: milestones.status,
    startDate: milestones.startDate,
    targetDate: milestones.targetDate,
    archivedAt: milestones.archivedAt,
    createdAt: milestones.createdAt,
    areaArchivedAt: areas.archivedAt,
    subAreaArchivedAt: subAreas.archivedAt,
  };
  const select = () =>
    db
      .select(fields)
      .from(milestones)
      .innerJoin(areas, eq(areas.id, milestones.areaId))
      .leftJoin(subAreas, eq(subAreas.id, milestones.subAreaId));

  type Row = Awaited<ReturnType<typeof select>>[number];

  /** A milestone of the workspace; with a `scope`, one of another area doesn't exist. */
  const find = async (workspaceId: string, milestoneId: string, scope: AreaScope) => {
    if (!isUuid(milestoneId)) return null;
    const [row] = await select().where(
      and(
        eq(milestones.workspaceId, workspaceId),
        eq(milestones.id, milestoneId),
        areaCondition(milestones.areaId, scope),
      ),
    );
    return row ?? null;
  };
  const readOnly = (row: Row) => row.areaArchivedAt !== null || row.subAreaArchivedAt !== null;

  /** The milestones with their progress and the number of work items (archived ones too). */
  const present = async (rows: Row[]) => {
    const counted =
      rows.length === 0
        ? []
        : await db
            .select({
              milestoneId: workItems.milestoneId,
              group: statuses.group,
              archived: sql<boolean>`${workItems.archivedAt} is not null`,
              n: sql<number>`count(*)::int`,
            })
            .from(workItems)
            .innerJoin(statuses, eq(statuses.id, workItems.statusId))
            .where(
              inArray(
                workItems.milestoneId,
                rows.map((row) => row.id),
              ),
            )
            .groupBy(workItems.milestoneId, statuses.group, sql`3`);
    return rows.map(({ areaArchivedAt, subAreaArchivedAt, ...row }) => {
      const own = counted.filter((c) => c.milestoneId === row.id);
      const counts: GroupCounts =
        own.length === 0
          ? emptyGroupCounts()
          : milestoneCounts(own.map((c) => ({ ...c, group: c.group as StatusGroup })));
      return {
        ...row,
        readOnly: areaArchivedAt !== null || subAreaArchivedAt !== null,
        counts,
        workItemCount: own.reduce((sum, c) => sum + c.n, 0),
        archivedWorkItemCount: own.reduce((sum, c) => sum + (c.archived ? c.n : 0), 0),
      };
    });
  };
  const presentOne = async (row: Row) => {
    const [shaped] = await present([row]);
    if (!shaped) throw new Error("milestone not shaped");
    return shaped;
  };

  return (
    new Hono<ApiEnv>()
      .use("*", requireUser)
      .get(
        "/:workspaceId/milestones",
        requireWorkspaceRole("viewer", "structure:read"),
        queryParams(listQuery),
        async (c) => {
          const { areaId, archived } = c.req.valid("query");
          const rows = await select()
            .where(
              and(
                eq(milestones.workspaceId, c.get("workspace").id),
                areaId ? eq(milestones.areaId, areaId) : undefined,
                archived === "all"
                  ? undefined
                  : archived === "true"
                    ? isNotNull(milestones.archivedAt)
                    : isNull(milestones.archivedAt),
                areaCondition(milestones.areaId, c.get("areaScope")),
              ),
            )
            .orderBy(asc(milestones.createdAt), asc(milestones.id));
          return c.json(await present(rows));
        },
      )
      .post(
        "/:workspaceId/milestones",
        requireWorkspaceRole("editor", "structure:write"),
        jsonBody(createMilestone),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const scope = c.get("areaScope");
          const input = c.req.valid("json");
          if (!isDateOrderValid(input.startDate ?? null, input.targetDate ?? null))
            return c.json(invalidDates, 400);
          const [area] = inScope(scope, input.areaId)
            ? await db
                .select({ id: areas.id, archivedAt: areas.archivedAt })
                .from(areas)
                .where(and(eq(areas.workspaceId, workspaceId), eq(areas.id, input.areaId)))
            : [];
          if (!area) return c.json(invalid("areaId"), 400);
          if (area.archivedAt) return c.json(areaArchived, 409);
          if (input.subAreaId) {
            const [sub] = await db
              .select({ archivedAt: subAreas.archivedAt })
              .from(subAreas)
              .where(and(eq(subAreas.areaId, area.id), eq(subAreas.id, input.subAreaId)));
            if (!sub) return c.json(invalid("subAreaId"), 400);
            if (sub.archivedAt) return c.json(areaArchived, 409);
          }
          try {
            const [created] = await db
              .insert(milestones)
              .values({
                workspaceId,
                areaId: area.id,
                subAreaId: input.subAreaId ?? null,
                name: input.name,
                description: input.description ?? "",
                status: input.status ?? "backlog",
                startDate: input.startDate ?? null,
                targetDate: input.targetDate ?? null,
              })
              .returning({ id: milestones.id });
            const row = created && (await find(workspaceId, created.id, scope));
            if (!row) throw new Error("milestone insert returned no row");
            return c.json(await presentOne(row), 201);
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(nameTaken, 409);
          }
        },
      )
      .get(
        "/:workspaceId/milestones/:milestoneId",
        requireWorkspaceRole("viewer", "structure:read"),
        async (c) => {
          const row = await find(
            c.get("workspace").id,
            c.req.param("milestoneId"),
            c.get("areaScope"),
          );
          if (!row) return c.json(notFound, 404);
          return c.json(await presentOne(row));
        },
      )
      .patch(
        "/:workspaceId/milestones/:milestoneId",
        requireWorkspaceRole("editor", "structure:write"),
        jsonBody(patchMilestone),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const scope = c.get("areaScope");
          const row = await find(workspaceId, c.req.param("milestoneId"), scope);
          if (!row) return c.json(notFound, 404);
          if (readOnly(row)) return c.json(areaArchived, 409);
          const { archived, ...input } = c.req.valid("json");
          const startDate = input.startDate !== undefined ? input.startDate : row.startDate;
          const targetDate = input.targetDate !== undefined ? input.targetDate : row.targetDate;
          if (!isDateOrderValid(startDate, targetDate)) return c.json(invalidDates, 400);
          try {
            await db
              .update(milestones)
              .set({
                startDate,
                targetDate,
                ...(input.name !== undefined && { name: input.name }),
                ...(input.description !== undefined && { description: input.description }),
                ...(input.status !== undefined && { status: input.status }),
                ...(archived !== undefined && {
                  archivedAt: archived ? (row.archivedAt ?? new Date()) : null,
                }),
              })
              .where(and(eq(milestones.workspaceId, workspaceId), eq(milestones.id, row.id)));
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(nameTaken, 409);
          }
          const updated = await find(workspaceId, row.id, scope);
          if (!updated) throw new Error("updated milestone not found");
          return c.json(await presentOne(updated));
        },
      )
      // Permanent; its work items stay, without a milestone (`ON DELETE SET NULL`).
      .delete(
        "/:workspaceId/milestones/:milestoneId",
        requireWorkspaceRole("editor", "structure:write"),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const row = await find(workspaceId, c.req.param("milestoneId"), c.get("areaScope"));
          if (!row) return c.json(notFound, 404);
          if (readOnly(row)) return c.json(areaArchived, 409);
          const actor = await memberActor(db, c.get("user"), c.get("token"));
          await db.transaction(async (tx) =>
            trackChanges(
              tx,
              workspaceId,
              actor,
              await itemIdsWhere(tx, eq(workItems.milestoneId, row.id)),
              () => tx.delete(milestones).where(eq(milestones.id, row.id)),
              { cascaded: true, cause: { kind: "milestone_deleted", name: row.name } },
            ),
          );
          return c.body(null, 204);
        },
      )
      // What the app offers when a milestone is completed or cancelled with open work items. It
      // edits work items, so it needs their claim.
      .post(
        "/:workspaceId/milestones/:milestoneId/open-work-items",
        requireWorkspaceRole("editor", "work_items:write"),
        jsonBody(openItemsBody),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const scope = c.get("areaScope");
          const row = await find(workspaceId, c.req.param("milestoneId"), scope);
          if (!row) return c.json(notFound, 404);
          if (row.areaArchivedAt) return c.json(areaArchived, 409);
          const input = c.req.valid("json");
          let target: Row | null = null;
          if (input.action === "move") {
            target = await find(workspaceId, input.targetId, scope);
            if (!target || target.id === row.id || target.archivedAt || readOnly(target))
              return c.json(invalid("targetId"), 400);
          }
          const actor = await memberActor(db, c.get("user"), c.get("token"));
          const moved = await db.transaction(async (tx) => {
            // Locked, so none of them can move elsewhere between the check and the write.
            const items = await tx
              .select({
                id: workItems.id,
                areaId: workItems.areaId,
                subAreaId: workItems.subAreaId,
                statusId: workItems.statusId,
              })
              .from(workItems)
              .where(
                and(
                  eq(workItems.workspaceId, workspaceId),
                  eq(workItems.milestoneId, row.id),
                  isNull(workItems.archivedAt),
                ),
              )
              .orderBy(workItems.id)
              .for("update");
            const groups = new Map(
              (
                await tx
                  .select({ id: statuses.id, group: statuses.group })
                  .from(statuses)
                  .where(eq(statuses.workspaceId, workspaceId))
              ).map((s) => [s.id, s.group as StatusGroup]),
            );
            const open = items.filter(
              (item) => !isClosedGroup(groups.get(item.statusId) ?? "backlog"),
            );
            // All or nothing: the target has to take every one of them.
            if (target && !open.every((item) => milestoneAccepts(target, item))) return null;
            const ids = open.map((item) => item.id);
            if (ids.length > 0)
              await trackChanges(tx, workspaceId, actor, ids, () =>
                tx
                  .update(workItems)
                  .set({ milestoneId: target?.id ?? null })
                  .where(inArray(workItems.id, ids)),
              );
            return ids.length;
          });
          if (moved === null) return c.json(invalid("targetId"), 400);
          return c.json({ count: moved });
        },
      )
  );
}

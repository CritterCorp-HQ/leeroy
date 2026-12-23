/**
 * Projects across areas (docs/domain/structure.md, ADR 0102), under `/workspaces/:workspaceId/…`.
 *
 * A project only groups work items (it has none of its own). Roles: viewers read (the archive
 * included); owners and editors create, edit, archive, restore and delete. Putting a work item into
 * a project is a work item edit (`work-items/routes.ts`). Counts leave out work items of archived
 * areas.
 */
import {
  type AreaScope,
  COLOR_NAMES,
  emptyGroupCounts,
  type GroupCounts,
  isProjectDateOrderValid,
  isProjectDisplay,
  isSingleEmoji,
  MAX_DESCRIPTION_LENGTH,
  normalizeName,
  PROJECT_STATUSES,
  type StatusGroup,
} from "@leeroy/core";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { memberActor } from "../activity/actor.ts";
import { itemIdsWhere, trackChanges } from "../activity/record.ts";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { areas, projectDisplays, projects, statuses, workItems } from "../db/schema.ts";
import { uniqueViolation } from "../lib/db-errors.ts";
import { calendarDate } from "../lib/schemas.ts";
import { areaCondition } from "../lib/scope.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody, queryParams } from "../lib/validate.ts";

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
const emoji = z.string().refine(isSingleEmoji, "must be exactly one emoji");
const color = z.enum(COLOR_NAMES);
const status = z.enum(PROJECT_STATUSES);

const createProject = z.object({
  name,
  description: description.optional(),
  emoji: emoji.nullish(),
  color: color.nullish(),
  status: status.optional(),
  startDate: calendarDate.nullish(),
  targetDate: calendarDate.nullish(),
});
const patchProject = z.object({
  name: name.optional(),
  description: description.optional(),
  emoji: emoji.nullable().optional(),
  color: color.nullable().optional(),
  status: status.optional(),
  startDate: calendarDate.nullable().optional(),
  targetDate: calendarDate.nullable().optional(),
  archived: z.boolean().optional(),
});
const listQuery = z.object({ archived: z.enum(["true", "false"]).optional() });

const display = z
  .unknown()
  .refine(isProjectDisplay, "needs a complete display that is not grouped by project");
const putDisplay = z.object({ display });

/** Projects span areas: changing one needs a token for the whole workspace (LR-19). */
const WRITE = { claim: "structure:write", wholeWorkspace: true } as const;

const notFound = { error: "not_found" as const };
const nameTaken = {
  error: "name_taken" as const,
  message: "A project with this name already exists (archived projects included).",
};
const invalidDates = {
  error: "invalid_dates" as const,
  message: "The target date can't be before the start date.",
};

export function projectRoutes({
  db,
  mw: { requireUser, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const projectFields = {
    id: projects.id,
    name: projects.name,
    description: projects.description,
    emoji: projects.emoji,
    color: projects.color,
    status: projects.status,
    startDate: projects.startDate,
    targetDate: projects.targetDate,
    archivedAt: projects.archivedAt,
    createdAt: projects.createdAt,
  };

  const findProject = async (workspaceId: string, projectId: string) => {
    if (!isUuid(projectId)) return null;
    const [row] = await db
      .select(projectFields)
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)));
    return row ?? null;
  };

  /** The row of one member's display; the project is checked against the workspace before. */
  const ownDisplay = (userId: string, projectId: string) =>
    and(eq(projectDisplays.userId, userId), eq(projectDisplays.projectId, projectId));

  /** Work items per project and status group; archived work items and those of archived areas are left out. */
  const groupCounts = async (workspaceId: string, scope: AreaScope) => {
    const rows = await db
      .select({
        projectId: workItems.projectId,
        group: statuses.group,
        n: sql<number>`count(*)::int`,
      })
      .from(workItems)
      .innerJoin(statuses, eq(statuses.id, workItems.statusId))
      .innerJoin(areas, eq(areas.id, workItems.areaId))
      .where(
        and(
          eq(workItems.workspaceId, workspaceId),
          isNotNull(workItems.projectId),
          isNull(areas.archivedAt),
          isNull(workItems.archivedAt),
          areaCondition(workItems.areaId, scope),
        ),
      )
      .groupBy(workItems.projectId, statuses.group);
    const byProject = new Map<string, GroupCounts>();
    for (const row of rows) {
      if (row.projectId === null) continue;
      const counts = byProject.get(row.projectId) ?? emptyGroupCounts();
      counts[row.group as StatusGroup] = row.n;
      byProject.set(row.projectId, counts);
    }
    return byProject;
  };

  /** Counts of one project per area, and how many of its work items sit in archived areas. */
  const detailCounts = async (workspaceId: string, projectId: string, scope: AreaScope) => {
    const rows = await db
      .select({
        areaId: workItems.areaId,
        archived: sql<boolean>`${areas.archivedAt} is not null`,
        group: statuses.group,
        n: sql<number>`count(*)::int`,
      })
      .from(workItems)
      .innerJoin(statuses, eq(statuses.id, workItems.statusId))
      .innerJoin(areas, eq(areas.id, workItems.areaId))
      .where(
        and(
          eq(workItems.workspaceId, workspaceId),
          eq(workItems.projectId, projectId),
          isNull(workItems.archivedAt),
          areaCondition(workItems.areaId, scope),
        ),
      )
      .groupBy(workItems.areaId, areas.archivedAt, statuses.group);
    const byArea = new Map<string, GroupCounts>();
    let archivedAreaWorkItemCount = 0;
    for (const row of rows) {
      if (row.archived) {
        archivedAreaWorkItemCount += row.n;
        continue;
      }
      const counts = byArea.get(row.areaId) ?? emptyGroupCounts();
      counts[row.group as StatusGroup] = row.n;
      byArea.set(row.areaId, counts);
    }
    return {
      areas: [...byArea].map(([areaId, counts]) => ({ areaId, counts })),
      archivedAreaWorkItemCount,
    };
  };

  /** Number of work items in the project, archived areas included (what a delete affects). */
  const allItemCount = async (workspaceId: string, projectId: string, scope: AreaScope) => {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(workItems)
      .where(
        and(
          eq(workItems.workspaceId, workspaceId),
          eq(workItems.projectId, projectId),
          areaCondition(workItems.areaId, scope),
        ),
      );
    return row?.n ?? 0;
  };

  return (
    new Hono<ApiEnv>()
      .use("*", requireUser)
      .get(
        "/:workspaceId/projects",
        requireWorkspaceRole("viewer", "structure:read"),
        queryParams(listQuery),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const archived = c.req.valid("query").archived === "true";
          const [rows, counts] = await Promise.all([
            db
              .select(projectFields)
              .from(projects)
              .where(
                and(
                  eq(projects.workspaceId, workspaceId),
                  archived ? isNotNull(projects.archivedAt) : isNull(projects.archivedAt),
                ),
              )
              .orderBy(asc(projects.createdAt), asc(projects.id)),
            groupCounts(workspaceId, c.get("areaScope")),
          ]);
          return c.json(
            rows.map((row) => ({ ...row, counts: counts.get(row.id) ?? emptyGroupCounts() })),
          );
        },
      )
      .post(
        "/:workspaceId/projects",
        requireWorkspaceRole("editor", WRITE),
        jsonBody(createProject),
        async (c) => {
          const input = c.req.valid("json");
          if (!isProjectDateOrderValid(input.startDate ?? null, input.targetDate ?? null))
            return c.json(invalidDates, 400);
          try {
            const [created] = await db
              .insert(projects)
              .values({
                workspaceId: c.get("workspace").id,
                name: input.name,
                description: input.description ?? "",
                emoji: input.emoji ?? null,
                color: input.color ?? null,
                status: input.status ?? "backlog",
                startDate: input.startDate ?? null,
                targetDate: input.targetDate ?? null,
              })
              .returning(projectFields);
            if (!created) throw new Error("project insert returned no row");
            return c.json({ ...created, counts: emptyGroupCounts() }, 201);
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(nameTaken, 409);
          }
        },
      )
      .get(
        "/:workspaceId/projects/:projectId",
        requireWorkspaceRole("viewer", "structure:read"),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const project = await findProject(workspaceId, c.req.param("projectId"));
          if (!project) return c.json(notFound, 404);
          const [detail, total] = await Promise.all([
            detailCounts(workspaceId, project.id, c.get("areaScope")),
            allItemCount(workspaceId, project.id, c.get("areaScope")),
          ]);
          const counts = detail.areas.reduce<GroupCounts>((sum, area) => {
            for (const group of Object.keys(sum) as StatusGroup[]) sum[group] += area.counts[group];
            return sum;
          }, emptyGroupCounts());
          return c.json({ ...project, counts, ...detail, workItemCount: total });
        },
      )
      .patch(
        "/:workspaceId/projects/:projectId",
        requireWorkspaceRole("editor", WRITE),
        jsonBody(patchProject),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const project = await findProject(workspaceId, c.req.param("projectId"));
          if (!project) return c.json(notFound, 404);
          const { archived, ...fields } = c.req.valid("json");
          const startDate = fields.startDate !== undefined ? fields.startDate : project.startDate;
          const targetDate =
            fields.targetDate !== undefined ? fields.targetDate : project.targetDate;
          if (!isProjectDateOrderValid(startDate, targetDate)) return c.json(invalidDates, 400);
          try {
            const [updated] = await db
              .update(projects)
              .set({
                startDate,
                targetDate,
                ...(fields.name !== undefined && { name: fields.name }),
                ...(fields.description !== undefined && { description: fields.description }),
                ...(fields.emoji !== undefined && { emoji: fields.emoji }),
                ...(fields.color !== undefined && { color: fields.color }),
                ...(fields.status !== undefined && { status: fields.status }),
                ...(archived !== undefined && {
                  archivedAt: archived ? (project.archivedAt ?? new Date()) : null,
                }),
              })
              .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, project.id)))
              .returning(projectFields);
            return c.json(updated);
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(nameTaken, 409);
          }
        },
      )
      // --- The member's own display of the project page (every member, viewers included) ---
      // No API access: it is a setting of the web UI.
      .get(
        "/:workspaceId/projects/:projectId/display",
        requireWorkspaceRole("viewer"),
        async (c) => {
          const project = await findProject(c.get("workspace").id, c.req.param("projectId"));
          if (!project) return c.json(notFound, 404);
          const [row] = await db
            .select({ display: projectDisplays.display })
            .from(projectDisplays)
            .where(ownDisplay(c.get("user").id, project.id));
          // A stored value an older or newer version wrote differently counts as none.
          return c.json({ display: row && isProjectDisplay(row.display) ? row.display : null });
        },
      )
      .put(
        "/:workspaceId/projects/:projectId/display",
        requireWorkspaceRole("viewer"),
        jsonBody(putDisplay),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const project = await findProject(workspaceId, c.req.param("projectId"));
          if (!project) return c.json(notFound, 404);
          const value = c.req.valid("json").display;
          await db
            .insert(projectDisplays)
            .values({
              workspaceId,
              userId: c.get("user").id,
              projectId: project.id,
              display: value,
            })
            .onConflictDoUpdate({
              target: [projectDisplays.userId, projectDisplays.projectId],
              set: { display: value },
            });
          return c.body(null, 204);
        },
      )
      .delete(
        "/:workspaceId/projects/:projectId/display",
        requireWorkspaceRole("viewer"),
        async (c) => {
          const project = await findProject(c.get("workspace").id, c.req.param("projectId"));
          if (!project) return c.json(notFound, 404);
          await db.delete(projectDisplays).where(ownDisplay(c.get("user").id, project.id));
          return c.body(null, 204);
        },
      )

      // Permanent; its work items stay, without a project (`ON DELETE SET NULL`).
      .delete(
        "/:workspaceId/projects/:projectId",
        requireWorkspaceRole("editor", WRITE),
        async (c) => {
          const projectId = c.req.param("projectId");
          if (!isUuid(projectId)) return c.json(notFound, 404);
          const workspaceId = c.get("workspace").id;
          const actor = await memberActor(db, c.get("user"), c.get("token"));
          const deleted = await db.transaction(async (tx) => {
            const [project] = await tx
              .select({ name: projects.name })
              .from(projects)
              .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)));
            return trackChanges(
              tx,
              workspaceId,
              actor,
              await itemIdsWhere(tx, eq(workItems.projectId, projectId)),
              () =>
                tx
                  .delete(projects)
                  .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)))
                  .returning({ id: projects.id }),
              { cascaded: true, cause: { kind: "project_deleted", name: project?.name ?? null } },
            );
          });
          if (deleted.length === 0) return c.json(notFound, 404);
          return c.body(null, 204);
        },
      )
  );
}

/**
 * Saved views (docs/domain/views.md, ADR 0105), under `/workspaces/:workspaceId/…`.
 *
 * A view is a named filter with display options, shared by the workspace. Roles: everyone reads
 * and uses views; owners and editors create, change and delete them. Every id in a filter is
 * checked against the workspace when the view is saved. The work items of a view are listed with
 * `GET /work-items?viewId=` (`work-items/routes.ts`).
 */
import {
  DEFAULT_DISPLAY,
  filterReferences,
  isDisplay,
  MAX_VIEWS,
  normalizeViewName,
  type WorkItemFilter,
} from "@leeroy/core";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import {
  areas,
  labels,
  milestones,
  projects,
  statuses,
  subAreas,
  views,
  weightScales,
  weightSteps,
  workItems,
  workItemTypes,
  workspaceMembers,
} from "../db/schema.ts";
import { uniqueViolation } from "../lib/db-errors.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody } from "../lib/validate.ts";
import { filterBody } from "./filter.ts";

const name = z
  .string()
  .max(1000)
  .transform((value, ctx) => {
    const normalized = normalizeViewName(value);
    if (normalized === null) {
      ctx.addIssue({ code: "custom", message: "name must be 1–80 characters" });
      return z.NEVER;
    }
    return normalized;
  });
const display = z
  .unknown()
  .refine(isDisplay, "display needs layout, groupBy, orderBy, subItems and showEmptyGroups");

const createView = z.object({ name, filter: filterBody.optional(), display: display.optional() });
const patchView = z.object({
  name: name.optional(),
  filter: filterBody.optional(),
  display: display.optional(),
});

/** Views span areas: changing one needs a token for the whole workspace. */
const WRITE = { claim: "work_items:write", wholeWorkspace: true } as const;

const notFound = { error: "not_found" as const };
const nameTaken = {
  error: "name_taken" as const,
  message: "A view with this name already exists.",
};
const invalid = (field: string) => ({
  error: "invalid_reference" as const,
  field: `filter.${field}`,
  message: "Unknown or not allowed here.",
});

export function viewRoutes({
  db,
  mw: { requireUser, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const viewFields = {
    id: views.id,
    name: views.name,
    filter: views.filter,
    display: views.display,
    createdBy: views.createdBy,
    createdAt: views.createdAt,
    updatedAt: views.updatedAt,
  };

  /** How many of `ids` exist in the workspace, by a query per kind. */
  const countIn = async (
    ids: string[],
    count: (ids: string[]) => Promise<{ id: string }[]>,
  ): Promise<boolean> => {
    if (ids.length === 0) return true;
    if (!ids.every(isUuid)) return false;
    return (await count(ids)).length === ids.length;
  };

  /** The first filter field with an id that isn't one of the workspace, or `null`. */
  const unknownReference = async (workspaceId: string, filter: WorkItemFilter) => {
    const refs = filterReferences(filter);
    const checks: [string, () => Promise<boolean>][] = [
      [
        "areaIds",
        () =>
          countIn(refs.areaIds, (ids) =>
            db
              .select({ id: areas.id })
              .from(areas)
              .where(and(eq(areas.workspaceId, workspaceId), inArray(areas.id, ids))),
          ),
      ],
      [
        "subAreaIds",
        () =>
          countIn(refs.subAreaIds, (ids) =>
            db
              .select({ id: subAreas.id })
              .from(subAreas)
              .innerJoin(areas, eq(areas.id, subAreas.areaId))
              .where(and(eq(areas.workspaceId, workspaceId), inArray(subAreas.id, ids))),
          ),
      ],
      [
        "projectIds",
        () =>
          countIn(refs.projectIds, (ids) =>
            db
              .select({ id: projects.id })
              .from(projects)
              .where(and(eq(projects.workspaceId, workspaceId), inArray(projects.id, ids))),
          ),
      ],
      [
        "milestoneIds",
        () =>
          countIn(refs.milestoneIds, (ids) =>
            db
              .select({ id: milestones.id })
              .from(milestones)
              .where(and(eq(milestones.workspaceId, workspaceId), inArray(milestones.id, ids))),
          ),
      ],
      [
        "typeIds",
        () =>
          countIn(refs.typeIds, (ids) =>
            db
              .select({ id: workItemTypes.id })
              .from(workItemTypes)
              .where(
                and(eq(workItemTypes.workspaceId, workspaceId), inArray(workItemTypes.id, ids)),
              ),
          ),
      ],
      [
        "statusIds",
        () =>
          countIn(refs.statusIds, (ids) =>
            db
              .select({ id: statuses.id })
              .from(statuses)
              .innerJoin(workItemTypes, eq(workItemTypes.id, statuses.typeId))
              .where(and(eq(workItemTypes.workspaceId, workspaceId), inArray(statuses.id, ids))),
          ),
      ],
      [
        "labelIds",
        () =>
          countIn(refs.labelIds, (ids) =>
            db
              .select({ id: labels.id })
              .from(labels)
              .where(and(eq(labels.workspaceId, workspaceId), inArray(labels.id, ids))),
          ),
      ],
      [
        "weightStepIds",
        () =>
          countIn(refs.weightStepIds, (ids) =>
            db
              .select({ id: weightSteps.id })
              .from(weightSteps)
              .innerJoin(weightScales, eq(weightScales.id, weightSteps.scaleId))
              .where(and(eq(weightScales.workspaceId, workspaceId), inArray(weightSteps.id, ids))),
          ),
      ],
      [
        "parentIds",
        () =>
          countIn(refs.parentIds, (ids) =>
            db
              .select({ id: workItems.id })
              .from(workItems)
              .where(and(eq(workItems.workspaceId, workspaceId), inArray(workItems.id, ids))),
          ),
      ],
    ];
    for (const [field, check] of checks) if (!(await check())) return field;
    if (refs.assigneeIds.length > 0) {
      const members = await db
        .select({ id: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            inArray(workspaceMembers.userId, refs.assigneeIds),
          ),
        );
      if (members.length !== refs.assigneeIds.length) return "assigneeIds";
    }
    return null;
  };

  const findView = async (workspaceId: string, viewId: string) => {
    if (!isUuid(viewId)) return null;
    const [row] = await db
      .select(viewFields)
      .from(views)
      .where(and(eq(views.workspaceId, workspaceId), eq(views.id, viewId)));
    return row ?? null;
  };

  return new Hono<ApiEnv>()
    .use("*", requireUser)
    .get("/:workspaceId/views", requireWorkspaceRole("viewer", "work_items:read"), async (c) =>
      c.json(
        await db
          .select(viewFields)
          .from(views)
          .where(eq(views.workspaceId, c.get("workspace").id))
          .orderBy(asc(sql`lower(${views.name})`), asc(views.id)),
      ),
    )
    .post(
      "/:workspaceId/views",
      requireWorkspaceRole("editor", WRITE),
      jsonBody(createView),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const input = c.req.valid("json");
        const filter = input.filter ?? {};
        const field = await unknownReference(workspaceId, filter);
        if (field) return c.json(invalid(field), 400);
        const [count] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(views)
          .where(eq(views.workspaceId, workspaceId));
        if ((count?.n ?? 0) >= MAX_VIEWS)
          return c.json(
            { error: "limit_reached" as const, message: `At most ${MAX_VIEWS} views.` },
            409,
          );
        try {
          const [created] = await db
            .insert(views)
            .values({
              workspaceId,
              name: input.name,
              filter,
              display: input.display ?? DEFAULT_DISPLAY,
              createdBy: c.get("user").id,
            })
            .returning(viewFields);
          return c.json(created, 201);
        } catch (error) {
          if (uniqueViolation(error) === null) throw error;
          return c.json(nameTaken, 409);
        }
      },
    )
    .get(
      "/:workspaceId/views/:viewId",
      requireWorkspaceRole("viewer", "work_items:read"),
      async (c) => {
        const view = await findView(c.get("workspace").id, c.req.param("viewId"));
        if (!view) return c.json(notFound, 404);
        return c.json(view);
      },
    )
    .patch(
      "/:workspaceId/views/:viewId",
      requireWorkspaceRole("editor", WRITE),
      jsonBody(patchView),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const view = await findView(workspaceId, c.req.param("viewId"));
        if (!view) return c.json(notFound, 404);
        const input = c.req.valid("json");
        if (input.filter) {
          const field = await unknownReference(workspaceId, input.filter);
          if (field) return c.json(invalid(field), 400);
        }
        try {
          const [updated] = await db
            .update(views)
            .set({
              ...(input.name !== undefined && { name: input.name }),
              ...(input.filter !== undefined && { filter: input.filter }),
              ...(input.display !== undefined && { display: input.display }),
            })
            .where(and(eq(views.workspaceId, workspaceId), eq(views.id, view.id)))
            .returning(viewFields);
          return c.json(updated);
        } catch (error) {
          if (uniqueViolation(error) === null) throw error;
          return c.json(nameTaken, 409);
        }
      },
    )
    .delete("/:workspaceId/views/:viewId", requireWorkspaceRole("editor", WRITE), async (c) => {
      const viewId = c.req.param("viewId");
      if (!isUuid(viewId)) return c.json(notFound, 404);
      const deleted = await db
        .delete(views)
        .where(and(eq(views.workspaceId, c.get("workspace").id), eq(views.id, viewId)))
        .returning({ id: views.id });
      if (deleted.length === 0) return c.json(notFound, 404);
      return c.body(null, 204);
    });
}

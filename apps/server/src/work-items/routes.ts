/**
 * Work items, their types and labels (docs/domain/work-items.md, ADR 0102), under
 * `/workspaces/:workspaceId/…`.
 *
 * Roles: viewers read; owners and editors create, edit, move and delete work items and manage
 * labels. A work item of an archived area is read-only. Every id in a request body is looked up
 * in the workspace, so an id of another workspace is refused like one that doesn't exist.
 */
import {
  type AreaScope,
  ATTRIBUTES,
  type Attribute,
  type AttributeValues,
  COLOR_NAMES,
  forbiddenWithValue,
  hasValue,
  inScope,
  isDateOrderValid,
  issueUrl,
  MAX_WORK_ITEM_DESCRIPTION_LENGTH,
  matchesFilter,
  milestoneAccepts,
  missingRequired,
  normalizeLabelName,
  normalizeTitle,
  PRIORITIES,
  parseIdentifier,
  statusBelongsToType,
  workItemIdentifier,
} from "@leeroy/core";
import { and, asc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { memberActor } from "../activity/actor.ts";
import { identityResolver } from "../activity/identities.ts";
import { recordArchived, recordCreated, relatedIds, trackChanges } from "../activity/record.ts";
import type { ApiEnv, authMiddleware, WorkspaceEnv } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import {
  activityEntries,
  areas,
  githubIssues,
  labels,
  milestones,
  projects,
  statuses,
  subAreas,
  views,
  workItemFormerIdentifiers,
  workItemLabels,
  workItems,
  workspaceMembers,
} from "../db/schema.ts";
import { localToday, type Today } from "../lib/clock.ts";
import { uniqueViolation } from "../lib/db-errors.ts";
import { revalidate } from "../lib/revalidate.ts";
import { calendarDate } from "../lib/schemas.ts";
import { areaCondition } from "../lib/scope.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody, queryParams } from "../lib/validate.ts";
import {
  type Config,
  effectiveScale,
  findType,
  isAllowedInArea,
  type LoadedType,
  loadConfig,
  planConversion,
} from "../types/config.ts";
import { filterParam } from "../views/filter.ts";
import { rememberIdentifier, resolveIdentifiers } from "./identifiers.ts";
import { checkParent, derived, detailExtras, loadGraph, workItemArchived } from "./relations.ts";

const id = z.string().refine(isUuid, "not an id");
const title = z
  .string()
  .max(2000)
  .transform((value, ctx) => {
    const normalized = normalizeTitle(value);
    if (normalized === null) {
      ctx.addIssue({ code: "custom", message: "title must be 1–255 characters" });
      return z.NEVER;
    }
    return normalized;
  });
const description = z.string().max(MAX_WORK_ITEM_DESCRIPTION_LENGTH);
const labelName = z
  .string()
  .max(1000)
  .transform((value, ctx) => {
    const normalized = normalizeLabelName(value);
    if (normalized === null) {
      ctx.addIssue({ code: "custom", message: "name must be 1–50 characters" });
      return z.NEVER;
    }
    return normalized;
  });

const createWorkItem = z.object({
  areaId: id,
  title,
  description: description.optional(),
  typeId: id.optional(),
  statusId: id.optional(),
  subAreaId: id.nullish(),
  projectId: id.nullish(),
  milestoneId: id.nullish(),
  assigneeId: z.string().min(1).nullish(),
  startDate: calendarDate.nullish(),
  dueDate: calendarDate.nullish(),
  priority: z.enum(PRIORITIES).optional(),
  weightStepId: id.nullish(),
  labelIds: z.array(id).max(100).optional(),
  parentId: id.nullish(),
});
const patchWorkItem = z.object({
  title: title.optional(),
  description: description.optional(),
  areaId: id.optional(),
  typeId: id.optional(),
  statusId: id.optional(),
  subAreaId: id.nullable().optional(),
  projectId: id.nullable().optional(),
  milestoneId: id.nullable().optional(),
  assigneeId: z.string().min(1).nullable().optional(),
  startDate: calendarDate.nullable().optional(),
  dueDate: calendarDate.nullable().optional(),
  priority: z.enum(PRIORITIES).optional(),
  weightStepId: id.nullable().optional(),
  labelIds: z.array(id).max(100).optional(),
  parentId: id.nullable().optional(),
});
const MAX_SEARCH_HITS = 20;
const MAX_REFERENCES = 500;
/** One of `areaId`, `projectId`, `milestoneId`, a search `q`, a `filter` or a `viewId` is required. */
const listQuery = z
  .object({
    areaId: id.optional(),
    projectId: id.optional(),
    milestoneId: id.optional(),
    subAreaId: id.optional(),
    /** Search by identifier (`HL-42`) or title across the workspace. */
    q: z.string().trim().min(1).max(200).optional(),
    excludeId: id.optional(),
    /** A filter as JSON (docs/domain/views.md). */
    filter: filterParam.optional(),
    /** The filter of a saved view. */
    viewId: id.optional(),
    /** `true`: only archived work items; otherwise (the default) only the ones not archived. */
    archived: z.enum(["true", "false"]).optional(),
  })
  .refine((query) => !(query.areaId && query.projectId), "areaId and projectId exclude each other")
  .refine((query) => !(query.filter && query.viewId), "filter and viewId exclude each other")
  .refine(
    (query) => !(query.q && (query.filter || query.viewId)),
    "q can't be combined with a filter",
  )
  .refine(
    (query) =>
      query.areaId ||
      query.projectId ||
      query.milestoneId ||
      query.q ||
      query.filter ||
      query.viewId,
    "areaId, projectId, milestoneId, q, filter or viewId is required",
  );
const labelDescription = z.string().max(255);
const createLabel = z.object({
  name: labelName,
  color: z.enum(COLOR_NAMES).nullish(),
  description: labelDescription.optional(),
});
const patchLabel = z.object({
  name: labelName.optional(),
  color: z.enum(COLOR_NAMES).nullable().optional(),
  description: labelDescription.optional(),
});

const references = z.object({
  identifiers: z.array(z.string().max(20)).max(MAX_REFERENCES).default([]),
  ids: z.array(id).max(MAX_REFERENCES).default([]),
});

const notFound = { error: "not_found" as const };

/** Work items of archived areas only when the filter names their area. */
const archivedAreaCondition = (areaIds: readonly string[] | undefined) =>
  areaIds && areaIds.length > 0
    ? or(isNull(areas.archivedAt), inArray(areas.id, [...areaIds]))
    : isNull(areas.archivedAt);

/** The title, or the work item an identifier names; `%` and `_` in the query match literally. */
function searchCondition(q: string, identified: string | undefined) {
  const escaped = q.replace(/[\\%_]/g, (char) => `\\${char}`);
  const byTitle = ilike(workItems.title, `%${escaped}%`);
  return identified ? or(eq(workItems.id, identified), byTitle) : byTitle;
}
const areaArchived = {
  error: "area_archived" as const,
  message: "The area is archived; its work items are read-only.",
};
const notArchivable = {
  error: "not_archivable" as const,
  message: "Only completed or cancelled work items can be archived.",
};
const notArchived = {
  error: "not_archived" as const,
  message: "The work item is not archived.",
};
const typeNotAllowed = {
  error: "type_not_allowed" as const,
  message: "The type is not allowed in this area.",
};
/** What a caller needs to fix a refused write: the type and the attributes it is about. */
const typeRef = (type: LoadedType) => ({ id: type.id, name: type.name });
const forbiddenBody = (type: LoadedType, forbidden: Attribute[]) => ({
  error: "attribute_forbidden" as const,
  message: `Type "${type.name}" does not allow: ${forbidden.join(", ")}.`,
  type: typeRef(type),
  forbidden,
  // The optional attributes the type does allow (required ones included), not weight when the
  // type has no scale in the area.
  allowed: ATTRIBUTES.filter((a) => type.attributes[a] !== "forbidden" && !forbidden.includes(a)),
});
const missingBody = (type: LoadedType, missing: Attribute[]) => ({
  error: "missing_required" as const,
  message: `Type "${type.name}" requires: ${missing.join(", ")}.`,
  type: typeRef(type),
  missing,
});
/** Weight is forbidden for a call that sets it where the type has no scale, whatever its rule. */
const withNoScaleWeight = (forbidden: Attribute[], noScale: boolean) =>
  noScale ? ATTRIBUTES.filter((a) => a === "weight" || forbidden.includes(a)) : forbidden;
const invalid = (field: string, message = "Unknown or not allowed here.") => ({
  error: "invalid_reference" as const,
  field,
  message,
});

export function workItemRoutes({
  db,
  mw: { requireUser, requireWorkspaceRole },
  today = localToday,
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
  /** For relative dates in filters. */
  today?: Today;
}) {
  const itemFields = {
    id: workItems.id,
    areaId: workItems.areaId,
    areaKey: areas.key,
    areaArchivedAt: areas.archivedAt,
    archivedAt: workItems.archivedAt,
    subAreaId: workItems.subAreaId,
    projectId: workItems.projectId,
    milestoneId: workItems.milestoneId,
    number: workItems.number,
    typeId: workItems.typeId,
    statusId: workItems.statusId,
    title: workItems.title,
    description: workItems.description,
    assigneeId: workItems.assigneeId,
    startDate: workItems.startDate,
    dueDate: workItems.dueDate,
    priority: workItems.priority,
    weightStepId: workItems.weightStepId,
    parentId: workItems.parentId,
    createdBy: workItems.createdBy,
    originIntakeId: workItems.originIntakeId,
    originIntakeName: workItems.originIntakeName,
    originSubmitterName: workItems.originSubmitterName,
    originSubmitterEmail: workItems.originSubmitterEmail,
    originSubmittedAt: workItems.originSubmittedAt,
    githubRepoId: githubIssues.repoId,
    githubRepository: githubIssues.repository,
    githubNumber: githubIssues.number,
    githubAuthorLogin: githubIssues.authorLogin,
    githubState: githubIssues.state,
    githubGone: githubIssues.gone,
    createdAt: workItems.createdAt,
    updatedAt: workItems.updatedAt,
  };

  const selectItems = () =>
    db
      .select(itemFields)
      .from(workItems)
      .innerJoin(areas, eq(areas.id, workItems.areaId))
      .leftJoin(githubIssues, eq(githubIssues.workItemId, workItems.id));

  type ItemRow = Awaited<ReturnType<typeof selectItems>>[number];

  /** The API shape of work items; the list leaves the (long) description out, see `presentOne`. */
  async function present(rows: ItemRow[]) {
    const labelRows =
      rows.length === 0
        ? []
        : await db
            .select({ workItemId: workItemLabels.workItemId, labelId: workItemLabels.labelId })
            .from(workItemLabels)
            .where(
              inArray(
                workItemLabels.workItemId,
                rows.map((r) => r.id),
              ),
            );
    return rows.map(
      ({
        areaKey,
        areaArchivedAt,
        archivedAt,
        description: _description,
        originIntakeName,
        originSubmitterName: _submitterName,
        originSubmitterEmail: _submitterEmail,
        originSubmittedAt: _submittedAt,
        githubRepository: _repository,
        githubNumber: _number,
        githubAuthorLogin: _authorLogin,
        githubState: _state,
        githubGone: _gone,
        ...row
      }) => ({
        ...row,
        fromIntake: originIntakeName !== null,
        identifier: workItemIdentifier(areaKey, row.number),
        areaArchived: areaArchivedAt !== null,
        archivedAt: archivedAt?.toISOString() ?? null,
        labelIds: labelRows.filter((l) => l.workItemId === row.id).map((l) => l.labelId),
      }),
    );
  }

  /**
   * One work item with its description. API tokens don't get the submitter's e-mail address, as
   * `/members` gives them none (LR-41).
   */
  async function presentOne(row: ItemRow, forToken: boolean) {
    const [shaped] = await present([row]);
    if (!shaped) throw new Error("work item not shaped");
    // Who submitted it is only part of the one work item, not of lists.
    const origin =
      row.originIntakeName === null
        ? null
        : {
            intakeId: row.originIntakeId,
            intakeName: row.originIntakeName,
            submitterName: row.originSubmitterName,
            submitterEmail: forToken ? null : row.originSubmitterEmail,
            submittedAt: row.originSubmittedAt?.toISOString() ?? null,
          };
    // Read-only: the issue it mirrors (ADR 0112).
    const github =
      row.githubRepository === null || row.githubNumber === null
        ? null
        : {
            repository: row.githubRepository,
            number: row.githubNumber,
            url: issueUrl(row.githubRepository, row.githubNumber),
            authorLogin: row.githubAuthorLogin ?? "",
            state: row.githubState as "open" | "closed",
            gone: row.githubGone as "deleted" | "transferred" | null,
          };
    // The identity of the token that created it (ADR 0118), from its "created" entry.
    const [created] = await db
      .select({
        apiTokenId: activityEntries.apiTokenId,
        identityName: activityEntries.identityName,
      })
      .from(activityEntries)
      .where(and(eq(activityEntries.workItemId, row.id), eq(activityEntries.kind, "created")));
    const createdByIdentity = created
      ? (await identityResolver(db, [created], !forToken))(created)
      : null;
    return { ...shaped, description: row.description, origin, github, createdByIdentity };
  }

  /** A work item of the workspace; with a `scope`, one in another area doesn't exist. */
  const findItem = async (workspaceId: string, itemId: string, scope: AreaScope = null) => {
    if (!isUuid(itemId)) return null;
    const [row] = await selectItems().where(
      and(
        eq(workItems.workspaceId, workspaceId),
        eq(workItems.id, itemId),
        areaCondition(workItems.areaId, scope),
      ),
    );
    return row ?? null;
  };
  const findArea = async (workspaceId: string, areaId: string, scope: AreaScope = null) => {
    if (!inScope(scope, areaId)) return null;
    const [row] = await db
      .select({ id: areas.id, archivedAt: areas.archivedAt })
      .from(areas)
      .where(and(eq(areas.workspaceId, workspaceId), eq(areas.id, areaId)));
    return row ?? null;
  };

  /** Whether `userId` may be assigned: an owner or editor of the workspace. */
  const canBeAssigned = async (workspaceId: string, userId: string) => {
    const [member] = await db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
      );
    return member !== undefined && member.role !== "viewer";
  };

  /** Ids of `labelIds` that are no label of the workspace (empty when all are fine). */
  const unknownLabels = async (workspaceId: string, labelIds: string[]) => {
    if (labelIds.length === 0) return false;
    const found = await db
      .select({ id: labels.id })
      .from(labels)
      .where(and(eq(labels.workspaceId, workspaceId), inArray(labels.id, labelIds)));
    return found.length !== new Set(labelIds).size;
  };

  /** A sub-area can be assigned when it belongs to the area and isn't archived. */
  const assignableSubArea = async (areaId: string, subAreaId: string) => {
    const [row] = await db
      .select({ archivedAt: subAreas.archivedAt })
      .from(subAreas)
      .where(and(eq(subAreas.areaId, areaId), eq(subAreas.id, subAreaId)));
    return row !== undefined && row.archivedAt === null;
  };

  /** A project can be assigned when it is one of the workspace and isn't archived. */
  const assignableProject = async (workspaceId: string, projectId: string) => {
    const [row] = await db
      .select({ archivedAt: projects.archivedAt })
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)));
    return row !== undefined && row.archivedAt === null;
  };

  /**
   * A milestone can be assigned when it is one of the workspace, takes work items of this area and
   * sub-area, and neither it nor its sub-area is archived.
   */
  const assignableMilestone = async (
    workspaceId: string,
    milestoneId: string,
    place: { areaId: string; subAreaId: string | null },
  ) => {
    const [row] = await db
      .select({
        areaId: milestones.areaId,
        subAreaId: milestones.subAreaId,
        archivedAt: milestones.archivedAt,
        subAreaArchivedAt: subAreas.archivedAt,
      })
      .from(milestones)
      .leftJoin(subAreas, eq(subAreas.id, milestones.subAreaId))
      .where(and(eq(milestones.workspaceId, workspaceId), eq(milestones.id, milestoneId)));
    return (
      row !== undefined &&
      row.archivedAt === null &&
      row.subAreaArchivedAt === null &&
      milestoneAccepts(row, place)
    );
  };

  /** Whether the milestone a work item has still takes it at this place. */
  const keepsMilestone = async (
    milestoneId: string,
    place: { areaId: string; subAreaId: string | null },
  ) => {
    const [row] = await db
      .select({ areaId: milestones.areaId, subAreaId: milestones.subAreaId })
      .from(milestones)
      .where(eq(milestones.id, milestoneId));
    return row !== undefined && milestoneAccepts(row, place);
  };

  // Keep the checked items in scope until the write commits, even across concurrent moves.
  const lockScopedItems = async (
    tx: Pick<Database, "select">,
    workspaceId: string,
    scope: AreaScope,
    ids: string[],
  ) => {
    if (scope === null) return true;
    const rows = await tx
      .select({ id: workItems.id })
      .from(workItems)
      .where(
        and(
          eq(workItems.workspaceId, workspaceId),
          inArray(workItems.id, ids),
          areaCondition(workItems.areaId, scope),
        ),
      )
      .orderBy(workItems.id)
      .for("update");
    return rows.length === new Set(ids).size;
  };

  const nextNumber = async (tx: Pick<Database, "update">, areaId: string) => {
    const [row] = await tx
      .update(areas)
      .set({ workItemCounter: sql`${areas.workItemCounter} + 1` })
      .where(eq(areas.id, areaId))
      .returning({ number: areas.workItemCounter });
    if (!row) throw new Error("area counter update returned no row");
    return row.number;
  };

  const setLabels = async (
    tx: Pick<Database, "delete" | "insert">,
    workspaceId: string,
    workItemId: string,
    labelIds: string[],
  ) => {
    await tx.delete(workItemLabels).where(eq(workItemLabels.workItemId, workItemId));
    const unique = [...new Set(labelIds)];
    if (unique.length > 0) {
      await tx
        .insert(workItemLabels)
        .values(unique.map((labelId) => ({ workspaceId, workItemId, labelId })));
    }
  };

  /** The weight step to store: it must be a step of the scale the type has in the area. */
  const weightFor = (
    config: Config,
    areaId: string,
    typeId: string,
    stepId: string | null | undefined,
  ) => {
    if (stepId === null || stepId === undefined)
      return { ok: true as const, stepId: null, noScale: false };
    const scale = effectiveScale(config, areaId, typeId);
    // Not refused here: the caller reports it together with the other forbidden attributes.
    if (scale === null) return { ok: true as const, stepId, noScale: true };
    if (!scale.steps.some((step) => step.id === stepId))
      return { ok: false as const, status: 400 as const, error: invalid("weightStepId") };
    return { ok: true as const, stepId, noScale: false };
  };

  /** Archives or restores the work item of the request (`/archive`, `/restore`). */
  const setArchived = async (
    // biome-ignore lint/suspicious/noExplicitAny: the path differs per route
    c: Context<ApiEnv & WorkspaceEnv, any>,
    archive: boolean,
  ) => {
    const workspaceId = c.get("workspace").id;
    const scope = c.get("areaScope");
    const item = await findItem(workspaceId, c.req.param("workItemId") ?? "", scope);
    if (!item) return c.json(notFound, 404);
    if (item.areaArchivedAt) return c.json(areaArchived, 409);
    const actor = await memberActor(db, c.get("user"), c.get("token"));
    const refused = await db.transaction(async (tx) => {
      // Locked, so two requests (or an edit) can't both pass the check.
      const [row] = await tx
        .select({ archivedAt: workItems.archivedAt, group: statuses.group })
        .from(workItems)
        .innerJoin(statuses, eq(statuses.id, workItems.statusId))
        .where(eq(workItems.id, item.id))
        .for("update", { of: workItems });
      if (!row) return c.json(notFound, 404);
      if (archive && row.archivedAt) return c.json(workItemArchived, 409);
      if (!archive && !row.archivedAt) return c.json(notArchived, 409);
      if (archive && row.group !== "completed" && row.group !== "cancelled")
        return c.json(notArchivable, 409);
      const now = new Date();
      await tx
        .update(workItems)
        .set({ archivedAt: archive ? now : null })
        .where(eq(workItems.id, item.id));
      await recordArchived(tx, workspaceId, item.id, actor, archive ? "archived" : "restored", now);
      return null;
    });
    if (refused) return refused;
    const updated = await findItem(workspaceId, item.id, scope);
    if (!updated) throw new Error("archived work item not found");
    const graph = await loadGraph(db, workspaceId);
    return c.json({
      ...(await presentOne(updated, c.get("token") !== undefined)),
      ...detailExtras(graph, updated.id, scope),
    });
  };

  return (
    new Hono<ApiEnv>()
      .use("*", requireUser)

      // --- Work items --------------------------------------------------------------
      .get(
        "/:workspaceId/work-items",
        requireWorkspaceRole("viewer", "work_items:read"),
        revalidate,
        queryParams(listQuery),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const scope = c.get("areaScope");
          const { areaId, projectId, milestoneId, subAreaId, q, excludeId, ...rest } =
            c.req.valid("query");
          const { viewId, archived, ...query } = rest;
          if (areaId && !inScope(scope, areaId)) return c.json(notFound, 404);
          let filter = query.filter;
          if (viewId) {
            const [view] = await db
              .select({ filter: views.filter })
              .from(views)
              .where(and(eq(views.workspaceId, workspaceId), eq(views.id, viewId)));
            if (!view) return c.json(notFound, 404);
            filter = view.filter;
          }
          /** The work item an identifier names, also a former one (ADR 0114). */
          const identify = async (text: string) => {
            const ref = parseIdentifier(text);
            if (!ref) return undefined;
            const found = await resolveIdentifiers(db, workspaceId, [ref]);
            return found.values().next().value;
          };
          const search = q ? searchCondition(q, await identify(q)) : undefined;
          // A filter leaves out archived areas unless it names them; a list by area doesn't.
          const archivedAreas =
            filter && !areaId ? archivedAreaCondition(filter.areaIds) : undefined;
          const rows = await selectItems()
            .where(
              and(
                eq(workItems.workspaceId, workspaceId),
                ...(areaId ? [eq(workItems.areaId, areaId)] : []),
                ...(projectId ? [eq(workItems.projectId, projectId)] : []),
                ...(milestoneId ? [eq(workItems.milestoneId, milestoneId)] : []),
                ...(subAreaId ? [eq(workItems.subAreaId, subAreaId)] : []),
                ...(search ? [search, isNull(areas.archivedAt)] : []),
                ...(excludeId ? [ne(workItems.id, excludeId)] : []),
                archived === "true"
                  ? isNotNull(workItems.archivedAt)
                  : isNull(workItems.archivedAt),
                ...(archivedAreas ? [archivedAreas] : []),
                areaCondition(workItems.areaId, scope),
              ),
            )
            .orderBy(asc(areas.key), asc(workItems.number))
            .limit(q ? MAX_SEARCH_HITS : 100_000);
          const graph = await loadGraph(db, workspaceId);
          const listed = (await present(rows)).map((row) => ({
            ...row,
            ...derived(graph, row.id, scope),
          }));
          if (!filter) return c.json(listed);
          const context = { today: today(), userId: c.get("user").id };
          const named = filter.text ? await identify(filter.text) : undefined;
          const matches = (row: (typeof listed)[number]) =>
            matchesFilter(
              {
                ...row,
                ...(row.id === named && { alias: filter.text as string }),
                statusGroup: graph.nodes.get(row.id)?.statusGroup ?? "backlog",
                // Cancelled children count too (`childCount` leaves them out for progress).
                childCount: (graph.children.get(row.id) ?? []).filter(
                  (n) => inScope(scope, n.areaId) && !n.archived,
                ).length,
              },
              filter,
              context,
            );
          return c.json(listed.filter(matches));
        },
      )
      // What identifiers and ids in a text refer to (ADR 0114); unknown ones are left out.
      .post(
        "/:workspaceId/work-item-references",
        requireWorkspaceRole("viewer", "work_items:read"),
        jsonBody(references),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const { identifiers, ids } = c.req.valid("json");
          const named = await resolveIdentifiers(
            db,
            workspaceId,
            identifiers.map(parseIdentifier).filter((ref) => ref !== null),
          );
          const wanted = [...new Set([...ids.map((x) => x.toLowerCase()), ...named.values()])];
          const rows =
            wanted.length === 0
              ? []
              : await selectItems().where(
                  and(
                    eq(workItems.workspaceId, workspaceId),
                    inArray(workItems.id, wanted),
                    areaCondition(workItems.areaId, c.get("areaScope")),
                  ),
                );
          const byId = new Map(rows.map((row) => [row.id, row]));
          const answer = (ref: string, itemId: string | undefined) => {
            const row = itemId ? byId.get(itemId) : undefined;
            if (!row) return [];
            return [
              {
                ref,
                id: row.id,
                identifier: workItemIdentifier(row.areaKey, row.number),
                title: row.title,
                typeId: row.typeId,
                statusId: row.statusId,
                archived: row.archivedAt !== null || row.areaArchivedAt !== null,
              },
            ];
          };
          return c.json([
            ...identifiers.flatMap((ref) => {
              const parsed = parseIdentifier(ref);
              return answer(
                ref,
                parsed ? named.get(workItemIdentifier(parsed.key, parsed.number)) : undefined,
              );
            }),
            ...ids.flatMap((ref) => answer(ref, ref.toLowerCase())),
          ]);
        },
      )
      // Keys that former identifiers carry: using one again makes old references ambiguous.
      .get(
        "/:workspaceId/former-area-keys",
        requireWorkspaceRole("editor"),
        queryParams(z.object({ areaId: id.optional() })),
        async (c) => {
          const { areaId } = c.req.valid("query");
          const rows = await db
            .selectDistinct({ key: workItemFormerIdentifiers.key })
            .from(workItemFormerIdentifiers)
            .innerJoin(workItems, eq(workItems.id, workItemFormerIdentifiers.workItemId))
            .where(
              and(
                eq(workItemFormerIdentifiers.workspaceId, c.get("workspace").id),
                ...(areaId ? [ne(workItems.areaId, areaId)] : []),
              ),
            );
          return c.json(rows.map((row) => row.key));
        },
      )
      .post(
        "/:workspaceId/work-items",
        requireWorkspaceRole("editor", "work_items:write"),
        jsonBody(createWorkItem),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const scope = c.get("areaScope");
          const input = c.req.valid("json");
          const area = await findArea(workspaceId, input.areaId, scope);
          if (!area) return c.json(invalid("areaId"), 400);
          if (area.archivedAt) return c.json(areaArchived, 409);

          const config = await loadConfig(db, workspaceId);
          const type = findType(
            config,
            input.typeId ?? config.defaultTypes.get(area.id) ?? config.types[0]?.id ?? "",
          );
          if (!type) return c.json(invalid("typeId"), 400);
          if (!isAllowedInArea(config, area.id, type.id)) return c.json(typeNotAllowed, 422);
          const status = input.statusId
            ? type.statuses.find((s) => s.id === input.statusId)
            : type.statuses.find((s) => s.isDefault);
          if (!status) return c.json(invalid("statusId"), 400);

          if (input.subAreaId && !(await assignableSubArea(area.id, input.subAreaId)))
            return c.json(invalid("subAreaId"), 400);
          if (input.projectId && !(await assignableProject(workspaceId, input.projectId)))
            return c.json(invalid("projectId"), 400);
          if (
            input.milestoneId &&
            !(await assignableMilestone(workspaceId, input.milestoneId, {
              areaId: area.id,
              subAreaId: input.subAreaId ?? null,
            }))
          )
            return c.json(invalid("milestoneId"), 400);
          const weight = weightFor(config, area.id, type.id, input.weightStepId);
          if (!weight.ok) return c.json(weight.error, weight.status);
          if (input.assigneeId && !(await canBeAssigned(workspaceId, input.assigneeId)))
            return c.json(invalid("assigneeId", "Only owners and editors can be assigned."), 400);
          if (await unknownLabels(workspaceId, input.labelIds ?? []))
            return c.json(invalid("labelIds"), 400);
          if (!isDateOrderValid(input.startDate ?? null, input.dueDate ?? null))
            return c.json(
              {
                error: "invalid_dates" as const,
                message: "The due date can't be before the start date.",
              },
              400,
            );

          const values: AttributeValues = {
            description: input.description ?? "",
            assigneeId: input.assigneeId ?? null,
            startDate: input.startDate ?? null,
            dueDate: input.dueDate ?? null,
            priority: input.priority ?? "none",
            labelIds: input.labelIds ?? [],
            weightStepId: weight.stepId,
          };
          const forbidden = withNoScaleWeight(
            forbiddenWithValue(type.attributes, values),
            weight.noScale,
          );
          if (forbidden.length > 0) return c.json(forbiddenBody(type, forbidden), 422);
          const missing = missingRequired(type.attributes, values);
          if (missing.length > 0) return c.json(missingBody(type, missing), 422);

          if (input.parentId) {
            const parent = (await loadGraph(db, workspaceId)).nodes.get(input.parentId);
            if (!parent || !inScope(scope, parent.areaId)) return c.json(notFound, 404);
            if (parent.areaArchived) return c.json(areaArchived, 409);
            if (parent.archived) return c.json(workItemArchived, 409);
          }

          const actor = await memberActor(db, c.get("user"), c.get("token"));
          const created = await db.transaction(async (tx) => {
            if (
              input.parentId &&
              !(await lockScopedItems(tx, workspaceId, scope, [input.parentId]))
            )
              return null;
            return trackChanges(tx, workspaceId, actor, [input.parentId], async () => {
              const number = await nextNumber(tx, area.id);
              const [row] = await tx
                .insert(workItems)
                .values({
                  workspaceId,
                  areaId: area.id,
                  subAreaId: input.subAreaId ?? null,
                  projectId: input.projectId ?? null,
                  milestoneId: input.milestoneId ?? null,
                  number,
                  typeId: type.id,
                  statusId: status.id,
                  title: input.title,
                  description: input.description ?? "",
                  assigneeId: input.assigneeId ?? null,
                  startDate: input.startDate ?? null,
                  dueDate: input.dueDate ?? null,
                  priority: input.priority ?? "none",
                  weightStepId: weight.stepId,
                  parentId: input.parentId ?? null,
                  createdBy: c.get("user").id,
                })
                .returning({ id: workItems.id });
              if (!row) throw new Error("work item insert returned no row");
              await setLabels(tx, workspaceId, row.id, input.labelIds ?? []);
              await recordCreated(tx, workspaceId, row.id, actor);
              return row;
            });
          });
          if (!created) return c.json(notFound, 404);
          const item = await findItem(workspaceId, created.id, scope);
          if (!item) throw new Error("created work item not found");
          return c.json(await presentOne(item, c.get("token") !== undefined), 201);
        },
      )
      .get(
        "/:workspaceId/work-items/:workItemId",
        requireWorkspaceRole("viewer", "work_items:read"),
        async (c) => {
          const scope = c.get("areaScope");
          const item = await findItem(c.get("workspace").id, c.req.param("workItemId"), scope);
          if (!item) return c.json(notFound, 404);
          const graph = await loadGraph(db, c.get("workspace").id);
          return c.json({
            ...(await presentOne(item, c.get("token") !== undefined)),
            ...detailExtras(graph, item.id, scope),
          });
        },
      )
      .patch(
        "/:workspaceId/work-items/:workItemId",
        requireWorkspaceRole("editor", "work_items:write"),
        jsonBody(patchWorkItem),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const scope = c.get("areaScope");
          const item = await findItem(workspaceId, c.req.param("workItemId"), scope);
          if (!item) return c.json(notFound, 404);
          if (item.areaArchivedAt) return c.json(areaArchived, 409);
          if (item.archivedAt) return c.json(workItemArchived, 409);
          const input = c.req.valid("json");

          const config = await loadConfig(db, workspaceId);
          const currentType = findType(config, item.typeId);
          if (!currentType) throw new Error("work item without type");

          // Moving to another area: next number there, the sub-area is cleared.
          const moving = input.areaId !== undefined && input.areaId !== item.areaId;
          if (moving) {
            const target = await findArea(workspaceId, input.areaId as string, scope);
            if (!target) return c.json(invalid("areaId"), 400);
            if (target.archivedAt) return c.json(areaArchived, 409);
          }
          const areaId = moving ? (input.areaId as string) : item.areaId;

          const type = input.typeId !== undefined ? findType(config, input.typeId) : currentType;
          if (!type) return c.json(invalid("typeId"), 400);
          const typeChanged = type.id !== currentType.id;
          // The type must be allowed where the work item ends up; a move into an area that
          // doesn't allow it works only with a new type in the same request.
          if ((moving || typeChanged) && !isAllowedInArea(config, areaId, type.id))
            return c.json(typeNotAllowed, 422);

          const labelRows = await db
            .select({ labelId: workItemLabels.labelId })
            .from(workItemLabels)
            .where(eq(workItemLabels.workItemId, item.id));
          const before: AttributeValues = {
            description: item.description,
            assigneeId: item.assigneeId,
            startDate: item.startDate,
            dueDate: item.dueDate,
            priority: item.priority as AttributeValues["priority"],
            labelIds: labelRows.map((l) => l.labelId),
            weightStepId: item.weightStepId,
          };

          // A new type or area converts the work item first (status by group, forbidden values
          // cleared, weight only on the same scale); explicit values in the request win.
          let statusId = item.statusId;
          let base = before;
          let cleared: Attribute[] = [];
          let weightCleared = false;
          if (moving || typeChanged) {
            const plan = planConversion(
              {
                id: item.id,
                areaId: item.areaId,
                typeId: item.typeId,
                statusId: item.statusId,
                values: before,
              },
              currentType,
              type,
              effectiveScale(config, item.areaId, currentType.id)?.id ?? null,
              effectiveScale(config, areaId, type.id)?.id ?? null,
            );
            if (!plan) return c.json(invalid("typeId"), 400);
            statusId = plan.statusId;
            base = plan.values;
            cleared = plan.cleared;
            weightCleared = plan.weightCleared;
          }
          if (input.statusId !== undefined) {
            if (!statusBelongsToType(type, input.statusId)) return c.json(invalid("statusId"), 400);
            statusId = input.statusId;
          }

          let weightStepId = base.weightStepId;
          let noScale = false;
          if (input.weightStepId !== undefined) {
            const weight = weightFor(config, areaId, type.id, input.weightStepId);
            if (!weight.ok) return c.json(weight.error, weight.status);
            weightStepId = weight.stepId;
            noScale = weight.noScale;
          }
          const after: AttributeValues = {
            description: input.description ?? base.description,
            assigneeId: input.assigneeId !== undefined ? input.assigneeId : base.assigneeId,
            startDate: input.startDate !== undefined ? input.startDate : base.startDate,
            dueDate: input.dueDate !== undefined ? input.dueDate : base.dueDate,
            priority: input.priority ?? base.priority,
            labelIds: input.labelIds ?? base.labelIds,
            weightStepId,
          };
          const touched: Attribute[] = [
            ...(input.description !== undefined ? (["description"] as const) : []),
            ...(input.assigneeId !== undefined ? (["assignee"] as const) : []),
            ...(input.startDate !== undefined ? (["startDate"] as const) : []),
            ...(input.dueDate !== undefined ? (["dueDate"] as const) : []),
            ...(input.priority !== undefined ? (["priority"] as const) : []),
            ...(input.labelIds !== undefined ? (["labels"] as const) : []),
            ...(input.weightStepId !== undefined ? (["weight"] as const) : []),
          ];
          // Values the request sets can't be ones the type forbids.
          const forbidden = withNoScaleWeight(
            forbiddenWithValue(type.attributes, after).filter((a) => touched.includes(a)),
            noScale,
          );
          if (forbidden.length > 0) return c.json(forbiddenBody(type, forbidden), 422);
          // Required: refused where the request would clear a value; existing gaps stay. A
          // weight lost to another scale must be replaced in the same request.
          const missing = missingRequired(type.attributes, after).filter(
            (a) =>
              touched.includes(a) ||
              (a === "weight" && weightCleared && hasValue("weight", before)),
          );
          if (missing.length > 0) return c.json(missingBody(type, missing), 422);
          weightCleared = weightCleared && after.weightStepId === null;

          if (
            input.assigneeId &&
            input.assigneeId !== item.assigneeId &&
            !(await canBeAssigned(workspaceId, input.assigneeId))
          )
            return c.json(invalid("assigneeId", "Only owners and editors can be assigned."), 400);
          if (input.labelIds && (await unknownLabels(workspaceId, input.labelIds)))
            return c.json(invalid("labelIds"), 400);

          let subAreaId = moving ? null : item.subAreaId;
          if (input.subAreaId !== undefined) {
            if (
              input.subAreaId !== null &&
              !(input.subAreaId === item.subAreaId && !moving) &&
              !(await assignableSubArea(areaId, input.subAreaId))
            )
              return c.json(invalid("subAreaId"), 400);
            subAreaId = input.subAreaId;
          }

          // The project stays when the area changes; only a different project must be assignable.
          const projectId = input.projectId !== undefined ? input.projectId : item.projectId;
          if (
            projectId !== null &&
            projectId !== item.projectId &&
            !(await assignableProject(workspaceId, projectId))
          )
            return c.json(invalid("projectId"), 400);

          // A milestone never reaches beyond its area or sub-area: leaving it clears it.
          let milestoneId = input.milestoneId !== undefined ? input.milestoneId : item.milestoneId;
          if (milestoneId !== null) {
            const place = { areaId, subAreaId };
            if (input.milestoneId !== undefined && milestoneId !== item.milestoneId) {
              if (!(await assignableMilestone(workspaceId, milestoneId, place)))
                return c.json(invalid("milestoneId"), 400);
            } else if (!(await keepsMilestone(milestoneId, place))) {
              // Asking for a milestone that doesn't fit is an error, keeping it just ends.
              if (input.milestoneId !== undefined) return c.json(invalid("milestoneId"), 400);
              milestoneId = null;
            }
          }

          const { startDate, dueDate } = after;
          if (!isDateOrderValid(startDate, dueDate))
            return c.json(
              {
                error: "invalid_dates" as const,
                message: "The due date can't be before the start date.",
              },
              400,
            );

          const actor = await memberActor(db, c.get("user"), c.get("token"));
          const denied = await db.transaction(async (tx) => {
            // Archiving may have happened since the work item was read: it decides, locked.
            const [locked] = await tx
              .select({ archivedAt: workItems.archivedAt })
              .from(workItems)
              .where(eq(workItems.id, item.id))
              .for("update");
            if (!locked) return c.json(notFound, 404);
            if (locked.archivedAt) return c.json(workItemArchived, 409);
            const ids = [item.id];
            if (input.parentId !== undefined && item.parentId) ids.push(item.parentId);
            if (input.parentId) ids.push(input.parentId);
            if (!(await lockScopedItems(tx, workspaceId, scope, ids))) return c.json(notFound, 404);
            if (input.parentId !== undefined) {
              const check = checkParent(
                await loadGraph(tx, workspaceId),
                item.id,
                input.parentId,
                scope,
              );
              if (!check.ok) return c.json(check.body, check.status);
            }

            await trackChanges(
              tx,
              workspaceId,
              actor,
              [item.id, item.parentId, input.parentId],
              async () => {
                if (moving) await rememberIdentifier(tx, workspaceId, item.id);
                await tx
                  .update(workItems)
                  .set({
                    areaId,
                    ...(input.parentId !== undefined && { parentId: input.parentId }),
                    subAreaId,
                    projectId,
                    milestoneId,
                    ...(moving && { number: await nextNumber(tx, areaId) }),
                    typeId: type.id,
                    statusId,
                    weightStepId: after.weightStepId,
                    startDate,
                    dueDate,
                    description: after.description,
                    assigneeId: after.assigneeId,
                    priority: after.priority,
                    ...(input.title !== undefined && { title: input.title }),
                  })
                  .where(and(eq(workItems.workspaceId, workspaceId), eq(workItems.id, item.id)));
                if (input.labelIds || cleared.includes("labels"))
                  await setLabels(tx, workspaceId, item.id, [...after.labelIds]);
              },
            );
          });
          if (denied) return denied;
          const updated = await findItem(workspaceId, item.id, scope);
          if (!updated) throw new Error("updated work item not found");
          // A parent outside the token's scope isn't revealed.
          const { parentId } = derived(await loadGraph(db, workspaceId), updated.id, scope);
          return c.json({
            ...(await presentOne(updated, c.get("token") !== undefined)),
            parentId,
            weightCleared,
            clearedAttributes: cleared,
          });
        },
      )
      .delete(
        "/:workspaceId/work-items/:workItemId",
        requireWorkspaceRole("editor", "work_items:delete"),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const item = await findItem(workspaceId, c.req.param("workItemId"), c.get("areaScope"));
          if (!item) return c.json(notFound, 404);
          if (item.areaArchivedAt) return c.json(areaArchived, 409);
          const scope = c.get("areaScope");
          const actor = await memberActor(db, c.get("user"), c.get("token"));
          return db.transaction(async (tx) => {
            if (scope !== null) {
              // Lock the parent first to block new FK references, then prevent child moves.
              if (!(await lockScopedItems(tx, workspaceId, scope, [item.id])))
                return c.json(notFound, 404);
              const children = await tx
                .select({ areaId: workItems.areaId })
                .from(workItems)
                .where(and(eq(workItems.workspaceId, workspaceId), eq(workItems.parentId, item.id)))
                .for("update");
              if (children.some((child) => !inScope(scope, child.areaId)))
                return c.json(
                  {
                    error: "children_out_of_scope" as const,
                    message:
                      "This work item has children outside the token's scope; deleting it would detach them. Use a token for the whole workspace.",
                  },
                  409,
                );
            }
            // Children lose their parent, relations disappear: recorded on the work items left.
            const affected = await relatedIds(tx, [item.id]);
            await trackChanges(
              tx,
              workspaceId,
              actor,
              [...affected, item.parentId],
              () => tx.delete(workItems).where(eq(workItems.id, item.id)),
              { cascaded: true, cause: { kind: "work_item_deleted", name: item.title } },
            );
            return c.body(null, 204);
          });
        },
      )
      // Archiving is reversible and an edit (`work_items:write`); only finished work can be archived.
      .post(
        "/:workspaceId/work-items/:workItemId/archive",
        requireWorkspaceRole("editor", "work_items:write"),
        (c) => setArchived(c, true),
      )
      .post(
        "/:workspaceId/work-items/:workItemId/restore",
        requireWorkspaceRole("editor", "work_items:write"),
        (c) => setArchived(c, false),
      )

      // --- Labels --------------------------------------------------------------------
      .get("/:workspaceId/labels", requireWorkspaceRole("viewer", "work_items:read"), async (c) => {
        const workspaceId = c.get("workspace").id;
        const scope = c.get("areaScope");
        const [rows, counts] = await Promise.all([
          db
            .select({
              id: labels.id,
              name: labels.name,
              color: labels.color,
              description: labels.description,
            })
            .from(labels)
            .where(eq(labels.workspaceId, workspaceId))
            .orderBy(sql`lower(${labels.name})`),
          db
            .select({ id: workItemLabels.labelId, n: sql<number>`count(*)::int` })
            .from(workItemLabels)
            .innerJoin(workItems, eq(workItems.id, workItemLabels.workItemId))
            .where(
              and(
                eq(workItemLabels.workspaceId, workspaceId),
                areaCondition(workItems.areaId, scope),
              ),
            )
            .groupBy(workItemLabels.labelId),
        ]);
        const byLabel = new Map(counts.map((row) => [row.id, row.n]));
        return c.json(rows.map((row) => ({ ...row, workItemCount: byLabel.get(row.id) ?? 0 })));
      })
      .post(
        "/:workspaceId/labels",
        requireWorkspaceRole("editor", LABEL_WRITE),
        jsonBody(createLabel),
        async (c) => {
          const input = c.req.valid("json");
          try {
            const [created] = await db
              .insert(labels)
              .values({
                workspaceId: c.get("workspace").id,
                name: input.name,
                color: input.color ?? null,
                description: input.description?.trim() ?? "",
              })
              .returning({
                id: labels.id,
                name: labels.name,
                color: labels.color,
                description: labels.description,
              });
            if (!created) throw new Error("label insert returned no row");
            return c.json({ ...created, workItemCount: 0 }, 201);
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(labelNameTaken, 409);
          }
        },
      )
      .patch(
        "/:workspaceId/labels/:labelId",
        requireWorkspaceRole("editor", LABEL_WRITE),
        jsonBody(patchLabel),
        async (c) => {
          const labelId = c.req.param("labelId");
          if (!isUuid(labelId)) return c.json(notFound, 404);
          const input = c.req.valid("json");
          try {
            const [updated] = await db
              .update(labels)
              .set({
                ...(input.name !== undefined && { name: input.name }),
                ...(input.color !== undefined && { color: input.color }),
                ...(input.description !== undefined && { description: input.description.trim() }),
              })
              .where(and(eq(labels.workspaceId, c.get("workspace").id), eq(labels.id, labelId)))
              .returning({
                id: labels.id,
                name: labels.name,
                color: labels.color,
                description: labels.description,
              });
            if (!updated) return c.json(notFound, 404);
            return c.json(updated);
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(labelNameTaken, 409);
          }
        },
      )
      // Takes the label off every work item it is on.
      .delete(
        "/:workspaceId/labels/:labelId",
        requireWorkspaceRole("editor", LABEL_DELETE),
        async (c) => {
          const labelId = c.req.param("labelId");
          if (!isUuid(labelId)) return c.json(notFound, 404);
          const workspaceId = c.get("workspace").id;
          const actor = await memberActor(db, c.get("user"), c.get("token"));
          const deleted = await db.transaction(async (tx) => {
            const [label] = await tx
              .select({ name: labels.name })
              .from(labels)
              .where(and(eq(labels.workspaceId, workspaceId), eq(labels.id, labelId)));
            if (!label) return [];
            const onItems = await tx
              .select({ id: workItemLabels.workItemId })
              .from(workItemLabels)
              .where(eq(workItemLabels.labelId, labelId));
            return trackChanges(
              tx,
              workspaceId,
              actor,
              onItems.map((row) => row.id),
              () =>
                tx
                  .delete(labels)
                  .where(and(eq(labels.workspaceId, workspaceId), eq(labels.id, labelId)))
                  .returning({ id: labels.id }),
              { cascaded: true, cause: { kind: "label_deleted", name: label.name } },
            );
          });
          if (deleted.length === 0) return c.json(notFound, 404);
          return c.body(null, 204);
        },
      )
  );
}

// Labels are shared by every area: changing one changes work items outside a token's scope (ADR 0103).
const LABEL_WRITE = { claim: "work_items:write", wholeWorkspace: true } as const;
const LABEL_DELETE = { claim: "work_items:delete", wholeWorkspace: true } as const;

const labelNameTaken = {
  error: "name_taken" as const,
  message: "A label with this name already exists.",
};

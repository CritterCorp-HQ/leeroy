/**
 * Work item types, their statuses and attribute rules (LR-16), under `/workspaces/:workspaceId/…`.
 *
 * Everyone in the workspace reads; only owners change types, statuses and rules (they affect the
 * whole workspace). Changes that would leave work items invalid either migrate them in the same
 * transaction (archived areas included) or answer 409 with the numbers the dialog shows.
 */
import {
  type AreaScope,
  ATTRIBUTE_RULES,
  ATTRIBUTES,
  type Attribute,
  COLOR_NAMES,
  clearAttributes,
  hasValue,
  inScope,
  isCompleteMapping,
  isCompleteOrder,
  MAX_STATUSES_PER_TYPE,
  MAX_TYPES_PER_WORKSPACE,
  normalizeStatusName,
  normalizeTypeDescription,
  normalizeTypeName,
  resolveAttributeRules,
  STATUS_COLOR_NAMES,
  STATUS_GROUP_COLORS,
  STATUS_GROUPS,
  type StatusGroup,
  sortStatuses,
  statusDeletionBlock,
  TASK_STATUSES,
  TYPE_ICONS,
} from "@leeroy/core";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { memberActor } from "../activity/actor.ts";
import { beginTracking, itemIdsWhere } from "../activity/record.ts";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import {
  areas,
  areaTypes,
  githubConnections,
  intakes,
  statuses,
  workItems,
  workItemTypes,
} from "../db/schema.ts";
import { uniqueViolation } from "../lib/db-errors.ts";
import { areaCondition } from "../lib/scope.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody } from "../lib/validate.ts";
import {
  type Config,
  convertItems,
  findType,
  loadConfig,
  loadSnapshots,
  writePlan,
} from "./config.ts";

const id = z.string().refine(isUuid, "not an id");
const named = (normalize: (value: string) => string | null, what: string) =>
  z
    .string()
    .max(1000)
    .transform((value, ctx) => {
      const normalized = normalize(value);
      if (normalized === null) {
        ctx.addIssue({ code: "custom", message: `${what} is empty or too long` });
        return z.NEVER;
      }
      return normalized;
    });
const typeName = named(normalizeTypeName, "name");
const statusName = named(normalizeStatusName, "name");
const typeDescription = named(normalizeTypeDescription, "description");

const createType = z.object({
  name: typeName,
  icon: z.enum(TYPE_ICONS),
  color: z.enum(COLOR_NAMES),
  description: typeDescription.optional(),
  /** An existing type, or the standard set; default the standard set. */
  copyStatusesFrom: z.union([id, z.literal("standard")]).optional(),
  weightScaleId: id.nullable().optional(),
  attributes: z.partialRecord(z.enum(ATTRIBUTES), z.enum(ATTRIBUTE_RULES)).optional(),
});
const patchType = z.object({
  name: typeName.optional(),
  icon: z.enum(TYPE_ICONS).optional(),
  color: z.enum(COLOR_NAMES).optional(),
  description: typeDescription.optional(),
  attributes: z.partialRecord(z.enum(ATTRIBUTES), z.enum(ATTRIBUTE_RULES)).optional(),
  weightScaleId: id.nullable().optional(),
  /** Old weight step → step of the new scale (or none), for work items of the type. */
  stepMapping: z.record(id, id.nullable()).optional(),
  /** Confirms that values of newly forbidden attributes are cleared. */
  confirmClear: z.boolean().optional(),
});
const createStatus = z.object({
  name: statusName,
  group: z.enum(STATUS_GROUPS),
  color: z.enum(STATUS_COLOR_NAMES).optional(),
  isDefault: z.boolean().optional(),
});
const patchStatus = z.object({
  name: statusName.optional(),
  group: z.enum(STATUS_GROUPS).optional(),
  color: z.enum(STATUS_COLOR_NAMES).optional(),
  isDefault: z.boolean().optional(),
});
const deleteQuery = z.object({ targetTypeId: id.optional(), targetStatusId: id.optional() });
const idList = z.object({ ids: z.array(id).max(1000) });

const notFound = { error: "not_found" as const };
const nameTaken = {
  error: "name_taken" as const,
  message: "A type or status with this name already exists.",
};

/**
 * Types, statuses and scales apply to every area, so changing them needs the whole workspace
 * (ADR 0103). Reading the list and one type is open to a token limited to areas (ADR 0106): it
 * sees the types its areas allow, with counts of its areas only. Usage spans every area and stays
 * whole-workspace.
 */
const CONFIG_READ = { claim: "config:read", wholeWorkspace: true } as const;
const CONFIG_READ_SCOPED = "config:read" as const;
const CONFIG_WRITE = { claim: "config:write", wholeWorkspace: true } as const;

export function typeRoutes({
  db,
  mw: { requireUser, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  /** The API shape of a type: its configuration plus how much it is used. */
  async function presentTypes(workspaceId: string, scope: AreaScope = null) {
    const config = await loadConfig(db, workspaceId);
    const counts = await db
      .select({ typeId: workItems.typeId, n: sql<number>`count(*)::int` })
      .from(workItems)
      .where(and(eq(workItems.workspaceId, workspaceId), areaCondition(workItems.areaId, scope)))
      .groupBy(workItems.typeId);
    const byType = new Map(counts.map((row) => [row.typeId, row.n]));
    // With a scope: the types an area of the scope allows, or that its work items still have.
    const visible = (typeId: string) =>
      scope === null ||
      byType.has(typeId) ||
      config.areaTypes.some((a) => a.typeId === typeId && inScope(scope, a.areaId));
    return config.types
      .filter((type) => visible(type.id))
      .map((type) => ({ ...type, workItemCount: byType.get(type.id) ?? 0 }));
  }

  async function presentType(workspaceId: string, typeId: string, scope: AreaScope = null) {
    return (await presentTypes(workspaceId, scope)).find((t) => t.id === typeId);
  }

  /** Per attribute: how many work items of the type have a value, and how many lack one. */
  async function usage(workspaceId: string, typeId: string, config: Config) {
    const type = findType(config, typeId);
    if (!type) return null;
    const items = await loadSnapshots(
      db,
      and(eq(workItems.workspaceId, workspaceId), eq(workItems.typeId, typeId)),
    );
    const byStatus = new Map<string, number>();
    const byArea = new Map<string, number>();
    for (const item of items) {
      byStatus.set(item.statusId, (byStatus.get(item.statusId) ?? 0) + 1);
      byArea.set(item.areaId, (byArea.get(item.areaId) ?? 0) + 1);
    }
    const attributes = Object.fromEntries(
      ATTRIBUTES.map((attribute) => {
        const withValue = items.filter((item) => hasValue(attribute, item.values)).length;
        return [attribute, { withValue, missing: items.length - withValue }];
      }),
    );
    return {
      workItemCount: items.length,
      byStatus: type.statuses.map((s) => ({ statusId: s.id, count: byStatus.get(s.id) ?? 0 })),
      byArea: [...byArea].map(([areaId, count]) => ({ areaId, count })),
      attributes,
    };
  }

  return (
    new Hono<ApiEnv>()
      .use("*", requireUser)

      // --- Types -----------------------------------------------------------------
      .get(
        "/:workspaceId/work-item-types",
        requireWorkspaceRole("viewer", CONFIG_READ_SCOPED),
        async (c) => c.json(await presentTypes(c.get("workspace").id, c.get("areaScope"))),
      )
      .post(
        "/:workspaceId/work-item-types",
        requireWorkspaceRole("owner", CONFIG_WRITE),
        jsonBody(createType),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const input = c.req.valid("json");
          const config = await loadConfig(db, workspaceId);
          if (config.types.length >= MAX_TYPES_PER_WORKSPACE)
            return c.json(
              {
                error: "limit_reached" as const,
                message: `A workspace has at most ${MAX_TYPES_PER_WORKSPACE} types.`,
              },
              422,
            );
          const source = input.copyStatusesFrom ?? "standard";
          const template =
            source === "standard"
              ? TASK_STATUSES.map((s, index) => ({
                  name: s.name,
                  group: s.group as StatusGroup,
                  color: STATUS_GROUP_COLORS[s.group as StatusGroup],
                  isDefault: index === 0,
                }))
              : findType(config, source)?.statuses;
          if (!template) return c.json(invalidRef("copyStatusesFrom"), 400);
          if (input.weightScaleId && !config.scales.some((s) => s.id === input.weightScaleId))
            return c.json(invalidRef("weightScaleId"), 400);
          const scaleId = input.weightScaleId ?? null;
          const rules = resolveAttributeRules(input.attributes ?? {}, scaleId !== null);
          try {
            const created = await db.transaction(async (tx) => {
              const [row] = await tx
                .insert(workItemTypes)
                .values({
                  workspaceId,
                  name: input.name,
                  icon: input.icon,
                  color: input.color,
                  description: input.description ?? "",
                  attributeRules: rules,
                  weightScaleId: scaleId,
                  position: Math.max(-1, ...config.types.map((t) => t.position)) + 1,
                })
                .returning({ id: workItemTypes.id });
              if (!row) throw new Error("type insert returned no row");
              // A copy, not a link; the template's default status becomes the default.
              await tx.insert(statuses).values(
                template.map((s, position) => ({
                  workspaceId,
                  typeId: row.id,
                  name: s.name,
                  group: s.group,
                  color: s.color,
                  position,
                  isDefault: s.isDefault,
                })),
              );
              return row;
            });
            return c.json(await presentType(workspaceId, created.id), 201);
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(nameTaken, 409);
          }
        },
      )
      .get(
        "/:workspaceId/work-item-types/:typeId",
        requireWorkspaceRole("viewer", CONFIG_READ_SCOPED),
        async (c) => {
          const typeId = c.req.param("typeId");
          const type =
            isUuid(typeId) &&
            (await presentType(c.get("workspace").id, typeId, c.get("areaScope")));
          return type ? c.json(type) : c.json(notFound, 404);
        },
      )
      .get(
        "/:workspaceId/work-item-types/:typeId/usage",
        requireWorkspaceRole("viewer", CONFIG_READ),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const typeId = c.req.param("typeId");
          if (!isUuid(typeId)) return c.json(notFound, 404);
          const result = await usage(workspaceId, typeId, await loadConfig(db, workspaceId));
          return result ? c.json(result) : c.json(notFound, 404);
        },
      )
      .patch(
        "/:workspaceId/work-item-types/:typeId",
        requireWorkspaceRole("owner", CONFIG_WRITE),
        jsonBody(patchType),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const typeId = c.req.param("typeId");
          const config = await loadConfig(db, workspaceId);
          const type = isUuid(typeId) ? findType(config, typeId) : null;
          if (!type) return c.json(notFound, 404);
          const input = c.req.valid("json");

          // The new scale and rules: "weight forbidden" means no scale and vice versa.
          let scaleId = type.weightScale?.id ?? null;
          if (input.weightScaleId !== undefined) {
            if (input.weightScaleId && !config.scales.some((s) => s.id === input.weightScaleId))
              return c.json(invalidRef("weightScaleId"), 400);
            scaleId = input.weightScaleId;
          } else if (input.attributes?.weight === "forbidden") scaleId = null;
          const rules = resolveAttributeRules(
            { ...type.attributes, ...input.attributes },
            scaleId !== null,
          );

          const items = await loadSnapshots(
            db,
            and(eq(workItems.workspaceId, workspaceId), eq(workItems.typeId, type.id)),
          );

          // Newly forbidden attributes clear their values, after confirmation.
          const newlyForbidden = ATTRIBUTES.filter(
            (a) => rules[a] === "forbidden" && type.attributes[a] !== "forbidden",
          );
          const affected = Object.fromEntries(
            newlyForbidden
              .map((a) => [a, items.filter((item) => hasValue(a, item.values)).length] as const)
              .filter(([, n]) => n > 0),
          ) as Partial<Record<Attribute, number>>;
          if (Object.keys(affected).length > 0 && !input.confirmClear)
            return c.json(
              {
                error: "confirmation_required" as const,
                message: "Work items have values for attributes that become forbidden.",
                affected,
              },
              409,
            );

          // Another scale: weights of work items on the type's scale are mapped step by step.
          const oldScaleId = type.weightScale?.id ?? null;
          let mapping: Record<string, string | null> = {};
          const overridden = new Set(
            config.areaTypes
              .filter((a) => a.typeId === type.id && a.weightScaleId !== null)
              .map((a) => a.areaId),
          );
          if (oldScaleId && scaleId && oldScaleId !== scaleId) {
            const used = new Map<string, number>();
            for (const item of items) {
              if (item.values.weightStepId === null || overridden.has(item.areaId)) continue;
              used.set(item.values.weightStepId, (used.get(item.values.weightStepId) ?? 0) + 1);
            }
            const newScale = config.scales.find((s) => s.id === scaleId);
            mapping = input.stepMapping ?? {};
            if (
              used.size > 0 &&
              !isCompleteMapping(
                [...used.keys()],
                mapping,
                new Set(newScale?.steps.map((s) => s.id)),
                rules.weight !== "required",
              )
            ) {
              return c.json(
                {
                  error: "mapping_required" as const,
                  message: "Work items have weights that need a step of the new scale.",
                  steps: [...used].map(([stepId, count]) => ({
                    stepId,
                    count,
                    noneAllowed: rules.weight !== "required",
                  })),
                },
                input.stepMapping ? 422 : 409,
              );
            }
          }

          try {
            await db.transaction(async (tx) => {
              const tracking = await beginTracking(
                tx,
                c.get("workspace").id,
                await memberActor(tx, c.get("user"), c.get("token")),
                items.map((item) => item.id),
                { cascaded: true, cause: { kind: "type_changed", name: type.name } },
              );
              await tx
                .update(workItemTypes)
                .set({
                  ...(input.name !== undefined && { name: input.name }),
                  ...(input.icon !== undefined && { icon: input.icon }),
                  ...(input.color !== undefined && { color: input.color }),
                  ...(input.description !== undefined && { description: input.description }),
                  attributeRules: rules,
                  weightScaleId: scaleId,
                })
                .where(eq(workItemTypes.id, type.id));
              if (scaleId === null) {
                await tx
                  .update(areaTypes)
                  .set({ weightScaleId: null })
                  .where(eq(areaTypes.typeId, type.id));
              } else {
                // An override equal to the type's own scale is no override.
                await tx
                  .update(areaTypes)
                  .set({ weightScaleId: null })
                  .where(and(eq(areaTypes.typeId, type.id), eq(areaTypes.weightScaleId, scaleId)));
              }
              for (const item of items) {
                const clear = newlyForbidden.filter((a) => hasValue(a, item.values));
                let weightStepId = item.values.weightStepId;
                const mapped = weightStepId !== null && !overridden.has(item.areaId);
                if (mapped && oldScaleId && scaleId && oldScaleId !== scaleId)
                  weightStepId = mapping[weightStepId as string] ?? null;
                if (clear.length === 0 && weightStepId === item.values.weightStepId) continue;
                await writePlan(tx, workspaceId, item.id, {
                  typeId: item.typeId,
                  statusId: item.statusId,
                  values: {
                    ...clearAttributes(item.values, clear),
                    weightStepId: clear.includes("weight") ? null : weightStepId,
                  },
                  cleared: clear,
                  weightCleared: false,
                });
              }
              await tracking.finish();
            });
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(nameTaken, 409);
          }
          return c.json(await presentType(workspaceId, type.id));
        },
      )
      // Permanent. Its work items are converted to `targetTypeId` (as on a type change).
      .delete(
        "/:workspaceId/work-item-types/:typeId",
        requireWorkspaceRole("owner", CONFIG_WRITE),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const typeId = c.req.param("typeId");
          const config = await loadConfig(db, workspaceId);
          const type = isUuid(typeId) ? findType(config, typeId) : null;
          if (!type) return c.json(notFound, 404);
          const parsed = deleteQuery.safeParse(c.req.query());
          if (!parsed.success) return c.json({ error: "invalid_request" as const }, 400);
          if (config.types.length <= 1)
            return c.json(
              {
                error: "last_type" as const,
                message: "The last type of a workspace can't be deleted.",
              },
              409,
            );
          const [workItemCount] = await db
            .select({ n: sql<number>`count(*)::int` })
            .from(workItems)
            .where(eq(workItems.typeId, type.id));
          const [intakeCount] = await db
            .select({ n: sql<number>`count(*)::int` })
            .from(intakes)
            .where(eq(intakes.typeId, type.id));
          const [connectionCount] = await db
            .select({ n: sql<number>`count(*)::int` })
            .from(githubConnections)
            .where(eq(githubConnections.typeId, type.id));
          const count = {
            n: (workItemCount?.n ?? 0) + (intakeCount?.n ?? 0) + (connectionCount?.n ?? 0),
          };
          const target = parsed.data.targetTypeId
            ? findType(config, parsed.data.targetTypeId)
            : (config.types.find((t) => t.id !== type.id) ?? null);
          if ((count?.n ?? 0) > 0) {
            if (!parsed.data.targetTypeId)
              return c.json(
                {
                  error: "target_required" as const,
                  message: "Work items of this type need a target type.",
                  workItemCount: count?.n ?? 0,
                },
                409,
              );
            if (!target || target.id === type.id) return c.json(invalidRef("targetTypeId"), 400);
          }
          if (!target) return c.json(invalidRef("targetTypeId"), 400);

          await db.transaction(async (tx) => {
            const tracking = await beginTracking(
              tx,
              c.get("workspace").id,
              await memberActor(tx, c.get("user"), c.get("token")),
              await itemIdsWhere(tx, eq(workItems.typeId, type.id)),
              { cascaded: true, cause: { kind: "type_deleted", name: type.name } },
            );
            const afterAreaTypes = [...config.areaTypes];
            const typeAreas = config.areaTypes.filter((a) => a.typeId === type.id);
            const itemAreas = new Set([
              ...(
                await tx
                  .selectDistinct({ areaId: workItems.areaId })
                  .from(workItems)
                  .where(eq(workItems.typeId, type.id))
              ).map((r) => r.areaId),
              ...(
                await tx
                  .selectDistinct({ areaId: intakes.areaId })
                  .from(intakes)
                  .where(eq(intakes.typeId, type.id))
              ).map((r) => r.areaId),
              ...(
                await tx
                  .selectDistinct({ areaId: githubConnections.areaId })
                  .from(githubConnections)
                  .where(eq(githubConnections.typeId, type.id))
              ).map((r) => r.areaId),
            ]);
            const hasTarget = parsed.data.targetTypeId !== undefined;
            // The target becomes allowed where it is needed, and the default where this was.
            for (const area of typeAreas) {
              const needsTarget =
                hasTarget &&
                (itemAreas.has(area.areaId) || config.defaultTypes.get(area.areaId) === type.id);
              const otherAllowed = afterAreaTypes.some(
                (a) => a.areaId === area.areaId && a.typeId !== type.id,
              );
              if (!needsTarget && otherAllowed) continue;
              if (afterAreaTypes.some((a) => a.areaId === area.areaId && a.typeId === target.id))
                continue;
              const row = { areaId: area.areaId, typeId: target.id, weightScaleId: null };
              afterAreaTypes.push(row);
              await tx
                .insert(areaTypes)
                .values({ workspaceId, ...row })
                .onConflictDoNothing();
            }
            const after: Config = {
              ...config,
              areaTypes: afterAreaTypes.filter((a) => a.typeId !== type.id),
            };
            if ((count?.n ?? 0) > 0)
              await convertItems(tx, workspaceId, config, after, type.id, target.id);
            // Intakes and GitHub connections follow: the target type and its default status (as for
            // a new work item).
            const targetStatus = findType(config, target.id)?.statuses.find((s) => s.isDefault);
            if (targetStatus)
              await tx
                .update(intakes)
                .set({ typeId: target.id, statusId: targetStatus.id })
                .where(eq(intakes.typeId, type.id));
            if (targetStatus)
              await tx
                .update(githubConnections)
                .set({ typeId: target.id, statusId: targetStatus.id })
                .where(eq(githubConnections.typeId, type.id));
            // Areas whose default was this type: the target if given, else the first remaining.
            for (const area of typeAreas) {
              if (config.defaultTypes.get(area.areaId) !== type.id) continue;
              const next =
                hasTarget &&
                after.areaTypes.some((a) => a.areaId === area.areaId && a.typeId === target.id)
                  ? target.id
                  : (config.types.find((t) =>
                      after.areaTypes.some((a) => a.areaId === area.areaId && a.typeId === t.id),
                    )?.id ?? target.id);
              await tx.update(areas).set({ defaultTypeId: next }).where(eq(areas.id, area.areaId));
            }
            await tx.delete(workItemTypes).where(eq(workItemTypes.id, type.id));
            await tracking.finish();
          });
          return c.body(null, 204);
        },
      )
      .put(
        "/:workspaceId/work-item-type-order",
        requireWorkspaceRole("owner", CONFIG_WRITE),
        jsonBody(idList),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const { ids } = c.req.valid("json");
          const config = await loadConfig(db, workspaceId);
          if (
            !isCompleteOrder(
              config.types.map((t) => t.id),
              ids,
            )
          )
            return c.json({ error: "invalid_order" as const }, 400);
          await db.transaction(async (tx) => {
            for (const [position, typeId] of ids.entries())
              await tx
                .update(workItemTypes)
                .set({ position })
                .where(
                  and(eq(workItemTypes.workspaceId, workspaceId), eq(workItemTypes.id, typeId)),
                );
          });
          return c.json(await presentTypes(workspaceId));
        },
      )

      // --- Statuses --------------------------------------------------------------
      .post(
        "/:workspaceId/work-item-types/:typeId/statuses",
        requireWorkspaceRole("owner", CONFIG_WRITE),
        jsonBody(createStatus),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const typeId = c.req.param("typeId");
          const type = isUuid(typeId) ? findType(await loadConfig(db, workspaceId), typeId) : null;
          if (!type) return c.json(notFound, 404);
          const input = c.req.valid("json");
          if (type.statuses.length >= MAX_STATUSES_PER_TYPE)
            return c.json(
              {
                error: "limit_reached" as const,
                message: `A type has at most ${MAX_STATUSES_PER_TYPE} statuses.`,
              },
              422,
            );
          try {
            await db.transaction(async (tx) => {
              if (input.isDefault)
                await tx
                  .update(statuses)
                  .set({ isDefault: false })
                  .where(eq(statuses.typeId, type.id));
              const [last] = await tx
                .select({ max: sql<number>`coalesce(max(${statuses.position}), -1)::int` })
                .from(statuses)
                .where(eq(statuses.typeId, type.id));
              await tx.insert(statuses).values({
                workspaceId,
                typeId: type.id,
                name: input.name,
                group: input.group,
                color: input.color ?? STATUS_GROUP_COLORS[input.group],
                position: (last?.max ?? -1) + 1,
                isDefault: input.isDefault ?? false,
              });
            });
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(nameTaken, 409);
          }
          return c.json(await presentType(workspaceId, type.id), 201);
        },
      )
      .patch(
        "/:workspaceId/work-item-types/:typeId/statuses/:statusId",
        requireWorkspaceRole("owner", CONFIG_WRITE),
        jsonBody(patchStatus),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const typeId = c.req.param("typeId");
          const type = isUuid(typeId) ? findType(await loadConfig(db, workspaceId), typeId) : null;
          const status = type?.statuses.find((s) => s.id === c.req.param("statusId"));
          if (!type || !status) return c.json(notFound, 404);
          const input = c.req.valid("json");
          if (input.isDefault === false && status.isDefault)
            return c.json(
              {
                error: "default_required" as const,
                message: "A type needs a default status; make another one the default instead.",
              },
              422,
            );
          try {
            await db.transaction(async (tx) => {
              if (input.isDefault)
                await tx
                  .update(statuses)
                  .set({ isDefault: false })
                  .where(eq(statuses.typeId, type.id));
              await tx
                .update(statuses)
                .set({
                  ...(input.name !== undefined && { name: input.name }),
                  ...(input.group !== undefined && { group: input.group }),
                  ...(input.color !== undefined && { color: input.color }),
                  ...(input.isDefault && { isDefault: true }),
                })
                .where(eq(statuses.id, status.id));
            });
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(nameTaken, 409);
          }
          return c.json(await presentType(workspaceId, type.id));
        },
      )
      // Work items in the status move to `targetStatusId` of the same type, in one transaction.
      .delete(
        "/:workspaceId/work-item-types/:typeId/statuses/:statusId",
        requireWorkspaceRole("owner", CONFIG_WRITE),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const typeId = c.req.param("typeId");
          const type = isUuid(typeId) ? findType(await loadConfig(db, workspaceId), typeId) : null;
          const status = type?.statuses.find((s) => s.id === c.req.param("statusId"));
          if (!type || !status) return c.json(notFound, 404);
          const parsed = deleteQuery.safeParse(c.req.query());
          if (!parsed.success) return c.json({ error: "invalid_request" as const }, 400);
          const block = statusDeletionBlock(type.statuses, status.id);
          if (block)
            return c.json(
              {
                error: block,
                message:
                  block === "last_status"
                    ? "The last status of a type can't be deleted."
                    : "Make another status the default first.",
              },
              409,
            );
          const [count] = await db
            .select({ n: sql<number>`count(*)::int` })
            .from(workItems)
            .where(eq(workItems.statusId, status.id));
          // Intakes create work items in a status: they move with the work items.
          const [intakeCount] = await db
            .select({ n: sql<number>`count(*)::int` })
            .from(intakes)
            .where(eq(intakes.statusId, status.id));
          const [connectionCount] = await db
            .select({ n: sql<number>`count(*)::int` })
            .from(githubConnections)
            .where(eq(githubConnections.statusId, status.id));
          const affected = (count?.n ?? 0) + (intakeCount?.n ?? 0) + (connectionCount?.n ?? 0);
          const target = type.statuses.find((s) => s.id === parsed.data.targetStatusId);
          if (affected > 0) {
            if (!parsed.data.targetStatusId)
              return c.json(
                {
                  error: "target_required" as const,
                  message: "Work items in this status need a target status.",
                  workItemCount: affected,
                },
                409,
              );
            if (!target || target.id === status.id)
              return c.json(invalidRef("targetStatusId"), 400);
          }
          await db.transaction(async (tx) => {
            const tracking = await beginTracking(
              tx,
              c.get("workspace").id,
              await memberActor(tx, c.get("user"), c.get("token")),
              await itemIdsWhere(tx, eq(workItems.statusId, status.id)),
              { cascaded: true, cause: { kind: "status_deleted", name: status.name } },
            );
            if (target) {
              await tx
                .update(workItems)
                .set({ statusId: target.id })
                .where(eq(workItems.statusId, status.id));
              await tx
                .update(intakes)
                .set({ statusId: target.id })
                .where(eq(intakes.statusId, status.id));
              await tx
                .update(githubConnections)
                .set({ statusId: target.id })
                .where(eq(githubConnections.statusId, status.id));
            }
            await tx.delete(statuses).where(eq(statuses.id, status.id));
            await tracking.finish();
          });
          return c.body(null, 204);
        },
      )
      // The complete list; the groups keep their fixed order, so only the order within a group counts.
      .put(
        "/:workspaceId/work-item-types/:typeId/status-order",
        requireWorkspaceRole("owner", CONFIG_WRITE),
        jsonBody(idList),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const typeId = c.req.param("typeId");
          const type = isUuid(typeId) ? findType(await loadConfig(db, workspaceId), typeId) : null;
          if (!type) return c.json(notFound, 404);
          const { ids } = c.req.valid("json");
          if (
            !isCompleteOrder(
              type.statuses.map((s) => s.id),
              ids,
            )
          )
            return c.json({ error: "invalid_order" as const }, 400);
          const byId = new Map(type.statuses.map((s) => [s.id, s]));
          const ordered = sortStatuses(
            ids.map((statusId, position) => ({
              id: statusId,
              group: (byId.get(statusId) as { group: StatusGroup }).group,
              position,
            })),
          );
          await db.transaction(async (tx) => {
            for (const [position, status] of ordered.entries())
              await tx.update(statuses).set({ position }).where(eq(statuses.id, status.id));
          });
          return c.json(await presentType(workspaceId, type.id));
        },
      )
  );
}

const invalidRef = (field: string) => ({
  error: "invalid_reference" as const,
  field,
  message: "Unknown or not allowed here.",
});

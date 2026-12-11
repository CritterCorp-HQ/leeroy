/**
 * Weight scales (LR-17), under `/workspaces/:workspaceId/weight-scales`.
 *
 * Everyone in the workspace reads; owners create, edit and delete. Steps come as the complete
 * list (existing ones with `id`, new ones without; a missing step is deleted). Deleting a step in
 * use needs a replacement in `stepMapping`; without it the answer is 409 with the numbers.
 */
import {
  type AreaScope,
  inScope,
  MAX_UNIT_LENGTH,
  normalizeScaleName,
  normalizeUnit,
  type StepInput,
  validateSteps,
} from "@leeroy/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { memberActor } from "../activity/actor.ts";
import { beginTracking, itemIdsWhere } from "../activity/record.ts";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { areas, weightScales, weightSteps, workItems } from "../db/schema.ts";
import { uniqueViolation } from "../lib/db-errors.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody } from "../lib/validate.ts";
import { type Config, loadConfig } from "../types/config.ts";

const id = z.string().refine(isUuid, "not an id");
const scaleName = z
  .string()
  .max(1000)
  .transform((value, ctx) => {
    const normalized = normalizeScaleName(value);
    if (normalized === null) {
      ctx.addIssue({ code: "custom", message: "name must be 1–50 characters" });
      return z.NEVER;
    }
    return normalized;
  });
const unit = z
  .string()
  .max(1000)
  .transform((value, ctx) => {
    const normalized = normalizeUnit(value);
    if (normalized === null) {
      ctx.addIssue({ code: "custom", message: `unit has at most ${MAX_UNIT_LENGTH} characters` });
      return z.NEVER;
    }
    return normalized;
  });
const step = z.object({
  id: id.optional(),
  label: z.string().max(1000),
  value: z.number().nullable(),
});
const createScale = z.object({
  name: scaleName,
  unit: unit.optional(),
  steps: z.array(step).max(100),
});
const patchScale = z.object({
  name: scaleName.optional(),
  unit: unit.optional(),
  steps: z.array(step).max(100).optional(),
  stepMapping: z.record(id, id.nullable()).optional(),
});

const notFound = { error: "not_found" as const };
const nameTaken = {
  error: "name_taken" as const,
  message: "A weight scale with this name already exists.",
};
const stepsInvalid = (error: string) => ({
  error: "invalid_steps" as const,
  reason: error,
  message: "The steps of the scale are not valid.",
});

/**
 * Changing types, statuses and scales needs the whole workspace (ADR 0103). Reading scales is open
 * to a token limited to areas (ADR 0106): it sees the scales its areas' types use, and where they
 * are used only as far as its areas reach.
 */
const CONFIG_READ_SCOPED = "config:read" as const;
const CONFIG_WRITE = { claim: "config:write", wholeWorkspace: true } as const;

export function weightRoutes({
  db,
  mw: { requireUser, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  /** Where a scale is used: types with it, and area overrides. */
  const usageOf = (config: Config, scaleId: string) => ({
    types: config.types
      .filter((t) => t.weightScale?.id === scaleId)
      .map((t) => ({ id: t.id, name: t.name })),
    overrides: config.areaTypes
      .filter((a) => a.weightScaleId === scaleId)
      .map((a) => ({ areaId: a.areaId, typeId: a.typeId })),
  });

  async function present(workspaceId: string, scope: AreaScope = null) {
    const config = await loadConfig(db, workspaceId);
    if (scope === null)
      return config.scales.map((scale) => ({ ...scale, usage: usageOf(config, scale.id) }));
    const typeIds = new Set(
      config.areaTypes.filter((a) => inScope(scope, a.areaId)).map((a) => a.typeId),
    );
    const visible = {
      ...config,
      areaTypes: config.areaTypes.filter((a) => inScope(scope, a.areaId)),
    };
    const scoped = (scaleId: string) => {
      const usage = usageOf(visible, scaleId);
      return { ...usage, types: usage.types.filter((t) => typeIds.has(t.id)) };
    };
    return config.scales
      .map((scale) => ({ ...scale, usage: scoped(scale.id) }))
      .filter(({ usage }) => usage.types.length > 0 || usage.overrides.length > 0);
  }

  return new Hono<ApiEnv>()
    .use("*", requireUser)
    .get(
      "/:workspaceId/weight-scales",
      requireWorkspaceRole("viewer", CONFIG_READ_SCOPED),
      async (c) => c.json(await present(c.get("workspace").id, c.get("areaScope"))),
    )
    .get(
      "/:workspaceId/weight-scales/:weightScaleId",
      requireWorkspaceRole("viewer", CONFIG_READ_SCOPED),
      async (c) => {
        const scale = (await present(c.get("workspace").id, c.get("areaScope"))).find(
          (s) => s.id === c.req.param("weightScaleId"),
        );
        return scale ? c.json(scale) : c.json(notFound, 404);
      },
    )
    .post(
      "/:workspaceId/weight-scales",
      requireWorkspaceRole("owner", CONFIG_WRITE),
      jsonBody(createScale),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const input = c.req.valid("json");
        const checked = validateSteps(input.steps);
        if (!checked.ok) return c.json(stepsInvalid(checked.error), 422);
        try {
          const created = await db.transaction(async (tx) => {
            const [scale] = await tx
              .insert(weightScales)
              .values({ workspaceId, name: input.name, unit: input.unit ?? "" })
              .returning({ id: weightScales.id });
            if (!scale) throw new Error("scale insert returned no row");
            await tx.insert(weightSteps).values(
              checked.steps.map((s, position) => ({
                workspaceId,
                scaleId: scale.id,
                label: s.label,
                value: s.value,
                position,
              })),
            );
            return scale;
          });
          const scale = (await present(workspaceId)).find((s) => s.id === created.id);
          return c.json(scale, 201);
        } catch (error) {
          if (uniqueViolation(error) === null) throw error;
          return c.json(nameTaken, 409);
        }
      },
    )
    .patch(
      "/:workspaceId/weight-scales/:weightScaleId",
      requireWorkspaceRole("owner", CONFIG_WRITE),
      jsonBody(patchScale),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const config = await loadConfig(db, workspaceId);
        const scaleId = c.req.param("weightScaleId");
        const scale = isUuid(scaleId) ? config.scales.find((s) => s.id === scaleId) : undefined;
        if (!scale) return c.json(notFound, 404);
        const input = c.req.valid("json");

        let nextSteps: StepInput[] | null = null;
        let removed: string[] = [];
        let mapping: Record<string, string | null> = {};
        if (input.steps) {
          const ids = input.steps.flatMap((s) => (s.id ? [s.id] : []));
          if (
            new Set(ids).size !== ids.length ||
            !ids.every((stepId) => scale.steps.some((s) => s.id === stepId))
          )
            return c.json(
              { error: "invalid_reference" as const, field: "steps", message: "Unknown step." },
              400,
            );
          const checked = validateSteps(input.steps);
          if (!checked.ok) return c.json(stepsInvalid(checked.error), 422);
          nextSteps = checked.steps;
          removed = scale.steps.filter((s) => !ids.includes(s.id)).map((s) => s.id);

          if (removed.length > 0) {
            const rows = await db
              .select({ stepId: workItems.weightStepId, typeId: workItems.typeId })
              .from(workItems)
              .where(
                and(
                  eq(workItems.workspaceId, workspaceId),
                  inArray(workItems.weightStepId, removed),
                ),
              );
            const used = new Map<string, number>();
            const required = new Set<string>();
            for (const row of rows) {
              const stepId = row.stepId as string;
              used.set(stepId, (used.get(stepId) ?? 0) + 1);
              if (config.types.find((t) => t.id === row.typeId)?.attributes.weight === "required")
                required.add(stepId);
            }
            mapping = input.stepMapping ?? {};
            const problem = [...used.keys()].some((stepId) => {
              const target = mapping[stepId];
              if (target === undefined) return true;
              return target === null ? required.has(stepId) : !ids.includes(target);
            });
            if (problem)
              return c.json(
                {
                  error: "mapping_required" as const,
                  message: "Work items use steps that are deleted; choose a replacement.",
                  steps: [...used].map(([stepId, count]) => ({
                    stepId,
                    count,
                    noneAllowed: !required.has(stepId),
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
              workspaceId,
              await memberActor(tx, c.get("user"), c.get("token")),
              await itemIdsWhere(tx, inArray(workItems.weightStepId, removed)),
              { cascaded: true, cause: { kind: "weight_steps_changed", name: scale.name } },
            );
            if (input.name !== undefined || input.unit !== undefined)
              await tx
                .update(weightScales)
                .set({
                  ...(input.name !== undefined && { name: input.name }),
                  ...(input.unit !== undefined && { unit: input.unit }),
                })
                .where(eq(weightScales.id, scale.id));
            if (!nextSteps || !input.steps) return;
            for (const [oldId, newId] of Object.entries(mapping))
              if (removed.includes(oldId))
                await tx
                  .update(workItems)
                  .set({ weightStepId: newId })
                  .where(eq(workItems.weightStepId, oldId));
            if (removed.length > 0)
              await tx.delete(weightSteps).where(inArray(weightSteps.id, removed));
            // Labels are unique per scale: park the kept ones so swapping two labels works.
            await tx
              .update(weightSteps)
              .set({ label: sql`${weightSteps.id}::text` })
              .where(eq(weightSteps.scaleId, scale.id));
            for (const [position, next] of nextSteps.entries()) {
              const existing = input.steps[position]?.id;
              if (existing)
                await tx
                  .update(weightSteps)
                  .set({ label: next.label, value: next.value, position })
                  .where(eq(weightSteps.id, existing));
              else
                await tx.insert(weightSteps).values({
                  workspaceId,
                  scaleId: scale.id,
                  label: next.label,
                  value: next.value,
                  position,
                });
            }
            await tracking.finish();
          });
        } catch (error) {
          if (uniqueViolation(error) === null) throw error;
          return c.json(nameTaken, 409);
        }
        return c.json((await present(workspaceId)).find((s) => s.id === scale.id));
      },
    )
    .delete(
      "/:workspaceId/weight-scales/:weightScaleId",
      requireWorkspaceRole("owner", CONFIG_WRITE),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const config = await loadConfig(db, workspaceId);
        const scaleId = c.req.param("weightScaleId");
        const scale = isUuid(scaleId) ? config.scales.find((s) => s.id === scaleId) : undefined;
        if (!scale) return c.json(notFound, 404);
        const usage = usageOf(config, scale.id);
        if (usage.types.length > 0 || usage.overrides.length > 0) {
          const areaRows = await db
            .select({ id: areas.id, name: areas.name })
            .from(areas)
            .where(eq(areas.workspaceId, workspaceId));
          return c.json(
            {
              error: "scale_in_use" as const,
              message: "The scale is used by types or areas.",
              types: usage.types,
              overrides: usage.overrides.map((o) => ({
                ...o,
                areaName: areaRows.find((a) => a.id === o.areaId)?.name ?? "",
                typeName: config.types.find((t) => t.id === o.typeId)?.name ?? "",
              })),
            },
            409,
          );
        }
        await db.delete(weightScales).where(eq(weightScales.id, scale.id));
        return c.body(null, 204);
      },
    );
}

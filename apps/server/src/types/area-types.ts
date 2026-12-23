/**
 * Which types an area allows, its default type and its weight scale overrides (LR-16, LR-17).
 * Called by the area PATCH; the whole change runs in one transaction.
 */
import { firstAllowedType, isCompleteMapping } from "@leeroy/core";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "../activity/actor.ts";
import { beginTracking, itemIdsWhere } from "../activity/record.ts";
import type { Database } from "../db/client.ts";
import { areas, areaTypes, githubConnections, intakes, workItems } from "../db/schema.ts";
import { isUuid } from "../lib/uuid.ts";
import {
  type Config,
  convertItems,
  effectiveScale,
  findType,
  loadConfig,
  loadSnapshots,
  writePlan,
} from "./config.ts";

const id = z.string().refine(isUuid, "not an id");

/** The part of the area PATCH that concerns types. */
export const areaTypeFields = {
  allowedTypeIds: z.array(id).min(1).max(50).optional(),
  defaultTypeId: id.optional(),
  /** Removed type → a type that stays allowed; converts the area's work items of the removed type. */
  typeMigrations: z.record(id, id).optional(),
  /** Type → the area's scale for it (or `null` = as the type); owners only. */
  weightScaleOverrides: z.record(id, id.nullable()).optional(),
  /** Old weight step → new step or none, where a scale changes. */
  stepMapping: z.record(id, id.nullable()).optional(),
};
export type AreaTypeInput = {
  [K in keyof typeof areaTypeFields]: z.infer<(typeof areaTypeFields)[K]>;
};

export const hasAreaTypeChange = (input: AreaTypeInput) =>
  input.allowedTypeIds !== undefined ||
  input.defaultTypeId !== undefined ||
  input.weightScaleOverrides !== undefined;

type Failure = { status: 400 | 403 | 409 | 422; body: Record<string, unknown> };
const fail = (status: Failure["status"], error: string, message: string, extra = {}): Failure => ({
  status,
  body: { error, message, ...extra },
});

export async function applyAreaTypes(
  db: Database,
  workspaceId: string,
  areaId: string,
  input: AreaTypeInput,
  role: "owner" | "editor" | "viewer",
  actor: Actor,
): Promise<Failure | null> {
  const config = await loadConfig(db, workspaceId);
  const current = config.areaTypes.filter((a) => a.areaId === areaId);
  const currentIds = current.map((a) => a.typeId);

  const nextIds = [...new Set(input.allowedTypeIds ?? currentIds)];
  if (!nextIds.every((typeId) => findType(config, typeId)))
    return fail(400, "invalid_reference", "Unknown type.", { field: "allowedTypeIds" });
  const currentDefault = config.defaultTypes.get(areaId) ?? null;
  const nextDefault =
    input.defaultTypeId ??
    (currentDefault && nextIds.includes(currentDefault)
      ? currentDefault
      : firstAllowedType(new Set(nextIds), config.types));
  if (!nextDefault || !nextIds.includes(nextDefault))
    return fail(422, "default_not_allowed", "The default type must be one of the allowed types.");

  // Overrides: kept ones stay, the request changes them; only owners set them.
  const overrides = new Map(current.map((a) => [a.typeId, a.weightScaleId]));
  if (input.weightScaleOverrides) {
    if (role !== "owner") return fail(403, "forbidden", "Only owners set weight scale overrides.");
    for (const [typeId, scaleId] of Object.entries(input.weightScaleOverrides)) {
      const type = findType(config, typeId);
      if (!type || !nextIds.includes(typeId))
        return fail(400, "invalid_reference", "Unknown or not allowed type.", {
          field: "weightScaleOverrides",
        });
      if (scaleId !== null && !config.scales.some((s) => s.id === scaleId))
        return fail(400, "invalid_reference", "Unknown scale.", { field: "weightScaleOverrides" });
      // An area can only replace a scale, not give one to a type without or take it away.
      if (type.weightScale === null && scaleId !== null)
        return fail(422, "no_scale", "The type has no weight scale to replace.");
      overrides.set(typeId, scaleId === type.weightScale?.id ? null : scaleId);
    }
  }
  const nextRows = nextIds.map((typeId) => ({
    areaId,
    typeId,
    weightScaleId: overrides.get(typeId) ?? null,
  }));
  const after: Config = {
    ...config,
    areaTypes: [...config.areaTypes.filter((a) => a.areaId !== areaId), ...nextRows],
    defaultTypes: new Map(config.defaultTypes).set(areaId, nextDefault),
  };

  // Removed types with work items in this area need a type to convert them to.
  const removed = currentIds.filter((typeId) => !nextIds.includes(typeId));
  const migrations = input.typeMigrations ?? {};
  if (removed.length > 0) {
    const items = await loadSnapshots(
      db,
      and(
        eq(workItems.workspaceId, workspaceId),
        eq(workItems.areaId, areaId),
        inArray(workItems.typeId, removed),
      ),
    );
    const counts = new Map<string, number>();
    for (const item of items) counts.set(item.typeId, (counts.get(item.typeId) ?? 0) + 1);
    // Intakes of the area with a removed type need a type to move to as well.
    const intakeRows = await db
      .select({ typeId: intakes.typeId })
      .from(intakes)
      .where(and(eq(intakes.areaId, areaId), inArray(intakes.typeId, removed)));
    for (const row of intakeRows) counts.set(row.typeId, (counts.get(row.typeId) ?? 0) + 1);
    const connectionRows = await db
      .select({ typeId: githubConnections.typeId })
      .from(githubConnections)
      .where(and(eq(githubConnections.areaId, areaId), inArray(githubConnections.typeId, removed)));
    for (const row of connectionRows) counts.set(row.typeId, (counts.get(row.typeId) ?? 0) + 1);
    const missing = [...counts].filter(([typeId]) => {
      const target = migrations[typeId];
      return !target || !nextIds.includes(target);
    });
    if (missing.length > 0)
      return fail(
        input.typeMigrations ? 422 : 409,
        "migration_required",
        "Work items of removed types need a type that stays allowed.",
        { types: missing.map(([typeId, count]) => ({ typeId, count })) },
      );
  }

  // Kept types whose effective scale changes: the weights are mapped step by step.
  const mapping = input.stepMapping ?? {};
  const remaps = new Set<string>();
  const kept = nextIds.filter((typeId) => currentIds.includes(typeId));
  const used = new Map<string, { count: number; none: boolean }>();
  const changed = kept.filter(
    (typeId) =>
      effectiveScale(config, areaId, typeId)?.id !== effectiveScale(after, areaId, typeId)?.id,
  );
  if (changed.length > 0) {
    const items = await loadSnapshots(
      db,
      and(
        eq(workItems.workspaceId, workspaceId),
        eq(workItems.areaId, areaId),
        inArray(workItems.typeId, changed),
      ),
    );
    for (const item of items) {
      const stepId = item.values.weightStepId;
      if (stepId === null) continue;
      const entry = used.get(stepId) ?? { count: 0, none: true };
      entry.count += 1;
      if (findType(config, item.typeId)?.attributes.weight === "required") entry.none = false;
      used.set(stepId, entry);
      remaps.add(item.id);
    }
    const newSteps = new Set(
      changed.flatMap((t) => effectiveScale(after, areaId, t)?.steps.map((s) => s.id) ?? []),
    );
    const complete = isCompleteMapping([...used.keys()], mapping, newSteps, true);
    const noneOk = [...used].every(([stepId, e]) => mapping[stepId] !== null || e.none);
    if (used.size > 0 && !(complete && noneOk))
      return fail(
        input.stepMapping ? 422 : 409,
        "mapping_required",
        "Work items have weights that need a step of the new scale.",
        {
          steps: [...used].map(([stepId, e]) => ({ stepId, count: e.count, noneAllowed: e.none })),
        },
      );
  }

  await db.transaction(async (tx) => {
    const tracking = await beginTracking(
      tx,
      workspaceId,
      actor,
      await itemIdsWhere(
        tx,
        and(eq(workItems.workspaceId, workspaceId), eq(workItems.areaId, areaId)),
      ),
      { cascaded: true, cause: { kind: "area_types_changed", name: null } },
    );
    for (const from of removed) {
      const target = migrations[from];
      if (target) await convertItems(tx, workspaceId, config, after, from, target, areaId);
    }
    for (const from of removed) {
      const target = migrations[from];
      const status = target
        ? findType(after, target)?.statuses.find((s) => s.isDefault)
        : undefined;
      if (target && status)
        await tx
          .update(intakes)
          .set({ typeId: target, statusId: status.id })
          .where(and(eq(intakes.areaId, areaId), eq(intakes.typeId, from)));
      if (target && status)
        await tx
          .update(githubConnections)
          .set({ typeId: target, statusId: status.id })
          .where(and(eq(githubConnections.areaId, areaId), eq(githubConnections.typeId, from)));
    }
    await tx.delete(areaTypes).where(eq(areaTypes.areaId, areaId));
    await tx.insert(areaTypes).values(nextRows.map((row) => ({ workspaceId, ...row })));
    await tx.update(areas).set({ defaultTypeId: nextDefault }).where(eq(areas.id, areaId));
    if (remaps.size > 0) {
      const items = await loadSnapshots(
        tx,
        and(eq(workItems.workspaceId, workspaceId), inArray(workItems.id, [...remaps])),
      );
      for (const item of items) {
        const old = item.values.weightStepId;
        await writePlan(tx, workspaceId, item.id, {
          typeId: item.typeId,
          statusId: item.statusId,
          values: { ...item.values, weightStepId: old === null ? null : (mapping[old] ?? null) },
          cleared: [],
          weightCleared: false,
        });
      }
    }
    await tracking.finish();
  });
  return null;
}

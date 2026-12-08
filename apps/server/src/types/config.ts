/**
 * The type configuration of a workspace as the routes need it: types with their statuses and
 * rules, weight scales, and which types an area allows (with its scale override), plus the one
 * place work items are converted when that configuration changes (docs/domain/work-items.md).
 */
import {
  type Attribute,
  type AttributeRules,
  type AttributeValues,
  clearAttributes,
  effectiveScaleId,
  forbiddenWithValue,
  mapStatusOnTypeChange,
  type Priority,
  resolveAttributeRules,
  type StatusGroup,
  sortStatuses,
} from "@leeroy/core";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import {
  areas,
  areaTypes,
  statuses,
  weightScales,
  weightSteps,
  workItemLabels,
  workItems,
  workItemTypes,
} from "../db/schema.ts";

type Reader = Pick<Database, "select">;
type Writer = Pick<Database, "select" | "update" | "delete" | "insert">;

export interface LoadedStep {
  id: string;
  label: string;
  value: number | null;
}
export interface LoadedScale {
  id: string;
  name: string;
  unit: string;
  steps: LoadedStep[];
}
export interface LoadedStatus {
  id: string;
  name: string;
  group: StatusGroup;
  color: string;
  isDefault: boolean;
}
export interface LoadedType {
  id: string;
  name: string;
  icon: string;
  color: string;
  description: string;
  position: number;
  attributes: AttributeRules;
  statuses: LoadedStatus[];
  weightScale: LoadedScale | null;
}
export interface LoadedAreaType {
  areaId: string;
  typeId: string;
  /** The area's override; `null` = as the type. */
  weightScaleId: string | null;
}
export interface Config {
  types: LoadedType[];
  scales: LoadedScale[];
  areaTypes: LoadedAreaType[];
  /** Default type per area id. */
  defaultTypes: Map<string, string | null>;
}

export async function loadConfig(db: Reader, workspaceId: string): Promise<Config> {
  const [typeRows, statusRows, scaleRows, stepRows, areaTypeRows, areaRows] = await Promise.all([
    db
      .select()
      .from(workItemTypes)
      .where(eq(workItemTypes.workspaceId, workspaceId))
      .orderBy(asc(workItemTypes.position)),
    db.select().from(statuses).where(eq(statuses.workspaceId, workspaceId)),
    db
      .select()
      .from(weightScales)
      .where(eq(weightScales.workspaceId, workspaceId))
      .orderBy(asc(weightScales.createdAt), asc(weightScales.id)),
    db
      .select()
      .from(weightSteps)
      .where(eq(weightSteps.workspaceId, workspaceId))
      .orderBy(asc(weightSteps.position)),
    db
      .select({
        areaId: areaTypes.areaId,
        typeId: areaTypes.typeId,
        weightScaleId: areaTypes.weightScaleId,
      })
      .from(areaTypes)
      .where(eq(areaTypes.workspaceId, workspaceId)),
    db
      .select({ id: areas.id, defaultTypeId: areas.defaultTypeId })
      .from(areas)
      .where(eq(areas.workspaceId, workspaceId)),
  ]);
  const scales: LoadedScale[] = scaleRows.map((scale) => ({
    id: scale.id,
    name: scale.name,
    unit: scale.unit,
    steps: stepRows
      .filter((step) => step.scaleId === scale.id)
      .map((step) => ({ id: step.id, label: step.label, value: step.value })),
  }));
  const types: LoadedType[] = typeRows.map((type) => {
    const weightScale = scales.find((s) => s.id === type.weightScaleId) ?? null;
    return {
      id: type.id,
      name: type.name,
      icon: type.icon,
      color: type.color,
      description: type.description,
      position: type.position,
      attributes: resolveAttributeRules(type.attributeRules, weightScale !== null),
      statuses: sortStatuses(statusRows.filter((s) => s.typeId === type.id)).map((s) => ({
        id: s.id,
        name: s.name,
        group: s.group,
        color: s.color,
        isDefault: s.isDefault,
      })),
      weightScale,
    };
  });
  return {
    types,
    scales,
    areaTypes: areaTypeRows,
    defaultTypes: new Map(areaRows.map((a) => [a.id, a.defaultTypeId])),
  };
}

export const findType = (config: Config, typeId: string) =>
  config.types.find((t) => t.id === typeId) ?? null;

export const allowedTypeIds = (config: Config, areaId: string) =>
  config.areaTypes.filter((a) => a.areaId === areaId).map((a) => a.typeId);

export const isAllowedInArea = (config: Config, areaId: string, typeId: string) =>
  config.areaTypes.some((a) => a.areaId === areaId && a.typeId === typeId);

/** The scale weights of `typeId` in `areaId` are chosen from: the area's override, else the type's. */
export function effectiveScale(config: Config, areaId: string, typeId: string): LoadedScale | null {
  const type = findType(config, typeId);
  if (!type) return null;
  const override = config.areaTypes.find((a) => a.areaId === areaId && a.typeId === typeId);
  const id = effectiveScaleId(type.weightScale?.id ?? null, override?.weightScaleId ?? null);
  return id === null ? null : (config.scales.find((s) => s.id === id) ?? null);
}

// --- Conversion --------------------------------------------------------------------------------

/** What a work item has, for converting it. */
export interface ItemSnapshot {
  id: string;
  areaId: string;
  typeId: string;
  statusId: string;
  values: AttributeValues;
}

export interface ConversionPlan {
  typeId: string;
  statusId: string;
  values: AttributeValues;
  /** Attributes the target type forbids that had a value. */
  cleared: Attribute[];
  /** The weight had a value and was cleared because the scale differs (or weight is forbidden). */
  weightCleared: boolean;
}

/**
 * What happens to a work item that gets another type (or area): its status maps by group, values
 * the target forbids are cleared, the weight stays only on the very same scale. Required
 * attributes the item lacks stay gaps. `null` when the target type has no status.
 */
export function planConversion(
  item: ItemSnapshot,
  fromType: LoadedType,
  toType: LoadedType,
  fromScaleId: string | null,
  toScaleId: string | null,
): ConversionPlan | null {
  const group = fromType.statuses.find((s) => s.id === item.statusId)?.group ?? "backlog";
  const statusId = mapStatusOnTypeChange(group, toType.statuses);
  if (!statusId) return null;
  const cleared = forbiddenWithValue(toType.attributes, item.values);
  let values = clearAttributes(item.values, cleared);
  let weightCleared = cleared.includes("weight");
  if (values.weightStepId !== null && (fromScaleId === null || fromScaleId !== toScaleId)) {
    values = clearAttributes(values, ["weight"]);
    weightCleared = true;
    if (!cleared.includes("weight")) cleared.push("weight");
  }
  return { typeId: toType.id, statusId, values, cleared, weightCleared };
}

/** Loads work items (with labels) by a filter, as snapshots. */
export async function loadSnapshots(
  db: Reader,
  where: ReturnType<typeof and>,
): Promise<ItemSnapshot[]> {
  const rows = await db.select().from(workItems).where(where);
  if (rows.length === 0) return [];
  const labelRows = await db
    .select({ workItemId: workItemLabels.workItemId, labelId: workItemLabels.labelId })
    .from(workItemLabels)
    .where(
      inArray(
        workItemLabels.workItemId,
        rows.map((r) => r.id),
      ),
    );
  return rows.map((row) => ({
    id: row.id,
    areaId: row.areaId,
    typeId: row.typeId,
    statusId: row.statusId,
    values: {
      description: row.description,
      assigneeId: row.assigneeId,
      startDate: row.startDate,
      dueDate: row.dueDate,
      priority: row.priority as Priority,
      labelIds: labelRows.filter((l) => l.workItemId === row.id).map((l) => l.labelId),
      weightStepId: row.weightStepId,
    },
  }));
}

/** Writes a plan for one work item (type, status and the cleared values). */
export async function writePlan(
  tx: Writer,
  workspaceId: string,
  itemId: string,
  plan: ConversionPlan,
) {
  await tx
    .update(workItems)
    .set({
      typeId: plan.typeId,
      statusId: plan.statusId,
      description: plan.values.description,
      assigneeId: plan.values.assigneeId,
      startDate: plan.values.startDate,
      dueDate: plan.values.dueDate,
      priority: plan.values.priority,
      weightStepId: plan.values.weightStepId,
    })
    .where(and(eq(workItems.workspaceId, workspaceId), eq(workItems.id, itemId)));
  if (plan.values.labelIds.length === 0) {
    await tx.delete(workItemLabels).where(eq(workItemLabels.workItemId, itemId));
  }
}

/**
 * Converts all work items of `fromTypeId` (optionally only in one area) to `toTypeId`, archived
 * areas included. `config` describes the state after the change (scales per area). Returns how
 * many were converted.
 */
export async function convertItems(
  tx: Writer,
  workspaceId: string,
  before: Config,
  after: Config,
  fromTypeId: string,
  toTypeId: string,
  areaId?: string,
): Promise<number> {
  const from = findType(before, fromTypeId);
  const to = findType(after, toTypeId);
  if (!from || !to) throw new Error("conversion between unknown types");
  const snapshots = await loadSnapshots(
    tx,
    and(
      eq(workItems.workspaceId, workspaceId),
      eq(workItems.typeId, fromTypeId),
      ...(areaId ? [eq(workItems.areaId, areaId)] : []),
    ),
  );
  for (const item of snapshots) {
    const plan = planConversion(
      item,
      from,
      to,
      effectiveScale(before, item.areaId, fromTypeId)?.id ?? null,
      effectiveScale(after, item.areaId, toTypeId)?.id ?? null,
    );
    if (!plan) throw new Error("target type has no status");
    await writePlan(tx, workspaceId, item.id, plan);
  }
  return snapshots.length;
}

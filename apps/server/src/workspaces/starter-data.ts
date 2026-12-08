/**
 * What a new workspace starts with so it works before anyone configures it (vision principle 6):
 * the types task, issue and epic with Plane-like status sets, and a small/medium/large weight
 * scale. The migration `0001_areas_and_work_items.sql` creates the same for existing workspaces.
 */
import { STARTER_TYPES, STARTER_WEIGHT_SCALE, STATUS_GROUP_COLORS } from "@leeroy/core";
import type { Database } from "../db/client.ts";
import { statuses, weightScales, weightSteps, workItemTypes } from "../db/schema.ts";

export async function createStarterData(tx: Pick<Database, "insert">, workspaceId: string) {
  const [scale] = await tx
    .insert(weightScales)
    .values({ workspaceId, name: STARTER_WEIGHT_SCALE.name })
    .returning({ id: weightScales.id });
  if (!scale) throw new Error("weight scale insert returned no row");
  await tx.insert(weightSteps).values(
    STARTER_WEIGHT_SCALE.steps.map((step, position) => ({
      workspaceId,
      scaleId: scale.id,
      label: step.label,
      value: step.value,
      position,
    })),
  );

  for (const [position, type] of STARTER_TYPES.entries()) {
    const [created] = await tx
      .insert(workItemTypes)
      .values({
        workspaceId,
        name: type.name,
        icon: type.icon,
        color: type.color,
        weightScaleId: type.scale ? scale.id : null,
        position,
      })
      .returning({ id: workItemTypes.id });
    if (!created) throw new Error("work item type insert returned no row");
    await tx.insert(statuses).values(
      type.statuses.map((status, index) => ({
        workspaceId,
        typeId: created.id,
        name: status.name,
        group: status.group,
        color: STATUS_GROUP_COLORS[status.group],
        position: index,
        isDefault: index === 0,
      })),
    );
  }
}

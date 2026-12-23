import { type ItemRef, type ItemSnapshot, relationView, workItemIdentifier } from "@leeroy/core";
import { eq, inArray, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../db/client.ts";
import {
  areas,
  labels,
  milestones,
  projects,
  statuses,
  subAreas,
  users,
  weightSteps,
  workItemLabels,
  workItemRelations,
  workItems,
  workItemTypes,
} from "../db/schema.ts";

export type Reader = Pick<Database, "select">;

/** Identifier and title of work items, by id. */
export async function itemRefs(tx: Reader, ids: readonly string[]): Promise<Map<string, ItemRef>> {
  const refs = new Map<string, ItemRef>();
  if (ids.length === 0) return refs;
  const rows = await tx
    .select({
      id: workItems.id,
      title: workItems.title,
      number: workItems.number,
      areaKey: areas.key,
    })
    .from(workItems)
    .innerJoin(areas, eq(areas.id, workItems.areaId))
    .where(inArray(workItems.id, [...ids]));
  for (const row of rows)
    refs.set(row.id, {
      id: row.id,
      identifier: workItemIdentifier(row.areaKey, row.number),
      title: row.title,
    });
  return refs;
}

const named = <T extends { id: string | null; name: string | null }>(row: T) =>
  row.id !== null && row.name !== null ? { id: row.id, name: row.name } : null;

/** The tracked fields of the work items with display names resolved; missing ids are absent. */
export async function takeSnapshots(
  tx: Reader,
  ids: readonly string[],
): Promise<Map<string, ItemSnapshot>> {
  const result = new Map<string, ItemSnapshot>();
  if (ids.length === 0) return result;
  const list = [...ids];
  const parent = alias(workItems, "parent_item");
  const parentArea = alias(areas, "parent_area");
  const [rows, labelRows, relationRows, childRows] = await Promise.all([
    tx
      .select({
        id: workItems.id,
        number: workItems.number,
        title: workItems.title,
        description: workItems.description,
        priority: workItems.priority,
        startDate: workItems.startDate,
        dueDate: workItems.dueDate,
        areaId: areas.id,
        areaName: areas.name,
        areaKey: areas.key,
        subAreaId: subAreas.id,
        subAreaName: subAreas.name,
        projectId: projects.id,
        projectName: projects.name,
        milestoneId: milestones.id,
        milestoneName: milestones.name,
        milestoneAreaId: milestones.areaId,
        typeId: workItemTypes.id,
        typeName: workItemTypes.name,
        statusId: statuses.id,
        statusName: statuses.name,
        assigneeId: users.id,
        assigneeName: users.name,
        weightId: weightSteps.id,
        weightLabel: weightSteps.label,
        parentId: parent.id,
        parentTitle: parent.title,
        parentNumber: parent.number,
        parentAreaKey: parentArea.key,
      })
      .from(workItems)
      .innerJoin(areas, eq(areas.id, workItems.areaId))
      .innerJoin(workItemTypes, eq(workItemTypes.id, workItems.typeId))
      .innerJoin(statuses, eq(statuses.id, workItems.statusId))
      .leftJoin(subAreas, eq(subAreas.id, workItems.subAreaId))
      .leftJoin(projects, eq(projects.id, workItems.projectId))
      .leftJoin(milestones, eq(milestones.id, workItems.milestoneId))
      .leftJoin(users, eq(users.id, workItems.assigneeId))
      .leftJoin(weightSteps, eq(weightSteps.id, workItems.weightStepId))
      .leftJoin(parent, eq(parent.id, workItems.parentId))
      .leftJoin(parentArea, eq(parentArea.id, parent.areaId))
      .where(inArray(workItems.id, list)),
    tx
      .select({ workItemId: workItemLabels.workItemId, id: labels.id, name: labels.name })
      .from(workItemLabels)
      .innerJoin(labels, eq(labels.id, workItemLabels.labelId))
      .where(inArray(workItemLabels.workItemId, list)),
    tx
      .select({
        sourceId: workItemRelations.sourceId,
        targetId: workItemRelations.targetId,
        kind: workItemRelations.kind,
      })
      .from(workItemRelations)
      .where(
        or(inArray(workItemRelations.sourceId, list), inArray(workItemRelations.targetId, list)),
      ),
    tx
      .select({ id: workItems.id, parentId: workItems.parentId })
      .from(workItems)
      .where(inArray(workItems.parentId, list)),
  ]);
  const others = new Set<string>();
  for (const rel of relationRows) {
    others.add(rel.sourceId);
    others.add(rel.targetId);
  }
  for (const child of childRows) others.add(child.id);
  const refs = await itemRefs(tx, [...others]);

  for (const row of rows) {
    const itemRelations: ItemSnapshot["relations"] = [];
    for (const rel of relationRows) {
      const seen = relationView(rel, row.id);
      const item = seen && refs.get(seen.otherId);
      if (seen && item) itemRelations.push({ view: seen.view, item });
    }
    result.set(row.id, {
      id: row.id,
      title: row.title,
      description: row.description,
      area: {
        id: row.areaId,
        name: row.areaName,
        identifier: workItemIdentifier(row.areaKey, row.number),
      },
      subArea: named({ id: row.subAreaId, name: row.subAreaName }),
      project: named({ id: row.projectId, name: row.projectName }),
      // With its area, so a token limited to areas isn't told names from elsewhere.
      milestone:
        row.milestoneId !== null && row.milestoneName !== null
          ? { id: row.milestoneId, name: row.milestoneName, areaId: row.milestoneAreaId ?? "" }
          : null,
      type: { id: row.typeId, name: row.typeName },
      status: { id: row.statusId, name: row.statusName },
      priority: row.priority,
      assignee: named({ id: row.assigneeId, name: row.assigneeName }),
      startDate: row.startDate,
      dueDate: row.dueDate,
      weight: named({ id: row.weightId, name: row.weightLabel }),
      parent:
        row.parentId !== null && row.parentTitle !== null
          ? {
              id: row.parentId,
              title: row.parentTitle,
              identifier: workItemIdentifier(row.parentAreaKey ?? "", row.parentNumber ?? 0),
            }
          : null,
      labels: labelRows
        .filter((l) => l.workItemId === row.id)
        .map(({ id, name }) => ({ id, name })),
      relations: itemRelations,
      children: childRows
        .filter((c) => c.parentId === row.id)
        .flatMap((c) => {
          const ref = refs.get(c.id);
          return ref ? [ref] : [];
        }),
    });
  }
  return result;
}

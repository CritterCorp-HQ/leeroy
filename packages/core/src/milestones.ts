/** Rules for milestones within an area (docs/domain/structure.md, "Milestones", ADR 0112). Pure. */
import { emptyGroupCounts, type GroupCounts } from "./projects.ts";
import type { StatusGroup } from "./work-items.ts";

/** Where a milestone or a work item sits; `subAreaId` null = the area itself. */
export interface MilestonePlace {
  areaId: string;
  subAreaId: string | null;
}

/**
 * Whether a work item at `item` can be in a milestone of `milestone`: an area milestone takes the
 * area with all its sub-areas, a sub-area milestone only its sub-area.
 */
export const milestoneAccepts = (milestone: MilestonePlace, item: MilestonePlace) =>
  milestone.areaId === item.areaId &&
  (milestone.subAreaId === null || milestone.subAreaId === item.subAreaId);

/**
 * The work items per status group that make up a milestone's progress ("x of y done", read with
 * `projectProgress`). Unlike a project, archived completed work items keep counting, so archiving
 * finished work doesn't shrink the progress; other archived work items are left out.
 */
export function milestoneCounts(
  rows: readonly { group: StatusGroup; archived: boolean; n: number }[],
): GroupCounts {
  const counts = emptyGroupCounts();
  for (const row of rows)
    if (!row.archived || row.group === "completed") counts[row.group] += row.n;
  return counts;
}

export interface SortableMilestone {
  name: string;
  targetDate: string | null;
}

/** By target date (none last), then name, numbers in names by value (`1.2` before `1.10`). */
export function compareMilestones(a: SortableMilestone, b: SortableMilestone): number {
  if (a.targetDate !== b.targetDate) {
    if (a.targetDate === null) return 1;
    if (b.targetDate === null) return -1;
    return a.targetDate < b.targetDate ? -1 : 1;
  }
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
}

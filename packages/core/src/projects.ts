/** Rules for projects across areas (docs/domain/structure.md, "Projects"). Pure. */
import { nameIdentity } from "./structure.ts";
import { isDateOrderValid, STATUS_GROUPS, type StatusGroup } from "./work-items.ts";

/**
 * The fixed project status, as Plane's module status: not configurable and unrelated to work item
 * types and status groups. Set by hand only; progress never changes it.
 */
export const PROJECT_STATUSES = [
  "backlog",
  "planned",
  "in_progress",
  "paused",
  "completed",
  "cancelled",
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** Statuses of a project that is over: its target date is never shown as late. */
export const isFinishedProjectStatus = (status: ProjectStatus) =>
  status === "completed" || status === "cancelled";

/** Target date on or after the start date; either may be absent. */
export const isProjectDateOrderValid = isDateOrderValid;

/** Whether a project's target date is in the past (`today` is a `YYYY-MM-DD` calendar day). */
export const isTargetOverdue = (
  project: { status: ProjectStatus; targetDate: string | null },
  today: string,
) =>
  project.targetDate !== null &&
  project.targetDate < today &&
  !isFinishedProjectStatus(project.status);

/** What two project names must differ in (same rule as areas: case-insensitive after trimming). */
export const projectNameIdentity = nameIdentity;

/** Number of work items per status group. */
export type GroupCounts = Record<StatusGroup, number>;

export const emptyGroupCounts = (): GroupCounts => ({
  backlog: 0,
  unstarted: 0,
  started: 0,
  completed: 0,
  cancelled: 0,
});

export function addGroupCounts(a: GroupCounts, b: Partial<GroupCounts>): GroupCounts {
  const sum = emptyGroupCounts();
  for (const group of STATUS_GROUPS) sum[group] = a[group] + (b[group] ?? 0);
  return sum;
}

/** "x of y done": y is every work item except the cancelled ones, x the completed ones. */
export function projectProgress(counts: GroupCounts): { done: number; total: number } {
  const total = STATUS_GROUPS.reduce((sum, group) => sum + counts[group], 0) - counts.cancelled;
  return { done: counts.completed, total };
}

/** Statuses listed in the sidebar, in the order of the sidebar. */
export const SIDEBAR_PROJECT_STATUSES = ["in_progress", "paused", "planned", "backlog"] as const;

export interface SortableProject {
  name: string;
  status: ProjectStatus;
  targetDate: string | null;
}

/** The projects shown in the sidebar: by status, then target date (none last), then name. */
export function sidebarProjects<T extends SortableProject>(projects: readonly T[]): T[] {
  const rank = (status: ProjectStatus) =>
    (SIDEBAR_PROJECT_STATUSES as readonly ProjectStatus[]).indexOf(status);
  return projects
    .filter((project) => rank(project.status) >= 0)
    .sort(
      (a, b) =>
        rank(a.status) - rank(b.status) ||
        (a.targetDate === b.targetDate
          ? 0
          : a.targetDate === null
            ? 1
            : b.targetDate === null
              ? -1
              : a.targetDate < b.targetDate
                ? -1
                : 1) ||
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
}

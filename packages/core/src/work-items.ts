/** Rules for work items, their types, statuses and labels (docs/domain/work-items.md). Pure. */
import { normalizeName } from "./structure.ts";

export const MAX_TITLE_LENGTH = 255;
export const MAX_WORK_ITEM_DESCRIPTION_LENGTH = 50_000;
export const MAX_LABEL_NAME_LENGTH = 50;

/** Plane's status groups: what makes statuses of different types comparable. */
export const STATUS_GROUPS = ["backlog", "unstarted", "started", "completed", "cancelled"] as const;
export type StatusGroup = (typeof STATUS_GROUPS)[number];

/** Statuses of these groups count as done; the rest is open. */
export const isClosedGroup = (group: StatusGroup) => group === "completed" || group === "cancelled";

/** Most urgent first. */
export const PRIORITIES = ["urgent", "high", "medium", "low", "none"] as const;
export type Priority = (typeof PRIORITIES)[number];

/** Position of a priority in {@link PRIORITIES}: 0 is the most urgent. */
export const priorityRank = (priority: Priority) => PRIORITIES.indexOf(priority);

/** Trims a title; `null` if it is empty or longer than 255 characters. */
export function normalizeTitle(title: string): string | null {
  const normalized = title.trim();
  return normalized === "" || [...normalized].length > MAX_TITLE_LENGTH ? null : normalized;
}

/** Trims a label name and collapses whitespace; `null` if empty or longer than 50 characters. */
export const normalizeLabelName = (name: string) => normalizeName(name, MAX_LABEL_NAME_LENGTH);

/** Both are calendar days (`YYYY-MM-DD`) or absent; the due date may not be before the start. */
export function isDateOrderValid(start: string | null, due: string | null): boolean {
  return start === null || due === null || due >= start;
}

export interface StatusRef {
  id: string;
  group: StatusGroup;
  isDefault: boolean;
}

/**
 * The status a work item gets when its type changes: the first status of the same group in the
 * target type (`targetStatuses` in their order), otherwise the target's default status.
 */
export function mapStatusOnTypeChange(
  group: StatusGroup,
  targetStatuses: readonly StatusRef[],
): string | null {
  const sameGroup = targetStatuses.find((status) => status.group === group);
  return (sameGroup ?? targetStatuses.find((status) => status.isDefault))?.id ?? null;
}

export interface TypeRules {
  statuses: readonly { id: string }[];
  weightScale: { id: string; steps: readonly { id: string }[] } | null;
}

export const statusBelongsToType = (type: TypeRules, statusId: string) =>
  type.statuses.some((status) => status.id === statusId);

export const weightStepBelongsToType = (type: TypeRules, stepId: string) =>
  type.weightScale?.steps.some((step) => step.id === stepId) ?? false;

/** A sub-area is usable in an area when it is one of its own. */
export const subAreaBelongsToArea = (subArea: { areaId: string }, areaId: string) =>
  subArea.areaId === areaId;

/** What a type change does to the weight: it stays only on the very same scale. */
export function weightAfterTypeChange(
  from: TypeRules["weightScale"],
  to: TypeRules["weightScale"],
  stepId: string | null,
): { stepId: string | null; cleared: boolean } {
  if (stepId === null) return { stepId: null, cleared: false };
  if (from !== null && to !== null && from.id === to.id) return { stepId, cleared: false };
  return { stepId: null, cleared: true };
}

/** The identifier shown for a work item: its area's key and its number (`HL-42`). */
export const workItemIdentifier = (areaKey: string, number: number) => `${areaKey}-${number}`;

// --- Starter data ------------------------------------------------------------------------------

/** Plane's colors per status group, as Mantine color names. */
export const STATUS_GROUP_COLORS: Record<StatusGroup, string> = {
  backlog: "gray",
  unstarted: "dark",
  started: "orange",
  completed: "green",
  cancelled: "red",
};

export const STARTER_WEIGHT_SCALE = {
  name: "Size",
  steps: [
    { label: "Small", value: 1 },
    { label: "Medium", value: 2 },
    { label: "Large", value: 3 },
  ],
} as const;

/** The standard status set (Backlog, Todo, In Progress, Done, Cancelled); a new type can start from it. */
export const TASK_STATUSES = [
  { name: "Backlog", group: "backlog" },
  { name: "Todo", group: "unstarted" },
  { name: "In Progress", group: "started" },
  { name: "Done", group: "completed" },
  { name: "Cancelled", group: "cancelled" },
] as const satisfies readonly { name: string; group: StatusGroup }[];

/**
 * The types a new workspace starts with (ADR 0102). The first status of a set is the type's
 * default; the first type is the default type for new work items. `scale` says whether the type
 * uses {@link STARTER_WEIGHT_SCALE}; `icon` is a Tabler icon name.
 */
export const STARTER_TYPES = [
  { name: "Task", icon: "IconCircleCheck", color: "blue", scale: true, statuses: TASK_STATUSES },
  {
    name: "Issue",
    icon: "IconAlertCircle",
    color: "red",
    scale: false,
    statuses: [
      { name: "New", group: "backlog" },
      { name: "Investigating", group: "started" },
      { name: "Resolved", group: "completed" },
      { name: "Not a problem", group: "cancelled" },
    ],
  },
  { name: "Epic", icon: "IconStack2", color: "grape", scale: true, statuses: TASK_STATUSES },
] as const satisfies readonly {
  name: string;
  icon: string;
  color: string;
  scale: boolean;
  statuses: readonly { name: string; group: StatusGroup }[];
}[];

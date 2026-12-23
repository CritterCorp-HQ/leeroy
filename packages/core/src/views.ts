/**
 * Filters, display options and saved views over work items (docs/domain/views.md, ADR 0105).
 * Pure: the server filters with it, the web groups, sorts and nests with it, and public views
 * (LR-22) will use the same filter.
 */
import { MAX_NAME_LENGTH, nameIdentity, normalizeName } from "./structure.ts";
import {
  PRIORITIES,
  type Priority,
  priorityRank,
  STATUS_GROUPS,
  type StatusGroup,
} from "./work-items.ts";

export const MAX_VIEW_NAME_LENGTH = MAX_NAME_LENGTH;
export const normalizeViewName = (name: string) => normalizeName(name, MAX_VIEW_NAME_LENGTH);

/** At most this many saved views per workspace. */
export const MAX_VIEWS = 200;
/** At most this many values per filter attribute. */
export const MAX_FILTER_VALUES = 100;
export const MAX_FILTER_TEXT_LENGTH = 200;

/** Stands for the member looking at the view in `assigneeIds`, so one shared view fits everyone. */
export const ME = "me";

// --- Dates ---------------------------------------------------------------------------------------

/** Relative ranges, resolved against today; weeks start on Monday. */
export const DATE_PRESETS = [
  "none",
  "any",
  "past",
  "today",
  "this_week",
  "next_week",
  "this_month",
  "next_30_days",
] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];

/** A preset, or a range of calendar days (`YYYY-MM-DD`, both ends included, one may be open). */
export type DateFilter = { preset: DatePreset } | { from?: string; to?: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (value: unknown): value is string =>
  typeof value === "string" && DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

const parseDay = (date: string) => new Date(`${date}T00:00:00Z`);
const formatDay = (date: Date) => date.toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  const d = parseDay(date);
  d.setUTCDate(d.getUTCDate() + days);
  return formatDay(d);
}

/** The Monday of the week `date` is in. */
export function weekStart(date: string): string {
  const weekday = (parseDay(date).getUTCDay() + 6) % 7;
  return addDays(date, -weekday);
}

/**
 * The days a date filter matches: `none` (no date), `any` (some date) or a range whose open ends
 * are `null`.
 */
export function resolveDateFilter(
  filter: DateFilter,
  today: string,
): "none" | "any" | { from: string | null; to: string | null } {
  if (!("preset" in filter)) return { from: filter.from ?? null, to: filter.to ?? null };
  switch (filter.preset) {
    case "none":
    case "any":
      return filter.preset;
    case "past":
      return { from: null, to: addDays(today, -1) };
    case "today":
      return { from: today, to: today };
    case "this_week": {
      const monday = weekStart(today);
      return { from: monday, to: addDays(monday, 6) };
    }
    case "next_week": {
      const monday = addDays(weekStart(today), 7);
      return { from: monday, to: addDays(monday, 6) };
    }
    case "this_month": {
      const first = `${today.slice(0, 8)}01`;
      const next = parseDay(first);
      next.setUTCMonth(next.getUTCMonth() + 1);
      return { from: first, to: addDays(formatDay(next), -1) };
    }
    case "next_30_days":
      return { from: today, to: addDays(today, 30) };
  }
}

export function matchesDate(date: string | null, filter: DateFilter, today: string): boolean {
  const range = resolveDateFilter(filter, today);
  if (range === "none") return date === null;
  if (range === "any") return date !== null;
  if (date === null) return false;
  return (range.from === null || date >= range.from) && (range.to === null || date <= range.to);
}

// --- Filter --------------------------------------------------------------------------------------

/**
 * What a view shows. Every attribute that is set must match (AND); the values of one attribute
 * are alternatives (OR). `null` in a list stands for "none" (no sub-area, unassigned, …). An
 * empty filter matches every work item.
 */
export interface WorkItemFilter {
  /** Identifier or title contains (case-insensitive). */
  text?: string;
  areaIds?: string[];
  subAreaIds?: (string | null)[];
  projectIds?: (string | null)[];
  milestoneIds?: (string | null)[];
  typeIds?: string[];
  statusIds?: string[];
  statusGroups?: StatusGroup[];
  /** User ids, `null` for unassigned, {@link ME} for the member looking. */
  assigneeIds?: (string | null)[];
  priorities?: Priority[];
  /** Has at least one of these labels; `null`: has no label. */
  labelIds?: (string | null)[];
  /** Weight steps of any scale; `null`: no weight. */
  weightStepIds?: (string | null)[];
  startDate?: DateFilter;
  dueDate?: DateFilter;
  /** Has an open blocker. */
  blocked?: boolean;
  /** Is open and blocks an open work item. */
  blocking?: boolean;
  hasParent?: boolean;
  /** The parent is one of these work items. */
  parentIds?: string[];
  hasChildren?: boolean;
  /** Came in through an intake (any), or didn't. */
  fromIntake?: boolean;
  /** Came in through one of these intakes; `null`: not through an intake. */
  intakeIds?: (string | null)[];
  /** Mirrors a GitHub issue, or doesn't. */
  fromGithub?: boolean;
  /** Mirrors an issue of one of these repositories (GitHub's ids); `null`: of none. */
  githubRepoIds?: (string | null)[];
}

export const FILTER_KEYS = [
  "text",
  "areaIds",
  "subAreaIds",
  "projectIds",
  "milestoneIds",
  "typeIds",
  "statusIds",
  "statusGroups",
  "assigneeIds",
  "priorities",
  "labelIds",
  "weightStepIds",
  "startDate",
  "dueDate",
  "blocked",
  "blocking",
  "hasParent",
  "parentIds",
  "hasChildren",
  "fromIntake",
  "intakeIds",
  "fromGithub",
  "githubRepoIds",
] as const satisfies readonly (keyof WorkItemFilter)[];
export type FilterKey = (typeof FILTER_KEYS)[number];

/** What the filter needs to know about a work item. */
export interface FilterableItem {
  identifier: string;
  alias?: string;
  title: string;
  areaId: string;
  subAreaId: string | null;
  projectId: string | null;
  milestoneId: string | null;
  typeId: string;
  statusId: string;
  statusGroup: StatusGroup;
  assigneeId: string | null;
  priority: Priority;
  labelIds: readonly string[];
  weightStepId: string | null;
  startDate: string | null;
  dueDate: string | null;
  parentId: string | null;
  childCount: number;
  blocked: boolean;
  blocking: boolean;
  /** The intake the work item came in through; `null` if none (or the intake was deleted). */
  originIntakeId?: string | null;
  /** Came in through an intake, also one that was deleted since. */
  fromIntake?: boolean;
  /** The repository of the mirrored GitHub issue; `null` if there is none. */
  githubRepoId?: string | null;
}

export interface FilterContext {
  /** `YYYY-MM-DD`, for relative dates. */
  today: string;
  /** The member looking, for {@link ME}; `null` where nobody is signed in. */
  userId: string | null;
}

const oneOf = <T>(values: readonly T[] | undefined, value: T) =>
  values === undefined || values.includes(value);

export function matchesFilter(
  item: FilterableItem,
  filter: WorkItemFilter,
  context: FilterContext,
): boolean {
  if (filter.text !== undefined) {
    const text = filter.text.trim().toLowerCase();
    if (
      text !== "" &&
      !item.title.toLowerCase().includes(text) &&
      !item.identifier.toLowerCase().includes(text) &&
      // A former identifier that names this work item (ADR 0114).
      item.alias?.toLowerCase() !== text
    )
      return false;
  }
  if (!oneOf(filter.areaIds, item.areaId)) return false;
  if (!oneOf(filter.subAreaIds, item.subAreaId)) return false;
  if (!oneOf(filter.projectIds, item.projectId)) return false;
  if (!oneOf(filter.milestoneIds, item.milestoneId)) return false;
  if (!oneOf(filter.typeIds, item.typeId)) return false;
  if (!oneOf(filter.statusIds, item.statusId)) return false;
  if (!oneOf(filter.statusGroups, item.statusGroup)) return false;
  if (filter.assigneeIds !== undefined) {
    const matches = filter.assigneeIds.some((id) =>
      id === ME
        ? context.userId !== null && item.assigneeId === context.userId
        : item.assigneeId === id,
    );
    if (!matches) return false;
  }
  if (!oneOf(filter.priorities, item.priority)) return false;
  if (filter.labelIds !== undefined) {
    const matches = filter.labelIds.some((id) =>
      id === null ? item.labelIds.length === 0 : item.labelIds.includes(id),
    );
    if (!matches) return false;
  }
  if (!oneOf(filter.weightStepIds, item.weightStepId)) return false;
  if (filter.startDate && !matchesDate(item.startDate, filter.startDate, context.today))
    return false;
  if (filter.dueDate && !matchesDate(item.dueDate, filter.dueDate, context.today)) return false;
  if (filter.blocked !== undefined && item.blocked !== filter.blocked) return false;
  if (filter.blocking !== undefined && item.blocking !== filter.blocking) return false;
  if (filter.hasParent !== undefined && (item.parentId !== null) !== filter.hasParent) return false;
  if (filter.parentIds !== undefined && !filter.parentIds.includes(item.parentId ?? ""))
    return false;
  if (filter.hasChildren !== undefined && item.childCount > 0 !== filter.hasChildren) return false;
  if (filter.fromIntake !== undefined && (item.fromIntake ?? false) !== filter.fromIntake)
    return false;
  if (filter.intakeIds !== undefined) {
    const origin = item.originIntakeId ?? null;
    const fromIntake = item.fromIntake ?? origin !== null;
    const matches = filter.intakeIds.some((id) => (id === null ? !fromIntake : origin === id));
    if (!matches) return false;
  }
  const repoId = item.githubRepoId ?? null;
  if (filter.fromGithub !== undefined && (repoId !== null) !== filter.fromGithub) return false;
  if (!oneOf(filter.githubRepoIds, repoId)) return false;
  return true;
}

/** Whether the filter restricts anything. */
export const isEmptyFilter = (filter: WorkItemFilter) =>
  FILTER_KEYS.every((key) => filter[key] === undefined);

/** How many attributes the filter sets. */
export const filterCount = (filter: WorkItemFilter) =>
  FILTER_KEYS.filter((key) => filter[key] !== undefined).length;

/** The ids a filter refers to, per kind, for checking them against the workspace. */
export function filterReferences(filter: WorkItemFilter) {
  const ids = (values: readonly (string | null)[] | undefined) =>
    (values ?? []).filter((v): v is string => v !== null);
  return {
    areaIds: ids(filter.areaIds),
    subAreaIds: ids(filter.subAreaIds),
    projectIds: ids(filter.projectIds),
    milestoneIds: ids(filter.milestoneIds),
    typeIds: ids(filter.typeIds),
    statusIds: ids(filter.statusIds),
    assigneeIds: ids(filter.assigneeIds).filter((id) => id !== ME),
    labelIds: ids(filter.labelIds),
    weightStepIds: ids(filter.weightStepIds),
    parentIds: ids(filter.parentIds),
  };
}

type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 100;

function parseList<T>(
  value: unknown,
  key: string,
  valid: (v: unknown) => v is T,
): ParseResult<T[]> {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_FILTER_VALUES)
    return { ok: false, error: `${key} must be a list of 1–${MAX_FILTER_VALUES} values` };
  if (!value.every(valid)) return { ok: false, error: `${key} has an invalid value` };
  return { ok: true, value: [...new Set(value)] };
}

function parseDateFilter(value: unknown, key: string): ParseResult<DateFilter> {
  if (!isPlainObject(value)) return { ok: false, error: `${key} must be an object` };
  if ("preset" in value) {
    if (
      Object.keys(value).length !== 1 ||
      !(DATE_PRESETS as readonly unknown[]).includes(value.preset)
    )
      return { ok: false, error: `${key}.preset is unknown` };
    return { ok: true, value: { preset: value.preset as DatePreset } };
  }
  const { from, to, ...rest } = value;
  if (Object.keys(rest).length > 0) return { ok: false, error: `${key} has unknown fields` };
  if ((from !== undefined && !isDay(from)) || (to !== undefined && !isDay(to)))
    return { ok: false, error: `${key} needs calendar days (YYYY-MM-DD)` };
  if (from === undefined && to === undefined)
    return { ok: false, error: `${key} needs from, to or a preset` };
  if (from !== undefined && to !== undefined && to < from)
    return { ok: false, error: `${key}.to is before from` };
  return {
    ok: true,
    value: { ...(from !== undefined && { from }), ...(to !== undefined && { to }) },
  };
}

const nullableId = (v: unknown): v is string | null => v === null || isId(v);
const isGroup = (v: unknown): v is StatusGroup => (STATUS_GROUPS as readonly unknown[]).includes(v);
const isPriority = (v: unknown): v is Priority => (PRIORITIES as readonly unknown[]).includes(v);

/**
 * Checks a filter from outside (request, URL, stored view) and returns it in its canonical
 * shape: unknown keys, empty lists and wrong types are errors, duplicates are dropped.
 */
export function parseFilter(value: unknown): ParseResult<WorkItemFilter> {
  if (!isPlainObject(value)) return { ok: false, error: "the filter must be an object" };
  const filter: WorkItemFilter = {};
  for (const [key, raw] of Object.entries(value)) {
    if (raw === undefined) continue;
    let result: ParseResult<unknown>;
    switch (key as FilterKey) {
      case "text":
        result =
          typeof raw === "string" && raw.trim() !== "" && raw.length <= MAX_FILTER_TEXT_LENGTH
            ? { ok: true, value: raw.trim() }
            : { ok: false, error: `text must be 1–${MAX_FILTER_TEXT_LENGTH} characters` };
        break;
      case "areaIds":
      case "typeIds":
      case "statusIds":
      case "parentIds":
        result = parseList(raw, key, isId);
        break;
      case "subAreaIds":
      case "projectIds":
      case "milestoneIds":
      case "assigneeIds":
      case "labelIds":
      case "weightStepIds":
      case "intakeIds":
      case "githubRepoIds":
        result = parseList(raw, key, nullableId);
        break;
      case "statusGroups":
        result = parseList(raw, key, isGroup);
        break;
      case "priorities":
        result = parseList(raw, key, isPriority);
        break;
      case "startDate":
      case "dueDate":
        result = parseDateFilter(raw, key);
        break;
      case "blocked":
      case "blocking":
      case "hasParent":
      case "hasChildren":
      case "fromIntake":
      case "fromGithub":
        result =
          typeof raw === "boolean"
            ? { ok: true, value: raw }
            : { ok: false, error: `${key} must be true or false` };
        break;
      default:
        return { ok: false, error: `unknown filter ${key}` };
    }
    if (!result.ok) return result;
    (filter as Record<string, unknown>)[key] = result.value;
  }
  return { ok: true, value: filter };
}

// --- Display -------------------------------------------------------------------------------------

export const LAYOUTS = ["list", "board"] as const;
export type Layout = (typeof LAYOUTS)[number];

export const GROUP_BYS = [
  "status_group",
  "status",
  "priority",
  "assignee",
  "area",
  "sub_area",
  "project",
  "milestone",
  "type",
  "none",
] as const;
export type GroupBy = (typeof GROUP_BYS)[number];

/** Groupings whose value a drag on the board can change. */
export const DRAGGABLE_GROUP_BYS: readonly GroupBy[] = [
  "status_group",
  "status",
  "priority",
  "assignee",
];

export const ORDER_BYS = [
  "priority",
  "status",
  "due_date",
  "start_date",
  "created_at",
  "updated_at",
  "weight",
  "title",
] as const;
export type OrderBy = (typeof ORDER_BYS)[number];

/** Sub-work items: like any other (`flat`), under their parent (`nested`), or left out. */
export const SUB_ITEM_MODES = ["flat", "nested", "hidden"] as const;
export type SubItemMode = (typeof SUB_ITEM_MODES)[number];

export interface ViewDisplay {
  layout: Layout;
  groupBy: GroupBy;
  orderBy: OrderBy;
  subItems: SubItemMode;
  /** Groups without work items are shown (a board always shows status and priority columns). */
  showEmptyGroups: boolean;
}

export const DEFAULT_DISPLAY: ViewDisplay = {
  layout: "list",
  groupBy: "status_group",
  orderBy: "priority",
  subItems: "flat",
  showEmptyGroups: true,
};

const pick = <T extends string>(options: readonly T[], value: unknown, fallback: T): T =>
  (options as readonly unknown[]).includes(value) ? (value as T) : fallback;

/** Display options from outside; unknown or missing values fall back to the defaults. */
export function parseDisplay(value: unknown): ViewDisplay {
  const raw = isPlainObject(value) ? value : {};
  return {
    layout: pick(LAYOUTS, raw.layout, DEFAULT_DISPLAY.layout),
    groupBy: pick(GROUP_BYS, raw.groupBy, DEFAULT_DISPLAY.groupBy),
    orderBy: pick(ORDER_BYS, raw.orderBy, DEFAULT_DISPLAY.orderBy),
    subItems: pick(SUB_ITEM_MODES, raw.subItems, DEFAULT_DISPLAY.subItems),
    showEmptyGroups:
      typeof raw.showEmptyGroups === "boolean"
        ? raw.showEmptyGroups
        : DEFAULT_DISPLAY.showEmptyGroups,
  };
}

/** Whether `value` is a complete, valid display object (what the API accepts). */
export function isDisplay(value: unknown): value is ViewDisplay {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(DEFAULT_DISPLAY);
  if (Object.keys(value).some((key) => !keys.includes(key))) return false;
  const parsed = parseDisplay(value);
  return keys.every((key) => parsed[key as keyof ViewDisplay] === value[key]);
}

/** The groupings of a project page: everything but the project itself. */
export const PROJECT_GROUP_BYS: readonly GroupBy[] = GROUP_BYS.filter((g) => g !== "project");

/** What a project page shows to a member who has changed nothing. */
export const PROJECT_DEFAULT_DISPLAY: ViewDisplay = {
  layout: "list",
  groupBy: "area",
  orderBy: "status",
  subItems: "flat",
  showEmptyGroups: false,
};

/** Whether `value` is a complete display a project page can have. */
export const isProjectDisplay = (value: unknown): value is ViewDisplay =>
  isDisplay(value) && PROJECT_GROUP_BYS.includes(value.groupBy);

// --- Grouping, sorting, nesting ------------------------------------------------------------------

/** The key of the "none" group (no assignee, no project, …). */
export const NO_GROUP = "";

/** Statuses of different types with the same name and group share a column. */
export const statusColumnKey = (status: { name: string; group: StatusGroup }) =>
  `${status.group}:${nameIdentity(status.name)}`;

export interface GroupableItem {
  statusId: string;
  statusGroup: StatusGroup;
  priority: Priority;
  assigneeId: string | null;
  areaId: string;
  subAreaId: string | null;
  projectId: string | null;
  milestoneId: string | null;
  typeId: string;
}

/** The group a work item falls into; `statusKey` maps a status id to its column. */
export function groupKeyOf(
  item: GroupableItem,
  groupBy: GroupBy,
  statusKey: (statusId: string) => string = (id) => id,
): string {
  switch (groupBy) {
    case "status_group":
      return item.statusGroup;
    case "status":
      return statusKey(item.statusId);
    case "priority":
      return item.priority;
    case "assignee":
      return item.assigneeId ?? NO_GROUP;
    case "area":
      return item.areaId;
    case "sub_area":
      return item.subAreaId ?? NO_GROUP;
    case "project":
      return item.projectId ?? NO_GROUP;
    case "milestone":
      return item.milestoneId ?? NO_GROUP;
    case "type":
      return item.typeId;
    case "none":
      return NO_GROUP;
  }
}

export interface SortableItem {
  title: string;
  identifier: string;
  priority: Priority;
  startDate: string | null;
  dueDate: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A weight for sorting: the step's number, otherwise its position in the scale. */
export type WeightRank = number | null;

const nullsLast = (a: string | number | null, b: string | number | null, desc = false) => {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (a < b ? -1 : 1) * (desc ? -1 : 1);
};

/**
 * Compares two work items for `orderBy`: priority (most urgent first), status (by status group,
 * backlog first; needs `statusGroupOf`), dates (earliest first),
 * created/updated (newest first), weight (heaviest first), title (A–Z). Missing values go last;
 * ties fall back to priority and then the newest.
 */
export function compareItems<T extends SortableItem>(
  orderBy: OrderBy,
  weightOf: (item: T) => WeightRank = () => null,
  locale?: string,
  statusGroupOf: (item: T) => StatusGroup = () => "backlog",
) {
  const fallback = (a: T, b: T) =>
    priorityRank(a.priority) - priorityRank(b.priority) ||
    nullsLast(a.createdAt, b.createdAt, true) ||
    a.identifier.localeCompare(b.identifier);
  return (a: T, b: T): number => {
    switch (orderBy) {
      case "priority":
        return fallback(a, b);
      case "status":
        return (
          STATUS_GROUPS.indexOf(statusGroupOf(a)) - STATUS_GROUPS.indexOf(statusGroupOf(b)) ||
          fallback(a, b)
        );
      case "due_date":
        return nullsLast(a.dueDate, b.dueDate) || fallback(a, b);
      case "start_date":
        return nullsLast(a.startDate, b.startDate) || fallback(a, b);
      case "created_at":
        return nullsLast(a.createdAt, b.createdAt, true) || fallback(a, b);
      case "updated_at":
        return nullsLast(a.updatedAt, b.updatedAt, true) || fallback(a, b);
      case "weight":
        return nullsLast(weightOf(a), weightOf(b), true) || fallback(a, b);
      case "title":
        return a.title.localeCompare(b.title, locale) || fallback(a, b);
    }
  };
}

export interface NestableItem {
  id: string;
  parentId: string | null;
}

/**
 * Sorted work items with their depth: children right under their parent when the parent is in
 * `items` too, otherwise at the top level. `compare` orders each level.
 */
export function nestItems<T extends NestableItem>(
  items: readonly T[],
  compare: (a: T, b: T) => number,
): { item: T; depth: number }[] {
  const present = new Set(items.map((item) => item.id));
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  for (const item of items) {
    if (item.parentId !== null && present.has(item.parentId)) {
      children.set(item.parentId, [...(children.get(item.parentId) ?? []), item]);
    } else roots.push(item);
  }
  const result: { item: T; depth: number }[] = [];
  const seen = new Set<string>();
  const visit = (item: T, depth: number) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    result.push({ item, depth });
    for (const child of [...(children.get(item.id) ?? [])].sort(compare)) visit(child, depth + 1);
  };
  for (const root of [...roots].sort(compare)) visit(root, 0);
  return result;
}

/** The rows of one group for a display: sorted, then nested, flat or without sub-work items. */
export function arrangeItems<T extends NestableItem>(
  items: readonly T[],
  subItems: SubItemMode,
  compare: (a: T, b: T) => number,
): { item: T; depth: number }[] {
  if (subItems === "nested") return nestItems(items, compare);
  const shown = subItems === "hidden" ? items.filter((item) => item.parentId === null) : items;
  return [...shown].sort(compare).map((item) => ({ item, depth: 0 }));
}

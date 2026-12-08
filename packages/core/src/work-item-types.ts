/** Rules for configurable work item types, statuses and attributes (docs/domain/work-items.md). Pure. */
import { COLOR_NAMES, normalizeName } from "./structure.ts";
import {
  mapStatusOnTypeChange,
  type Priority,
  STATUS_GROUPS,
  type StatusGroup,
  type StatusRef,
} from "./work-items.ts";

export const MAX_TYPE_NAME_LENGTH = 50;
export const MAX_TYPE_DESCRIPTION_LENGTH = 255;
export const MAX_TYPES_PER_WORKSPACE = 50;
export const MAX_STATUS_NAME_LENGTH = 50;
export const MAX_STATUSES_PER_TYPE = 50;

/** The curated Tabler icons a type can use. */
export const TYPE_ICONS = [
  "IconCircleCheck",
  "IconAlertCircle",
  "IconStack2",
  "IconBug",
  "IconBulb",
  "IconRocket",
  "IconFlag",
  "IconStar",
  "IconHeart",
  "IconBookmark",
  "IconTool",
  "IconHome",
  "IconShoppingCart",
  "IconCalendarEvent",
  "IconClipboardList",
  "IconFileText",
  "IconMessage",
  "IconQuestionMark",
  "IconShieldCheck",
  "IconSettings",
  "IconServer",
  "IconCode",
  "IconPackage",
  "IconTruckDelivery",
  "IconMoneybag",
  "IconPlant",
  "IconCar",
  "IconPhone",
  "IconBolt",
  "IconTarget",
] as const;

/** Status colors: the Mantine colors of areas plus gray and dark (the group defaults). */
export const STATUS_COLOR_NAMES = [...COLOR_NAMES, "gray", "dark"] as const;

export const normalizeTypeName = (name: string) => normalizeName(name, MAX_TYPE_NAME_LENGTH);
export const normalizeStatusName = (name: string) => normalizeName(name, MAX_STATUS_NAME_LENGTH);

/** Trims a description; `null` if longer than 255 characters. */
export function normalizeTypeDescription(description: string): string | null {
  const normalized = description.trim();
  return [...normalized].length > MAX_TYPE_DESCRIPTION_LENGTH ? null : normalized;
}

// --- Attribute rules ---------------------------------------------------------------------------

/** The optional attributes a type configures; title, area, type and status are always required. */
export const ATTRIBUTES = [
  "description",
  "assignee",
  "startDate",
  "dueDate",
  "priority",
  "labels",
  "weight",
] as const;
export type Attribute = (typeof ATTRIBUTES)[number];

export const ATTRIBUTE_RULES = ["required", "allowed", "forbidden"] as const;
export type AttributeRule = (typeof ATTRIBUTE_RULES)[number];
export type AttributeRules = Record<Attribute, AttributeRule>;

/**
 * The rules of a type from what is stored (missing attributes are allowed). Without a weight
 * scale weight is forbidden; with one it is allowed or required, never forbidden.
 */
export function resolveAttributeRules(
  stored: Partial<Record<Attribute, AttributeRule>>,
  hasWeightScale: boolean,
): AttributeRules {
  const rules = Object.fromEntries(
    ATTRIBUTES.map((attribute) => [attribute, stored[attribute] ?? "allowed"]),
  ) as AttributeRules;
  rules.weight = !hasWeightScale
    ? "forbidden"
    : rules.weight === "required"
      ? "required"
      : "allowed";
  return rules;
}

/** The values of a work item the rules talk about. */
export interface AttributeValues {
  description: string;
  assigneeId: string | null;
  startDate: string | null;
  dueDate: string | null;
  priority: Priority;
  labelIds: readonly string[];
  weightStepId: string | null;
}

/** Whether the item has a value for the attribute ("required" means ≥ 1 label, a priority ≠ none). */
export function hasValue(attribute: Attribute, values: AttributeValues): boolean {
  switch (attribute) {
    case "description":
      return values.description.trim() !== "";
    case "assignee":
      return values.assigneeId !== null;
    case "startDate":
      return values.startDate !== null;
    case "dueDate":
      return values.dueDate !== null;
    case "priority":
      return values.priority !== "none";
    case "labels":
      return values.labelIds.length > 0;
    case "weight":
      return values.weightStepId !== null;
  }
}

/** Required attributes without a value. */
export const missingRequired = (rules: AttributeRules, values: AttributeValues): Attribute[] =>
  ATTRIBUTES.filter((a) => rules[a] === "required" && !hasValue(a, values));

/** Forbidden attributes that have a value (to be cleared). */
export const forbiddenWithValue = (rules: AttributeRules, values: AttributeValues): Attribute[] =>
  ATTRIBUTES.filter((a) => rules[a] === "forbidden" && hasValue(a, values));

/** Whether a write that sets `attribute` is refused by the rules. */
export const isForbidden = (rules: AttributeRules, attribute: Attribute) =>
  rules[attribute] === "forbidden";

/** The cleared value of an attribute (what "no value" is stored as). */
export const EMPTY_VALUES: AttributeValues = {
  description: "",
  assigneeId: null,
  startDate: null,
  dueDate: null,
  priority: "none",
  labelIds: [],
  weightStepId: null,
};

/** `values` with the given attributes cleared. */
export function clearAttributes(
  values: AttributeValues,
  attributes: readonly Attribute[],
): AttributeValues {
  const next = { ...values };
  for (const attribute of attributes) {
    switch (attribute) {
      case "description":
        next.description = "";
        break;
      case "assignee":
        next.assigneeId = null;
        break;
      case "startDate":
        next.startDate = null;
        break;
      case "dueDate":
        next.dueDate = null;
        break;
      case "priority":
        next.priority = "none";
        break;
      case "labels":
        next.labelIds = [];
        break;
      case "weight":
        next.weightStepId = null;
        break;
    }
  }
  return next;
}

// --- Statuses ----------------------------------------------------------------------------------

export interface OrderedStatus extends StatusRef {
  position: number;
}

const groupRank = (group: StatusGroup) => STATUS_GROUPS.indexOf(group);

/** Groups in their fixed order, statuses within a group by position. */
export function sortStatuses<T extends { group: StatusGroup; position: number }>(
  statuses: readonly T[],
): T[] {
  return [...statuses].sort(
    (a, b) => groupRank(a.group) - groupRank(b.group) || a.position - b.position,
  );
}

/**
 * The status work items move to when `deleting` is deleted: the first other status of the same
 * group, otherwise the type's default status (or the first one if the default is being deleted).
 */
export function suggestReplacementStatus(
  deleting: StatusRef,
  statuses: readonly OrderedStatus[],
): string | null {
  const others = sortStatuses(statuses).filter((s) => s.id !== deleting.id);
  return mapStatusOnTypeChange(deleting.group, others) ?? others[0]?.id ?? null;
}

/** Why a status can't be deleted right now, or `null`. */
export function statusDeletionBlock(
  statuses: readonly StatusRef[],
  statusId: string,
): "last_status" | "default_status" | null {
  if (statuses.length <= 1) return "last_status";
  return statuses.find((s) => s.id === statusId)?.isDefault ? "default_status" : null;
}

/** The type that becomes the area's default: the first of the allowed ones in workspace order. */
export function firstAllowedType(
  allowedTypeIds: ReadonlySet<string>,
  typesInOrder: readonly { id: string }[],
): string | null {
  return typesInOrder.find((type) => allowedTypeIds.has(type.id))?.id ?? null;
}

/** New order of ids from a complete list; `null` unless it holds exactly the current ids. */
export function isCompleteOrder(current: readonly string[], next: readonly string[]): boolean {
  return (
    current.length === next.length &&
    new Set(next).size === next.length &&
    next.every((id) => current.includes(id))
  );
}

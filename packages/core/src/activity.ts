/**
 * Activity of work items (docs/domain/activity.md, ADR 0108): what changed between two snapshots
 * of a work item, and how consecutive changes by the same actor are merged. Pure.
 */
import { RELATION_VIEWS, type RelationView } from "./relations.ts";

/** A named thing at the time of the change; the name is a snapshot (history stays history). */
export interface Ref {
  id: string;
  name: string;
}

/** A reference to another work item with a snapshot of its identifier and title. */
export interface ItemRef {
  id: string;
  identifier: string;
  title: string;
}

/** An area with the work item's identifier in it (it changes when the work item moves). */
export interface AreaRef extends Ref {
  identifier: string;
}

/** The fields of a work item that activity is recorded for, with display names resolved. */
export interface ItemSnapshot {
  id: string;
  title: string;
  description: string;
  area: AreaRef;
  subArea: Ref | null;
  project: Ref | null;
  /** With its area: the history of a work item that moved may name milestones elsewhere. */
  milestone: (Ref & { areaId: string }) | null;
  type: Ref;
  status: Ref;
  priority: string;
  assignee: Ref | null;
  startDate: string | null;
  dueDate: string | null;
  weight: Ref | null;
  parent: ItemRef | null;
  labels: Ref[];
  /** Relations from this work item's point of view. */
  relations: { view: RelationView; item: ItemRef }[];
  children: ItemRef[];
}

/** Fields that are one value replaced by another. */
export const SIMPLE_FIELDS = [
  "title",
  "description",
  "priority",
  "startDate",
  "dueDate",
  "type",
  "status",
  "assignee",
  "weight",
  "project",
  "milestone",
  "subArea",
  "area",
  "parent",
] as const;
export type SimpleField = (typeof SIMPLE_FIELDS)[number];

/** `labels` is a set difference, `relation` and `child` have one entry per other work item. */
export type ActivityField = SimpleField | "labels" | "relation" | "child";

export interface RelationValue {
  view: RelationView;
  item: ItemRef;
}
export interface LabelChange {
  added: Ref[];
  removed: Ref[];
}

/** One change: `from`/`to` are what the field's kind says (`null` = no value). */
export interface Change {
  field: ActivityField;
  /** The other work item of a `relation` or `child` change. */
  refItemId: string | null;
  from: unknown;
  to: unknown;
}

const byId = <T extends { id: string }>(list: readonly T[]) => new Map(list.map((e) => [e.id, e]));

function simpleValue(field: SimpleField, s: ItemSnapshot): unknown {
  switch (field) {
    case "title":
    case "description":
    case "priority":
    case "startDate":
    case "dueDate":
      return s[field];
    case "type":
    case "status":
    case "assignee":
    case "weight":
    case "project":
    case "milestone":
    case "subArea":
    case "area":
    case "parent":
      return s[field];
  }
}

/** Whether two values of a field are the same; names and titles are snapshots and don't count. */
export function sameValue(field: ActivityField, a: unknown, b: unknown): boolean {
  if (a === null || b === null || a === undefined || b === undefined)
    return (a ?? null) === (b ?? null);
  switch (field) {
    case "title":
    case "description":
    case "priority":
    case "startDate":
    case "dueDate":
      return a === b;
    case "area": {
      const x = a as AreaRef;
      const y = b as AreaRef;
      return x.id === y.id && x.identifier === y.identifier;
    }
    case "relation": {
      const x = a as RelationValue;
      const y = b as RelationValue;
      return x.view === y.view && x.item.id === y.item.id;
    }
    default:
      return (a as { id: string }).id === (b as { id: string }).id;
  }
}

/** The changes from `before` to `after` (the same work item), in a stable order. */
export function diffSnapshots(before: ItemSnapshot, after: ItemSnapshot): Change[] {
  const changes: Change[] = [];
  for (const field of SIMPLE_FIELDS) {
    const from = simpleValue(field, before);
    const to = simpleValue(field, after);
    if (!sameValue(field, from, to)) changes.push({ field, refItemId: null, from, to });
  }

  const beforeLabels = byId(before.labels);
  const afterLabels = byId(after.labels);
  const added = after.labels.filter((l) => !beforeLabels.has(l.id));
  const removed = before.labels.filter((l) => !afterLabels.has(l.id));
  if (added.length > 0 || removed.length > 0)
    changes.push({ field: "labels", refItemId: null, from: null, to: { added, removed } });

  const beforeRel = new Map(before.relations.map((r) => [r.item.id, r]));
  const afterRel = new Map(after.relations.map((r) => [r.item.id, r]));
  for (const id of new Set([...beforeRel.keys(), ...afterRel.keys()])) {
    const from = beforeRel.get(id) ?? null;
    const to = afterRel.get(id) ?? null;
    if (!sameValue("relation", from, to))
      changes.push({ field: "relation", refItemId: id, from, to });
  }

  const beforeChildren = byId(before.children);
  const afterChildren = byId(after.children);
  for (const id of new Set([...beforeChildren.keys(), ...afterChildren.keys()])) {
    const from = beforeChildren.get(id) ?? null;
    const to = afterChildren.get(id) ?? null;
    if (!sameValue("child", from, to)) changes.push({ field: "child", refItemId: id, from, to });
  }
  return changes;
}

/** Minutes within which consecutive changes of a field by the same actor are one entry. */
export const MERGE_WINDOW_MS = 60_000;
export const DESCRIPTION_MERGE_WINDOW_MS = 10 * 60_000;

export const mergeWindowMs = (field: ActivityField) =>
  field === "description" ? DESCRIPTION_MERGE_WINDOW_MS : MERGE_WINDOW_MS;

/** Whether a change made at `now` still extends an entry last touched at `touchedAt`. */
export const withinMergeWindow = (field: ActivityField, touchedAt: Date, now: Date) =>
  now.getTime() - touchedAt.getTime() <= mergeWindowMs(field);

/**
 * `newer` applied on top of the entry `older`: oldest old value, newest new value; labels as a
 * set difference. `null` when everything cancels out and the entry disappears.
 */
export function mergeChange(older: Change, newer: Change): Change | null {
  if (older.field === "labels" && newer.field === "labels") {
    const a = older.to as LabelChange;
    const b = newer.to as LabelChange;
    const addedByB = new Set(b.added.map((l) => l.id));
    const removedByB = new Set(b.removed.map((l) => l.id));
    const addedByA = new Set(a.added.map((l) => l.id));
    const removedByA = new Set(a.removed.map((l) => l.id));
    const added = [
      ...a.added.filter((l) => !removedByB.has(l.id)),
      ...b.added.filter((l) => !removedByA.has(l.id) && !addedByA.has(l.id)),
    ];
    const removed = [
      ...a.removed.filter((l) => !addedByB.has(l.id)),
      ...b.removed.filter((l) => !addedByA.has(l.id) && !removedByA.has(l.id)),
    ];
    if (added.length === 0 && removed.length === 0) return null;
    return { field: "labels", refItemId: null, from: null, to: { added, removed } };
  }
  if (sameValue(older.field, older.from, newer.to)) return null;
  return { ...newer, from: older.from };
}

/** Validates a stored relation view when reading entries back. */
export const isRelationView = (value: unknown): value is RelationView =>
  typeof value === "string" && (RELATION_VIEWS as readonly string[]).includes(value);

/** Comments are Markdown like descriptions, at most this many characters. */
export const MAX_COMMENT_LENGTH = 10_000;

/** "(edited)" is shown only for edits later than this after the comment was written. */
export const COMMENT_EDITED_AFTER_MS = 5 * 60_000;
/** Within this time after writing, a comment disappears without a trace when deleted. */
export const COMMENT_TRACELESS_DELETE_MS = 60 * 60_000;

/** The comment text trimmed, or `null` when empty or too long. */
export function normalizeComment(value: string): string | null {
  const text = value.trim();
  return text.length === 0 || text.length > MAX_COMMENT_LENGTH ? null : text;
}

export const isEditedMarkerShown = (createdAt: Date, editedAt: Date | null) =>
  editedAt !== null && editedAt.getTime() - createdAt.getTime() > COMMENT_EDITED_AFTER_MS;

export const deletesWithoutTrace = (createdAt: Date, now: Date) =>
  now.getTime() - createdAt.getTime() <= COMMENT_TRACELESS_DELETE_MS;

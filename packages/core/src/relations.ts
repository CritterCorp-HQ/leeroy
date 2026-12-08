/** Rules for parents and relations between work items (docs/domain/work-items.md#relations). Pure. */
import { isClosedGroup, type StatusGroup } from "./work-items.ts";

/** What is stored in `work_item_relations`; `relates_to` is symmetric, the others point from source to target. */
export const RELATION_KINDS = ["blocks", "relates_to", "duplicate_of"] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];

/** A relation from one work item's point of view. */
export const RELATION_VIEWS = [
  "blocked_by",
  "blocks",
  "relates_to",
  "duplicate_of",
  "duplicated_by",
] as const;
export type RelationView = (typeof RELATION_VIEWS)[number];

export interface StoredRelation {
  sourceId: string;
  targetId: string;
  kind: RelationKind;
}

/** The stored row for a relation: `relates_to` is kept once with the smaller id as source. */
export function canonicalRelation(
  kind: RelationKind,
  fromId: string,
  toId: string,
): StoredRelation {
  if (kind === "relates_to" && toId < fromId) return { sourceId: toId, targetId: fromId, kind };
  return { sourceId: fromId, targetId: toId, kind };
}

/** How `itemId` sees a stored relation, with the id of the other work item. */
export function relationView(
  relation: StoredRelation,
  itemId: string,
): { view: RelationView; otherId: string } | null {
  const outgoing = relation.sourceId === itemId;
  if (!outgoing && relation.targetId !== itemId) return null;
  const otherId = outgoing ? relation.targetId : relation.sourceId;
  switch (relation.kind) {
    case "blocks":
      return { view: outgoing ? "blocks" : "blocked_by", otherId };
    case "duplicate_of":
      return { view: outgoing ? "duplicate_of" : "duplicated_by", otherId };
    case "relates_to":
      return { view: "relates_to", otherId };
  }
}

/** Whether `to` can be reached from `from` along `edges` (`[source, target]`). */
export function isReachable(
  edges: readonly (readonly [string, string])[],
  from: string,
  to: string,
): boolean {
  const next = new Map<string, string[]>();
  for (const [source, target] of edges) next.set(source, [...(next.get(source) ?? []), target]);
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    if (current === to) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    stack.push(...(next.get(current) ?? []));
  }
  return false;
}

/** Adding `source → target` closes a cycle when `source` is already reachable from `target`. */
export const createsCycle = (
  edges: readonly (readonly [string, string])[],
  source: string,
  target: string,
) => isReachable(edges, target, source);

/**
 * Whether `parentId` may become the parent of `itemId`: not the item itself and none of its
 * descendants. `parentOf` maps every work item to its parent (or absent).
 */
export function parentCreatesCycle(
  parentOf: ReadonlyMap<string, string | null>,
  itemId: string,
  parentId: string,
): boolean {
  const seen = new Set<string>();
  let current: string | null | undefined = parentId;
  while (current != null && !seen.has(current)) {
    if (current === itemId) return true;
    seen.add(current);
    current = parentOf.get(current);
  }
  return false;
}

/** The kinds whose direction matters for cycle checks. */
export const isDirectedKind = (kind: RelationKind) => kind !== "relates_to";

/** Blocked while at least one blocker is open. */
export const isBlocked = (blockerGroups: readonly StatusGroup[]) =>
  blockerGroups.some((group) => !isClosedGroup(group));

/** Blocking while open itself and blocking at least one open work item. */
export const isBlocking = (ownGroup: StatusGroup, blockedGroups: readonly StatusGroup[]) =>
  !isClosedGroup(ownGroup) && blockedGroups.some((group) => !isClosedGroup(group));

/** Direct children as completed/total; cancelled children count towards neither. */
export function childProgress(childGroups: readonly StatusGroup[]): {
  completed: number;
  total: number;
} {
  const counted = childGroups.filter((group) => group !== "cancelled");
  return {
    completed: counted.filter((group) => group === "completed").length,
    total: counted.length,
  };
}

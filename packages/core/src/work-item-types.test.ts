import { describe, expect, it } from "vitest";
import {
  type AttributeValues,
  clearAttributes,
  EMPTY_VALUES,
  firstAllowedType,
  forbiddenWithValue,
  isCompleteOrder,
  MAX_TYPE_DESCRIPTION_LENGTH,
  missingRequired,
  normalizeStatusName,
  normalizeTypeDescription,
  normalizeTypeName,
  resolveAttributeRules,
  sortStatuses,
  statusDeletionBlock,
  suggestReplacementStatus,
  TYPE_ICONS,
} from "./work-item-types.ts";

const item = (patch: Partial<AttributeValues> = {}): AttributeValues => ({
  ...EMPTY_VALUES,
  ...patch,
});

describe("names", () => {
  it("normalizes type and status names to 50 characters", () => {
    expect(normalizeTypeName("  Big   Task ")).toBe("Big Task");
    expect(normalizeTypeName("x".repeat(51))).toBeNull();
    expect(normalizeStatusName(" ")).toBeNull();
  });
  it("limits descriptions to 255 characters", () => {
    expect(normalizeTypeDescription("  ok ")).toBe("ok");
    expect(normalizeTypeDescription("")).toBe("");
    expect(normalizeTypeDescription("x".repeat(MAX_TYPE_DESCRIPTION_LENGTH + 1))).toBeNull();
  });
  it("offers about 30 icons", () => {
    expect(TYPE_ICONS).toHaveLength(30);
    expect(new Set(TYPE_ICONS).size).toBe(30);
  });
});

describe("attribute rules", () => {
  it("allows everything by default, and weight only with a scale", () => {
    expect(resolveAttributeRules({}, true).weight).toBe("allowed");
    expect(resolveAttributeRules({}, false).weight).toBe("forbidden");
    expect(resolveAttributeRules({ weight: "forbidden" }, true).weight).toBe("allowed");
    expect(resolveAttributeRules({ weight: "required" }, true).weight).toBe("required");
    expect(resolveAttributeRules({ weight: "required" }, false).weight).toBe("forbidden");
  });

  it("counts a label and a priority other than none as the value", () => {
    const rules = resolveAttributeRules({ labels: "required", priority: "required" }, false);
    expect(missingRequired(rules, item())).toEqual(["priority", "labels"]);
    expect(missingRequired(rules, item({ priority: "low", labelIds: ["a"] }))).toEqual([]);
  });

  it("treats a blank description as missing", () => {
    const rules = resolveAttributeRules({ description: "required" }, false);
    expect(missingRequired(rules, item({ description: "  " }))).toEqual(["description"]);
    expect(missingRequired(rules, item({ description: "x" }))).toEqual([]);
  });

  it("finds and clears forbidden values", () => {
    const rules = resolveAttributeRules({ dueDate: "forbidden", assignee: "forbidden" }, false);
    const values = item({ dueDate: "2026-01-01", assigneeId: "u", priority: "high" });
    expect(forbiddenWithValue(rules, values)).toEqual(["assignee", "dueDate"]);
    expect(clearAttributes(values, ["assignee", "dueDate"])).toEqual(item({ priority: "high" }));
  });
});

describe("statuses", () => {
  const statuses = [
    { id: "done", group: "completed", position: 0, isDefault: false },
    { id: "todo2", group: "unstarted", position: 3, isDefault: false },
    { id: "todo", group: "unstarted", position: 1, isDefault: true },
    { id: "new", group: "backlog", position: 2, isDefault: false },
  ] as const;

  it("sorts by group, then position", () => {
    expect(sortStatuses(statuses).map((s) => s.id)).toEqual(["new", "todo", "todo2", "done"]);
  });

  it("suggests the first other status of the group, else the default", () => {
    expect(suggestReplacementStatus(statuses[2], statuses)).toBe("todo2");
    expect(suggestReplacementStatus(statuses[0], statuses)).toBe("todo");
  });

  it("blocks deleting the last and the default status", () => {
    expect(statusDeletionBlock([statuses[0]], "done")).toBe("last_status");
    expect(statusDeletionBlock(statuses, "todo")).toBe("default_status");
    expect(statusDeletionBlock(statuses, "done")).toBeNull();
  });
});

describe("orders", () => {
  it("accepts only a complete list without duplicates", () => {
    expect(isCompleteOrder(["a", "b"], ["b", "a"])).toBe(true);
    expect(isCompleteOrder(["a", "b"], ["a"])).toBe(false);
    expect(isCompleteOrder(["a", "b"], ["a", "a"])).toBe(false);
    expect(isCompleteOrder(["a", "b"], ["a", "c"])).toBe(false);
  });
  it("picks the first allowed type in workspace order", () => {
    expect(firstAllowedType(new Set(["b", "c"]), [{ id: "a" }, { id: "b" }, { id: "c" }])).toBe(
      "b",
    );
    expect(firstAllowedType(new Set(), [{ id: "a" }])).toBeNull();
  });
});

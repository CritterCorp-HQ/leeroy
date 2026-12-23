import { describe, expect, it } from "vitest";
import {
  type Change,
  deletesWithoutTrace,
  diffSnapshots,
  type ItemSnapshot,
  isEditedMarkerShown,
  mergeChange,
  normalizeComment,
  withinMergeWindow,
} from "./activity.ts";

const snapshot = (overrides: Partial<ItemSnapshot> = {}): ItemSnapshot => ({
  id: "i1",
  title: "Fix",
  description: "",
  area: { id: "a1", name: "Home", identifier: "HL-1" },
  subArea: null,
  project: null,
  milestone: null,
  type: { id: "t1", name: "Task" },
  status: { id: "s1", name: "Todo" },
  priority: "none",
  assignee: null,
  startDate: null,
  dueDate: null,
  weight: null,
  parent: null,
  labels: [],
  relations: [],
  children: [],
  ...overrides,
});

const label = (id: string) => ({ id, name: id.toUpperCase() });

describe("diffSnapshots", () => {
  it("is empty for equal snapshots", () => {
    expect(diffSnapshots(snapshot(), snapshot())).toEqual([]);
  });

  it("ignores renamed names but notes changed ids", () => {
    const renamed = snapshot({ status: { id: "s1", name: "To do" } });
    expect(diffSnapshots(snapshot(), renamed)).toEqual([]);
    const moved = snapshot({ status: { id: "s2", name: "Done" } });
    expect(diffSnapshots(snapshot(), moved)).toEqual([
      {
        field: "status",
        refItemId: null,
        from: { id: "s1", name: "Todo" },
        to: { id: "s2", name: "Done" },
      },
    ]);
  });

  it("notes the identifier change of a move", () => {
    const moved = snapshot({ area: { id: "a2", name: "Away", identifier: "HA-3" } });
    const [change] = diffSnapshots(snapshot(), moved);
    expect(change?.field).toBe("area");
  });

  it("reports labels as a set difference", () => {
    const before = snapshot({ labels: [label("bug"), label("ui")] });
    const after = snapshot({ labels: [label("ui"), label("backend")] });
    expect(diffSnapshots(before, after)).toEqual([
      {
        field: "labels",
        refItemId: null,
        from: null,
        to: { added: [label("backend")], removed: [label("bug")] },
      },
    ]);
  });

  it("reports relations per other work item and children", () => {
    const other = { id: "i2", identifier: "HL-2", title: "Other" };
    const after = snapshot({
      relations: [{ view: "blocks", item: other }],
      children: [other],
    });
    const fields = diffSnapshots(snapshot(), after).map((c) => [c.field, c.refItemId]);
    expect(fields).toEqual([
      ["relation", "i2"],
      ["child", "i2"],
    ]);
  });
});

describe("mergeChange", () => {
  const status = (from: string, to: string): Change => ({
    field: "status",
    refItemId: null,
    from: { id: from, name: from },
    to: { id: to, name: to },
  });

  it("keeps the oldest old and the newest new value", () => {
    expect(mergeChange(status("a", "b"), status("b", "c"))).toEqual(status("a", "c"));
  });

  it("disappears when the value is back where it started", () => {
    expect(mergeChange(status("a", "b"), status("b", "a"))).toBeNull();
  });

  it("merges labels as a set difference and cancels out", () => {
    const labels = (added: string[], removed: string[]): Change => ({
      field: "labels",
      refItemId: null,
      from: null,
      to: { added: added.map(label), removed: removed.map(label) },
    });
    expect(mergeChange(labels(["bug"], ["backend"]), labels(["ui"], ["bug"]))).toEqual(
      labels(["ui"], ["backend"]),
    );
    expect(mergeChange(labels(["bug"], []), labels([], ["bug"]))).toBeNull();
    expect(mergeChange(labels([], ["bug"]), labels(["bug"], []))).toBeNull();
  });
});

describe("withinMergeWindow", () => {
  const at = new Date("2026-12-11T10:00:00Z");
  it("is a minute for fields and ten minutes for the description", () => {
    const later = (ms: number) => new Date(at.getTime() + ms);
    expect(withinMergeWindow("status", at, later(59_000))).toBe(true);
    expect(withinMergeWindow("status", at, later(61_000))).toBe(false);
    expect(withinMergeWindow("description", at, later(9 * 60_000))).toBe(true);
    expect(withinMergeWindow("description", at, later(11 * 60_000))).toBe(false);
  });
});

describe("comment rules", () => {
  const at = new Date("2026-12-11T10:00:00Z");
  const later = (ms: number) => new Date(at.getTime() + ms);
  it("shows 'edited' only for edits after five minutes", () => {
    expect(isEditedMarkerShown(at, null)).toBe(false);
    expect(isEditedMarkerShown(at, later(4 * 60_000))).toBe(false);
    expect(isEditedMarkerShown(at, later(6 * 60_000))).toBe(true);
  });
  it("deletes without a trace within the first hour", () => {
    expect(deletesWithoutTrace(at, later(59 * 60_000))).toBe(true);
    expect(deletesWithoutTrace(at, later(61 * 60_000))).toBe(false);
  });
  it("trims and limits the text", () => {
    expect(normalizeComment("  hi ")).toBe("hi");
    expect(normalizeComment("   ")).toBeNull();
    expect(normalizeComment("x".repeat(10_001))).toBeNull();
    expect(normalizeComment("x".repeat(10_000))).not.toBeNull();
  });
});

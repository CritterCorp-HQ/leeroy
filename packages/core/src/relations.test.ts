import { describe, expect, it } from "vitest";
import {
  canonicalRelation,
  childProgress,
  createsCycle,
  isBlocked,
  isBlocking,
  parentCreatesCycle,
  relationView,
} from "./relations.ts";

describe("canonicalRelation", () => {
  it("stores relates_to once, smaller id first", () => {
    expect(canonicalRelation("relates_to", "b", "a")).toEqual({
      sourceId: "a",
      targetId: "b",
      kind: "relates_to",
    });
    expect(canonicalRelation("relates_to", "a", "b")).toEqual(
      canonicalRelation("relates_to", "b", "a"),
    );
  });
  it("keeps the direction of directed kinds", () => {
    expect(canonicalRelation("blocks", "b", "a")).toEqual({
      sourceId: "b",
      targetId: "a",
      kind: "blocks",
    });
  });
});

describe("relationView", () => {
  const blocks = { sourceId: "a", targetId: "b", kind: "blocks" } as const;
  it("shows each side its own point of view", () => {
    expect(relationView(blocks, "a")).toEqual({ view: "blocks", otherId: "b" });
    expect(relationView(blocks, "b")).toEqual({ view: "blocked_by", otherId: "a" });
    const dup = { sourceId: "a", targetId: "b", kind: "duplicate_of" } as const;
    expect(relationView(dup, "a")?.view).toBe("duplicate_of");
    expect(relationView(dup, "b")?.view).toBe("duplicated_by");
    const rel = { sourceId: "a", targetId: "b", kind: "relates_to" } as const;
    expect(relationView(rel, "b")).toEqual({ view: "relates_to", otherId: "a" });
  });
  it("ignores unrelated work items", () => {
    expect(relationView(blocks, "c")).toBeNull();
  });
});

describe("cycles", () => {
  const edges = [
    ["a", "b"],
    ["b", "c"],
  ] as const;
  it("detects directed cycles through chains", () => {
    expect(createsCycle(edges, "c", "a")).toBe(true);
    expect(createsCycle(edges, "a", "c")).toBe(false);
    expect(createsCycle(edges, "a", "a")).toBe(true);
  });
  it("detects parent cycles", () => {
    const parentOf = new Map<string, string | null>([
      ["b", "a"],
      ["c", "b"],
      ["a", null],
    ]);
    expect(parentCreatesCycle(parentOf, "a", "c")).toBe(true);
    expect(parentCreatesCycle(parentOf, "a", "a")).toBe(true);
    expect(parentCreatesCycle(parentOf, "c", "a")).toBe(false);
  });
});

describe("blocked and blocking", () => {
  it("is blocked only by open blockers", () => {
    expect(isBlocked(["completed", "cancelled"])).toBe(false);
    expect(isBlocked(["completed", "started"])).toBe(true);
    expect(isBlocked(["backlog"])).toBe(true);
    expect(isBlocked([])).toBe(false);
  });
  it("is blocking when open and blocking something open", () => {
    expect(isBlocking("started", ["unstarted"])).toBe(true);
    expect(isBlocking("completed", ["unstarted"])).toBe(false);
    expect(isBlocking("started", ["completed"])).toBe(false);
  });
});

describe("childProgress", () => {
  it("leaves cancelled children out", () => {
    expect(childProgress(["completed", "started", "cancelled", "backlog"])).toEqual({
      completed: 1,
      total: 3,
    });
    expect(childProgress([])).toEqual({ completed: 0, total: 0 });
  });
});

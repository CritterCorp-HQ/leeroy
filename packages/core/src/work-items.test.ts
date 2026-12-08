import { describe, expect, it } from "vitest";
import {
  isDateOrderValid,
  mapStatusOnTypeChange,
  normalizeLabelName,
  normalizeTitle,
  STARTER_TYPES,
  type StatusRef,
  statusBelongsToType,
  subAreaBelongsToArea,
  weightAfterTypeChange,
  weightStepBelongsToType,
} from "./work-items.ts";

describe("normalizeTitle", () => {
  it("trims and rejects empty or too long titles", () => {
    expect(normalizeTitle("  Light  ")).toBe("Light");
    expect(normalizeTitle("  ")).toBeNull();
    expect(normalizeTitle("x".repeat(255))).not.toBeNull();
    expect(normalizeTitle("x".repeat(256))).toBeNull();
  });
});

describe("normalizeLabelName", () => {
  it("allows 50 characters", () => {
    expect(normalizeLabelName(" Hardware ")).toBe("Hardware");
    expect(normalizeLabelName("x".repeat(50))).not.toBeNull();
    expect(normalizeLabelName("x".repeat(51))).toBeNull();
  });
});

describe("isDateOrderValid", () => {
  it("accepts a missing date, the same day and a later due date", () => {
    expect(isDateOrderValid(null, "2026-01-01")).toBe(true);
    expect(isDateOrderValid("2026-01-01", null)).toBe(true);
    expect(isDateOrderValid("2026-01-01", "2026-01-01")).toBe(true);
    expect(isDateOrderValid("2026-01-01", "2026-01-02")).toBe(true);
  });

  it("rejects a due date before the start", () => {
    expect(isDateOrderValid("2026-01-02", "2026-01-01")).toBe(false);
  });
});

describe("mapStatusOnTypeChange", () => {
  const target: StatusRef[] = [
    { id: "new", group: "backlog", isDefault: true },
    { id: "investigating", group: "started", isDefault: false },
    { id: "resolved", group: "completed", isDefault: false },
  ];

  it("takes the first status of the same group", () => {
    expect(mapStatusOnTypeChange("started", target)).toBe("investigating");
    expect(mapStatusOnTypeChange("backlog", target)).toBe("new");
  });

  it("falls back to the default status when the group is missing", () => {
    expect(mapStatusOnTypeChange("unstarted", target)).toBe("new");
  });

  it("finds nothing in an empty status set", () => {
    expect(mapStatusOnTypeChange("started", [])).toBeNull();
  });
});

describe("membership rules", () => {
  const type = {
    statuses: [{ id: "s1" }],
    weightScale: { id: "scale", steps: [{ id: "w1" }] },
  };

  it("checks that a status and a weight step belong to the type", () => {
    expect(statusBelongsToType(type, "s1")).toBe(true);
    expect(statusBelongsToType(type, "s2")).toBe(false);
    expect(weightStepBelongsToType(type, "w1")).toBe(true);
    expect(weightStepBelongsToType(type, "w2")).toBe(false);
    expect(weightStepBelongsToType({ statuses: [], weightScale: null }, "w1")).toBe(false);
  });

  it("checks that a sub-area belongs to the area", () => {
    expect(subAreaBelongsToArea({ areaId: "a" }, "a")).toBe(true);
    expect(subAreaBelongsToArea({ areaId: "a" }, "b")).toBe(false);
  });
});

describe("weightAfterTypeChange", () => {
  const scale = { id: "scale", steps: [] };

  it("keeps the weight on the same scale", () => {
    expect(weightAfterTypeChange(scale, scale, "w1")).toEqual({ stepId: "w1", cleared: false });
  });

  it("clears it on another scale or none, and says so", () => {
    expect(weightAfterTypeChange(scale, null, "w1")).toEqual({ stepId: null, cleared: true });
    expect(weightAfterTypeChange(scale, { id: "other", steps: [] }, "w1")).toEqual({
      stepId: null,
      cleared: true,
    });
  });

  it("has nothing to clear without a weight", () => {
    expect(weightAfterTypeChange(null, null, null)).toEqual({ stepId: null, cleared: false });
  });
});

describe("starter types", () => {
  it("start with task, issue and epic, each with a default status first", () => {
    expect(STARTER_TYPES.map((type) => type.name)).toEqual(["Task", "Issue", "Epic"]);
    expect(STARTER_TYPES.map((type) => type.statuses[0]?.group)).toEqual([
      "backlog",
      "backlog",
      "backlog",
    ]);
    expect(STARTER_TYPES.find((type) => type.name === "Issue")?.scale).toBe(false);
  });
});

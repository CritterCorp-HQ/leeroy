import { describe, expect, it } from "vitest";
import {
  effectiveScaleId,
  isCompleteMapping,
  prefillStepMapping,
  SCALE_PRESETS,
  sumsByScale,
  validateSteps,
} from "./weights.ts";

const steps = (...pairs: [string, number | null][]) =>
  pairs.map(([label, value]) => ({ label, value }));

describe("validateSteps", () => {
  it("accepts numeric and named scales", () => {
    expect(validateSteps(steps(["S", 1], ["M", 2])).ok).toBe(true);
    expect(validateSteps(steps(["S", null], ["M", null])).ok).toBe(true);
  });
  it("needs 2–20 steps", () => {
    expect(validateSteps(steps(["S", null]))).toEqual({ ok: false, error: "step_count" });
    const many = Array.from({ length: 21 }, (_, i) => ({ label: `s${i}`, value: null }));
    expect(validateSteps(many)).toEqual({ ok: false, error: "step_count" });
  });
  it("rejects blank, long and duplicate labels (case-insensitive)", () => {
    expect(validateSteps(steps([" ", null], ["M", null]))).toEqual({
      ok: false,
      error: "invalid_label",
    });
    expect(validateSteps(steps(["x".repeat(21), null], ["M", null]))).toEqual({
      ok: false,
      error: "invalid_label",
    });
    expect(validateSteps(steps(["s", null], ["S", null]))).toEqual({
      ok: false,
      error: "duplicate_label",
    });
  });
  it("wants a number on every step or on none", () => {
    expect(validateSteps(steps(["S", 1], ["M", null]))).toEqual({
      ok: false,
      error: "mixed_values",
    });
  });
  it("wants strictly ascending numbers ≥ 0 with two decimals", () => {
    expect(validateSteps(steps(["S", 2], ["M", 2]))).toEqual({
      ok: false,
      error: "values_not_ascending",
    });
    expect(validateSteps(steps(["S", 3], ["M", 2]))).toEqual({
      ok: false,
      error: "values_not_ascending",
    });
    expect(validateSteps(steps(["S", -1], ["M", 2]))).toEqual({
      ok: false,
      error: "invalid_value",
    });
    expect(validateSteps(steps(["S", 0.125], ["M", 2]))).toEqual({
      ok: false,
      error: "invalid_value",
    });
    expect(validateSteps(steps(["S", 0], ["M", 0.5])).ok).toBe(true);
  });
  it("has presets that are valid (except the empty one)", () => {
    for (const preset of SCALE_PRESETS.filter((p) => p.id !== "empty")) {
      expect(validateSteps(preset.steps).ok, preset.id).toBe(true);
    }
  });
});

describe("effective scale", () => {
  it("is the override, but only for a type that has a scale", () => {
    expect(effectiveScaleId("t", "o")).toBe("o");
    expect(effectiveScaleId("t", null)).toBe("t");
    expect(effectiveScaleId(null, "o")).toBeNull();
  });
});

describe("prefillStepMapping", () => {
  it("maps by label, then number, else none", () => {
    const old = [
      { id: "s", label: "S", value: 1 },
      { id: "m", label: "Medium", value: 2 },
      { id: "l", label: "L", value: 3 },
    ];
    const next = [
      { id: "n1", label: "s", value: 10 },
      { id: "n2", label: "Two", value: 2 },
    ];
    expect(prefillStepMapping(old, next)).toEqual({ s: "n1", m: "n2", l: null });
  });
});

describe("isCompleteMapping", () => {
  it("needs every used step mapped into the new scale, none only if allowed", () => {
    const ids = new Set(["n1"]);
    expect(isCompleteMapping(["a"], { a: "n1" }, ids, false)).toBe(true);
    expect(isCompleteMapping(["a"], {}, ids, true)).toBe(false);
    expect(isCompleteMapping(["a"], { a: null }, ids, true)).toBe(true);
    expect(isCompleteMapping(["a"], { a: null }, ids, false)).toBe(false);
    expect(isCompleteMapping(["a"], { a: "x" }, ids, true)).toBe(false);
  });
});

describe("sumsByScale", () => {
  it("sums per numeric scale, most work items first, ignoring named scales and no weight", () => {
    const sums = sumsByScale([
      { scaleId: "fib", value: 5 },
      { scaleId: "fib", value: 8 },
      { scaleId: "hours", value: 0.5 },
      { scaleId: "hours", value: 0.1 },
      { scaleId: "hours", value: 0.2 },
      { scaleId: "tshirt", value: null },
      null,
    ]);
    expect(sums).toEqual([
      { scaleId: "hours", sum: 0.8, count: 3 },
      { scaleId: "fib", sum: 13, count: 2 },
    ]);
  });
});

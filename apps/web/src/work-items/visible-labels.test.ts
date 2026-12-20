import { describe, expect, it } from "vitest";
import { splitVisibleLabels } from "./visible-labels.ts";

describe("splitVisibleLabels", () => {
  it("shows everything up to the limit", () => {
    expect(splitVisibleLabels([])).toEqual({ visible: [], rest: [] });
    expect(splitVisibleLabels(["a", "b"])).toEqual({ visible: ["a", "b"], rest: [] });
  });
  it("collapses the rest", () => {
    expect(splitVisibleLabels(["a", "b", "c", "d"])).toEqual({
      visible: ["a", "b"],
      rest: ["c", "d"],
    });
  });
  it("honors a custom limit", () => {
    expect(splitVisibleLabels(["a", "b"], 1)).toEqual({ visible: ["a"], rest: ["b"] });
  });
});

import { describe, expect, it } from "vitest";
import { filterInScope, inScope, isApiClaim, looksLikeToken } from "./api-tokens.ts";

describe("scope", () => {
  it("lets the whole workspace through", () => {
    expect(inScope(null, "a")).toBe(true);
    expect(filterInScope(null, ["a", "b"])).toEqual(["a", "b"]);
  });

  it("limits a set of areas to exactly those areas", () => {
    const scope = new Set(["a"]);
    expect(inScope(scope, "a")).toBe(true);
    expect(inScope(scope, "b")).toBe(false);
    expect(filterInScope(scope, ["a", "b"])).toEqual(["a"]);
  });

  it("sees nothing with an empty set", () => {
    expect(inScope(new Set(), "a")).toBe(false);
  });
});

describe("claims and token shape", () => {
  it("knows only the listed claims", () => {
    expect(isApiClaim("work_items:read")).toBe(true);
    expect(isApiClaim("work_items:admin")).toBe(false);
    expect(isApiClaim(1)).toBe(false);
  });

  it("recognizes the shape of a token", () => {
    expect(looksLikeToken(`lrt_${"a".repeat(43)}`)).toBe(true);
    expect(looksLikeToken(`lrt_${"a".repeat(42)}`)).toBe(false);
    expect(looksLikeToken(`xyz_${"a".repeat(43)}`)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  claimsAboveCeiling,
  effectiveClaims,
  filterInScope,
  inScope,
  isApiClaim,
  looksLikeToken,
} from "./api-tokens.ts";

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

describe("grants under a ceiling (ADR 0117)", () => {
  it("names what the ceiling doesn't allow", () => {
    expect(claimsAboveCeiling(["work_items:read", "work_items:write"], null)).toEqual([]);
    expect(
      claimsAboveCeiling(["work_items:read", "work_items:write"], ["work_items:read"]),
    ).toEqual(["work_items:write"]);
  });

  it("intersects grant, ceiling and role", () => {
    const granted = ["work_items:read", "work_items:write", "config:write"];
    expect(effectiveClaims(granted, null, "owner")).toEqual(granted);
    expect(effectiveClaims(granted, null, "editor")).toEqual([
      "work_items:read",
      "work_items:write",
    ]);
    expect(effectiveClaims(granted, ["work_items:write", "config:read"], "owner")).toEqual([
      "work_items:write",
    ]);
    expect(effectiveClaims(granted, [], "owner")).toEqual([]);
  });
});

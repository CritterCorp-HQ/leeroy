import { describe, expect, it } from "vitest";
import {
  failureOutcome,
  isDue,
  leaseEnd,
  leaseExpired,
  retentionCutoff,
  retryDelayMs,
} from "./jobs.ts";

const now = new Date("2026-12-11T10:00:00Z");
const policy = { maxAttempts: 4, baseDelayMs: 1000 };

describe("retryDelayMs", () => {
  it("doubles by default and respects the cap", () => {
    expect([1, 2, 3].map((n) => retryDelayMs(policy, n))).toEqual([1000, 2000, 4000]);
    expect(retryDelayMs({ ...policy, maxDelayMs: 3000 }, 3)).toBe(3000);
  });
  it("takes a custom factor", () => {
    expect(retryDelayMs({ ...policy, factor: 1 }, 3)).toBe(1000);
  });
});

describe("failureOutcome", () => {
  it("schedules a retry after the backoff", () => {
    expect(failureOutcome(policy, 1, now)).toEqual({
      status: "pending",
      runAfter: new Date("2026-12-11T10:00:01Z"),
    });
  });
  it("fails after the last attempt", () => {
    expect(failureOutcome(policy, 4, now)).toEqual({ status: "failed" });
    expect(failureOutcome({ maxAttempts: 1, baseDelayMs: 0 }, 1, now)).toEqual({
      status: "failed",
    });
  });
  it("fails at once when the handler gives up", () => {
    expect(failureOutcome(policy, 1, now, true)).toEqual({ status: "failed" });
  });
});

describe("isDue", () => {
  it("needs a pending job whose time has come", () => {
    expect(isDue({ status: "pending", runAfter: now }, now)).toBe(true);
    expect(isDue({ status: "pending", runAfter: new Date(now.getTime() + 1) }, now)).toBe(false);
    expect(isDue({ status: "running", runAfter: now }, now)).toBe(false);
  });
});

describe("leaseExpired", () => {
  it("only applies to running jobs whose lease ended", () => {
    expect(leaseExpired({ status: "running", leaseUntil: now }, now)).toBe(true);
    expect(leaseExpired({ status: "running", leaseUntil: null }, now)).toBe(true);
    expect(leaseExpired({ status: "running", leaseUntil: leaseEnd(now, 1) }, now)).toBe(false);
    expect(leaseExpired({ status: "pending", leaseUntil: null }, now)).toBe(false);
  });
});

describe("retentionCutoff", () => {
  it("is null when jobs are kept", () => {
    expect(retentionCutoff(now, null)).toBeNull();
    expect(retentionCutoff(now, 1000)).toEqual(new Date("2026-12-11T09:59:59Z"));
  });
});

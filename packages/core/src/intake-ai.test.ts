import { describe, expect, it } from "vitest";
import {
  type Allowed,
  hasAiOptions,
  NO_CLASSIFICATION,
  parseClassifyOptions,
  parseEvaluation,
} from "./intake-ai.ts";

const allowed = (overrides: Partial<Allowed> = {}): Allowed => ({
  duplicate: true,
  candidates: ["HL-7", "HL-9"],
  subAreaIds: ["s1", "s2"],
  labelIds: ["l1", "l2", "l3", "l4", "l5", "l6"],
  weightStepIds: ["w1", "w2"],
  priority: true,
  dates: true,
  today: "2026-12-11",
  ...overrides,
});

describe("parseEvaluation", () => {
  it("takes what fits and caps the reasons", () => {
    const result = parseEvaluation(
      {
        duplicate: { identifier: "HL-7", reason: "Same\nproblem" },
        subArea: { id: "s2", reason: "x".repeat(300) },
        labels: [{ id: "l1", reason: "a" }, { id: "l2" }, { id: "l1" }],
        priority: { value: "high", reason: "Heizung fällt komplett aus" },
        weight: { id: "w2", reason: "" },
        startDate: { value: "2026-12-12", reason: "" },
        dueDate: { value: "2026-12-15", reason: "bis Dienstag" },
      },
      allowed(),
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        duplicate: { value: "HL-7", reason: "Same problem" },
        subArea: { value: "s2" },
        labels: [{ value: "l1", reason: "a" }, { value: "l2" }],
        priority: { value: "high" },
        weight: { value: "w2" },
        startDate: { value: "2026-12-12" },
        dueDate: { value: "2026-12-15", reason: "bis Dienstag" },
      },
    });
    if (result.ok) expect(result.value.subArea?.reason).toHaveLength(200);
  });

  it("lets the model leave anything empty", () => {
    expect(parseEvaluation({}, allowed())).toMatchObject({
      ok: true,
      value: { duplicate: null, subArea: null, labels: [], priority: null },
    });
    expect(
      parseEvaluation(
        { duplicate: null, subArea: { id: null }, priority: { value: "none" }, labels: [] },
        allowed(),
      ),
    ).toMatchObject({ ok: true, value: { priority: null, subArea: null } });
  });

  it("refuses the whole answer when something that wasn't offered is named", () => {
    for (const answer of [
      { duplicate: { identifier: "HL-1000" } },
      { duplicate: "HL-7" },
      { subArea: { id: "other" } },
      { labels: [{ id: "nope" }] },
      { labels: ["l1", "l2", "l3", "l4", "l5", "l6"] },
      { labels: "l1" },
      { priority: { value: "critical" } },
      { weight: { id: "w9" } },
      { dueDate: { value: "tomorrow" } },
      { dueDate: { value: "2026-02-30" } },
    ])
      expect(parseEvaluation(answer, allowed()), JSON.stringify(answer)).toMatchObject({
        ok: false,
      });
    for (const shape of ["text", 5, null, [], undefined])
      expect(parseEvaluation(shape, allowed()).ok).toBe(false);
  });

  it("ignores features that are off, whatever a hostile submission made the model say", () => {
    const hostile = {
      duplicate: { identifier: "HL-7" },
      subArea: { id: "s1" },
      labels: [{ id: "l1" }],
      priority: { value: "urgent" },
      weight: { id: "w1" },
      startDate: { value: "2026-12-12" },
      dueDate: { value: "2026-12-13" },
      assignee: "someone",
      assigneeId: "x",
      project: "p",
      projectId: "p",
      type: "Epic",
      typeId: "t",
      status: "Done",
      statusId: "s",
      title: "owned",
      description: "owned",
    };
    const off = allowed({
      duplicate: false,
      subAreaIds: null,
      labelIds: null,
      weightStepIds: null,
      priority: false,
      dates: false,
    });
    expect(parseEvaluation(hostile, off)).toEqual({
      ok: true,
      value: {
        duplicate: null,
        subArea: null,
        labels: [],
        priority: null,
        weight: null,
        startDate: null,
        dueDate: null,
      },
    });
    // With everything on, the forbidden keys still don't exist in the result.
    const on = parseEvaluation(hostile, allowed());
    expect(on.ok && Object.keys(on.value).sort()).toEqual(
      ["dueDate", "duplicate", "labels", "priority", "startDate", "subArea", "weight"].sort(),
    );
  });

  it("drops dates in the past and a start after the due date", () => {
    expect(
      parseEvaluation(
        { startDate: { value: "2026-12-01" }, dueDate: { value: "2026-12-11" } },
        allowed(),
      ),
    ).toMatchObject({ ok: true, value: { startDate: null, dueDate: { value: "2026-12-11" } } });
    expect(
      parseEvaluation(
        { startDate: { value: "2026-12-20" }, dueDate: { value: "2026-12-15" } },
        allowed(),
      ),
    ).toMatchObject({ ok: true, value: { startDate: null, dueDate: null } });
  });
});

describe("options", () => {
  it("reads stored options defensively", () => {
    expect(parseClassifyOptions(null)).toEqual(NO_CLASSIFICATION);
    expect(parseClassifyOptions({ priority: true, labels: "yes", other: true })).toEqual({
      ...NO_CLASSIFICATION,
      priority: true,
    });
    expect(hasAiOptions(null, NO_CLASSIFICATION)).toBe(false);
    expect(hasAiOptions("skip", NO_CLASSIFICATION)).toBe(true);
    expect(hasAiOptions(null, { ...NO_CLASSIFICATION, dates: true })).toBe(true);
  });
});

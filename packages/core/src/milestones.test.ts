import { describe, expect, it } from "vitest";
import { compareMilestones, milestoneAccepts, milestoneCounts } from "./milestones.ts";
import { projectProgress } from "./projects.ts";

describe("milestone scope", () => {
  const area = { areaId: "a", subAreaId: null };
  const sub = { areaId: "a", subAreaId: "s" };

  it("lets an area milestone take the area and all its sub-areas", () => {
    expect(milestoneAccepts(area, area)).toBe(true);
    expect(milestoneAccepts(area, sub)).toBe(true);
    expect(milestoneAccepts(area, { areaId: "b", subAreaId: null })).toBe(false);
  });

  it("lets a sub-area milestone take only its sub-area", () => {
    expect(milestoneAccepts(sub, sub)).toBe(true);
    expect(milestoneAccepts(sub, area)).toBe(false);
    expect(milestoneAccepts(sub, { areaId: "a", subAreaId: "t" })).toBe(false);
  });
});

describe("milestone progress", () => {
  it("ignores cancelled work items and keeps counting archived completed ones", () => {
    const counts = milestoneCounts([
      { group: "started", archived: false, n: 2 },
      { group: "completed", archived: false, n: 1 },
      { group: "completed", archived: true, n: 3 },
      { group: "cancelled", archived: false, n: 4 },
      { group: "cancelled", archived: true, n: 5 },
    ]);
    expect(projectProgress(counts)).toEqual({ done: 4, total: 6 });
  });

  it("is empty without work items", () => {
    expect(projectProgress(milestoneCounts([]))).toEqual({ done: 0, total: 0 });
  });
});

it("sorts milestones by target date, then by name with numbers by value", () => {
  const list = [
    { name: "1.10", targetDate: null },
    { name: "1.2", targetDate: null },
    { name: "Later", targetDate: "2027-02-01" },
    { name: "Soon", targetDate: "2027-01-01" },
  ];
  expect(list.sort(compareMilestones).map((m) => m.name)).toEqual(["Soon", "Later", "1.2", "1.10"]);
});

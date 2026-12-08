import { describe, expect, it } from "vitest";
import {
  addGroupCounts,
  emptyGroupCounts,
  isProjectDateOrderValid,
  isTargetOverdue,
  PROJECT_STATUSES,
  projectProgress,
  sidebarProjects,
} from "./projects.ts";

describe("project status", () => {
  it("is the fixed set of Plane's module statuses", () => {
    expect(PROJECT_STATUSES).toEqual([
      "backlog",
      "planned",
      "in_progress",
      "paused",
      "completed",
      "cancelled",
    ]);
  });
});

describe("dates", () => {
  it("needs the target on or after the start; either may be absent", () => {
    expect(isProjectDateOrderValid("2026-01-02", "2026-01-02")).toBe(true);
    expect(isProjectDateOrderValid("2026-01-03", "2026-01-02")).toBe(false);
    expect(isProjectDateOrderValid(null, "2026-01-02")).toBe(true);
    expect(isProjectDateOrderValid("2026-01-02", null)).toBe(true);
  });

  it("shows a past target date as late unless the project is completed or cancelled", () => {
    const today = "2026-06-01";
    expect(isTargetOverdue({ status: "in_progress", targetDate: "2026-05-31" }, today)).toBe(true);
    expect(isTargetOverdue({ status: "in_progress", targetDate: "2026-06-01" }, today)).toBe(false);
    expect(isTargetOverdue({ status: "in_progress", targetDate: null }, today)).toBe(false);
    expect(isTargetOverdue({ status: "completed", targetDate: "2026-05-31" }, today)).toBe(false);
    expect(isTargetOverdue({ status: "cancelled", targetDate: "2026-05-31" }, today)).toBe(false);
    expect(isTargetOverdue({ status: "paused", targetDate: "2026-05-31" }, today)).toBe(true);
  });
});

describe("progress", () => {
  it("counts all work items except cancelled ones, and the completed ones as done", () => {
    expect(
      projectProgress({ backlog: 1, unstarted: 2, started: 1, completed: 3, cancelled: 4 }),
    ).toEqual({ done: 3, total: 7 });
    expect(projectProgress(emptyGroupCounts())).toEqual({ done: 0, total: 0 });
  });

  it("adds counts", () => {
    const sum = addGroupCounts({ ...emptyGroupCounts(), started: 1 }, { started: 2, completed: 1 });
    expect(sum).toEqual({ backlog: 0, unstarted: 0, started: 3, completed: 1, cancelled: 0 });
  });
});

describe("sidebar", () => {
  it("lists in progress, paused, planned and backlog by status, target date (none last) and name", () => {
    const projects = [
      { name: "B", status: "backlog", targetDate: null },
      { name: "Done", status: "completed", targetDate: null },
      { name: "Stopped", status: "cancelled", targetDate: null },
      { name: "P", status: "planned", targetDate: "2026-03-01" },
      { name: "Z", status: "in_progress", targetDate: null },
      { name: "Y", status: "in_progress", targetDate: "2026-09-01" },
      { name: "a", status: "in_progress", targetDate: "2026-09-01" },
      { name: "Pa", status: "paused", targetDate: null },
    ] as const;
    expect(sidebarProjects(projects).map((p) => p.name)).toEqual(["a", "Y", "Z", "Pa", "P", "B"]);
  });
});

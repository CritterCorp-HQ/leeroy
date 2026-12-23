import { describe, expect, it } from "vitest";
import {
  addDays,
  arrangeItems,
  compareItems,
  DEFAULT_DISPLAY,
  type FilterableItem,
  filterCount,
  filterReferences,
  groupKeyOf,
  isDisplay,
  isEmptyFilter,
  isProjectDisplay,
  ME,
  matchesDate,
  matchesFilter,
  NO_GROUP,
  nestItems,
  PROJECT_DEFAULT_DISPLAY,
  parseDisplay,
  parseFilter,
  resolveDateFilter,
  type SortableItem,
  statusColumnKey,
  weekStart,
} from "./views.ts";
import type { StatusGroup } from "./work-items.ts";

const today = "2026-12-09"; // a Wednesday
const context = { today, userId: "u1" };

const item = (over: Partial<FilterableItem> = {}): FilterableItem => ({
  identifier: "HL-1",
  title: "Replace the backup disk",
  areaId: "a1",
  subAreaId: null,
  projectId: null,
  milestoneId: null,
  typeId: "t1",
  statusId: "s1",
  statusGroup: "unstarted",
  assigneeId: null,
  priority: "none",
  labelIds: [],
  weightStepId: null,
  startDate: null,
  dueDate: null,
  parentId: null,
  childCount: 0,
  blocked: false,
  blocking: false,
  ...over,
});

describe("dates", () => {
  it("starts weeks on Monday", () => {
    expect(weekStart("2026-12-09")).toBe("2026-12-07");
    expect(weekStart("2026-12-07")).toBe("2026-12-07");
    expect(weekStart("2026-12-13")).toBe("2026-12-07");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("resolves presets against today", () => {
    expect(resolveDateFilter({ preset: "this_week" }, today)).toEqual({
      from: "2026-12-07",
      to: "2026-12-13",
    });
    expect(resolveDateFilter({ preset: "next_week" }, today)).toEqual({
      from: "2026-12-14",
      to: "2026-12-20",
    });
    expect(resolveDateFilter({ preset: "this_month" }, "2027-02-10")).toEqual({
      from: "2027-02-01",
      to: "2027-02-28",
    });
    expect(resolveDateFilter({ preset: "past" }, today)).toEqual({ from: null, to: "2026-12-08" });
    expect(resolveDateFilter({ preset: "next_30_days" }, today)).toEqual({
      from: today,
      to: "2027-01-08",
    });
  });

  it("matches none, any, presets and open ranges", () => {
    expect(matchesDate(null, { preset: "none" }, today)).toBe(true);
    expect(matchesDate("2026-12-01", { preset: "none" }, today)).toBe(false);
    expect(matchesDate("2026-12-01", { preset: "any" }, today)).toBe(true);
    expect(matchesDate(null, { preset: "today" }, today)).toBe(false);
    expect(matchesDate("2026-12-13", { preset: "this_week" }, today)).toBe(true);
    expect(matchesDate("2026-12-14", { preset: "this_week" }, today)).toBe(false);
    expect(matchesDate("2026-01-01", { to: "2026-01-01" }, today)).toBe(true);
    expect(matchesDate("2026-01-02", { to: "2026-01-01" }, today)).toBe(false);
    expect(matchesDate("2026-01-02", { from: "2026-01-02" }, today)).toBe(true);
  });
});

describe("matchesFilter", () => {
  it("matches everything with an empty filter", () => {
    expect(matchesFilter(item(), {}, context)).toBe(true);
    expect(isEmptyFilter({})).toBe(true);
  });

  it("ORs the values of one attribute and ANDs attributes", () => {
    const filter = { areaIds: ["a1", "a2"], priorities: ["high" as const, "urgent" as const] };
    expect(matchesFilter(item({ areaId: "a2", priority: "high" }), filter, context)).toBe(true);
    expect(matchesFilter(item({ areaId: "a2", priority: "low" }), filter, context)).toBe(false);
    expect(matchesFilter(item({ areaId: "a3", priority: "high" }), filter, context)).toBe(false);
    expect(filterCount(filter)).toBe(2);
  });

  it("treats null as none", () => {
    expect(matchesFilter(item(), { subAreaIds: [null] }, context)).toBe(true);
    expect(matchesFilter(item({ subAreaId: "x" }), { subAreaIds: [null] }, context)).toBe(false);
    expect(matchesFilter(item(), { projectIds: [null, "p1"] }, context)).toBe(true);
    expect(matchesFilter(item(), { weightStepIds: [null] }, context)).toBe(true);
    expect(matchesFilter(item(), { assigneeIds: [null] }, context)).toBe(true);
  });

  it("resolves me to the member looking, and nobody without one", () => {
    expect(matchesFilter(item({ assigneeId: "u1" }), { assigneeIds: [ME] }, context)).toBe(true);
    expect(matchesFilter(item({ assigneeId: "u2" }), { assigneeIds: [ME] }, context)).toBe(false);
    expect(matchesFilter(item(), { assigneeIds: [ME] }, { today, userId: null })).toBe(false);
  });

  it("matches labels by any of them, null for none", () => {
    const labelled = item({ labelIds: ["l1", "l2"] });
    expect(matchesFilter(labelled, { labelIds: ["l2", "l9"] }, context)).toBe(true);
    expect(matchesFilter(labelled, { labelIds: ["l9"] }, context)).toBe(false);
    expect(matchesFilter(labelled, { labelIds: [null] }, context)).toBe(false);
    expect(matchesFilter(item(), { labelIds: [null] }, context)).toBe(true);
  });

  it("filters by status and status group across types", () => {
    expect(matchesFilter(item(), { statusGroups: ["unstarted", "started"] }, context)).toBe(true);
    expect(matchesFilter(item(), { statusGroups: ["completed"] }, context)).toBe(false);
    expect(matchesFilter(item(), { statusIds: ["s1", "s7"] }, context)).toBe(true);
  });

  it("filters by text in title or identifier", () => {
    expect(matchesFilter(item(), { text: "BACKUP" }, context)).toBe(true);
    expect(matchesFilter(item(), { text: "hl-1" }, context)).toBe(true);
    expect(matchesFilter(item(), { text: "mail" }, context)).toBe(false);
  });

  it("filters by relations: blocked, blocking, parent and children", () => {
    expect(matchesFilter(item({ blocked: true }), { blocked: true }, context)).toBe(true);
    expect(matchesFilter(item(), { blocked: true }, context)).toBe(false);
    expect(matchesFilter(item(), { blocking: false }, context)).toBe(true);
    expect(matchesFilter(item({ parentId: "p" }), { hasParent: true }, context)).toBe(true);
    expect(matchesFilter(item(), { hasParent: true }, context)).toBe(false);
    expect(matchesFilter(item({ parentId: "p" }), { parentIds: ["p"] }, context)).toBe(true);
    expect(matchesFilter(item(), { parentIds: ["p"] }, context)).toBe(false);
    expect(matchesFilter(item({ childCount: 2 }), { hasChildren: true }, context)).toBe(true);
    expect(matchesFilter(item(), { hasChildren: false }, context)).toBe(true);
  });

  it("filters by dates", () => {
    const due = item({ dueDate: "2026-12-11" });
    expect(matchesFilter(due, { dueDate: { preset: "this_week" } }, context)).toBe(true);
    expect(matchesFilter(due, { startDate: { preset: "any" } }, context)).toBe(false);
  });
});

describe("parseFilter", () => {
  it("accepts a complete filter and drops duplicates", () => {
    const result = parseFilter({
      text: " disk ",
      areaIds: ["a", "a"],
      subAreaIds: [null, "s"],
      statusGroups: ["started"],
      priorities: ["urgent"],
      assigneeIds: [ME, null],
      dueDate: { preset: "this_week" },
      startDate: { from: "2026-01-01" },
      blocked: true,
    });
    expect(result).toEqual({
      ok: true,
      value: {
        text: "disk",
        areaIds: ["a"],
        subAreaIds: [null, "s"],
        statusGroups: ["started"],
        priorities: ["urgent"],
        assigneeIds: [ME, null],
        dueDate: { preset: "this_week" },
        startDate: { from: "2026-01-01" },
        blocked: true,
      },
    });
  });

  it("rejects unknown keys, empty lists and wrong values", () => {
    expect(parseFilter({ nope: 1 }).ok).toBe(false);
    expect(parseFilter({ areaIds: [] }).ok).toBe(false);
    expect(parseFilter({ areaIds: [null] }).ok).toBe(false);
    expect(parseFilter({ statusGroups: ["done"] }).ok).toBe(false);
    expect(parseFilter({ dueDate: { preset: "someday" } }).ok).toBe(false);
    expect(parseFilter({ dueDate: { from: "2026-02-30x" } }).ok).toBe(false);
    expect(parseFilter({ dueDate: { from: "2026-02-03", to: "2026-02-01" } }).ok).toBe(false);
    expect(parseFilter({ dueDate: {} }).ok).toBe(false);
    expect(parseFilter({ blocked: "yes" }).ok).toBe(false);
    expect(parseFilter({ text: " " }).ok).toBe(false);
    expect(parseFilter([]).ok).toBe(false);
    expect(parseFilter({ labelIds: Array.from({ length: 101 }, (_, i) => `l${i}`) }).ok).toBe(
      false,
    );
  });

  it("collects the referenced ids without none and me", () => {
    expect(
      filterReferences({ assigneeIds: [ME, null, "u2"], labelIds: [null, "l"], areaIds: ["a"] }),
    ).toMatchObject({ assigneeIds: ["u2"], labelIds: ["l"], areaIds: ["a"], typeIds: [] });
  });
});

describe("display", () => {
  it("falls back to defaults for unknown values", () => {
    expect(parseDisplay(undefined)).toEqual(DEFAULT_DISPLAY);
    expect(parseDisplay({ layout: "board", groupBy: "nope" })).toEqual({
      ...DEFAULT_DISPLAY,
      layout: "board",
    });
  });

  it("accepts only complete, valid display objects as API input", () => {
    expect(isDisplay(DEFAULT_DISPLAY)).toBe(true);
    expect(isDisplay({ ...DEFAULT_DISPLAY, extra: 1 })).toBe(false);
    expect(isDisplay({ ...DEFAULT_DISPLAY, orderBy: "nope" })).toBe(false);
    expect(isDisplay({ layout: "list" })).toBe(false);
  });
});

describe("grouping", () => {
  it("groups by the chosen attribute, none in the empty key", () => {
    const it1 = item({ assigneeId: null, statusId: "s1" });
    expect(groupKeyOf(it1, "assignee")).toBe(NO_GROUP);
    expect(groupKeyOf(it1, "status_group")).toBe("unstarted");
    expect(groupKeyOf(it1, "status", (id) => `col-${id}`)).toBe("col-s1");
    expect(groupKeyOf(it1, "none")).toBe(NO_GROUP);
  });

  it("puts statuses of the same name and group in one column", () => {
    expect(statusColumnKey({ name: "In Progress", group: "started" })).toBe(
      statusColumnKey({ name: " in  progress", group: "started" }),
    );
    expect(statusColumnKey({ name: "Done", group: "completed" })).not.toBe(
      statusColumnKey({ name: "Done", group: "cancelled" }),
    );
  });
});

describe("sorting and nesting", () => {
  const s = (id: string, over: Partial<SortableItem & { parentId: string | null }> = {}) => ({
    id,
    parentId: null,
    title: id,
    identifier: id,
    priority: "none" as const,
    startDate: null,
    dueDate: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...over,
  });

  it("sorts by priority, then newest", () => {
    const items = [
      s("a", { priority: "low" }),
      s("b", { priority: "urgent" }),
      s("c", { priority: "low", createdAt: "2026-02-01T00:00:00Z" }),
    ];
    expect([...items].sort(compareItems("priority")).map((x) => x.id)).toEqual(["b", "c", "a"]);
  });

  it("sorts by status group, then priority, then newest", () => {
    const groups: Record<string, StatusGroup> = {
      a: "completed",
      b: "started",
      c: "backlog",
      d: "started",
      e: "started",
    };
    const items = [
      s("a", { priority: "urgent" }),
      s("b", { priority: "low" }),
      s("c"),
      s("d", { priority: "high", createdAt: "2026-01-01T00:00:00Z" }),
      s("e", { priority: "high", createdAt: "2026-02-01T00:00:00Z" }),
    ];
    const compare = compareItems<ReturnType<typeof s>>(
      "status",
      undefined,
      undefined,
      (x) => groups[x.id] ?? "backlog",
    );
    expect([...items].sort(compare).map((x) => x.id)).toEqual(["c", "e", "d", "b", "a"]);
  });

  it("keeps project displays complete and never grouped by project", () => {
    expect(isProjectDisplay(PROJECT_DEFAULT_DISPLAY)).toBe(true);
    expect(isProjectDisplay({ ...PROJECT_DEFAULT_DISPLAY, groupBy: "none" })).toBe(true);
    expect(isProjectDisplay({ ...PROJECT_DEFAULT_DISPLAY, groupBy: "project" })).toBe(false);
    expect(isProjectDisplay({ layout: "list" })).toBe(false);
  });

  it("sorts dates earliest first with missing ones last", () => {
    const items = [s("a"), s("b", { dueDate: "2026-03-01" }), s("c", { dueDate: "2026-02-01" })];
    expect([...items].sort(compareItems("due_date")).map((x) => x.id)).toEqual(["c", "b", "a"]);
  });

  it("sorts by weight, heaviest first, using the rank given", () => {
    const weights: Record<string, number | null> = { a: 1, b: null, c: 8 };
    const items = [s("a"), s("b"), s("c")];
    const compare = compareItems<ReturnType<typeof s>>("weight", (x) => weights[x.id] ?? null);
    expect([...items].sort(compare).map((x) => x.id)).toEqual(["c", "a", "b"]);
  });

  it("nests children under parents that are present, others stay at the top", () => {
    const items = [
      s("child", { parentId: "parent", priority: "urgent" }),
      s("parent"),
      s("orphan", { parentId: "missing" }),
      s("grandchild", { parentId: "child" }),
    ];
    const compare = compareItems<ReturnType<typeof s>>("title");
    expect(nestItems(items, compare).map((x) => [x.item.id, x.depth])).toEqual([
      ["orphan", 0],
      ["parent", 0],
      ["child", 1],
      ["grandchild", 2],
    ]);
    expect(arrangeItems(items, "hidden", compare).map((x) => x.item.id)).toEqual(["parent"]);
    expect(arrangeItems(items, "flat", compare)).toHaveLength(4);
  });
});

describe("origin filters", () => {
  const base = {
    identifier: "HL-1",
    title: "t",
    areaId: "a",
    subAreaId: null,
    projectId: null,
    milestoneId: null,
    typeId: "t",
    statusId: "s",
    statusGroup: "backlog",
    assigneeId: null,
    priority: "none",
    labelIds: [],
    weightStepId: null,
    startDate: null,
    dueDate: null,
    parentId: null,
    childCount: 0,
    blocked: false,
    blocking: false,
  } as const;
  const ctx = { today: "2026-12-11", userId: null };
  const intake = "11111111-1111-4111-8111-111111111111";

  it("filters by any intake, a specific one and none", () => {
    const fromIntake = { ...base, originIntakeId: intake, fromIntake: true };
    const deleted = { ...base, originIntakeId: null, fromIntake: true };
    expect(matchesFilter(fromIntake, { fromIntake: true }, ctx)).toBe(true);
    expect(matchesFilter(deleted, { fromIntake: true }, ctx)).toBe(true);
    expect(matchesFilter(base, { fromIntake: true }, ctx)).toBe(false);
    expect(matchesFilter(base, { fromIntake: false }, ctx)).toBe(true);
    expect(matchesFilter(fromIntake, { intakeIds: [intake] }, ctx)).toBe(true);
    expect(matchesFilter(deleted, { intakeIds: [intake] }, ctx)).toBe(false);
    expect(matchesFilter(base, { intakeIds: [null] }, ctx)).toBe(true);
    expect(matchesFilter(fromIntake, { intakeIds: [null] }, ctx)).toBe(false);
  });

  it("parses them", () => {
    expect(parseFilter({ fromIntake: true, intakeIds: [intake, null] })).toEqual({
      ok: true,
      value: { fromIntake: true, intakeIds: [intake, null] },
    });
    expect(parseFilter({ fromIntake: "yes" }).ok).toBe(false);
    expect(parseFilter({ intakeIds: [] }).ok).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  parseQuickDate,
  parseQuickInput,
  type QuickCatalog,
  type QuickContext,
  quickSuggestions,
} from "./quick-create.ts";
import { resolveAttributeRules } from "./work-item-types.ts";

const catalog: QuickCatalog = {
  types: [
    { id: "task", name: "Task", attributes: resolveAttributeRules({}, false) },
    { id: "feature", name: "Feature", attributes: resolveAttributeRules({}, false) },
    {
      id: "note",
      name: "Note",
      attributes: resolveAttributeRules(
        { priority: "forbidden", assignee: "forbidden", labels: "forbidden" },
        false,
      ),
    },
  ],
  areas: [
    {
      id: "hl",
      key: "HL",
      name: "Home Lab",
      defaultTypeId: "task",
      allowedTypeIds: ["task", "feature", "note"],
      subAreas: [
        { id: "backup", name: "Backup" },
        { id: "net", name: "Network gear" },
      ],
    },
    {
      id: "ho",
      key: "HO",
      name: "House",
      defaultTypeId: "note",
      allowedTypeIds: ["note"],
      subAreas: [{ id: "bath", name: "Bathroom" }],
    },
  ],
  members: [
    { id: "p", name: "Pascal Greilach" },
    { id: "s1", name: "Sam Miller" },
    { id: "s2", name: "Sam Baker" },
  ],
  labels: [
    { id: "sec", name: "Security" },
    { id: "ui", name: "UI" },
  ],
  projects: [{ id: "new", name: "New bathroom" }],
  milestones: [],
};
/** A Wednesday. */
const context: QuickContext = { areaId: "hl", today: "2026-12-23" };
const parse = (input: string, over: Partial<QuickContext> = {}) =>
  parseQuickInput(input, catalog, { ...context, ...over });
const reasons = (input: string) => parse(input).tokens.map((t) => t.reason);

describe("parseQuickInput", () => {
  it("reads the example", () => {
    expect(parse("Quick work item creation :Feature !! @Pascal")).toMatchObject({
      title: "Quick work item creation",
      typeId: "feature",
      priority: "medium",
      assigneeId: "p",
      areaId: "hl",
    });
  });

  it("reads every attribute", () => {
    expect(
      parse('Fix !!!! #Security #ui /HL/Backup +"New bathroom" >tomorrow @"sam miller"'),
    ).toMatchObject({
      title: "Fix",
      priority: "urgent",
      labelIds: ["sec", "ui"],
      areaId: "hl",
      subAreaId: "backup",
      projectId: "new",
      dueDate: "2026-12-24",
      assigneeId: "s1",
    });
  });

  it("leaves signs inside words and lone signs alone", () => {
    const text = "a/b mail me@example.com broken!! C# !important 1+1 a : b / c > d";
    expect(parse(text)).toMatchObject({ title: text, tokens: [] });
  });

  it("keeps escaped words without the backslash", () => {
    expect(parse("ask \\@Pascal \\!! a\\b")).toMatchObject({
      title: "ask @Pascal !! a\\b",
      assigneeId: null,
      priority: null,
    });
  });

  it("finds names by a whole word only, and only if unique", () => {
    expect(parse("x @Greilach").assigneeId).toBe("p");
    expect(parse("x @Pas")).toMatchObject({ assigneeId: null, title: "x @Pas" });
    expect(parse("x @Sam")).toMatchObject({ assigneeId: null, title: "x @Sam" });
    expect(reasons("x @Sam @Nobody #new")).toEqual(["ambiguous", "unknown", "unknown"]);
  });

  it("applies the last of repeated values and keeps the earlier ones", () => {
    const result = parse("x !! !!! @Pascal");
    expect(result).toMatchObject({ priority: "high", title: "x !!" });
    expect(result.tokens.map((t) => t.reason)).toEqual(["repeated", undefined, undefined]);
    expect(parse("x :Feature :Nope")).toMatchObject({ typeId: "feature", title: "x :Nope" });
  });

  it("keeps a type the area doesn't allow and forbidden attributes in the title", () => {
    expect(parse("x :Task /HO")).toMatchObject({ typeId: "note", title: "x :Task" });
    expect(reasons("x :Task /HO")).toEqual(["typeNotAllowed", undefined]);
    expect(parse("x :Note !! @Pascal #UI")).toMatchObject({
      title: "x !! @Pascal #UI",
      priority: null,
      assigneeId: null,
      labelIds: [],
    });
    expect(reasons("x :Note !! >heute")).toEqual([undefined, "forbidden", undefined]);
  });

  it("resolves areas by key or name, sub-areas in the current area", () => {
    expect(parse("x /house")).toMatchObject({ areaId: "ho", typeId: "note" });
    expect(parse("x /lab")).toMatchObject({ areaId: "hl" });
    expect(parse("x /Backup")).toMatchObject({ areaId: "hl", subAreaId: "backup" });
    expect(parse('x /HL/"Network gear"').subAreaId).toBe("net");
    expect(parse('x /"Home Lab"/network').subAreaId).toBe("net");
    expect(parse("x /Bathroom")).toMatchObject({ subAreaId: null, title: "x /Bathroom" });
    expect(parse("see /usr/local/bin").title).toBe("see /usr/local/bin");
  });

  it("drops the context's sub-area only when the area changes", () => {
    expect(parse("x", { subAreaId: "backup" }).subAreaId).toBe("backup");
    expect(parse("x /HL", { subAreaId: "backup" }).subAreaId).toBe("backup");
    expect(parse("x /HO", { subAreaId: "backup" }).subAreaId).toBeNull();
  });

  it("falls back to the last used area, else none", () => {
    expect(parse("x", { areaId: undefined, lastAreaId: "ho" }).areaId).toBe("ho");
    expect(parse("x", { areaId: undefined })).toMatchObject({ areaId: null, typeId: null });
    expect(parse("x", { areaId: undefined, lastAreaId: "gone" }).areaId).toBeNull();
  });

  it("presets the project of the context", () => {
    expect(parse("x", { projectId: "new" }).projectId).toBe("new");
  });

  it("has an empty title when everything was applied", () => {
    expect(parse("!! @Pascal").title).toBe("");
  });
});

describe("parseQuickDate", () => {
  const today = "2026-12-23";
  it.each([
    ["today", "2026-12-23"],
    ["Heute", "2026-12-23"],
    ["morgen", "2026-12-24"],
    ["übermorgen", "2026-12-25"],
    ["the day after tomorrow", "2026-12-25"],
    ["Thu", "2026-12-24"],
    ["Mi", "2026-12-30"],
    ["wednesday", "2026-12-30"],
    ["Montag", "2026-12-28"],
    ["23.12.", "2026-12-23"],
    ["1.1.", "2027-01-01"],
    ["29.2.", "2028-02-29"],
    ["24.12.2025", "2025-12-24"],
    ["2027-03-01", "2027-03-01"],
  ])("%s → %s", (value, date) => {
    expect(parseQuickDate(value, today)).toBe(date);
  });

  it("crosses the turn of the year", () => {
    expect(parseQuickDate("tomorrow", "2026-12-31")).toBe("2027-01-01");
    expect(parseQuickDate("Fr", "2026-12-31")).toBe("2027-01-01");
  });

  it.each(["31.2.", "24.12", "12/24", "2026-13-01", "soon", ""])("refuses %s", (value) => {
    expect(parseQuickDate(value, today)).toBeNull();
  });
});

describe("quickSuggestions", () => {
  const suggest = (input: string, over: Partial<QuickContext> = {}) =>
    quickSuggestions(input, input.length, catalog, { ...context, ...over }, "de");
  const inserts = (input: string) => suggest(input)?.items.map((i) => i.insert);

  it("offers matches and adds quotes", () => {
    expect(inserts("x @pas")).toEqual(['@"Pascal Greilach"']);
    expect(inserts("x +ba")).toEqual(['+"New bathroom"']);
    expect(inserts("x !!!")).toEqual(["!!!", "!!!!"]);
    expect(inserts("x >mo")).toEqual([">morgen", ">Montag"]);
    expect(inserts("x /ba")).toEqual(["/Backup"]);
    expect(inserts("x /HL/")).toEqual(["/HL/Backup", '/HL/"Network gear"']);
    expect(inserts('x @"Sam M')).toEqual(['@"Sam Miller"']);
  });

  it("offers only what fits the area and type", () => {
    expect(inserts("/HO x :")).toEqual([":Note"]);
    expect(suggest("x :Note @")).toBeNull();
  });

  it("is silent outside the syntax", () => {
    expect(suggest("a/b")).toBeNull();
    expect(suggest("x @Pascal ")).toBeNull();
  });
});

describe("milestones (%)", () => {
  const withMilestones: QuickCatalog = {
    ...catalog,
    milestones: [
      { id: "m11", name: "1.1", areaId: "hl", subAreaId: null },
      { id: "restore", name: "Restore drill", areaId: "hl", subAreaId: "backup" },
      { id: "house", name: "Move in", areaId: "ho", subAreaId: null },
    ],
  };
  const run = (input: string, over: Partial<QuickContext> = {}) =>
    parseQuickInput(input, withMilestones, { ...context, ...over });

  it("applies a milestone that fits the resulting area and sub-area", () => {
    expect(run("Fix export %1.1")).toMatchObject({ title: "Fix export", milestoneId: "m11" });
    expect(run('x /Backup %"restore drill"')).toMatchObject({
      title: "x",
      subAreaId: "backup",
      milestoneId: "restore",
    });
    expect(run("x %1.1 /Backup").milestoneId).toBe("m11");
  });

  it("keeps a milestone that doesn't fit in the title", () => {
    expect(run("x %drill")).toMatchObject({ title: "x %drill", milestoneId: null });
    expect(run("x %1.1 /HO")).toMatchObject({ title: "x %1.1", milestoneId: null });
    expect(run("x %move")).toMatchObject({ title: "x %move", milestoneId: null });
    expect(run("save 50% and 50 %")).toMatchObject({ title: "save 50% and 50 %", tokens: [] });
    expect(run("x \\%1.1")).toMatchObject({ title: "x %1.1", milestoneId: null });
  });

  it("presets the milestone of the context while the place fits it", () => {
    expect(run("x", { milestoneId: "m11" }).milestoneId).toBe("m11");
    expect(run("x /HO", { milestoneId: "m11" }).milestoneId).toBeNull();
  });

  it("suggests only fitting milestones", () => {
    const names = (input: string, over: Partial<QuickContext> = {}) =>
      quickSuggestions(
        input,
        input.length,
        withMilestones,
        { ...context, ...over },
        "de",
      )?.items.map((i) => i.insert);
    expect(names("x %")).toEqual(["%1.1"]);
    expect(names("x %", { subAreaId: "backup" })).toEqual(["%1.1", '%"Restore drill"']);
  });
});

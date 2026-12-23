/**
 * Quick work item creation: one typed line into title and attributes
 * (docs/domain/work-items.md#quick-create-syntax). Pure.
 */
import { type MilestonePlace, milestoneAccepts } from "./milestones.ts";
import { nameIdentity } from "./structure.ts";
import type { AttributeRules } from "./work-item-types.ts";
import type { Priority } from "./work-items.ts";

export interface QuickNamed {
  id: string;
  name: string;
}

export interface QuickArea extends QuickNamed {
  key: string;
  defaultTypeId: string | null;
  allowedTypeIds: readonly string[];
  /** Only those that can be assigned (not archived). */
  subAreas: readonly QuickNamed[];
}

export type QuickMilestone = QuickNamed & MilestonePlace;

/** What can be named: only what the create dialog offers (no viewers, nothing archived). */
export interface QuickCatalog {
  types: readonly (QuickNamed & { attributes: AttributeRules })[];
  areas: readonly QuickArea[];
  members: readonly QuickNamed[];
  labels: readonly QuickNamed[];
  projects: readonly QuickNamed[];
  milestones: readonly QuickMilestone[];
}

export interface QuickContext {
  /** Area (and sub-area) of the page, or the area of the open work item. */
  areaId?: string | undefined;
  subAreaId?: string | undefined;
  /** Used when the page has no area. */
  lastAreaId?: string | undefined;
  projectId?: string | undefined;
  /** Preset on a milestone page; dropped when the typed place doesn't fit it. */
  milestoneId?: string | undefined;
  /** The member's calendar day, `YYYY-MM-DD`. */
  today: string;
}

export type QuickAttribute =
  | "type"
  | "priority"
  | "assignee"
  | "label"
  | "place"
  | "project"
  | "milestone"
  | "dueDate";

export type QuickReason = "unknown" | "ambiguous" | "typeNotAllowed" | "forbidden" | "repeated";

/** A word of the input that uses the syntax. */
export interface QuickToken {
  start: number;
  end: number;
  text: string;
  attribute: QuickAttribute;
  /** Applied words leave the title; the others stay in it, for `reason`. */
  applied: boolean;
  reason?: QuickReason;
}

export interface QuickResult {
  title: string;
  areaId: string | null;
  subAreaId: string | null;
  typeId: string | null;
  projectId: string | null;
  milestoneId: string | null;
  assigneeId: string | null;
  priority: Priority | null;
  labelIds: string[];
  dueDate: string | null;
  tokens: QuickToken[];
}

const SIGNS: Record<string, QuickAttribute> = {
  ":": "type",
  "!": "priority",
  "@": "assignee",
  "#": "label",
  "/": "place",
  "+": "project",
  "%": "milestone",
  ">": "dueDate",
};

const PRIORITY_WORDS: Record<string, Priority> = {
  "!": "low",
  "!!": "medium",
  "!!!": "high",
  "!!!!": "urgent",
};

interface Word {
  start: number;
  end: number;
  text: string;
}

/** Splits at whitespace; a quote directly after a sign (or a `/` of a path) keeps spaces. */
function words(input: string): Word[] {
  const result: Word[] = [];
  const isSpace = (i: number) => /\s/.test(input[i] ?? "");
  let i = 0;
  while (i < input.length) {
    if (isSpace(i)) {
      i += 1;
      continue;
    }
    const start = i;
    const sign = input[i] ?? "";
    const quotable = sign !== "!" && sign in SIGNS;
    i += 1;
    while (i < input.length && !isSpace(i)) {
      if (
        quotable &&
        input[i] === '"' &&
        (i === start + 1 || (sign === "/" && input[i - 1] === "/"))
      ) {
        const closing = input.indexOf('"', i + 1);
        i = closing < 0 ? input.length : closing + 1;
      } else i += 1;
    }
    result.push({ start, end: i, text: input.slice(start, i) });
  }
  return result;
}

const unquote = (value: string) => value.replace(/^"/, "").replace(/"$/, "");

/** The parts of a path (`HL/"Back up"`), split at slashes outside quotes. */
function segments(value: string): string[] {
  const parts = value.match(/(?:"[^"]*(?:"|$)|[^/"]|(?<=[^/])")+|(?<=\/|^)(?=\/|$)/g) ?? [""];
  return parts.map(unquote);
}

type Found<T> = { item: T } | { reason: "unknown" | "ambiguous" };

const only = <T>(found: T[]): Found<T> | null => {
  const [first, ...rest] = found;
  if (first === undefined) return null;
  return rest.length === 0 ? { item: first } : { reason: "ambiguous" };
};

const hasFullName = (name: string, query: string) => nameIdentity(name) === query;
const hasWord = (name: string, query: string) => nameIdentity(name).split(" ").includes(query);

/** The milestones that can hold a work item at this place. */
const fittingMilestones = (
  catalog: QuickCatalog,
  areaId: string | null,
  subAreaId: string | null,
) =>
  areaId === null
    ? []
    : catalog.milestones.filter((m) => milestoneAccepts(m, { areaId, subAreaId }));

/** By the full name, else by one whole word of it, if that is unique. */
function byName<T extends QuickNamed>(value: string, items: readonly T[]): Found<T> {
  const query = nameIdentity(value);
  if (query === "") return { reason: "unknown" };
  return (
    only(items.filter((item) => hasFullName(item.name, query))) ??
    only(items.filter((item) => hasWord(item.name, query))) ?? { reason: "unknown" }
  );
}

interface Place {
  areaId: string;
  subAreaId: string | null;
}

function findArea(value: string, areas: readonly QuickArea[]): Found<QuickArea> {
  const query = nameIdentity(value);
  const key = areas.find((area) => area.key.toLowerCase() === query);
  return key ? { item: key } : byName(value, areas);
}

/** `HL`, `HL/Backup`, or `Backup` in the current area. An area wins over an equally named sub-area. */
function findPlace(
  path: string,
  areas: readonly QuickArea[],
  current: QuickArea | undefined,
): Found<Place> {
  const [first = "", second, ...more] = segments(path);
  if (more.length > 0 || first === "") return { reason: "unknown" };
  if (second !== undefined) {
    const area = findArea(first, areas);
    if ("reason" in area) return area;
    const sub = byName(second, area.item.subAreas);
    return "reason" in sub ? sub : { item: { areaId: area.item.id, subAreaId: sub.item.id } };
  }
  const query = nameIdentity(first);
  const asArea = (area: QuickArea): Place => ({ areaId: area.id, subAreaId: null });
  const subAreas = current?.subAreas ?? [];
  const asSub = (sub: QuickNamed): Place => ({ areaId: current?.id ?? "", subAreaId: sub.id });
  const key = areas.find((area) => area.key.toLowerCase() === query);
  if (key) return { item: asArea(key) };
  return (
    only(areas.filter((a) => hasFullName(a.name, query)).map(asArea)) ??
    only(subAreas.filter((s) => hasFullName(s.name, query)).map(asSub)) ??
    only([
      ...areas.filter((a) => hasWord(a.name, query)).map(asArea),
      ...subAreas.filter((s) => hasWord(s.name, query)).map(asSub),
    ]) ?? { reason: "unknown" }
  );
}

// --- Dates -------------------------------------------------------------------------------------

const DAY = 86_400_000;
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);

/** `null` for days that don't exist (31.2.). */
function calendarDay(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCFullYear(year);
  const exists = date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return exists ? iso(date.getTime()) : null;
}

const RELATIVE_DAYS: Record<string, number> = {
  heute: 0,
  today: 0,
  morgen: 1,
  tomorrow: 1,
  übermorgen: 2,
  uebermorgen: 2,
  overmorrow: 2,
  "day after tomorrow": 2,
  "the day after tomorrow": 2,
};

/** Sunday first, as `getUTCDay` counts. */
const WEEKDAYS: readonly (readonly string[])[] = [
  ["sonntag", "so", "sunday", "sun"],
  ["montag", "mo", "monday", "mon"],
  ["dienstag", "di", "tuesday", "tue", "tues"],
  ["mittwoch", "mi", "wednesday", "wed"],
  ["donnerstag", "do", "thursday", "thu", "thur", "thurs"],
  ["freitag", "fr", "friday", "fri"],
  ["samstag", "sa", "saturday", "sat"],
];

/** German and English words, `24.12.`, `24.12.2026` or `2026-12-24`; `null` if none of them. */
export function parseQuickDate(value: string, today: string): string | null {
  const word = nameIdentity(value);
  const now = Date.parse(`${today}T00:00:00Z`);
  const offset = RELATIVE_DAYS[word];
  if (offset !== undefined) return iso(now + offset * DAY);
  const weekday = WEEKDAYS.findIndex((names) => names.includes(word));
  // The next one after today.
  if (weekday >= 0) return iso(now + (((weekday - new Date(now).getUTCDay() + 6) % 7) + 1) * DAY);
  const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(word);
  if (full) return calendarDay(Number(full[1]), Number(full[2]), Number(full[3]));
  const dotted = /^(\d{1,2})\.(\d{1,2})\.(\d{4})?$/.exec(word);
  if (!dotted) return null;
  const [, day, month, year] = dotted;
  if (year) return calendarDay(Number(year), Number(month), Number(day));
  // The next occurrence from today on; 29.2. may be years away.
  const thisYear = Number(today.slice(0, 4));
  for (let next = thisYear; next <= thisYear + 8; next++) {
    const date = calendarDay(next, Number(month), Number(day));
    if (date && date >= today) return date;
  }
  return null;
}

// --- Parser ------------------------------------------------------------------------------------

type Candidate = QuickToken & { value: string };

/** Marks the last usable value as applied; earlier ones are repeats and stay in the title. */
function lastOf<T>(found: [Candidate, Found<T> | { reason: QuickReason }][]): T | null {
  let applied: { token: Candidate; item: T } | null = null;
  for (const [token, result] of found) {
    if ("reason" in result) {
      token.reason = result.reason;
      continue;
    }
    if (applied) {
      applied.token.applied = false;
      applied.token.reason = "repeated";
    }
    token.applied = true;
    applied = { token, item: result.item };
  }
  return applied?.item ?? null;
}

export function parseQuickInput(
  input: string,
  catalog: QuickCatalog,
  context: QuickContext,
): QuickResult {
  const all = words(input);
  const candidates: Candidate[] = [];
  for (const word of all) {
    const attribute = SIGNS[word.text[0] ?? ""];
    if (!attribute) continue;
    if (attribute === "priority" ? !(word.text in PRIORITY_WORDS) : word.text.length === 1)
      continue;
    candidates.push({ ...word, attribute, applied: false, value: word.text.slice(1) });
  }
  const of = (attribute: QuickAttribute) => candidates.filter((c) => c.attribute === attribute);
  const areaOf = (id: string | undefined) => catalog.areas.find((area) => area.id === id);

  // Place first: it decides which types exist; the type then decides which attributes do.
  const current = areaOf(context.areaId) ?? areaOf(context.lastAreaId);
  const place = lastOf(of("place").map((c) => [c, findPlace(c.value, catalog.areas, current)]));
  const area = areaOf(place?.areaId) ?? current;
  const contextSub =
    area && area.id === context.areaId
      ? area.subAreas.find((sub) => sub.id === context.subAreaId)?.id
      : undefined;

  const typedType = lastOf(
    of("type").map((c) => {
      const found = byName(unquote(c.value), catalog.types);
      const allowed = !("item" in found) || !area || area.allowedTypeIds.includes(found.item.id);
      return [c, allowed ? found : { reason: "typeNotAllowed" as const }];
    }),
  );
  const fallback = area?.allowedTypeIds.includes(area.defaultTypeId ?? "")
    ? area.defaultTypeId
    : catalog.types.find((t) => area?.allowedTypeIds.includes(t.id))?.id;
  const type = typedType ?? catalog.types.find((t) => t.id === fallback);
  const forbidden = (attribute: keyof AttributeRules) =>
    type?.attributes[attribute] === "forbidden";

  const single = <T>(
    attribute: QuickAttribute,
    rule: keyof AttributeRules | null,
    find: (value: string) => Found<T>,
  ): T | null =>
    lastOf(
      of(attribute).map((c) => {
        const found = find(c.value);
        const refused = rule && "item" in found && forbidden(rule);
        return [c, refused ? { reason: "forbidden" as const } : found];
      }),
    );

  const priority = single("priority", "priority", (value) => ({
    item: PRIORITY_WORDS[`!${value}`] as Priority,
  }));
  const assignee = single("assignee", "assignee", (value) =>
    byName(unquote(value), catalog.members),
  );
  const project = single("project", null, (value) => byName(unquote(value), catalog.projects));
  const subAreaId = place?.subAreaId ?? contextSub ?? null;
  const fitting = fittingMilestones(catalog, area?.id ?? null, subAreaId);
  const milestone = single("milestone", null, (value) => byName(unquote(value), fitting));
  const dueDate = single("dueDate", "dueDate", (value) => {
    const date = parseQuickDate(unquote(value), context.today);
    return date ? { item: date } : { reason: "unknown" };
  });

  const labelIds = new Set<string>();
  for (const token of of("label")) {
    const found = byName(unquote(token.value), catalog.labels);
    if ("reason" in found) token.reason = found.reason;
    else if (forbidden("labels")) token.reason = "forbidden";
    else {
      token.applied = true;
      labelIds.add(found.item.id);
    }
  }

  const applied = new Set(candidates.filter((c) => c.applied).map((c) => c.start));
  const title = all
    .filter((word) => !applied.has(word.start))
    // A backslash keeps a word that would otherwise count; it isn't part of the title.
    .map((word) => (/^\\[:!@#/+%>]/.test(word.text) ? word.text.slice(1) : word.text))
    .join(" ");

  return {
    title,
    areaId: area?.id ?? null,
    subAreaId,
    typeId: type?.id ?? null,
    projectId: project?.id ?? catalog.projects.find((p) => p.id === context.projectId)?.id ?? null,
    milestoneId: milestone?.id ?? fitting.find((m) => m.id === context.milestoneId)?.id ?? null,
    assigneeId: assignee?.id ?? null,
    priority,
    labelIds: [...labelIds],
    dueDate,
    tokens: candidates.map(({ value: _, ...token }) => token),
  };
}

// --- Suggestions -------------------------------------------------------------------------------

export interface QuickSuggestion {
  /** The word that replaces the typed one. */
  insert: string;
  /** Id of the suggested thing; for priorities and dates the priority or the date. */
  value: string;
  /** The name to show; empty for priorities. */
  name: string;
}

export interface QuickSuggestions {
  attribute: QuickAttribute;
  /** The range of the input `insert` replaces. */
  start: number;
  end: number;
  items: QuickSuggestion[];
}

const DATE_WORDS = {
  de: [
    "heute",
    "morgen",
    "übermorgen",
    "Montag",
    "Dienstag",
    "Mittwoch",
    "Donnerstag",
    "Freitag",
    "Samstag",
    "Sonntag",
  ],
  en: [
    "today",
    "tomorrow",
    "day after tomorrow",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ],
};

const quoted = (name: string) => (/[\s/]/.test(name) ? `"${name}"` : name);

const startsLike = (name: string, query: string) =>
  nameIdentity(name).startsWith(query) ||
  nameIdentity(name)
    .split(" ")
    .some((word) => word.startsWith(query));

/** What to offer for the word the caret is in, or `null`. */
export function quickSuggestions(
  input: string,
  caret: number,
  catalog: QuickCatalog,
  context: QuickContext,
  language: "de" | "en",
): QuickSuggestions | null {
  const word = words(input).find((w) => w.start < caret && caret <= w.end);
  const sign = word?.text[0] ?? "";
  const attribute = SIGNS[sign];
  if (!word || !attribute) return null;

  const typed = input.slice(word.start + 1, caret);
  const query = nameIdentity(unquote(typed));
  const result = parseQuickInput(input, catalog, context);
  const rules = catalog.types.find((t) => t.id === result.typeId)?.attributes;
  const area = catalog.areas.find((a) => a.id === result.areaId);

  const named = (list: readonly QuickNamed[]) =>
    list
      .filter((item) => startsLike(item.name, query))
      .map((item) => ({ insert: sign + quoted(item.name), value: item.id, name: item.name }));

  const items = ((): QuickSuggestion[] => {
    switch (attribute) {
      case "type":
        return named(catalog.types.filter((t) => !area || area.allowedTypeIds.includes(t.id)));
      case "priority":
        if (rules?.priority === "forbidden") return [];
        return Object.entries(PRIORITY_WORDS)
          .filter(([text]) => text.startsWith(word.text))
          .map(([text, priority]) => ({ insert: text, value: priority, name: "" }));
      case "assignee":
        return rules?.assignee === "forbidden" ? [] : named(catalog.members);
      case "label":
        return rules?.labels === "forbidden" ? [] : named(catalog.labels);
      case "project":
        return named(catalog.projects);
      case "milestone":
        return named(fittingMilestones(catalog, result.areaId, result.subAreaId));
      case "dueDate":
        if (rules?.dueDate === "forbidden") return [];
        return DATE_WORDS[language]
          .filter((name) => nameIdentity(name).startsWith(query))
          .map((name) => ({
            insert: sign + quoted(name),
            value: parseQuickDate(name, context.today) ?? "",
            name,
          }));
      case "place":
        return placeSuggestions(typed, catalog, context);
    }
  })();

  return items.length === 0 ? null : { attribute, start: word.start, end: word.end, items };
}

function placeSuggestions(
  typed: string,
  catalog: QuickCatalog,
  context: QuickContext,
): QuickSuggestion[] {
  const [first = "", second, ...more] = segments(typed);
  if (more.length > 0) return [];
  const query = nameIdentity(second ?? first);
  const sub = (area: QuickArea, item: QuickNamed, withKey: boolean) => ({
    insert: withKey ? `/${area.key}/${quoted(item.name)}` : `/${quoted(item.name)}`,
    value: item.id,
    name: `${area.name} / ${item.name}`,
  });
  if (second !== undefined) {
    const found = findArea(first, catalog.areas);
    if ("reason" in found) return [];
    return found.item.subAreas
      .filter((s) => startsLike(s.name, query))
      .map((s) => sub(found.item, s, true));
  }
  const current =
    catalog.areas.find((a) => a.id === context.areaId) ??
    catalog.areas.find((a) => a.id === context.lastAreaId);
  const areas = catalog.areas
    .filter((a) => a.key.toLowerCase().startsWith(query) || startsLike(a.name, query))
    .map((a) => ({ insert: `/${a.key}`, value: a.id, name: a.name }));
  const subAreas = (current?.subAreas ?? [])
    .filter((s) => startsLike(s.name, query))
    .map((s) => {
      // An equally named area would win over the bare name.
      const clash = catalog.areas.some(
        (a) =>
          hasFullName(a.name, nameIdentity(s.name)) || hasFullName(a.key, nameIdentity(s.name)),
      );
      return sub(current as QuickArea, s, clash);
    });
  return [...areas, ...subAreas];
}

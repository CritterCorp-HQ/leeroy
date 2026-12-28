/**
 * The MCP tools (ADR 0106). Task-oriented, not one per REST endpoint, but each one is only a
 * translation: names to ids, then calls to `/api/v1` routes through {@link InternalCall}. Which
 * routes a tool calls (`routes`) is what `tools/list` derives its claim filter from; the routes
 * themselves still decide, so a tool called without its claim is refused there.
 */
import {
  COLOR_NAMES,
  PRIORITIES,
  PROJECT_STATUSES,
  projectProgress,
  RELATION_VIEWS,
  STATUS_GROUPS,
} from "@leeroy/core";
import { z } from "zod";
import { calendarDate } from "../lib/schemas.ts";
import { isUuid } from "../lib/uuid.ts";
import { type InternalCall, ToolError } from "./client.ts";
import {
  type Area,
  idOrName,
  type Lookup,
  type Milestone,
  matches,
  pickOne,
  type WorkItemType,
} from "./lookup.ts";
import { presentComment, presentTimelineEntry, type TimelineEntry } from "./timeline.ts";

export interface ToolContext {
  call: InternalCall;
  lookup: Lookup;
}

export interface Tool {
  name: string;
  description: string;
  input: z.ZodObject;
  readOnly: boolean;
  idempotent?: boolean;
  /** Removes or overwrites data for good: clients are told so (`destructiveHint`). */
  destructive?: boolean;
  /** `METHOD /workspaces/:workspaceId/…` of the routes the tool is about: its claims come from them. */
  routes: string[];
  run: (args: never, context: ToolContext) => Promise<unknown>;
}

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

const many = <T extends z.ZodType>(schema: T) => z.union([schema, z.array(schema).min(1).max(100)]);
const asList = <T>(value: T | T[]): T[] => (Array.isArray(value) ? value : [value]);

/** How texts name members (ADR 0116), for every field that takes Markdown. */
const MENTIONS = "Mention a member as `[@Name](mention:<id>)`, with the id from `list_members`.";

// --- REST shapes (only what the tools read) ------------------------------------------------------

interface LabelRow {
  id: string;
  name: string;
  color: string | null;
  workItemCount: number;
}

interface Item {
  github?: {
    repository: string;
    number: number;
    url: string;
    authorLogin: string;
    state: "open" | "closed";
    gone: "deleted" | "transferred" | null;
  } | null;
  id: string;
  identifier: string;
  title: string;
  typeId: string;
  statusId: string;
  statusGroup?: string;
  areaId: string;
  subAreaId: string | null;
  projectId: string | null;
  milestoneId: string | null;
  priority: string;
  assigneeId: string | null;
  weightStepId: string | null;
  startDate: string | null;
  dueDate: string | null;
  labelIds: string[];
  parentId: string | null;
  /** On a work item: when it was archived. On a parent, child or related one: `archived`. */
  archivedAt?: string | null;
  archived?: boolean;
  blocked?: boolean;
  blocking?: boolean;
  description?: string;
  parent?: Item | null;
  children?: Item[];
  relations?: { kind: string; item: Item }[];
}

// --- Presenting ----------------------------------------------------------------------------------

/** Names for the ids of work items; left out where the token can't read them. */
async function namer({ lookup }: ToolContext) {
  const [areas, projects, types, labels, assignees, scales, milestones] = await Promise.all([
    lookup.optional(() => lookup.allAreas()),
    lookup.optional(() => lookup.projects()),
    lookup.optional(() => lookup.types()),
    lookup.optional(() => lookup.labels()),
    lookup.optional(() => lookup.assignees()),
    lookup.optional(() => lookup.scales()),
    lookup.optional(() => lookup.milestones()),
  ]);
  const subAreas = new Map((areas ?? []).flatMap((a) => a.subAreas.map((s) => [s.id, s.name])));
  const statuses = new Map((types ?? []).flatMap((t) => t.statuses.map((s) => [s.id, s])));
  const name = <T extends { id: string; name: string }>(list: T[] | null) =>
    new Map((list ?? []).map((x) => [x.id, x.name]));
  const typeNames = name(types);
  const projectNames = name(projects);
  const milestoneNames = name(milestones);
  const labelNames = name(labels);
  const assigneeNames = name(assignees);

  // Step id to its label and scale; the types' scales too, in case the token reads those but not
  // the scale list.
  const steps = new Map(
    [
      ...(scales ?? []),
      ...(types ?? []).flatMap((t) => (t.weightScale ? [t.weightScale] : [])),
    ].flatMap((scale) =>
      scale.steps.map((step) => [
        step.id,
        { name: step.label, scale: { id: scale.id, name: scale.name } },
      ]),
    ),
  );
  const weightOf = (item: Item) => {
    if (item.weightStepId === null) return null;
    const step = steps.get(item.weightStepId);
    return { id: item.weightStepId, ...(step && { name: step.name, scale: step.scale }) };
  };

  const ref = (id: string | null, names: Map<string, string>) =>
    id === null ? null : { id, ...(names.has(id) && { name: names.get(id) }) };

  const statusOf = (item: Item) => {
    const status = statuses.get(item.statusId);
    const group = status?.group ?? item.statusGroup;
    return {
      id: item.statusId,
      ...(status && { name: status.name }),
      ...(group && { group }),
    };
  };
  const compact = (item: Item) => ({
    id: item.id,
    identifier: item.identifier,
    title: item.title,
    type: ref(item.typeId, typeNames),
    status: statusOf(item),
    area: { id: item.areaId, key: item.identifier.slice(0, item.identifier.lastIndexOf("-")) },
    subArea: ref(item.subAreaId, subAreas),
    project: ref(item.projectId, projectNames),
    milestone: ref(item.milestoneId, milestoneNames),
    priority: item.priority,
    assignee: ref(item.assigneeId, assigneeNames),
    weight: weightOf(item),
    startDate: item.startDate,
    dueDate: item.dueDate,
    labels: item.labelIds.map((id) => ref(id, labelNames)),
    archivedAt: item.archivedAt ?? null,
    blocked: item.blocked,
    blocking: item.blocking,
  });
  const brief = (item: Item) => ({
    id: item.id,
    identifier: item.identifier,
    title: item.title,
    type: ref(item.typeId, typeNames),
    status: statusOf(item),
    ...(item.archived && { archived: true }),
  });
  const full = (item: Item) => ({
    ...compact(item),
    description: item.description,
    ...(item.github && { github: item.github }),
    parent: item.parent ? brief(item.parent) : null,
    children: (item.children ?? []).map(brief),
    relations: (item.relations ?? []).map((r) => ({ kind: r.kind, item: brief(r.item) })),
  });
  /** What the write tools answer: the compact item, and a pointer to where the rest is. */
  const written = (item: Item) => ({
    ...compact(item),
    note: WRITTEN_NOTE,
  });
  return { compact, full, brief, written };
}

const WRITTEN_NOTE =
  "Compact form: no description, parent, children or relations. Use get_work_item to read them.";

// --- Resolving -----------------------------------------------------------------------------------

/** Every candidate called `value` (a name can exist in several types or areas); an id is itself. */
function allMatching<T extends { id: string; name: string }>(
  kind: string,
  value: string,
  candidates: readonly T[],
): string[] {
  if (idOrName(value)) return [value.trim().toLowerCase()];
  const found = matches(value, candidates);
  if (found.length === 0) {
    const allowed = [...new Set(candidates.map((c) => c.name))].join(", ") || "(none)";
    throw new ToolError(`Unknown ${kind} "${value}". Allowed: ${allowed}`);
  }
  return found.map((c) => c.id);
}

/** A work item by identifier (`HL-42`) or id. */
async function workItemId({ call }: ToolContext, ref: string): Promise<string> {
  const wanted = ref.trim();
  if (isUuid(wanted)) return wanted.toLowerCase();
  if (!/^[A-Za-z0-9]+-\d+$/.test(wanted))
    throw new ToolError(`"${ref}" is neither a work item identifier (like HL-42) nor an id.`);
  // Also resolves former identifiers and finds archived work items (ADR 0114).
  const [hit] = await call<{ id: string }[]>("POST", "/work-item-references", {
    body: { identifiers: [wanted.toUpperCase()] },
  });
  if (!hit)
    throw new ToolError(`not_found: no work item ${wanted} (or it is outside the token's scope).`);
  return hit.id;
}

const dayBefore = (date: string) => shiftDay(date, -1);
const dayAfter = (date: string) => shiftDay(date, 1);
function shiftDay(date: string, days: number) {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

// --- find_work_items -----------------------------------------------------------------------------

const findInput = z.object({
  text: z.string().max(200).optional().describe("Identifier or title contains this text"),
  area: many(z.string()).optional().describe("Area key (like HL), name or id"),
  subArea: many(z.string())
    .optional()
    .describe("Sub-area name or id; without `area` in every area"),
  project: many(z.string()).optional().describe("Project name or id"),
  milestone: many(z.string()).optional().describe('Milestone name or id, or "none"'),
  type: many(z.string()).optional().describe("Type name or id"),
  status: many(z.string())
    .optional()
    .describe("Status name or id; a name matches that status of every type"),
  statusGroup: many(z.enum(STATUS_GROUPS)).optional(),
  assignee: many(z.string()).optional().describe('Member name or id, "me" or "none"'),
  priority: many(z.enum(PRIORITIES)).optional(),
  weight: many(z.string())
    .optional()
    .describe(
      'Weight step label or id, or "none"; a label matches that step of every weight scale',
    ),
  label: many(z.string()).optional().describe("Label name or id"),
  blocked: z.boolean().optional().describe("Has an open blocker"),
  blocking: z.boolean().optional().describe("Is open and blocks an open work item"),
  parent: z.string().optional().describe("Identifier or id of the parent work item"),
  dueBefore: calendarDate.optional().describe("Due before this day (YYYY-MM-DD)"),
  dueAfter: calendarDate.optional().describe("Due after this day (YYYY-MM-DD)"),
  view: z.string().optional().describe("Name of a saved view; the other parameters narrow it"),
  archived: z
    .boolean()
    .optional()
    .describe("true: only archived work items (hidden by default); false or omitted: not archived"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .optional()
    .describe(`Default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}`),
  offset: z.number().int().min(0).optional(),
});

async function buildFilter(args: z.infer<typeof findInput>, context: ToolContext) {
  const { lookup } = context;
  const filter: Record<string, unknown> = {};
  if (args.view !== undefined)
    Object.assign(filter, pickOne("view", args.view, await lookup.views()).filter);
  if (args.text !== undefined) filter.text = args.text;

  let areaIds: string[] | undefined;
  if (args.area !== undefined) {
    areaIds = await Promise.all(asList(args.area).map((a) => lookup.areaId(a)));
    filter.areaIds = areaIds;
  }
  if (args.subArea !== undefined) {
    const areas = (await lookup.allAreas()).filter((a) => !areaIds || areaIds.includes(a.id));
    const subAreas = areas.flatMap((a) => a.subAreas);
    filter.subAreaIds = asList(args.subArea).flatMap((s) => allMatching("sub-area", s, subAreas));
  }
  if (args.project !== undefined) {
    const projects = [...(await lookup.projects()), ...(await lookup.projects(true))];
    filter.projectIds = asList(args.project).flatMap((p) => allMatching("project", p, projects));
  }
  if (args.milestone !== undefined) {
    const wanted = asList(args.milestone).filter((m) => m.trim().toLowerCase() !== "none");
    const all = wanted.every(idOrName) ? [] : await lookup.milestones();
    const milestones = all.filter((m) => !areaIds || areaIds.includes(m.areaId));
    filter.milestoneIds = asList(args.milestone).flatMap((m) =>
      m.trim().toLowerCase() === "none" ? [null] : allMatching("milestone", m, milestones),
    );
  }
  let typeIds: string[] | undefined;
  if (args.type !== undefined) {
    const types = idOrNameAll(args.type) ? [] : await lookup.types();
    typeIds = asList(args.type).flatMap((t) => allMatching("type", t, types));
    filter.typeIds = typeIds;
  }
  if (args.status !== undefined) {
    const names = asList(args.status).filter((s) => !idOrName(s));
    const types = names.length === 0 ? [] : await lookup.types();
    const statuses = types
      .filter((t) => !typeIds || typeIds.includes(t.id))
      .flatMap((t) => t.statuses);
    filter.statusIds = asList(args.status).flatMap((s) => allMatching("status", s, statuses));
  }
  if (args.statusGroup !== undefined) filter.statusGroups = asList(args.statusGroup);
  if (args.assignee !== undefined) {
    filter.assigneeIds = await Promise.all(
      asList(args.assignee).map(async (a) =>
        a === "me" ? "me" : a === "none" ? null : lookup.assignee(a),
      ),
    );
  }
  if (args.priority !== undefined) filter.priorities = asList(args.priority);
  if (args.weight !== undefined) {
    const wanted = asList(args.weight).filter((w) => w.trim().toLowerCase() !== "none");
    const scales = wanted.every(idOrName) ? [] : await lookup.scales();
    const steps = scales.flatMap((s) => s.steps.map((step) => ({ id: step.id, name: step.label })));
    filter.weightStepIds = asList(args.weight).flatMap((w) =>
      w.trim().toLowerCase() === "none" ? [null] : allMatching("weight", w, steps),
    );
  }
  if (args.label !== undefined) {
    const labels = asList(args.label).some((l) => !idOrName(l)) ? await lookup.labels() : [];
    filter.labelIds = asList(args.label).flatMap((l) => allMatching("label", l, labels));
  }
  if (args.blocked !== undefined) filter.blocked = args.blocked;
  if (args.blocking !== undefined) filter.blocking = args.blocking;
  if (args.parent !== undefined) filter.parentIds = [await workItemId(context, args.parent)];
  if (args.dueBefore !== undefined || args.dueAfter !== undefined) {
    filter.dueDate = {
      ...(args.dueAfter !== undefined && { from: dayAfter(args.dueAfter) }),
      ...(args.dueBefore !== undefined && { to: dayBefore(args.dueBefore) }),
    };
  }
  return filter;
}
const idOrNameAll = (value: string | string[]) => asList(value).every(idOrName);

const findWorkItems: Tool = {
  name: "find_work_items",
  description:
    "Find work items by any combination of filters (all given filters must match; a list of values matches any of them). " +
    "Archived work items are hidden unless `archived` is true (then only they are listed). " +
    "Returns compact items, without descriptions, in the order of the app's lists, with `total` and `hasMore`. " +
    "Use `get_work_item` for one item in full.",
  input: findInput,
  readOnly: true,
  routes: ["GET /workspaces/:workspaceId/work-items"],
  async run(args: z.infer<typeof findInput>, context) {
    const filter = await buildFilter(args, context);
    const items = await context.call<Item[]>("GET", "/work-items", {
      query: { filter: JSON.stringify(filter), ...(args.archived && { archived: "true" }) },
    });
    const limit = args.limit ?? DEFAULT_LIMIT;
    const offset = args.offset ?? 0;
    const page = items.slice(offset, offset + limit);
    const { compact } = await namer(context);
    return {
      total: items.length,
      offset,
      hasMore: offset + page.length < items.length,
      items: page.map(compact),
    };
  },
};

// --- get_work_item -------------------------------------------------------------------------------

const getWorkItem: Tool = {
  name: "get_work_item",
  description:
    "Show one work item in full: description, parent, children, relations (kind from this item's point of view), `blocked` and `blocking`. " +
    "Archived work items are found too (`archivedAt` is set).",
  input: z.object({ item: z.string().describe("Identifier (like HL-42) or id") }),
  readOnly: true,
  routes: ["GET /workspaces/:workspaceId/work-items/:workItemId"],
  async run({ item }: { item: string }, context) {
    const id = await workItemId(context, item);
    const detail = await context.call<Item>("GET", `/work-items/${id}`);
    return (await namer(context)).full(detail);
  },
};

// --- create / update -----------------------------------------------------------------------------

const fields = {
  description: z.string().optional().describe(`Markdown description. ${MENTIONS}`),
  type: z
    .string()
    .optional()
    .describe("Type name or id (see list_types); must be allowed in the area"),
  status: z.string().optional().describe("Status name or id of the work item's type"),
  priority: z.enum(PRIORITIES).optional(),
  startDate: calendarDate.optional(),
  dueDate: calendarDate.optional(),
};

/** Where a work item stands while its names are resolved: the new or the current area and type. */
interface Target {
  area: Area | undefined;
  areaId: string;
  /** Type id or name; `undefined` when the area has no default and none was given. */
  typeRef: string | undefined;
}

async function typeOf({ lookup }: ToolContext, target: Target): Promise<WorkItemType> {
  if (!target.typeRef)
    throw new ToolError("This needs a type: the area has no default type, so name one.");
  return lookup.type(target.typeRef);
}

async function resolveStatus(context: ToolContext, target: Target, value: string) {
  if (idOrName(value)) return value.trim().toLowerCase();
  return (await context.lookup.statusOf(await typeOf(context, target), value)).id;
}

const NO_SCALE_STEP = "00000000-0000-0000-0000-000000000000";

async function resolveWeight(context: ToolContext, target: Target, value: string) {
  if (idOrName(value)) return value.trim().toLowerCase();
  const type = await typeOf(context, target);
  const override = target.area?.allowedTypes.find((t) => t.typeId === type.id)?.weightScaleId;
  const scale = override
    ? (await context.lookup.scales()).find((s) => s.id === override)
    : type.weightScale;
  // No scale: weight is forbidden. Let the route say so with the call's other forbidden
  // attributes instead of failing on this one alone (it refuses before it looks at the step).
  if (!scale) return NO_SCALE_STEP;
  const step = pickOne(
    "weight",
    value,
    scale.steps.map((s) => ({ id: s.id, name: s.label })),
  );
  return step.id;
}

const nullableString = z.string().nullable().optional();

const createInput = z.object({
  area: z.string().describe("Area key (like HL), name or id"),
  title: z.string().describe("Title, 1–255 characters"),
  ...fields,
  subArea: z.string().optional().describe("Sub-area name or id, of the area"),
  project: z.string().optional().describe("Project name or id"),
  milestone: z
    .string()
    .optional()
    .describe("Milestone of the area (or of the sub-area), by name or id"),
  assignee: z.string().optional().describe("Member name or id (owners and editors only)"),
  weight: z.string().optional().describe("Step of the type's weight scale, by label or id"),
  labels: z.array(z.string()).max(100).optional().describe("Label names or ids; they must exist"),
  parent: z.string().optional().describe("Identifier or id of the parent work item"),
});

const createWorkItem: Tool = {
  name: "create_work_item",
  description:
    "Create a work item in an area. Without `type` the area's default type is used, and the type's first status. " +
    "Names are resolved for you; an unknown or ambiguous one is an error that lists the allowed values. " +
    "Returns the compact item (no description, parent, children or relations); `get_work_item` shows it in full.",
  input: createInput,
  readOnly: false,
  routes: ["POST /workspaces/:workspaceId/work-items"],
  async run(args: z.infer<typeof createInput>, context) {
    const { lookup } = context;
    // An id needs no lookup (a token without `structure:read` may use ids); names do.
    const area = idOrName(args.area)
      ? (await lookup.optional(() => lookup.allAreas()))?.find(
          (a) => a.id === args.area.trim().toLowerCase(),
        )
      : await lookup.area(args.area);
    const areaId = area?.id ?? args.area.trim().toLowerCase();
    const target: Target = {
      area,
      areaId,
      typeRef: args.type ?? area?.defaultTypeId ?? undefined,
    };
    const body: Record<string, unknown> = { areaId, title: args.title };
    for (const key of ["description", "priority", "startDate", "dueDate"] as const) {
      if (args[key] !== undefined) body[key] = args[key];
    }
    if (args.type !== undefined)
      body.typeId = idOrName(args.type)
        ? args.type.toLowerCase()
        : (await lookup.type(args.type)).id;
    if (args.status !== undefined)
      body.statusId = await resolveStatus(context, target, args.status);
    if (args.subArea !== undefined)
      body.subAreaId = (await lookup.subArea(areaId, args.subArea)).id;
    if (args.project !== undefined) body.projectId = (await lookup.project(args.project)).id;
    if (args.milestone !== undefined)
      body.milestoneId = await milestoneId(context, args.milestone, areaId);
    if (args.assignee !== undefined) body.assigneeId = await lookup.assignee(args.assignee);
    if (args.weight !== undefined)
      body.weightStepId = await resolveWeight(context, target, args.weight);
    if (args.labels !== undefined) body.labelIds = await labelIds(context, args.labels);
    if (args.parent !== undefined) body.parentId = await workItemId(context, args.parent);
    const created = await context.call<Item>("POST", "/work-items", { body });
    return (await namer(context)).written(created);
  },
};

async function milestoneId({ lookup }: ToolContext, value: string, areaId: string) {
  return idOrName(value) ? value.trim().toLowerCase() : (await lookup.milestone(value, areaId)).id;
}

async function labelIds({ lookup }: ToolContext, values: string[]) {
  if (values.every(idOrName)) return values.map((v) => v.toLowerCase());
  const labels = await lookup.labels();
  return values.map((v) => (idOrName(v) ? v.toLowerCase() : pickOne("label", v, labels).id));
}

const updateInput = z.object({
  item: z.string().describe("Identifier (like HL-42) or id"),
  title: z.string().optional(),
  area: z.string().optional().describe("Move to this area (key, name or id)"),
  ...fields,
  subArea: nullableString.describe("Sub-area name or id of the (new) area; null removes"),
  project: nullableString.describe("Project name or id; null removes"),
  milestone: nullableString.describe(
    "Milestone of the (new) area or sub-area, by name or id; null removes. Leaving its area or sub-area removes it anyway",
  ),
  assignee: nullableString.describe("Member name or id; null removes"),
  startDate: calendarDate.nullable().optional().describe("null removes"),
  dueDate: calendarDate.nullable().optional().describe("null removes"),
  weight: nullableString.describe("Step of the type's weight scale, by label; null removes"),
  addLabels: z
    .array(z.string())
    .max(100)
    .optional()
    .describe("Label names or ids to add; they must exist"),
  removeLabels: z.array(z.string()).max(100).optional().describe("Label names or ids to remove"),
  parent: nullableString.describe(
    "Parent identifier or id, null clears. Both current and new parents must be in scope.",
  ),
});

const updateWorkItem: Tool = {
  name: "update_work_item",
  description:
    "Change fields of a work item; only the fields you give change. `null` removes an optional value. " +
    "Status is resolved within the work item's (new or current) type, sub-area within its (new or current) area. " +
    "Returns the compact item (no description, parent, children or relations); `get_work_item` shows it in full.",
  input: updateInput,
  readOnly: false,
  routes: ["PATCH /workspaces/:workspaceId/work-items/:workItemId"],
  async run(args: z.infer<typeof updateInput>, context) {
    const { lookup, call } = context;
    const id = await workItemId(context, args.item);
    const current = await call<Item>("GET", `/work-items/${id}`);
    const areas = await lookup.optional(() => lookup.allAreas());
    const area = args.area !== undefined ? await lookup.area(args.area) : undefined;
    const areaId = area?.id ?? current.areaId;
    const target: Target = {
      area: area ?? areas?.find((a) => a.id === current.areaId),
      areaId,
      typeRef: args.type ?? current.typeId,
    };
    const body: Record<string, unknown> = {};
    if (args.title !== undefined) body.title = args.title;
    for (const key of ["description", "priority", "startDate", "dueDate"] as const) {
      if (args[key] !== undefined) body[key] = args[key];
    }
    if (area) body.areaId = area.id;
    if (args.type !== undefined)
      body.typeId = idOrName(args.type)
        ? args.type.toLowerCase()
        : (await lookup.type(args.type)).id;
    if (args.status !== undefined)
      body.statusId = await resolveStatus(context, target, args.status);
    if (args.subArea !== undefined)
      body.subAreaId =
        args.subArea === null ? null : (await lookup.subArea(areaId, args.subArea)).id;
    if (args.project !== undefined)
      body.projectId = args.project === null ? null : (await lookup.project(args.project)).id;
    if (args.milestone !== undefined)
      body.milestoneId =
        args.milestone === null ? null : await milestoneId(context, args.milestone, areaId);
    if (args.assignee !== undefined)
      body.assigneeId = args.assignee === null ? null : await lookup.assignee(args.assignee);
    if (args.weight !== undefined)
      body.weightStepId =
        args.weight === null ? null : await resolveWeight(context, target, args.weight);
    if (args.parent !== undefined)
      body.parentId = args.parent === null ? null : await workItemId(context, args.parent);
    if (args.addLabels !== undefined || args.removeLabels !== undefined) {
      const labels = new Set(current.labelIds);
      for (const label of await labelIds(context, args.addLabels ?? [])) labels.add(label);
      for (const label of await labelIds(context, args.removeLabels ?? [])) labels.delete(label);
      body.labelIds = [...labels];
    }
    if (Object.keys(body).length === 0) throw new ToolError("Nothing to change: give a field.");
    const updated = await call<Item>("PATCH", `/work-items/${id}`, { body });
    return (await namer(context)).written(updated);
  },
};

// --- relations -----------------------------------------------------------------------------------

const setRelation: Tool = {
  name: "set_relation",
  description:
    "Relate two work items; one relation per pair, a new one replaces the old. `kind` is from `item`'s point of view: " +
    "`item` blocks / is blocked_by / relates_to / is duplicate_of / is duplicated_by `other`. " +
    "Returns `item` with its relations. (To set a parent, use update_work_item.)",
  input: z.object({
    item: z.string().describe("Identifier or id"),
    other: z.string().describe("Identifier or id"),
    kind: z.enum(RELATION_VIEWS),
  }),
  readOnly: false,
  idempotent: true,
  routes: ["PUT /workspaces/:workspaceId/work-items/:workItemId/relations/:otherWorkItemId"],
  async run({ item, other, kind }: { item: string; other: string; kind: string }, context) {
    const [id, otherId] = [await workItemId(context, item), await workItemId(context, other)];
    // The route stores `blocks` and `duplicate_of` from `:id` to `:otherId`; the two "passive" views
    // are the same relation set from the other work item.
    const passive = kind === "blocked_by" || kind === "duplicated_by";
    const [from, to] = passive ? [otherId, id] : [id, otherId];
    const stored =
      kind === "blocked_by" ? "blocks" : kind === "duplicated_by" ? "duplicate_of" : kind;
    const put = await context.call<
      Pick<Item, "parent" | "children" | "relations" | "blocked" | "blocking">
    >("PUT", `/work-items/${from}/relations/${to}`, { body: { kind: stored } });
    // The answer describes `from`; for a passive kind that is `other`, so read `item` again.
    const extras = passive ? await context.call<Item>("GET", `/work-items/${id}`) : put;
    const { brief } = await namer(context);
    return {
      item,
      blocked: extras.blocked,
      blocking: extras.blocking,
      parent: extras.parent ? brief(extras.parent) : null,
      children: (extras.children ?? []).map(brief),
      relations: (extras.relations ?? []).map((r) => ({ kind: r.kind, item: brief(r.item) })),
    };
  },
};

const removeRelation: Tool = {
  name: "remove_relation",
  description: "Remove the relation between two work items (whatever its kind).",
  input: z.object({
    item: z.string().describe("Identifier or id"),
    other: z.string().describe("Identifier or id"),
  }),
  readOnly: false,
  idempotent: true,
  routes: ["DELETE /workspaces/:workspaceId/work-items/:workItemId/relations/:otherWorkItemId"],
  async run({ item, other }: { item: string; other: string }, context) {
    const [id, otherId] = [await workItemId(context, item), await workItemId(context, other)];
    await context.call("DELETE", `/work-items/${id}/relations/${otherId}`);
    return { removed: true };
  },
};

// --- delete_work_item ----------------------------------------------------------------------------

const deleteWorkItem: Tool = {
  name: "delete_work_item",
  description:
    "Delete a work item permanently; there is no undo (to hide finished work reversibly, use archive_work_item). All children must be in scope. They lose their parent and the deleted item loses its relations. " +
    "Meant for items created by mistake; for work that was decided against, set a status of the cancelled group with update_work_item instead. " +
    "Returns what was deleted and the identifiers of the children that lost their parent.",
  input: z.object({ item: z.string().describe("Identifier (like HL-42) or id") }),
  readOnly: false,
  destructive: true,
  // The item is read first to say what was deleted, so the token needs both claims.
  routes: [
    "GET /workspaces/:workspaceId/work-items/:workItemId",
    "DELETE /workspaces/:workspaceId/work-items/:workItemId",
  ],
  async run({ item }: { item: string }, context) {
    const id = await workItemId(context, item);
    const detail = await context.call<Item>("GET", `/work-items/${id}`);
    await context.call("DELETE", `/work-items/${id}`);
    return {
      deleted: { id: detail.id, identifier: detail.identifier, title: detail.title },
      detachedChildren: (detail.children ?? []).map((child) => child.identifier),
    };
  },
};

const itemInput = z.object({ item: z.string().describe("Identifier (like HL-42) or id") });

// --- archive_work_item / restore_work_item -------------------------------------------------------

const archiveWorkItem: Tool = {
  name: "archive_work_item",
  description:
    "Archive a completed or cancelled work item: it disappears from lists, boards, views and counts and becomes read-only (no edits, comments or relation changes) until restored. " +
    "Reversible with restore_work_item; get_work_item still finds it. Children and relations stay as they are. An open work item is refused (finish or cancel it first). " +
    "Returns the compact item.",
  input: itemInput,
  readOnly: false,
  routes: ["POST /workspaces/:workspaceId/work-items/:workItemId/archive"],
  async run({ item }: { item: string }, context) {
    const id = await workItemId(context, item);
    const archived = await context.call<Item>("POST", `/work-items/${id}/archive`);
    return (await namer(context)).written(archived);
  },
};

const restoreWorkItem: Tool = {
  name: "restore_work_item",
  description:
    "Restore an archived work item: it is listed and editable again. A work item that is not archived is an error. Find archived ones with find_work_items (`archived`: true). Returns the compact item.",
  input: itemInput,
  readOnly: false,
  routes: ["POST /workspaces/:workspaceId/work-items/:workItemId/restore"],
  async run({ item }: { item: string }, context) {
    const id = await workItemId(context, item);
    const restored = await context.call<Item>("POST", `/work-items/${id}/restore`);
    return (await namer(context)).written(restored);
  },
};

// --- labels --------------------------------------------------------------------------------------

const listLabels: Tool = {
  name: "list_labels",
  description:
    "List the labels of the workspace (name, id, colour, number of work items). Labels must exist before they can be put on a work item.",
  input: z.object({}),
  readOnly: true,
  routes: ["GET /workspaces/:workspaceId/labels"],
  async run(_args: Record<string, never>, { call }) {
    return { labels: await call<LabelRow[]>("GET", "/labels") };
  },
};

const createLabelInput = z.object({
  name: z.string().describe("Label name; unique in the workspace, case-insensitive"),
  color: z.enum(COLOR_NAMES).optional().describe("Colour name"),
});

const createLabel: Tool = {
  name: "create_label",
  description:
    "Create a label with a whole-workspace token. A name that exists already (case-insensitive) is an error naming the existing label. Renaming, recolouring and deleting labels is done in the UI.",
  input: createLabelInput,
  readOnly: false,
  routes: ["POST /workspaces/:workspaceId/labels"],
  async run(args: z.infer<typeof createLabelInput>, { call, lookup }) {
    const wanted = args.name.trim().toLowerCase();
    const existing = (await lookup.labels()).find((l) => l.name.toLowerCase() === wanted);
    if (existing) {
      throw new ToolError(
        `name_taken: the label "${existing.name}" (${existing.id}) already exists.`,
      );
    }
    const body = { name: args.name, ...(args.color !== undefined ? { color: args.color } : {}) };
    return call<LabelRow>("POST", "/labels", { body });
  },
};

// --- structure and types -------------------------------------------------------------------------

const listStructure: Tool = {
  name: "list_structure",
  description:
    "List the areas (with key, sub-areas and the types each allows) and the projects. Call this first to learn the area keys.",
  input: z.object({
    includeArchived: z.boolean().optional().describe("Also archived areas, sub-areas and projects"),
  }),
  readOnly: true,
  routes: ["GET /workspaces/:workspaceId/areas", "GET /workspaces/:workspaceId/projects"],
  async run({ includeArchived }: { includeArchived?: boolean }, { lookup }) {
    const archived = includeArchived === true;
    const [areas, projects, archivedAreas, archivedProjects, types] = await Promise.all([
      lookup.areas(),
      lookup.projects(),
      archived ? lookup.areas(true) : [],
      archived ? lookup.projects(true) : [],
      lookup.optional(() => lookup.types()),
    ]);
    const typeName = (id: string) => types?.find((t) => t.id === id)?.name ?? id;
    return {
      areas: [...areas, ...archivedAreas].map((area) => ({
        id: area.id,
        key: area.key,
        name: area.name,
        description: area.description,
        archived: area.archivedAt !== null,
        workItemCount: area.workItemCount,
        defaultType: area.defaultTypeId ? typeName(area.defaultTypeId) : null,
        allowedTypes: area.allowedTypes.map((t) => typeName(t.typeId)),
        subAreas: area.subAreas
          .filter((s) => archived || s.archivedAt === null)
          .map((s) => ({ id: s.id, name: s.name, archived: s.archivedAt !== null })),
      })),
      projects: [...projects, ...archivedProjects].map((p) => ({
        id: p.id,
        name: p.name,
        status: p.status,
        archived: p.archivedAt !== null,
      })),
    };
  },
};

const listTypes: Tool = {
  name: "list_types",
  description:
    "List the work item types with their statuses (and status groups) and weight scales.",
  input: z.object({}),
  readOnly: true,
  routes: ["GET /workspaces/:workspaceId/work-item-types"],
  async run(_args: Record<string, never>, { lookup }) {
    return {
      types: (await lookup.types()).map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        statuses: t.statuses.map((s) => ({
          id: s.id,
          name: s.name,
          group: s.group,
          default: s.isDefault,
        })),
        weightScale: t.weightScale && {
          id: t.weightScale.id,
          name: t.weightScale.name,
          unit: t.weightScale.unit,
          steps: t.weightScale.steps.map((s) => s.label),
        },
      })),
    };
  },
};

// --- milestones ----------------------------------------------------------------------------------

async function presentMilestones({ lookup }: ToolContext, milestones: readonly Milestone[]) {
  const areas = (await lookup.optional(() => lookup.allAreas())) ?? [];
  return milestones.map((m) => {
    const area = areas.find((a) => a.id === m.areaId);
    const subArea = area?.subAreas.find((s) => s.id === m.subAreaId);
    return {
      id: m.id,
      name: m.name,
      area: { id: m.areaId, ...(area && { key: area.key }) },
      subArea: m.subAreaId && { id: m.subAreaId, ...(subArea && { name: subArea.name }) },
      status: m.status,
      startDate: m.startDate,
      targetDate: m.targetDate,
      description: m.description,
      progress: projectProgress(m.counts),
      archived: m.archivedAt !== null,
    };
  });
}

const listMilestones: Tool = {
  name: "list_milestones",
  description:
    "List the milestones: goals within one area or sub-area that group work items, with their progress (done of total; cancelled work items don't count). " +
    "A milestone of an area takes work items of the area and its sub-areas, one of a sub-area only that sub-area's.",
  input: z.object({
    area: z.string().optional().describe("Area key (like HL), name or id"),
    includeArchived: z.boolean().optional().describe("Also archived milestones"),
  }),
  readOnly: true,
  routes: ["GET /workspaces/:workspaceId/milestones"],
  async run(args: { area?: string; includeArchived?: boolean }, context) {
    const areaId = args.area === undefined ? undefined : await context.lookup.areaId(args.area);
    const found = (await context.lookup.milestones()).filter(
      (m) =>
        (areaId === undefined || m.areaId === areaId) &&
        (args.includeArchived === true || m.archivedAt === null),
    );
    return { milestones: await presentMilestones(context, found) };
  },
};

const milestoneFields = {
  description: z.string().optional().describe(`Markdown description. ${MENTIONS}`),
  status: z.enum(PROJECT_STATUSES).optional().describe("Set by hand; progress never changes it"),
};

const createMilestoneInput = z.object({
  area: z.string().describe("Area key (like HL), name or id"),
  subArea: z
    .string()
    .optional()
    .describe("Sub-area name or id; without it the milestone is the whole area's. Fixed later"),
  name: z.string().describe("1–80 characters, unique within the area"),
  ...milestoneFields,
  startDate: calendarDate.optional(),
  targetDate: calendarDate.optional(),
});

const createMilestone: Tool = {
  name: "create_milestone",
  description:
    "Create a milestone on an area or sub-area. Its area and sub-area can't be changed afterwards. Put work items into it with update_work_item.",
  input: createMilestoneInput,
  readOnly: false,
  routes: ["POST /workspaces/:workspaceId/milestones"],
  async run(args: z.infer<typeof createMilestoneInput>, context) {
    const { lookup } = context;
    const { area, subArea, ...rest } = args;
    const areaId = await lookup.areaId(area);
    const subAreaId =
      subArea === undefined
        ? undefined
        : idOrName(subArea)
          ? subArea.trim().toLowerCase()
          : (await lookup.subArea(areaId, subArea)).id;
    const created = await context.call<Milestone>("POST", "/milestones", {
      body: { ...rest, areaId, ...(subAreaId && { subAreaId }) },
    });
    return (await presentMilestones(context, [created]))[0];
  },
};

const updateMilestoneInput = z.object({
  milestone: z.string().describe("Milestone name or id"),
  area: z
    .string()
    .optional()
    .describe("Area of the milestone, when several areas have one of this name"),
  name: z.string().optional(),
  ...milestoneFields,
  startDate: calendarDate.nullable().optional().describe("null removes"),
  targetDate: calendarDate.nullable().optional().describe("null removes"),
});

const updateMilestone: Tool = {
  name: "update_milestone",
  description:
    "Change fields of a milestone; only the fields you give change. Setting a status never changes work items. Archiving and deleting are done in the app.",
  input: updateMilestoneInput,
  readOnly: false,
  routes: ["PATCH /workspaces/:workspaceId/milestones/:milestoneId"],
  async run(args: z.infer<typeof updateMilestoneInput>, context) {
    const { milestone, area, ...body } = args;
    const areaId = area === undefined ? undefined : await context.lookup.areaId(area);
    const id = idOrName(milestone)
      ? milestone.trim().toLowerCase()
      : (await context.lookup.milestone(milestone, areaId)).id;
    if (Object.keys(body).length === 0) throw new ToolError("Nothing to change: give a field.");
    const updated = await context.call<Milestone>("PATCH", `/milestones/${id}`, { body });
    return (await presentMilestones(context, [updated]))[0];
  },
};

// --- comments, activity, members -----------------------------------------------------------------

interface Timeline {
  entries: TimelineEntry[];
  nextBefore: string | null;
}

const TIMELINE_PAGE = 200;
/** Pages of the timeline read for `list_comments` at most (each one is a request of the token). */
const MAX_TIMELINE_PAGES = 25;

const listComments: Tool = {
  name: "list_comments",
  description:
    'List the comments of a work item, oldest first: id, author ("via API token …" when written through a token, with the kind in brackets for intake, AI, system or GitHub), createdAt, editedAt (if edited) and the Markdown body. ' +
    "System comments (written by Leeroy itself) have `system` (message key and parameters) instead of a body.",
  input: itemInput,
  readOnly: true,
  routes: ["GET /workspaces/:workspaceId/work-items/:workItemId/timeline"],
  async run({ item }: { item: string }, context) {
    const id = await workItemId(context, item);
    const found: TimelineEntry[] = [];
    let before: string | null = null;
    let pages = 0;
    do {
      const page: Timeline = await context.call<Timeline>("GET", `/work-items/${id}/timeline`, {
        query: { limit: String(TIMELINE_PAGE), ...(before !== null && { before }) },
      });
      found.push(...page.entries.filter((e) => e.kind === "comment"));
      before = page.nextBefore;
      pages += 1;
    } while (before !== null && pages < MAX_TIMELINE_PAGES);
    return {
      comments: found.reverse().map(presentComment),
      ...(before !== null && {
        note: "The history is very long: only the newest comments are listed. Older ones are in get_activity.",
      }),
    };
  },
};

const addCommentInput = z.object({
  item: z.string().describe("Identifier (like HL-42) or id"),
  body: z.string().describe(`Markdown, 1–10,000 characters. ${MENTIONS}`),
});

const addComment: Tool = {
  name: "add_comment",
  description:
    'Comment on a work item (Markdown). The comment is written as the member who owns the token and marked "via API token …". ' +
    "Returns the created comment. Editing and deleting comments is done in the app.",
  input: addCommentInput,
  readOnly: false,
  routes: ["POST /workspaces/:workspaceId/work-items/:workItemId/comments"],
  async run(args: z.infer<typeof addCommentInput>, context) {
    const id = await workItemId(context, args.item);
    const created = await context.call<TimelineEntry>("POST", `/work-items/${id}/comments`, {
      body: { body: args.body },
    });
    return presentComment(created);
  },
};

const activityInput = z.object({
  item: z.string().describe("Identifier (like HL-42) or id"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(TIMELINE_PAGE)
    .optional()
    .describe(`Entries per page, default ${DEFAULT_LIMIT}, at most ${TIMELINE_PAGE}`),
  before: z
    .string()
    .optional()
    .describe("The `nextBefore` of the previous page, for older entries"),
});

const getActivity: Tool = {
  name: "get_activity",
  description:
    "Show the history of a work item: its changes (who changed what, from and to), comments and their deletions, mixed. " +
    "A page holds the newest `limit` entries, listed oldest first; `nextBefore`, if present, is passed as `before` for the older ones. " +
    'Changes by a token say "via API token …"; "followUp" marks a consequence of another change (a deleted status, label, …). ' +
    "References to work items outside the token's scope are not named.",
  input: activityInput,
  readOnly: true,
  routes: ["GET /workspaces/:workspaceId/work-items/:workItemId/timeline"],
  async run(args: z.infer<typeof activityInput>, context) {
    const id = await workItemId(context, args.item);
    const page = await context.call<Timeline>("GET", `/work-items/${id}/timeline`, {
      query: {
        limit: String(args.limit ?? DEFAULT_LIMIT),
        ...(args.before !== undefined && { before: args.before }),
      },
    });
    return {
      entries: [...page.entries].reverse().map(presentTimelineEntry),
      nextBefore: page.nextBefore,
    };
  },
};

const listMembers: Tool = {
  name: "list_members",
  description:
    "List the members of the workspace with their role (owner, editor, viewer): name, id and role. " +
    "Only owners and editors can be assigned to work items (assignee takes a name or this id). " +
    "The id is also what a mention in Markdown names: `[@Name](mention:<id>)`.",
  input: z.object({}),
  readOnly: true,
  routes: ["GET /workspaces/:workspaceId/members"],
  async run(_args: Record<string, never>, { call }) {
    const members = await call<{ userId: string; name: string; role: string }[]>("GET", "/members");
    return { members: members.map((m) => ({ name: m.name, id: m.userId, role: m.role })) };
  },
};

export const TOOLS: readonly Tool[] = [
  listStructure,
  listTypes,
  listMilestones,
  createMilestone,
  updateMilestone,
  findWorkItems,
  getWorkItem,
  createWorkItem,
  updateWorkItem,
  setRelation,
  removeRelation,
  archiveWorkItem,
  restoreWorkItem,
  deleteWorkItem,
  listLabels,
  createLabel,
  listComments,
  addComment,
  getActivity,
  listMembers,
];

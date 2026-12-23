/**
 * Names to ids and back for the MCP tools. Everything is read through the scoped `/api/v1` read
 * routes with the caller's token (ADR 0106), so resolving a name can never reveal anything outside
 * the token's scope, and a token without the claim for a lookup gets that route's error.
 */
import { isUuid } from "../lib/uuid.ts";
import { type InternalCall, ToolError } from "./client.ts";

export interface SubArea {
  id: string;
  areaId: string;
  name: string;
  archivedAt: string | null;
}
export interface Area {
  id: string;
  key: string;
  name: string;
  description: string;
  defaultTypeId: string | null;
  archivedAt: string | null;
  workItemCount: number;
  subAreas: SubArea[];
  allowedTypes: { typeId: string; weightScaleId: string | null }[];
}
export interface Project {
  id: string;
  name: string;
  status: string;
  archivedAt: string | null;
}
export interface Milestone {
  id: string;
  areaId: string;
  subAreaId: string | null;
  name: string;
  description: string;
  status: string;
  startDate: string | null;
  targetDate: string | null;
  archivedAt: string | null;
  counts: Record<"backlog" | "unstarted" | "started" | "completed" | "cancelled", number>;
}
export interface Scale {
  id: string;
  name: string;
  unit: string;
  steps: { id: string; label: string; value: number | null }[];
}
export interface Status {
  id: string;
  name: string;
  group: string;
  isDefault: boolean;
}
export interface WorkItemType {
  id: string;
  name: string;
  description: string;
  statuses: Status[];
  weightScale: Scale | null;
}
export interface Label {
  id: string;
  name: string;
}
export interface Assignee {
  userId: string;
  name: string;
}
export interface View {
  id: string;
  name: string;
  filter: Record<string, unknown>;
}

interface Named {
  id: string;
  name: string;
}

const same = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;
const list = (names: readonly string[]) => (names.length === 0 ? "(none)" : names.join(", "));

/** Matches of `value` among `candidates`: an id, or a name (case-insensitive). */
export function matches<T extends Named>(value: string, candidates: readonly T[]): T[] {
  const wanted = value.trim();
  const byId = candidates.filter((c) => c.id === wanted || c.id === wanted.toLowerCase());
  return byId.length > 0 ? byId : candidates.filter((c) => same(c.name, wanted));
}

/** Exactly one candidate, or a readable error listing the allowed values. */
export function pickOne<T extends Named>(kind: string, value: string, candidates: readonly T[]): T {
  const found = matches(value, candidates);
  if (found.length === 1) return found[0] as T;
  const allowed = list(candidates.map((c) => c.name));
  if (found.length > 1)
    throw new ToolError(
      `Ambiguous ${kind} "${value}": several match, use an id. Allowed: ${allowed}`,
    );
  throw new ToolError(`Unknown ${kind} "${value}". Allowed: ${allowed}`);
}

export const idOrName = (value: string) => isUuid(value.trim());

/** Loads each lookup at most once per request. */
export class Lookup {
  readonly #call: InternalCall;
  readonly #memo = new Map<string, Promise<unknown>>();

  constructor(call: InternalCall) {
    this.#call = call;
  }

  #once<T>(key: string, load: () => Promise<T>): Promise<T> {
    let pending = this.#memo.get(key) as Promise<T> | undefined;
    if (!pending) {
      pending = load();
      this.#memo.set(key, pending);
    }
    return pending;
  }

  /** `structure:read`. Archived areas only with `archived`. */
  areas = (archived = false) =>
    this.#once(`areas:${archived}`, () =>
      this.#call<Area[]>("GET", "/areas", { query: archived ? { archived: "true" } : {} }),
    );
  projects = (archived = false) =>
    this.#once(`projects:${archived}`, () =>
      this.#call<Project[]>("GET", "/projects", { query: archived ? { archived: "true" } : {} }),
    );
  /** `structure:read`. Archived ones too: names are unique across both. */
  milestones = () =>
    this.#once("milestones", () =>
      this.#call<Milestone[]>("GET", "/milestones", { query: { archived: "all" } }),
    );
  /** `config:read` (whole-workspace tokens only). */
  types = () => this.#once("types", () => this.#call<WorkItemType[]>("GET", "/work-item-types"));
  scales = () => this.#once("scales", () => this.#call<Scale[]>("GET", "/weight-scales"));
  /** `work_items:read`. */
  labels = () => this.#once("labels", () => this.#call<Label[]>("GET", "/labels"));
  assignees = () =>
    this.#once("assignees", async () =>
      (await this.#call<Assignee[]>("GET", "/assignees")).map((a) => ({ ...a, id: a.userId })),
    );
  views = () => this.#once("views", () => this.#call<View[]>("GET", "/views"));

  /** Like the loader, but `null` when the token can't read it (names are then left out). */
  async optional<T>(load: () => Promise<T>): Promise<T | null> {
    try {
      return await load();
    } catch (error) {
      if (error instanceof ToolError) return null;
      throw error;
    }
  }

  /** Active and, when named, archived areas: the caller may mean either. */
  async allAreas(): Promise<Area[]> {
    const [active, archived] = await Promise.all([this.areas(), this.areas(true)]);
    return [...active, ...archived];
  }

  /** An area by key, name or id; archived ones too. */
  async area(value: string): Promise<Area> {
    const areas = await this.allAreas();
    const byKey = areas.filter((a) => a.key.toLowerCase() === value.trim().toLowerCase());
    const found = byKey.length > 0 ? byKey : matches(value, areas);
    if (found.length === 1) return found[0] as Area;
    const allowed = list(areas.map((a) => a.key));
    if (found.length > 1) throw new ToolError(`Ambiguous area "${value}". Allowed: ${allowed}`);
    throw new ToolError(`Unknown area "${value}". Allowed (keys): ${allowed}`);
  }

  async areaId(value: string) {
    return idOrName(value) ? value.trim().toLowerCase() : (await this.area(value)).id;
  }

  async type(value: string): Promise<WorkItemType> {
    return pickOne("type", value, await this.types());
  }

  /** The status of `type` called `value`. */
  async statusOf(type: WorkItemType, value: string): Promise<Status> {
    return pickOne(`status of type ${type.name}`, value, type.statuses);
  }

  /** The sub-area `value` of `areaId`. */
  async subArea(areaId: string, value: string): Promise<SubArea> {
    const area = (await this.allAreas()).find((a) => a.id === areaId);
    if (!area) throw new ToolError(`Unknown area "${areaId}".`);
    return pickOne("sub-area", value, area.subAreas);
  }

  async project(value: string): Promise<Project> {
    const [active, archived] = await Promise.all([this.projects(), this.projects(true)]);
    return pickOne("project", value, [...active, ...archived]);
  }

  /** The milestone `value`; with `areaId`, of that area (names are unique within one). */
  async milestone(value: string, areaId?: string): Promise<Milestone> {
    const all = await this.milestones();
    return pickOne(
      "milestone",
      value,
      areaId === undefined ? all : all.filter((m) => m.areaId === areaId),
    );
  }

  async label(value: string): Promise<Label> {
    return pickOne("label", value, await this.labels());
  }

  /** The user id of an assignee, by name or id. */
  async assignee(value: string): Promise<string> {
    const found = pickOne("assignee", value, await this.assignees());
    return found.id;
  }
}

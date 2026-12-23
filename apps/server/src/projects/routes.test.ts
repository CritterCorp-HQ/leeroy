import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { projectDisplays } from "../db/schema.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Counts {
  backlog: number;
  unstarted: number;
  started: number;
  completed: number;
  cancelled: number;
}
interface Project {
  id: string;
  name: string;
  status: string;
  archivedAt: string | null;
  startDate: string | null;
  targetDate: string | null;
  counts: Counts;
  areas?: { areaId: string; counts: Counts }[];
  archivedAreaWorkItemCount?: number;
  workItemCount?: number;
}
interface Item {
  id: string;
  identifier: string;
  projectId: string | null;
  areaId: string;
}

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;

async function setup() {
  const world = await createWorld(database);
  const types = await json<{ id: string; statuses: { id: string; group: string }[] }[]>(
    await world.owner.get(`${base(world.home)}/work-item-types`),
  );
  const task = types[0];
  if (!task) throw new Error("no type");
  const statusOf = (group: string) => {
    const found = task.statuses.find((s) => s.group === group);
    if (!found) throw new Error(`no status in ${group}`);
    return found.id;
  };
  const area = async (name: string, key: string, workspaceId = world.home) =>
    json<{ id: string }>(await world.owner.post(`${base(workspaceId)}/areas`, { name, key }));
  const project = async (name: string, extra: Record<string, unknown> = {}) => {
    const res = await world.editor.post(`${base(world.home)}/projects`, { name, ...extra });
    expect(res.status, await res.clone().text()).toBe(201);
    return json<Project>(res);
  };
  const item = async (areaId: string, body: Record<string, unknown> = {}) => {
    const res = await world.editor.post(`${base(world.home)}/work-items`, {
      areaId,
      title: "Item",
      ...body,
    });
    expect(res.status, await res.clone().text()).toBe(201);
    return json<Item>(res);
  };
  const get = async (id: string) =>
    json<Project>(await world.owner.get(`${base(world.home)}/projects/${id}`));
  return { world, statusOf, area, project, item, get };
}

describe("creating projects", () => {
  it("lets owners and editors create, with defaults and a normalized name", async () => {
    const { world } = await setup();
    const res = await world.editor.post(`${base(world.home)}/projects`, {
      name: "  Digital   planner ",
      description: "Family",
      emoji: "📅",
      color: "teal",
      startDate: "2026-01-01",
      targetDate: "2026-03-01",
    });
    expect(res.status).toBe(201);
    const created = await json<Project>(res);
    expect(created).toMatchObject({
      name: "Digital planner",
      status: "backlog",
      archivedAt: null,
      startDate: "2026-01-01",
      targetDate: "2026-03-01",
    });
    expect(created.counts).toEqual({
      backlog: 0,
      unstarted: 0,
      started: 0,
      completed: 0,
      cancelled: 0,
    });
  });

  it("refuses viewers and outsiders", async () => {
    const { world } = await setup();
    expect((await world.viewer.post(`${base(world.home)}/projects`, { name: "X" })).status).toBe(
      403,
    );
    expect((await world.outsider.post(`${base(world.home)}/projects`, { name: "X" })).status).toBe(
      404,
    );
  });

  it("rejects bad names, statuses, emojis and a target before the start", async () => {
    const { world } = await setup();
    const post = (body: unknown) => world.owner.post(`${base(world.home)}/projects`, body);
    expect((await post({ name: "   " })).status).toBe(400);
    expect((await post({ name: "x".repeat(81) })).status).toBe(400);
    expect((await post({ name: "X", status: "done" })).status).toBe(400);
    expect((await post({ name: "X", emoji: "ab" })).status).toBe(400);
    const dates = await post({ name: "X", startDate: "2026-02-01", targetDate: "2026-01-01" });
    expect(dates.status).toBe(400);
    expect(await json(dates)).toMatchObject({ error: "invalid_dates" });
  });

  it("keeps names unique per workspace, case-insensitively and archived projects included", async () => {
    const { world, project } = await setup();
    const first = await project("Planner");
    const dup = await world.owner.post(`${base(world.home)}/projects`, { name: " PLANNER " });
    expect(dup.status).toBe(409);
    expect(await json(dup)).toMatchObject({ error: "name_taken" });
    await world.owner.patch(`${base(world.home)}/projects/${first.id}`, { archived: true });
    expect(
      (await world.owner.post(`${base(world.home)}/projects`, { name: "planner" })).status,
    ).toBe(409);
    // Another workspace may reuse the name.
    expect(
      (await world.owner.post(`${base(world.other)}/projects`, { name: "Planner" })).status,
    ).toBe(201);
  });
});

describe("reading projects", () => {
  it("lists active and archived projects apart, for viewers too, only of the workspace", async () => {
    const { world, project } = await setup();
    const a = await project("A");
    await project("B");
    await world.owner.patch(`${base(world.home)}/projects/${a.id}`, { archived: true });
    await world.owner.post(`${base(world.other)}/projects`, { name: "Elsewhere" });
    const active = await json<Project[]>(await world.viewer.get(`${base(world.home)}/projects`));
    expect(active.map((p) => p.name)).toEqual(["B"]);
    const archived = await json<Project[]>(
      await world.viewer.get(`${base(world.home)}/projects?archived=true`),
    );
    expect(archived.map((p) => p.name)).toEqual(["A"]);
  });

  it("does not show a project of another workspace", async () => {
    const { world } = await setup();
    const foreign = await json<Project>(
      await world.owner.post(`${base(world.other)}/projects`, { name: "Foreign" }),
    );
    expect((await world.owner.get(`${base(world.home)}/projects/${foreign.id}`)).status).toBe(404);
    expect(
      (await world.owner.patch(`${base(world.home)}/projects/${foreign.id}`, { name: "Mine" }))
        .status,
    ).toBe(404);
    expect((await world.owner.delete(`${base(world.home)}/projects/${foreign.id}`)).status).toBe(
      404,
    );
    expect((await world.owner.get(`${base(world.home)}/projects/nope`)).status).toBe(404);
  });

  it("counts per status group and per area, leaving archived areas out", async () => {
    const { world, statusOf, area, project, item, get } = await setup();
    const house = await area("House", "HS");
    const lab = await area("Homelab", "HL");
    const old = await area("Old", "OL");
    const p = await project("Planner");
    await item(house.id, { projectId: p.id });
    await item(house.id, { projectId: p.id, statusId: statusOf("completed") });
    await item(lab.id, { projectId: p.id, statusId: statusOf("cancelled") });
    await item(old.id, { projectId: p.id });
    await item(house.id); // not in the project
    await world.owner.patch(`${base(world.home)}/areas/${old.id}`, { archived: true });

    const detail = await get(p.id);
    expect(detail.counts).toEqual({
      backlog: 1,
      unstarted: 0,
      started: 0,
      completed: 1,
      cancelled: 1,
    });
    expect(detail.archivedAreaWorkItemCount).toBe(1);
    expect(detail.workItemCount).toBe(4);
    expect(detail.areas?.find((a) => a.areaId === lab.id)?.counts.cancelled).toBe(1);
    expect(detail.areas?.some((a) => a.areaId === old.id)).toBe(false);

    const [listed] = await json<Project[]>(await world.viewer.get(`${base(world.home)}/projects`));
    expect(listed?.counts).toEqual(detail.counts);
  });
});

describe("changing projects", () => {
  it("edits fields and status by hand, and checks the date order against what is stored", async () => {
    const { world, project } = await setup();
    const p = await project("P", { startDate: "2026-02-01" });
    const url = `${base(world.home)}/projects/${p.id}`;
    const ok = await world.editor.patch(url, { status: "in_progress", targetDate: "2026-03-01" });
    expect(ok.status).toBe(200);
    expect(await json(ok)).toMatchObject({ status: "in_progress", targetDate: "2026-03-01" });
    expect((await world.editor.patch(url, { targetDate: "2026-01-01" })).status).toBe(400);
    expect((await world.editor.patch(url, { startDate: "2026-04-01" })).status).toBe(400);
    expect((await world.viewer.patch(url, { name: "Nope" })).status).toBe(403);
  });

  it("answers 409 when renaming onto another project's name", async () => {
    const { world, project } = await setup();
    await project("One");
    const two = await project("Two");
    const res = await world.editor.patch(`${base(world.home)}/projects/${two.id}`, { name: "one" });
    expect(res.status).toBe(409);
  });

  it("archives and restores in any status, and does not change the status", async () => {
    const { world, project } = await setup();
    const p = await project("P", { status: "in_progress" });
    const url = `${base(world.home)}/projects/${p.id}`;
    const archived = await json<Project>(await world.editor.patch(url, { archived: true }));
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.status).toBe("in_progress");
    const restored = await json<Project>(await world.editor.patch(url, { archived: false }));
    expect(restored.archivedAt).toBeNull();
  });

  it("deletes permanently but keeps the work items, without a project", async () => {
    const { world, area, project, item } = await setup();
    const house = await area("House", "HS");
    const p = await project("P");
    const w = await item(house.id, { projectId: p.id });
    expect((await world.viewer.delete(`${base(world.home)}/projects/${p.id}`)).status).toBe(403);
    expect((await world.editor.delete(`${base(world.home)}/projects/${p.id}`)).status).toBe(204);
    const after = await json<Item>(await world.owner.get(`${base(world.home)}/work-items/${w.id}`));
    expect(after.projectId).toBeNull();
    expect((await world.owner.get(`${base(world.home)}/projects/${p.id}`)).status).toBe(404);
  });
});

describe("work items in projects", () => {
  it("puts a work item into a project and takes it out again", async () => {
    const { world, area, project, item } = await setup();
    const house = await area("House", "HS");
    const p = await project("P");
    const w = await item(house.id);
    const url = `${base(world.home)}/work-items/${w.id}`;
    const put = await json<Item>(await world.editor.patch(url, { projectId: p.id }));
    expect(put.projectId).toBe(p.id);
    expect((await world.viewer.patch(url, { projectId: null })).status).toBe(403);
    const out = await json<Item>(await world.editor.patch(url, { projectId: null }));
    expect(out.projectId).toBeNull();
  });

  it("refuses a project of another workspace or an archived one, but keeps an archived one it is in", async () => {
    const { world, area, project, item } = await setup();
    const house = await area("House", "HS");
    const foreign = await json<Project>(
      await world.owner.post(`${base(world.other)}/projects`, { name: "Foreign" }),
    );
    const w = await item(house.id);
    const url = `${base(world.home)}/work-items/${w.id}`;
    expect((await world.editor.patch(url, { projectId: foreign.id })).status).toBe(400);
    expect(
      (
        await world.editor.post(`${base(world.home)}/work-items`, {
          areaId: house.id,
          title: "x",
          projectId: foreign.id,
        })
      ).status,
    ).toBe(400);

    const p = await project("P");
    await world.editor.patch(url, { projectId: p.id });
    await world.owner.patch(`${base(world.home)}/projects/${p.id}`, { archived: true });
    // Still editable, and the archived project stays on it.
    const edited = await json<Item>(await world.editor.patch(url, { title: "Renamed" }));
    expect(edited.projectId).toBe(p.id);
    const other = await project("Other");
    await world.owner.patch(`${base(world.home)}/projects/${other.id}`, { archived: true });
    expect((await world.editor.patch(url, { projectId: other.id })).status).toBe(400);
    expect(
      (
        await item(house.id).then((i) =>
          world.editor.patch(`${base(world.home)}/work-items/${i.id}`, { projectId: p.id }),
        )
      ).status,
    ).toBe(400);
    expect((await world.editor.patch(url, { projectId: null })).status).toBe(200);
  });

  it("keeps the project when the work item moves to another area", async () => {
    const { world, area, project, item } = await setup();
    const house = await area("House", "HS");
    const lab = await area("Homelab", "HL");
    const p = await project("P");
    const w = await item(house.id, { projectId: p.id });
    const moved = await json<Item>(
      await world.editor.patch(`${base(world.home)}/work-items/${w.id}`, { areaId: lab.id }),
    );
    expect(moved.areaId).toBe(lab.id);
    expect(moved.projectId).toBe(p.id);
  });

  it("can't change the project of a work item in an archived area", async () => {
    const { world, area, project, item } = await setup();
    const house = await area("House", "HS");
    const p = await project("P");
    const w = await item(house.id, { projectId: p.id });
    await world.owner.patch(`${base(world.home)}/areas/${house.id}`, { archived: true });
    const res = await world.editor.patch(`${base(world.home)}/work-items/${w.id}`, {
      projectId: null,
    });
    expect(res.status).toBe(409);
  });

  it("lists by project (archived areas included) and refuses areaId and projectId together", async () => {
    const { world, area, project, item } = await setup();
    const house = await area("House", "HS");
    const lab = await area("Homelab", "HL");
    const p = await project("P");
    const a = await item(house.id, { projectId: p.id });
    const b = await item(lab.id, { projectId: p.id });
    await item(lab.id);
    await world.owner.patch(`${base(world.home)}/areas/${house.id}`, { archived: true });
    const list = await json<Item[]>(
      await world.viewer.get(`${base(world.home)}/work-items?projectId=${p.id}`),
    );
    expect(list.map((i) => i.id).sort()).toEqual([a.id, b.id].sort());
    const both = await world.viewer.get(
      `${base(world.home)}/work-items?projectId=${p.id}&areaId=${lab.id}`,
    );
    expect(both.status).toBe(400);
    expect((await world.viewer.get(`${base(world.home)}/work-items`)).status).toBe(400);
  });

  it("returns only work items of the workspace for ?projectId= of a foreign project", async () => {
    const { world, area, item } = await setup();
    const house = await area("House", "HS");
    await item(house.id);
    const foreign = await json<Project>(
      await world.owner.post(`${base(world.other)}/projects`, { name: "Foreign" }),
    );
    const list = await json<Item[]>(
      await world.owner.get(`${base(world.home)}/work-items?projectId=${foreign.id}`),
    );
    expect(list).toEqual([]);
  });

  it("searches by title and identifier, at most 20 hits, never in archived areas or other workspaces", async () => {
    const { world, area, item } = await setup();
    const house = await area("House", "HS");
    const old = await area("Old", "OL");
    const elsewhere = await area("Elsewhere", "EW", world.other);
    await item(house.id, { title: "Mount the tablet" });
    await item(house.id, { title: "Buy a lamp" });
    await item(old.id, { title: "Tablet in the old area" });
    await world.owner.post(`${base(world.other)}/work-items`, {
      areaId: elsewhere.id,
      title: "Tablet elsewhere",
    });
    await world.owner.patch(`${base(world.home)}/areas/${old.id}`, { archived: true });
    const q = async (term: string) =>
      json<Item[]>(
        await world.viewer.get(`${base(world.home)}/work-items?q=${encodeURIComponent(term)}`),
      );
    expect((await q("tablet")).map((i) => i.identifier)).toEqual(["HS-1"]);
    expect((await q("hs-2")).map((i) => i.identifier)).toEqual(["HS-2"]);
    expect(await q("OL-1")).toEqual([]);
    expect(await q("100%")).toEqual([]);

    for (let i = 0; i < 25; i++) await item(house.id, { title: `Bulk ${i}` });
    expect((await q("bulk")).length).toBe(20);
  });
});

export type { World };

describe("display of the project page", () => {
  const full = {
    layout: "board",
    groupBy: "status",
    orderBy: "status",
    subItems: "hidden",
    showEmptyGroups: true,
  };
  const path = (world: World, id: string) => `${base(world.home)}/projects/${id}/display`;
  const stored = async (response: Response) => (await json<{ display: unknown }>(response)).display;

  it("is stored per member and project, viewers included, until reset", async () => {
    const { world, project } = await setup();
    const planner = await project("Planner");
    const other = await project("Other");
    expect(await stored(await world.viewer.get(path(world, planner.id)))).toBeNull();

    expect((await world.viewer.put(path(world, planner.id), { display: full })).status).toBe(204);
    expect(await stored(await world.viewer.get(path(world, planner.id)))).toEqual(full);
    expect(await stored(await world.viewer.get(path(world, other.id)))).toBeNull();
    expect(await stored(await world.editor.get(path(world, planner.id)))).toBeNull();

    const again = { ...full, groupBy: "none", layout: "list" };
    await world.viewer.put(path(world, planner.id), { display: again });
    expect(await stored(await world.viewer.get(path(world, planner.id)))).toEqual(again);

    expect((await world.viewer.delete(path(world, planner.id))).status).toBe(204);
    expect(await stored(await world.viewer.get(path(world, planner.id)))).toBeNull();
  });

  it("goes with the project", async () => {
    const { world, project } = await setup();
    const planner = await project("Planner");
    await world.owner.put(path(world, planner.id), { display: full });
    await world.owner.delete(`${base(world.home)}/projects/${planner.id}`);
    expect(await database.db.select().from(projectDisplays)).toEqual([]);
  });

  it("refuses incomplete displays and grouping by project", async () => {
    const { world, project } = await setup();
    const planner = await project("Planner");
    for (const display of [
      { layout: "list" },
      { ...full, groupBy: "project" },
      { ...full, extra: true },
      null,
    ]) {
      const res = await world.owner.put(path(world, planner.id), { display });
      expect(res.status, JSON.stringify(display)).toBe(400);
    }
    expect(await database.db.select().from(projectDisplays)).toEqual([]);
  });

  it("answers 404 for projects of other workspaces", async () => {
    const { world, project } = await setup();
    const planner = await project("Planner");
    const elsewhere = await json<{ id: string }>(
      await world.owner.post("/workspaces", { name: "Elsewhere" }),
    );
    const foreign = `${base(elsewhere.id)}/projects/${planner.id}/display`;
    expect((await world.owner.put(foreign, { display: full })).status).toBe(404);
    expect((await world.owner.get(foreign)).status).toBe(404);
    expect((await world.owner.delete(foreign)).status).toBe(404);
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test/harness.ts";
import { createToken, createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Milestone {
  id: string;
  areaId: string;
  subAreaId: string | null;
  name: string;
  status: string;
  readOnly: boolean;
  archivedAt: string | null;
  counts: Record<string, number>;
  workItemCount: number;
  archivedWorkItemCount: number;
}
interface Item {
  id: string;
  areaId: string;
  subAreaId: string | null;
  projectId: string | null;
  milestoneId: string | null;
}

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;

async function setup() {
  const world = await createWorld(database);
  const home = base(world.home);
  const created = async <T>(path: string, body: unknown) => {
    const res = await world.owner.post(`${home}${path}`, body);
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return json<T>(res);
  };
  const types = await json<{ id: string; statuses: { id: string; group: string }[] }[]>(
    await world.owner.get(`${home}/work-item-types`),
  );
  const statusOf = (group: string) =>
    types[0]?.statuses.find((s) => s.group === group)?.id as string;
  const hl = await created<{ id: string }>("/areas", { name: "Homelab", key: "HL" });
  const ho = await created<{ id: string }>("/areas", { name: "House", key: "HO" });
  const backup = await created<{ id: string }>(`/areas/${hl.id}/sub-areas`, { name: "Backup" });
  const net = await created<{ id: string }>(`/areas/${hl.id}/sub-areas`, { name: "Network" });
  const milestone = (name: string, extra: Record<string, unknown> = {}) =>
    created<Milestone>("/milestones", { areaId: hl.id, name, ...extra });
  const item = (extra: Record<string, unknown> = {}) =>
    created<Item>("/work-items", { areaId: hl.id, title: "Item", ...extra });
  const patchItem = (id: string, body: unknown) =>
    world.owner.patch(`${home}/work-items/${id}`, body);
  const getItem = async (id: string) =>
    json<Item>(await world.owner.get(`${home}/work-items/${id}`));
  const get = async (id: string) =>
    json<Milestone>(await world.owner.get(`${home}/milestones/${id}`));
  const timeline = async (id: string) =>
    json<{ entries: { field?: string; cause?: { kind: string } }[] }>(
      await world.owner.get(`${home}/work-items/${id}/timeline`),
    );
  return {
    world,
    home,
    hl,
    ho,
    backup,
    net,
    statusOf,
    created,
    milestone,
    item,
    patchItem,
    getItem,
    get,
    timeline,
  };
}

describe("milestones", () => {
  it("are created on an area or sub-area, edited, archived, restored and deleted", async () => {
    const { world, home, backup, milestone, item, getItem, ho } = await setup();
    const one = await milestone("  1.1 ", { subAreaId: backup.id, targetDate: "2027-02-01" });
    expect(one).toMatchObject({ name: "1.1", subAreaId: backup.id, status: "backlog" });
    const inside = await item({ subAreaId: backup.id, milestoneId: one.id });

    const path = `${home}/milestones/${one.id}`;
    // Area and sub-area are fixed.
    expect((await world.editor.patch(path, { areaId: ho.id })).status).toBe(400);
    expect((await world.editor.patch(path, { subAreaId: null })).status).toBe(400);
    expect((await world.editor.patch(path, { startDate: "2027-03-01" })).status).toBe(400);
    const archived = await json<Milestone>(await world.editor.patch(path, { archived: true }));
    expect(archived.archivedAt).not.toBeNull();
    const list = await json<Milestone[]>(await world.viewer.get(`${home}/milestones`));
    expect(list).toEqual([]);
    expect((await world.editor.patch(path, { archived: false })).status).toBe(200);
    expect((await world.editor.delete(path)).status).toBe(204);
    expect((await getItem(inside.id)).milestoneId).toBeNull();
  });

  it("have names unique within the area, archived ones included, reusable elsewhere", async () => {
    const { world, home, ho, backup, milestone } = await setup();
    const first = await milestone("Release");
    await world.owner.patch(`${home}/milestones/${first.id}`, { archived: true });
    const again = await world.owner.post(`${home}/milestones`, {
      areaId: first.areaId,
      subAreaId: backup.id,
      name: "release",
    });
    expect(again.status).toBe(409);
    await milestone("Release", { areaId: ho.id });
  });

  it("can't be changed by viewers", async () => {
    const { world, home, hl, milestone } = await setup();
    const one = await milestone("1.1");
    const path = `${home}/milestones/${one.id}`;
    const post = await world.viewer.post(`${home}/milestones`, { areaId: hl.id, name: "x" });
    expect(post.status).toBe(403);
    expect((await world.viewer.patch(path, { name: "x" })).status).toBe(403);
    expect((await world.viewer.delete(path)).status).toBe(403);
    const open = await world.viewer.post(`${path}/open-work-items`, { action: "remove" });
    expect(open.status).toBe(403);
  });

  it("of another workspace are rejected", async () => {
    const { world, home, hl, item, patchItem } = await setup();
    const area = await json<{ id: string }>(
      await world.owner.post(`${base(world.other)}/areas`, { name: "A", key: "AA" }),
    );
    const foreign = await json<Milestone>(
      await world.owner.post(`${base(world.other)}/milestones`, { areaId: area.id, name: "x" }),
    );
    const own = await item();
    expect((await patchItem(own.id, { milestoneId: foreign.id })).status).toBe(400);
    expect((await world.owner.get(`${home}/milestones/${foreign.id}`)).status).toBe(404);
    const post = await world.owner.post(`${home}/work-items`, {
      areaId: hl.id,
      title: "x",
      milestoneId: foreign.id,
    });
    expect(post.status).toBe(400);
    const create = await world.owner.post(`${home}/milestones`, { areaId: area.id, name: "y" });
    expect(create.status).toBe(400);
  });

  it("are read-only while their area or sub-area is archived", async () => {
    const { world, home, hl, backup, milestone, item, patchItem } = await setup();
    const one = await milestone("1.1", { subAreaId: backup.id });
    await world.owner.patch(`${home}/areas/${hl.id}/sub-areas/${backup.id}`, { archived: true });
    const path = `${home}/milestones/${one.id}`;
    expect((await world.owner.patch(path, { name: "x" })).status).toBe(409);
    expect((await world.owner.delete(path)).status).toBe(409);
    const own = await item();
    expect((await patchItem(own.id, { milestoneId: one.id })).status).toBe(400);
  });
});

describe("work items in milestones", () => {
  it("takes sub-areas into an area milestone and nothing from outside a sub-area one", async () => {
    const { ho, backup, net, milestone, item, patchItem } = await setup();
    const area = await milestone("Area");
    const sub = await milestone("Sub", { subAreaId: backup.id });
    await item({ subAreaId: net.id, milestoneId: area.id });
    for (const place of [{}, { subAreaId: net.id }, { areaId: ho.id }]) {
      const own = await item(place);
      expect((await patchItem(own.id, { milestoneId: sub.id })).status).toBe(400);
    }
    const own = await item();
    expect((await patchItem(own.id, { subAreaId: backup.id, milestoneId: sub.id })).status).toBe(
      200,
    );
    const other = await item({ areaId: ho.id });
    expect((await patchItem(other.id, { milestoneId: area.id })).status).toBe(400);
  });

  it("can have a project as well", async () => {
    const { created, milestone, item } = await setup();
    const project = await created<{ id: string }>("/projects", { name: "Move" });
    const one = await milestone("1.1");
    const own = await item({ projectId: project.id, milestoneId: one.id });
    expect(own).toMatchObject({ projectId: project.id, milestoneId: one.id });
  });

  it("can't be newly assigned to an archived milestone, but keep it", async () => {
    const { world, home, milestone, item, patchItem, getItem } = await setup();
    const one = await milestone("1.1");
    const inside = await item({ milestoneId: one.id });
    await world.owner.patch(`${home}/milestones/${one.id}`, { archived: true });
    expect((await patchItem(inside.id, { title: "New", milestoneId: one.id })).status).toBe(200);
    expect((await getItem(inside.id)).milestoneId).toBe(one.id);
    expect((await patchItem((await item()).id, { milestoneId: one.id })).status).toBe(400);
  });

  it("lose the milestone when they leave its scope, and the activity says so", async () => {
    const { ho, backup, net, milestone, item, patchItem, getItem, timeline } = await setup();
    const area = await milestone("Area");
    const sub = await milestone("Sub", { subAreaId: backup.id });

    const moving = await item({ milestoneId: area.id });
    // Within the area it stays.
    await patchItem(moving.id, { subAreaId: net.id });
    expect((await getItem(moving.id)).milestoneId).toBe(area.id);
    expect((await patchItem(moving.id, { areaId: ho.id, milestoneId: area.id })).status).toBe(400);
    await patchItem(moving.id, { areaId: ho.id });
    expect((await getItem(moving.id)).milestoneId).toBeNull();
    expect((await timeline(moving.id)).entries.map((e) => e.field)).toContain("milestone");

    const leaving = await item({ subAreaId: backup.id, milestoneId: sub.id });
    await patchItem(leaving.id, { subAreaId: net.id });
    expect((await getItem(leaving.id)).milestoneId).toBeNull();
  });

  it("keep their milestone when its sub-area is deleted", async () => {
    const { world, home, hl, backup, milestone, item, getItem, get } = await setup();
    const sub = await milestone("Sub", { subAreaId: backup.id });
    const inside = await item({ subAreaId: backup.id, milestoneId: sub.id });
    await world.owner.delete(`${home}/areas/${hl.id}/sub-areas/${backup.id}`);
    expect(await get(sub.id)).toMatchObject({ subAreaId: null, workItemCount: 1 });
    expect(await getItem(inside.id)).toMatchObject({ subAreaId: null, milestoneId: sub.id });
  });

  it("disappears with its milestones when the area is deleted", async () => {
    const { world, home, hl, milestone, item } = await setup();
    const one = await milestone("1.1");
    await item({ milestoneId: one.id });
    expect((await world.owner.delete(`${home}/areas/${hl.id}`)).status).toBe(204);
    expect((await world.owner.get(`${home}/milestones/${one.id}`)).status).toBe(404);
  });

  it("count as progress, archived completed ones included", async () => {
    const { world, home, statusOf, milestone, item, get } = await setup();
    const one = await milestone("1.1");
    await item({ milestoneId: one.id });
    await item({ milestoneId: one.id, statusId: statusOf("cancelled") });
    const done = await item({ milestoneId: one.id, statusId: statusOf("completed") });
    await world.owner.post(`${home}/work-items/${done.id}/archive`);
    expect(await get(one.id)).toMatchObject({
      counts: { backlog: 1, completed: 1, cancelled: 1 },
      workItemCount: 3,
      archivedWorkItemCount: 1,
    });
    const listed = await json<Item[]>(
      await world.owner.get(`${home}/work-items?milestoneId=${one.id}&archived=true`),
    );
    expect(listed.map((i) => i.id)).toEqual([done.id]);
  });

  it("can be taken out or moved while open, all or nothing", async () => {
    const { world, home, ho, backup, net, statusOf, milestone, item, getItem } = await setup();
    const from = await milestone("From");
    const narrow = await milestone("Narrow", { subAreaId: backup.id });
    const wide = await milestone("Wide");
    const elsewhere = await milestone("Elsewhere", { areaId: ho.id });
    const open = await item({ subAreaId: net.id, milestoneId: from.id });
    const done = await item({ milestoneId: from.id, statusId: statusOf("completed") });
    const path = `${home}/milestones/${from.id}/open-work-items`;
    for (const targetId of [narrow.id, elsewhere.id, from.id]) {
      const res = await world.editor.post(path, { action: "move", targetId });
      expect(res.status).toBe(400);
    }
    const moved = await world.editor.post(path, { action: "move", targetId: wide.id });
    expect(await json(moved)).toEqual({ count: 1 });
    expect((await getItem(open.id)).milestoneId).toBe(wide.id);
    expect((await getItem(done.id)).milestoneId).toBe(from.id);
    await world.editor.post(`${home}/milestones/${wide.id}/open-work-items`, { action: "remove" });
    expect((await getItem(open.id)).milestoneId).toBeNull();
  });

  it("are filtered by, also in saved views", async () => {
    const { world, home, milestone, item } = await setup();
    const one = await milestone("1.1");
    const inside = await item({ milestoneId: one.id });
    const outside = await item();
    const ids = async (filter: unknown) =>
      (
        await json<Item[]>(
          await world.owner.get(
            `${home}/work-items?filter=${encodeURIComponent(JSON.stringify(filter))}`,
          ),
        )
      ).map((i) => i.id);
    expect(await ids({ milestoneIds: [one.id] })).toEqual([inside.id]);
    expect(await ids({ milestoneIds: [null] })).toEqual([outside.id]);
    const view = await world.owner.post(`${home}/views`, {
      name: "Release",
      filter: { milestoneIds: [one.id] },
    });
    expect(view.status).toBe(201);
    const unknown = await world.owner.post(`${home}/views`, {
      name: "Nope",
      filter: { milestoneIds: ["00000000-0000-4000-8000-000000000000"] },
    });
    expect(unknown.status).toBe(400);
  });
});

describe("tokens limited to areas", () => {
  it("neither see nor change milestones of other areas", async () => {
    const { world, home, hl, ho, milestone, item, patchItem } = await setup();
    const own = await milestone("Own");
    const foreign = await milestone("Secret", { areaId: ho.id });
    const moved = await item({ areaId: ho.id, milestoneId: foreign.id });
    await patchItem(moved.id, { areaId: hl.id });
    const token = await json<{ token: string }>(
      await createToken(world.owner, home, {
        name: "t",
        claims: ["structure:read", "structure:write", "work_items:read", "work_items:write"],
        areaIds: [hl.id],
        expiresInDays: null,
      }),
    );
    const api = world.token(token.token);
    const path = `${home}/milestones`;
    const res = await api.get(path);
    expect(res.status, await res.clone().text()).toBe(200);
    const list = await json<Milestone[]>(res);
    expect(list.map((m) => m.id)).toEqual([own.id]);
    expect((await api.get(`${path}/${foreign.id}`)).status).toBe(404);
    expect((await api.patch(`${path}/${foreign.id}`, { name: "x" })).status).toBe(404);
    expect((await api.delete(`${path}/${foreign.id}`)).status).toBe(404);
    expect((await api.post(path, { areaId: ho.id, name: "x" })).status).toBe(400);
    const open = await api.post(`${path}/${own.id}/open-work-items`, {
      action: "move",
      targetId: foreign.id,
    });
    expect(open.status).toBe(400);
    expect((await api.post(path, { areaId: hl.id, name: "Mine" })).status).toBe(201);
    const history = await (await api.get(`${home}/work-items/${moved.id}/timeline`)).text();
    expect(history).not.toContain("Secret");
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Item {
  id: string;
  identifier: string;
  parentId: string | null;
  childCount: number;
  childCompletedCount: number;
  blocked: boolean;
  blocking: boolean;
  parent: { id: string } | null;
  children: { id: string }[];
  relations: { kind: string; item: { id: string } }[];
}
interface Type {
  name: string;
  statuses: { id: string; name: string }[];
}

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;

async function setup() {
  const world = await createWorld(database);
  const types = await json<Type[]>(await world.owner.get(`${base(world.home)}/work-item-types`));
  const task = types.find((t) => t.name === "Task") as Type;
  const status = (name: string) =>
    (task.statuses.find((s) => s.name === name) as { id: string }).id;
  const area = async (name: string, key: string) =>
    json<{ id: string }>(await world.owner.post(`${base(world.home)}/areas`, { name, key }));
  const create = async (areaId: string, body: Record<string, unknown> = {}) => {
    const res = await world.editor.post(`${base(world.home)}/work-items`, {
      areaId,
      title: "Item",
      ...body,
    });
    expect(res.status, await res.clone().text()).toBe(201);
    return json<{ id: string }>(res);
  };
  const get = async (item: { id: string }, who = world.editor) =>
    json<Item>(await who.get(`${base(world.home)}/work-items/${item.id}`));
  const relate = (from: { id: string }, to: { id: string }, kind: string, who = world.editor) =>
    who.put(`${base(world.home)}/work-items/${from.id}/relations/${to.id}`, { kind });
  const setParent = (item: { id: string }, parentId: string | null) =>
    world.editor.patch(`${base(world.home)}/work-items/${item.id}`, { parentId });
  return { world, status, area, create, get, relate, setParent };
}

describe("parents", () => {
  it("sets, replaces and removes a parent across areas, and shows progress", async () => {
    const { world, status, area, create, get, setParent } = await setup();
    const hl = await area("Homelab", "HL");
    const di = await area("Dienste", "DI");
    const epic = await create(hl.id);
    const a = await create(hl.id, { statusId: status("Done") });
    const b = await create(di.id);
    const c = await create(di.id, { statusId: status("Cancelled") });
    for (const child of [a, b, c]) expect((await setParent(child, epic.id)).status).toBe(200);

    const detail = await get(epic);
    expect(detail.children.map((x) => x.id).sort()).toEqual([a.id, b.id, c.id].sort());
    expect(detail.childCount).toBe(2);
    expect(detail.childCompletedCount).toBe(1);
    expect((await get(a)).parent?.id).toBe(epic.id);

    const list = await json<Item[]>(
      await world.viewer.get(`${base(world.home)}/work-items?areaId=${hl.id}`),
    );
    expect(list.find((x) => x.identifier === "HL-1")).toMatchObject({
      childCount: 2,
      childCompletedCount: 1,
    });

    const other = await create(hl.id);
    await setParent(a, other.id);
    expect((await get(a)).parent?.id).toBe(other.id);
    await setParent(a, null);
    expect((await get(a)).parent).toBeNull();
  });

  it("rejects itself, cycles and foreign ids; viewers can't set a parent", async () => {
    const { world, area, create, setParent } = await setup();
    const hl = await area("Homelab", "HL");
    const a = await create(hl.id);
    const b = await create(hl.id);
    const c = await create(hl.id);
    await setParent(b, a.id);
    await setParent(c, b.id);
    expect((await setParent(a, a.id)).status).toBe(422);
    const cycle = await setParent(a, c.id);
    expect(cycle.status).toBe(409);
    expect(await json(cycle)).toMatchObject({ error: "cycle" });
    expect((await setParent(a, crypto.randomUUID())).status).toBe(404);
    const res = await world.viewer.patch(`${base(world.home)}/work-items/${b.id}`, {
      parentId: null,
    });
    expect(res.status).toBe(403);

    // A work item of another workspace is as unknown as a missing one.
    const foreignArea = await json<{ id: string }>(
      await world.owner.post(`${base(world.other)}/areas`, { name: "F", key: "FO" }),
    );
    const foreign = await json<{ id: string }>(
      await world.owner.post(`${base(world.other)}/work-items`, {
        areaId: foreignArea.id,
        title: "F",
      }),
    );
    expect((await setParent(a, foreign.id)).status).toBe(404);
  });

  it("keeps the children when the parent is deleted", async () => {
    const { world, area, create, get, setParent } = await setup();
    const hl = await area("Homelab", "HL");
    const parent = await create(hl.id);
    const child = await create(hl.id);
    await setParent(child, parent.id);
    expect((await world.editor.delete(`${base(world.home)}/work-items/${parent.id}`)).status).toBe(
      204,
    );
    expect((await get(child)).parent).toBeNull();
  });

  it("refuses parent changes in archived areas", async () => {
    const { world, area, create, setParent } = await setup();
    const hl = await area("Homelab", "HL");
    const old = await area("Old", "OLD");
    const parent = await create(old.id);
    const child = await create(hl.id);
    await setParent(child, parent.id);
    await world.owner.patch(`${base(world.home)}/areas/${old.id}`, { archived: true });
    expect((await setParent(child, null)).status).toBe(409);
    const fresh = await create(hl.id);
    expect((await setParent(fresh, parent.id)).status).toBe(409);
  });
});

describe("relations", () => {
  it("shows each kind from both sides", async () => {
    const { area, create, get, relate } = await setup();
    const hl = await area("Homelab", "HL");
    const a = await create(hl.id);
    const b = await create(hl.id);
    const c = await create(hl.id);
    const d = await create(hl.id);
    expect((await relate(a, b, "blocks")).status).toBe(200);
    expect((await relate(c, a, "relates_to")).status).toBe(200);
    expect((await relate(d, a, "duplicate_of")).status).toBe(200);
    const kinds = (await get(a)).relations.map((r) => r.kind).sort();
    expect(kinds).toEqual(["blocks", "duplicated_by", "relates_to"]);
    expect((await get(b)).relations[0]?.kind).toBe("blocked_by");
    expect((await get(c)).relations[0]?.kind).toBe("relates_to");
    expect((await get(d)).relations[0]?.kind).toBe("duplicate_of");
  });

  it("keeps one relation per pair and replaces it", async () => {
    const { area, create, get, relate } = await setup();
    const hl = await area("Homelab", "HL");
    const a = await create(hl.id);
    const b = await create(hl.id);
    await relate(a, b, "blocks");
    await relate(b, a, "relates_to");
    expect((await get(a)).relations).toHaveLength(1);
    expect((await get(a)).relations[0]?.kind).toBe("relates_to");
    await relate(b, a, "blocks");
    expect((await get(a)).relations.map((r) => r.kind)).toEqual(["blocked_by"]);
  });

  it("rejects self-relations and cycles", async () => {
    const { area, create, relate } = await setup();
    const hl = await area("Homelab", "HL");
    const a = await create(hl.id);
    const b = await create(hl.id);
    const c = await create(hl.id);
    expect((await relate(a, a, "relates_to")).status).toBe(422);
    await relate(a, b, "blocks");
    await relate(b, c, "blocks");
    const cycle = await relate(c, a, "blocks");
    expect(cycle.status).toBe(409);
    await relate(a, b, "duplicate_of");
    await relate(b, c, "duplicate_of");
    expect((await relate(c, a, "duplicate_of")).status).toBe(409);
    // A chain is fine.
    expect((await relate(a, c, "duplicate_of")).status).toBe(200);
  });

  it("derives blocked and blocking from open items only", async () => {
    const { world, status, area, create, get, relate } = await setup();
    const hl = await area("Homelab", "HL");
    const blocker = await create(hl.id);
    const blocked = await create(hl.id);
    await relate(blocker, blocked, "blocks");
    expect(await get(blocked)).toMatchObject({ blocked: true });
    expect(await get(blocker)).toMatchObject({ blocking: true, blocked: false });
    await world.editor.patch(`${base(world.home)}/work-items/${blocker.id}`, {
      statusId: status("Done"),
    });
    expect(await get(blocked)).toMatchObject({ blocked: false });
    expect(await get(blocker)).toMatchObject({ blocking: false });
  });

  it("removes a relation without knowing its id; cascades with the work item", async () => {
    const { world, area, create, get, relate } = await setup();
    const hl = await area("Homelab", "HL");
    const a = await create(hl.id);
    const b = await create(hl.id);
    await relate(a, b, "blocks");
    const url = `${base(world.home)}/work-items/${b.id}/relations/${a.id}`;
    expect((await world.editor.delete(url)).status).toBe(204);
    expect((await world.editor.delete(url)).status).toBe(404);
    await relate(a, b, "relates_to");
    await world.editor.delete(`${base(world.home)}/work-items/${b.id}`);
    expect((await get(a)).relations).toEqual([]);
  });

  it("is read-only for viewers, archived areas and foreign work items", async () => {
    const { world, area, create, relate } = await setup();
    const hl = await area("Homelab", "HL");
    const old = await area("Old", "OLD");
    const a = await create(hl.id);
    const b = await create(old.id);
    expect((await relate(a, b, "relates_to", world.viewer)).status).toBe(403);
    expect((await relate(a, { id: crypto.randomUUID() }, "relates_to")).status).toBe(404);
    await world.owner.patch(`${base(world.home)}/areas/${old.id}`, { archived: true });
    expect((await relate(a, b, "relates_to")).status).toBe(409);
  });
});

describe("search", () => {
  it("finds by identifier and title across areas without archived areas and the item itself", async () => {
    const { world, area, create } = await setup();
    const hl = await area("Homelab", "HL");
    const old = await area("Old", "OLD");
    const a = await create(hl.id, { title: "Restic einrichten" });
    await create(old.id, { title: "Restic alt" });
    await world.owner.patch(`${base(world.home)}/areas/${old.id}`, { archived: true });
    const search = async (q: string, extra = "") =>
      json<{ id: string; identifier: string }[]>(
        await world.viewer.get(`${base(world.home)}/work-items?q=${encodeURIComponent(q)}${extra}`),
      );
    expect((await search("restic")).map((x) => x.identifier)).toEqual(["HL-1"]);
    expect((await search("hl-1")).map((x) => x.identifier)).toEqual(["HL-1"]);
    expect(await search("restic", `&excludeId=${a.id}`)).toEqual([]);
    expect(await search("100%")).toEqual([]);
    expect((await world.viewer.get(`${base(world.home)}/work-items`)).status).toBe(400);
  });
});

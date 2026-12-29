import { API_CLAIMS } from "@leeroy/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test/harness.ts";
import { createToken, createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Item {
  id: string;
  identifier: string;
  archivedAt: string | null;
  childCount?: number;
  children?: { id: string; archived: boolean }[];
  relations?: { item: { id: string; archived: boolean } }[];
}
interface Type {
  name: string;
  statuses: { id: string; group: string }[];
}

async function setup() {
  const world = await createWorld(database);
  const home = `/workspaces/${world.home}`;
  const types = await json<Type[]>(await world.owner.get(`${home}/work-item-types`));
  const task = types.find((t) => t.name === "Task") as Type;
  const statusOf = (group: string) => {
    const found = task.statuses.find((s) => s.group === group);
    if (!found) throw new Error(`no status of group ${group}`);
    return found.id;
  };
  const area = async (name: string, key: string, workspaceId = world.home) =>
    json<{ id: string }>(await world.owner.post(`/workspaces/${workspaceId}/areas`, { name, key }));
  const create = async (areaId: string, body: Record<string, unknown> = {}) => {
    const res = await world.editor.post(`${home}/work-items`, { areaId, title: "Item", ...body });
    expect(res.status, await res.clone().text()).toBe(201);
    return json<Item>(res);
  };
  const finished = async (areaId: string, body: Record<string, unknown> = {}) => {
    const item = await create(areaId, body);
    const res = await world.editor.patch(`${home}/work-items/${item.id}`, {
      statusId: statusOf("completed"),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    return item;
  };
  const archive = (id: string, who = world.editor) =>
    who.post(`${home}/work-items/${id}/archive`, undefined);
  const restore = (id: string, who = world.editor) =>
    who.post(`${home}/work-items/${id}/restore`, undefined);
  const list = async (query: string) =>
    (await json<Item[]>(await world.owner.get(`${home}/work-items?${query}`))).map((i) => i.id);
  const mint = async (claims: string[], areaIds: string[] | null = null) => {
    const res = await createToken(world.owner, home, {
      name: "t",
      claims,
      areaIds,
      expiresInDays: null,
    });
    expect(res.status, await res.clone().text()).toBe(201);
    return (await json<{ token: string }>(res)).token;
  };
  const as = (secret: string, method: string, path: string, body?: unknown) =>
    world.app.request(`/api/v1${home}${path}`, {
      method,
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  return { world, home, statusOf, area, create, finished, archive, restore, list, mint, as };
}

describe("archiving a work item", () => {
  it("archives a completed one, hides it from lists and restores it", async () => {
    const { world, home, area, finished, archive, restore, list } = await setup();
    const hl = await area("Homelab", "HL");
    const item = await finished(hl.id);
    const other = await finished(hl.id);

    const res = await archive(item.id);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await json<Item>(res)).toMatchObject({ id: item.id, archivedAt: expect.any(String) });

    expect(await list(`areaId=${hl.id}`)).toEqual([other.id]);
    expect(await list(`areaId=${hl.id}&archived=true`)).toEqual([item.id]);
    expect(await list(`q=${item.identifier}`)).toEqual([]);
    expect(await list(`q=${item.identifier}&archived=true`)).toEqual([item.id]);
    expect(await list(`filter=${encodeURIComponent("{}")}`)).toEqual([other.id]);
    // By id the work item is still there.
    const shown = await json<Item>(await world.owner.get(`${home}/work-items/${item.id}`));
    expect(shown.archivedAt).not.toBeNull();

    const restored = await restore(item.id);
    expect(restored.status).toBe(200);
    expect((await json<Item>(restored)).archivedAt).toBeNull();
    expect(await list(`areaId=${hl.id}`)).toEqual([item.id, other.id]);
  });

  it("archives cancelled work, refuses open work and wrong states", async () => {
    const { world, home, statusOf, area, create, finished, archive, restore } = await setup();
    const hl = await area("Homelab", "HL");
    const open = await create(hl.id);
    const refused = await archive(open.id);
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ error: "not_archivable" });

    const cancelled = await create(hl.id);
    await world.editor.patch(`${home}/work-items/${cancelled.id}`, {
      statusId: statusOf("cancelled"),
    });
    expect((await archive(cancelled.id)).status).toBe(200);

    expect((await restore(open.id)).status).toBe(409);
    const done = await finished(hl.id);
    expect((await archive(done.id)).status).toBe(200);
    const twice = await archive(done.id);
    expect(twice.status).toBe(409);
    expect(await json(twice)).toMatchObject({ error: "work_item_archived" });
  });

  it("is refused for viewers, tokens without work_items:write and tokens of another area", async () => {
    const { world, area, finished, archive, restore, mint, as } = await setup();
    const hl = await area("Homelab", "HL");
    const di = await area("Dienste", "DI");
    const item = await finished(hl.id);

    expect((await archive(item.id, world.viewer)).status).toBe(403);
    const readOnly = await mint(["work_items:read"]);
    expect((await as(readOnly, "POST", `/work-items/${item.id}/archive`)).status).toBe(403);
    const elsewhere = await mint(
      [...API_CLAIMS].filter((c) => !c.startsWith("config")),
      [di.id],
    );
    expect((await as(elsewhere, "POST", `/work-items/${item.id}/archive`)).status).toBe(404);

    const allowed = await mint(["work_items:read", "work_items:write"], [hl.id]);
    expect((await as(allowed, "POST", `/work-items/${item.id}/archive`)).status).toBe(200);
    expect((await as(readOnly, "POST", `/work-items/${item.id}/restore`)).status).toBe(403);
    expect((await restore(item.id, world.viewer)).status).toBe(403);
    expect((await as(allowed, "POST", `/work-items/${item.id}/restore`)).status).toBe(200);
  });

  it("doesn't reach work items of another workspace", async () => {
    const { world, area } = await setup();
    const elsewhere = await area("Other", "OT", world.other);
    const res = await world.owner.post(`/workspaces/${world.other}/work-items`, {
      areaId: elsewhere.id,
      title: "X",
    });
    const item = await json<Item>(res);
    for (const action of ["archive", "restore"]) {
      expect(
        (
          await world.owner.post(
            `/workspaces/${world.home}/work-items/${item.id}/${action}`,
            undefined,
          )
        ).status,
      ).toBe(404);
    }
    expect(
      (
        await world.outsider.post(
          `/workspaces/${world.home}/work-items/${item.id}/archive`,
          undefined,
        )
      ).status,
    ).toBe(404);
  });

  it("makes an archived work item read-only, except for deleting it", async () => {
    const { world, home, statusOf, area, create, finished, archive, restore } = await setup();
    const hl = await area("Homelab", "HL");
    const di = await area("Dienste", "DI");
    const item = await finished(hl.id);
    const other = await create(hl.id);
    await archive(item.id);
    const url = `${home}/work-items/${item.id}`;

    const patch = await world.editor.patch(url, { title: "New" });
    expect(patch.status).toBe(409);
    expect(await json(patch)).toMatchObject({ error: "work_item_archived" });
    expect((await world.editor.patch(url, { statusId: statusOf("started") })).status).toBe(409);
    expect((await world.editor.patch(url, { areaId: di.id })).status).toBe(409);
    expect((await world.editor.patch(url, { parentId: other.id })).status).toBe(409);
    expect(
      (await world.editor.put(`${url}/relations/${other.id}`, { kind: "relates_to" })).status,
    ).toBe(409);
    expect(
      (
        await world.editor.put(`${home}/work-items/${other.id}/relations/${item.id}`, {
          kind: "relates_to",
        })
      ).status,
    ).toBe(409);
    expect((await world.editor.post(`${url}/comments`, { body: "Hi" })).status).toBe(409);
    // Nobody can become the child of an archived item, nor can one be created under it.
    expect(
      (await world.editor.patch(`${home}/work-items/${other.id}`, { parentId: item.id })).status,
    ).toBe(409);
    expect(
      (
        await world.editor.post(`${home}/work-items`, {
          areaId: hl.id,
          title: "C",
          parentId: item.id,
        })
      ).status,
    ).toBe(409);

    // The timeline is readable and records both steps; restoring makes it editable again.
    await restore(item.id);
    expect((await world.editor.patch(url, { title: "New" })).status).toBe(200);
    await archive(item.id);
    const timeline = await json<{ entries: { kind: string; actor: { name: string } }[] }>(
      await world.editor.get(`${url}/timeline`),
    );
    expect(
      timeline.entries
        .map((e) => e.kind)
        .filter((kind) => kind === "archived" || kind === "restored"),
    ).toEqual(["archived", "restored", "archived"]);

    expect((await world.editor.delete(url)).status).toBe(204);
  });

  it("keeps children and relations, shows them as archived and doesn't count them", async () => {
    const { world, home, area, create, finished, archive, restore } = await setup();
    const hl = await area("Homelab", "HL");
    const parent = await create(hl.id, { title: "Parent" });
    const child = await finished(hl.id, { parentId: parent.id });
    const related = await finished(hl.id);
    await world.editor.put(`${home}/work-items/${parent.id}/relations/${related.id}`, {
      kind: "relates_to",
    });

    await archive(child.id);
    await archive(related.id);
    const shown = await json<Item>(await world.owner.get(`${home}/work-items/${parent.id}`));
    expect(shown.children).toMatchObject([{ id: child.id, archived: true }]);
    expect(shown.relations).toMatchObject([{ item: { id: related.id, archived: true } }]);
    expect(shown.childCount).toBe(0);

    // Archiving the parent leaves its children alone.
    await restore(child.id);
    const done = await finished(hl.id, { title: "Done parent" });
    const kid = await create(hl.id, { parentId: done.id });
    await archive(done.id);
    const stays = await json<Item>(await world.owner.get(`${home}/work-items/${kid.id}`));
    expect(stays.archivedAt).toBeNull();
  });

  it("doesn't count archived work items in the structure and project counts", async () => {
    const { world, home, area, finished, archive } = await setup();
    const hl = await area("Homelab", "HL");
    const project = await json<{ id: string }>(
      await world.owner.post(`${home}/projects`, { name: "P" }),
    );
    const item = await finished(hl.id, { projectId: project.id });
    await finished(hl.id, { projectId: project.id });
    await archive(item.id);

    const areas = await json<
      { id: string; workItemCount: number; archivedWorkItemCount: number }[]
    >(await world.owner.get(`${home}/areas`));
    expect(areas.find((a) => a.id === hl.id)).toMatchObject({
      workItemCount: 1,
      archivedWorkItemCount: 1,
    });
    const detail = await json<{ counts: Record<string, number>; workItemCount: number }>(
      await world.owner.get(`${home}/projects/${project.id}`),
    );
    expect(detail.counts.completed).toBe(1);
    expect(detail.workItemCount).toBe(2);
  });

  it("is refused in an archived area", async () => {
    const { world, home, area, finished, archive } = await setup();
    const hl = await area("Homelab", "HL");
    const item = await finished(hl.id);
    await world.owner.patch(`${home}/areas/${hl.id}`, { archived: true });
    expect((await archive(item.id)).status).toBe(409);
  });
});

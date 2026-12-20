import { DEFAULT_DISPLAY } from "@leeroy/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, TestClient } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const TODAY = "2026-12-09"; // a Wednesday

interface Item {
  id: string;
  title: string;
}
interface View {
  id: string;
  name: string;
  filter: Record<string, unknown>;
  display: typeof DEFAULT_DISPLAY;
}

async function setup() {
  const world = await createWorld(database, { today: () => TODAY });
  const home = `/workspaces/${world.home}`;
  const area = async (name: string, key: string) =>
    json<{ id: string }>(await world.owner.post(`${home}/areas`, { name, key }));
  const hl = await area("Homelab", "HL");
  const ha = await area("Hausautomatisierung", "HA");
  const types = await json<{ name: string; statuses: { id: string; group: string }[] }[]>(
    await world.owner.get(`${home}/work-item-types`),
  );
  const status = (group: string) => types[0]?.statuses.find((s) => s.group === group)?.id as string;
  const item = async (areaId: string, title: string, extra: Record<string, unknown> = {}) => {
    const res = await world.owner.post(`${home}/work-items`, { areaId, title, ...extra });
    expect(res.status, await res.clone().text()).toBe(201);
    return json<Item>(res);
  };
  const me = async (who: TestClient) =>
    (await json<{ user: { id: string } }>(await who.get("/me"))).user.id;
  const list = async (filter: Record<string, unknown>, who: TestClient = world.owner) => {
    const res = await who.get(
      `${home}/work-items?filter=${encodeURIComponent(JSON.stringify(filter))}`,
    );
    expect(res.status, await res.clone().text()).toBe(200);
    return (await json<Item[]>(res)).map((i) => i.title).sort();
  };
  return { world, home, hl, ha, status, item, me, list };
}

describe("filtering work items", () => {
  it("lists across areas by any attribute", async () => {
    const { hl, ha, status, item, me, list, world } = await setup();
    const editorId = await me(world.editor);
    await item(hl.id, "Backup", { priority: "high", statusId: status("started") });
    await item(ha.id, "Sensor", { dueDate: "2026-12-11", assigneeId: editorId });
    await item(ha.id, "Lamp", { dueDate: "2026-12-20" });

    expect(await list({})).toEqual(["Backup", "Lamp", "Sensor"]);
    expect(await list({ areaIds: [ha.id] })).toEqual(["Lamp", "Sensor"]);
    expect(await list({ statusGroups: ["started"] })).toEqual(["Backup"]);
    expect(await list({ priorities: ["high", "urgent"] })).toEqual(["Backup"]);
    expect(await list({ dueDate: { preset: "this_week" } })).toEqual(["Sensor"]);
    expect(await list({ dueDate: { preset: "none" } })).toEqual(["Backup"]);
    expect(await list({ assigneeIds: [null] })).toEqual(["Backup", "Lamp"]);
    expect(await list({ text: "SENS" })).toEqual(["Sensor"]);
  });

  it("resolves me to the member asking", async () => {
    const { ha, item, me, list, world } = await setup();
    await item(ha.id, "Mine", { assigneeId: await me(world.editor) });
    await item(ha.id, "Theirs", { assigneeId: await me(world.owner) });
    expect(await list({ assigneeIds: ["me"] }, world.editor)).toEqual(["Mine"]);
    expect(await list({ assigneeIds: ["me"] }, world.owner)).toEqual(["Theirs"]);
  });

  it("filters by blocked, parent and children", async () => {
    const { home, hl, item, list, world } = await setup();
    const parent = await item(hl.id, "Parent");
    const child = await item(hl.id, "Child", { parentId: parent.id });
    const blocker = await item(hl.id, "Blocker");
    await world.owner.put(`${home}/work-items/${blocker.id}/relations/${child.id}`, {
      kind: "blocks",
    });
    expect(await list({ blocked: true })).toEqual(["Child"]);
    expect(await list({ blocking: true })).toEqual(["Blocker"]);
    expect(await list({ hasParent: true })).toEqual(["Child"]);
    expect(await list({ parentIds: [parent.id] })).toEqual(["Child"]);
    expect(await list({ hasChildren: true })).toEqual(["Parent"]);
  });

  it("leaves out archived areas unless the filter names them", async () => {
    const { home, hl, ha, item, list, world } = await setup();
    await item(hl.id, "Active");
    await item(ha.id, "Archived");
    await world.owner.patch(`${home}/areas/${ha.id}`, { archived: true });
    expect(await list({})).toEqual(["Active"]);
    expect(await list({ areaIds: [ha.id] })).toEqual(["Archived"]);
  });

  it("rejects malformed filters", async () => {
    const { home, world } = await setup();
    for (const filter of ["nope", "{}x", JSON.stringify({ areaIds: [] }), '{"color":"red"}']) {
      const res = await world.owner.get(`${home}/work-items?filter=${encodeURIComponent(filter)}`);
      expect(res.status).toBe(400);
    }
    const both = await world.owner.get(`${home}/work-items?filter={}&q=x`);
    expect(both.status).toBe(400);
  });

  it("never returns work items of another workspace, whatever the filter names", async () => {
    const { world, list } = await setup();
    const otherArea = await json<{ id: string }>(
      await world.owner.post(`/workspaces/${world.other}/areas`, { name: "Other", key: "OT" }),
    );
    await world.owner.post(`/workspaces/${world.other}/work-items`, {
      areaId: otherArea.id,
      title: "Elsewhere",
    });
    expect(await list({ areaIds: [otherArea.id] })).toEqual([]);
  });

  it("keeps an area-scoped token to its areas", async () => {
    const { home, hl, ha, item, world } = await setup();
    await item(hl.id, "In scope");
    await item(ha.id, "Out of scope");
    const created = await json<{ token: string }>(
      await world.owner.post(`${home}/api-tokens`, {
        name: "Bot",
        claims: ["work_items:read"],
        areaIds: [hl.id],
        expiresInDays: null,
      }),
    );
    const res = await world
      .token(created.token)
      .get(`${home}/work-items?filter=${encodeURIComponent(JSON.stringify({ areaIds: [ha.id] }))}`);
    expect(await json(res)).toEqual([]);
  });
});

describe("saved views", () => {
  it("lets owners and editors create, rename, change and delete views", async () => {
    const { home, world } = await setup();
    const res = await world.editor.post(`${home}/views`, {
      name: "  Started ",
      filter: { statusGroups: ["started"] },
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const view = await json<View>(res);
    expect(view).toMatchObject({
      name: "Started",
      filter: { statusGroups: ["started"] },
      display: DEFAULT_DISPLAY,
    });

    const board = { ...DEFAULT_DISPLAY, layout: "board", groupBy: "status" };
    const patched = await world.owner.patch(`${home}/views/${view.id}`, {
      name: "In progress",
      display: board,
    });
    expect(await json(patched)).toMatchObject({
      name: "In progress",
      display: board,
      filter: { statusGroups: ["started"] },
    });

    const listed = await json<View[]>(await world.viewer.get(`${home}/views`));
    expect(listed.map((v) => v.name)).toEqual(["In progress"]);

    expect((await world.editor.delete(`${home}/views/${view.id}`)).status).toBe(204);
    expect((await world.owner.get(`${home}/views/${view.id}`)).status).toBe(404);
  });

  it("refuses viewers, duplicate names and invalid input", async () => {
    const { home, world } = await setup();
    expect((await world.viewer.post(`${home}/views`, { name: "Mine" })).status).toBe(403);
    expect((await world.owner.post(`${home}/views`, { name: "Mine" })).status).toBe(201);
    const dup = await world.editor.post(`${home}/views`, { name: "MINE" });
    expect(dup.status).toBe(409);
    expect((await json(dup)).error).toBe("name_taken");
    expect((await world.owner.post(`${home}/views`, { name: " " })).status).toBe(400);
    expect(
      (await world.owner.post(`${home}/views`, { name: "X", display: { layout: "board" } })).status,
    ).toBe(400);
    expect(
      (await world.owner.post(`${home}/views`, { name: "X", filter: { nope: true } })).status,
    ).toBe(400);
  });

  it("checks every id in the filter against the workspace", async () => {
    const { home, world } = await setup();
    const otherLabel = await json<{ id: string }>(
      await world.owner.post(`/workspaces/${world.other}/labels`, { name: "Elsewhere" }),
    );
    const res = await world.owner.post(`${home}/views`, {
      name: "Leaky",
      filter: { labelIds: [otherLabel.id] },
    });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({
      error: "invalid_reference",
      field: "filter.labelIds",
    });
    const outsider = await world.owner.post(`${home}/views`, {
      name: "Outsider",
      filter: { assigneeIds: ["me", "not-a-member"] },
    });
    expect(await json(outsider)).toMatchObject({ field: "filter.assigneeIds" });
    const ok = await world.owner.post(`${home}/views`, {
      name: "Unassigned or me",
      filter: { assigneeIds: ["me", null], subAreaIds: [null] },
    });
    expect(ok.status).toBe(201);
  });

  it("lists the work items of a view, and only of the workspace's views", async () => {
    const { home, hl, item, world, status } = await setup();
    await item(hl.id, "Started", { statusId: status("started") });
    await item(hl.id, "Not started");
    const view = await json<View>(
      await world.owner.post(`${home}/views`, {
        name: "Started",
        filter: { statusGroups: ["started"] },
      }),
    );
    const items = await json<Item[]>(
      await world.viewer.get(`${home}/work-items?viewId=${view.id}`),
    );
    expect(items.map((i) => i.title)).toEqual(["Started"]);

    const foreign = await world.owner.get(
      `/workspaces/${world.other}/work-items?viewId=${view.id}`,
    );
    expect(foreign.status).toBe(404);
    const outsider = await world.outsider.get(`${home}/views/${view.id}`);
    expect(outsider.status).toBe(404);
  });

  it("needs work_items:write and a whole-workspace token to change views", async () => {
    const { home, hl, world } = await setup();
    const mint = async (claims: string[], areaIds: string[] | null) =>
      world.token(
        (
          await json<{ token: string }>(
            await world.owner.post(`${home}/api-tokens`, {
              name: "Bot",
              claims,
              areaIds,
              expiresInDays: null,
            }),
          )
        ).token,
      );
    const reader = await mint(["work_items:read"], null);
    expect((await reader.get(`${home}/views`)).status).toBe(200);
    expect((await reader.post(`${home}/views`, { name: "A" })).status).toBe(403);
    const scoped = await mint(["work_items:read", "work_items:write"], [hl.id]);
    expect((await scoped.post(`${home}/views`, { name: "A" })).status).toBe(403);
    const writer = await mint(["work_items:read", "work_items:write"], null);
    expect((await writer.post(`${home}/views`, { name: "A" })).status).toBe(201);
  });
});

it("requires a session for views and keeps avatar URLs out of anonymous responses", async () => {
  const { world, home } = await setup();
  const upload = await world.owner.put("/account/avatar", {
    image: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64"),
  });
  expect(upload.status).toBe(200);
  const { image } = await json<{ image: string }>(upload);
  const visitor = new TestClient(world.app);
  const response = await visitor.get(`${home}/views`);
  expect(response.status).toBe(401);
  expect(await response.text()).not.toContain(image);
});

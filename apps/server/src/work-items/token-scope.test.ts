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

/** A token limited to one area must not change anything that belongs to another (ADR 0103). */
async function setup() {
  const world = await createWorld(database);
  const home = `/workspaces/${world.home}`;
  const post = async <T>(path: string, body: unknown) => {
    const res = await world.owner.post(`${home}${path}`, body);
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return json<T>(res);
  };
  const hl = await post<{ id: string }>("/areas", { name: "Homelab", key: "HL" });
  const di = await post<{ id: string }>("/areas", { name: "Dienste", key: "DI" });
  const item = (areaId: string, title: string, parentId?: string) =>
    post<{ id: string }>("/work-items", { areaId, title, ...(parentId && { parentId }) });

  const mint = async (areaIds: string[] | null) => {
    const res = await createToken(world.owner, home, {
      name: "t",
      claims: [...API_CLAIMS].filter((c) => !c.startsWith("config")),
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
  const get = async <T>(path: string) => json<T>(await world.owner.get(`${home}${path}`));
  return { post, hl, di, item, mint, as, get };
}

describe("a token limited to one area", () => {
  it("can't create, rename or delete labels, but still reads them", async () => {
    const { post, hl, mint, as, get } = await setup();
    const label = await post<{ id: string }>("/labels", { name: "shared" });
    const scoped = await mint([hl.id]);

    expect((await as(scoped, "GET", "/labels")).status).toBe(200);
    for (const res of [
      await as(scoped, "POST", "/labels", { name: "new" }),
      await as(scoped, "PATCH", `/labels/${label.id}`, { name: "renamed" }),
      await as(scoped, "DELETE", `/labels/${label.id}`),
    ])
      expect(res.status).toBe(403);
    expect((await get<{ name: string }[]>("/labels")).map((l) => l.name)).toEqual(["shared"]);

    // The same operations work with a token for the whole workspace.
    const whole = await mint(null);
    expect((await as(whole, "PATCH", `/labels/${label.id}`, { name: "renamed" })).status).toBe(200);
    expect((await as(whole, "DELETE", `/labels/${label.id}`)).status).toBe(204);
  });

  it("can't replace or detach a parent outside its area", async () => {
    const { hl, di, item, mint, as, get } = await setup();
    const parent = await item(di.id, "Parent");
    const child = await item(hl.id, "Child", parent.id);
    const other = await item(hl.id, "Other");
    const scoped = await mint([hl.id]);

    // The token sees no parent, so a client may well try to "clear" or replace it.
    const shown = await json<{ parentId: string | null }>(
      await as(scoped, "GET", `/work-items/${child.id}`),
    );
    expect(shown.parentId).toBeNull();
    for (const parentId of [null, other.id, parent.id]) {
      const res = await as(scoped, "PATCH", `/work-items/${child.id}`, { parentId });
      expect(res.status, JSON.stringify(parentId)).toBe(404);
    }
    expect((await get<{ parentId: string }>(`/work-items/${child.id}`)).parentId).toBe(parent.id);
  });

  it("can't delete a work item that has children outside its area", async () => {
    const { hl, di, item, mint, as, get } = await setup();
    const parent = await item(hl.id, "Parent");
    const foreign = await item(di.id, "Foreign child", parent.id);
    const own = await item(hl.id, "Own parent");
    await item(hl.id, "Own child", own.id);
    const scoped = await mint([hl.id]);

    const res = await as(scoped, "DELETE", `/work-items/${parent.id}`);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "children_out_of_scope" });
    expect((await get<{ parentId: string }>(`/work-items/${foreign.id}`)).parentId).toBe(parent.id);

    // Children inside the scope don't matter, and a whole-workspace token may delete anyway.
    expect((await as(scoped, "DELETE", `/work-items/${own.id}`)).status).toBe(204);
    expect((await as(await mint(null), "DELETE", `/work-items/${parent.id}`)).status).toBe(204);
  });
});

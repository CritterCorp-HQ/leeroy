import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_CLAIMS } from "@leeroy/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrationsFolder } from "../db/migrate.ts";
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
}

async function setup() {
  const world = await createWorld(database);
  const home = `/workspaces/${world.home}`;
  const post = async <T>(path: string, body: unknown) => {
    const res = await world.owner.post(`${home}${path}`, body);
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return json<T>(res);
  };
  const patch = async (path: string, body: unknown) => {
    const res = await world.owner.patch(`${home}${path}`, body);
    expect(res.status, await res.clone().text()).toBe(200);
  };
  let areaCount = 0;
  const area = (key: string) =>
    post<{ id: string }>("/areas", { name: `Area ${++areaCount}`, key });
  const item = (areaId: string, title: string) => post<Item>("/work-items", { areaId, title });
  const move = (id: string, areaId: string) => patch(`/work-items/${id}`, { areaId });
  const resolve = async (...identifiers: string[]) => {
    const found = await post<{ ref: string; identifier: string; id: string; archived: boolean }[]>(
      "/work-item-references",
      { identifiers },
    );
    return Object.fromEntries(found.map((f) => [f.ref, f]));
  };
  const search = async (query: string) =>
    (
      await json<Item[]>(await world.owner.get(`${home}/work-items?q=${encodeURIComponent(query)}`))
    ).map((hit) => hit.id);
  const filtered = async (text: string) =>
    (
      await json<Item[]>(
        await world.owner.get(
          `${home}/work-items?filter=${encodeURIComponent(JSON.stringify({ text }))}`,
        ),
      )
    ).map((hit) => hit.id);
  const mint = async (areaIds: string[] | null) =>
    (
      await json<{ token: string }>(
        await createToken(world.owner, home, {
          name: "t",
          claims: [...API_CLAIMS].filter((c) => !c.startsWith("config")),
          areaIds,
          expiresInDays: null,
        }),
      )
    ).token;
  const mcp = async (secret: string, ref: string) =>
    (
      await (
        await world.app.request("/api/v1/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${secret}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "get_work_item", arguments: { item: ref } },
          }),
        })
      ).text()
    ).toString();
  return { world, home, post, patch, area, item, move, resolve, search, filtered, mint, mcp };
}

describe("former identifiers", () => {
  it("keep working after a move and after a key change", async () => {
    const { area, item, move, patch, resolve, search, filtered, mint, mcp } = await setup();
    const hl = await area("HL");
    const ha = await area("HA");
    const moved = await item(hl.id, "Boiler");

    await move(moved.id, ha.id);
    await patch(`/areas/${ha.id}`, { key: "HOME" });

    const found = await resolve("HL-1", "HA-1", "HOME-1", "XX-1", "UTF-8");
    expect(Object.keys(found).sort()).toEqual(["HA-1", "HL-1", "HOME-1"]);
    for (const hit of Object.values(found)) expect(hit.identifier).toBe("HOME-1");
    expect(await search("hl-1")).toEqual([moved.id]);
    expect(await filtered("HA-1")).toEqual([moved.id]);
    const secret = await mint(null);
    expect(await mcp(secret, "HL-1")).toContain("HOME-1");
  });

  it("lose against the current identifier when a key is used again", async () => {
    const { world, home, area, item, patch, resolve, search, filtered } = await setup();
    const hl = await area("HL");
    const old = await item(hl.id, "Old");
    await patch(`/areas/${hl.id}`, { key: "NEW" });
    expect((await resolve("HL-1"))["HL-1"]?.id).toBe(old.id);

    const reused = await area("HL");
    const current = await item(reused.id, "Current");
    expect((await resolve("HL-1"))["HL-1"]?.id).toBe(current.id);
    expect(await search("HL-1")).toEqual([current.id]);
    expect(await filtered("HL-1")).toEqual([current.id]);

    const keys = async (query = "") =>
      json<string[]>(await world.owner.get(`${home}/former-area-keys${query}`));
    expect(await keys()).toEqual(["HL"]);
    expect(await keys(`?areaId=${hl.id}`)).toEqual([]);
    expect((await world.viewer.get(`${home}/former-area-keys`)).status).toBe(403);
  });

  it("go with a deleted work item", async () => {
    const { world, home, area, item, move, resolve } = await setup();
    const hl = await area("HL");
    const ha = await area("HA");
    const moved = await item(hl.id, "Boiler");
    await move(moved.id, ha.id);
    expect((await world.owner.delete(`${home}/work-items/${moved.id}`)).status).toBe(204);
    expect(await resolve("HL-1", "HA-1")).toEqual({});
  });

  it("are taken over from the activity of earlier moves", async () => {
    const { area, item, move, patch, resolve } = await setup();
    const hl = await area("HL");
    const ha = await area("HA");
    const moved = await item(hl.id, "Boiler");
    await move(moved.id, ha.id);
    // The key of the area moved to changed later, which used to leave no trace.
    await patch(`/areas/${ha.id}`, { key: "HOME" });
    await database.client.exec("delete from work_item_former_identifiers");

    const sql = readFileSync(join(migrationsFolder, "0019_former_identifiers.sql"), "utf8");
    const backfill = sql.split("--> statement-breakpoint").find((part) => part.includes("INSERT"));
    if (!backfill) throw new Error("backfill not found in migration");
    await database.client.exec(backfill);

    const found = await resolve("HL-1", "HA-1");
    expect(found["HL-1"]?.id).toBe(moved.id);
    expect(found["HA-1"]?.id).toBe(moved.id);
  });
});

describe("looking up references", () => {
  it("marks archived work items and archived areas", async () => {
    const { patch, area, item, resolve } = await setup();
    const hl = await area("HL");
    const ha = await area("HA");
    const done = await item(hl.id, "Done");
    await item(ha.id, "In an archived area");
    await item(hl.id, "Open");
    await patch(`/areas/${ha.id}`, { archived: true });
    await database.client.query("update work_items set archived_at = now() where id = $1", [
      done.id,
    ]);
    const found = await resolve("HL-1", "HL-2", "HA-1");
    expect([found["HL-1"]?.archived, found["HL-2"]?.archived, found["HA-1"]?.archived]).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("answers ids, and nothing of another workspace or outside a token's areas", async () => {
    const { world, home, area, item, move, mint, mcp } = await setup();
    const hl = await area("HL");
    const ha = await area("HA");
    const secretItem = await item(hl.id, "Secret");
    await move(secretItem.id, ha.id);
    const body = { identifiers: ["HL-1", "HA-1"], ids: [secretItem.id] };

    const own = await world.viewer.post(`${home}/work-item-references`, body);
    expect((await json<unknown[]>(own)).length).toBe(3);

    const elsewhere = `/workspaces/${world.other}/work-item-references`;
    expect(await json(await world.outsider.post(elsewhere, body))).toEqual([]);
    expect((await world.outsider.post(`${home}/work-item-references`, body)).status).toBe(404);

    const scoped = await mint([hl.id]);
    const res = await world.token(scoped).post(`${home}/work-item-references`, body);
    expect(await json(res)).toEqual([]);
    for (const ref of ["HL-1", "HA-1"]) expect(await mcp(scoped, ref)).toContain("not_found");
  });
});

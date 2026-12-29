import { API_CLAIMS, type ApiClaim } from "@leeroy/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test/harness.ts";
import { createToken, createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const ALL = [...API_CLAIMS];

interface Rpc {
  error?: { message: string };
  result?: {
    isError?: boolean;
    content?: { text: string }[];
    tools?: { name: string; annotations: Record<string, boolean> }[];
  };
}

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
    post<{ id: string; identifier: string }>("/work-items", {
      areaId,
      title,
      ...(parentId && { parentId }),
    });

  const mint = async (
    who: typeof world.owner,
    claims: ApiClaim[],
    areaIds: string[] | null = null,
  ) => {
    const res = await createToken(who, home, {
      name: "AI",
      claims,
      areaIds,
      expiresInDays: null,
    });
    expect(res.status, await res.clone().text()).toBe(201);
    return (await json<{ token: string }>(res)).token;
  };

  const rpc = async (secret: string, method: string, params?: object) =>
    json<Rpc>(
      await world.app.request("/api/v1/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params && { params }) }),
      }),
    );
  const callTool = async (secret: string, name: string, args: Record<string, unknown>) => {
    const body = await rpc(secret, "tools/call", { name, arguments: args });
    if (body.error) throw new Error(`${name}: ${body.error.message}`);
    const text = body.result?.content?.[0]?.text ?? "";
    return body.result?.isError
      ? { ok: false as const, text }
      : { ok: true as const, data: JSON.parse(text) };
  };
  const finish = async (id: string) => {
    const types = await json<{ name: string; statuses: { id: string; group: string }[] }[]>(
      await world.owner.get(`${home}/work-item-types`),
    );
    const done = types.flatMap((t) => t.statuses).find((s) => s.group === "completed");
    const res = await world.owner.patch(`${home}/work-items/${id}`, { statusId: done?.id });
    expect(res.status, await res.clone().text()).toBe(200);
  };

  return { world, home, hl, di, item, mint, rpc, callTool, finish };
}

describe("archive_work_item and restore_work_item", () => {
  it("archives by identifier, hides the item from find_work_items and restores it", async () => {
    const { world, hl, item, mint, callTool, finish } = await setup();
    const created = await item(hl.id, "Done");
    await finish(created.id);
    const secret = await mint(world.owner, ALL);

    const archived = await callTool(secret, "archive_work_item", { item: created.identifier });
    expect(archived).toMatchObject({
      ok: true,
      data: { identifier: created.identifier, archivedAt: expect.any(String) },
    });
    const ids = (data: { items: { identifier: string }[] }) => data.items.map((i) => i.identifier);
    const visible = await callTool(secret, "find_work_items", { area: "HL" });
    expect(visible.ok && ids(visible.data)).toEqual([]);
    const only = await callTool(secret, "find_work_items", { area: "HL", archived: true });
    expect(only.ok && ids(only.data)).toEqual([created.identifier]);

    // Found by identifier and id while archived.
    for (const ref of [created.identifier, created.id]) {
      expect(await callTool(secret, "get_work_item", { item: ref })).toMatchObject({
        ok: true,
        data: { archivedAt: expect.any(String) },
      });
    }
    const update = await callTool(secret, "update_work_item", {
      item: created.identifier,
      title: "Changed",
    });
    expect(update).toEqual({ ok: false, text: expect.stringContaining("work_item_archived") });
    const activity = await callTool(secret, "get_activity", { item: created.identifier });
    expect(activity.ok && activity.data.entries.map((e: { kind: string }) => e.kind)).toContain(
      "archived",
    );

    expect(await callTool(secret, "restore_work_item", { item: created.identifier })).toMatchObject(
      { ok: true, data: { archivedAt: null } },
    );
    const again = await callTool(secret, "find_work_items", { area: "HL" });
    expect(again.ok && ids(again.data)).toEqual([created.identifier]);
    expect(await callTool(secret, "restore_work_item", { item: created.identifier })).toEqual({
      ok: false,
      text: expect.stringContaining("not_archived"),
    });
  });

  it("names the reason when the work item is open", async () => {
    const { world, hl, item, mint, callTool } = await setup();
    const created = await item(hl.id, "Open");
    const secret = await mint(world.owner, ALL);
    expect(await callTool(secret, "archive_work_item", { item: created.identifier })).toEqual({
      ok: false,
      text: expect.stringContaining("not_archivable: Only completed or cancelled"),
    });
  });

  it("needs work_items:write and stays within the token's areas", async () => {
    const { world, hl, di, item, mint, rpc, callTool, finish } = await setup();
    const inside = await item(hl.id, "Inside");
    const outside = await item(di.id, "Outside");
    await finish(inside.id);
    await finish(outside.id);

    const readOnly = await mint(world.owner, ["work_items:read"]);
    const names = ((await rpc(readOnly, "tools/list")).result?.tools ?? []).map((t) => t.name);
    expect(names).not.toContain("archive_work_item");
    expect(names).not.toContain("restore_work_item");
    expect(await callTool(readOnly, "archive_work_item", { item: inside.identifier })).toEqual({
      ok: false,
      text: expect.stringContaining('missing_claim: the token lacks the claim "work_items:write"'),
    });

    const scoped = await mint(world.owner, ALL, [hl.id]);
    expect(await callTool(scoped, "archive_work_item", { item: outside.identifier })).toEqual({
      ok: false,
      text: expect.stringContaining("not_found"),
    });
    expect(await callTool(scoped, "archive_work_item", { item: inside.identifier })).toMatchObject({
      ok: true,
    });
  });

  it("is forbidden for a member who may no longer edit", async () => {
    const { world, hl, item, mint, callTool, finish } = await setup();
    const created = await item(hl.id, "Done");
    await finish(created.id);
    const secret = await mint(world.editor, ["work_items:read", "work_items:write"]);
    await database.client.query(
      "update workspace_members set role = 'viewer' where user_id = (select id from users where email = 'editor@example.com')",
    );
    expect(await callTool(secret, "archive_work_item", { item: created.identifier })).toEqual({
      ok: false,
      text: expect.stringContaining("forbidden"),
    });
  });
});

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
  const exists = async (id: string) =>
    (await world.owner.get(`${home}/work-items/${id}`)).status === 200;

  return { world, home, hl, di, item, mint, rpc, callTool, exists };
}

describe("delete_work_item", () => {
  it("deletes by identifier; children lose their parent and relations disappear", async () => {
    const { world, home, hl, di, item, mint, callTool, exists } = await setup();
    const parent = await item(hl.id, "Parent");
    const child = await item(hl.id, "Child", parent.id);
    const related = await item(di.id, "Related");
    const put = await world.owner.put(`${home}/work-items/${parent.id}/relations/${related.id}`, {
      kind: "blocks",
    });
    expect(put.status).toBe(200);
    const secret = await mint(world.owner, ALL);

    const result = await callTool(secret, "delete_work_item", { item: parent.identifier });
    expect(result).toEqual({
      ok: true,
      data: {
        deleted: { id: parent.id, identifier: parent.identifier, title: "Parent" },
        detachedChildren: [child.identifier],
      },
    });
    expect(await exists(parent.id)).toBe(false);

    const detached = await json<{ parentId: string | null }>(
      await world.owner.get(`${home}/work-items/${child.id}`),
    );
    expect(detached.parentId).toBeNull();
    const left = await json<{ relations: unknown[]; blocked: boolean }>(
      await world.owner.get(`${home}/work-items/${related.id}`),
    );
    expect(left).toMatchObject({ relations: [], blocked: false });
  });

  it("deletes by id and answers not_found when deleting twice", async () => {
    const { world, hl, item, mint, callTool, exists } = await setup();
    const created = await item(hl.id, "Mistake");
    const secret = await mint(world.owner, ALL);
    expect(await callTool(secret, "delete_work_item", { item: created.id })).toMatchObject({
      ok: true,
      data: { deleted: { id: created.id }, detachedChildren: [] },
    });
    expect(await exists(created.id)).toBe(false);
    for (const ref of [created.id, created.identifier]) {
      expect(await callTool(secret, "delete_work_item", { item: ref })).toEqual({
        ok: false,
        text: expect.stringContaining("not_found"),
      });
    }
  });

  it("is hidden from, and refused for, a token without work_items:delete", async () => {
    const { world, hl, item, mint, rpc, callTool, exists } = await setup();
    const created = await item(hl.id, "Stays");
    const without = await mint(
      world.owner,
      ALL.filter((c) => c !== "work_items:delete"),
    );
    const tools = (await rpc(without, "tools/list")).result?.tools ?? [];
    expect(tools.map((t) => t.name)).not.toContain("delete_work_item");

    expect(await callTool(without, "delete_work_item", { item: created.identifier })).toEqual({
      ok: false,
      text: expect.stringContaining('missing_claim: the token lacks the claim "work_items:delete"'),
    });
    expect(await exists(created.id)).toBe(true);
  });

  it("is listed as destructive for a token with read and delete", async () => {
    const { world, mint, rpc } = await setup();
    const secret = await mint(world.owner, ["work_items:read", "work_items:delete"]);
    const tools = (await rpc(secret, "tools/list")).result?.tools ?? [];
    const tool = tools.find((t) => t.name === "delete_work_item");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    // No other tool claims to be destructive.
    expect(tools.some((t) => t.name !== "delete_work_item" && t.annotations.destructiveHint)).toBe(
      false,
    );
    // Without read access the item can't be shown first, so the tool isn't offered.
    const deleteOnly = await mint(world.owner, ["work_items:delete"]);
    const offered = (await rpc(deleteOnly, "tools/list")).result?.tools ?? [];
    expect(offered.map((t) => t.name)).toEqual(["list_workspaces"]);
  });

  it("answers not_found for work items outside the token's areas", async () => {
    const { world, hl, di, item, mint, callTool, exists } = await setup();
    const inside = await item(hl.id, "Inside");
    const outside = await item(di.id, "Outside");
    const secret = await mint(world.owner, ALL, [hl.id]);
    for (const ref of [outside.id, outside.identifier]) {
      expect(await callTool(secret, "delete_work_item", { item: ref })).toEqual({
        ok: false,
        text: expect.stringContaining("not_found"),
      });
    }
    expect(await exists(outside.id)).toBe(true);
    expect(await callTool(secret, "delete_work_item", { item: inside.identifier })).toMatchObject({
      ok: true,
    });
    expect(await exists(inside.id)).toBe(false);
  });

  it("is forbidden when the member's role no longer allows deleting", async () => {
    const { world, hl, item, mint, callTool, exists } = await setup();
    const created = await item(hl.id, "Stays");
    // A viewer can't be given the claim; an editor can, and may be demoted later.
    const secret = await mint(world.editor, ["work_items:read", "work_items:delete"]);
    await database.client.query(
      "update workspace_members set role = 'viewer' where user_id = (select id from users where email = 'editor@example.com')",
    );
    expect(await callTool(secret, "delete_work_item", { item: created.identifier })).toEqual({
      ok: false,
      text: expect.stringContaining("forbidden"),
    });
    expect(await exists(created.id)).toBe(true);
  });
});

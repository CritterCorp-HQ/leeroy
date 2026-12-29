import { API_CLAIMS, type ApiClaim } from "@leeroy/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type TestClient } from "../test/harness.ts";
import { createToken, createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;
const ALL = [...API_CLAIMS];

interface RpcResult {
  result?: { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[] } & Record<
    string,
    unknown
  >;
  error?: { code: number; message: string };
}

/** What a tool returned: the parsed JSON, or the error text. */
// biome-ignore lint/suspicious/noExplicitAny: the tests read arbitrary JSON
type ToolResult = { ok: true; data: any } | { ok: false; text: string };

async function setup(options?: Parameters<typeof createWorld>[1]) {
  const world = await createWorld(database, options);
  const home = base(world.home);
  const post = async <T>(path: string, body: unknown) => {
    const res = await world.owner.post(`${home}${path}`, body);
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return json<T>(res);
  };
  const hl = await post<{ id: string }>("/areas", { name: "Homelab", key: "HL" });
  const di = await post<{ id: string }>("/areas", { name: "Dienste", key: "DI" });
  const rack = await post<{ id: string }>(`/areas/${hl.id}/sub-areas`, { name: "Rack" });
  const hlItem = await post<{ id: string }>("/work-items", { areaId: hl.id, title: "In Homelab" });
  const diItem = await post<{ id: string }>("/work-items", { areaId: di.id, title: "In Dienste" });

  async function mint(who: TestClient, claims: ApiClaim[], areaIds: string[] | null = null) {
    const res = await createToken(who, home, {
      name: "AI",
      claims,
      areaIds,
      expiresInDays: null,
    });
    expect(res.status, await res.clone().text()).toBe(201);
    return (await json<{ token: string }>(res)).token;
  }

  const rpc = async (secret: string | null, method: string, params?: unknown, id = 1) => {
    const res = await world.app.request("/api/v1/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(secret ? { authorization: `Bearer ${secret}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }),
    });
    return res;
  };
  const rpcJson = async (secret: string, method: string, params?: unknown) =>
    json<RpcResult>(await rpc(secret, method, params));
  const callTool = async (
    secret: string,
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolResult> => {
    const body = await rpcJson(secret, "tools/call", { name, arguments: args });
    if (body.error) throw new Error(`${name}: JSON-RPC error ${body.error.message}`);
    const text = body.result?.content?.[0]?.text ?? "";
    return body.result?.isError ? { ok: false, text } : { ok: true, data: JSON.parse(text) };
  };
  const mustCall = async (secret: string, name: string, args: Record<string, unknown> = {}) => {
    const result = await callTool(secret, name, args);
    if (!result.ok) throw new Error(`${name} failed: ${result.text}`);
    return result.data;
  };

  return {
    world,
    home,
    hl,
    di,
    rack,
    hlItem,
    diItem,
    post,
    mint,
    rpc,
    rpcJson,
    callTool,
    mustCall,
  };
}

describe("weight in the tools", () => {
  it("sets a weight, reads it back everywhere, filters by it and removes it", async () => {
    const { world, mint, mustCall } = await setup();
    const secret = await mint(world.owner, ALL);
    const created = await mustCall(secret, "create_work_item", {
      area: "HL",
      title: "Heavy",
      type: "Task",
      weight: "medium",
    });
    expect(created.weight).toMatchObject({
      name: "Medium",
      scale: { name: expect.any(String) },
    });
    expect(created.weight.id).toEqual(expect.any(String));
    const { weight } = created;

    const got = await mustCall(secret, "get_work_item", { item: created.identifier });
    expect(got.weight).toEqual(weight);

    const light = await mustCall(secret, "create_work_item", {
      area: "HL",
      title: "Light",
      type: "Task",
      weight: "small",
    });
    await mustCall(secret, "create_work_item", { area: "HL", title: "Unweighed", type: "Task" });
    const identifiers = (found: { items: { identifier: string }[] }) =>
      found.items.map((i) => i.identifier).sort();

    // By label (any case), by id, several, and "none".
    for (const value of ["Medium", "medium", weight.id]) {
      const found = await mustCall(secret, "find_work_items", { weight: value });
      expect(identifiers(found), value).toEqual([created.identifier]);
      expect(found.items[0].weight).toEqual(weight);
    }
    const either = await mustCall(secret, "find_work_items", { weight: ["medium", "small"] });
    expect(identifiers(either)).toEqual([created.identifier, light.identifier].sort());
    const none = await mustCall(secret, "find_work_items", { weight: "none", area: "HL" });
    expect(none.items.map((i: { title: string }) => i.title).sort()).toEqual([
      "In Homelab",
      "Unweighed",
    ]);
    for (const item of none.items) expect(item.weight).toBeNull();

    // Change, then remove with null.
    const changed = await mustCall(secret, "update_work_item", {
      item: created.identifier,
      weight: "large",
    });
    expect(changed.weight).toMatchObject({ name: "Large" });
    const removed = await mustCall(secret, "update_work_item", {
      item: created.identifier,
      weight: null,
    });
    expect(removed.weight).toBeNull();
    const again = await mustCall(secret, "get_work_item", { item: created.identifier });
    expect(again.weight).toBeNull();
  });

  it("answers weight null for a type without a scale, and rejects a weight for it", async () => {
    const { world, mint, mustCall, callTool } = await setup();
    const secret = await mint(world.owner, ALL);
    const issue = await mustCall(secret, "create_work_item", {
      area: "HL",
      title: "Problem",
      type: "Issue",
    });
    expect(issue.weight).toBeNull();
    expect((await mustCall(secret, "get_work_item", { item: issue.identifier })).weight).toBeNull();
    const refused = await callTool(secret, "update_work_item", {
      item: issue.identifier,
      weight: "medium",
    });
    expect(refused.ok).toBe(false);
    const unknown = await callTool(secret, "find_work_items", { weight: "gigantic" });
    expect(unknown).toEqual({ ok: false, text: expect.stringContaining("Unknown weight") });
  });

  it("shows only the id where the token can't read the scales", async () => {
    const { world, mint, mustCall } = await setup();
    const full = await mint(world.owner, ALL);
    const created = await mustCall(full, "create_work_item", {
      area: "HL",
      title: "Heavy",
      type: "Task",
      weight: "medium",
    });
    const narrow = await mint(world.owner, ["work_items:read"]);
    const got = await mustCall(narrow, "get_work_item", { item: created.identifier });
    expect(got.weight).toEqual({ id: created.weight.id });
    const found = await mustCall(narrow, "find_work_items", { weight: created.weight.id });
    expect(found.total).toBe(1);
  });
});

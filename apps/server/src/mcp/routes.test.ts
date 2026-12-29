import { API_CLAIMS, type ApiClaim } from "@leeroy/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type TestClient } from "../test/harness.ts";
import { createToken, createWorld, json } from "../test/world.ts";
import { describeFailure } from "./client.ts";
import { TOOLS } from "./tools.ts";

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

describe("the endpoint", () => {
  it("answers initialize with instructions, statelessly", async () => {
    const { world, mint, rpc } = await setup();
    const secret = await mint(world.owner, ALL);
    const res = await rpc(secret, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("mcp-session-id")).toBeNull();
    const body = await json<{ result: { instructions: string; serverInfo: { name: string } } }>(
      res,
    );
    expect(body.result.serverInfo.name).toBe("leeroy");
    expect(body.result.instructions).toContain("list_structure");
    // No session needed: the next request is a fresh one.
    const list = await json<RpcResult>(await rpc(secret, "tools/list"));
    expect(list.result?.tools).toHaveLength(TOOLS.length + 1); // and list_workspaces
  });

  it("answers GET and other methods with 405", async () => {
    const { world, mint } = await setup();
    const secret = await mint(world.owner, ALL);
    for (const method of ["GET", "DELETE", "PUT"]) {
      const res = await world.app.request("/api/v1/mcp", {
        method,
        headers: { authorization: `Bearer ${secret}` },
      });
      expect(res.status, method).toBe(405);
    }
  });

  it("refuses a foreign Origin, also with a valid token", async () => {
    const { world, mint } = await setup();
    const secret = await mint(world.owner, ALL);
    const send = (origin: string) =>
      world.app.request("/api/v1/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${secret}`,
          origin,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    expect((await send("https://evil.example")).status).toBe(403);
    expect((await send("null")).status).toBe(403);
    expect((await send("http://localhost:3000")).status).toBe(200);
  });

  it("answers 401 with WWW-Authenticate without a live token, and never uses a session", async () => {
    const { world, mint, rpc } = await setup();
    for (const secret of [null, "not-a-token", `lrt_${"a".repeat(43)}`]) {
      const res = await rpc(secret, "tools/list");
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain(
        "/.well-known/oauth-protected-resource/api/v1/mcp",
      );
    }
    // The signed-in owner's cookie is no credential here.
    const cookie = await world.owner.request("POST", "/v1/mcp", { jsonrpc: "2.0", id: 1 });
    expect([401, 404]).toContain(cookie.status);

    const revoked = await mint(world.owner, ALL);
    const list = await json<{ id: string }[]>(await world.owner.get("/account/api-tokens"));
    await world.owner.delete(`/account/api-tokens/${list[0]?.id}`);
    expect((await rpc(revoked, "tools/list")).status).toBe(401);
  });
});

describe("labels", () => {
  it("lists labels and creates one, refusing a name that exists", async () => {
    const { world, mint, mustCall, callTool, post } = await setup();
    const bug = await post<{ id: string }>("/labels", { name: "Bug" });
    const secret = await mint(world.owner, ALL);

    expect((await mustCall(secret, "list_labels")).labels).toEqual([
      { id: bug.id, name: "Bug", color: null, description: "", workItemCount: 0 },
    ]);
    const created = await mustCall(secret, "create_label", { name: "topic: ops", color: "teal" });
    expect(created).toMatchObject({ name: "topic: ops", color: "teal", workItemCount: 0 });
    expect((await mustCall(secret, "list_labels")).labels).toHaveLength(2);

    const duplicate = await callTool(secret, "create_label", { name: " BUG " });
    expect(duplicate).toEqual({
      ok: false,
      text: expect.stringContaining(`the label "Bug" (${bug.id}) already exists`),
    });
    expect((await mustCall(secret, "list_labels")).labels).toHaveLength(2);
  });

  it("needs work_items:write to create and work_items:read to list", async () => {
    const { world, mint, mustCall, callTool } = await setup();
    const readOnly = await mint(world.owner, ["work_items:read"]);
    await mustCall(readOnly, "list_labels");
    const denied = await callTool(readOnly, "create_label", { name: "nope" });
    expect(denied).toEqual({ ok: false, text: expect.stringContaining("missing_claim") });
    const writeOnly = await mint(world.owner, ["work_items:write"]);
    expect((await callTool(writeOnly, "list_labels")).ok).toBe(false);
    expect((await mustCall(readOnly, "list_labels")).labels).toEqual([]);
  });
});

describe("claims", () => {
  /** The claim each tool needs, written out once here as the test's expectation. */
  const needs: Record<string, ApiClaim> = {
    list_structure: "structure:read",
    list_milestones: "structure:read",
    create_milestone: "structure:write",
    update_milestone: "structure:write",
    list_types: "config:read",
    find_work_items: "work_items:read",
    get_work_item: "work_items:read",
    create_work_item: "work_items:write",
    update_work_item: "work_items:write",
    set_relation: "work_items:write",
    remove_relation: "work_items:write",
    archive_work_item: "work_items:write",
    restore_work_item: "work_items:write",
    delete_work_item: "work_items:delete",
    list_labels: "work_items:read",
    create_label: "work_items:write",
    list_comments: "work_items:read",
    add_comment: "work_items:write",
    get_activity: "work_items:read",
    list_members: "work_items:read",
  };

  it("lists the tools whose claims the token has", async () => {
    const { world, mint, rpcJson } = await setup();
    const names = async (claims: ApiClaim[]) =>
      ((await rpcJson(await mint(world.owner, claims), "tools/list")).result?.tools ?? [])
        .map((t) => t.name)
        .sort();
    expect(await names(ALL)).toEqual([...TOOLS.map((t) => t.name), "list_workspaces"].sort());
    expect(await names(["work_items:read"])).toEqual([
      "find_work_items",
      "get_activity",
      "get_work_item",
      "list_comments",
      "list_labels",
      "list_members",
      "list_workspaces",
    ]);
    expect(await names(["structure:read", "config:read"])).toEqual([
      "list_milestones",
      "list_structure",
      "list_types",
      "list_workspaces",
    ]);
    expect(await names(["work_items:write"])).toEqual([
      "add_comment",
      "archive_work_item",
      "create_label",
      "create_work_item",
      "list_workspaces",
      "remove_relation",
      "restore_work_item",
      "set_relation",
      "update_work_item",
    ]);
    expect(await names(["work_items:delete", "structure:write"])).toEqual([
      "create_milestone",
      "list_workspaces",
      "update_milestone",
    ]);
  });

  it("annotates read tools and the idempotent relations", async () => {
    const { world, mint, rpcJson } = await setup();
    const tools = (await rpcJson(await mint(world.owner, ALL), "tools/list")).result?.tools as {
      name: string;
      annotations: Record<string, boolean>;
      inputSchema: { type: string };
    }[];
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(by.find_work_items?.annotations.readOnlyHint).toBe(true);
    expect(by.create_work_item?.annotations.readOnlyHint).toBe(false);
    expect(by.set_relation?.annotations.idempotentHint).toBe(true);
    expect(by.remove_relation?.annotations.idempotentHint).toBe(true);
    expect(by.find_work_items?.inputSchema.type).toBe("object");
  });

  it("refuses every tool without its claim, hidden or not, with the route's answer", async () => {
    const { world, mint, callTool, hlItem, diItem } = await setup();
    const sample: Record<string, Record<string, unknown>> = {
      list_structure: {},
      list_milestones: {},
      create_milestone: { area: "HL", name: "x" },
      update_milestone: { milestone: "00000000-0000-4000-8000-000000000000", name: "x" },
      list_types: {},
      find_work_items: { text: "x" },
      get_work_item: { item: hlItem.id },
      create_work_item: { area: "HL", title: "x" },
      update_work_item: { item: hlItem.id, title: "y" },
      set_relation: { item: hlItem.id, other: diItem.id, kind: "relates_to" },
      remove_relation: { item: hlItem.id, other: diItem.id },
      archive_work_item: { item: hlItem.id },
      restore_work_item: { item: hlItem.id },
      delete_work_item: { item: hlItem.id },
      list_labels: {},
      create_label: { name: "x" },
      list_comments: { item: hlItem.id },
      add_comment: { item: hlItem.id, body: "x" },
      get_activity: { item: hlItem.id },
      list_members: {},
    };
    expect(Object.keys(sample).sort()).toEqual(TOOLS.map((t) => t.name).sort());
    for (const tool of TOOLS) {
      const claim = needs[tool.name] as ApiClaim;
      const without = ALL.filter((c) => c !== claim);
      const secret = await mint(world.owner, without);
      const result = await callTool(secret, tool.name, sample[tool.name]);
      expect(result.ok, tool.name).toBe(false);
      // Name resolution may meet another route's claim first; one of them must be missing.
      expect((result as { text: string }).text, tool.name).toMatch(/missing_claim/);
    }
    // The work item routes stay untouched by the refusals.
    expect(
      (await world.owner.get(`/workspaces/${world.home}/work-items/${hlItem.id}`)).status,
    ).toBe(200);
  });

  it("names the missing claim", async () => {
    const { world, mint, callTool } = await setup();
    const readOnly = await mint(world.owner, ["work_items:read"]);
    const denied = await callTool(readOnly, "create_work_item", { area: "HL", title: "x" });
    expect(denied).toEqual({
      ok: false,
      text: expect.stringContaining('claim "structure:read"'),
    });
  });

  it("lets a token limited to areas use names of types, statuses and weights", async () => {
    const { world, mint, hl, callTool, mustCall } = await setup();
    const secret = await mint(
      world.owner,
      ["work_items:read", "work_items:write", "structure:read", "config:read"],
      [hl.id],
    );
    const types = await mustCall(secret, "list_types");
    expect(types.types.map((t: { name: string }) => t.name)).toContain("Task");
    const created = await mustCall(secret, "create_work_item", {
      area: "HL",
      title: "By names",
      type: "task",
      status: "todo",
      weight: "medium",
    });
    expect(created.status).toMatchObject({ name: "Todo", group: "unstarted" });
    expect(created.type.name).toBe("Task");
    const found = await mustCall(secret, "find_work_items", { status: "todo" });
    expect(found.items.map((i: { identifier: string }) => i.identifier)).toEqual([
      created.identifier,
    ]);
    const unknown = await callTool(secret, "update_work_item", {
      item: created.identifier,
      status: "Nope",
    });
    expect(unknown.ok).toBe(false);
  });

  it("can't create with work_items:write alone when names need other claims, but ids work", async () => {
    const { world, mint, hl, callTool } = await setup();
    const secret = await mint(world.owner, ["work_items:write"]);
    const byKey = await callTool(secret, "create_work_item", { area: "HL", title: "x" });
    expect(byKey.ok).toBe(false);
    const byId = await callTool(secret, "create_work_item", { area: hl.id, title: "From ids" });
    expect(byId.ok, JSON.stringify(byId)).toBe(true);
  });
});

describe("the tools", () => {
  it("lists areas, sub-areas, projects and types", async () => {
    const { world, mint, mustCall, post } = await setup();
    await post("/projects", { name: "Umzug" });
    const secret = await mint(world.owner, ALL);
    const structure = await mustCall(secret, "list_structure");
    expect(structure.areas.map((a: { key: string }) => a.key)).toEqual(["HL", "DI"]);
    expect(structure.areas[0].subAreas.map((s: { name: string }) => s.name)).toEqual(["Rack"]);
    expect(structure.areas[0].allowedTypes).toContain("Task");
    expect(structure.projects.map((p: { name: string }) => p.name)).toEqual(["Umzug"]);

    const types = await mustCall(secret, "list_types");
    const task = types.types.find((t: { name: string }) => t.name === "Task");
    expect(task.statuses.map((s: { group: string }) => s.group)).toContain("completed");
  });

  it("hides archived structure unless asked", async () => {
    const { world, mint, mustCall, post, hl } = await setup();
    const project = await post<{ id: string }>("/projects", { name: "Alt" });
    await world.owner.patch(`${base(world.home)}/projects/${project.id}`, { archived: true });
    await world.owner.patch(`${base(world.home)}/areas/${hl.id}`, { archived: true });
    const secret = await mint(world.owner, ALL);
    const normal = await mustCall(secret, "list_structure");
    expect(normal.areas.map((a: { key: string }) => a.key)).toEqual(["DI"]);
    expect(normal.projects).toEqual([]);
    const all = await mustCall(secret, "list_structure", { includeArchived: true });
    expect(all.areas.map((a: { key: string }) => a.key).sort()).toEqual(["DI", "HL"]);
    expect(all.projects.map((p: { name: string }) => p.name)).toEqual(["Alt"]);
  });

  it("lists, creates and edits milestones, assigns them and filters by them", async () => {
    const { world, mint, mustCall, callTool } = await setup();
    const secret = await mint(world.owner, ALL);
    const created = await mustCall(secret, "create_milestone", {
      area: "HL",
      name: "1.1",
      targetDate: "2027-02-01",
    });
    expect(created).toMatchObject({
      name: "1.1",
      area: { key: "HL" },
      subArea: null,
      progress: { done: 0, total: 0 },
    });
    await mustCall(secret, "create_milestone", { area: "HL", subArea: "rack", name: "Cabling" });

    const item = await mustCall(secret, "create_work_item", {
      area: "HL",
      title: "x",
      milestone: "1.1",
    });
    expect(item.milestone).toMatchObject({ name: "1.1" });
    const refused = await callTool(secret, "update_work_item", {
      item: item.identifier,
      milestone: "Cabling",
    });
    expect(refused.ok).toBe(false);
    const moved = await mustCall(secret, "update_work_item", {
      item: item.identifier,
      subArea: "Rack",
      milestone: "cabling",
    });
    expect(moved.milestone).toMatchObject({ name: "Cabling" });

    const found = await mustCall(secret, "find_work_items", { milestone: "Cabling" });
    expect(found.items.map((i: { identifier: string }) => i.identifier)).toEqual([item.identifier]);
    const none = await mustCall(secret, "find_work_items", { area: "HL", milestone: "none" });
    expect(none.items.map((i: { identifier: string }) => i.identifier)).not.toContain(
      item.identifier,
    );

    const updated = await mustCall(secret, "update_milestone", {
      milestone: "1.1",
      status: "in_progress",
      targetDate: null,
    });
    expect(updated).toMatchObject({ status: "in_progress", targetDate: null });
    const list = await mustCall(secret, "list_milestones", { area: "HL" });
    expect(list.milestones.map((m: { name: string }) => m.name).sort()).toEqual(["1.1", "Cabling"]);
  });

  it("creates a work item by names and shows it, updates it, labels included", async () => {
    const { world, mint, mustCall, callTool, post } = await setup();
    await post("/projects", { name: "Umzug" });
    await post("/labels", { name: "bug" });
    await post("/labels", { name: "nas" });
    const secret = await mint(world.owner, ALL);

    const created = await mustCall(secret, "create_work_item", {
      area: "hl",
      title: "Replace fan",
      description: "Noisy",
      status: "todo",
      subArea: "rack",
      project: "UMZUG",
      assignee: "Olga",
      priority: "high",
      dueDate: "2026-12-24",
      labels: ["Bug"],
    });
    expect(created).toMatchObject({
      identifier: "HL-2",
      title: "Replace fan",
      status: { name: "Todo", group: "unstarted" },
      subArea: { name: "Rack" },
      project: { name: "Umzug" },
      assignee: { name: "Olga" },
      priority: "high",
      dueDate: "2026-12-24",
      labels: [{ name: "bug" }],
    });

    for (const key of ["description", "parent", "children", "relations"])
      expect(created).not.toHaveProperty(key);
    expect(created.note).toMatch(/get_work_item/);

    const shown = await mustCall(secret, "get_work_item", { item: "hl-2" });
    expect(shown.id).toBe(created.id);
    expect(shown.description).toBe("Noisy");

    const updated = await mustCall(secret, "update_work_item", {
      item: "HL-2",
      status: "Done",
      addLabels: ["nas"],
      removeLabels: ["bug"],
      dueDate: null,
      project: null,
      subArea: null,
      assignee: null,
    });
    expect(updated).toMatchObject({
      status: { name: "Done", group: "completed" },
      dueDate: null,
      project: null,
      subArea: null,
      assignee: null,
      labels: [{ name: "nas" }],
    });
    for (const key of ["description", "parent", "children", "relations"])
      expect(updated).not.toHaveProperty(key);
    expect((await mustCall(secret, "get_work_item", { item: "HL-2" })).description).toBe("Noisy");

    const bad = await callTool(secret, "update_work_item", { item: "HL-2", status: "Nope" });
    expect(bad).toEqual({
      ok: false,
      text: expect.stringMatching(/Unknown status of type Task "Nope"\. Allowed: .*Todo/),
    });
    const unknownLabel = await callTool(secret, "update_work_item", {
      item: "HL-2",
      addLabels: ["never-created"],
    });
    expect(unknownLabel.ok).toBe(false);
    expect((await mustCall(secret, "list_structure")).areas).toBeDefined();
    const labels = await json<unknown[]>(await world.owner.get(`${base(world.home)}/labels`));
    expect(labels).toHaveLength(2);
  });

  it("answers with REST's validation and conflicts", async () => {
    const { world, mint, callTool, hlItem } = await setup();
    const secret = await mint(world.owner, ALL);
    expect(await callTool(secret, "create_work_item", { area: "HL", title: "  " })).toEqual({
      ok: false,
      text: expect.stringMatching(/^invalid_request: title: title must be 1–255/),
    });
    expect(await callTool(secret, "create_work_item", { area: "XX", title: "x" })).toEqual({
      ok: false,
      text: expect.stringMatching(/Unknown area "XX"\. Allowed \(keys\): HL, DI/),
    });
    expect(
      await callTool(secret, "update_work_item", { item: hlItem.id, parent: hlItem.id }),
    ).toEqual({ ok: false, text: expect.stringContaining("self_parent") });
    expect(await callTool(secret, "update_work_item", { item: hlItem.id })).toEqual({
      ok: false,
      text: expect.stringContaining("Nothing to change"),
    });
    expect(await callTool(secret, "get_work_item", { item: "HL-99" })).toEqual({
      ok: false,
      text: expect.stringContaining("not_found"),
    });
    expect(await callTool(secret, "get_work_item", { item: "nonsense" })).toEqual({
      ok: false,
      text: expect.stringContaining("neither a work item identifier"),
    });
    // Arguments the schema doesn't allow never reach a route.
    expect(await callTool(secret, "find_work_items", { limit: 1000 })).toEqual({
      ok: false,
      text: expect.stringContaining("invalid_request: limit"),
    });
  });

  it("finds work items by the filters, with paging", async () => {
    const { world, mint, mustCall, callTool, post, hl, di, hlItem, rack } = await setup();
    const secret = await mint(world.owner, ALL);
    const project = await post<{ id: string }>("/projects", { name: "Umzug" });
    const label = await post<{ id: string }>("/labels", { name: "bug" });
    const make = (areaId: string, title: string, extra: Record<string, unknown> = {}) =>
      post<{ id: string }>("/work-items", { areaId, title, ...extra });
    const urgent = await make(hl.id, "Urgent one", {
      priority: "urgent",
      subAreaId: rack.id,
      projectId: project.id,
      labelIds: [label.id],
      dueDate: "2026-12-20",
      assigneeId: (await world.owner.get("/me").then((r) => json<{ user: { id: string } }>(r))).user
        .id,
    });
    await make(di.id, "Late one", { dueDate: "2027-01-10" });
    await make(di.id, "Second in DI");

    const ids = async (args: Record<string, unknown>) =>
      ((await mustCall(secret, "find_work_items", args)).items as { id: string }[])
        .map((i) => i.id)
        .sort();
    const all = await mustCall(secret, "find_work_items", {});
    expect(all).toMatchObject({ total: 5, hasMore: false, offset: 0 });
    expect(await ids({ area: "HL" })).toEqual([hlItem.id, urgent.id].sort());
    expect(await ids({ text: "Late" })).toHaveLength(1);
    expect(await ids({ priority: "urgent" })).toEqual([urgent.id]);
    expect(await ids({ subArea: "Rack" })).toEqual([urgent.id]);
    expect(await callTool(secret, "find_work_items", { subArea: "Rack", area: "DI" })).toEqual({
      ok: false,
      text: expect.stringContaining('Unknown sub-area "Rack"'),
    });
    expect(await ids({ project: "umzug" })).toEqual([urgent.id]);
    expect(await ids({ label: "BUG" })).toEqual([urgent.id]);
    expect(await ids({ assignee: "me" })).toEqual([urgent.id]);
    expect(await ids({ assignee: "Olga" })).toEqual([urgent.id]);
    expect(await ids({ assignee: "none" })).toHaveLength(4);
    expect(await ids({ type: "task" })).toHaveLength(5);
    // New work items start in the type's default status, not in Todo.
    expect(await ids({ status: "todo" })).toEqual([]);
    expect(await ids({ status: ["todo", "DONE", "Backlog"], type: "Task" })).toHaveLength(5);
    expect(await ids({ statusGroup: "completed" })).toEqual([]);
    expect(await ids({ dueBefore: "2026-12-31" })).toEqual([urgent.id]);
    expect(await ids({ dueAfter: "2026-12-31" })).toHaveLength(1);
    expect(await ids({ dueAfter: "2026-12-20", dueBefore: "2027-01-10" })).toEqual([]);
    expect(await ids({ area: ["HL", "DI"], priority: ["urgent", "none"] })).toHaveLength(5);

    const page = await mustCall(secret, "find_work_items", { limit: 2, offset: 1 });
    expect(page).toMatchObject({ total: 5, offset: 1, hasMore: true });
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).not.toHaveProperty("description");
    expect(page.items[0].identifier).toMatch(/^[A-Z]+-\d+$/);

    const unknown = await callTool(secret, "find_work_items", { project: "Nope" });
    expect(unknown).toEqual({ ok: false, text: expect.stringContaining('Unknown project "Nope"') });
  });

  it("filters by saved view, narrowed by other parameters, and by blocked and parent", async () => {
    const { world, mint, mustCall, post, hl, hlItem, diItem } = await setup();
    const secret = await mint(world.owner, ALL);
    await post("/views", { name: "Dringend", filter: { priorities: ["urgent"] } });
    const urgent = await post<{ id: string }>("/work-items", {
      areaId: hl.id,
      title: "U",
      priority: "urgent",
      parentId: hlItem.id,
    });
    const ids = async (args: Record<string, unknown>) =>
      ((await mustCall(secret, "find_work_items", args)).items as { id: string }[]).map(
        (i) => i.id,
      );
    expect(await ids({ view: "dringend" })).toEqual([urgent.id]);
    expect(await ids({ view: "Dringend", area: "DI" })).toEqual([]);
    expect(await ids({ parent: "HL-1" })).toEqual([urgent.id]);

    await mustCall(secret, "set_relation", { item: "HL-1", other: "DI-1", kind: "blocks" });
    expect(await ids({ blocked: true })).toEqual([diItem.id]);
    expect(await ids({ blocking: true })).toEqual([hlItem.id]);
  });

  it("sets and removes relations, including the passive views", async () => {
    const { world, mint, mustCall, callTool, hlItem, diItem } = await setup();
    const secret = await mint(world.owner, ALL);
    const related = await mustCall(secret, "set_relation", {
      item: "HL-1",
      other: "DI-1",
      kind: "relates_to",
    });
    expect(related.relations).toEqual([
      { kind: "relates_to", item: expect.objectContaining({ identifier: "DI-1" }) },
    ]);

    // HL-1 is blocked by DI-1: stored as DI-1 blocks HL-1, replacing the old relation.
    const blockedBy = await mustCall(secret, "set_relation", {
      item: "HL-1",
      other: "DI-1",
      kind: "blocked_by",
    });
    expect(blockedBy.blocked).toBe(true);
    expect(blockedBy.relations).toEqual([
      { kind: "blocked_by", item: expect.objectContaining({ identifier: "DI-1" }) },
    ]);
    const shown = await mustCall(secret, "get_work_item", { item: "DI-1" });
    expect(shown).toMatchObject({
      blocking: true,
      relations: [{ kind: "blocks", item: { identifier: "HL-1" } }],
    });

    const dup = await mustCall(secret, "set_relation", {
      item: "HL-1",
      other: "DI-1",
      kind: "duplicated_by",
    });
    expect(dup.relations[0].kind).toBe("duplicated_by");

    expect(
      await mustCall(secret, "remove_relation", { item: hlItem.id, other: diItem.id }),
    ).toEqual({ removed: true });
    expect(await callTool(secret, "remove_relation", { item: "HL-1", other: "DI-1" })).toEqual({
      ok: false,
      text: expect.stringContaining("not_found"),
    });
    expect(
      await callTool(secret, "set_relation", { item: "HL-1", other: "HL-1", kind: "blocks" }),
    ).toEqual({ ok: false, text: expect.stringContaining("self_relation") });
  });

  it("counts every internal call against the token's rate limit", async () => {
    const { world, mint, callTool } = await setup({
      tokenRateLimit: { limit: 4, windowMs: 60_000 },
    });
    const secret = await mint(world.owner, ALL);
    // Resolving "HL" needs two reads (active and archived areas) before the work item write.
    const first = await callTool(secret, "create_work_item", { area: "HL", title: "One" });
    expect(first.ok).toBe(true);
    const second = await callTool(secret, "create_work_item", { area: "HL", title: "Two" });
    expect(second).toEqual({
      ok: false,
      text: expect.stringMatching(/^rate_limited: .*retry in \d+ seconds/),
    });
  });
});

describe("area scope", () => {
  it("limits label assignment and parent changes to visible items", async () => {
    const { world, mint, mustCall, callTool, hl, di, hlItem, diItem, post } = await setup();
    await post("/labels", { name: "Shared" });
    const child = await post<{ id: string }>("/work-items", {
      areaId: hl.id,
      title: "Child",
      parentId: diItem.id,
    });
    await post("/work-items", { areaId: di.id, title: "Hidden", parentId: hlItem.id });
    const secret = await mint(
      world.owner,
      ["work_items:read", "work_items:write", "work_items:delete", "structure:read"],
      [hl.id],
    );
    expect(
      await mustCall(secret, "update_work_item", { item: child.id, addLabels: ["Shared"] }),
    ).toMatchObject({ labels: [{ name: "Shared" }] });
    for (const [tool, args, error] of [
      ["create_label", { name: "New" }, "scope_too_narrow"],
      ["update_work_item", { item: diItem.id, addLabels: ["Shared"] }, "not_found"],
      ["update_work_item", { item: child.id, parent: null }, "not_found"],
      ["delete_work_item", { item: hlItem.id }, "children_out_of_scope"],
    ] as const) {
      expect(await callTool(secret, tool, args)).toMatchObject({
        ok: false,
        text: expect.stringContaining(error),
      });
    }
  });

  it("shows and changes nothing outside the token's areas, names and messages included", async () => {
    const { world, mint, mustCall, callTool, hl, di, hlItem, diItem, post } = await setup();
    await post("/labels", { name: "secret-label" });
    const secret = await mint(
      world.owner,
      ["work_items:read", "work_items:write", "structure:read"],
      [hl.id],
    );

    const structure = await mustCall(secret, "list_structure");
    expect(structure.areas.map((a: { key: string }) => a.key)).toEqual(["HL"]);
    expect(JSON.stringify(structure)).not.toContain("Dienste");

    const found = await mustCall(secret, "find_work_items", {});
    expect(found.items.map((i: { id: string }) => i.id)).toEqual([hlItem.id]);
    expect(found.total).toBe(1);
    const filtered = await callTool(secret, "find_work_items", { area: "DI" });
    expect(filtered.ok).toBe(false);
    expect((filtered as { text: string }).text).not.toContain("Dienste");
    expect((filtered as { text: string }).text).toMatch(/Allowed \(keys\): HL$/);
    // An id of an area outside the scope matches nothing, as it would for any unknown id.
    expect(await mustCall(secret, "find_work_items", { area: di.id })).toMatchObject({ total: 0 });

    for (const [tool, args] of [
      ["get_work_item", { item: "DI-1" }],
      ["get_work_item", { item: diItem.id }],
      ["update_work_item", { item: diItem.id, title: "x" }],
      ["create_work_item", { area: "DI", title: "x" }],
      ["create_work_item", { area: di.id, title: "x" }],
      ["update_work_item", { item: "HL-1", area: "DI" }],
      ["update_work_item", { item: "HL-1", parent: "DI-1" }],
      ["set_relation", { item: "HL-1", other: "DI-1", kind: "blocks" }],
      ["set_relation", { item: diItem.id, other: hlItem.id, kind: "blocks" }],
      ["remove_relation", { item: "HL-1", other: "DI-1" }],
    ] as const) {
      const result = await callTool(secret, tool, args);
      expect(result.ok, `${tool} ${JSON.stringify(args)}`).toBe(false);
      expect((result as { text: string }).text).not.toMatch(/Dienste|In Dienste/);
    }
    // Nothing changed.
    const list = await json<{ title: string; areaId: string }[]>(
      await world.owner.get(`${base(world.home)}/work-items?q=In`),
    );
    expect(list.map((i) => i.title).sort()).toEqual(["In Dienste", "In Homelab"]);

    const created = await mustCall(secret, "create_work_item", { area: "HL", title: "Mine" });
    expect(created.area.key).toBe("HL");
  });
});

describe("assignee names", () => {
  it("finds the assignee through the route that reveals neither email nor role", async () => {
    const { world, mint, mustCall, callTool } = await setup();
    const secret = await mint(world.owner, ALL);
    const ok = await mustCall(secret, "create_work_item", {
      area: "HL",
      title: "Assigned",
      assignee: "editor",
    });
    expect(ok.assignee.name).toBe("editor");
    const viewer = await callTool(secret, "create_work_item", {
      area: "HL",
      title: "x",
      assignee: "viewer",
    });
    expect(viewer).toEqual({
      ok: false,
      text: expect.stringMatching(/Unknown assignee "viewer"\. Allowed: .*Olga/),
    });
  });
});

describe("failures", () => {
  it("reads a refused internal call as text, with every code", () => {
    const text = (status: number, body: Record<string, unknown>, retry: string | null = null) =>
      describeFailure(status, retry, body);
    expect(text(403, { error: "missing_claim", claim: "work_items:write" })).toContain(
      '"work_items:write"',
    );
    expect(text(403, { error: "scope_too_narrow" })).toContain("whole workspace");
    expect(text(404, { error: "not_found" })).toBe(
      "not_found: not found or outside the token's scope.",
    );
    expect(text(429, { error: "rate_limited" }, "12")).toContain("retry in 12 seconds");
    expect(
      text(400, { error: "invalid_request", issues: [{ path: ["title"], message: "bad" }] }),
    ).toBe("invalid_request: title: bad");
    expect(text(409, { error: "cycle", message: "A and B are related." })).toBe(
      "cycle: A and B are related.",
    );
  });
});

describe("several workspaces (ADR 0117)", () => {
  async function two() {
    const s = await setup();
    const { world, hl } = s;
    const other = base(world.other);
    const office = await json<{ id: string }>(
      await world.owner.post(`${other}/areas`, { name: "Office", key: "OF" }),
    );
    await world.owner.post(`${other}/work-items`, { areaId: office.id, title: "In Office" });
    const { token } = await json<{ token: string }>(
      await world.owner.post("/account/api-tokens", {
        name: "AI",
        grants: [
          { workspaceId: world.home, claims: ["work_items:read"], areaIds: [hl.id] },
          {
            workspaceId: world.other,
            claims: ["work_items:read", "work_items:write"],
            areaIds: null,
          },
        ],
        expiresInDays: null,
      }),
    );
    return { ...s, token, other, office };
  }
  const titles = (result: ToolResult) => {
    if (!result.ok) throw new Error(result.text);
    return result.data.items.map((i: { title: string }) => i.title);
  };

  it("lists the workspaces and works in the named one", async () => {
    const { world, token, callTool, mustCall } = await two();
    expect(await mustCall(token, "list_workspaces")).toMatchObject({
      workspaces: [
        { name: "Home", claims: ["work_items:read"] },
        { name: "Other", claims: ["work_items:read", "work_items:write"] },
      ],
    });
    expect(titles(await callTool(token, "find_work_items", { workspace: "Home" }))).toEqual([
      "In Homelab",
    ]);
    expect(titles(await callTool(token, "find_work_items", { workspace: world.other }))).toEqual([
      "In Office",
    ]);
    // Claims are those of the workspace named.
    expect(
      await callTool(token, "create_work_item", { workspace: "Home", area: "HL", title: "x" }),
    ).toMatchObject({ ok: false, text: expect.stringContaining("missing_claim") });
  });

  it("never guesses the workspace", async () => {
    const { token, callTool } = await two();
    for (const args of [{}, { workspace: "Nope" }]) {
      const result = await callTool(token, "find_work_items", args);
      expect(result).toMatchObject({ ok: false, text: expect.stringMatching(/Home.*Other/s) });
    }
  });

  it("offers a workspace parameter on every other tool", async () => {
    const { token, rpcJson } = await two();
    const tools = (await rpcJson(token, "tools/list")).result?.tools as unknown as {
      name: string;
      inputSchema: { properties: Record<string, unknown>; required?: string[] };
    }[];
    for (const tool of tools) {
      expect("workspace" in tool.inputSchema.properties, tool.name).toBe(
        tool.name !== "list_workspaces",
      );
      expect(tool.inputSchema.required ?? []).not.toContain("workspace");
    }
  });

  it("can fix the workspace in the address", async () => {
    const { world, token } = await two();
    const rpc = (path: string, name: string, args: Record<string, unknown> = {}) =>
      world.app.request(`/api/v1/mcp/${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
    const text = async (res: Response) => (await json<RpcResult>(res)).result?.content?.[0]?.text;
    expect(await text(await rpc(world.other, "find_work_items"))).toContain("In Office");
    const listed = await text(await rpc(world.other, "list_workspaces"));
    expect(listed).not.toContain(world.home);
    const elsewhere = await text(
      await rpc(world.other, "find_work_items", { workspace: world.home }),
    );
    expect(elsewhere).toContain("only reaches");
    expect(elsewhere).not.toContain("In Homelab");
    for (const path of ["00000000-0000-4000-8000-000000000000", "nope"]) {
      expect((await rpc(path, "list_workspaces")).status).toBe(404);
    }
  });

  it("says when the workspace doesn't allow a claim for tokens", async () => {
    const { world, token, other, office, callTool } = await two();
    await world.owner.put(`${other}/api-tokens/ceiling`, { claims: ["work_items:read"] });
    expect(
      await callTool(token, "create_work_item", {
        workspace: "Other",
        area: office.id,
        title: "x",
      }),
    ).toMatchObject({ ok: false, text: expect.stringContaining("claim_not_allowed") });
  });
});

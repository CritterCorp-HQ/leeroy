/** The MCP tools for comments, activity and members (LR-11), through the real endpoint. */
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

const ALL = [...API_CLAIMS];
/** What an editor may give a token: everything except configuration changes. */
const EDITOR = ALL.filter((claim) => claim !== "config:write");

// biome-ignore lint/suspicious/noExplicitAny: the tests read arbitrary JSON
type ToolResult = { ok: true; data: any } | { ok: false; text: string };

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
  const hlItem = await post<{ id: string }>("/work-items", { areaId: hl.id, title: "In Homelab" });
  const diItem = await post<{ id: string }>("/work-items", { areaId: di.id, title: "In Dienste" });

  async function mint(
    who: TestClient,
    claims: ApiClaim[],
    areaIds: string[] | null = null,
    name = "Home Assistant",
  ) {
    const res = await createToken(who, home, {
      name,
      claims,
      areaIds,
      expiresInDays: null,
    });
    expect(res.status, await res.clone().text()).toBe(201);
    return (await json<{ token: string }>(res)).token;
  }

  const rpc = async (secret: string, method: string, params?: unknown) =>
    json<{
      result?: { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[] };
      error?: { message: string };
    }>(
      await world.app.request("/api/v1/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
      }),
    );
  const callTool = async (
    secret: string,
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolResult> => {
    const body = await rpc(secret, "tools/call", { name, arguments: args });
    if (body.error) throw new Error(`${name}: JSON-RPC error ${body.error.message}`);
    const text = body.result?.content?.[0]?.text ?? "";
    return body.result?.isError ? { ok: false, text } : { ok: true, data: JSON.parse(text) };
  };
  const mustCall = async (secret: string, name: string, args: Record<string, unknown> = {}) => {
    const result = await callTool(secret, name, args);
    if (!result.ok) throw new Error(`${name} failed: ${result.text}`);
    return result.data;
  };
  return { world, home, hl, di, hlItem, diItem, post, mint, rpc, callTool, mustCall };
}

describe("comments", () => {
  it("adds a comment as the token's member, marked as written through the token", async () => {
    const { world, mint, mustCall, home, hlItem } = await setup();
    const secret = await mint(world.editor, EDITOR);
    const created = await mustCall(secret, "add_comment", { item: "HL-1", body: "Found **it**" });
    expect(created).toMatchObject({
      author: 'editor via API token "Home Assistant"',
      body: "Found **it**",
    });
    expect(created.id).toEqual(expect.any(String));
    expect(created.createdAt).toEqual(expect.any(String));
    expect(created.editedAt).toBeUndefined();

    // The same comment through REST: the member, via the token.
    const rest = await json<{ entries: { kind: string; actor: Record<string, unknown> }[] }>(
      await world.viewer.get(`${home}/work-items/${hlItem.id}/timeline`),
    );
    expect(rest.entries[0]).toMatchObject({
      kind: "comment",
      actor: { kind: "member", name: "editor", viaToken: "Home Assistant" },
    });
  });

  it("lists comments oldest first, from the UI and from tokens, with edits", async () => {
    const { world, mint, mustCall, home, hlItem } = await setup();
    const secret = await mint(world.owner, ALL, null, "Bot");
    expect(await mustCall(secret, "list_comments", { item: "HL-1" })).toEqual({ comments: [] });

    const first = await json<{ id: string }>(
      await world.editor.post(`${home}/work-items/${hlItem.id}/comments`, { body: "First" }),
    );
    await mustCall(secret, "add_comment", { item: hlItem.id, body: "Second" });
    await world.owner.post(`${home}/work-items/${hlItem.id}/comments`, { body: "Third" });
    // An edit shows its time (the UI hides the marker for quick edits, the time stays known).
    await world.editor.patch(`${home}/comments/${first.id}`, { body: "First, edited" });

    const { comments } = await mustCall(secret, "list_comments", { item: "HL-1" });
    expect(comments.map((c: { body: string }) => c.body)).toEqual([
      "First, edited",
      "Second",
      "Third",
    ]);
    expect(comments.map((c: { author: string }) => c.author)).toEqual([
      "editor",
      'Olga via API token "Bot"',
      "Olga",
    ]);
    expect(comments[0].editedAt).toEqual(expect.any(String));
    expect(comments[1].editedAt).toBeUndefined();
    expect(comments[0].authorId).toEqual(expect.any(String));
  });

  it("shows system comments with their message key, not a body, and the author's kind", async () => {
    const { world, mint, mustCall, hlItem } = await setup();
    await database.client.query(
      `insert into comments (workspace_id, work_item_id, actor_kind, actor_name, message_key, params)
       values ($1, $2, 'system', 'Leeroy', 'ai.failed', '{"error":"boom"}')`,
      [world.home, hlItem.id],
    );
    const { comments } = await mustCall(await mint(world.owner, ALL), "list_comments", {
      item: "HL-1",
    });
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({
      author: "Leeroy (system)",
      system: { key: "ai.failed", params: { error: "boom" } },
    });
    expect(comments[0].body).toBeUndefined();
  });

  it("follows the pages of a long history to find all comments", async () => {
    const { world, mint, mustCall, hlItem } = await setup();
    // 250 comments and an activity entry: more than one page of 200.
    await database.client.query(
      `insert into comments (workspace_id, work_item_id, actor_kind, actor_name, body, created_at)
       select $1, $2, 'member', 'editor', 'c' || n, now() - make_interval(secs => 1000 - n)
       from generate_series(1, 250) n`,
      [world.home, hlItem.id],
    );
    const { comments } = await mustCall(await mint(world.owner, ALL), "list_comments", {
      item: "HL-1",
    });
    expect(comments).toHaveLength(250);
    expect(comments[0].body).toBe("c1");
    expect(comments[249].body).toBe("c250");
  });

  it("refuses an empty comment with the route's message and a viewer's token", async () => {
    const { world, mint, callTool, hlItem } = await setup();
    const empty = await callTool(await mint(world.owner, ALL), "add_comment", {
      item: hlItem.id,
      body: "   ",
    });
    expect(empty).toEqual({ ok: false, text: expect.stringMatching(/^invalid_request: body/) });
    // A viewer's token can't hold the write claim at all.
    const secret = await mint(world.viewer, ["work_items:read"]);
    expect(await callTool(secret, "add_comment", { item: hlItem.id, body: "x" })).toEqual({
      ok: false,
      text: expect.stringContaining("missing_claim"),
    });
  });

  it("needs work_items:write to add and work_items:read to list, and hides the tool otherwise", async () => {
    const { world, mint, callTool, rpc, hlItem } = await setup();
    const readOnly = await mint(world.owner, ["work_items:read"]);
    const writeOnly = await mint(world.owner, ["work_items:write"]);
    const listed = async (secret: string) =>
      ((await rpc(secret, "tools/list")).result?.tools ?? []).map((t) => t.name);
    expect(await listed(readOnly)).toContain("list_comments");
    expect(await listed(readOnly)).not.toContain("add_comment");
    expect(await listed(writeOnly)).toContain("add_comment");
    expect(await listed(writeOnly)).not.toContain("list_comments");

    expect(await callTool(readOnly, "add_comment", { item: hlItem.id, body: "x" })).toEqual({
      ok: false,
      text: 'missing_claim: the token lacks the claim "work_items:write" this needs.',
    });
    expect(await callTool(writeOnly, "list_comments", { item: hlItem.id })).toEqual({
      ok: false,
      text: 'missing_claim: the token lacks the claim "work_items:read" this needs.',
    });
    // Nothing was written.
    const rest = await json<{ entries: { kind: string }[] }>(
      await world.owner.get(`/workspaces/${world.home}/work-items/${hlItem.id}/timeline`),
    );
    expect(rest.entries.map((e) => e.kind)).toEqual(["created"]);
  });

  it("is not found for a work item outside the token's areas, for reading and writing", async () => {
    const { world, mint, callTool, hl, diItem, hlItem } = await setup();
    await world.owner.post(`/workspaces/${world.home}/work-items/${diItem.id}/comments`, {
      body: "Secret",
    });
    const secret = await mint(world.owner, ALL, [hl.id]);
    for (const [tool, args] of [
      ["list_comments", { item: diItem.id }],
      ["list_comments", { item: "DI-1" }],
      ["add_comment", { item: diItem.id, body: "x" }],
      ["add_comment", { item: "DI-1", body: "x" }],
      ["get_activity", { item: diItem.id }],
    ] as const) {
      const result = await callTool(secret, tool, args);
      expect(result.ok, `${tool} ${JSON.stringify(args)}`).toBe(false);
      expect((result as { text: string }).text).toContain("not_found");
      expect((result as { text: string }).text).not.toMatch(/Secret|Dienste/);
    }
    // Nothing was written, and the item inside works.
    const out = await callTool(secret, "list_comments", { item: hlItem.id });
    expect(out).toEqual({ ok: true, data: { comments: [] } });
    const rest = await json<{ entries: { kind: string }[] }>(
      await world.owner.get(`/workspaces/${world.home}/work-items/${diItem.id}/timeline`),
    );
    expect(rest.entries.filter((e) => e.kind === "comment")).toHaveLength(1);
  });
});

describe("get_activity", () => {
  it("tells who changed what, in order, with comments among them", async () => {
    const { world, home, hl, mint, mustCall, hlItem } = await setup();
    const secret = await mint(world.editor, EDITOR);
    await world.owner.post(`${home}/labels`, { name: "bug" });
    await mustCall(secret, "update_work_item", {
      item: "HL-1",
      title: "Renamed",
      priority: "high",
      status: "In Progress",
      addLabels: ["bug"],
    });
    await mustCall(secret, "add_comment", { item: "HL-1", body: "Working on it" });
    void hl;

    const { entries, nextBefore } = await mustCall(secret, "get_activity", { item: "HL-1" });
    expect(nextBefore).toBeNull();
    const text = entries.map((e: { what?: string; body?: string }) => e.what ?? e.body);
    expect(text[0]).toBe("created the work item");
    expect(text).toEqual(
      expect.arrayContaining([
        'title: "In Homelab" → "Renamed"',
        "priority: none → high",
        expect.stringMatching(/^status: .+ → In Progress$/),
        "labels: +bug",
        "Working on it",
      ]),
    );
    expect(text.at(-1)).toBe("Working on it");
    const change = entries.find((e: { what?: string }) => e.what?.startsWith("priority"));
    expect(change).toMatchObject({
      kind: "change",
      by: 'editor via API token "Home Assistant"',
      at: expect.any(String),
    });
    expect(entries.at(-1)).toMatchObject({ kind: "comment", id: expect.any(String) });
    expect(entries[0].by).toBe("Olga");
    void hlItem;
  });

  it("pages from the newest entries to older ones", async () => {
    const { world, mint, mustCall } = await setup();
    const secret = await mint(world.owner, ALL);
    for (const body of ["one", "two", "three"])
      await mustCall(secret, "add_comment", { item: "HL-1", body });
    // Four entries: created and three comments.
    const first = await mustCall(secret, "get_activity", { item: "HL-1", limit: 2 });
    expect(first.entries.map((e: { body?: string }) => e.body)).toEqual(["two", "three"]);
    expect(first.nextBefore).toEqual(expect.any(String));
    const second = await mustCall(secret, "get_activity", {
      item: "HL-1",
      limit: 2,
      before: first.nextBefore,
    });
    expect(second.entries.map((e: { kind: string }) => e.kind)).toEqual(["created", "comment"]);
    expect(second.nextBefore).toBeNull();
  });

  it("names relations and parents, leaving out work items outside the token's areas", async () => {
    const { world, home, hl, mint, mustCall, hlItem, diItem } = await setup();
    const owner = await mint(world.owner, ALL);
    await mustCall(owner, "set_relation", { item: "HL-1", other: "DI-1", kind: "blocks" });
    const limited = await mint(world.owner, ALL, [hl.id]);
    const { entries } = await mustCall(limited, "get_activity", { item: "HL-1" });
    const relation = entries.find((e: { what?: string }) => e.what?.startsWith("relation"));
    expect(relation.what).toBe("relation added: blocks a work item outside the token's scope");
    expect(JSON.stringify(entries)).not.toMatch(/Dienste|DI-1/);

    const all = await mustCall(owner, "get_activity", { item: "HL-1" });
    expect(all.entries.find((e: { what?: string }) => e.what?.startsWith("relation")).what).toBe(
      'relation added: blocks DI-1 "In Dienste"',
    );
    void home;
    void hlItem;
    void diItem;
  });

  it("marks follow-up changes and deleted comments", async () => {
    const { world, home, mint, mustCall, hlItem } = await setup();
    const label = await json<{ id: string }>(
      await world.owner.post(`${home}/labels`, { name: "x" }),
    );
    await world.owner.patch(`${home}/work-items/${hlItem.id}`, { labelIds: [label.id] });
    await world.owner.delete(`${home}/labels/${label.id}`);
    const comment = await json<{ id: string }>(
      await world.editor.post(`${home}/work-items/${hlItem.id}/comments`, { body: "oops" }),
    );
    // After the first hour a deleted comment leaves an entry (not its content).
    await database.client.exec("update comments set created_at = created_at - interval '2 hours'");
    expect((await world.editor.delete(`${home}/comments/${comment.id}`)).status).toBe(204);

    const { entries } = await mustCall(await mint(world.owner, ALL), "get_activity", {
      item: "HL-1",
    });
    expect(entries.find((e: { followUp?: boolean }) => e.followUp)).toMatchObject({
      what: "labels: -x",
      followUp: true,
    });
    expect(entries.find((e: { kind: string }) => e.kind === "comment_deleted")).toMatchObject({
      what: "deleted their own comment",
      by: "editor",
    });
    expect(JSON.stringify(entries)).not.toContain("oops");
  });

  it("needs work_items:read", async () => {
    const { world, mint, callTool, hlItem } = await setup();
    const secret = await mint(world.owner, ["work_items:write"]);
    expect(await callTool(secret, "get_activity", { item: hlItem.id })).toEqual({
      ok: false,
      text: 'missing_claim: the token lacks the claim "work_items:read" this needs.',
    });
  });
});

describe("members", () => {
  it("lists the members with id and role, without e-mail addresses, for a token", async () => {
    const { world, mint, mustCall } = await setup();
    const { members } = await mustCall(
      await mint(world.owner, ["work_items:read"]),
      "list_members",
    );
    expect(members.map((m: { name: string; role: string }) => [m.name, m.role]).sort()).toEqual([
      ["Olga", "owner"],
      ["editor", "editor"],
      ["viewer", "viewer"],
    ]);
    for (const member of members) {
      expect(Object.keys(member).sort()).toEqual(["id", "name", "role"]);
      expect(member.id).toEqual(expect.any(String));
    }
    expect(JSON.stringify(members)).not.toContain("@");
    expect(JSON.stringify(members)).not.toContain("outsider");
  });

  it("is open to a viewer's token, and hidden and refused without work_items:read", async () => {
    const { world, mint, mustCall, callTool, rpc } = await setup();
    const viewer = await mint(world.viewer, ["work_items:read"]);
    expect((await mustCall(viewer, "list_members")).members).toHaveLength(3);

    const writeOnly = await mint(world.owner, ["work_items:write"]);
    expect(
      ((await rpc(writeOnly, "tools/list")).result?.tools ?? []).map((t) => t.name),
    ).not.toContain("list_members");
    expect(await callTool(writeOnly, "list_members")).toEqual({
      ok: false,
      text: 'missing_claim: the token lacks the claim "work_items:read" this needs.',
    });
  });

  it("shows members of a token limited to areas the same, and no e-mail on the REST route", async () => {
    const { world, home, hl, mint, mustCall } = await setup();
    const limited = await mint(world.owner, ["work_items:read"], [hl.id]);
    expect((await mustCall(limited, "list_members")).members).toHaveLength(3);

    const viaToken = await json<Record<string, unknown>[]>(
      await world.token(limited).get(`${home}/members`),
    );
    expect(viaToken).toHaveLength(3);
    for (const member of viaToken)
      expect(Object.keys(member).sort()).toEqual(["name", "role", "userId"]);

    // The UI keeps the e-mail addresses.
    const viaSession = await json<{ email: string }[]>(await world.owner.get(`${home}/members`));
    expect(viaSession.map((m) => m.email).sort()).toEqual([
      "editor@example.com",
      "owner@example.com",
      "viewer@example.com",
    ]);
  });

  it("matches the ids that assignee takes", async () => {
    const { world, mint, mustCall } = await setup();
    const secret = await mint(world.owner, ALL);
    const { members } = await mustCall(secret, "list_members");
    const editor = members.find((m: { name: string }) => m.name === "editor");
    const updated = await mustCall(secret, "update_work_item", {
      item: "HL-1",
      assignee: editor.id,
    });
    expect(updated.assignee).toMatchObject({ id: editor.id, name: "editor" });
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test/harness.ts";
import { createToken, createWorld, json } from "../test/world.ts";
import { systemActor } from "./actor.ts";
import { recordSystemComment } from "./record.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Item {
  id: string;
  kind: string;
  at: string;
  actor: { kind: string; name: string };
  mine?: boolean;
  edited?: boolean;
  body?: string;
  // biome-ignore lint/suspicious/noExplicitAny: shapes differ per kind
  system?: { key: string; params: Record<string, any> };
  field?: string;
  // biome-ignore lint/suspicious/noExplicitAny: shapes differ per kind
  to?: any;
}

async function setup() {
  const world = await createWorld(database);
  const home = `/workspaces/${world.home}`;
  const hl = await json<{ id: string }>(
    await world.owner.post(`${home}/areas`, { name: "Homelab", key: "HL" }),
  );
  const create = async (title = "Item") =>
    json<{ id: string }>(await world.editor.post(`${home}/work-items`, { areaId: hl.id, title }));
  const item = await create();
  const comment = async (who = world.editor, body = "Looks **good**", target = item) => {
    const res = await who.post(`${home}/work-items/${target.id}/comments`, { body });
    return { res, body: res.status === 201 ? await json<Item>(res.clone()) : null };
  };
  const stream = async (who = world.viewer, target = item) =>
    (await json<{ entries: Item[] }>(await who.get(`${home}/work-items/${target.id}/timeline`)))
      .entries;
  /** Writes happened long ago. */
  const age = (minutes: number) =>
    database.client.exec(
      `update comments set created_at = created_at - interval '${minutes} minutes'`,
    );
  const mint = async (claims: string[], areaIds: string[] | null = null) =>
    world.token(
      (
        await json<{ token: string }>(
          await createToken(world.owner, home, {
            name: "t",
            claims,
            areaIds,
            expiresInDays: null,
          }),
        )
      ).token,
    );
  return { world, home, hl, item, create, comment, stream, age, mint };
}

describe("writing comments", () => {
  it("lets owners and editors comment and everyone read, mixed with the activity", async () => {
    const { world, comment, stream } = await setup();
    expect((await comment(world.editor)).res.status).toBe(201);
    expect((await comment(world.owner, "From the owner")).res.status).toBe(201);
    expect((await comment(world.viewer)).res.status).toBe(403);
    const entries = await stream(world.viewer);
    expect(entries.map((e) => e.kind)).toEqual(["comment", "comment", "created"]);
    expect(entries[1]).toMatchObject({ body: "Looks **good**", actor: { name: "editor" } });
    expect(entries[1]?.mine).toBe(false);
  });

  it("refuses empty, too long and foreign work items", async () => {
    const { world, home, item, comment } = await setup();
    expect((await comment(world.editor, "   ")).res.status).toBe(400);
    expect((await comment(world.editor, "x".repeat(10_001))).res.status).toBe(400);
    expect((await comment(world.editor, "x".repeat(10_000))).res.status).toBe(201);
    const res = await world.outsider.post(`${home}/work-items/${item.id}/comments`, { body: "hi" });
    expect(res.status).toBe(404);
  });

  it("can't be written as a system comment through the API", async () => {
    const { world, home, item, stream } = await setup();
    const res = await world.editor.post(`${home}/work-items/${item.id}/comments`, {
      body: "hi",
      messageKey: "intake.duplicate",
      actorKind: "system",
    });
    expect(res.status).toBe(201);
    const [latest] = await stream();
    expect(latest).toMatchObject({ body: "hi", actor: { kind: "member" } });
    expect(latest).not.toHaveProperty("system");
  });

  it("does not change the updated time of the work item", async () => {
    const { world, item, comment } = await setup();
    const read = async () =>
      (
        await database.client.query<{ updated_at: string }>(
          "select updated_at from work_items where id = $1",
          [item.id],
        )
      ).rows[0]?.updated_at;
    const before = await read();
    await comment(world.editor);
    expect(await read()).toEqual(before);
  });
});

describe("editing", () => {
  it("lets only the author edit and marks late edits", async () => {
    const { world, home, comment, stream } = await setup();
    const { body } = await comment(world.editor);
    const url = `${home}/comments/${body?.id}`;
    expect((await world.owner.patch(url, { body: "mine now" })).status).toBe(403);
    expect((await world.viewer.patch(url, { body: "x" })).status).toBe(403);
    const quick = await json<Item>(await world.editor.patch(url, { body: "Better" }));
    expect(quick).toMatchObject({ body: "Better", edited: false });
    await database.client.exec(
      "update comments set created_at = now() - interval '10 minutes', edited_at = now()",
    );
    expect((await stream()).find((e) => e.kind === "comment")).toMatchObject({ edited: true });
  });
});

describe("deleting", () => {
  it("leaves no trace within the first hour", async () => {
    const { world, home, comment, stream } = await setup();
    const { body } = await comment(world.editor);
    expect((await world.editor.delete(`${home}/comments/${body?.id}`)).status).toBe(204);
    expect((await stream()).map((e) => e.kind)).toEqual(["created"]);
  });

  it("keeps an entry without content after the first hour", async () => {
    const { world, home, comment, stream, age } = await setup();
    const { body } = await comment(world.editor, "secret words");
    await age(90);
    expect((await world.editor.delete(`${home}/comments/${body?.id}`)).status).toBe(204);
    const [latest] = await stream();
    expect(latest).toMatchObject({ kind: "comment_deleted", to: { whose: "own" } });
    expect(JSON.stringify(await stream())).not.toContain("secret words");
    const rows = await database.client.query("select 1 from comments");
    expect(rows.rows).toHaveLength(0);
  });

  it("lets owners delete others' comments without naming the author", async () => {
    const { world, home, comment, stream, age } = await setup();
    const { body } = await comment(world.editor);
    await age(90);
    const url = `${home}/comments/${body?.id}`;
    const other = await comment(world.owner, "owner's");
    expect((await world.viewer.delete(url)).status).toBe(403);
    expect((await world.editor.delete(`${home}/comments/${other.body?.id}`)).status).toBe(403);
    expect((await world.owner.delete(url)).status).toBe(204);
    const latest = (await stream()).find((e) => e.kind === "comment_deleted");
    expect(latest).toMatchObject({
      kind: "comment_deleted",
      actor: { name: "Olga" },
      to: { whose: "other" },
    });
    expect(JSON.stringify(latest)).not.toContain("editor");
  });

  it("needs the delete claim for others' comments through a token", async () => {
    const { world, home, comment, mint, age } = await setup();
    const { body } = await comment(world.editor);
    await age(90);
    const url = `${home}/comments/${body?.id}`;
    const writer = await mint(["work_items:read", "work_items:write"]);
    expect((await writer.delete(url)).status).toBe(403);
    const deleter = await mint(["work_items:read", "work_items:write", "work_items:delete"]);
    expect((await deleter.delete(url)).status).toBe(204);
  });
});

describe("system comments", () => {
  it("are rendered from key and parameters, not editable, owners delete them", async () => {
    const { world, home, item, create, stream, age } = await setup();
    const other = await create("Other one");
    await database.db.transaction(async (tx) => {
      await recordSystemComment(
        tx,
        world.home,
        item.id,
        { ...systemActor(), kind: "ai", name: "KI" },
        "intake.possible_duplicate",
        {
          item: { item: { id: other.id, identifier: "HL-2", title: "Other one" } },
          reason: "Same",
        },
      );
    });
    const [system] = await stream();
    expect(system).toMatchObject({
      kind: "comment",
      actor: { kind: "ai" },
      system: {
        key: "intake.possible_duplicate",
        params: { item: { item: { identifier: "HL-2", deleted: false } }, reason: "Same" },
      },
    });
    const url = `${home}/comments/${system?.id}`;
    expect((await world.owner.patch(url, { body: "x" })).status).toBe(403);
    expect((await world.editor.delete(url)).status).toBe(403);
    await age(90);
    expect((await world.owner.delete(url)).status).toBe(204);
    expect((await stream())[0]).toMatchObject({ kind: "comment_deleted", to: { whose: "system" } });
  });
});

describe("archived areas and scope", () => {
  it("are read-only, except that owners can still delete", async () => {
    const { world, home, hl, item, comment } = await setup();
    const { body } = await comment(world.editor);
    expect((await world.owner.patch(`${home}/areas/${hl.id}`, { archived: true })).status).toBe(
      200,
    );
    expect((await comment(world.editor)).res.status).toBe(409);
    expect((await world.editor.patch(`${home}/comments/${body?.id}`, { body: "x" })).status).toBe(
      409,
    );
    expect((await world.editor.delete(`${home}/comments/${body?.id}`)).status).toBe(409);
    expect((await world.owner.delete(`${home}/comments/${body?.id}`)).status).toBe(204);
    expect(item.id).toBeTruthy();
  });

  it("stay inside an area-limited token's scope", async () => {
    const { world, home, hl, item, comment, mint } = await setup();
    const di = await json<{ id: string }>(
      await world.owner.post(`${home}/areas`, { name: "Dining", key: "DI" }),
    );
    const { body } = await comment(world.editor);
    const elsewhere = await mint(["work_items:read", "work_items:write"], [di.id]);
    expect(
      (await elsewhere.post(`${home}/work-items/${item.id}/comments`, { body: "x" })).status,
    ).toBe(404);
    expect((await elsewhere.patch(`${home}/comments/${body?.id}`, { body: "x" })).status).toBe(404);
    expect((await elsewhere.delete(`${home}/comments/${body?.id}`)).status).toBe(404);
    expect((await elsewhere.get(`${home}/work-items/${item.id}/timeline`)).status).toBe(404);
    const inside = await mint(["work_items:read", "work_items:write"], [hl.id]);
    expect(
      (await inside.post(`${home}/work-items/${item.id}/comments`, { body: "ok" })).status,
    ).toBe(201);
  });
});

describe("conditional GETs for background refresh", () => {
  it.each(["list", "timeline"])("revalidates the %s after authorization", async (resource) => {
    const { world, home, hl, item, create, comment } = await setup();
    const path =
      resource === "list"
        ? `${home}/work-items?areaId=${hl.id}`
        : `${home}/work-items/${item.id}/timeline`;
    const initial = await world.viewer.get(path);
    expect(initial.status).toBe(200);
    expect(initial.headers.get("cache-control")).toBe("private, no-cache");
    const etag = initial.headers.get("etag");
    expect(etag).toBeTruthy();

    const headers = { "If-None-Match": etag ?? "" };
    const unchanged = await world.viewer.get(path, headers);
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.get("etag")).toBe(etag);
    expect(unchanged.headers.get("cache-control")).toBe("private, no-cache");
    expect(await unchanged.text()).toBe("");
    expect((await world.outsider.get(path, headers)).status).toBe(404);

    if (resource === "list") await create("Added elsewhere");
    else await comment();
    const changed = await world.viewer.get(path, headers);
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
  });
});

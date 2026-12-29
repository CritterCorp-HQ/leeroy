/** A token acting under an identity of its own (ADR 0118). */
import { API_CLAIMS } from "@leeroy/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type TestClient } from "../test/harness.ts";
import { createToken, createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]).toString("base64");

interface Entry {
  kind: string;
  field?: string;
  body?: string;
  actor: {
    name: string;
    userId: string;
    identity: { name: string; icon: string | null; image?: string } | null;
  };
}

async function setup() {
  const world = await createWorld(database);
  const home = `/workspaces/${world.home}`;
  const area = await json<{ id: string }>(
    await world.owner.post(`${home}/areas`, { name: "Homelab", key: "HL" }),
  );
  const { id, token } = await json<{ id: string; token: string }>(
    await createToken(world.editor, home, {
      name: "Automation",
      claims: [...API_CLAIMS].filter((c) => c !== "config:write"),
      areaIds: null,
      expiresInDays: null,
    }),
  );
  const client = world.token(token);
  const actAs = (name: string | null, picture: Record<string, unknown> = { kind: "keep" }) =>
    world.editor.put(`/account/api-tokens/${id}/identity`, {
      identity: name === null ? null : { name, picture },
    });
  const create = async (title: string) =>
    (
      await json<{ id: string }>(
        await client.post(`${home}/work-items`, { areaId: area.id, title }),
      )
    ).id;
  const timeline = async (itemId: string, who: TestClient | typeof client = world.owner) =>
    (await json<{ entries: Entry[] }>(await who.get(`${home}/work-items/${itemId}/timeline`)))
      .entries;
  return { world, home, area, id, token, client, actAs, create, timeline };
}

describe("token identities", () => {
  it("shows the identity with the member on comments, activity and the creator", async () => {
    const { world, home, client, actAs, create, timeline } = await setup();
    expect((await actAs("Claude", { kind: "icon", icon: "robot" })).status).toBe(204);
    const item = await create("Backup");
    await client.post(`${home}/work-items/${item}/comments`, { body: "Which disk?" });
    await client.patch(`${home}/work-items/${item}`, { priority: "high" });
    const entries = await timeline(item);
    expect(entries).toHaveLength(3);
    for (const entry of entries) {
      expect(entry.actor).toMatchObject({
        name: "editor",
        identity: { name: "Claude", icon: "robot" },
      });
    }
    const detail = await json(await world.owner.get(`${home}/work-items/${item}`));
    expect(detail.createdByIdentity).toEqual({ name: "Claude", icon: "robot" });
  });

  it("keeps the name of old entries, leaves earlier ones alone and doesn't merge", async () => {
    const { world, home, client, actAs, create, timeline } = await setup();
    const item = await create("Backup");
    const retitle = (title: string) => client.patch(`${home}/work-items/${item}`, { title });
    await retitle("One");
    await actAs("Claude", { kind: "none" });
    await retitle("Two");
    await actAs("Codex", { kind: "none" });
    await retitle("Three");
    await actAs(null);
    await retitle("Four");
    const names = (await timeline(item)).map((e) => e.actor.identity?.name ?? null);
    // Newest first: each change stands for itself, the ones without identity too.
    expect(names).toEqual([null, "Codex", "Claude", null, null]);
    const detail = await json(await world.owner.get(`${home}/work-items/${item}`));
    expect(detail.createdByIdentity).toBeNull();
  });

  it("can't be set or changed by the client", async () => {
    const { world, id, client, home, create, timeline } = await setup();
    const res = await world.app.request(`/api/account/api-tokens/${id}/identity`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer x" },
      body: JSON.stringify({ identity: null }),
    });
    expect(res.status).toBeGreaterThanOrEqual(401);
    const item = await create("x");
    await client.post(`${home}/work-items/${item}/comments`, {
      body: "hi",
      identityName: "Olga",
    });
    expect((await timeline(item)).map((e) => e.actor.identity)).toEqual([null, null]);
    // Only the token's account.
    const other = await world.owner.put(`/account/api-tokens/${id}/identity`, { identity: null });
    expect(other.status).toBe(404);
  });

  it("validates the picture", async () => {
    const { actAs } = await setup();
    expect((await actAs(" ")).status).toBe(400);
    expect((await actAs("x", { kind: "icon", icon: "claude" })).status).toBe(400);
    const text = Buffer.from("<svg/>").toString("base64");
    expect((await actAs("x", { kind: "upload", image: text })).status).toBe(400);
    const big = Buffer.alloc(256 * 1024 + 1);
    Buffer.from(png, "base64").copy(big);
    expect((await actAs("x", { kind: "upload", image: big.toString("base64") })).status).toBe(413);
    expect((await actAs("x", { kind: "upload", image: png })).status).toBe(204);
  });

  it("shows an uploaded picture only where its entries can be seen, also after revoking", async () => {
    const { world, id, home, client, actAs, create, timeline } = await setup();
    await actAs("Claude", { kind: "upload", image: png });
    const get = async (who: TestClient) => (await who.get(`/token-pictures/${id}`)).status;
    // Nothing shows it yet: only the token's account sees it.
    expect(await get(world.editor)).toBe(200);
    expect(await get(world.viewer)).toBe(404);
    const item = await create("x");
    expect(await get(world.viewer)).toBe(200);
    expect(await get(world.outsider)).toBe(404);

    const [entry] = await timeline(item);
    expect(entry?.actor.identity?.image).toMatch(new RegExp(`^/api/token-pictures/${id}\\?v=`));
    // Programs get no picture, like account pictures.
    expect((await timeline(item, client))[0]?.actor.identity).toEqual({
      name: "Claude",
      icon: null,
    });
    expect((await world.app.request(`/api/token-pictures/${id}`)).status).toBe(401);

    // Switching back keeps the picture for the old entries.
    await actAs(null);
    expect((await timeline(item))[0]?.actor.identity?.image).toBeDefined();
    await world.editor.delete(`/account/api-tokens/${id}`);
    expect(await get(world.viewer)).toBe(200);
    expect((await timeline(item))[0]?.actor.identity?.name).toBe("Claude");
    expect(await json(await world.editor.get(`${home}/work-items/${item}`))).toMatchObject({
      createdByIdentity: { name: "Claude" },
    });
  });
});

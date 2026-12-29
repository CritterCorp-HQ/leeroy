import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { aiConnections } from "../db/schema.ts";
import { SecretBox } from "../lib/secret-box.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createToken, createWorld, json } from "../test/world.ts";
import { createAiClient } from "./client.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const SECRET = "test-secret-test-secret-test-secret-00";

interface Call {
  url: string;
  init: RequestInit;
  body: { model: string; messages: { role: string; content: string }[]; response_format: unknown };
}

/** A fake OpenAI-compatible server: records calls, answers with `reply`. */
function fakeAi(reply: () => Response | Promise<Response> = () => answer({ ok: true })) {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input),
      init: init ?? {},
      body: JSON.parse(String(init?.body ?? "{}")),
    });
    return reply();
  };
  return { fetch, calls };
}
const answer = (content: unknown, status = 200) =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), {
    status,
  });

const settings = (extra: Record<string, unknown> = {}) => ({
  baseUrl: "https://ai.example.com/v1/",
  apiKey: "sk-secret-123",
  model: "some-model",
  ...extra,
});

async function setup(reply?: () => Response | Promise<Response>) {
  const fake = fakeAi(reply);
  const world = await createWorld(database, { fetch: fake.fetch });
  const url = `/workspaces/${world.home}/ai`;
  const configure = async (extra: Record<string, unknown> = {}) => {
    const res = await world.owner.put(`${url}/settings`, settings(extra));
    expect(res.status, await res.clone().text()).toBe(200);
    return json<Record<string, unknown>>(res);
  };
  const row = async () =>
    (
      await database.db
        .select()
        .from(aiConnections)
        .where(eq(aiConnections.workspaceId, world.home))
    )[0];
  return { world, url, fake, configure, row };
}

describe("settings", () => {
  it("are for owners only; editors only learn whether AI is available", async () => {
    const { world, url, configure } = await setup();
    expect((await world.owner.get(`${url}/settings`)).status).toBe(200);
    for (const who of [world.editor, world.viewer]) {
      expect((await who.get(`${url}/settings`)).status).toBe(403);
      expect((await who.put(`${url}/settings`, settings())).status).toBe(403);
      expect((await who.delete(`${url}/settings`)).status).toBe(403);
      expect((await who.post(`${url}/test`, {})).status).toBe(403);
    }
    expect((await world.outsider.get(`${url}/settings`)).status).toBe(404);
    expect(await json(await world.editor.get(url))).toEqual({ available: false });
    expect((await world.viewer.get(url)).status).toBe(403);
    await configure();
    expect(await json(await world.editor.get(url))).toEqual({ available: true });
    await configure({ enabled: false });
    expect(await json(await world.editor.get(url))).toEqual({ available: false });
  });

  it("are not reachable with an API token", async () => {
    const { world, url } = await setup();
    const minted = await json<{ token: string }>(
      await createToken(world.owner, `/workspaces/${world.home}`, {
        name: "t",
        claims: ["work_items:read", "work_items:write", "work_items:delete", "structure:read"],
        areaIds: null,
        expiresInDays: null,
      }),
    );
    const client = world.token(minted.token);
    expect((await client.get(`${url}/settings`)).status).toBe(403);
    expect((await client.put(`${url}/settings`, settings())).status).toBe(403);
  });

  it("never return the key and store it encrypted", async () => {
    const { world, url, configure, row } = await setup();
    const saved = await configure();
    expect(saved).toMatchObject({
      configured: true,
      baseUrl: "https://ai.example.com/v1",
      hasApiKey: true,
      model: "some-model",
      enabled: true,
      language: "de",
      lastError: null,
    });
    const read = await (await world.owner.get(`${url}/settings`)).text();
    expect(read).not.toContain("sk-secret-123");
    expect(JSON.stringify(saved)).not.toContain("sk-secret-123");
    const stored = await row();
    expect(stored?.apiKeyCipher).not.toContain("sk-secret-123");
    expect(new SecretBox(SECRET).open(stored?.apiKeyCipher ?? "")).toBe("sk-secret-123");
  });

  it("keep the key when left out and remove it with null or empty", async () => {
    const { world, url, row } = await setup();
    await world.owner.put(`${url}/settings`, settings());
    const { apiKey: _, ...withoutKey } = settings({ model: "other-model" });
    const kept = await json<{ hasApiKey: boolean; model: string }>(
      await world.owner.put(`${url}/settings`, withoutKey),
    );
    expect(kept).toMatchObject({ hasApiKey: true, model: "other-model" });
    expect((await row())?.apiKeyCipher).not.toBeNull();
    const removed = await json<{ hasApiKey: boolean }>(
      await world.owner.put(`${url}/settings`, settings({ apiKey: null })),
    );
    expect(removed.hasApiKey).toBe(false);
    await world.owner.put(`${url}/settings`, settings());
    const emptied = await json<{ hasApiKey: boolean }>(
      await world.owner.put(`${url}/settings`, settings({ apiKey: "" })),
    );
    expect(emptied.hasApiKey).toBe(false);
  });

  it("validate every field", async () => {
    const { world, url } = await setup();
    const bad = async (extra: Record<string, unknown>) =>
      (await world.owner.put(`${url}/settings`, settings(extra))).status;
    expect(await bad({ baseUrl: "ftp://x" })).toBe(400);
    expect(await bad({ baseUrl: "https://u:p@x.example/v1" })).toBe(400);
    expect(await bad({ baseUrl: "https://x.example/v1?key=1" })).toBe(400);
    expect(await bad({ baseUrl: "http://localhost:11434/v1" })).toBe(200);
    expect(await bad({ baseUrl: "http://192.168.0.7:8080" })).toBe(200);
    expect(await bad({ model: "" })).toBe(400);
    expect(await bad({ model: "m".repeat(201) })).toBe(400);
    expect(await bad({ apiKey: "k".repeat(501) })).toBe(400);
    expect(await bad({ hints: "h".repeat(1001) })).toBe(400);
    expect(await bad({ language: "fr" })).toBe(400);
    expect(await bad({ language: "en", hints: "x" })).toBe(200);
  });

  it("can be removed (disconnect)", async () => {
    const { world, url, configure, row } = await setup();
    await configure();
    expect((await world.owner.delete(`${url}/settings`)).status).toBe(204);
    expect(await row()).toBeUndefined();
    expect(await json(await world.owner.get(`${url}/settings`))).toEqual({ configured: false });
  });
});

describe("test connection", () => {
  it("asks for {ok: true} at the OpenAI-compatible endpoint with the key", async () => {
    const { world, url, fake, configure } = await setup();
    await configure();
    const res = await world.owner.post(`${url}/test`, {});
    expect(await json(res)).toEqual({ ok: true });
    const [call] = fake.calls;
    expect(call?.url).toBe("https://ai.example.com/v1/chat/completions");
    expect(call?.init.method).toBe("POST");
    expect(new Headers(call?.init.headers).get("authorization")).toBe("Bearer sk-secret-123");
    expect(call?.init.redirect).toBe("error");
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    expect(call?.body).toMatchObject({
      model: "some-model",
      response_format: { type: "json_object" },
    });
    expect(call?.body.messages[0]?.content).toContain('{"ok": true}');
  });

  it("sends no Authorization header without a key", async () => {
    const { world, url, fake, configure } = await setup();
    await configure({ apiKey: null });
    await world.owner.post(`${url}/test`, {});
    expect(new Headers(fake.calls[0]?.init.headers).has("authorization")).toBe(false);
  });

  it("stores a failure as lastError, readable and capped, and clears it on success", async () => {
    let fail = true;
    const { world, url, configure } = await setup(() =>
      fail
        ? new Response(JSON.stringify({ error: { message: "x".repeat(500) } }), { status: 401 })
        : answer({ ok: true }),
    );
    await configure();
    const failed = await json<{ ok: boolean; error: { kind: string; message: string } }>(
      await world.owner.post(`${url}/test`, {}),
    );
    expect(failed.ok).toBe(false);
    expect(failed.error.kind).toBe("http");
    expect(failed.error.message).toContain("401");
    expect(failed.error.message.length).toBeLessThanOrEqual(200);
    const read = await json<{ lastError: string; lastErrorAt: string }>(
      await world.owner.get(`${url}/settings`),
    );
    expect(read.lastError).toBe(failed.error.message);
    expect(read.lastErrorAt).toBeTruthy();
    fail = false;
    await world.owner.post(`${url}/test`, {});
    expect(await json(await world.owner.get(`${url}/settings`))).toMatchObject({
      lastError: null,
      lastErrorAt: null,
    });
  });

  it("clears the error when the settings change", async () => {
    const { world, url, configure } = await setup(() => new Response("boom", { status: 500 }));
    await configure();
    await world.owner.post(`${url}/test`, {});
    expect(await json(await world.owner.get(`${url}/settings`))).toMatchObject({
      lastError: expect.any(String),
    });
    await configure({ model: "another" });
    expect(await json(await world.owner.get(`${url}/settings`))).toMatchObject({ lastError: null });
  });

  it("fails without a connection", async () => {
    const { world, url } = await setup();
    const res = await json<{ ok: boolean; error: { kind: string } }>(
      await world.owner.post(`${url}/test`, {}),
    );
    expect(res).toMatchObject({ ok: false, error: { kind: "not_configured" } });
  });
});

describe("the client for features", () => {
  async function client(fetch: typeof globalThis.fetch, secret = SECRET) {
    const world = await createWorld(database);
    await world.owner.put(`/workspaces/${world.home}/ai/settings`, settings());
    return {
      world,
      ai: createAiClient({ db: database.db, secrets: new SecretBox(secret), fetch }),
    };
  }

  it("returns the JSON object and appends hints and language to the system prompt", async () => {
    const fake = fakeAi(() => answer({ priority: "high" }));
    const { world, ai } = await client(fake.fetch);
    await world.owner.put(`/workspaces/${world.home}/ai/settings`, {
      ...settings(),
      hints: "Heizung ist immer hoch.",
      language: "en",
    });
    const result = await ai.complete(world.home, [
      { role: "system", content: "Classify." },
      { role: "user", content: "It is cold" },
    ]);
    expect(result).toEqual({ ok: true, data: { priority: "high" } });
    const system = fake.calls[0]?.body.messages[0]?.content ?? "";
    expect(system.startsWith("Classify.")).toBe(true);
    expect(system).toContain("Heizung ist immer hoch.");
    expect(system).toContain("English");
    // A call can name another language than the workspace's.
    await ai.complete(world.home, [{ role: "user", content: "x" }], { language: "de" });
    expect(fake.calls[1]?.body.messages[0]?.content).toContain("German");
  });

  it("refuses a disabled connection without calling", async () => {
    const fake = fakeAi();
    const { world, ai } = await client(fake.fetch);
    await world.owner.put(`/workspaces/${world.home}/ai/settings`, settings({ enabled: false }));
    const result = await ai.complete(world.home, [{ role: "user", content: "x" }]);
    expect(result).toMatchObject({ ok: false, failure: { kind: "disabled" } });
    expect(fake.calls).toHaveLength(0);
  });

  it("types an answer of the wrong shape as a failure", async () => {
    for (const content of ["not json", "[1,2]", "3", "null"]) {
      const fake = fakeAi(
        () => new Response(JSON.stringify({ choices: [{ message: { content } }] })),
      );
      const { world, ai } = await client(fake.fetch);
      expect(await ai.complete(world.home, [{ role: "user", content: "x" }])).toMatchObject({
        ok: false,
        failure: { kind: "invalid_response" },
      });
      await database.reset();
    }
  });

  it("refuses a redirect instead of sending the key elsewhere", async () => {
    const { world, ai } = await client(async () => {
      throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
    });
    const result = await ai.complete(world.home, [{ role: "user", content: "x" }]);
    expect(result).toMatchObject({ ok: false, failure: { kind: "network" } });
    expect(JSON.stringify(result)).toContain("redirect");
  });

  it("times out", async () => {
    const { world, ai } = await client(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const result = await ai.complete(world.home, [{ role: "user", content: "x" }], {
      timeoutMs: 20,
    });
    expect(result).toMatchObject({ ok: false, failure: { kind: "timeout" } });
  });

  it("asks to enter the key again when APP_SECRET changed", async () => {
    const fake = fakeAi();
    const { world, ai } = await client(fake.fetch, "another-secret-another-secret-0000");
    const result = await ai.complete(world.home, [{ role: "user", content: "x" }]);
    expect(result).toMatchObject({ ok: false, failure: { kind: "key_unreadable" } });
    expect(JSON.stringify(result)).toContain("again");
    expect(fake.calls).toHaveLength(0);
  });

  it("makes at most two calls at a time", async () => {
    let running = 0;
    let peak = 0;
    const { world, ai } = await client(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 20));
      running -= 1;
      return answer({ ok: true });
    });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => ai.complete(world.home, [{ role: "user", content: "x" }])),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(peak).toBe(2);
  });
});

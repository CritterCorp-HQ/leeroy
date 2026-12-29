import { API_CLAIMS, type ApiClaim } from "@leeroy/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { apiOperations, SUMMARIES } from "../openapi.ts";
import { APP_URL, createTestDatabase, type TestClient } from "../test/harness.ts";
import { createToken, createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;
const ALL = [...API_CLAIMS];

interface Created {
  userId: string;
  id: string;
  token: string;
}

async function setup(options?: Parameters<typeof createWorld>[1]) {
  const world = await createWorld(database, options);
  const home = base(world.home);
  const area = async (name: string, key: string) =>
    json<{ id: string }>(await world.owner.post(`${home}/areas`, { name, key }));
  const hl = await area("Homelab", "HL");
  const di = await area("Dienste", "DI");
  const item = async (areaId: string, title: string, extra: Record<string, unknown> = {}) => {
    const res = await world.owner.post(`${home}/work-items`, { areaId, title, ...extra });
    expect(res.status, await res.clone().text()).toBe(201);
    return json<{ id: string }>(res);
  };
  const hlItem = await item(hl.id, "In Homelab");
  const diItem = await item(di.id, "In Dienste");

  async function mint(
    who: TestClient,
    claims: ApiClaim[],
    areaIds: string[] | null = null,
    extra: Record<string, unknown> = {},
  ) {
    const res = await createToken(who, home, {
      name: "Automation",
      claims,
      areaIds,
      expiresInDays: null,
      ...extra,
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const { id, token } = await json<Created>(res);
    const me = await json<{ user: { id: string } }>(await who.get("/me"));
    return { id, token, userId: me.user.id };
  }
  const tokenFor = async (...args: Parameters<typeof mint>) =>
    world.token((await mint(...args)).token);

  return { world, home, hl, di, hlItem, diItem, item, mint, tokenFor };
}

interface Listed {
  id: string;
  name: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lifetimeDays: number | null;
  lastUsedAt: string | null;
  grants: {
    workspaceId: string;
    workspaceName: string;
    claims: string[];
    areaIds: string[] | null;
    limited: string[];
  }[];
}
const mine = async (who: TestClient) => json<Listed[]>(await who.get("/account/api-tokens"));

describe("managing tokens", () => {
  it("shows the secret once and stores only a hash", async () => {
    const { world, mint } = await setup();
    const created = await mint(world.editor, ["work_items:read"]);
    expect(created.token).toMatch(/^lrt_[A-Za-z0-9_-]{43}$/);

    const list = await mine(world.editor);
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(created.token);
    expect(list[0]).toMatchObject({
      name: "Automation",
      lastUsedAt: null,
      revokedAt: null,
      grants: [{ workspaceName: "Home", claims: ["work_items:read"], areaIds: null, limited: [] }],
    });

    const stored = await database.client.query<{ token_hash: string; prefix: string }>(
      "select token_hash, prefix from api_tokens",
    );
    expect(stored.rows[0]?.token_hash).not.toContain(created.token);
    expect(created.token.startsWith(stored.rows[0]?.prefix ?? "?")).toBe(true);
  });

  it("shows and revokes only the account's own tokens, owners' too", async () => {
    const { world, home, mint } = await setup();
    const own = await mint(world.editor, ["work_items:read"]);
    await mint(world.viewer, ["work_items:read"]);
    for (const who of [world.editor, world.viewer]) expect(await mine(who)).toHaveLength(1);
    expect(await mine(world.owner)).toEqual([]);
    for (const who of [world.owner, world.viewer]) {
      expect((await who.delete(`/account/api-tokens/${own.id}`)).status).toBe(404);
      expect(
        (await who.post(`/account/api-tokens/${own.id}/renew`, { expiresInDays: 1 })).status,
      ).toBe(404);
      expect(
        (
          await who.put(`/account/api-tokens/${own.id}/grants/${home.split("/")[2]}`, {
            claims: ["work_items:read"],
            areaIds: null,
          })
        ).status,
      ).toBe(404);
    }
    const client = world.token(own.token);
    expect((await client.get(`${home}/work-items?q=x`)).status).toBe(200);
    expect((await world.editor.delete(`/account/api-tokens/${own.id}`)).status).toBe(204);
    expect((await client.get(`${home}/work-items?q=x`)).status).toBe(401);
    // Revoking is final.
    expect((await world.editor.delete(`/account/api-tokens/${own.id}`)).status).toBe(404);
    expect(
      (await world.editor.post(`/account/api-tokens/${own.id}/renew`, { expiresInDays: 1 })).status,
    ).toBe(404);
  });

  it("renews the secret, also after expiry, keeping name and grants", async () => {
    const { world, home, hl, mint } = await setup();
    const old = await mint(world.editor, ["work_items:read"], [hl.id], { expiresInDays: 30 });
    await database.client.query("update api_tokens set expires_at = now() - interval '1 second'");
    const before = await mine(world.editor);
    const renewed = await json<{ token: string }>(
      await world.editor.post(`/account/api-tokens/${old.id}/renew`, { expiresInDays: 90 }),
    );
    const get = (secret: string) => world.token(secret).get(`${home}/work-items?q=x`);
    expect((await get(old.token)).status).toBe(401);
    expect((await get(renewed.token)).status).toBe(200);
    const [after] = await mine(world.editor);
    expect(after).toMatchObject({ id: old.id, name: "Automation", lifetimeDays: 90 });
    expect(after?.grants).toEqual([{ ...before[0]?.grants[0], lastUsedAt: expect.any(String) }]);
    expect(new Date(after?.expiresAt ?? 0).getTime()).toBeGreaterThan(Date.now());

    // The old secret stops at once, also while it was still valid.
    const again = await json<{ token: string }>(
      await world.editor.post(`/account/api-tokens/${old.id}/renew`, { expiresInDays: null }),
    );
    expect((await get(renewed.token)).status).toBe(401);
    expect((await get(again.token)).status).toBe(200);
  });

  it("never gives a token more than its member's role", async () => {
    const { world, home } = await setup();
    const tooMuch = (who: TestClient, claims: ApiClaim[]) =>
      createToken(who, home, { name: "x", claims, areaIds: null, expiresInDays: null });
    expect((await tooMuch(world.viewer, ["work_items:write"])).status).toBe(403);
    expect((await tooMuch(world.viewer, ["config:read", "structure:read"])).status).toBe(201);
    expect((await tooMuch(world.editor, ["config:write"])).status).toBe(403);
    expect((await tooMuch(world.editor, ["work_items:delete"])).status).toBe(201);
    expect((await tooMuch(world.owner, ["config:write"])).status).toBe(201);
  });

  it("validates the request and the areas", async () => {
    const { world, home, hl } = await setup();
    const workspaceId = home.split("/")[2];
    const post = (grant: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      world.owner.post("/account/api-tokens", {
        name: "x",
        grants: [{ workspaceId, claims: ["work_items:read"], areaIds: null, ...grant }],
        expiresInDays: null,
        ...extra,
      });
    expect((await post({}, { name: " " })).status).toBe(400);
    expect((await post({ claims: [] })).status).toBe(400);
    expect((await post({ claims: ["everything"] })).status).toBe(400);
    expect((await post({ areaIds: [] })).status).toBe(400);
    expect((await post({}, { expiresInDays: 0 })).status).toBe(400);
    expect((await post({}, { grants: [] })).status).toBe(400);
    const grant = { workspaceId, claims: ["work_items:read"], areaIds: null };
    expect((await post({}, { grants: [grant, grant] })).status).toBe(400);
    expect((await post({ areaIds: ["00000000-0000-4000-8000-000000000000"] })).status).toBe(400);
    expect((await post({ areaIds: [hl.id] })).status).toBe(201);
    // An area of one workspace can't be put into the grant of another.
    expect((await post({ workspaceId: world.other, areaIds: [hl.id] })).status).toBe(400);
    // A workspace the account doesn't belong to is like one that doesn't exist.
    expect(
      (
        await world.outsider.post("/account/api-tokens", {
          name: "x",
          grants: [grant],
          expiresInDays: null,
        })
      ).status,
    ).toBe(404);
  });

  it("can't be used to manage tokens or reach other workspace routes", async () => {
    const { world, home, tokenFor, mint } = await setup();
    const other = await mint(world.owner, ALL);
    const client = await tokenFor(world.owner, ALL);
    const workspaceId = home.split("/")[2];
    expect((await client.get(`${home}/api-tokens`)).status).toBe(403);
    expect((await client.put(`${home}/api-tokens/ceiling`, { claims: ALL })).status).toBe(403);
    expect((await client.delete(`${home}/api-tokens/${other.id}`)).status).toBe(403);
    // The account's token routes take a session cookie only.
    expect((await client.get("/account/api-tokens")).status).toBe(404);
    for (const [method, path] of [
      ["GET", "/api/account/api-tokens"],
      ["POST", "/api/account/api-tokens"],
      ["PUT", `/api/account/api-tokens/${other.id}/grants/${workspaceId}`],
      ["POST", `/api/account/api-tokens/${other.id}/renew`],
      ["DELETE", `/api/account/api-tokens/${other.id}`],
    ] as const) {
      const res = await world.app.request(path, {
        method,
        headers: {
          authorization: `Bearer ${other.token}`,
          "content-type": "application/json",
          origin: APP_URL,
        },
        ...(method !== "GET" && { body: "{}" }),
      });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    // Listing the members is open to tokens (work_items:read); managing them is not.
    expect((await client.get(`${home}/members`)).status).toBe(200);
    expect(
      (await client.delete(`${home}/members/00000000-0000-4000-8000-000000000001`)).status,
    ).toBe(403);
    expect((await client.get(`${home}/invitations`)).status).toBe(403);
    expect((await client.get(home)).status).toBe(403);
    expect((await client.post("/workspaces", { name: "New" })).status).toBe(401);
  });
});

describe("authenticating a token", () => {
  it("answers 401 for anything that is not a live token", async () => {
    const { world, home, mint } = await setup();
    const created = await mint(world.editor, ["work_items:read"], null, { expiresInDays: 1 });
    const get = (secret: string) => world.token(secret).get(`${home}/work-items?q=x`);
    expect((await get(created.token)).status).toBe(200);
    expect((await get(`lrt_${"a".repeat(43)}`)).status).toBe(401);
    expect((await get("not-a-token")).status).toBe(401);

    await database.client.query("update api_tokens set expires_at = now() - interval '1 second'");
    expect((await get(created.token)).status).toBe(401);
  });

  it("loses everything when the member is removed from the workspace or disabled", async () => {
    const { world, home, mint } = await setup();
    const editor = await mint(world.editor, ["work_items:read"]);
    const viewer = await mint(world.viewer, ["work_items:read"]);
    const get = (secret: string) => world.token(secret).get(`${home}/work-items?q=x`);
    expect((await get(editor.token)).status).toBe(200);

    const users = await database.client.query<{ id: string; email: string }>(
      "select id, email from users",
    );
    const id = (email: string) => users.rows.find((u) => u.email === email)?.id as string;
    await database.client.query("delete from workspace_members where user_id = $1", [
      id("editor@example.com"),
    ]);
    // The token stays, but reaches nothing (ADR 0117).
    expect((await get(editor.token)).status).toBe(404);
    expect(await json(await world.token(editor.token).get("/workspaces"))).toEqual([]);

    await database.client.query("update users set disabled_at = now() where id = $1", [
      id("viewer@example.com"),
    ]);
    expect((await get(viewer.token)).status).toBe(401);
  });

  it("follows the member's role when it changes", async () => {
    const { world, home, hl, mint } = await setup();
    const created = await mint(world.editor, ["work_items:write"]);
    const client = world.token(created.token);
    const create = () =>
      client.post(`${home}/work-items`, { areaId: hl.id, title: "From a token" });
    expect((await create()).status).toBe(201);
    await database.client.query(
      "update workspace_members set role = 'viewer' where user_id = (select id from users where email = 'editor@example.com')",
    );
    expect((await create()).status).toBe(403);
  });

  it("notes the last use", async () => {
    const { world, home, mint } = await setup();
    const created = await mint(world.editor, ["work_items:read"]);
    await world.token(created.token).get(`${home}/work-items?q=x`);
    const [row] = await mine(world.editor);
    expect(row?.lastUsedAt).not.toBeNull();
  });

  it("only reaches the workspaces it has a grant for", async () => {
    const { world, mint } = await setup();
    const created = await mint(world.owner, ALL);
    const res = await world.token(created.token).get(`${base(world.other)}/areas`);
    expect(res.status).toBe(404);
  });

  it("is accepted only under /api/v1", async () => {
    const { world, home, mint } = await setup();
    const created = await mint(world.owner, ALL);
    const res = await world.app.request(`/api${home}/areas`, {
      headers: { authorization: `Bearer ${created.token}` },
    });
    expect(res.status).toBe(401);
  });

  it("ignores a session cookie sent along, and a bad token never falls back to it", async () => {
    const { world, home } = await setup();
    const res = await world.owner.request("GET", `${home}/areas`);
    expect(res.status).toBe(200);
    // The same client (with its cookie) but a bad bearer on /api/v1.
    const cookieRes = await world.app.request(`/api/v1${home}/areas`, {
      headers: { authorization: `Bearer lrt_${"a".repeat(43)}`, cookie: "x=y" },
    });
    expect(cookieRes.status).toBe(401);
  });

  it("is exempt from the CSRF check (no Origin needed) but a session is not", async () => {
    const { world, home, hl, mint } = await setup();
    const created = await mint(world.editor, ["work_items:write"]);
    const body = JSON.stringify({ areaId: hl.id, title: "x" });
    const post = (headers: Record<string, string>) =>
      world.app.request(`/api/v1${home}/work-items`, {
        method: "POST",
        body,
        headers: { "content-type": "application/json", ...headers },
      });
    expect((await post({ authorization: `Bearer ${created.token}` })).status).toBe(201);
    // A foreign page can't send this header without a preflight, but even if one did, only /api/v1.
    expect(
      (await post({ authorization: `Bearer ${created.token}`, origin: "https://evil.example" }))
        .status,
    ).toBe(201);
    const noToken = await post({ origin: "https://evil.example" });
    expect(noToken.status).toBe(403);
  });

  it("never answers an unreadable bearer header with the session cookie (LR-30)", async () => {
    const { world, home, hl } = await setup();
    const signIn = await world.app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "owner@example.com", password: "correct horse battery" }),
    });
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const send = (method: string, headers: Record<string, string>) =>
      world.app.request(`/api/v1${home}/${method === "GET" ? "areas" : "work-items"}`, {
        method,
        ...(method === "POST" && { body: JSON.stringify({ areaId: hl.id, title: "x" }) }),
        headers: { "content-type": "application/json", cookie, ...headers },
      });
    // The cookie itself works here, so the refusals below are about the header.
    expect((await send("GET", {})).status).toBe(200);
    for (const authorization of ["Bearer a b", "Bearer", "bearer  x y"]) {
      expect((await send("GET", { authorization })).status, authorization).toBe(401);
      const foreign = await send("POST", { authorization, origin: "https://evil.example" });
      expect(foreign.status, authorization).toBe(403);
    }
  });

  it("has its own rate limit", async () => {
    const { world, home, mint } = await setup({ tokenRateLimit: { limit: 2, windowMs: 60_000 } });
    const a = world.token((await mint(world.editor, ["work_items:read"])).token);
    const b = world.token((await mint(world.viewer, ["work_items:read"])).token);
    const get = (client: typeof a) => client.get(`${home}/work-items?q=x`);
    expect((await get(a)).status).toBe(200);
    expect((await get(a)).status).toBe(200);
    const limited = await get(a);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    // Per token, and the UI is not affected.
    expect((await get(b)).status).toBe(200);
    expect((await world.editor.get(`${home}/areas`)).status).toBe(200);
  });
});

describe("claims", () => {
  it("lets a read-only token read and nothing else", async () => {
    const { world, home, hl, hlItem, tokenFor } = await setup();
    const client = await tokenFor(world.owner, ["work_items:read", "structure:read"]);
    expect((await client.get(`${home}/areas`)).status).toBe(200);
    expect((await client.get(`${home}/work-items/${hlItem.id}`)).status).toBe(200);
    expect((await client.get(`${home}/projects`)).status).toBe(200);

    const denied = await client.post(`${home}/work-items`, { areaId: hl.id, title: "x" });
    expect(denied.status).toBe(403);
    expect(await json(denied)).toEqual({ error: "missing_claim", claim: "work_items:write" });
    expect((await client.patch(`${home}/work-items/${hlItem.id}`, { title: "y" })).status).toBe(
      403,
    );
    expect((await client.delete(`${home}/work-items/${hlItem.id}`)).status).toBe(403);
    expect((await client.get(`${home}/work-item-types`)).status).toBe(403);
    expect((await client.post(`${home}/areas`, { name: "N", key: "NN" })).status).toBe(403);
  });

  it("separates write from delete, and structure from work items", async () => {
    const { world, home, hl, hlItem, tokenFor } = await setup();
    const writer = await tokenFor(world.owner, ["work_items:write"]);
    expect((await writer.post(`${home}/work-items`, { areaId: hl.id, title: "x" })).status).toBe(
      201,
    );
    expect((await writer.delete(`${home}/work-items/${hlItem.id}`)).status).toBe(403);
    expect((await writer.get(`${home}/work-items/${hlItem.id}`)).status).toBe(403);

    const deleter = await tokenFor(world.owner, ["work_items:delete"]);
    expect((await deleter.delete(`${home}/work-items/${hlItem.id}`)).status).toBe(204);
  });

  it("lets a token for the whole workspace manage config, and an area-limited one only read it", async () => {
    const { world, home, hl, tokenFor } = await setup();
    const whole = await tokenFor(world.owner, ["config:read", "config:write"]);
    expect((await whole.get(`${home}/work-item-types`)).status).toBe(200);
    expect((await whole.get(`${home}/weight-scales`)).status).toBe(200);
    expect(
      (await whole.post(`${home}/weight-scales`, { name: "T-shirt", steps: [{ name: "S" }] }))
        .status,
    ).not.toBe(403);

    const limited = await tokenFor(world.owner, ["config:read", "config:write"], [hl.id]);
    expect((await limited.get(`${home}/work-item-types`)).status).toBe(200);
    expect((await limited.get(`${home}/weight-scales`)).status).toBe(200);
    const types = await json<{ id: string }[]>(await world.owner.get(`${home}/work-item-types`));
    const typeId = types[0]?.id as string;
    expect((await limited.get(`${home}/work-item-types/${typeId}`)).status).toBe(200);
    for (const res of [
      await limited.get(`${home}/work-item-types/${typeId}/usage`),
      await limited.post(`${home}/weight-scales`, { name: "T-shirt", steps: [{ name: "S" }] }),
      await limited.post(`${home}/work-item-types`, {
        name: "Epic",
        icon: "IconStack2",
        color: "blue",
      }),
      await limited.patch(`${home}/work-item-types/${typeId}`, { name: "Renamed" }),
    ]) {
      expect(res.status).toBe(403);
      expect(await json(res)).toEqual({ error: "scope_too_narrow" });
    }
  });

  it("shows an area-limited token only the types of its areas, counted in its areas", async () => {
    const { world, home, hl, di, item, tokenFor } = await setup();
    // A type that only Dienste allows, with a scale that only it uses.
    const scaleRes = await world.owner.post(`${home}/weight-scales`, {
      name: "Secret scale",
      steps: [
        { label: "S", value: 1 },
        { label: "L", value: 3 },
      ],
    });
    expect(scaleRes.status, await scaleRes.clone().text()).toBe(201);
    const scale = await json<{ id: string }>(scaleRes);
    const specialRes = await world.owner.post(`${home}/work-item-types`, {
      name: "Special",
      icon: "IconStack2",
      color: "blue",
      weightScaleId: scale.id,
    });
    expect(specialRes.status, await specialRes.clone().text()).toBe(201);
    const special = await json<{ id: string }>(specialRes);
    const allowed = await json<{ id: string; allowedTypes: { typeId: string }[] }[]>(
      await world.owner.get(`${home}/areas`),
    );
    const patched = await world.owner.patch(`${home}/areas/${di.id}`, {
      allowedTypeIds: [
        ...(allowed.find((a) => a.id === di.id)?.allowedTypes ?? []).map((t) => t.typeId),
        special.id,
      ],
    });
    expect(patched.status, await patched.clone().text()).toBe(200);
    await item(hl.id, "Second in Homelab");

    const read = (id: string) => tokenFor(world.owner, ["config:read"], [id]);
    const names = async (client: Awaited<ReturnType<typeof read>>) =>
      (await json<{ name: string }[]>(await client.get(`${home}/work-item-types`))).map(
        (t) => t.name,
      );
    expect(await names(await read(di.id))).toContain("Special");
    const limited = await read(hl.id);
    expect(await names(limited)).not.toContain("Special");
    expect((await limited.get(`${home}/work-item-types/${special.id}`)).status).toBe(404);
    expect(JSON.stringify(await json(await limited.get(`${home}/weight-scales`)))).not.toContain(
      "Secret scale",
    );
    expect((await limited.get(`${home}/weight-scales/${scale.id}`)).status).toBe(404);

    // Counts cover only the token's areas (Homelab has two work items, Dienste one).
    const counts = async (client: Awaited<ReturnType<typeof read>>) =>
      (await json<{ workItemCount: number }[]>(await client.get(`${home}/work-item-types`))).reduce(
        (sum, t) => sum + t.workItemCount,
        0,
      );
    expect(await counts(limited)).toBe(2);
    expect(await counts(await read(di.id))).toBe(1);
    expect(await counts(await tokenFor(world.owner, ["config:read"]))).toBe(3);
  });
});

describe("area scope", () => {
  it("shows an area-limited token only its areas", async () => {
    const { world, home, hl, di, hlItem, diItem, tokenFor } = await setup();
    const client = await tokenFor(world.owner, ["work_items:read", "structure:read"], [hl.id]);

    const areas = await json<{ id: string }[]>(await client.get(`${home}/areas`));
    expect(areas.map((a) => a.id)).toEqual([hl.id]);
    expect((await client.get(`${home}/areas/${hl.id}`)).status).toBe(200);
    expect((await client.get(`${home}/areas/${di.id}`)).status).toBe(404);
    expect((await client.get(`${home}/areas/${di.id}/sub-areas`)).status).toBe(404);

    const items = await json<{ id: string }[]>(await client.get(`${home}/work-items?q=In`));
    expect(items.map((i) => i.id)).toEqual([hlItem.id]);
    expect((await client.get(`${home}/work-items?areaId=${hl.id}`)).status).toBe(200);
    expect((await client.get(`${home}/work-items?areaId=${di.id}`)).status).toBe(404);
    expect((await client.get(`${home}/work-items/${hlItem.id}`)).status).toBe(200);
    expect((await client.get(`${home}/work-items/${diItem.id}`)).status).toBe(404);
  });

  it("can't write outside its areas", async () => {
    const { world, home, hl, di, hlItem, diItem, tokenFor } = await setup();
    const client = await tokenFor(
      world.owner,
      ["work_items:read", "work_items:write", "work_items:delete"],
      [hl.id],
    );
    const create = (areaId: string) => client.post(`${home}/work-items`, { areaId, title: "New" });
    expect((await create(hl.id)).status).toBe(201);
    expect((await create(di.id)).status).toBe(400);
    expect((await client.patch(`${home}/work-items/${diItem.id}`, { title: "x" })).status).toBe(
      404,
    );
    // Moving one out of scope is refused like moving to an area that doesn't exist.
    expect((await client.patch(`${home}/work-items/${hlItem.id}`, { areaId: di.id })).status).toBe(
      400,
    );
    expect((await client.delete(`${home}/work-items/${diItem.id}`)).status).toBe(404);
    expect((await client.delete(`${home}/work-items/${hlItem.id}`)).status).toBe(204);
  });

  it("manages only the sub-areas of its areas, never the areas themselves", async () => {
    const { world, home, hl, di, tokenFor } = await setup();
    const client = await tokenFor(world.owner, ["structure:read", "structure:write"], [hl.id]);
    const created = await client.post(`${home}/areas/${hl.id}/sub-areas`, { name: "Rack" });
    expect(created.status).toBe(201);
    const { id } = await json<{ id: string }>(created);
    expect(
      (await client.patch(`${home}/areas/${hl.id}/sub-areas/${id}`, { name: "Rack 2" })).status,
    ).toBe(200);
    expect((await client.post(`${home}/areas/${di.id}/sub-areas`, { name: "Nope" })).status).toBe(
      404,
    );
    expect((await client.delete(`${home}/areas/${hl.id}/sub-areas/${id}`)).status).toBe(204);

    for (const res of [
      await client.post(`${home}/areas`, { name: "New", key: "NW" }),
      await client.patch(`${home}/areas/${hl.id}`, { name: "Renamed" }),
      await client.delete(`${home}/areas/${hl.id}`),
    ]) {
      expect(res.status).toBe(403);
      expect(await json(res)).toEqual({ error: "scope_too_narrow" });
    }
    // The same claim for the whole workspace may.
    const whole = await tokenFor(world.owner, ["structure:write"]);
    expect((await whole.post(`${home}/areas`, { name: "New", key: "NW" })).status).toBe(201);
  });

  it("counts only work items in scope in projects, and needs the whole workspace to change them", async () => {
    const { world, home, hl, di, item, tokenFor } = await setup();
    const project = await json<{ id: string }>(
      await world.owner.post(`${home}/projects`, { name: "Umzug" }),
    );
    await item(hl.id, "A", { projectId: project.id });
    await item(di.id, "B", { projectId: project.id });
    await item(di.id, "C", { projectId: project.id });
    const total = (counts: Record<string, number>) =>
      Object.values(counts).reduce((a, b) => a + b, 0);

    const limited = await tokenFor(world.owner, ["structure:read", "structure:write"], [hl.id]);
    const list = await json<{ counts: Record<string, number> }[]>(
      await limited.get(`${home}/projects`),
    );
    expect(total(list[0]?.counts ?? {})).toBe(1);
    const detail = await json<{
      counts: Record<string, number>;
      workItemCount: number;
      areas: { areaId: string }[];
    }>(await limited.get(`${home}/projects/${project.id}`));
    expect(total(detail.counts)).toBe(1);
    expect(detail.workItemCount).toBe(1);
    expect(detail.areas.map((a) => a.areaId)).toEqual([hl.id]);
    expect((await limited.patch(`${home}/projects/${project.id}`, { name: "x" })).status).toBe(403);
    expect((await limited.post(`${home}/projects`, { name: "y" })).status).toBe(403);
    expect((await limited.delete(`${home}/projects/${project.id}`)).status).toBe(403);

    const whole = await tokenFor(world.owner, ["structure:read", "structure:write"]);
    const all = await json<{ workItemCount: number }>(
      await whole.get(`${home}/projects/${project.id}`),
    );
    expect(all.workItemCount).toBe(3);
    expect((await whole.patch(`${home}/projects/${project.id}`, { name: "Umzug 2" })).status).toBe(
      200,
    );
  });

  it("counts only work items in scope for labels", async () => {
    const { world, home, hl, item, tokenFor } = await setup();
    const label = await json<{ id: string }>(
      await world.owner.post(`${home}/labels`, { name: "bug" }),
    );
    await item(hl.id, "L1", { labelIds: [label.id] });
    const di = await json<{ id: string }[]>(await world.owner.get(`${home}/areas`));
    const other = di.find((a) => a.id !== hl.id) as { id: string };
    await item(other.id, "L2", { labelIds: [label.id] });
    const limited = await tokenFor(world.owner, ["work_items:read"], [hl.id]);
    const labels = await json<{ workItemCount: number }[]>(await limited.get(`${home}/labels`));
    expect(labels[0]?.workItemCount).toBe(1);
  });
});

describe("relations and parents with an area-limited token", () => {
  async function relationSetup() {
    const s = await setup();
    const { world, home, hl, di, item, hlItem, diItem } = s;
    const second = await item(hl.id, "Second in Homelab");
    const client = await s.tokenFor(world.owner, ["work_items:read", "work_items:write"], [hl.id]);
    return { ...s, client, second, home, hl, di, hlItem, diItem };
  }
  const detail = async (
    client: { get: (p: string) => Promise<Response> },
    home: string,
    id: string,
  ) =>
    json<{
      parentId: string | null;
      parent: unknown;
      children: { id: string }[];
      childCount: number;
      relations: { item: { id: string } }[];
      blocked: boolean;
      blocking: boolean;
    }>(await client.get(`${home}/work-items/${id}`));

  it("needs both work items in scope to write a relation", async () => {
    const { client, home, hlItem, diItem, second } = await relationSetup();
    const rel = (a: string, b: string) =>
      client.put(`${home}/work-items/${a}/relations/${b}`, { kind: "relates_to" });
    expect((await rel(hlItem.id, second.id)).status).toBe(200);
    expect((await rel(hlItem.id, diItem.id)).status).toBe(404);
    expect((await rel(diItem.id, hlItem.id)).status).toBe(404);
    expect(
      (await client.delete(`${home}/work-items/${hlItem.id}/relations/${diItem.id}`)).status,
    ).toBe(404);
    expect(
      (await client.delete(`${home}/work-items/${hlItem.id}/relations/${second.id}`)).status,
    ).toBe(204);
  });

  it("omits relations, parent and children outside its scope, but derives blocked from all", async () => {
    const { world, client, home, hlItem, diItem, second } = await relationSetup();
    // The owner relates across areas; the token must not see the other work item.
    await world.owner.put(`${home}/work-items/${diItem.id}/relations/${hlItem.id}`, {
      kind: "blocks",
    });
    await world.owner.put(`${home}/work-items/${hlItem.id}/relations/${second.id}`, {
      kind: "relates_to",
    });
    await world.owner.patch(`${home}/work-items/${hlItem.id}`, { parentId: diItem.id });
    await world.owner.patch(`${home}/work-items/${second.id}`, { parentId: diItem.id });

    const seen = await detail(client, home, hlItem.id);
    expect(seen.relations.map((r) => r.item.id)).toEqual([second.id]);
    expect(seen.parent).toBeNull();
    expect(seen.parentId).toBeNull();
    expect(seen.blocked).toBe(true);
    expect(JSON.stringify(seen)).not.toContain(diItem.id);

    const list = await json<{ id: string; parentId: string | null; blocked: boolean }[]>(
      await client.get(`${home}/work-items?q=Homelab`),
    );
    expect(list.every((i) => i.parentId === null)).toBe(true);
    expect(JSON.stringify(list)).not.toContain(diItem.id);

    // The same work item as the owner sees it.
    const full = await detail(world.owner, home, hlItem.id);
    expect(full.parentId).toBe(diItem.id);
    expect(full.relations).toHaveLength(2);
  });

  it("hides children outside its scope from the parent's progress", async () => {
    const { world, client, home, hlItem, diItem, second } = await relationSetup();
    await world.owner.patch(`${home}/work-items/${diItem.id}`, { parentId: hlItem.id });
    await world.owner.patch(`${home}/work-items/${second.id}`, { parentId: hlItem.id });
    const seen = await detail(client, home, hlItem.id);
    expect(seen.children.map((c) => c.id)).toEqual([second.id]);
    expect(seen.childCount).toBe(1);
  });

  it("needs the parent in scope, and doesn't reveal an outside parent on change", async () => {
    const { world, client, home, hlItem, diItem, second } = await relationSetup();
    const setParent = (id: string, parentId: string) =>
      client.patch(`${home}/work-items/${id}`, { parentId });
    expect((await setParent(hlItem.id, diItem.id)).status).toBe(404);
    expect((await setParent(hlItem.id, second.id)).status).toBe(200);

    await world.owner.patch(`${home}/work-items/${second.id}`, { parentId: diItem.id });
    const patched = await json<{ parentId: string | null }>(
      await client.patch(`${home}/work-items/${second.id}`, { title: "Renamed" }),
    );
    expect(patched.parentId).toBeNull();
    const created = await client.post(`${home}/work-items`, {
      areaId: (await json<{ areaId: string }>(await client.get(`${home}/work-items/${hlItem.id}`)))
        .areaId,
      title: "Child",
      parentId: diItem.id,
    });
    expect(created.status).toBe(404);
  });
});

describe("assignees", () => {
  it("lists who can be assigned by name, without email or role, to tokens with work_items:read", async () => {
    const { world, home, tokenFor } = await setup();
    const client = await tokenFor(world.owner, ["work_items:read"]);
    const res = await client.get(`${home}/assignees`);
    expect(res.status).toBe(200);
    const list = await json<Record<string, unknown>[]>(res);
    expect(list.map((a) => a.name).sort()).toEqual(["Olga", "editor"]);
    for (const entry of list) expect(Object.keys(entry).sort()).toEqual(["name", "userId"]);
    expect(JSON.stringify(list)).not.toContain("@");

    expect(
      (await (await tokenFor(world.owner, ["structure:read"])).get(`${home}/assignees`)).status,
    ).toBe(403);
    // A viewer's token reads it too; the viewer themself is not assignable.
    const viewer = await tokenFor(world.viewer, ["work_items:read"]);
    expect((await json<unknown[]>(await viewer.get(`${home}/assignees`))).length).toBe(2);
    // Members of other workspaces never appear.
    expect(JSON.stringify(list)).not.toContain("outsider");
  });
});

describe("the API description", () => {
  it("is served without a token and lists what the routes declare", async () => {
    const { world, home, hl } = await setup();
    const res = await world.app.request("/api/v1/openapi.json");
    expect(res.status).toBe(200);
    const doc = await json<{
      openapi: string;
      paths: Record<
        string,
        Record<string, { "x-required-claim": string; "x-whole-workspace": boolean }>
      >;
    }>(res);
    expect(doc.openapi).toBe("3.1.0");
    const create = doc.paths["/workspaces/{workspaceId}/areas"]?.post;
    expect(create?.["x-required-claim"]).toBe("structure:write");
    expect(create?.["x-whole-workspace"]).toBe(true);
    const labels = doc.paths["/workspaces/{workspaceId}/labels"];
    const label = doc.paths["/workspaces/{workspaceId}/labels/{labelId}"];
    expect(labels?.get?.["x-whole-workspace"]).toBeFalsy();
    for (const operation of [labels?.post, label?.patch, label?.delete]) {
      expect(operation?.["x-whole-workspace"]).toBe(true);
    }
    expect(doc.paths["/workspaces/{workspaceId}/work-items/{workItemId}"]).toMatchObject({
      patch: {
        responses: { 404: { description: expect.stringContaining("current and new parent") } },
      },
      delete: {
        responses: { 409: { description: expect.stringContaining("children_out_of_scope") } },
      },
    });
    expect(doc.paths["/workspaces/{workspaceId}/work-items"]?.get?.["x-required-claim"]).toBe(
      "work_items:read",
    );
    expect(JSON.stringify(doc)).not.toContain("/api-tokens");
    expect(JSON.stringify(doc)).not.toContain("/members/");
    expect(doc.paths["/workspaces/{workspaceId}/members"]?.get?.["x-required-claim"]).toBe(
      "work_items:read",
    );
    void home;
    void hl;
  });

  it("has a summary for every operation, and none for one that doesn't exist", async () => {
    const { world } = await setup();
    const operations = apiOperations(
      world.app.routes.map((r) => ({ ...r, path: r.path.replace(/^\/api/, "") })),
    );
    const keys = operations.map((o) => `${o.method} ${o.path}`);
    expect(operations.length).toBeGreaterThan(30);
    expect(keys.filter((key) => !SUMMARIES[key])).toEqual([]);
    expect(Object.keys(SUMMARIES).filter((key) => !keys.includes(key))).toEqual([]);
  });

  it("is the whole API: every other route refuses even a token with every claim", async () => {
    const { world, home, tokenFor } = await setup();
    const client = await tokenFor(world.owner, ALL);
    const routes = world.app.routes
      .map((r) => ({ ...r, path: r.path.replace(/^\/api/, "") }))
      .filter((r) => r.path.startsWith("/v1/") && r.method !== "ALL");
    const declared = new Set(apiOperations(routes).map((o) => `${o.method} ${o.path}`));
    const uuid = "00000000-0000-4000-8000-000000000001";
    const seen = new Set<string>();
    let checked = 0;
    for (const route of routes) {
      const key = `${route.method} ${route.path.slice(3)}`;
      // Exempt: the description (public) and the MCP endpoint (which authenticates the token
      // itself and calls the routes above with it, ADR 0106; mcp/routes.test.ts covers it).
      if (declared.has(key) || seen.has(key)) continue;
      if (route.path === "/v1/openapi.json" || route.path.startsWith("/v1/mcp")) continue;
      // Any token may list the workspaces it has a grant for (ADR 0117).
      if (key === "GET /workspaces") continue;
      seen.add(key);
      const path = route.path
        .slice(3)
        .replace(":workspaceId", home.split("/")[2] as string)
        .replace(/:\w+/g, uuid);
      const res = await client.request(route.method, path, route.method === "GET" ? undefined : {});
      expect([401, 403], `${key} → ${res.status}`).toContain(res.status);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(8);
  });
});

describe("several workspaces (ADR 0117)", () => {
  async function two() {
    const s = await setup();
    const { world, home, hl, di } = s;
    const other = base(world.other);
    const otherArea = await json<{ id: string }>(
      await world.owner.post(`${other}/areas`, { name: "Office", key: "OF" }),
    );
    await world.owner.post(`${other}/work-items`, { areaId: otherArea.id, title: "In Office" });
    const created = await json<Created>(
      await world.owner.post("/account/api-tokens", {
        name: "Claude",
        grants: [
          {
            workspaceId: world.home,
            claims: ["work_items:read", "work_items:write"],
            areaIds: [hl.id],
          },
          { workspaceId: world.other, claims: ["work_items:read"], areaIds: null },
        ],
        expiresInDays: 90,
      }),
    );
    const client = world.token(created.token);
    const ceiling = (path: string, claims: ApiClaim[]) =>
      world.owner.put(`${path}/api-tokens/ceiling`, { claims });
    return { ...s, other, otherArea, created, client, ceiling, home, hl, di };
  }

  it("works in each workspace with that grant's claims and areas", async () => {
    const { client, home, other, hl, di, otherArea } = await two();
    const create = (path: string, areaId: string) =>
      client.post(`${path}/work-items`, { areaId, title: "New" });
    expect((await create(home, hl.id)).status).toBe(201);
    expect((await create(home, di.id)).status).toBe(400);
    const refused = await create(other, otherArea.id);
    expect(refused.status).toBe(403);
    expect(await json(refused)).toEqual({ error: "missing_claim", claim: "work_items:write" });
    expect((await client.get(`${other}/work-items?q=In`)).status).toBe(200);
    const listed = await json<{ name: string; claims: string[]; areaIds: string[] | null }[]>(
      await client.get("/workspaces"),
    );
    expect(listed).toMatchObject([
      { name: "Home", claims: ["work_items:read", "work_items:write"], areaIds: [hl.id] },
      { name: "Other", claims: ["work_items:read"], areaIds: null },
    ]);
  });

  it("answers 404 for a workspace without a grant, like for an unknown one", async () => {
    const { world, home, other, tokenFor } = await two();
    const client = await tokenFor(world.owner, ALL);
    expect((await client.get(`${home}/areas`)).status).toBe(200);
    const without = await client.get(`${other}/areas`);
    const unknown = await client.get(`${base("00000000-0000-4000-8000-000000000000")}/areas`);
    expect(without.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await json(without)).toEqual(await json(unknown));
  });

  it("applies a lowered ceiling to the next request and restores it when raised", async () => {
    const { world, client, home, other, hl, ceiling } = await two();
    const create = () => client.post(`${home}/work-items`, { areaId: hl.id, title: "x" });
    expect((await create()).status).toBe(201);
    expect((await ceiling(home, ["work_items:read"])).status).toBe(204);
    const refused = await create();
    expect(refused.status).toBe(403);
    expect(await json(refused)).toMatchObject({
      error: "claim_not_allowed",
      claim: "work_items:write",
    });
    expect((await client.get(`${home}/work-items?q=x`)).status).toBe(200);
    // Stored, and shown as limited.
    const [token] = await mine(world.owner);
    expect(token?.grants[0]).toMatchObject({
      claims: ["work_items:read", "work_items:write"],
      limited: ["work_items:write"],
    });
    expect((await ceiling(home, [])).status).toBe(204);
    expect((await client.get(`${home}/work-items?q=x`)).status).toBe(403);
    expect((await client.get(`${other}/work-items?q=x`)).status).toBe(200);
    expect((await ceiling(home, ALL)).status).toBe(204);
    expect((await create()).status).toBe(201);
  });

  it("refuses a new or changed grant above the ceiling, owners' own too", async () => {
    const { world, home, created, ceiling } = await two();
    await ceiling(home, ["work_items:read"]);
    const workspaceId = home.split("/")[2];
    const change = (claims: ApiClaim[]) =>
      world.owner.put(`/account/api-tokens/${created.id}/grants/${workspaceId}`, {
        claims,
        areaIds: null,
      });
    const refused = await change(["work_items:read", "work_items:write"]);
    expect(refused.status).toBe(403);
    expect(await json(refused)).toMatchObject({
      error: "claim_not_allowed",
      claim: "work_items:write",
    });
    expect((await change(["work_items:read"])).status).toBe(204);
  });

  it("lets only owners set the ceiling; every member reads it", async () => {
    const { world, home } = await two();
    for (const who of [world.editor, world.viewer]) {
      expect((await who.put(`${home}/api-tokens/ceiling`, { claims: [] })).status).toBe(403);
      const seen = await json<{ ceiling: string[]; grants: unknown[] }>(
        await who.get(`${home}/api-tokens`),
      );
      expect(seen).toEqual({ ceiling: ALL, grants: [] });
    }
    expect((await world.outsider.get(`${home}/api-tokens`)).status).toBe(404);
  });

  it("shows and lets owners remove only this workspace's grants", async () => {
    const { world, client, home, other, created, hl } = await two();
    const seen = await json<{ grants: Record<string, unknown>[] }>(
      await world.owner.get(`${home}/api-tokens`),
    );
    expect(Object.keys(seen.grants[0] ?? {}).sort()).toEqual([
      "areaIds",
      "claims",
      "lastUsedAt",
      "limited",
      "name",
      "tokenId",
      "userId",
      "userName",
    ]);
    expect(seen.grants).toMatchObject([{ name: "Claude", areaIds: [hl.id] }]);
    expect(JSON.stringify(seen)).not.toContain(world.other);

    expect((await world.owner.delete(`${home}/api-tokens/${created.id}`)).status).toBe(204);
    expect((await client.get(`${home}/work-items?q=x`)).status).toBe(404);
    expect((await client.get(`${other}/work-items?q=x`)).status).toBe(200);
    expect((await world.owner.delete(`${home}/api-tokens/${created.id}`)).status).toBe(404);
    // The member can add it again.
    const again = await world.owner.put(
      `/account/api-tokens/${created.id}/grants/${home.split("/")[2]}`,
      { claims: ["work_items:read"], areaIds: null },
    );
    expect(again.status).toBe(204);
    expect((await client.get(`${home}/work-items?q=x`)).status).toBe(200);
  });

  it.each(["owner removal", "self-removal"])(
    "deletes only that workspace's grant on %s, also after rejoining",
    async (action) => {
      const { world, home, other, hl, mint } = await two();
      const old = await mint(world.editor, ["structure:read"], [hl.id]);
      const colleague = await mint(world.viewer, ["structure:read"]);
      async function join(path: string) {
        const invite = await json<{ url: string }>(
          await world.owner.post(`${path}/invitations`, { role: "editor" }),
        );
        expect(
          (await world.editor.post(`/invitations/${invite.url.split("/").pop()}/accept`)).status,
        ).toBe(200);
      }
      await join(other);
      await world.editor.put(`/account/api-tokens/${old.id}/grants/${world.other}`, {
        claims: ["structure:read"],
        areaIds: null,
      });
      const read = async (token: Created, path = home) =>
        (await world.token(token.token).get(`${path}/areas`)).status;
      expect(await read(old)).toBe(200);
      const actor = action === "owner removal" ? world.owner : world.editor;
      expect((await actor.delete(`${home}/members/${old.userId}`)).status).toBe(204);
      expect(await read(old)).toBe(404);
      expect(await read(old, other)).toBe(200);
      await join(home);
      expect(await read(old)).toBe(404);
      expect((await mine(world.editor))[0]?.grants.map((g) => g.workspaceName)).toEqual(["Other"]);
      expect(await read(colleague)).toBe(200);
    },
  );
});

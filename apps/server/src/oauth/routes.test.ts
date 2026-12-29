/** OAuth for MCP clients (ADR 0119): registration, consent, tokens and what they reach. */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { apiTokens, oauthClients, oauthTokens } from "../db/schema.ts";
import { APP_URL, createTestDatabase, type TestClient } from "../test/harness.ts";
import { createToken, createWorld, json } from "../test/world.ts";
import { REGISTRATIONS_PER_HOUR } from "./routes.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const verifier = "v".repeat(64);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const REDIRECT = "http://localhost:4000/callback";
const DAY = 86_400_000;

interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}
interface TokenEntry {
  id: string;
  name: string;
  prefix: string | null;
  oauth: { clientName: string | null } | null;
  identity: { name: string } | null;
  grants: { workspaceId: string; claims: string[] }[];
}

async function setup() {
  const world = await createWorld(database);
  const home = `/workspaces/${world.home}`;
  const app = world.app;

  const post = (path: string, body: string, type: string, headers: Record<string, string> = {}) =>
    app.request(
      `/api/oauth/${path}`,
      { method: "POST", headers: { "content-type": type, ...headers }, body },
      { incoming: { socket: { remoteAddress: "10.0.0.1" } } },
    );
  const register = (body: unknown = { client_name: "Agent", redirect_uris: [REDIRECT] }) =>
    post("register", JSON.stringify(body), "application/json");
  const form = (path: "token" | "revoke", fields: Record<string, string>) =>
    post(path, new URLSearchParams(fields).toString(), "application/x-www-form-urlencoded");

  const clientId = (await json<{ client_id: string }>(await register())).client_id;
  const request = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    resource: `${APP_URL}/api/v1/mcp`,
  };
  const newAccess = (claims = ["work_items:read", "work_items:write"]) => ({
    kind: "new" as const,
    name: "My agent",
    identity: null,
    grants: [{ workspaceId: world.home, claims, areaIds: null }],
  });
  const approve = (who: TestClient, choice: unknown = newAccess()) =>
    who.post("/account/oauth/approve", { request, choice });
  const codeOf = async (res: Response) => {
    expect(res.status).toBe(200);
    const url = new URL((await json<{ redirectTo: string }>(res)).redirectTo);
    return url.searchParams.get("code") ?? "";
  };
  const exchange = (code: string, extra: Record<string, string> = {}) =>
    form("token", {
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      ...extra,
    });
  const refresh = (token: string) =>
    form("token", { grant_type: "refresh_token", client_id: clientId, refresh_token: token });
  const connect = async (who: TestClient = world.editor, choice?: unknown) =>
    json<Tokens>(await exchange(await codeOf(await approve(who, choice))));
  const entries = async (who: TestClient = world.editor) =>
    json<TokenEntry[]>(await who.get("/account/api-tokens"));
  const read = (access: string) => world.token(access).get(`${home}/work-items?q=x`);

  return {
    world,
    home,
    register,
    form,
    clientId,
    request,
    newAccess,
    approve,
    codeOf,
    exchange,
    refresh,
    connect,
    entries,
    read,
  };
}

describe("metadata", () => {
  it("leads from the MCP endpoint to the authorization server", async () => {
    const { world } = await setup();
    const path = `/api/v1/mcp/${world.home}`;
    const refused = await world.app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(refused.status).toBe(401);
    const metadata = `/.well-known/oauth-protected-resource${path}`;
    expect(refused.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${APP_URL}${metadata}"`,
    );
    expect(await json(await world.app.request(metadata))).toMatchObject({
      resource: `${APP_URL}${path}`,
      authorization_servers: [APP_URL],
    });
    expect(
      await json(await world.app.request("/.well-known/oauth-authorization-server")),
    ).toMatchObject({ issuer: APP_URL, code_challenge_methods_supported: ["S256"] });
    expect((await world.app.request("/.well-known/openid-configuration")).status).toBe(404);
    const odd = await world.app.request("/api/v1/mcp/%22%0d%0ax", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(odd.status).toBe(401);
    expect(odd.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${APP_URL}/.well-known/oauth-protected-resource/api/v1/mcp"`,
    );
  });
});

describe("registration", () => {
  it("gives a client id and no access, and answers nothing else", async () => {
    const { register } = await setup();
    const res = await register({
      client_name: " Tool\u202e ",
      redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
      token_endpoint_auth_method: "client_secret_post",
    });
    expect(res.status).toBe(201);
    expect(Object.keys(await json(res)).sort()).toEqual([
      "client_id",
      "client_id_issued_at",
      "client_name",
      "grant_types",
      "redirect_uris",
      "response_types",
      "token_endpoint_auth_method",
    ]);
  });

  it("refuses redirect addresses that could leak a code", async () => {
    const { register } = await setup();
    for (const uri of ["http://example.com/cb", "javascript:alert(1)"]) {
      const res = await register({ redirect_uris: [uri] });
      expect(await json(res)).toEqual({ error: "invalid_redirect_uri" });
    }
  });

  it("is rate limited", async () => {
    const { register } = await setup();
    for (let i = 1; i < REGISTRATIONS_PER_HOUR; i++) expect((await register()).status).toBe(201);
    const res = await register();
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).not.toBeNull();
  });

  it("expires when nobody authorized it, and only then", async () => {
    const { world, register, request, clientId } = await setup();
    const age = () =>
      database.db.update(oauthClients).set({ createdAt: new Date(Date.now() - 2 * DAY) });
    await age();
    const gone = await world.editor.post("/account/oauth/request", request);
    expect(await json(gone)).toEqual({ error: "invalid_client" });
    await register();
    expect(await database.db.select().from(oauthClients)).toHaveLength(1);

    // An authorized one stays.
    await database.db.delete(oauthClients);
    const id = (await json<{ client_id: string }>(await register({ redirect_uris: [REDIRECT] })))
      .client_id;
    request.client_id = id;
    await world.editor.post("/account/oauth/approve", {
      request,
      choice: {
        kind: "new",
        name: "Kept",
        identity: null,
        grants: [{ workspaceId: world.home, claims: ["work_items:read"], areaIds: null }],
      },
    });
    await age();
    await register();
    const ids = (await database.db.select().from(oauthClients)).map((c) => c.id);
    expect(ids).toContain(id);
    expect(ids).not.toContain(clientId);
  });
});

describe("consent", () => {
  it("needs a signed-in member of this origin, never a token", async () => {
    const { world, request, home, approve } = await setup();
    expect((await approve(world.owner)).status).toBe(200);
    expect((await world.app.request("/api/account/oauth/request", { method: "POST" })).status).toBe(
      401,
    );
    const { token } = await json<{ token: string }>(
      await createToken(world.owner, home, {
        name: "T",
        claims: ["work_items:read"],
        areaIds: null,
        expiresInDays: null,
      }),
    );
    const bearer = await world.app.request("/api/account/oauth/request", {
      method: "POST",
      headers: {
        origin: APP_URL,
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(request),
    });
    expect(bearer.status).toBe(401);
    const foreign = await world.app.request("/api/account/oauth/approve", {
      method: "POST",
      headers: { origin: "https://evil.example.com", "content-type": "application/json" },
      body: "{}",
    });
    expect(foreign.status).toBe(403);
  });

  it("sends nothing to an address the client didn't register", async () => {
    const { world, request } = await setup();
    for (const [change, error] of [
      [{ redirect_uri: "https://evil.example.com/cb" }, "invalid_redirect_uri"],
      [{ client_id: "nope" }, "invalid_client"],
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ resource: "https://other.example.com/mcp" }, "invalid_target"],
    ] as const) {
      for (const path of ["request", "deny"]) {
        const res = await world.editor.post(`/account/oauth/${path}`, { ...request, ...change });
        expect(res.status).toBe(400);
        expect(await json(res)).toEqual({ error });
      }
    }
  });

  it("returns the denial with state and issuer", async () => {
    const { world, request } = await setup();
    const { redirectTo } = await json<{ redirectTo: string }>(
      await world.editor.post("/account/oauth/deny", request),
    );
    expect(Object.fromEntries(new URL(redirectTo).searchParams)).toEqual({
      error: "access_denied",
      state: "xyz",
      iss: APP_URL,
    });
  });

  it("gives no more than the member's role and workspaces allow", async () => {
    const { world, approve, newAccess, entries } = await setup();
    expect((await approve(world.viewer)).status).toBe(403);
    expect((await approve(world.outsider, newAccess(["work_items:read"]))).status).toBe(404);
    expect(await entries(world.viewer)).toEqual([]);
  });
});

describe("tokens", () => {
  it("makes an ordinary entry that reaches what was granted", async () => {
    const { world, connect, entries, read, newAccess } = await setup();
    const tokens = await connect(world.editor, {
      ...newAccess(["work_items:read"]),
      identity: { name: "Claude", picture: { kind: "icon", icon: "robot" } },
    });
    expect(tokens.expires_in).toBe(3600);
    expect((await read(tokens.access_token)).status).toBe(200);
    expect((await read(tokens.refresh_token)).status).toBe(401);
    const other = await world.token(tokens.access_token).get(`/workspaces/${world.other}/areas`);
    expect(other.status).toBe(404);
    const [entry] = await entries();
    expect(entry).toMatchObject({
      name: "My agent",
      prefix: null,
      oauth: { clientName: "Agent" },
      identity: { name: "Claude" },
      grants: [{ workspaceId: world.home, claims: ["work_items:read"] }],
    });
    const renewed = await world.editor.post(`/account/api-tokens/${entry?.id}/renew`, {
      expiresInDays: null,
    });
    expect(renewed.status).toBe(404);
  });

  it("stops at the next request when the access is narrowed or revoked", async () => {
    const { world, connect, entries, read, refresh, home } = await setup();
    const tokens = await connect();
    const [entry] = await entries();
    await world.owner.put(`${home}/api-tokens/ceiling`, { claims: [] });
    expect((await read(tokens.access_token)).status).toBe(403);
    await world.owner.put(`${home}/api-tokens/ceiling`, { claims: ["work_items:read"] });
    expect((await read(tokens.access_token)).status).toBe(200);
    await world.editor.delete(`/account/api-tokens/${entry?.id}/grants/${world.home}`);
    expect((await read(tokens.access_token)).status).toBe(404);
    await world.editor.delete(`/account/api-tokens/${entry?.id}`);
    expect((await read(tokens.access_token)).status).toBe(401);
    expect((await refresh(tokens.refresh_token)).status).toBe(400);
  });

  it("takes a code once, with its verifier and redirect address", async () => {
    const { world, approve, codeOf, exchange, read } = await setup();
    const code = await codeOf(await approve(world.editor));
    expect((await exchange(code, { code_verifier: "w".repeat(64) })).status).toBe(400);
    expect((await exchange(code, { redirect_uri: "http://localhost:1/callback" })).status).toBe(
      400,
    );
    const tokens = await json<Tokens>(await exchange(code));
    expect((await read(tokens.access_token)).status).toBe(200);
    // A second use ends what the first one gave.
    expect((await exchange(code)).status).toBe(400);
    expect((await read(tokens.access_token)).status).toBe(401);
  });

  it("lets several processes renew at once, but ends a connection on a late reuse", async () => {
    const { connect, refresh, read, entries } = await setup();
    const first = await connect();
    const [a, b] = await Promise.all([refresh(first.refresh_token), refresh(first.refresh_token)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const one = await json<Tokens>(a);
    const two = await json<Tokens>(b);
    expect((await read(one.access_token)).status).toBe(200);
    expect((await read(two.access_token)).status).toBe(200);
    expect((await refresh(two.refresh_token)).status).toBe(200);

    await database.db
      .update(oauthTokens)
      .set({ usedAt: new Date(Date.now() - 120_000) })
      .where(eq(oauthTokens.tokenHash, sha(first.refresh_token)));
    expect((await refresh(first.refresh_token)).status).toBe(400);
    expect((await refresh(one.refresh_token)).status).toBe(400);
    expect((await read(one.access_token)).status).toBe(401);
    expect(await entries()).toHaveLength(1);
  });

  it("expires the access token after an hour and renews it without the member", async () => {
    const { connect, refresh, read } = await setup();
    const tokens = await connect();
    await database.db
      .update(oauthTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(oauthTokens.tokenHash, sha(tokens.access_token)));
    expect((await read(tokens.access_token)).status).toBe(401);
    const next = await json<Tokens>(await refresh(tokens.refresh_token));
    expect((await read(next.access_token)).status).toBe(200);
  });

  it("ends after 90 days without use, and slides with it", async () => {
    const { connect, refresh, read } = await setup();
    const tokens = await connect();
    const expiry = async () =>
      (await database.db.select().from(apiTokens))[0]?.expiresAt?.getTime();
    expect(await expiry()).toBeGreaterThan(Date.now() + 89 * DAY);
    await database.db.update(apiTokens).set({ expiresAt: new Date(Date.now() + DAY) });
    await refresh(tokens.refresh_token);
    expect(await expiry()).toBeGreaterThan(Date.now() + 89 * DAY);
    await database.db.update(apiTokens).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await read(tokens.access_token)).status).toBe(401);
    expect((await refresh(tokens.refresh_token)).status).toBe(400);
  });

  it("reconnects an access with its grants and ends the earlier connection", async () => {
    const { world, connect, entries, read, approve } = await setup();
    const first = await connect();
    const [entry] = await entries();
    await database.db.update(apiTokens).set({ expiresAt: new Date(Date.now() - 1000) });
    const choice = { kind: "reconnect", tokenId: entry?.id };
    const second = await connect(world.editor, choice);
    expect((await read(second.access_token)).status).toBe(200);
    expect((await read(first.access_token)).status).toBe(401);
    expect(await entries()).toMatchObject([
      { id: entry?.id, grants: [{ workspaceId: world.home, claims: entry?.grants[0]?.claims }] },
    ]);
    // Only one's own.
    expect((await approve(world.owner, choice)).status).toBe(404);
  });

  it("forgets a connection the client gives up", async () => {
    const { connect, form, clientId, read, refresh, entries } = await setup();
    const tokens = await connect();
    const res = await form("revoke", { client_id: clientId, token: tokens.refresh_token });
    expect(res.status).toBe(200);
    expect((await read(tokens.access_token)).status).toBe(401);
    expect((await refresh(tokens.refresh_token)).status).toBe(400);
    expect(await entries()).toHaveLength(1);
  });

  it("stops for a disabled account", async () => {
    const { world, connect, read, refresh } = await setup();
    const tokens = await connect();
    const users = await json<{ id: string; email: string }[]>(
      await world.owner.get("/admin/users"),
    );
    const id = users.find((u) => u.email === "editor@example.com")?.id;
    expect((await world.owner.post(`/admin/users/${id}/disable`)).status).toBeLessThan(300);
    expect((await read(tokens.access_token)).status).toBe(401);
    expect((await refresh(tokens.refresh_token)).status).toBe(400);
  });
});

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { securityHeaders } from "./app.ts";
import type { Database } from "./db/client.ts";
import { UpdaterClient } from "./system/updater-client.ts";
import { createTestApp, createTestDatabase } from "./test/harness.ts";

function fakeDb(execute: () => Promise<unknown>) {
  return { execute } as unknown as Database;
}

describe("app", () => {
  it("reports health without a session", async () => {
    const { app } = createTestApp(
      fakeDb(async () => []),
      { version: "1.2.3" },
    );
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", version: "1.2.3" });
  });

  it("reports degraded health when the database is unreachable", async () => {
    const { app } = createTestApp(fakeDb(() => Promise.reject(new Error("ECONNREFUSED"))));
    expect((await app.request("/api/health")).status).toBe(503);
  });

  it("answers unknown API routes with 404 instead of the SPA shell", async () => {
    const { app } = createTestApp(
      fakeDb(async () => []),
      { webDist: "/nonexistent" },
    );
    const res = await app.request("/api/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });
});

describe("security headers", () => {
  const request = (path: string) => {
    const { app } = createTestApp(fakeDb(async () => []));
    return app.request(path);
  };

  it.each(["/api/health", "/api/nope", "/intake/abc"])("sets them on %s", async (path) => {
    const res = await request(path);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    // Nothing is loaded from anyone else (LR-33: the emoji data included).
    expect(csp).toContain("connect-src 'self';");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain("script-src 'self' 'unsafe");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin");
  });

  it("sends HSTS only for an https APP_URL", async () => {
    const get = (appUrl: string) =>
      new Hono().use("*", securityHeaders(appUrl)).get("/", (c) => c.text("ok"));
    const http = await get("http://localhost:3000").request("/");
    expect(http.headers.get("strict-transport-security")).toBeNull();
    const https = await get("https://leeroy.example.com").request("/");
    expect(https.headers.get("strict-transport-security")).toContain("max-age=");
  });
});

describe("request body limit", () => {
  const big = "x".repeat(1024 * 1024 + 1);
  const post = (path: string, init: RequestInit) => {
    const { app } = createTestApp(fakeDb(async () => []));
    return app.request(path, { method: "POST", ...init });
  };

  it.each(["/api/auth/sign-in/email", "/api/invitations/abc/sign-up", "/api/intake/abc"])(
    "rejects an oversized body with Content-Length on %s",
    async (path) => {
      const res = await post(path, { headers: { "content-type": "application/json" }, body: big });
      expect(res.status).toBe(413);
    },
  );

  it.each(["/api/auth/sign-in/email", "/api/invitations/abc/sign-up"])(
    "rejects an oversized chunked body without Content-Length on %s",
    async (path) => {
      const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent++ >= 32) return controller.close();
          controller.enqueue(chunk);
        },
      });
      const res = await post(path, {
        headers: { "content-type": "application/json" },
        body,
        duplex: "half",
      } as RequestInit);
      expect(res.status).toBe(413);
    },
  );

  it("lets a normal body through", async () => {
    const res = await post("/api/invitations/abc/sign-up", {
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).not.toBe(413);
  });
});

describe("admin system API", () => {
  const status = {
    state: "idle",
    channel: "dev",
    channelBlocker: null,
    current: { imageId: "sha256:a", version: "main@a", createdAt: "" },
    available: null,
    behind: null,
    verification: { enabled: true, rejected: null },
    lastCheckedAt: null,
    lastError: null,
    lastUpdate: null,
    log: [],
  };

  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(() => database.close());
  beforeEach(() => database.reset());

  /** An app with a signed-in instance owner. */
  async function ownerApp(updater?: UpdaterClient) {
    const { client } = createTestApp(database.db, { version: "main@a", updater });
    const owner = client();
    expect((await owner.signUp("owner@example.com")).status).toBe(200);
    return owner;
  }

  it("says when no updater is configured", async () => {
    const owner = await ownerApp();
    const res = await owner.get("/admin/system");
    expect(await res.json()).toEqual({ version: "main@a", updater: { kind: "unconfigured" } });
  });

  it("proxies to the updater with the shared token", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(status));
    const updater = new UpdaterClient("http://updater:8080/", "token", { fetch });
    const owner = await ownerApp(updater);

    const res = await owner.post("/admin/system/update");

    expect(await res.json()).toEqual({ version: "main@a", updater: { kind: "ok", status } });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("http://updater:8080/update");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ authorization: "Bearer token" });
  });

  it("switches the update channel", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(status));
    const updater = new UpdaterClient("http://updater:8080", "token", { fetch });
    const owner = await ownerApp(updater);

    expect((await owner.post("/admin/system/channel", { channel: "nightly" })).status).toBe(400);
    const res = await owner.post("/admin/system/channel", { channel: "stable" });

    expect(await res.json()).toEqual({ version: "main@a", updater: { kind: "ok", status } });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("http://updater:8080/channel");
    expect(init?.body).toBe(JSON.stringify({ channel: "stable" }));
  });

  it("reports an unreachable updater instead of failing", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError("ECONNREFUSED"));
    const updater = new UpdaterClient("http://updater:8080", "token", { fetch });
    const owner = await ownerApp(updater);

    const body = (await (await owner.get("/admin/system")).json()) as {
      updater: { kind: string };
    };
    expect(body.updater.kind).toBe("unreachable");
  });

  it("requires a session and the instance owner", async () => {
    const owner = await ownerApp();
    const { client } = createTestApp(database.db);
    const anonymous = client();
    expect((await anonymous.get("/admin/system")).status).toBe(401);
    expect((await anonymous.post("/admin/system/update")).status).toBe(401);

    // A regular member (invited) is no instance owner.
    const workspace = (await (await owner.post("/workspaces", { name: "Home" })).json()) as {
      id: string;
    };
    const invite = (await (
      await owner.post(`/workspaces/${workspace.id}/invitations`, {})
    ).json()) as {
      url: string;
    };
    const member = client();
    const token = invite.url.split("/").pop();
    expect(
      (
        await member.post(`/invitations/${token}/sign-up`, {
          name: "Mia",
          email: "mia@example.com",
          password: "correct horse battery",
        })
      ).status,
    ).toBe(201);
    expect((await member.get("/admin/system")).status).toBe(403);
    expect((await member.post("/admin/system/check")).status).toBe(403);
  });
});

describe("version exposure", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(() => database.close());
  beforeEach(() => database.reset());

  const VERSION = "9.8.7-footer";

  it("gives the version to signed-in users, with /me", async () => {
    const { client } = createTestApp(database.db, { version: VERSION });
    const user = client();
    expect((await user.signUp("owner@example.com")).status).toBe(200);
    const me = (await (await user.get("/me")).json()) as { version: string };
    expect(me.version).toBe(VERSION);
  });

  it("carries no version in unauthenticated responses (only /health, for the updater)", async () => {
    const { client } = createTestApp(database.db, { version: VERSION });
    const anonymous = client();
    const paths = ["/me", "/setup", "/intake/does-not-exist", "/admin/system", "/nope"];
    for (const path of paths) {
      expect(await (await anonymous.get(path)).text(), path).not.toContain(VERSION);
    }
    expect((await anonymous.get("/me")).status).toBe(401);
  });
});

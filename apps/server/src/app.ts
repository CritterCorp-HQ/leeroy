import { serveStatic } from "@hono/node-server/serve-static";
import { SINGLE_PERSON_MODE, SOURCE_LIMIT, SOURCE_WINDOW_MS } from "@leeroy/core";
import { CHANNELS, type UpdaterStatus } from "@leeroy/updater";
import { APIError } from "better-auth/api";
import { count, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { activityRoutes } from "./activity/routes.ts";
import { type AiClient, createAiClient } from "./ai/client.ts";
import { aiRoutes } from "./ai/routes.ts";
import { accountTokenRoutes, apiTokenRoutes, identityPictureRoutes } from "./api-tokens/routes.ts";
import { type Auth, MAX_USER_NAME_LENGTH } from "./auth/auth.ts";
import { avatarRoutes } from "./auth/avatars.ts";
import { acceptInvitation, findOpenInvitation } from "./auth/invitations.ts";
import { type ApiAccess, authMiddleware, type SessionEnv } from "./auth/middleware.ts";
import { sessionRoutes, userAdminRoutes } from "./auth/routes.ts";
import { tokenRateLimiter } from "./auth/tokens.ts";
import type { Database } from "./db/client.ts";
import { users, workspaceMembers, workspaces } from "./db/schema.ts";
import { githubRoutes } from "./github/routes.ts";
import { publicIntakeRoutes } from "./intake/public.ts";
import { intakeRoutes } from "./intake/routes.ts";
import { clientIpMiddleware, type TrustedProxies, trustedProxies } from "./lib/client-ip.ts";
import type { Today } from "./lib/clock.ts";
import { type CsrfLog, csrfMiddleware } from "./lib/csrf.ts";
import type { SecretBox } from "./lib/secret-box.ts";
import { SlidingWindowLimiter } from "./lib/sliding-window.ts";
import { jsonBody } from "./lib/validate.ts";
import { mcpRoutes } from "./mcp/routes.ts";
import { milestoneRoutes } from "./milestones/routes.ts";
import { consentRoutes, oauthRoutes, wellKnownRoutes } from "./oauth/routes.ts";
import { apiOperations, openApiDocument } from "./openapi.ts";
import { projectRoutes } from "./projects/routes.ts";
import { structureRoutes } from "./structure/routes.ts";
import { type UpdaterClient, UpdaterError } from "./system/updater-client.ts";
import { typeRoutes } from "./types/routes.ts";
import { viewRoutes } from "./views/routes.ts";
import { weightRoutes } from "./weights/routes.ts";
import { relationRoutes } from "./work-items/relations.ts";
import { workItemRoutes } from "./work-items/routes.ts";
import { ensureOwnWorkspace } from "./workspaces/create.ts";
import { workspaceRoutes } from "./workspaces/routes.ts";

export interface AppDeps {
  db: Database;
  auth: Auth;
  /** Public URL (`APP_URL`), used for invitation links. */
  appUrl: string;
  version: string;
  webDist?: string | undefined;
  updater?: UpdaterClient | undefined;
  /** Encrypts stored credentials (key derived from APP_SECRET). */
  secrets: SecretBox;
  /** For outgoing calls to external services; tests inject a fake. */
  fetch: typeof fetch;
  /** The AI client the workers share with the routes (one limit of calls per instance). */
  ai?: AiClient | undefined;
  /** Today's date in the container's time zone; tests pin it. */
  today?: Today | undefined;
  /** Reverse proxies whose `X-Forwarded-For` is believed (`TRUSTED_PROXIES`); default none. */
  proxies?: TrustedProxies | undefined;
  /** Single-person mode defaults to the app setting. Tests can override it per instance. */
  singlePerson?: boolean | undefined;
  /** Requests per window one API token may make (ADR 0103); default 600 per minute. */
  tokenRateLimit?: { limit: number; windowMs: number } | undefined;
  /** Where rejected cross-origin requests are reported (once per distinct origin). */
  log?: CsrfLog | undefined;
}

/** Largest request body under /api (the biggest legitimate one is a work item description). */
export const MAX_API_BODY_BYTES = 1024 * 1024;

const signUpViaInvitation = z.object({
  name: z.string().trim().min(1).max(MAX_USER_NAME_LENGTH),
  email: z.email(),
  password: z.string().min(8).max(128),
});

export function createApi({
  db,
  auth,
  appUrl,
  version,
  updater,
  secrets,
  fetch,
  ai: sharedAi,
  today,
  proxies = trustedProxies([]),
  singlePerson = SINGLE_PERSON_MODE,
  tokenRateLimit = { limit: 600, windowMs: 60_000 },
}: AppDeps) {
  const ai = sharedAi ?? createAiClient({ db, secrets, fetch });
  // Submissions per intake and source (ADR 0110); in memory, the address is never stored.
  const sourceLimiter = new SlidingWindowLimiter({
    windowMs: SOURCE_WINDOW_MS,
    limit: SOURCE_LIMIT,
  });
  const mw = authMiddleware({ auth, db, tokenLimiter: tokenRateLimiter(tokenRateLimit) });
  const { requireSession, requireInstanceOwner } = mw;

  /** Runs an updater call and folds "not configured" and "unreachable" into the response. */
  async function updaterInfo(call: (client: UpdaterClient) => Promise<UpdaterStatus>) {
    if (!updater) return { kind: "unconfigured" as const };
    try {
      return { kind: "ok" as const, status: await call(updater) };
    } catch (error) {
      if (error instanceof UpdaterError && error.status === 409) {
        // Another check or update is running; show its progress instead.
        return updaterInfo((u) => u.status());
      }
      return { kind: "unreachable" as const, message: String(error) };
    }
  }

  const admin = new Hono<SessionEnv>()
    .use("*", requireSession, requireInstanceOwner)
    .route("/users", userAdminRoutes({ db }))
    .get("/system", async (c) => c.json({ version, updater: await updaterInfo((u) => u.status()) }))
    .post("/system/check", async (c) =>
      c.json({ version, updater: await updaterInfo((u) => u.check()) }),
    )
    .post("/system/update", async (c) =>
      c.json({ version, updater: await updaterInfo((u) => u.update()) }),
    )
    .post("/system/channel", jsonBody(z.object({ channel: z.enum(CHANNELS) })), async (c) => {
      const { channel } = c.req.valid("json");
      return c.json({ version, updater: await updaterInfo((u) => u.setChannel(channel)) });
    });

  // Domain routes: one `.route("/workspaces", …Routes({ db, mw }))` per area, see
  // workspaces/routes.ts for the access checks. Mounted twice, see below.
  const workspaceApi = new Hono()
    .route("/workspaces", workspaceRoutes({ db, appUrl, singlePerson, mw }))
    .route("/workspaces", structureRoutes({ db, mw }))
    .route("/workspaces", projectRoutes({ db, mw }))
    .route("/workspaces", milestoneRoutes({ db, mw }))
    .route("/workspaces", workItemRoutes({ db, mw, ...(today && { today }) }))
    .route("/workspaces", typeRoutes({ db, mw }))
    .route("/workspaces", weightRoutes({ db, mw }))
    .route("/workspaces", relationRoutes({ db, mw }))
    .route("/workspaces", activityRoutes({ db, mw }))
    .route("/workspaces", aiRoutes({ db, secrets, ai, mw }))
    .route("/workspaces", intakeRoutes({ db, secrets, ai, sourceLimiter, mw }))
    .route("/workspaces", githubRoutes({ db, secrets, fetch, ai, mw }))
    .route("/workspaces", viewRoutes({ db, mw }))
    .route("/workspaces", apiTokenRoutes({ db, mw }));

  const api = new Hono()
    // First, so better-auth and the routes only ever see the resolved client IP.
    .use("*", clientIpMiddleware(proxies))
    .get("/health", async (c) => {
      try {
        await db.execute(sql`select 1`);
        return c.json({ status: "ok" as const, version });
      } catch {
        return c.json({ status: "degraded" as const, version }, 503);
      }
    })
    // better-auth: /api/auth/sign-in/email, /sign-out, /get-session, …
    // (sign-up is gated in auth/auth.ts)
    .on(["GET", "POST"], "/auth/*", (c) => auth.handler(c.req.raw))
    // Public: lets the web app show the first-run setup instead of the login.
    .get("/setup", async (c) => {
      const [row] = await db.select({ n: count() }).from(users);
      return c.json({ needed: (row?.n ?? 0) === 0 });
    })
    // Public: what an invitation link is for, so the page can greet before anyone logs in.
    .get("/invitations/:token", async (c) => {
      if (singlePerson) return c.json({ error: "not_found" as const }, 404);
      const open = await findOpenInvitation(db, c.req.param("token"));
      if (!open) return c.json({ error: "not_found" as const }, 404);
      return c.json({
        workspaceName: open.workspaceName,
        role: open.role,
        email: open.email,
        inviterName: open.inviterName,
        expiresAt: open.expiresAt,
      });
    })
    // Public: the only way to create an account once the instance has its owner.
    .post("/invitations/:token/sign-up", jsonBody(signUpViaInvitation), async (c) => {
      const token = c.req.param("token");
      const body = c.req.valid("json");
      if (singlePerson || !(await findOpenInvitation(db, token)))
        return c.json({ error: "not_found" as const }, 404);
      try {
        const { headers, workspaceId } = await auth.signUpWithInvitation(
          token,
          body,
          c.req.raw.headers,
        );
        const res = c.json({ workspaceId }, 201);
        for (const cookie of headers.getSetCookie()) res.headers.append("set-cookie", cookie);
        return res;
      } catch (error) {
        if (error instanceof APIError) {
          return c.json(
            { error: error.body?.code ?? "sign_up_failed", message: error.message },
            error.statusCode as 400 | 403 | 409 | 422,
          );
        }
        throw error;
      }
    })
    // Logged-in users join a workspace through an invitation.
    .post("/invitations/:token/accept", requireSession, async (c) => {
      if (singlePerson) return c.json({ error: "invalid" as const }, 404);
      const result = await acceptInvitation(db, c.get("user"), c.req.param("token"));
      if (!result.ok) {
        return c.json({ error: result.reason }, result.reason === "invalid" ? 404 : 403);
      }
      return c.json({ workspaceId: result.workspaceId });
    })
    .get("/me", requireSession, async (c) => {
      const user = c.get("user");
      if (singlePerson) await ensureOwnWorkspace(db, user.id);
      const memberships = await db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          role: workspaceMembers.role,
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
        .where(eq(workspaceMembers.userId, user.id))
        .orderBy(workspaces.createdAt);
      const [account] = await db
        .select({ image: users.image })
        .from(users)
        .where(eq(users.id, user.id));
      // The version is only for signed-in users (the footer); the other routes here never carry it.
      return c.json({
        user: { ...user, image: account?.image ?? null },
        workspaces: memberships,
        singlePerson,
        version,
      });
    })
    // Security state of the signed-in user. Enabling, verifying and disabling 2FA go through
    // better-auth (`/api/auth/two-factor/*`, ADR 0021).
    .get("/account/security", requireSession, async (c) => {
      const user = c.get("user");
      let backupCodesRemaining = 0;
      if (user.twoFactorEnabled) {
        // Only the number leaves the server, never the codes.
        const stored = await auth.api
          .viewBackupCodes({ body: { userId: user.id } })
          .catch(() => null);
        backupCodesRemaining = stored?.backupCodes.length ?? 0;
      }
      return c.json({ twoFactorEnabled: user.twoFactorEnabled, backupCodesRemaining });
    })
    // The user's own sessions (ADR 0024).
    .route("/account/sessions", sessionRoutes({ db, requireSession }))
    // The user's own API tokens (ADR 0117).
    .route("/account/api-tokens", accountTokenRoutes({ db, requireSession }))
    // OAuth for MCP clients (ADR 0119): the consent, and the endpoints clients call without it.
    .route("/account/oauth", consentRoutes({ db, appUrl, requireSession }))
    .route("/oauth", oauthRoutes({ db }))
    .route("/", identityPictureRoutes({ db, requireSession }))
    .route("/", avatarRoutes({ db, requireSession }))
    // Public (ADR 0110): the intake form, reachable by anyone who has the link.
    .route("/intake", publicIntakeRoutes({ db, sourceLimiter }))
    .route("/admin", admin)
    .route("/", workspaceApi)
    // The versioned API for programs (ADR 0103): the same routes, API tokens accepted.
    .route("/v1", workspaceApi);
  api.get("/v1/openapi.json", (c) => c.json(openApiDocument(api.routes, { version, appUrl })));
  return api;
}

/**
 * Headers for every response, the SPA shell and the API included (LR-26). Mantine sets inline
 * `style` attributes, hence `'unsafe-inline'` for styles only; everything else stays `'self'`
 * (the emoji picker's data is part of the web build).
 */
export const securityHeaders = (appUrl: string) =>
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
    },
    xFrameOptions: "DENY",
    xContentTypeOptions: "nosniff",
    referrerPolicy: "no-referrer",
    crossOriginOpenerPolicy: "same-origin",
    strictTransportSecurity: appUrl.startsWith("https:")
      ? "max-age=31536000; includeSubDomains"
      : false,
  });

export function createApp(deps: AppDeps) {
  const api = createApi(deps);
  const app = new Hono()
    .use("*", securityHeaders(deps.appUrl))
    // Before anything reads a body, so nothing is buffered beyond the limit, chunked or not.
    .use(
      "/api/*",
      bodyLimit({
        maxSize: MAX_API_BODY_BYTES,
        onError: (c) => c.json({ error: "payload_too_large" }, 413),
      }),
    )
    // Before everything under /api, better-auth's routes included (ADR 0026).
    .use("/api/*", csrfMiddleware({ appUrl: deps.appUrl, log: deps.log }))
    .route("/api", api);

  // The MCP server (ADR 0106) calls the routes above in-process, with the caller's token: through
  // the whole app, so a tool call passes exactly the checks a request from outside does.
  let declarations: Map<string, ApiAccess> | undefined;
  app.route(
    "/api/v1",
    mcpRoutes({
      db: deps.db,
      appUrl: deps.appUrl,
      version: deps.version,
      request: (path, init) => app.request(path, init),
      declarations: () =>
        (declarations ??= new Map(
          apiOperations(api.routes).map((o) => [`${o.method} ${o.path}`, o.access]),
        )),
      log: deps.log,
    }),
  );
  app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));

  app.route("/.well-known", wellKnownRoutes({ appUrl: deps.appUrl }));

  // The public intake page (ADR 0110): not indexed (framing and referrer: security headers above).
  app.use("/intake/*", async (c, next) => {
    await next();
    c.header("x-robots-tag", "noindex, nofollow");
    c.header("cache-control", "no-store");
  });

  if (deps.webDist) {
    const root = deps.webDist;
    app.use("/*", serveStatic({ root }));
    // Client-side routing: everything that isn't a file or API call gets the SPA shell.
    app.get("*", serveStatic({ root, path: "index.html" }));
  }

  return app;
}

/**
 * OAuth for MCP clients (ADR 0119).
 *
 * - `/.well-known/…`: metadata (RFC 9728, RFC 8414).
 * - `/api/oauth/{register,token,revoke}`: without sign-in. Registering gives no access, and no
 *   response carries anything about an account or a workspace.
 * - `/api/account/oauth/…`: the consent of a signed-in member, behind the app's page
 *   `/oauth/authorize`. Sessions only, CSRF checked like every other write.
 */
import { normalizeName } from "@leeroy/core";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  checkGrant,
  decodePicture,
  grantFields,
  identityBody,
  tokenName,
} from "../api-tokens/routes.ts";
import type { authMiddleware, SessionEnv } from "../auth/middleware.ts";
import { createAuthorization, listAccountTokens, setIdentity } from "../auth/tokens.ts";
import type { Database } from "../db/client.ts";
import { CLIENT_IP_HEADER } from "../lib/client-ip.ts";
import { appOrigin } from "../lib/csrf.ts";
import { SlidingWindowLimiter } from "../lib/sliding-window.ts";
import { jsonBody } from "../lib/validate.ts";
import {
  isAllowedRedirectUri,
  isCodeChallenge,
  isOwnResource,
  MAX_CLIENT_NAME_LENGTH,
  MAX_REDIRECT_URIS,
  redirectUriMatches,
} from "./rules.ts";
import {
  exchangeCode,
  findAuthorization,
  findClient,
  issueCode,
  refreshTokens,
  registerClient,
  revokeByClient,
} from "./service.ts";

const MAX_BODY_BYTES = 16 * 1024;
export const REGISTRATIONS_PER_HOUR = 20;
export const TOKEN_REQUESTS_PER_MINUTE = 300;

const PROTECTED_RESOURCE = "/.well-known/oauth-protected-resource";

/** What a 401 of the MCP endpoint at `path` says, so a client finds its way to the consent. */
export const bearerChallenge = (origin: string, path: string, presented: boolean) =>
  `Bearer resource_metadata="${origin}${PROTECTED_RESOURCE}${path}"` +
  (presented ? ', error="invalid_token"' : "");

/** Metadata at the root of the instance. Everything else under `/.well-known/` doesn't exist. */
export function wellKnownRoutes({ appUrl }: { appUrl: string }) {
  const origin = appOrigin(appUrl);
  const resource = (path: string) => ({
    resource: `${origin}${path}`,
    authorization_servers: [origin],
    bearer_methods_supported: ["header"],
    resource_name: "Leeroy",
  });
  return new Hono()
    .get("/oauth-authorization-server", (c) =>
      c.json({
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/api/oauth/token`,
        registration_endpoint: `${origin}/api/oauth/register`,
        revocation_endpoint: `${origin}/api/oauth/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        revocation_endpoint_auth_methods_supported: ["none"],
        authorization_response_iss_parameter_supported: true,
      }),
    )
    .get("/oauth-protected-resource", (c) => c.json(resource("/api/v1/mcp")))
    .get("/oauth-protected-resource/api/v1/mcp", (c) => c.json(resource("/api/v1/mcp")))
    .get("/oauth-protected-resource/api/v1/mcp/:workspaceId{[0-9a-fA-F-]{36}}", (c) =>
      c.json(resource(`/api/v1/mcp/${c.req.param("workspaceId")}`)),
    )
    .all("*", (c) => c.json({ error: "not_found" }, 404));
}

const registration = z.object({
  redirect_uris: z.array(z.string()).min(1).max(MAX_REDIRECT_URIS),
  client_name: z.string().max(1000).optional(),
  grant_types: z.array(z.string()).max(10).optional(),
  response_types: z.array(z.string()).max(10).optional(),
});

/** A client's own name, without control or direction characters that could mislead. */
const clientName = (value: string | undefined) =>
  normalizeName((value ?? "").replace(/[\p{Cc}\p{Cf}]/gu, " "))?.slice(0, MAX_CLIENT_NAME_LENGTH) ||
  "MCP client";

/** The endpoints a client calls itself. */
export function oauthRoutes({ db }: { db: Database }) {
  const registrations = new SlidingWindowLimiter({
    windowMs: 3_600_000,
    limit: REGISTRATIONS_PER_HOUR,
  });
  const tokenRequests = new SlidingWindowLimiter({
    windowMs: 60_000,
    limit: TOKEN_REQUESTS_PER_MINUTE,
  });

  /** A 429 when the caller's address is over the limit, otherwise `null`. */
  function limited(c: Context, limiter: SlidingWindowLimiter) {
    const hit = limiter.tryAcquire(c.req.header(CLIENT_IP_HEADER) ?? "unknown");
    if (hit.allowed) return null;
    c.header("retry-after", String(Math.ceil(hit.retryAfterMs / 1000)));
    return c.json({ error: "rate_limited" as const }, 429);
  }

  const small = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: "invalid_request" }, 413),
  });

  /** The form fields of a token or revocation request (RFC 6749 §3.2). */
  async function form(c: Context) {
    const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/x-www-form-urlencoded") return null;
    return new URLSearchParams(await c.req.text());
  }

  return new Hono()
    .post("/register", small, async (c) => {
      const refused = limited(c, registrations);
      if (refused) return refused;
      const input = registration.safeParse(await c.req.json().catch(() => null));
      if (!input.success) return c.json({ error: "invalid_client_metadata" }, 400);
      const { redirect_uris: redirectUris, grant_types: grants, response_types } = input.data;
      if (!redirectUris.every(isAllowedRedirectUri)) {
        return c.json({ error: "invalid_redirect_uri" }, 400);
      }
      if (
        (grants && !grants.includes("authorization_code")) ||
        (response_types && !response_types.includes("code"))
      ) {
        return c.json({ error: "invalid_client_metadata" }, 400);
      }
      const client = await registerClient(db, {
        name: clientName(input.data.client_name),
        redirectUris,
      });
      c.header("cache-control", "no-store");
      return c.json(
        {
          client_id: client.id,
          client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
          client_name: client.name,
          redirect_uris: client.redirectUris,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          // Public clients only, whatever was asked for (RFC 7591 lets the server replace it).
          token_endpoint_auth_method: "none",
        },
        201,
      );
    })
    .post("/token", small, async (c) => {
      c.header("cache-control", "no-store");
      const refused = limited(c, tokenRequests);
      if (refused) return refused;
      const body = await form(c);
      if (!body) return c.json({ error: "invalid_request" }, 400);
      const clientId = body.get("client_id") ?? "";
      if (!(await findClient(db, clientId))) return c.json({ error: "invalid_client" }, 401);
      const grantType = body.get("grant_type");
      let tokens: Awaited<ReturnType<typeof exchangeCode>>;
      if (grantType === "authorization_code") {
        tokens = await exchangeCode(db, {
          clientId,
          code: body.get("code") ?? "",
          redirectUri: body.get("redirect_uri") ?? "",
          codeVerifier: body.get("code_verifier") ?? "",
        });
      } else if (grantType === "refresh_token") {
        tokens = await refreshTokens(db, {
          clientId,
          refreshToken: body.get("refresh_token") ?? "",
        });
      } else {
        return c.json({ error: "unsupported_grant_type" }, 400);
      }
      return tokens ? c.json(tokens) : c.json({ error: "invalid_grant" }, 400);
    })
    .post("/revoke", small, async (c) => {
      const refused = limited(c, tokenRequests);
      if (refused) return refused;
      const body = await form(c);
      if (!body) return c.json({ error: "invalid_request" }, 400);
      await revokeByClient(db, {
        token: body.get("token") ?? "",
        clientId: body.get("client_id") ?? "",
      });
      return c.body(null, 200);
    });
}

/** What the client put on the address of the consent page. */
const authorizationRequest = z.object({
  response_type: z.string().max(100).optional(),
  client_id: z.string().max(100).optional(),
  redirect_uri: z.string().max(2000).optional(),
  code_challenge: z.string().max(200).optional(),
  code_challenge_method: z.string().max(20).optional(),
  state: z.string().max(2000).optional(),
  resource: z.string().max(2000).optional(),
});

const consent = z.object({
  request: authorizationRequest,
  choice: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("new"),
      name: tokenName,
      identity: identityBody.shape.identity,
      grants: z
        .array(z.object({ workspaceId: z.string(), ...grantFields }))
        .min(1)
        .max(100),
    }),
    z.object({ kind: z.literal("reconnect"), tokenId: z.string() }),
  ]),
});

export function consentRoutes({
  db,
  appUrl,
  requireSession,
}: {
  db: Database;
  appUrl: string;
  requireSession: ReturnType<typeof authMiddleware>["requireSession"];
}) {
  const origin = appOrigin(appUrl);

  /**
   * The request if it may be consented to. Nothing is sent to the redirect address before both
   * the client and the address are known to belong together.
   */
  async function check(input: z.infer<typeof authorizationRequest>) {
    const client = await findClient(db, input.client_id ?? "");
    if (!client) return { error: "invalid_client" as const };
    const redirectUri = input.redirect_uri ?? "";
    if (!redirectUriMatches(client.redirectUris, redirectUri)) {
      return { error: "invalid_redirect_uri" as const };
    }
    if (input.response_type !== "code") return { error: "unsupported_response_type" as const };
    const codeChallenge = input.code_challenge ?? "";
    if (input.code_challenge_method !== "S256" || !isCodeChallenge(codeChallenge)) {
      return { error: "invalid_request" as const };
    }
    if (input.resource !== undefined && !isOwnResource(input.resource, origin)) {
      return { error: "invalid_target" as const };
    }
    return { client, redirectUri, codeChallenge, state: input.state };
  }

  function redirectTo(
    target: { redirectUri: string; state: string | undefined },
    result: Record<string, string>,
  ) {
    const url = new URL(target.redirectUri);
    for (const [key, value] of Object.entries(result)) url.searchParams.set(key, value);
    if (target.state !== undefined) url.searchParams.set("state", target.state);
    url.searchParams.set("iss", origin);
    return url.href;
  }

  return new Hono<SessionEnv>()
    .use("*", requireSession)
    .post("/request", jsonBody(authorizationRequest), async (c) => {
      const request = await check(c.req.valid("json"));
      if ("error" in request) return c.json({ error: request.error }, 400);
      const tokens = await listAccountTokens(db, c.get("user").id);
      return c.json({
        client: { name: request.client.name },
        redirectUri: request.redirectUri,
        /** The accesses that can be connected again. */
        accesses: tokens
          .filter((t) => t.oauth !== null && t.revokedAt === null)
          .map((t) => ({
            id: t.id,
            name: t.name,
            clientName: t.oauth?.clientName ?? null,
            lastUsedAt: t.lastUsedAt,
            workspaces: t.grants.map((g) => g.workspaceName),
          })),
      });
    })
    .post("/approve", jsonBody(consent), async (c) => {
      const userId = c.get("user").id;
      const { request: input, choice } = c.req.valid("json");
      const request = await check(input);
      if ("error" in request) return c.json({ error: request.error }, 400);

      let tokenId: string;
      if (choice.kind === "reconnect") {
        const found = await findAuthorization(db, userId, choice.tokenId);
        if (!found) return c.json({ error: "not_found" as const }, 404);
        tokenId = found.id;
      } else {
        if (new Set(choice.grants.map((g) => g.workspaceId)).size !== choice.grants.length) {
          return c.json({ error: "invalid_reference" as const, field: "grants" }, 400);
        }
        for (const grant of choice.grants) {
          const refused = await checkGrant(db, userId, grant);
          if (refused) return c.json(refused.body, refused.status);
        }
        const picture = choice.identity && decodePicture(choice.identity.picture);
        if (picture && "error" in picture) return c.json({ error: picture.error }, picture.status);
        const created = await createAuthorization(db, {
          userId,
          name: choice.name,
          clientId: request.client.id,
          grants: choice.grants,
        });
        if (!created) return c.json({ error: "not_found" as const }, 404);
        if (choice.identity && picture) {
          await setIdentity(db, userId, created, { name: choice.identity.name, picture });
        }
        tokenId = created;
      }
      const code = await issueCode(db, {
        tokenId,
        clientId: request.client.id,
        redirectUri: request.redirectUri,
        codeChallenge: request.codeChallenge,
      });
      return c.json({ redirectTo: redirectTo(request, { code }) });
    })
    .post("/deny", jsonBody(authorizationRequest), async (c) => {
      const request = await check(c.req.valid("json"));
      if ("error" in request) return c.json({ error: request.error }, 400);
      return c.json({ redirectTo: redirectTo(request, { error: "access_denied" }) });
    });
}

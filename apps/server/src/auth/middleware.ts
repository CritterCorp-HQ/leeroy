/**
 * Authorization building blocks for API routes.
 *
 * - {@link requireSession}: 401 unless the request carries a valid session cookie of an enabled
 *   account within the maximum session age (ADR 0024); sets `user` and `sessionId`. The account's
 *   state is read from the database on every request, so disabling takes effect immediately.
 * - {@link requireUser}: like requireSession, but on `/api/v1/` also an API token (ADR 0103).
 * - {@link requireInstanceOwner}: additionally 403 unless the user owns the installation.
 * - {@link requireWorkspaceRole}: for routes under `/workspaces/:workspaceId/...`. Resolves the workspace from
 *   the route, checks the user's `workspace_members.role` against a minimum (`viewer` < `editor` <
 *   `owner`) and sets `workspace` and `role`. A workspace the user is no member of answers **404**, the
 *   same as one that doesn't exist, so ids can't be probed; a member with too low a role gets 403.
 *   An API token additionally needs a grant for the workspace (404 without), and the claim must be
 *   in the grant and within the workspace's ceiling (ADR 0117).
 *
 * Every route that touches workspace data must go through `requireWorkspaceRole`:
 *
 * ```ts
 * new Hono<AuthEnv>()
 *   .get("/:workspaceId/items", requireWorkspaceRole("viewer"), (c) => { c.get("workspace").id … })
 *   .post("/:workspaceId/items", requireWorkspaceRole("editor"), …)
 * ```
 *
 * and scope all queries by `c.get("workspace").id`.
 */
import type { ApiClaim, AreaScope } from "@leeroy/core";
import { type AnyColumn, and, eq, exists, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { createMiddleware } from "hono/factory";
import type { Database } from "../db/client.ts";
import { workspaceMembers, workspaces } from "../db/schema.ts";
import { bearerToken, claimsBearer } from "../lib/bearer.ts";
import type { Auth } from "./auth.ts";
import { discardIfDead } from "./sessions.ts";
import {
  claimRefusal,
  type ResolvedGrant,
  type ResolvedToken,
  resolveGrant,
  resolveToken,
  type TokenRateLimiter,
} from "./tokens.ts";

export type MemberRole = "owner" | "editor" | "viewer";
export type InstanceRole = "owner" | "member";

const rank: Record<MemberRole, number> = { viewer: 0, editor: 1, owner: 2 };

/** Whether `role` is at least `minimum`. */
export const hasRole = (role: MemberRole, minimum: MemberRole) => rank[role] >= rank[minimum];

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  instanceRole: InstanceRole;
  /** Whether the user has to pass a second factor when signing in (ADR 0021). */
  twoFactorEnabled: boolean;
}

export interface SessionEnv {
  /** `sessionId` is the opaque id of the session row (not the token). */
  Variables: { user: SessionUser; sessionId: string };
}

/**
 * What domain routes see: the member a request acts as, and, for an API token (ADR 0103), the
 * token. A session request has no `token`.
 */
export interface ApiEnv {
  Variables: { user: SessionUser; token: ResolvedToken | undefined };
}

export interface WorkspaceEnv {
  Variables: {
    workspace: { id: string; name: string };
    role: MemberRole;
    /** The areas the request may reach; `null` is the whole workspace (always for a session). */
    areaScope: AreaScope;
    /** The token's grant for this workspace; unset for a session. */
    tokenGrant: ResolvedGrant | undefined;
  };
}

/**
 * What a route declares to be reachable with an API token: the claim it needs, and whether the
 * token must also be scoped to the whole workspace (it affects more than one area). A route that
 * declares nothing is for sessions only: tokens get 403 there.
 */
export type ApiAccess = ApiClaim | { claim: ApiClaim; wholeWorkspace: true };

const declared = new WeakMap<object, ApiAccess>();

/** What the route middleware `handler` declares for API tokens; `undefined`: sessions only. */
export const apiAccessOf = (handler: object) => declared.get(handler);

/** Where API tokens are accepted; they carry no cookie and so skip the CSRF check (ADR 0103). */
export const API_PREFIX = "/api/v1/";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const avatarViewer = alias(workspaceMembers, "avatar_viewer");

/** Account pictures are visible to the account itself and people in any shared workspace. */
export function canSeeAccountPicture(
  db: Pick<Database, "select">,
  userId: AnyColumn,
  viewerId: string,
) {
  const sharedWorkspace = db
    .select({ id: avatarViewer.workspaceId })
    .from(avatarViewer)
    .innerJoin(workspaceMembers, eq(avatarViewer.workspaceId, workspaceMembers.workspaceId))
    .where(and(eq(avatarViewer.userId, viewerId), eq(workspaceMembers.userId, userId)));
  return or(eq(userId, viewerId), exists(sharedWorkspace));
}

export function authMiddleware({
  auth,
  db,
  tokenLimiter,
}: {
  auth: Auth;
  db: Database;
  tokenLimiter?: TokenRateLimiter | undefined;
}) {
  /** The signed-in user of the cookie, or `null`. The account's state comes from the database. */
  async function sessionOf(headers: Headers) {
    const session = await auth.api.getSession({ headers });
    // Never trust anything cached: the account's state comes from the database on every request.
    if (!session || (await discardIfDead(db, session))) return null;
    const { id, name, email } = session.user;
    const instanceRole = (session.user as { instanceRole?: string }).instanceRole;
    const user: SessionUser = {
      id,
      name,
      email,
      instanceRole: instanceRole === "owner" ? "owner" : "member",
      twoFactorEnabled: session.user.twoFactorEnabled === true,
    };
    return { user, sessionId: session.session.id };
  }

  const requireSession = createMiddleware<SessionEnv>(async (c, next) => {
    const session = await sessionOf(c.req.raw.headers);
    if (!session) return c.json({ error: "unauthorized" as const }, 401);
    c.set("sessionId", session.sessionId);
    c.set("user", session.user);
    await next();
  });

  /**
   * For routes that an API token may reach as well: a session cookie, or on `/api/v1/` an
   * `Authorization: Bearer` token. With a bearer header only the token counts, never a cookie
   * sent along. Resolves once per request, the routers of `/workspaces` all call it.
   */
  const requireUser = createMiddleware<ApiEnv>(async (c, next) => {
    if (c.get("user")) return next();
    const secret = bearerToken(c.req.raw.headers);
    if (secret === null) {
      // A bearer header that can't be read is refused, never answered with the cookie.
      if (claimsBearer(c.req.raw.headers)) return c.json({ error: "unauthorized" as const }, 401);
      const session = await sessionOf(c.req.raw.headers);
      if (!session) return c.json({ error: "unauthorized" as const }, 401);
      c.set("user", session.user);
      return next();
    }
    if (!c.req.path.startsWith(API_PREFIX)) return c.json({ error: "unauthorized" as const }, 401);
    const token = await resolveToken(db, secret);
    if (!token) return c.json({ error: "unauthorized" as const }, 401);
    const wait = tokenLimiter?.hit(token.id) ?? null;
    if (wait !== null) {
      c.header("retry-after", String(wait));
      return c.json({ error: "rate_limited" as const }, 429);
    }
    c.set("token", token);
    c.set("user", { ...token.user, twoFactorEnabled: false });
    return next();
  });

  const requireInstanceOwner = createMiddleware<SessionEnv>(async (c, next) => {
    if (c.get("user").instanceRole !== "owner") {
      return c.json({ error: "forbidden" as const }, 403);
    }
    await next();
  });

  /**
   * Use after {@link requireUser}. `api` says what an API token needs here (see {@link ApiAccess});
   * this is the one place where a token's grant, the ceiling, claims and scope are checked.
   */
  function requireWorkspaceRole(minimum: MemberRole, api?: ApiAccess, param = "workspaceId") {
    const middleware = createMiddleware<ApiEnv & WorkspaceEnv>(async (c, next) => {
      const workspaceId = c.req.param(param);
      if (!workspaceId || !uuid.test(workspaceId))
        return c.json({ error: "not_found" as const }, 404);
      const token = c.get("token");
      let grant: ResolvedGrant | undefined;
      let workspace: { id: string; name: string };
      let role: MemberRole;
      if (token) {
        const found = await resolveGrant(db, token.id, workspaceId);
        if (!found) return c.json({ error: "not_found" as const }, 404);
        if (!api) return c.json({ error: "forbidden" as const }, 403);
        const { claim, wholeWorkspace } =
          typeof api === "string" ? { claim: api, wholeWorkspace: false } : api;
        const refused = claimRefusal(found, claim);
        if (refused) return c.json(refused, 403);
        if (wholeWorkspace && found.scope !== null)
          return c.json({ error: "scope_too_narrow" as const }, 403);
        grant = found;
        ({ workspace, role } = found);
      } else {
        const [row] = await db
          .select({
            id: workspaces.id,
            name: workspaces.name,
            role: workspaceMembers.role,
          })
          .from(workspaceMembers)
          .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
          .where(
            and(
              eq(workspaceMembers.workspaceId, workspaceId),
              eq(workspaceMembers.userId, c.get("user").id),
            ),
          );
        if (!row) return c.json({ error: "not_found" as const }, 404);
        workspace = { id: row.id, name: row.name };
        role = row.role;
      }
      if (!hasRole(role, minimum)) return c.json({ error: "forbidden" as const }, 403);
      c.set("workspace", workspace);
      c.set("role", role);
      c.set("areaScope", grant ? grant.scope : null);
      c.set("tokenGrant", grant);
      await next();
    });
    // Lets the API description list exactly what the routes declare (openapi.ts).
    if (api) declared.set(middleware, api);
    return middleware;
  }

  return { requireSession, requireUser, requireInstanceOwner, requireWorkspaceRole };
}

/**
 * API tokens (ADR 0103): creating, listing, revoking and resolving them. A token is
 * `lrt_` + 256 random bits (base64url), shown once; only its SHA-256 is stored. Who a token acts
 * as and what it may do is decided per request in `middleware.ts`.
 */
import { createHash, randomBytes } from "node:crypto";
import { type ApiClaim, type AreaScope, looksLikeToken, TOKEN_PREFIX } from "@leeroy/core";
import { and, eq, inArray, isNull, lt, or } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { apiTokenAreas, apiTokens, areas, users, workspaceMembers } from "../db/schema.ts";

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** How often `last used` is written at most, so reading doesn't mean writing on every request. */
const LAST_USED_RESOLUTION_MS = 60_000;

export interface NewToken {
  workspaceId: string;
  userId: string;
  name: string;
  claims: ApiClaim[];
  /** `null`: the whole workspace. */
  areaIds: string[] | null;
  expiresAt: Date | null;
}

/** Stores a token and returns its id and the secret, which can never be read again. */
export async function createToken(db: Database, input: NewToken) {
  const secret = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const id = await db.transaction(async (tx) => {
    // Serialize issuance with membership deletion, which revokes tokens after deleting the row.
    const [member] = await tx
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, input.workspaceId),
          eq(workspaceMembers.userId, input.userId),
        ),
      )
      .for("key share");
    if (!member) return null;
    const [row] = await tx
      .insert(apiTokens)
      .values({
        workspaceId: input.workspaceId,
        userId: input.userId,
        name: input.name,
        tokenHash: hash(secret),
        prefix: secret.slice(0, TOKEN_PREFIX.length + 6),
        claims: [...new Set(input.claims)],
        allAreas: input.areaIds === null,
        expiresAt: input.expiresAt,
      })
      .returning({ id: apiTokens.id });
    if (!row) throw new Error("token insert returned no row");
    if (input.areaIds && input.areaIds.length > 0) {
      await tx.insert(apiTokenAreas).values(
        [...new Set(input.areaIds)].map((areaId) => ({
          workspaceId: input.workspaceId,
          tokenId: row.id,
          areaId,
        })),
      );
    }
    return row.id;
  });
  return id === null ? null : { id, secret };
}

export interface TokenSummary {
  id: string;
  name: string;
  prefix: string;
  claims: string[];
  /** `null`: the whole workspace. */
  areaIds: string[] | null;
  userId: string;
  userName: string;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

/** The workspace's tokens, newest first; `userId` limits the list to one member's tokens. */
export async function listTokens(
  db: Database,
  workspaceId: string,
  userId?: string,
): Promise<TokenSummary[]> {
  const rows = await db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
      claims: apiTokens.claims,
      allAreas: apiTokens.allAreas,
      userId: apiTokens.userId,
      userName: users.name,
      expiresAt: apiTokens.expiresAt,
      lastUsedAt: apiTokens.lastUsedAt,
      revokedAt: apiTokens.revokedAt,
      createdAt: apiTokens.createdAt,
    })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(
      and(
        eq(apiTokens.workspaceId, workspaceId),
        ...(userId ? [eq(apiTokens.userId, userId)] : []),
      ),
    )
    .orderBy(apiTokens.createdAt);
  const scoped = rows.filter((row) => !row.allAreas).map((row) => row.id);
  const links =
    scoped.length === 0
      ? []
      : await db
          .select({ tokenId: apiTokenAreas.tokenId, areaId: apiTokenAreas.areaId })
          .from(apiTokenAreas)
          .where(inArray(apiTokenAreas.tokenId, scoped));
  return rows
    .map(({ allAreas, ...row }) => ({
      ...row,
      areaIds: allAreas ? null : links.filter((l) => l.tokenId === row.id).map((l) => l.areaId),
    }))
    .reverse();
}

/** Revokes a token of the workspace (and, with `userId`, of that member). False if there is none. */
export async function revokeToken(
  db: Database,
  workspaceId: string,
  tokenId: string,
  userId?: string,
): Promise<boolean> {
  const done = await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(apiTokens.workspaceId, workspaceId),
        eq(apiTokens.id, tokenId),
        isNull(apiTokens.revokedAt),
        ...(userId ? [eq(apiTokens.userId, userId)] : []),
      ),
    )
    .returning({ id: apiTokens.id });
  return done.length > 0;
}

export interface ResolvedToken {
  id: string;
  workspaceId: string;
  claims: ReadonlySet<string>;
  scope: AreaScope;
  user: { id: string; name: string; email: string; instanceRole: "owner" | "member" };
}

/**
 * The token behind a bearer secret, or `null` when it is unknown, revoked, expired, or its
 * member is disabled or no longer belongs to the workspace. Notes the use.
 */
export async function resolveToken(
  db: Database,
  secret: string,
  now = new Date(),
): Promise<ResolvedToken | null> {
  if (!looksLikeToken(secret)) return null;
  const [row] = await db
    .select({
      id: apiTokens.id,
      workspaceId: apiTokens.workspaceId,
      claims: apiTokens.claims,
      allAreas: apiTokens.allAreas,
      expiresAt: apiTokens.expiresAt,
      revokedAt: apiTokens.revokedAt,
      lastUsedAt: apiTokens.lastUsedAt,
      userId: users.id,
      userName: users.name,
      email: users.email,
      instanceRole: users.instanceRole,
      disabledAt: users.disabledAt,
    })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, apiTokens.workspaceId),
        eq(workspaceMembers.userId, apiTokens.userId),
      ),
    )
    .where(eq(apiTokens.tokenHash, hash(secret)));
  if (!row || row.revokedAt || row.disabledAt) return null;
  if (row.expiresAt && row.expiresAt <= now) return null;

  let scope: AreaScope = null;
  if (!row.allAreas) {
    const links = await db
      .select({ areaId: apiTokenAreas.areaId })
      .from(apiTokenAreas)
      .innerJoin(areas, eq(areas.id, apiTokenAreas.areaId))
      .where(eq(apiTokenAreas.tokenId, row.id));
    scope = new Set(links.map((l) => l.areaId));
  }

  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS) {
    await db
      .update(apiTokens)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(apiTokens.id, row.id),
          or(
            isNull(apiTokens.lastUsedAt),
            lt(apiTokens.lastUsedAt, new Date(now.getTime() - LAST_USED_RESOLUTION_MS)),
          ),
        ),
      );
  }
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    claims: new Set(row.claims),
    scope,
    user: {
      id: row.userId,
      name: row.userName,
      email: row.email,
      instanceRole: row.instanceRole === "owner" ? "owner" : "member",
    },
  };
}

/** Fixed-window limiter per token, in memory (one server process). */
export function tokenRateLimiter({ limit, windowMs }: { limit: number; windowMs: number }) {
  const windows = new Map<string, { start: number; count: number }>();
  return {
    /** Seconds to wait when `key` is over the limit, otherwise `null`. */
    hit(key: string, now = Date.now()): number | null {
      if (windows.size > 10_000) {
        for (const [k, w] of windows) if (now - w.start >= windowMs) windows.delete(k);
      }
      const current = windows.get(key);
      if (!current || now - current.start >= windowMs) {
        windows.set(key, { start: now, count: 1 });
        return null;
      }
      current.count += 1;
      return current.count > limit ? Math.ceil((current.start + windowMs - now) / 1000) : null;
    },
  };
}
export type TokenRateLimiter = ReturnType<typeof tokenRateLimiter>;

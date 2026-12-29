/**
 * API tokens (ADR 0103, 0117): creating, listing, renewing, revoking and resolving them, and their
 * grants per workspace. A token is `lrt_` + 256 random bits (base64url), shown once; only its
 * SHA-256 is stored. What a token may do in a workspace is decided per request in `middleware.ts`.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  type ApiClaim,
  type AreaScope,
  claimsAboveCeiling,
  effectiveClaims,
  type IdentityIcon,
  looksLikeToken,
  TOKEN_PREFIX,
} from "@leeroy/core";
import { and, asc, desc, eq, exists, gt, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { identityPictureUrl } from "../activity/identities.ts";
import type { Database } from "../db/client.ts";
import {
  activityEntries,
  apiTokenAreas,
  apiTokenCeilings,
  apiTokenGrants,
  apiTokenPictures,
  apiTokens,
  areas,
  comments,
  oauthClients,
  oauthTokens,
  users,
  workspaceMembers,
  workspaces,
} from "../db/schema.ts";
import { AUTHORIZATION_IDLE_DAYS, looksLikeAccessToken } from "../oauth/rules.ts";

export const hashSecret = (token: string) => createHash("sha256").update(token).digest("hex");

/** When an OAuth authorization used `now` ends (ADR 0119). */
export const authorizationExpiry = (now: Date) =>
  new Date(now.getTime() + AUTHORIZATION_IDLE_DAYS * 86_400_000);

/** How often `last used` is written at most, so reading doesn't mean writing on every request. */
const LAST_USED_RESOLUTION_MS = 60_000;

const stale = (lastUsedAt: Date | null, now: Date) =>
  !lastUsedAt || now.getTime() - lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS;

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Reader = Pick<Database, "select">;

export interface GrantInput {
  workspaceId: string;
  claims: ApiClaim[];
  /** `null`: the whole workspace. */
  areaIds: string[] | null;
}

function newSecret(lifetimeDays: number | null) {
  const secret = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return {
    secret,
    columns: {
      tokenHash: hashSecret(secret),
      prefix: secret.slice(0, TOKEN_PREFIX.length + 6),
      lifetimeDays,
      expiresAt: lifetimeDays ? new Date(Date.now() + lifetimeDays * 86_400_000) : null,
    },
  };
}

/** Locks the memberships, to serialize with their deletion (which deletes the grants). */
async function lockMemberships(tx: Tx, userId: string, workspaceIds: string[]) {
  const rows = await tx
    .select({ workspaceId: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(
      and(eq(workspaceMembers.userId, userId), inArray(workspaceMembers.workspaceId, workspaceIds)),
    )
    .for("key share");
  return rows.length === new Set(workspaceIds).size;
}

/** Writes a grant, replacing the one the token already has for that workspace. */
async function writeGrant(tx: Tx, tokenId: string, userId: string, grant: GrantInput) {
  const values = {
    claims: [...new Set(grant.claims)],
    allAreas: grant.areaIds === null,
  };
  await tx
    .insert(apiTokenGrants)
    .values({ workspaceId: grant.workspaceId, tokenId, userId, ...values })
    .onConflictDoUpdate({
      target: [apiTokenGrants.tokenId, apiTokenGrants.workspaceId],
      set: values,
    });
  await tx
    .delete(apiTokenAreas)
    .where(
      and(eq(apiTokenAreas.tokenId, tokenId), eq(apiTokenAreas.workspaceId, grant.workspaceId)),
    );
  if (grant.areaIds && grant.areaIds.length > 0) {
    await tx.insert(apiTokenAreas).values(
      [...new Set(grant.areaIds)].map((areaId) => ({
        workspaceId: grant.workspaceId,
        tokenId,
        areaId,
      })),
    );
  }
}

/**
 * Stores a token with its grants and returns its id and the secret, which can never be read again.
 * `null` when the account left one of the workspaces meanwhile.
 */
export async function createToken(
  db: Database,
  input: { userId: string; name: string; lifetimeDays: number | null; grants: GrantInput[] },
) {
  const { secret, columns } = newSecret(input.lifetimeDays);
  const id = await insertToken(db, input, columns);
  return id === null ? null : { id, secret };
}

/** Stores an OAuth authorization (ADR 0119): an entry like a token, without a static secret. */
export async function createAuthorization(
  db: Database,
  input: { userId: string; name: string; clientId: string; grants: GrantInput[] },
) {
  return insertToken(db, input, {
    oauthClientId: input.clientId,
    expiresAt: authorizationExpiry(new Date()),
  });
}

async function insertToken(
  db: Database,
  input: { userId: string; name: string; grants: GrantInput[] },
  columns: Partial<typeof apiTokens.$inferInsert>,
) {
  return db.transaction(async (tx) => {
    const workspaceIds = input.grants.map((g) => g.workspaceId);
    if (!(await lockMemberships(tx, input.userId, workspaceIds))) return null;
    const [row] = await tx
      .insert(apiTokens)
      .values({ userId: input.userId, name: input.name, ...columns })
      .returning({ id: apiTokens.id });
    if (!row) throw new Error("token insert returned no row");
    for (const grant of input.grants) await writeGrant(tx, row.id, input.userId, grant);
    return row.id;
  });
}

/** A token of the account that isn't revoked, locked for the rest of the transaction. */
async function lockOwnToken(tx: Tx, userId: string, tokenId: string) {
  const [row] = await tx
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .where(
      and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)),
    )
    .for("update");
  return row !== undefined;
}

/** Adds or changes the grant of one of the account's tokens. False if there is no such token. */
export async function setGrant(db: Database, userId: string, tokenId: string, grant: GrantInput) {
  return db.transaction(async (tx) => {
    if (!(await lockMemberships(tx, userId, [grant.workspaceId]))) return false;
    if (!(await lockOwnToken(tx, userId, tokenId))) return false;
    await writeGrant(tx, tokenId, userId, grant);
    return true;
  });
}

/** Removes a grant of the workspace (and, with `userId`, of that member). False if there is none. */
export async function removeGrant(
  db: Database,
  workspaceId: string,
  tokenId: string,
  userId?: string,
) {
  const done = await db
    .delete(apiTokenGrants)
    .where(
      and(
        eq(apiTokenGrants.workspaceId, workspaceId),
        eq(apiTokenGrants.tokenId, tokenId),
        ...(userId ? [eq(apiTokenGrants.userId, userId)] : []),
      ),
    )
    .returning({ tokenId: apiTokenGrants.tokenId });
  return done.length > 0;
}

/**
 * Gives the token a new secret and lifetime; the old secret stops working at once. Also for an
 * expired token, never for a revoked one.
 */
export async function renewToken(
  db: Database,
  userId: string,
  tokenId: string,
  lifetimeDays: number | null,
) {
  const { secret, columns } = newSecret(lifetimeDays);
  const done = await db
    .update(apiTokens)
    .set({ ...columns, lastUsedAt: null })
    .where(
      and(
        eq(apiTokens.id, tokenId),
        eq(apiTokens.userId, userId),
        isNull(apiTokens.revokedAt),
        // An OAuth authorization never gets a static secret.
        isNotNull(apiTokens.tokenHash),
      ),
    )
    .returning({ id: apiTokens.id });
  return done.length > 0 ? { id: tokenId, secret } : null;
}

/** Revokes one of the account's tokens, for good. False if there is none. */
export async function revokeToken(db: Database, userId: string, tokenId: string) {
  const done = await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)),
    )
    .returning({ id: apiTokens.id });
  return done.length > 0;
}

export type IdentityPicture =
  | { kind: "keep" }
  | { kind: "none" }
  | { kind: "icon"; icon: IdentityIcon }
  | { kind: "upload"; contentType: string; bytes: Buffer };

/**
 * Lets the token act under an identity, or (`null`) as its member again; the picture stays then,
 * for the entries already made. False if there is no such token.
 */
export async function setIdentity(
  db: Database,
  userId: string,
  tokenId: string,
  identity: { name: string; picture: IdentityPicture } | null,
) {
  return db.transaction(async (tx) => {
    if (!(await lockOwnToken(tx, userId, tokenId))) return false;
    if (identity === null) {
      await tx.update(apiTokens).set({ identityName: null }).where(eq(apiTokens.id, tokenId));
      return true;
    }
    const { name, picture } = identity;
    await tx
      .update(apiTokens)
      .set({
        identityName: name,
        ...(picture.kind !== "keep" && {
          identityIcon: picture.kind === "icon" ? picture.icon : null,
        }),
      })
      .where(eq(apiTokens.id, tokenId));
    if (picture.kind === "none" || picture.kind === "icon") {
      await tx.delete(apiTokenPictures).where(eq(apiTokenPictures.tokenId, tokenId));
    }
    if (picture.kind === "upload") {
      const values = {
        contentType: picture.contentType,
        bytes: picture.bytes,
        updatedAt: new Date(),
      };
      await tx
        .insert(apiTokenPictures)
        .values({ tokenId, ...values })
        .onConflictDoUpdate({ target: apiTokenPictures.tokenId, set: values });
    }
    return true;
  });
}

/**
 * The uploaded picture of a token's identity, for people who may see it: the token's account, and
 * members of a workspace with an entry or comment the identity appears on.
 */
export async function identityPicture(db: Database, tokenId: string, viewerId: string) {
  const appearsIn = (table: typeof activityEntries | typeof comments) =>
    exists(
      db
        .select({ id: table.id })
        .from(table)
        .innerJoin(
          workspaceMembers,
          and(
            eq(workspaceMembers.workspaceId, table.workspaceId),
            eq(workspaceMembers.userId, viewerId),
          ),
        )
        .where(and(eq(table.apiTokenId, tokenId), isNotNull(table.identityName))),
    );
  const [row] = await db
    .select({
      contentType: apiTokenPictures.contentType,
      bytes: apiTokenPictures.bytes,
      updatedAt: apiTokenPictures.updatedAt,
    })
    .from(apiTokenPictures)
    .innerJoin(apiTokens, eq(apiTokens.id, apiTokenPictures.tokenId))
    .where(
      and(
        eq(apiTokenPictures.tokenId, tokenId),
        or(eq(apiTokens.userId, viewerId), appearsIn(activityEntries), appearsIn(comments)),
      ),
    );
  return row ?? null;
}

/** The ceiling of a workspace; `null` allows everything. */
export async function ceilingOf(db: Reader, workspaceId: string): Promise<string[] | null> {
  const [row] = await db
    .select({ claims: apiTokenCeilings.claims })
    .from(apiTokenCeilings)
    .where(eq(apiTokenCeilings.workspaceId, workspaceId));
  return row?.claims ?? null;
}

export async function setCeiling(db: Database, workspaceId: string, claims: ApiClaim[]) {
  const values = { claims: [...new Set(claims)], updatedAt: new Date() };
  await db
    .insert(apiTokenCeilings)
    .values({ workspaceId, ...values })
    .onConflictDoUpdate({ target: apiTokenCeilings.workspaceId, set: values });
}

/** The areas of grants that aren't for the whole workspace, as `areaIdsOf(tokenId, workspaceId)`. */
async function grantAreas(db: Reader, tokenIds: string[]) {
  const rows =
    tokenIds.length === 0
      ? []
      : await db
          .select({
            tokenId: apiTokenAreas.tokenId,
            workspaceId: apiTokenAreas.workspaceId,
            areaId: apiTokenAreas.areaId,
          })
          .from(apiTokenAreas)
          .where(inArray(apiTokenAreas.tokenId, tokenIds));
  return (tokenId: string, workspaceId: string) =>
    rows.filter((r) => r.tokenId === tokenId && r.workspaceId === workspaceId).map((r) => r.areaId);
}

const grantColumns = {
  tokenId: apiTokenGrants.tokenId,
  workspaceId: apiTokenGrants.workspaceId,
  workspaceName: workspaces.name,
  role: workspaceMembers.role,
  claims: apiTokenGrants.claims,
  allAreas: apiTokenGrants.allAreas,
  lastUsedAt: apiTokenGrants.lastUsedAt,
  ceiling: apiTokenCeilings.claims,
};

/** Grants with their workspace, the member's role there and the ceiling. */
const selectGrants = (db: Reader) =>
  db
    .select(grantColumns)
    .from(apiTokenGrants)
    .innerJoin(workspaces, eq(workspaces.id, apiTokenGrants.workspaceId))
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, apiTokenGrants.workspaceId),
        eq(workspaceMembers.userId, apiTokenGrants.userId),
      ),
    )
    .leftJoin(apiTokenCeilings, eq(apiTokenCeilings.workspaceId, apiTokenGrants.workspaceId));

/** The account's tokens with their grants, newest first. */
export async function listAccountTokens(db: Database, userId: string) {
  const tokens = await db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
      lifetimeDays: apiTokens.lifetimeDays,
      expiresAt: apiTokens.expiresAt,
      lastUsedAt: apiTokens.lastUsedAt,
      revokedAt: apiTokens.revokedAt,
      createdAt: apiTokens.createdAt,
      identityName: apiTokens.identityName,
      identityIcon: apiTokens.identityIcon,
      pictureAt: apiTokenPictures.updatedAt,
      tokenHash: apiTokens.tokenHash,
      clientName: oauthClients.name,
    })
    .from(apiTokens)
    .leftJoin(apiTokenPictures, eq(apiTokenPictures.tokenId, apiTokens.id))
    .leftJoin(oauthClients, eq(oauthClients.id, apiTokens.oauthClientId))
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.createdAt));
  const grants = await selectGrants(db)
    .where(eq(apiTokenGrants.userId, userId))
    .orderBy(asc(workspaces.createdAt));
  const areaIdsOf = await grantAreas(
    db,
    tokens.map((t) => t.id),
  );
  return tokens.map(
    ({ identityName, identityIcon, pictureAt, tokenHash, clientName, ...token }) => ({
      ...token,
      /** Set for an OAuth authorization (ADR 0119), with the client it is connected to. */
      oauth: tokenHash === null ? { clientName } : null,
      /** `null`: the token acts as its member. */
      identity:
        identityName === null
          ? null
          : {
              name: identityName,
              icon: identityIcon,
              image: pictureAt ? identityPictureUrl(token.id, pictureAt) : null,
            },
      grants: grants
        .filter((g) => g.tokenId === token.id)
        .map(({ tokenId, allAreas, ceiling, role: _role, ...g }) => ({
          ...g,
          areaIds: allAreas ? null : areaIdsOf(tokenId, g.workspaceId),
          /** Claims the grant has that the workspace's ceiling doesn't allow (now). */
          limited: claimsAboveCeiling(g.claims, ceiling),
        })),
    }),
  );
}

/**
 * The grants for a workspace, for its owners: nothing about a token beyond its name, member and
 * what it has here (ADR 0117). Revoked tokens are left out.
 */
export async function listWorkspaceGrants(db: Database, workspaceId: string) {
  const rows = await db
    .select({
      tokenId: apiTokenGrants.tokenId,
      name: apiTokens.name,
      userId: apiTokenGrants.userId,
      userName: users.name,
      claims: apiTokenGrants.claims,
      allAreas: apiTokenGrants.allAreas,
      lastUsedAt: apiTokenGrants.lastUsedAt,
    })
    .from(apiTokenGrants)
    .innerJoin(apiTokens, eq(apiTokens.id, apiTokenGrants.tokenId))
    .innerJoin(users, eq(users.id, apiTokenGrants.userId))
    .where(and(eq(apiTokenGrants.workspaceId, workspaceId), isNull(apiTokens.revokedAt)))
    .orderBy(desc(apiTokenGrants.createdAt));
  const areaIdsOf = await grantAreas(
    db,
    rows.map((r) => r.tokenId),
  );
  const ceiling = await ceilingOf(db, workspaceId);
  return rows.map(({ allAreas, ...row }) => ({
    ...row,
    areaIds: allAreas ? null : areaIdsOf(row.tokenId, workspaceId),
    limited: claimsAboveCeiling(row.claims, ceiling),
  }));
}

/** The workspaces a token reaches, with what it may do in each right now. */
export async function tokenWorkspaces(db: Database, tokenId: string) {
  const grants = await selectGrants(db)
    .where(eq(apiTokenGrants.tokenId, tokenId))
    .orderBy(asc(workspaces.createdAt));
  const areaIdsOf = await grantAreas(db, [tokenId]);
  return grants.map((g) => ({
    id: g.workspaceId,
    name: g.workspaceName,
    role: g.role,
    claims: effectiveClaims(g.claims, g.ceiling, g.role),
    areaIds: g.allAreas ? null : areaIdsOf(tokenId, g.workspaceId),
  }));
}

export interface ResolvedGrant {
  workspace: { id: string; name: string };
  role: "owner" | "editor" | "viewer";
  claims: ReadonlySet<string>;
  /** `null` allows everything. */
  ceiling: ReadonlySet<string> | null;
  scope: AreaScope;
}

/** The token's grant for a workspace, or `null`: the workspace doesn't exist for it. Notes the use. */
export async function resolveGrant(
  db: Database,
  tokenId: string,
  workspaceId: string,
  now = new Date(),
): Promise<ResolvedGrant | null> {
  const [row] = await selectGrants(db).where(
    and(eq(apiTokenGrants.tokenId, tokenId), eq(apiTokenGrants.workspaceId, workspaceId)),
  );
  if (!row) return null;

  let scope: AreaScope = null;
  if (!row.allAreas) {
    const links = await db
      .select({ areaId: apiTokenAreas.areaId })
      .from(apiTokenAreas)
      .innerJoin(areas, eq(areas.id, apiTokenAreas.areaId))
      .where(
        and(eq(apiTokenAreas.tokenId, tokenId), eq(apiTokenAreas.workspaceId, row.workspaceId)),
      );
    scope = new Set(links.map((l) => l.areaId));
  }

  if (stale(row.lastUsedAt, now)) {
    await db
      .update(apiTokenGrants)
      .set({ lastUsedAt: now })
      .where(
        and(eq(apiTokenGrants.tokenId, tokenId), eq(apiTokenGrants.workspaceId, row.workspaceId)),
      );
  }
  return {
    workspace: { id: row.workspaceId, name: row.workspaceName },
    role: row.role,
    claims: new Set(row.claims),
    ceiling: row.ceiling === null ? null : new Set(row.ceiling),
    scope,
  };
}

/** The error of a claim the grant has but the workspace doesn't allow (any more). */
export const claimNotAllowed = (claim: ApiClaim) => ({
  error: "claim_not_allowed" as const,
  claim,
  message: `This workspace doesn't allow the claim \`${claim}\` for API tokens.`,
});

/** Why the grant doesn't cover `claim`, as the body of a 403; `null` when it does. */
export function claimRefusal(grant: ResolvedGrant, claim: ApiClaim) {
  if (!grant.claims.has(claim)) return { error: "missing_claim" as const, claim };
  if (grant.ceiling && !grant.ceiling.has(claim)) return claimNotAllowed(claim);
  return null;
}

export interface ResolvedToken {
  id: string;
  user: { id: string; name: string; email: string; instanceRole: "owner" | "member" };
}

/**
 * The token behind a bearer secret (an API token or an OAuth access token), or `null` when it is
 * unknown, revoked, expired, or its account is disabled. Says nothing about workspaces, see
 * {@link resolveGrant}. Notes the use.
 */
export async function resolveToken(
  db: Database,
  secret: string,
  now = new Date(),
): Promise<ResolvedToken | null> {
  const oauth = looksLikeAccessToken(secret);
  if (!oauth && !looksLikeToken(secret)) return null;
  const columns = {
    id: apiTokens.id,
    expiresAt: apiTokens.expiresAt,
    revokedAt: apiTokens.revokedAt,
    lastUsedAt: apiTokens.lastUsedAt,
    userId: users.id,
    userName: users.name,
    email: users.email,
    instanceRole: users.instanceRole,
    disabledAt: users.disabledAt,
  };
  const [row] = oauth
    ? await db
        .select(columns)
        .from(oauthTokens)
        .innerJoin(apiTokens, eq(apiTokens.id, oauthTokens.tokenId))
        .innerJoin(users, eq(users.id, apiTokens.userId))
        .where(
          and(
            eq(oauthTokens.tokenHash, hashSecret(secret)),
            eq(oauthTokens.kind, "access"),
            gt(oauthTokens.expiresAt, now),
          ),
        )
    : await db
        .select(columns)
        .from(apiTokens)
        .innerJoin(users, eq(users.id, apiTokens.userId))
        .where(eq(apiTokens.tokenHash, hashSecret(secret)));
  if (!row || row.revokedAt || row.disabledAt) return null;
  if (row.expiresAt && row.expiresAt <= now) return null;

  if (stale(row.lastUsedAt, now)) {
    await db
      .update(apiTokens)
      .set({ lastUsedAt: now, ...(oauth && { expiresAt: authorizationExpiry(now) }) })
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

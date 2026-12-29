/**
 * The OAuth authorization server for MCP clients (ADR 0119): registrations, codes and tokens. An
 * authorization is a row in `api_tokens` without a static secret; grants, ceilings, identity and
 * revocation are those of API tokens. Secrets are stored as their SHA-256 only.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, inArray, isNull, lt } from "drizzle-orm";
import { authorizationExpiry, hashSecret } from "../auth/tokens.ts";
import type { Database } from "../db/client.ts";
import { apiTokens, oauthClients, oauthCodes, oauthTokens, users } from "../db/schema.ts";
import { isUuid } from "../lib/uuid.ts";
import {
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKEN_SECONDS,
  AUTHORIZATION_CODE_SECONDS,
  isCodeVerifier,
  looksLikeAccessToken,
  looksLikeRefreshToken,
  REFRESH_REUSE_GRACE_SECONDS,
  REFRESH_TOKEN_PREFIX,
  UNUSED_CLIENT_HOURS,
} from "./rules.ts";

/** Never authorized registrations kept at most; the oldest make room. */
export const MAX_UNUSED_CLIENTS = 1000;

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

const secret = (prefix = "") => `${prefix}${randomBytes(32).toString("base64url")}`;
const after = (now: Date, seconds: number) => new Date(now.getTime() + seconds * 1000);
const unusedBefore = (now: Date) => after(now, -UNUSED_CLIENT_HOURS * 3600);

export async function registerClient(
  db: Database,
  input: { name: string; redirectUris: string[] },
  now = new Date(),
) {
  await db
    .delete(oauthClients)
    .where(
      and(isNull(oauthClients.lastAuthorizedAt), lt(oauthClients.createdAt, unusedBefore(now))),
    );
  const unused = await db
    .select({ id: oauthClients.id })
    .from(oauthClients)
    .where(isNull(oauthClients.lastAuthorizedAt))
    .orderBy(asc(oauthClients.createdAt));
  const excess = unused.slice(0, Math.max(0, unused.length - MAX_UNUSED_CLIENTS + 1));
  if (excess.length > 0) {
    await db.delete(oauthClients).where(
      inArray(
        oauthClients.id,
        excess.map((c) => c.id),
      ),
    );
  }
  const [row] = await db
    .insert(oauthClients)
    .values({ ...input, createdAt: now })
    .returning();
  if (!row) throw new Error("client insert returned no row");
  return row;
}

/** A registered client that hasn't expired unused, or `null`. */
export async function findClient(db: Database, clientId: string, now = new Date()) {
  if (!isUuid(clientId)) return null;
  const [row] = await db.select().from(oauthClients).where(eq(oauthClients.id, clientId));
  if (!row) return null;
  if (!row.lastAuthorizedAt && row.createdAt < unusedBefore(now)) return null;
  return row;
}

/** The account's authorizations a member can reconnect: not revoked, lapsed ones included. */
export async function findAuthorization(db: Database, userId: string, tokenId: string) {
  if (!isUuid(tokenId)) return null;
  const [row] = await db
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .where(
      and(
        eq(apiTokens.id, tokenId),
        eq(apiTokens.userId, userId),
        isNull(apiTokens.tokenHash),
        isNull(apiTokens.revokedAt),
      ),
    );
  return row ?? null;
}

/** A single-use code for the consent just given. */
export async function issueCode(
  db: Database,
  input: { tokenId: string; clientId: string; redirectUri: string; codeChallenge: string },
  now = new Date(),
) {
  const code = secret();
  await db.transaction(async (tx) => {
    await tx.delete(oauthCodes).where(lt(oauthCodes.expiresAt, now));
    await tx
      .update(oauthClients)
      .set({ lastAuthorizedAt: now })
      .where(eq(oauthClients.id, input.clientId));
    await tx.insert(oauthCodes).values({
      ...input,
      codeHash: hashSecret(code),
      expiresAt: after(now, AUTHORIZATION_CODE_SECONDS),
    });
  });
  return code;
}

/** Locks the authorization; `null` when it is revoked or its account disabled. */
async function lockAuthorization(tx: Tx, tokenId: string) {
  const [token] = await tx
    .select({ userId: apiTokens.userId, expiresAt: apiTokens.expiresAt })
    .from(apiTokens)
    .where(and(eq(apiTokens.id, tokenId), isNull(apiTokens.revokedAt)))
    .for("update");
  if (!token) return null;
  const [user] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, token.userId), isNull(users.disabledAt)));
  return user ? token : null;
}

async function issueTokens(tx: Tx, tokenId: string, clientId: string, now: Date) {
  const access = secret(ACCESS_TOKEN_PREFIX);
  const refresh = secret(REFRESH_TOKEN_PREFIX);
  const expiry = authorizationExpiry(now);
  await tx.insert(oauthTokens).values([
    {
      tokenHash: hashSecret(access),
      tokenId,
      clientId,
      kind: "access",
      expiresAt: after(now, ACCESS_TOKEN_SECONDS),
    },
    { tokenHash: hashSecret(refresh), tokenId, clientId, kind: "refresh", expiresAt: expiry },
  ]);
  await tx.update(apiTokens).set({ expiresAt: expiry }).where(eq(apiTokens.id, tokenId));
  return {
    access_token: access,
    token_type: "Bearer" as const,
    expires_in: ACCESS_TOKEN_SECONDS,
    refresh_token: refresh,
  };
}

/** The tokens for a code, or `null` (`invalid_grant`). */
export async function exchangeCode(
  db: Database,
  input: { code: string; clientId: string; redirectUri: string; codeVerifier: string },
  now = new Date(),
) {
  if (!isUuid(input.clientId) || !isCodeVerifier(input.codeVerifier)) return null;
  const codeHash = hashSecret(input.code);
  return db.transaction(async (tx) => {
    const [found] = await tx
      .select({ tokenId: oauthCodes.tokenId })
      .from(oauthCodes)
      .where(eq(oauthCodes.codeHash, codeHash));
    if (!found || !(await lockAuthorization(tx, found.tokenId))) return null;
    const [code] = await tx.select().from(oauthCodes).where(eq(oauthCodes.codeHash, codeHash));
    if (!code || code.clientId !== input.clientId) return null;
    if (code.usedAt) {
      // Someone else has the code: what it gave ends.
      await tx.delete(oauthTokens).where(eq(oauthTokens.tokenId, code.tokenId));
      return null;
    }
    const challenge = createHash("sha256").update(input.codeVerifier).digest("base64url");
    if (
      code.expiresAt <= now ||
      code.redirectUri !== input.redirectUri ||
      code.codeChallenge !== challenge
    ) {
      return null;
    }
    await tx.update(oauthCodes).set({ usedAt: now }).where(eq(oauthCodes.codeHash, codeHash));
    // A reconnected authorization has one connection: the earlier one ends.
    await tx.delete(oauthTokens).where(eq(oauthTokens.tokenId, code.tokenId));
    await tx
      .update(apiTokens)
      .set({ oauthClientId: code.clientId })
      .where(eq(apiTokens.id, code.tokenId));
    return issueTokens(tx, code.tokenId, code.clientId, now);
  });
}

/**
 * New tokens for a refresh token, or `null` (`invalid_grant`). The replaced one keeps working for
 * a short while (several processes renewing at once); presented later, it has been copied, and
 * the connection ends. The entry and its grants stay, to be reconnected.
 */
export async function refreshTokens(
  db: Database,
  input: { refreshToken: string; clientId: string },
  now = new Date(),
) {
  if (!isUuid(input.clientId) || !looksLikeRefreshToken(input.refreshToken)) return null;
  const match = and(
    eq(oauthTokens.tokenHash, hashSecret(input.refreshToken)),
    eq(oauthTokens.clientId, input.clientId),
    eq(oauthTokens.kind, "refresh"),
  );
  return db.transaction(async (tx) => {
    const [found] = await tx
      .select({ tokenId: oauthTokens.tokenId })
      .from(oauthTokens)
      .where(match);
    if (!found) return null;
    const authorization = await lockAuthorization(tx, found.tokenId);
    if (!authorization || (authorization.expiresAt && authorization.expiresAt <= now)) return null;
    // Read again under the lock.
    const [row] = await tx.select().from(oauthTokens).where(match);
    if (!row || row.expiresAt <= now) return null;
    if (row.usedAt && now > after(row.usedAt, REFRESH_REUSE_GRACE_SECONDS)) {
      await tx.delete(oauthTokens).where(eq(oauthTokens.tokenId, row.tokenId));
      return null;
    }
    if (!row.usedAt) {
      await tx
        .update(oauthTokens)
        .set({ usedAt: now })
        .where(eq(oauthTokens.tokenHash, row.tokenHash));
    }
    await tx
      .delete(oauthTokens)
      .where(and(eq(oauthTokens.tokenId, row.tokenId), lt(oauthTokens.expiresAt, now)));
    return issueTokens(tx, row.tokenId, row.clientId, now);
  });
}

/**
 * RFC 7009: a client gives up a token it holds. A refresh token takes its connection with it;
 * the entry and its grants stay.
 */
export async function revokeByClient(db: Database, input: { token: string; clientId: string }) {
  const { token, clientId } = input;
  if (!isUuid(clientId) || !(looksLikeAccessToken(token) || looksLikeRefreshToken(token))) return;
  const [row] = await db
    .select()
    .from(oauthTokens)
    .where(and(eq(oauthTokens.tokenHash, hashSecret(token)), eq(oauthTokens.clientId, clientId)));
  if (!row) return;
  await db
    .delete(oauthTokens)
    .where(
      row.kind === "refresh"
        ? and(eq(oauthTokens.tokenId, row.tokenId), eq(oauthTokens.clientId, clientId))
        : eq(oauthTokens.tokenHash, row.tokenHash),
    );
}

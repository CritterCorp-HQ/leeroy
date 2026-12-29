/**
 * Token management (ADR 0103, 0117). Sessions only: a token can't manage tokens, grants or
 * ceilings.
 *
 * - `/account/api-tokens`: every account's own tokens and their grants.
 * - `/workspaces/:workspaceId/api-tokens`: the workspace's ceiling (any member reads it, owners
 *   set it) and, for owners, the grants for this workspace.
 */
import {
  API_CLAIMS,
  claimsAboveCeiling,
  claimsForRole,
  IDENTITY_ICONS,
  MAX_TOKEN_LIFETIME_DAYS,
  MAX_TOKEN_NAME_LENGTH,
  normalizeName,
} from "@leeroy/core";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { ApiEnv, authMiddleware, SessionEnv } from "../auth/middleware.ts";
import {
  ceilingOf,
  claimNotAllowed,
  createToken,
  type GrantInput,
  identityPicture,
  listAccountTokens,
  listWorkspaceGrants,
  removeGrant,
  renewToken,
  revokeToken,
  setCeiling,
  setGrant,
  setIdentity,
} from "../auth/tokens.ts";
import type { Database } from "../db/client.ts";
import { areas, workspaceMembers } from "../db/schema.ts";
import { imageType, MAX_PICTURE_BYTES } from "../lib/image.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody } from "../lib/validate.ts";

export const grantFields = {
  claims: z.array(z.enum(API_CLAIMS)).min(1).max(API_CLAIMS.length),
  /** `null`: the whole workspace. */
  areaIds: z.array(z.string()).min(1).max(1000).nullable(),
};
const lifetime = { expiresInDays: z.int().min(1).max(MAX_TOKEN_LIFETIME_DAYS).nullable() };

/** A token's name, and the name of its identity. */
export const tokenName = z
  .string()
  .max(1000)
  .transform((value, ctx) => {
    const normalized = normalizeName(value);
    if (normalized === null || normalized.length > MAX_TOKEN_NAME_LENGTH) {
      ctx.addIssue({
        code: "custom",
        message: `name must be 1–${MAX_TOKEN_NAME_LENGTH} characters`,
      });
      return z.NEVER;
    }
    return normalized;
  });
const createBody = z.object({
  name: tokenName,
  grants: z
    .array(z.object({ workspaceId: z.string(), ...grantFields }))
    .min(1)
    .max(100),
  ...lifetime,
});
const grantBody = z.object(grantFields);
const renewBody = z.object(lifetime);
const ceilingBody = z.object({ claims: z.array(z.enum(API_CLAIMS)).max(API_CLAIMS.length) });

export const identityBody = z.object({
  /** `null`: the token acts as its member. */
  identity: z
    .object({
      name: tokenName,
      picture: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("keep") }),
        z.object({ kind: z.literal("none") }),
        z.object({ kind: z.literal("icon"), icon: z.enum(IDENTITY_ICONS) }),
        z.object({ kind: z.literal("upload"), image: z.base64() }),
      ]),
    })
    .nullable(),
});

const notFound = { error: "not_found" as const };

type PictureInput = NonNullable<z.infer<typeof identityBody>["identity"]>["picture"];

/** The picture as stored, or why an upload is refused. */
export function decodePicture(picture: PictureInput) {
  if (picture.kind !== "upload") return picture;
  const bytes = Buffer.from(picture.image, "base64");
  if (bytes.length > MAX_PICTURE_BYTES) {
    return { error: "picture_too_large" as const, status: 413 as const };
  }
  const contentType = imageType(bytes);
  if (!contentType) return { error: "invalid_picture" as const, status: 400 as const };
  return { kind: "upload" as const, contentType, bytes };
}

/**
 * Whether the account may give a token this grant: a workspace it belongs to, claims within its
 * role and the ceiling, areas of that workspace.
 */
export async function checkGrant(db: Database, userId: string, grant: GrantInput) {
  const { workspaceId } = grant;
  if (!isUuid(workspaceId)) return { status: 404 as const, body: notFound };
  const [member] = await db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  if (!member) return { status: 404 as const, body: notFound };
  const allowed = claimsForRole(member.role);
  const tooMuch = grant.claims.filter((claim) => !allowed.includes(claim));
  if (tooMuch.length > 0) {
    return {
      status: 403 as const,
      body: {
        error: "claim_exceeds_role" as const,
        message: "A token can't do more than its member's role.",
        claims: tooMuch,
      },
    };
  }
  const [refused] = claimsAboveCeiling(grant.claims, await ceilingOf(db, workspaceId));
  if (refused) return { status: 403 as const, body: claimNotAllowed(refused) };
  if (grant.areaIds) {
    const ids = [...new Set(grant.areaIds)];
    const known = ids.every(isUuid)
      ? await db
          .select({ id: areas.id })
          .from(areas)
          .where(and(eq(areas.workspaceId, workspaceId), inArray(areas.id, ids)))
      : [];
    if (known.length !== ids.length) {
      return {
        status: 400 as const,
        body: {
          error: "invalid_reference" as const,
          field: "areaIds",
          message: "Unknown area.",
        },
      };
    }
  }
  return null;
}

export function accountTokenRoutes({
  db,
  requireSession,
}: {
  db: Database;
  requireSession: ReturnType<typeof authMiddleware>["requireSession"];
}) {
  return new Hono<SessionEnv>()
    .use("*", requireSession)
    .get("/", async (c) => c.json(await listAccountTokens(db, c.get("user").id)))
    .post("/", jsonBody(createBody), async (c) => {
      const userId = c.get("user").id;
      const input = c.req.valid("json");
      if (new Set(input.grants.map((g) => g.workspaceId)).size !== input.grants.length) {
        return c.json(
          {
            error: "invalid_reference" as const,
            field: "grants",
            message: "A token has one grant per workspace.",
          },
          400,
        );
      }
      for (const grant of input.grants) {
        const refused = await checkGrant(db, userId, grant);
        if (refused) return c.json(refused.body, refused.status);
      }
      const created = await createToken(db, {
        userId,
        name: input.name,
        lifetimeDays: input.expiresInDays,
        grants: input.grants,
      });
      if (!created) return c.json(notFound, 404);
      // The secret is part of this response and nowhere else, ever.
      return c.json({ id: created.id, name: input.name, token: created.secret }, 201);
    })
    .put("/:tokenId/grants/:workspaceId", jsonBody(grantBody), async (c) => {
      const userId = c.get("user").id;
      const { tokenId, workspaceId } = c.req.param();
      if (!isUuid(tokenId)) return c.json(notFound, 404);
      const grant = { workspaceId, ...c.req.valid("json") };
      const refused = await checkGrant(db, userId, grant);
      if (refused) return c.json(refused.body, refused.status);
      if (!(await setGrant(db, userId, tokenId, grant))) return c.json(notFound, 404);
      return c.body(null, 204);
    })
    .delete("/:tokenId/grants/:workspaceId", async (c) => {
      const { tokenId, workspaceId } = c.req.param();
      if (!isUuid(tokenId) || !isUuid(workspaceId)) return c.json(notFound, 404);
      const removed = await removeGrant(db, workspaceId, tokenId, c.get("user").id);
      if (!removed) return c.json(notFound, 404);
      return c.body(null, 204);
    })
    .put("/:tokenId/identity", jsonBody(identityBody), async (c) => {
      const tokenId = c.req.param("tokenId");
      if (!isUuid(tokenId)) return c.json(notFound, 404);
      const { identity } = c.req.valid("json");
      const picture = identity && decodePicture(identity.picture);
      if (picture && "error" in picture) return c.json({ error: picture.error }, picture.status);
      const done = await setIdentity(
        db,
        c.get("user").id,
        tokenId,
        identity && picture ? { name: identity.name, picture } : null,
      );
      if (!done) return c.json(notFound, 404);
      return c.body(null, 204);
    })
    .post("/:tokenId/renew", jsonBody(renewBody), async (c) => {
      const tokenId = c.req.param("tokenId");
      if (!isUuid(tokenId)) return c.json(notFound, 404);
      const { expiresInDays } = c.req.valid("json");
      const renewed = await renewToken(db, c.get("user").id, tokenId, expiresInDays);
      if (!renewed) return c.json(notFound, 404);
      return c.json({ id: renewed.id, token: renewed.secret });
    })
    .delete("/:tokenId", async (c) => {
      const tokenId = c.req.param("tokenId");
      if (!isUuid(tokenId)) return c.json(notFound, 404);
      const revoked = await revokeToken(db, c.get("user").id, tokenId);
      if (!revoked) return c.json(notFound, 404);
      return c.body(null, 204);
    });
}

/** `/token-pictures/:tokenId`: the uploaded picture of an identity, for signed-in people. */
export function identityPictureRoutes({
  db,
  requireSession,
}: {
  db: Database;
  requireSession: ReturnType<typeof authMiddleware>["requireSession"];
}) {
  return new Hono<SessionEnv>().get("/token-pictures/:tokenId", requireSession, async (c) => {
    const tokenId = c.req.param("tokenId");
    const picture = isUuid(tokenId) ? await identityPicture(db, tokenId, c.get("user").id) : null;
    c.header("Vary", "Cookie");
    if (!picture) {
      c.header("Cache-Control", "no-store");
      return c.json(notFound, 404);
    }
    return c.body(new Uint8Array(picture.bytes), 200, {
      "Content-Type": picture.contentType,
      "X-Content-Type-Options": "nosniff",
      // The URL changes with the picture.
      "Cache-Control":
        c.req.query("v") === String(picture.updatedAt.getTime())
          ? "private, max-age=31536000, immutable"
          : "private, no-cache",
    });
  });
}

export function apiTokenRoutes({
  db,
  mw: { requireUser, requireWorkspaceRole },
}: {
  db: Database;
  mw: ReturnType<typeof authMiddleware>;
}) {
  return new Hono<ApiEnv>()
    .use("*", requireUser)
    .get("/:workspaceId/api-tokens", requireWorkspaceRole("viewer"), async (c) => {
      const workspaceId = c.get("workspace").id;
      return c.json({
        /** The most tokens may do here. */
        ceiling: (await ceilingOf(db, workspaceId)) ?? [...API_CLAIMS],
        grants: c.get("role") === "owner" ? await listWorkspaceGrants(db, workspaceId) : [],
      });
    })
    .put(
      "/:workspaceId/api-tokens/ceiling",
      requireWorkspaceRole("owner"),
      jsonBody(ceilingBody),
      async (c) => {
        await setCeiling(db, c.get("workspace").id, c.req.valid("json").claims);
        return c.body(null, 204);
      },
    )
    .delete("/:workspaceId/api-tokens/:tokenId", requireWorkspaceRole("owner"), async (c) => {
      const tokenId = c.req.param("tokenId");
      if (!isUuid(tokenId)) return c.json(notFound, 404);
      const removed = await removeGrant(db, c.get("workspace").id, tokenId);
      if (!removed) return c.json(notFound, 404);
      return c.body(null, 204);
    });
}

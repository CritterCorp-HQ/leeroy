/**
 * Token management (ADR 0103), under `/workspaces/:workspaceId/api-tokens`. Sessions only: a token
 * can't create or revoke tokens. Every member manages their own tokens; owners see and revoke all
 * tokens of the workspace. A token never exceeds its member's role, so the claims it can be given
 * are limited by the role at creation, and the role is checked again on every request.
 */
import {
  API_CLAIMS,
  claimsForRole,
  MAX_TOKEN_LIFETIME_DAYS,
  MAX_TOKEN_NAME_LENGTH,
  normalizeName,
} from "@leeroy/core";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import { createToken, listTokens, revokeToken } from "../auth/tokens.ts";
import type { Database } from "../db/client.ts";
import { areas } from "../db/schema.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody } from "../lib/validate.ts";

const createToken_ = z.object({
  name: z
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
    }),
  claims: z.array(z.enum(API_CLAIMS)).min(1).max(API_CLAIMS.length),
  /** `null`: the whole workspace. */
  areaIds: z.array(z.string()).min(1).max(1000).nullable(),
  expiresInDays: z.int().min(1).max(MAX_TOKEN_LIFETIME_DAYS).nullable(),
});

const notFound = { error: "not_found" as const };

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
      const own = c.get("role") === "owner" ? undefined : c.get("user").id;
      return c.json(await listTokens(db, c.get("workspace").id, own));
    })
    .post(
      "/:workspaceId/api-tokens",
      requireWorkspaceRole("viewer"),
      jsonBody(createToken_),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const input = c.req.valid("json");
        const allowed = claimsForRole(c.get("role"));
        const tooMuch = input.claims.filter((claim) => !allowed.includes(claim));
        if (tooMuch.length > 0) {
          return c.json(
            {
              error: "claim_exceeds_role" as const,
              message: "A token can't do more than its member's role.",
              claims: tooMuch,
            },
            403,
          );
        }
        const areaIds = input.areaIds && [...new Set(input.areaIds)];
        if (areaIds) {
          const known = areaIds.every(isUuid)
            ? await db
                .select({ id: areas.id })
                .from(areas)
                .where(and(eq(areas.workspaceId, workspaceId), inArray(areas.id, areaIds)))
            : [];
          if (known.length !== areaIds.length) {
            return c.json(
              {
                error: "invalid_reference" as const,
                field: "areaIds",
                message: "Unknown area.",
              },
              400,
            );
          }
        }
        const expiresAt = input.expiresInDays
          ? new Date(Date.now() + input.expiresInDays * 86_400_000)
          : null;
        const created = await createToken(db, {
          workspaceId,
          userId: c.get("user").id,
          name: input.name,
          claims: input.claims,
          areaIds: areaIds ?? null,
          expiresAt,
        });
        if (!created) return c.json(notFound, 404);
        const summary = (await listTokens(db, workspaceId, c.get("user").id)).find(
          (token) => token.id === created.id,
        );
        // The secret is part of this response and nowhere else, ever.
        return c.json({ ...summary, token: created.secret }, 201);
      },
    )
    .delete("/:workspaceId/api-tokens/:tokenId", requireWorkspaceRole("viewer"), async (c) => {
      const tokenId = c.req.param("tokenId");
      if (!isUuid(tokenId)) return c.json(notFound, 404);
      const own = c.get("role") === "owner" ? undefined : c.get("user").id;
      const revoked = await revokeToken(db, c.get("workspace").id, tokenId, own);
      if (!revoked) return c.json(notFound, 404);
      return c.body(null, 204);
    });
}

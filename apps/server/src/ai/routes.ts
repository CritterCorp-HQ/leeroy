/**
 * The workspace's AI connection (docs/domain/ai.md, ADR 0109), under
 * `/workspaces/:workspaceId/ai`. Settings are for owners and for sessions only (no token claim):
 * the API key is write-only, responses only say `hasApiKey`. Editors only learn whether AI is
 * available.
 */
import {
  AI_LANGUAGES,
  MAX_AI_API_KEY_LENGTH,
  MAX_AI_HINTS_LENGTH,
  MAX_AI_MODEL_LENGTH,
  normalizeAiBaseUrl,
} from "@leeroy/core";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { aiConnections } from "../db/schema.ts";
import type { SecretBox } from "../lib/secret-box.ts";
import { jsonBody } from "../lib/validate.ts";
import type { AiClient } from "./client.ts";

const baseUrl = z
  .string()
  .max(1_000)
  .transform((value, ctx) => {
    const normalized = normalizeAiBaseUrl(value);
    if (normalized === null) {
      ctx.addIssue({
        code: "custom",
        message: "base URL must be http(s), without user info or query string, ≤ 500 characters",
      });
      return z.NEVER;
    }
    return normalized;
  });

const settings = z.object({
  baseUrl,
  /** Left out: keep the stored key. `null` or empty: remove it. */
  apiKey: z.string().max(MAX_AI_API_KEY_LENGTH).nullish(),
  model: z.string().trim().min(1).max(MAX_AI_MODEL_LENGTH),
  enabled: z.boolean().default(true),
  hints: z.string().max(MAX_AI_HINTS_LENGTH).default(""),
  language: z.enum(AI_LANGUAGES).default("de"),
});

const present = (row: typeof aiConnections.$inferSelect | undefined) =>
  row
    ? {
        configured: true as const,
        baseUrl: row.baseUrl,
        hasApiKey: row.apiKeyCipher !== null,
        model: row.model,
        enabled: row.enabled,
        hints: row.hints,
        language: row.language,
        lastError: row.lastError,
        lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
      }
    : { configured: false as const };

export function aiRoutes({
  db,
  secrets,
  ai,
  mw: { requireUser, requireWorkspaceRole },
}: {
  db: Database;
  secrets: SecretBox;
  ai: AiClient;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const load = async (workspaceId: string) =>
    (await db.select().from(aiConnections).where(eq(aiConnections.workspaceId, workspaceId)))[0];

  return (
    new Hono<ApiEnv>()
      .use("*", requireUser)
      // For features: is AI usable in this workspace?
      .get("/:workspaceId/ai", requireWorkspaceRole("editor"), async (c) =>
        c.json({ available: await ai.available(c.get("workspace").id) }),
      )
      .get("/:workspaceId/ai/settings", requireWorkspaceRole("owner"), async (c) =>
        c.json(present(await load(c.get("workspace").id))),
      )
      .put(
        "/:workspaceId/ai/settings",
        requireWorkspaceRole("owner"),
        jsonBody(settings),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const input = c.req.valid("json");
          const current = await load(workspaceId);
          // Left out keeps the key, null or empty removes it.
          const apiKeyCipher =
            input.apiKey === undefined
              ? (current?.apiKeyCipher ?? null)
              : input.apiKey === null || input.apiKey === ""
                ? null
                : secrets.seal(input.apiKey);
          const values = {
            baseUrl: input.baseUrl,
            apiKeyCipher,
            model: input.model,
            enabled: input.enabled,
            hints: input.hints,
            language: input.language,
            // A settings change starts afresh.
            lastError: null,
            lastErrorAt: null,
          };
          const [saved] = await db
            .insert(aiConnections)
            .values({ workspaceId, ...values })
            .onConflictDoUpdate({ target: aiConnections.workspaceId, set: values })
            .returning();
          return c.json(present(saved));
        },
      )
      .delete("/:workspaceId/ai/settings", requireWorkspaceRole("owner"), async (c) => {
        await db.delete(aiConnections).where(eq(aiConnections.workspaceId, c.get("workspace").id));
        return c.body(null, 204);
      })
      .post("/:workspaceId/ai/test", requireWorkspaceRole("owner"), async (c) => {
        const result = await ai.test(c.get("workspace").id);
        return c.json(
          result.ok ? { ok: true as const } : { ok: false as const, error: result.failure },
        );
      })
  );
}

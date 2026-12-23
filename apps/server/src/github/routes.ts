/**
 * GitHub accesses and repository connections (docs/domain/github.md, ADR 0112), under
 * `/workspaces/:workspaceId/github`. Owners manage them; editors and viewers see the connections
 * read-only. Sessions only: no token claims, no MCP tools. A token is write-only.
 */
import {
  GITHUB_DUPLICATE_MODES,
  MAX_GITHUB_ACCESSES,
  MAX_GITHUB_CONNECTIONS,
  MAX_GITHUB_TOKEN_LENGTH,
  MAX_INTAKE_HINTS_LENGTH,
  normalizeGitHubAccessName,
  parseClassifyOptions,
  parseRepository,
} from "@leeroy/core";
import { and, asc, count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { checkAiOptions } from "../ai/check-options.ts";
import type { AiClient } from "../ai/client.ts";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { areas, githubAccesses, githubConnections, subAreas } from "../db/schema.ts";
import { createGitHubClient, GitHubError } from "../integrations/github/client.ts";
import { uniqueViolation } from "../lib/db-errors.ts";
import type { SecretBox } from "../lib/secret-box.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody } from "../lib/validate.ts";
import { findType, isAllowedInArea, loadConfig } from "../types/config.ts";

const id = z.string().refine(isUuid, "not an id");
const name = z
  .string()
  .max(500)
  .transform((value, ctx) => {
    const normalized = normalizeGitHubAccessName(value);
    if (normalized === null) {
      ctx.addIssue({ code: "custom", message: "name must be 1–80 characters" });
      return z.NEVER;
    }
    return normalized;
  });
const token = z
  .string()
  .trim()
  .min(1)
  .max(MAX_GITHUB_TOKEN_LENGTH)
  // It goes into a header.
  .regex(/^[\x21-\x7e]+$/, "not a token");
const createAccess = z.object({ name, token });
const patchAccess = z.object({ name: name.optional(), token: token.optional() });

const repository = z
  .string()
  .max(500)
  .transform((value, ctx) => {
    const parsed = parseRepository(value);
    if (parsed === null) {
      ctx.addIssue({ code: "custom", message: "expected owner/name" });
      return z.NEVER;
    }
    return parsed;
  });
const settings = {
  accessId: id,
  typeId: id,
  statusId: id,
  completedStatusId: id,
  cancelledStatusId: id,
  paused: z.boolean(),
  /** What happens when the AI finds a duplicate; `null`: no duplicate check. */
  aiDuplicateMode: z.enum(GITHUB_DUPLICATE_MODES).nullable(),
  aiClassify: z.object({
    subArea: z.boolean().default(false),
    labels: z.boolean().default(false),
    priority: z.boolean().default(false),
    weight: z.boolean().default(false),
    dates: z.boolean().default(false),
  }),
  aiHints: z.string().max(MAX_INTAKE_HINTS_LENGTH),
};
const noClassification = {
  subArea: false,
  labels: false,
  priority: false,
  weight: false,
  dates: false,
};
const createConnection = z.object({
  ...settings,
  paused: settings.paused.default(false),
  aiDuplicateMode: settings.aiDuplicateMode.default(null),
  aiClassify: settings.aiClassify.default(noClassification),
  aiHints: settings.aiHints.default(""),
  repository,
  areaId: id,
  subAreaId: id.nullable().default(null),
});
/** Repository and target are fixed: another one is a new connection. */
const patchConnection = z.object({
  accessId: settings.accessId.optional(),
  typeId: settings.typeId.optional(),
  statusId: settings.statusId.optional(),
  completedStatusId: settings.completedStatusId.optional(),
  cancelledStatusId: settings.cancelledStatusId.optional(),
  paused: settings.paused.optional(),
  aiDuplicateMode: settings.aiDuplicateMode.optional(),
  aiClassify: settings.aiClassify.optional(),
  aiHints: settings.aiHints.optional(),
});

const notFound = { error: "not_found" as const };
const nameTaken = { error: "name_taken" as const, message: "An access with this name exists." };
const alreadyConnected = {
  error: "already_connected" as const,
  message: "This repository is connected already.",
};
const invalidRef = (field: string) => ({
  error: "invalid_reference" as const,
  field,
  message: "Unknown or not allowed here.",
});

/** GitHub's answer as ours; the web app explains the code. */
const githubRefusal = (error: unknown) => {
  if (!(error instanceof GitHubError)) throw error;
  return { error: `github_${error.code}` as const, message: error.message };
};

export function githubRoutes({
  db,
  secrets,
  fetch,
  ai,
  mw: { requireUser, requireWorkspaceRole },
}: {
  db: Database;
  secrets: SecretBox;
  fetch: typeof globalThis.fetch;
  ai: AiClient;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const findAccess = async (workspaceId: string, accessId: string) => {
    if (!isUuid(accessId)) return null;
    const [row] = await db
      .select()
      .from(githubAccesses)
      .where(and(eq(githubAccesses.workspaceId, workspaceId), eq(githubAccesses.id, accessId)));
    return row ?? null;
  };
  const findConnection = async (workspaceId: string, connectionId: string) => {
    if (!isUuid(connectionId)) return null;
    const [row] = await db
      .select()
      .from(githubConnections)
      .where(
        and(eq(githubConnections.workspaceId, workspaceId), eq(githubConnections.id, connectionId)),
      );
    return row ?? null;
  };

  const presentAccess = (row: typeof githubAccesses.$inferSelect, connections: number) => ({
    id: row.id,
    name: row.name,
    rejectedAt: row.rejectedAt?.toISOString() ?? null,
    connectionCount: connections,
  });

  const presentConnection = (row: typeof githubConnections.$inferSelect) => ({
    id: row.id,
    accessId: row.accessId,
    repoId: row.repoId,
    repository: row.repository,
    areaId: row.areaId,
    subAreaId: row.subAreaId,
    typeId: row.typeId,
    statusId: row.statusId,
    completedStatusId: row.completedStatusId,
    cancelledStatusId: row.cancelledStatusId,
    paused: row.paused,
    aiDuplicateMode: row.aiDuplicateMode,
    aiClassify: parseClassifyOptions(row.aiClassify),
    aiHints: row.aiHints,
    lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
    lastErrorCode: row.lastErrorCode,
    lastError: row.lastError,
    lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
  });

  const client = (value: string) => createGitHubClient({ token: value, fetch });

  /** Type and statuses of a connection, against its area; only the statuses given. */
  async function checkType(
    workspaceId: string,
    input: {
      areaId: string;
      typeId: string;
      statusId?: string | undefined;
      completedStatusId?: string | undefined;
      cancelledStatusId?: string | undefined;
    },
  ) {
    const config = await loadConfig(db, workspaceId);
    const type = findType(config, input.typeId);
    if (!type || !isAllowedInArea(config, input.areaId, type.id)) return invalidRef("typeId");
    const has = (statusId: string | undefined, group?: string) =>
      statusId === undefined ||
      type.statuses.some((s) => s.id === statusId && (!group || s.group === group));
    if (!has(input.statusId)) return invalidRef("statusId");
    if (!has(input.completedStatusId, "completed")) return invalidRef("completedStatusId");
    if (!has(input.cancelledStatusId, "cancelled")) return invalidRef("cancelledStatusId");
    return null;
  }

  return (
    new Hono<ApiEnv>()
      .use("*", requireUser)
      // --- Accesses (owners only) ------------------------------------------------------------
      .get("/:workspaceId/github/accesses", requireWorkspaceRole("owner"), async (c) => {
        const workspaceId = c.get("workspace").id;
        const rows = await db
          .select()
          .from(githubAccesses)
          .where(eq(githubAccesses.workspaceId, workspaceId))
          .orderBy(asc(githubAccesses.name));
        const used = await db
          .select({ accessId: githubConnections.accessId, n: count() })
          .from(githubConnections)
          .where(eq(githubConnections.workspaceId, workspaceId))
          .groupBy(githubConnections.accessId);
        return c.json(
          rows.map((row) => presentAccess(row, used.find((u) => u.accessId === row.id)?.n ?? 0)),
        );
      })
      .post(
        "/:workspaceId/github/accesses",
        requireWorkspaceRole("owner"),
        jsonBody(createAccess),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const input = c.req.valid("json");
          const [existing] = await db
            .select({ n: count() })
            .from(githubAccesses)
            .where(eq(githubAccesses.workspaceId, workspaceId));
          if ((existing?.n ?? 0) >= MAX_GITHUB_ACCESSES)
            return c.json({ error: "limit_reached" as const, message: "Too many accesses." }, 409);
          try {
            await client(input.token).checkToken();
          } catch (error) {
            return c.json(githubRefusal(error), 422);
          }
          try {
            const [created] = await db
              .insert(githubAccesses)
              .values({ workspaceId, name: input.name, tokenCipher: secrets.seal(input.token) })
              .returning();
            if (!created) throw new Error("access insert returned no row");
            return c.json(presentAccess(created, 0), 201);
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(nameTaken, 409);
          }
        },
      )
      .patch(
        "/:workspaceId/github/accesses/:accessId",
        requireWorkspaceRole("owner"),
        jsonBody(patchAccess),
        async (c) => {
          const access = await findAccess(c.get("workspace").id, c.req.param("accessId"));
          if (!access) return c.json(notFound, 404);
          const input = c.req.valid("json");
          if (input.token) {
            try {
              await client(input.token).checkToken();
            } catch (error) {
              return c.json(githubRefusal(error), 422);
            }
          }
          try {
            const [updated] = await db
              .update(githubAccesses)
              .set({
                ...(input.name && { name: input.name }),
                ...(input.token && {
                  tokenCipher: secrets.seal(input.token),
                  rejectedAt: null,
                  waitUntil: null,
                }),
              })
              .where(eq(githubAccesses.id, access.id))
              .returning();
            if (!updated) throw new Error("access update returned no row");
            const [used] = await db
              .select({ n: count() })
              .from(githubConnections)
              .where(eq(githubConnections.accessId, access.id));
            return c.json(presentAccess(updated, used?.n ?? 0));
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(nameTaken, 409);
          }
        },
      )
      .delete(
        "/:workspaceId/github/accesses/:accessId",
        requireWorkspaceRole("owner"),
        async (c) => {
          const access = await findAccess(c.get("workspace").id, c.req.param("accessId"));
          if (!access) return c.json(notFound, 404);
          const [used] = await db
            .select({ n: count() })
            .from(githubConnections)
            .where(eq(githubConnections.accessId, access.id));
          if ((used?.n ?? 0) > 0)
            return c.json(
              { error: "access_in_use" as const, message: "Connections still use this access." },
              409,
            );
          await db.delete(githubAccesses).where(eq(githubAccesses.id, access.id));
          return c.body(null, 204);
        },
      )
      // --- Connections -------------------------------------------------------------------------
      .get("/:workspaceId/github/connections", requireWorkspaceRole("viewer"), async (c) => {
        const rows = await db
          .select()
          .from(githubConnections)
          .where(eq(githubConnections.workspaceId, c.get("workspace").id))
          .orderBy(asc(githubConnections.repository));
        return c.json(rows.map(presentConnection));
      })
      .post(
        "/:workspaceId/github/connections",
        requireWorkspaceRole("owner"),
        jsonBody(createConnection),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const input = c.req.valid("json");
          const [existing] = await db
            .select({ n: count() })
            .from(githubConnections)
            .where(eq(githubConnections.workspaceId, workspaceId));
          if ((existing?.n ?? 0) >= MAX_GITHUB_CONNECTIONS)
            return c.json(
              { error: "limit_reached" as const, message: "Too many connections." },
              409,
            );
          const access = await findAccess(workspaceId, input.accessId);
          if (!access) return c.json(invalidRef("accessId"), 400);
          const [area] = await db
            .select({ id: areas.id, archivedAt: areas.archivedAt })
            .from(areas)
            .where(and(eq(areas.workspaceId, workspaceId), eq(areas.id, input.areaId)));
          if (!area) return c.json(invalidRef("areaId"), 400);
          if (area.archivedAt)
            return c.json(
              { error: "area_archived" as const, message: "The area is archived." },
              409,
            );
          if (input.subAreaId) {
            const [sub] = await db
              .select({ archivedAt: subAreas.archivedAt })
              .from(subAreas)
              .where(and(eq(subAreas.areaId, area.id), eq(subAreas.id, input.subAreaId)));
            if (!sub || sub.archivedAt) return c.json(invalidRef("subAreaId"), 400);
          }
          const refused = await checkType(workspaceId, input);
          if (refused) return c.json(refused, 400);
          const aiRefused = await checkAiOptions({ db, ai }, workspaceId, input);
          if (aiRefused) return c.json(aiRefused.body, aiRefused.status);

          let found: { id: string; fullName: string };
          try {
            const github = client(secrets.open(access.tokenCipher));
            const repo = await github.repository(input.repository);
            if (!repo.hasIssues)
              return c.json(
                {
                  error: "github_issues_disabled" as const,
                  message: "The repository has issues switched off.",
                },
                422,
              );
            await github.checkIssues(repo.fullName);
            found = repo;
          } catch (error) {
            return c.json(githubRefusal(error), 422);
          }
          try {
            const [created] = await db
              .insert(githubConnections)
              .values({
                workspaceId,
                accessId: access.id,
                repoId: found.id,
                repository: found.fullName,
                areaId: area.id,
                subAreaId: input.subAreaId,
                typeId: input.typeId,
                statusId: input.statusId,
                completedStatusId: input.completedStatusId,
                cancelledStatusId: input.cancelledStatusId,
                paused: input.paused,
                aiDuplicateMode: input.aiDuplicateMode,
                aiClassify: input.aiClassify,
                aiHints: input.aiHints,
              })
              .returning();
            if (!created) throw new Error("connection insert returned no row");
            return c.json(presentConnection(created), 201);
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(alreadyConnected, 409);
          }
        },
      )
      .patch(
        "/:workspaceId/github/connections/:connectionId",
        requireWorkspaceRole("owner"),
        jsonBody(patchConnection),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const connection = await findConnection(workspaceId, c.req.param("connectionId"));
          if (!connection) return c.json(notFound, 404);
          const input = c.req.valid("json");
          if (input.accessId && !(await findAccess(workspaceId, input.accessId)))
            return c.json(invalidRef("accessId"), 400);
          const typeChanged = !!input.typeId && input.typeId !== connection.typeId;
          if (typeChanged && !input.statusId) return c.json(invalidRef("statusId"), 400);
          if (
            input.typeId ||
            input.statusId ||
            input.completedStatusId ||
            input.cancelledStatusId
          ) {
            const refused = await checkType(workspaceId, {
              ...input,
              areaId: connection.areaId,
              typeId: input.typeId ?? connection.typeId,
            });
            if (refused) return c.json(refused, 400);
          }
          if (
            input.typeId !== undefined ||
            input.aiDuplicateMode !== undefined ||
            input.aiClassify !== undefined
          ) {
            const aiRefused = await checkAiOptions({ db, ai }, workspaceId, {
              areaId: connection.areaId,
              subAreaId: connection.subAreaId,
              typeId: input.typeId ?? connection.typeId,
              aiDuplicateMode:
                input.aiDuplicateMode !== undefined
                  ? input.aiDuplicateMode
                  : connection.aiDuplicateMode,
              aiClassify: input.aiClassify ?? parseClassifyOptions(connection.aiClassify),
            });
            if (aiRefused) return c.json(aiRefused.body, aiRefused.status);
          }
          const [updated] = await db
            .update(githubConnections)
            .set({
              ...(input.accessId && { accessId: input.accessId }),
              ...(input.typeId && { typeId: input.typeId }),
              ...(input.statusId && { statusId: input.statusId }),
              // Another type: target statuses not given fall back to the first of their group.
              ...(typeChanged && { completedStatusId: null, cancelledStatusId: null }),
              ...(input.completedStatusId && { completedStatusId: input.completedStatusId }),
              ...(input.cancelledStatusId && { cancelledStatusId: input.cancelledStatusId }),
              ...(input.paused !== undefined && { paused: input.paused }),
              ...(input.aiDuplicateMode !== undefined && {
                aiDuplicateMode: input.aiDuplicateMode,
              }),
              ...(input.aiClassify && { aiClassify: input.aiClassify }),
              ...(input.aiHints !== undefined && { aiHints: input.aiHints }),
              // Changes take effect at once, and resuming catches up at once.
              nextSyncAt: new Date(),
            })
            .where(eq(githubConnections.id, connection.id))
            .returning();
          if (!updated) throw new Error("connection update returned no row");
          return c.json(presentConnection(updated));
        },
      )
      // Work items and their links to the issues stay.
      .delete(
        "/:workspaceId/github/connections/:connectionId",
        requireWorkspaceRole("owner"),
        async (c) => {
          const connection = await findConnection(
            c.get("workspace").id,
            c.req.param("connectionId"),
          );
          if (!connection) return c.json(notFound, 404);
          await db.delete(githubConnections).where(eq(githubConnections.id, connection.id));
          return c.body(null, 204);
        },
      )
      // "Sync now": due at once; the worker picks it up within seconds.
      .post(
        "/:workspaceId/github/connections/:connectionId/sync",
        requireWorkspaceRole("owner"),
        async (c) => {
          const connection = await findConnection(
            c.get("workspace").id,
            c.req.param("connectionId"),
          );
          if (!connection) return c.json(notFound, 404);
          if (connection.paused)
            return c.json({ error: "paused" as const, message: "The connection is paused." }, 409);
          await db
            .update(githubConnections)
            .set({ nextSyncAt: new Date() })
            .where(eq(githubConnections.id, connection.id));
          return c.body(null, 202);
        },
      )
  );
}

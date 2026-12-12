/**
 * Managing intakes (docs/domain/intake.md, ADR 0110), under `/workspaces/:workspaceId/intakes`.
 * Owners create, change, enable, regenerate the link of and delete intakes; editors and viewers
 * see them read-only and never the link. Sessions only: no token claims, no MCP tools.
 */
import {
  type ClassifyOptions,
  DEFAULT_DAILY_LIMIT,
  DUPLICATE_MODES,
  FIELD_MODES,
  hasAiOptions,
  isFormEmoji,
  MAX_DAILY_LIMIT,
  MAX_FORM_EXPLANATION_LENGTH,
  MAX_INTAKE_HINTS_LENGTH,
  MAX_INTAKES_PER_WORKSPACE,
  MIN_DAILY_LIMIT,
  normalizeFormTitle,
  normalizeIntakeName,
  parseClassifyOptions,
} from "@leeroy/core";
import { and, asc, count, desc, eq, gt, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AiClient } from "../ai/client.ts";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { areas, intakeSubmissions, intakes, subAreas } from "../db/schema.ts";
import { enqueueJob } from "../jobs/queue.ts";
import { uniqueViolation } from "../lib/db-errors.ts";
import type { SecretBox } from "../lib/secret-box.ts";
import type { SlidingWindowLimiter } from "../lib/sliding-window.ts";
import { isUuid } from "../lib/uuid.ts";
import { jsonBody } from "../lib/validate.ts";
import { effectiveScale, findType, isAllowedInArea, loadConfig } from "../types/config.ts";
import { INTAKE_JOB } from "./public.ts";
import { hashIntakeToken, newIntakeToken } from "./token.ts";

const id = z.string().refine(isUuid, "not an id");
const name = z
  .string()
  .max(500)
  .transform((value, ctx) => {
    const normalized = normalizeIntakeName(value);
    if (normalized === null) {
      ctx.addIssue({ code: "custom", message: "name must be 1–80 characters" });
      return z.NEVER;
    }
    return normalized;
  });
const formTitle = z
  .string()
  .max(500)
  .transform((value, ctx) => {
    const normalized = normalizeFormTitle(value);
    if (normalized === null) {
      ctx.addIssue({ code: "custom", message: "form title must be 1–80 characters" });
      return z.NEVER;
    }
    return normalized;
  });
const emoji = z
  .string()
  .nullable()
  .refine((value) => value === null || isFormEmoji(value), "must be exactly one emoji");

const settings = {
  name,
  typeId: id,
  statusId: id,
  enabled: z.boolean().default(true),
  dailyLimit: z
    .number()
    .int()
    .min(MIN_DAILY_LIMIT)
    .max(MAX_DAILY_LIMIT)
    .default(DEFAULT_DAILY_LIMIT),
  formTitle,
  formEmoji: emoji.default(null),
  formExplanation: z.string().max(MAX_FORM_EXPLANATION_LENGTH).default(""),
  nameMode: z.enum(FIELD_MODES).default("optional"),
  emailMode: z.enum(FIELD_MODES).default("optional"),
  /** What happens when the AI finds a duplicate; `null`: no duplicate check. */
  aiDuplicateMode: z.enum(DUPLICATE_MODES).nullable().default(null),
  aiClassify: z
    .object({
      subArea: z.boolean().default(false),
      labels: z.boolean().default(false),
      priority: z.boolean().default(false),
      weight: z.boolean().default(false),
      dates: z.boolean().default(false),
    })
    .default({ subArea: false, labels: false, priority: false, weight: false, dates: false }),
  aiHints: z.string().max(MAX_INTAKE_HINTS_LENGTH).default(""),
};
const createIntake = z.object({ ...settings, areaId: id, subAreaId: id.nullable().default(null) });
/** The target is fixed: changing it means a new intake. */
const patchIntake = z.object(
  Object.fromEntries(Object.entries(settings).map(([key, schema]) => [key, schema.optional()])) as {
    [K in keyof typeof settings]: z.ZodOptional<(typeof settings)[K]>;
  },
);

const notFound = { error: "not_found" as const };
const nameTaken = { error: "name_taken" as const, message: "An intake with this name exists." };
const limitReached = {
  error: "limit_reached" as const,
  message: `A workspace has at most ${MAX_INTAKES_PER_WORKSPACE} intakes.`,
};
const invalidRef = (field: string, message = "Unknown or not allowed here.") => ({
  error: "invalid_reference" as const,
  field,
  message,
});

const PROXY_WARNING_MS = 7 * 24 * 60 * 60_000;

export function intakeRoutes({
  db,
  secrets,
  ai,
  sourceLimiter,
  mw: { requireUser, requireWorkspaceRole },
}: {
  db: Database;
  secrets: SecretBox;
  ai: AiClient;
  sourceLimiter: SlidingWindowLimiter;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const find = async (workspaceId: string, intakeId: string) => {
    if (!isUuid(intakeId)) return null;
    const [row] = await db
      .select()
      .from(intakes)
      .where(and(eq(intakes.workspaceId, workspaceId), eq(intakes.id, intakeId)));
    return row ?? null;
  };

  /** Whether the stored link can still be shown (not after `APP_SECRET` changed). */
  const retrievable = (row: typeof intakes.$inferSelect) => {
    if (!row.tokenCipher) return false;
    try {
      secrets.open(row.tokenCipher);
      return true;
    } catch {
      return false;
    }
  };

  async function present(
    workspaceId: string,
    rows: (typeof intakes.$inferSelect)[],
    owner: boolean,
  ) {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const now = Date.now();
    const [counts, daily] = await Promise.all([
      db
        .select({
          intakeId: intakeSubmissions.intakeId,
          status: intakeSubmissions.status,
          n: count(),
        })
        .from(intakeSubmissions)
        .where(inArray(intakeSubmissions.intakeId, ids))
        .groupBy(intakeSubmissions.intakeId, intakeSubmissions.status),
      db
        .select({ intakeId: intakeSubmissions.intakeId, createdAt: intakeSubmissions.createdAt })
        .from(intakeSubmissions)
        .where(
          and(
            inArray(intakeSubmissions.intakeId, ids),
            gt(intakeSubmissions.createdAt, new Date(now - 24 * 3_600_000)),
          ),
        )
        .orderBy(asc(intakeSubmissions.createdAt)),
    ]);
    const last = await db
      .select({ intakeId: intakeSubmissions.intakeId, createdAt: intakeSubmissions.createdAt })
      .from(intakeSubmissions)
      .where(inArray(intakeSubmissions.intakeId, ids))
      .orderBy(desc(intakeSubmissions.createdAt));
    return rows.map((row) => {
      const status = (s: string) =>
        counts.find((c) => c.intakeId === row.id && c.status === s)?.n ?? 0;
      const today = daily.filter((d) => d.intakeId === row.id);
      const reachedAt = today.length >= row.dailyLimit ? today[0]?.createdAt : undefined;
      return {
        id: row.id,
        name: row.name,
        kind: row.kind,
        areaId: row.areaId,
        subAreaId: row.subAreaId,
        typeId: row.typeId,
        statusId: row.statusId,
        enabled: row.enabled,
        dailyLimit: row.dailyLimit,
        formTitle: row.formTitle,
        formEmoji: row.formEmoji,
        formExplanation: row.formExplanation,
        nameMode: row.nameMode,
        emailMode: row.emailMode,
        aiDuplicateMode: row.aiDuplicateMode,
        aiClassify: parseClassifyOptions(row.aiClassify),
        aiHints: row.aiHints,
        lastSubmissionAt: last.find((l) => l.intakeId === row.id)?.createdAt.toISOString() ?? null,
        pendingCount: status("pending"),
        failedCount: status("failed"),
        dailyLimitReachedUntil: reachedAt
          ? new Date(reachedAt.getTime() + 24 * 3_600_000).toISOString()
          : null,
        // Only owners need to know how the link is doing.
        ...(owner && {
          linkRetrievable: retrievable(row),
          proxyWarning:
            row.sawPrivateSourceAt !== null &&
            now - row.sawPrivateSourceAt.getTime() < PROXY_WARNING_MS,
        }),
      };
    });
  }

  /** Checks the target, type and status of an intake; a failure is the response to send. */
  async function checkTarget(
    workspaceId: string,
    input: {
      areaId: string;
      subAreaId: string | null | undefined;
      typeId: string;
      statusId: string;
    },
  ) {
    const [area] = await db
      .select({ id: areas.id, archivedAt: areas.archivedAt })
      .from(areas)
      .where(and(eq(areas.workspaceId, workspaceId), eq(areas.id, input.areaId)));
    if (!area) return { status: 400 as const, body: invalidRef("areaId") };
    if (area.archivedAt)
      return {
        status: 409 as const,
        body: { error: "area_archived" as const, message: "The area is archived." },
      };
    if (input.subAreaId) {
      const [sub] = await db
        .select({ archivedAt: subAreas.archivedAt })
        .from(subAreas)
        .where(and(eq(subAreas.areaId, area.id), eq(subAreas.id, input.subAreaId)));
      if (!sub || sub.archivedAt) return { status: 400 as const, body: invalidRef("subAreaId") };
    }
    const config = await loadConfig(db, workspaceId);
    const type = findType(config, input.typeId);
    if (!type || !isAllowedInArea(config, area.id, type.id))
      return { status: 400 as const, body: invalidRef("typeId") };
    if (!type.statuses.some((s) => s.id === input.statusId))
      return { status: 400 as const, body: invalidRef("statusId") };
    return null;
  }

  /**
   * The AI options: only while the workspace has an enabled AI connection, and only what the type
   * allows (what it forbids can't be switched on) and the target offers (a sub-area intake
   * doesn't classify the sub-area).
   */
  async function checkAi(
    workspaceId: string,
    intake: {
      areaId: string;
      subAreaId: string | null;
      typeId: string;
      aiDuplicateMode: string | null;
      aiClassify: ClassifyOptions;
    },
  ) {
    const mode = DUPLICATE_MODES.find((m) => m === intake.aiDuplicateMode) ?? null;
    if (!hasAiOptions(mode, intake.aiClassify)) return null;
    if (!(await ai.available(workspaceId)))
      return {
        status: 409 as const,
        body: {
          error: "ai_unavailable" as const,
          message: "Switch on the AI connection of the workspace first.",
        },
      };
    if (intake.aiClassify.subArea && intake.subAreaId !== null)
      return {
        status: 400 as const,
        body: invalidRef("aiClassify", "A sub-area intake doesn't classify the sub-area."),
      };
    const config = await loadConfig(db, workspaceId);
    const type = findType(config, intake.typeId);
    if (!type) return { status: 400 as const, body: invalidRef("typeId") };
    const forbidden = [
      ...(intake.aiClassify.labels && type.attributes.labels === "forbidden" ? ["labels"] : []),
      ...(intake.aiClassify.priority && type.attributes.priority === "forbidden"
        ? ["priority"]
        : []),
      ...(intake.aiClassify.dates &&
      (type.attributes.startDate === "forbidden" || type.attributes.dueDate === "forbidden")
        ? ["dates"]
        : []),
      ...(intake.aiClassify.weight &&
      (type.attributes.weight === "forbidden" ||
        effectiveScale(config, intake.areaId, type.id) === null)
        ? ["weight"]
        : []),
    ];
    if (forbidden.length > 0)
      return {
        status: 422 as const,
        body: {
          error: "attribute_forbidden" as const,
          message: `Type "${type.name}" does not allow: ${forbidden.join(", ")}.`,
          type: { id: type.id, name: type.name },
          forbidden,
        },
      };
    return null;
  }

  const seal = (token: string) => secrets.seal(token);

  return (
    new Hono<ApiEnv>()
      .use("*", requireUser)
      .get("/:workspaceId/intakes", requireWorkspaceRole("viewer"), async (c) => {
        const workspaceId = c.get("workspace").id;
        const rows = await db
          .select()
          .from(intakes)
          .where(eq(intakes.workspaceId, workspaceId))
          .orderBy(asc(intakes.name));
        return c.json(await present(workspaceId, rows, c.get("role") === "owner"));
      })
      .post(
        "/:workspaceId/intakes",
        requireWorkspaceRole("owner"),
        jsonBody(createIntake),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const input = c.req.valid("json");
          const [existing] = await db
            .select({ n: count() })
            .from(intakes)
            .where(eq(intakes.workspaceId, workspaceId));
          if ((existing?.n ?? 0) >= MAX_INTAKES_PER_WORKSPACE) return c.json(limitReached, 409);
          const failure = await checkTarget(workspaceId, input);
          if (failure) return c.json(failure.body, failure.status);
          const aiFailure = await checkAi(workspaceId, input);
          if (aiFailure) return c.json(aiFailure.body, aiFailure.status);
          const token = newIntakeToken();
          try {
            const [created] = await db
              .insert(intakes)
              .values({
                workspaceId,
                name: input.name,
                areaId: input.areaId,
                subAreaId: input.subAreaId,
                typeId: input.typeId,
                statusId: input.statusId,
                enabled: input.enabled,
                dailyLimit: input.dailyLimit,
                tokenHash: hashIntakeToken(token),
                tokenCipher: seal(token),
                formTitle: input.formTitle,
                formEmoji: input.formEmoji,
                formExplanation: input.formExplanation,
                nameMode: input.nameMode,
                emailMode: input.emailMode,
                aiDuplicateMode: input.aiDuplicateMode,
                aiClassify: input.aiClassify,
                aiHints: input.aiHints,
              })
              .returning();
            if (!created) throw new Error("intake insert returned no row");
            const [shaped] = await present(workspaceId, [created], true);
            return c.json({ ...shaped, token }, 201);
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(nameTaken, 409);
          }
        },
      )
      .patch(
        "/:workspaceId/intakes/:intakeId",
        requireWorkspaceRole("owner"),
        jsonBody(patchIntake),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const intake = await find(workspaceId, c.req.param("intakeId"));
          if (!intake) return c.json(notFound, 404);
          const input = c.req.valid("json");
          if (input.typeId !== undefined || input.statusId !== undefined) {
            const failure = await checkTarget(workspaceId, {
              areaId: intake.areaId,
              subAreaId: null,
              typeId: input.typeId ?? intake.typeId,
              statusId: input.statusId ?? intake.statusId,
            });
            if (failure && failure.status !== 409) return c.json(failure.body, failure.status);
          }
          if (
            input.typeId !== undefined ||
            input.aiDuplicateMode !== undefined ||
            input.aiClassify !== undefined
          ) {
            const aiFailure = await checkAi(workspaceId, {
              areaId: intake.areaId,
              subAreaId: intake.subAreaId,
              typeId: input.typeId ?? intake.typeId,
              aiDuplicateMode:
                input.aiDuplicateMode !== undefined
                  ? input.aiDuplicateMode
                  : intake.aiDuplicateMode,
              aiClassify: input.aiClassify ?? parseClassifyOptions(intake.aiClassify),
            });
            // Switching AI off is always possible; only switching it on needs the connection.
            if (aiFailure) return c.json(aiFailure.body, aiFailure.status);
          }
          try {
            const [updated] = await db
              .update(intakes)
              .set(
                Object.fromEntries(
                  Object.entries(input).filter(([, value]) => value !== undefined),
                ),
              )
              .where(eq(intakes.id, intake.id))
              .returning();
            if (!updated) throw new Error("intake update returned no row");
            const [shaped] = await present(workspaceId, [updated], true);
            return c.json(shaped);
          } catch (error) {
            if (uniqueViolation(error) === null) throw error;
            return c.json(nameTaken, 409);
          }
        },
      )
      .delete("/:workspaceId/intakes/:intakeId", requireWorkspaceRole("owner"), async (c) => {
        const intake = await find(c.get("workspace").id, c.req.param("intakeId"));
        if (!intake) return c.json(notFound, 404);
        await db.delete(intakes).where(eq(intakes.id, intake.id));
        sourceLimiter.reset(`${intake.id}:`);
        return c.body(null, 204);
      })
      // The link can be retrieved at any time by owners: it is meant to be passed on and only
      // allows submitting. `null` when `APP_SECRET` changed since: generate a new one.
      .get("/:workspaceId/intakes/:intakeId/link", requireWorkspaceRole("owner"), async (c) => {
        const intake = await find(c.get("workspace").id, c.req.param("intakeId"));
        if (!intake) return c.json(notFound, 404);
        let token: string | null = null;
        try {
          token = intake.tokenCipher ? secrets.open(intake.tokenCipher) : null;
        } catch {
          token = null;
        }
        return c.json({ token });
      })
      .post(
        "/:workspaceId/intakes/:intakeId/link/regenerate",
        requireWorkspaceRole("owner"),
        async (c) => {
          const intake = await find(c.get("workspace").id, c.req.param("intakeId"));
          if (!intake) return c.json(notFound, 404);
          const token = newIntakeToken();
          await db
            .update(intakes)
            .set({ tokenHash: hashIntakeToken(token), tokenCipher: seal(token) })
            .where(eq(intakes.id, intake.id));
          sourceLimiter.reset(`${intake.id}:`);
          return c.json({ token });
        },
      )
      .get(
        "/:workspaceId/intakes/:intakeId/submissions",
        requireWorkspaceRole("owner"),
        async (c) => {
          const intake = await find(c.get("workspace").id, c.req.param("intakeId"));
          if (!intake) return c.json(notFound, 404);
          const rows = await db
            .select({
              id: intakeSubmissions.id,
              createdAt: intakeSubmissions.createdAt,
              title: intakeSubmissions.title,
              status: intakeSubmissions.status,
              outcome: intakeSubmissions.outcome,
              workItemId: intakeSubmissions.workItemId,
              workItemIdentifier: intakeSubmissions.workItemIdentifier,
              error: intakeSubmissions.error,
            })
            .from(intakeSubmissions)
            .where(eq(intakeSubmissions.intakeId, intake.id))
            .orderBy(desc(intakeSubmissions.createdAt))
            .limit(100);
          return c.json(rows);
        },
      )
      // A failed submission is processed again or discarded by an owner.
      .post(
        "/:workspaceId/intakes/:intakeId/submissions/:submissionId/retry",
        requireWorkspaceRole("owner"),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const intake = await find(workspaceId, c.req.param("intakeId"));
          const submissionId = c.req.param("submissionId");
          if (!intake || !isUuid(submissionId)) return c.json(notFound, 404);
          const retried = await db.transaction(async (tx) => {
            const [row] = await tx
              .update(intakeSubmissions)
              .set({ status: "pending", error: null, processedAt: null })
              .where(
                and(
                  eq(intakeSubmissions.id, submissionId),
                  eq(intakeSubmissions.intakeId, intake.id),
                  eq(intakeSubmissions.status, "failed"),
                ),
              )
              .returning({ id: intakeSubmissions.id });
            if (row)
              await enqueueJob(tx as unknown as Database, {
                workspaceId,
                kind: INTAKE_JOB,
                payload: { submissionId: row.id },
              });
            return row;
          });
          if (!retried) return c.json(notFound, 404);
          return c.body(null, 204);
        },
      )
      .delete(
        "/:workspaceId/intakes/:intakeId/submissions/:submissionId",
        requireWorkspaceRole("owner"),
        async (c) => {
          const intake = await find(c.get("workspace").id, c.req.param("intakeId"));
          const submissionId = c.req.param("submissionId");
          if (!intake || !isUuid(submissionId)) return c.json(notFound, 404);
          const deleted = await db
            .delete(intakeSubmissions)
            .where(
              and(
                eq(intakeSubmissions.id, submissionId),
                eq(intakeSubmissions.intakeId, intake.id),
                eq(intakeSubmissions.status, "failed"),
              ),
            )
            .returning({ id: intakeSubmissions.id });
          if (deleted.length === 0) return c.json(notFound, 404);
          return c.body(null, 204);
        },
      )
  );
}

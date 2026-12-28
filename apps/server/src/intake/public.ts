/**
 * The public side of the intake (ADR 0110): `/api/intake/:token`, no session. Everything that
 * isn't a working link answers the same (404), and no response ever contains workspace data: the
 * form's own configuration is all `GET` returns, `POST` answers `{ ok: true }` or a refusal.
 */
import {
  anonymizeMentions,
  DAILY_WINDOW_MS,
  type FieldMode,
  isIntakeTokenShape,
  isPrivateAddress,
  MAX_PENDING_SUBMISSIONS,
  sourceOf,
  validateSubmission,
} from "@leeroy/core";
import { and, asc, count, eq, gt, isNull, lt, or } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import { areas, intakeSubmissions, intakes, subAreas } from "../db/schema.ts";
import { enqueueJob } from "../jobs/queue.ts";
import { CLIENT_IP_HEADER } from "../lib/client-ip.ts";
import type { SlidingWindowLimiter } from "../lib/sliding-window.ts";
import { jsonBody } from "../lib/validate.ts";
import { hashIntakeToken } from "./token.ts";

/** The job kind that turns a stored submission into a work item. */
export const INTAKE_JOB = "intake.submission";

const MAX_BODY_BYTES = 64 * 1024;
const notFound = { error: "not_found" as const };
const rateLimited = { error: "rate_limited" as const };

/** The form's field is named like a real one so that bots fill it; people never see it. */
const body = z.object({
  title: z.unknown().optional(),
  text: z.unknown().optional(),
  name: z.unknown().optional(),
  email: z.unknown().optional(),
  website: z.unknown().optional(),
});

export function publicIntakeRoutes({
  db,
  sourceLimiter,
  now = () => Date.now(),
}: {
  db: Database;
  /** At most three submissions per fifteen minutes per intake and source. */
  sourceLimiter: SlidingWindowLimiter;
  now?: () => number;
}) {
  /** A live intake: known, enabled, and neither its area nor its sub-area archived. */
  async function findLive(token: string) {
    if (!isIntakeTokenShape(token)) return null;
    const [row] = await db
      .select({
        id: intakes.id,
        workspaceId: intakes.workspaceId,
        enabled: intakes.enabled,
        dailyLimit: intakes.dailyLimit,
        formTitle: intakes.formTitle,
        formEmoji: intakes.formEmoji,
        formExplanation: intakes.formExplanation,
        nameMode: intakes.nameMode,
        emailMode: intakes.emailMode,
        areaArchivedAt: areas.archivedAt,
        subAreaId: intakes.subAreaId,
        subAreaArchivedAt: subAreas.archivedAt,
      })
      .from(intakes)
      .innerJoin(areas, eq(areas.id, intakes.areaId))
      .leftJoin(subAreas, eq(subAreas.id, intakes.subAreaId))
      .where(eq(intakes.tokenHash, hashIntakeToken(token)));
    if (!row || !row.enabled || row.areaArchivedAt) return null;
    if (row.subAreaId && row.subAreaArchivedAt) return null;
    return row;
  }

  const tooMany = (retryAfterMs: number) =>
    new Response(JSON.stringify(rateLimited), {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after": String(Math.max(1, Math.ceil(retryAfterMs / 1000))),
      },
    });

  return new Hono()
    .use("*", async (c, next) => {
      await next();
      c.header("cache-control", "no-store");
      c.header("referrer-policy", "no-referrer");
      c.header("x-robots-tag", "noindex, nofollow");
    })
    .get("/:token", async (c) => {
      const intake = await findLive(c.req.param("token"));
      if (!intake) return c.json(notFound, 404);
      return c.json({
        title: intake.formTitle,
        emoji: intake.formEmoji,
        // Who is mentioned is nobody's business without signing in (ADR 0116).
        explanation: anonymizeMentions(intake.formExplanation),
        nameMode: intake.nameMode as FieldMode,
        emailMode: intake.emailMode as FieldMode,
      });
    })
    .post(
      "/:token",
      bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: "too_large" }, 413) }),
      jsonBody(body),
      async (c) => {
        const intake = await findLive(c.req.param("token"));
        if (!intake) return c.json(notFound, 404);
        const input = c.req.valid("json");

        // A filled honeypot is answered like a success and dropped: not stored, not counted.
        if (typeof input.website === "string" && input.website.trim() !== "")
          return c.json({ ok: true as const }, 202);

        const checked = validateSubmission(
          { nameMode: intake.nameMode as FieldMode, emailMode: intake.emailMode as FieldMode },
          input,
        );
        if (!checked.ok)
          return c.json({ error: "invalid_request" as const, fields: checked.errors }, 400);

        const at = now();
        const ip = c.req.header(CLIENT_IP_HEADER) ?? "unknown";
        const source = `${intake.id}:${sourceOf(ip)}`;
        if (isPrivateAddress(ip)) {
          // Behind a proxy that isn't trusted every visitor looks alike: tell the owners.
          await db
            .update(intakes)
            .set({ sawPrivateSourceAt: new Date(at) })
            .where(
              and(
                eq(intakes.id, intake.id),
                or(
                  isNull(intakes.sawPrivateSourceAt),
                  lt(intakes.sawPrivateSourceAt, new Date(at - 3_600_000)),
                ),
              ),
            );
        }
        const sourceCheck = sourceLimiter.check(source, at);
        if (!sourceCheck.allowed) return tooMany(sourceCheck.retryAfterMs);

        // The daily limit counts everything accepted in the last 24 hours, from the log.
        const since = new Date(at - DAILY_WINDOW_MS);
        const [today] = await db
          .select({ n: count() })
          .from(intakeSubmissions)
          .where(
            and(eq(intakeSubmissions.intakeId, intake.id), gt(intakeSubmissions.createdAt, since)),
          );
        if ((today?.n ?? 0) >= intake.dailyLimit) {
          const [oldest] = await db
            .select({ createdAt: intakeSubmissions.createdAt })
            .from(intakeSubmissions)
            .where(
              and(
                eq(intakeSubmissions.intakeId, intake.id),
                gt(intakeSubmissions.createdAt, since),
              ),
            )
            .orderBy(asc(intakeSubmissions.createdAt))
            .limit(1);
          return tooMany((oldest?.createdAt.getTime() ?? at) + DAILY_WINDOW_MS - at);
        }
        const [pending] = await db
          .select({ n: count() })
          .from(intakeSubmissions)
          .where(
            and(
              eq(intakeSubmissions.workspaceId, intake.workspaceId),
              eq(intakeSubmissions.status, "pending"),
            ),
          );
        if ((pending?.n ?? 0) >= MAX_PENDING_SUBMISSIONS) return tooMany(60_000);

        if (!sourceLimiter.tryAcquire(source, at).allowed) return tooMany(1000);
        await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(intakeSubmissions)
            .values({
              workspaceId: intake.workspaceId,
              intakeId: intake.id,
              title: checked.value.title,
              text: checked.value.text,
              name: checked.value.name,
              email: checked.value.email,
            })
            .returning({ id: intakeSubmissions.id });
          if (!row) throw new Error("submission insert returned no row");
          await enqueueJob(tx as unknown as Database, {
            workspaceId: intake.workspaceId,
            kind: INTAKE_JOB,
            payload: { submissionId: row.id },
          });
        });
        return c.json({ ok: true as const }, 202);
      },
    );
}

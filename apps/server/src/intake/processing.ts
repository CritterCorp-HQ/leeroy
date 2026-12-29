/**
 * Turns stored submissions into work items, in the background (job kind `intake.submission`,
 * ADR 0107/0110). Without AI: the work item is created in the intake's area (and sub-area) with the
 * configured type and status, the text as description and the origin; `created_by` stays `NULL`.
 */
import {
  AI_RETRY_DELAY_MS,
  capAiError,
  DUPLICATE_MODES,
  normalizeTitle,
  parseClassifyOptions,
  SUBMISSION_LOG_RETENTION_MS,
  workItemIdentifier,
} from "@leeroy/core";
import { and, eq, lt, sql } from "drizzle-orm";
import { type Actor, aiActor } from "../activity/actor.ts";
import { recordCreated, recordSystemComment } from "../activity/record.ts";
import { applyEvaluation, type Evaluated } from "../ai/apply.ts";
import type { AiClient } from "../ai/client.ts";
import { type EvaluationTarget, evaluate, loadEvaluationContext } from "../ai/evaluation.ts";
import type { Database } from "../db/client.ts";
import { areas, intakeSubmissions, intakes, subAreas, workItems } from "../db/schema.ts";
import { GiveUpError, type JobHandler } from "../jobs/worker.ts";
import { localToday } from "../lib/clock.ts";
import { imagesAsLinks } from "../lib/markdown.ts";
import { findType, isAllowedInArea, loadConfig } from "../types/config.ts";
import { INTAKE_JOB } from "./public.ts";

export { INTAKE_JOB };

/** What the intake lets the AI do. */
const intakeTarget = (intake: typeof intakes.$inferSelect): EvaluationTarget => ({
  workspaceId: intake.workspaceId,
  areaId: intake.areaId,
  subAreaId: intake.subAreaId,
  typeId: intake.typeId,
  duplicate: DUPLICATE_MODES.find((m) => m === intake.aiDuplicateMode) ?? null,
  classify: parseClassifyOptions(intake.aiClassify),
  hints: intake.aiHints,
});

/** The intake as an actor of activity (ADR 0108): its name is a snapshot. */
export const intakeActor = (intake: { id: string; name: string }): Actor => ({
  kind: "intake",
  userId: null,
  apiTokenId: null,
  intakeId: intake.id,
  name: intake.name,
  apiTokenName: null,
  identityName: null,
});

/** What went wrong in a way an owner can act on. */
class SubmissionFailure extends Error {}

async function createWorkItem(
  db: Database,
  submission: typeof intakeSubmissions.$inferSelect,
  intake: typeof intakes.$inferSelect,
  at: Date,
  evaluated: Evaluated,
) {
  const title = normalizeTitle(submission.title);
  if (title === null) throw new SubmissionFailure("The title is not valid.");
  const config = await loadConfig(db, intake.workspaceId);
  const type = findType(config, intake.typeId);
  const status = type?.statuses.find((s) => s.id === intake.statusId);
  if (!type || !status || !isAllowedInArea(config, intake.areaId, type.id))
    throw new SubmissionFailure("The intake's type or status is not allowed in its area any more.");
  const [target] = intake.subAreaId
    ? await db
        .select({ id: subAreas.id })
        .from(subAreas)
        .where(and(eq(subAreas.id, intake.subAreaId), eq(subAreas.areaId, intake.areaId)))
    : [null];
  if (intake.subAreaId && !target) throw new SubmissionFailure("The intake's sub-area is gone.");

  return db.transaction(async (tx) => {
    const [counter] = await tx
      .update(areas)
      .set({ workItemCounter: sql`${areas.workItemCounter} + 1` })
      .where(eq(areas.id, intake.areaId))
      .returning({ number: areas.workItemCounter, key: areas.key });
    if (!counter) throw new SubmissionFailure("The intake's area is gone.");
    const [item] = await tx
      .insert(workItems)
      .values({
        workspaceId: intake.workspaceId,
        areaId: intake.areaId,
        subAreaId: intake.subAreaId,
        number: counter.number,
        typeId: type.id,
        statusId: status.id,
        title,
        description: imagesAsLinks(submission.text),
        createdBy: null,
        originIntakeId: intake.id,
        originIntakeName: intake.name,
        originSubmitterName: submission.name,
        originSubmitterEmail: submission.email,
        originSubmittedAt: submission.createdAt,
      })
      .returning({ id: workItems.id });
    if (!item) throw new Error("work item insert returned no row");
    await recordCreated(tx, intake.workspaceId, item.id, intakeActor(intake), at);
    await applyEvaluation(
      tx as unknown as Database,
      {
        workspaceId: intake.workspaceId,
        duplicate: intakeTarget(intake).duplicate,
        commentKey: "intake.evaluation",
      },
      item.id,
      evaluated,
      at,
    );
    const identifier = workItemIdentifier(counter.key, counter.number);
    await tx
      .update(intakeSubmissions)
      .set({
        status: "processed",
        outcome: "created",
        workItemId: item.id,
        workItemIdentifier: identifier,
        error: null,
        processedAt: at,
      })
      .where(eq(intakeSubmissions.id, submission.id));
    return item.id;
  });
}

/**
 * Option 3 of the duplicate check: no new work item. The existing one gets a system comment that
 * this was reported again, with all data of the submission.
 */
async function recordRepeat(
  db: Database,
  submission: typeof intakeSubmissions.$inferSelect,
  intake: typeof intakes.$inferSelect,
  existing: { id: string; identifier: string },
  reason: string,
  at: Date,
) {
  await db.transaction(async (tx) => {
    await recordSystemComment(
      tx as unknown as Database,
      intake.workspaceId,
      existing.id,
      aiActor(),
      "intake.repeat_report",
      {
        intake: intake.name,
        // The message is Markdown: nothing quoted in it may load from elsewhere.
        title: imagesAsLinks(submission.title),
        text: imagesAsLinks(submission.text),
        name: imagesAsLinks(submission.name ?? ""),
        email: submission.email ?? "",
        time: submission.createdAt.toISOString(),
        reason: imagesAsLinks(reason),
      },
    );
    await tx
      .update(intakeSubmissions)
      .set({
        status: "processed",
        outcome: "repeat",
        workItemId: existing.id,
        workItemIdentifier: existing.identifier,
        error: null,
        processedAt: at,
      })
      .where(eq(intakeSubmissions.id, submission.id));
  });
}

/**
 * Processes one submission. Domain failures end as `failed` in the log (owners process again or
 * discard); anything else (the database) is thrown so the job queue retries.
 */
export async function processSubmission(
  db: Database,
  submissionId: string,
  {
    ai,
    at = new Date(),
    today = localToday(),
    attempts = 1,
    maxAttempts = 1,
  }: { ai: AiClient; at?: Date; today?: string; attempts?: number; maxAttempts?: number },
) {
  const [submission] = await db
    .select()
    .from(intakeSubmissions)
    .where(eq(intakeSubmissions.id, submissionId));
  if (!submission || submission.status === "processed") return;
  const [intake] = await db.select().from(intakes).where(eq(intakes.id, submission.intakeId));
  if (!intake) return;
  try {
    // The AI evaluates before anything is created; a failure is retried once, later.
    const target = intakeTarget(intake);
    const context = await loadEvaluationContext(db, target, today);
    const outcome = await evaluate(ai, context, target, submission, today, attempts < maxAttempts);
    const duplicate =
      outcome.kind === "evaluated" && outcome.evaluation.duplicate
        ? context.candidates.find((c) => c.identifier === outcome.evaluation.duplicate?.value)
        : undefined;
    const [stillThere] = duplicate
      ? await db.select({ id: workItems.id }).from(workItems).where(eq(workItems.id, duplicate.id))
      : [];
    if (
      duplicate &&
      stillThere &&
      intake.aiDuplicateMode === "skip" &&
      outcome.kind === "evaluated"
    )
      await recordRepeat(
        db,
        submission,
        intake,
        duplicate,
        outcome.evaluation.duplicate?.reason ?? "",
        at,
      );
    else await createWorkItem(db, submission, intake, at, { outcome, context });
  } catch (error) {
    if (!(error instanceof SubmissionFailure)) throw error;
    await db
      .update(intakeSubmissions)
      .set({ status: "failed", error: capAiError(error.message), processedAt: at })
      .where(eq(intakeSubmissions.id, submission.id));
  }
  // The log keeps processed submissions for 30 days; the data lives on in the work item.
  await db
    .delete(intakeSubmissions)
    .where(
      and(
        eq(intakeSubmissions.status, "processed"),
        lt(intakeSubmissions.processedAt, new Date(at.getTime() - SUBMISSION_LOG_RETENTION_MS)),
      ),
    );
}

/** One retry after five minutes (the AI may be down), then it goes on without it. */
const MAX_ATTEMPTS = 2;

export function intakeJobHandler({ db, ai }: { db: Database; ai: AiClient }): JobHandler {
  return {
    concurrency: 2,
    retry: { maxAttempts: MAX_ATTEMPTS, baseDelayMs: AI_RETRY_DELAY_MS },
    async run(job) {
      const { submissionId } = job.payload as { submissionId?: string };
      if (!submissionId) return;
      try {
        await processSubmission(db, submissionId, {
          ai,
          attempts: job.attempts,
          maxAttempts: MAX_ATTEMPTS,
        });
      } catch (error) {
        if (job.attempts < MAX_ATTEMPTS) throw error;
        // The last run failed for another reason too: it must not wait unseen.
        await db
          .update(intakeSubmissions)
          .set({ status: "failed", error: capAiError(String(error)), processedAt: new Date() })
          .where(eq(intakeSubmissions.id, submissionId));
        throw new GiveUpError(String(error));
      }
    },
  };
}

/**
 * Turns stored submissions into work items, in the background (job kind `intake.submission`,
 * ADR 0107/0110). Without AI: the work item is created in the intake's area (and sub-area) with the
 * configured type and status, the text as description and the origin; `created_by` stays `NULL`.
 */
import {
  AI_RETRY_DELAY_MS,
  capAiError,
  type Evaluation,
  normalizeTitle,
  SUBMISSION_LOG_RETENTION_MS,
  workItemIdentifier,
} from "@leeroy/core";
import { and, eq, lt, sql } from "drizzle-orm";
import { type Actor, systemActor } from "../activity/actor.ts";
import { recordCreated, recordSystemComment, trackChanges } from "../activity/record.ts";
import type { AiClient } from "../ai/client.ts";
import type { Database } from "../db/client.ts";
import {
  areas,
  intakeSubmissions,
  intakes,
  subAreas,
  workItemLabels,
  workItemRelations,
  workItems,
} from "../db/schema.ts";
import { GiveUpError, type JobHandler } from "../jobs/worker.ts";
import { localToday } from "../lib/clock.ts";
import { findType, isAllowedInArea, loadConfig } from "../types/config.ts";
import {
  type EvaluationContext,
  type EvaluationOutcome,
  evaluate,
  loadEvaluationContext,
} from "./evaluation.ts";
import { INTAKE_JOB } from "./public.ts";

export { INTAKE_JOB };

/** The intake as an actor of activity (ADR 0108): its name is a snapshot. */
export const intakeActor = (intake: { id: string; name: string }): Actor => ({
  kind: "intake",
  userId: null,
  apiTokenId: null,
  intakeId: intake.id,
  name: intake.name,
  apiTokenName: null,
});

/** The AI as an actor: its field changes are ordinary activity of "AI" (ADR 0108). */
export const aiActor = (): Actor => ({
  kind: "ai",
  userId: null,
  apiTokenId: null,
  intakeId: null,
  name: "AI",
  apiTokenName: null,
});

interface Evaluated {
  outcome: EvaluationOutcome;
  context: EvaluationContext;
}

/** What the system comment of an evaluation lists. */
interface ChangeNote {
  field: "subArea" | "labels" | "priority" | "weight" | "startDate" | "dueDate";
  value: string;
  reason: string;
}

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
        description: submission.text,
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
    await applyEvaluation(tx as unknown as Database, intake, item.id, evaluated, at);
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

const display = (evaluation: Evaluation, context: EvaluationContext): ChangeNote[] => {
  const notes: ChangeNote[] = [];
  const name = <T extends { id: string }>(list: T[], id: string, pick: (x: T) => string) =>
    pick(list.find((x) => x.id === id) as T);
  if (evaluation.subArea)
    notes.push({
      field: "subArea",
      value: name(context.subAreas, evaluation.subArea.value, (x) => x.name),
      reason: evaluation.subArea.reason,
    });
  for (const label of evaluation.labels)
    notes.push({
      field: "labels",
      value: name(context.labels, label.value, (x) => x.name),
      reason: label.reason,
    });
  if (evaluation.priority)
    notes.push({
      field: "priority",
      value: evaluation.priority.value,
      reason: evaluation.priority.reason,
    });
  if (evaluation.weight)
    notes.push({
      field: "weight",
      value: name(context.weightSteps, evaluation.weight.value, (x) => x.label),
      reason: evaluation.weight.reason,
    });
  if (evaluation.startDate)
    notes.push({
      field: "startDate",
      value: evaluation.startDate.value,
      reason: evaluation.startDate.reason,
    });
  if (evaluation.dueDate)
    notes.push({
      field: "dueDate",
      value: evaluation.dueDate.value,
      reason: evaluation.dueDate.reason,
    });
  return notes;
};

/**
 * What the AI decided goes onto the new work item in the same transaction, as ordinary activity
 * of "AI" after "created via intake", plus one system comment that lists every change with its
 * reason. A failed or unavailable AI leaves a system comment and nothing else.
 */
async function applyEvaluation(
  tx: Database,
  intake: typeof intakes.$inferSelect,
  itemId: string,
  { outcome, context }: Evaluated,
  at: Date,
) {
  if (outcome.kind === "unavailable") {
    await recordSystemComment(tx, intake.workspaceId, itemId, systemActor(), "ai.unavailable");
    return;
  }
  if (outcome.kind === "failed") {
    await recordSystemComment(tx, intake.workspaceId, itemId, systemActor(), "ai.failed", {
      error: outcome.error,
    });
    return;
  }
  if (outcome.kind !== "evaluated") return;
  const { evaluation } = outcome;

  const duplicate = evaluation.duplicate
    ? context.candidates.find((c) => c.identifier === evaluation.duplicate?.value)
    : undefined;
  const duplicateStillThere = duplicate
    ? (await tx.select({ id: workItems.id }).from(workItems).where(eq(workItems.id, duplicate.id)))
        .length > 0
    : false;

  const notes = display(evaluation, context);
  await trackChanges(
    tx,
    intake.workspaceId,
    aiActor(),
    [itemId, duplicateStillThere ? duplicate?.id : null],
    async () => {
      const set: Partial<typeof workItems.$inferInsert> = {};
      if (evaluation.subArea) set.subAreaId = evaluation.subArea.value;
      if (evaluation.priority) set.priority = evaluation.priority.value;
      if (evaluation.weight) set.weightStepId = evaluation.weight.value;
      if (evaluation.startDate) set.startDate = evaluation.startDate.value;
      if (evaluation.dueDate) set.dueDate = evaluation.dueDate.value;
      if (Object.keys(set).length > 0)
        await tx.update(workItems).set(set).where(eq(workItems.id, itemId));
      if (evaluation.labels.length > 0)
        await tx.insert(workItemLabels).values(
          evaluation.labels.map((label) => ({
            workspaceId: intake.workspaceId,
            workItemId: itemId,
            labelId: label.value,
          })),
        );
      if (duplicateStillThere && duplicate && intake.aiDuplicateMode === "mark")
        await tx.insert(workItemRelations).values({
          workspaceId: intake.workspaceId,
          sourceId: itemId,
          targetId: duplicate.id,
          kind: "duplicate_of",
        });
    },
    { now: new Date(at.getTime() + 1) },
  );

  const mentionsDuplicate =
    duplicateStillThere &&
    duplicate &&
    (intake.aiDuplicateMode === "mark" || intake.aiDuplicateMode === "comment");
  if (notes.length > 0 || mentionsDuplicate)
    await recordSystemComment(tx, intake.workspaceId, itemId, aiActor(), "intake.evaluation", {
      changes: notes,
      ...(mentionsDuplicate && {
        duplicateItem: {
          item: { id: duplicate.id, identifier: duplicate.identifier, title: duplicate.title },
        },
        duplicateReason: evaluation.duplicate?.reason ?? "",
        duplicateMode: intake.aiDuplicateMode,
      }),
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
        title: submission.title,
        text: submission.text,
        name: submission.name ?? "",
        email: submission.email ?? "",
        time: submission.createdAt.toISOString(),
        reason,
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
    const context = await loadEvaluationContext(db, intake, today);
    const outcome = await evaluate(ai, context, intake, submission, today, attempts < maxAttempts);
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

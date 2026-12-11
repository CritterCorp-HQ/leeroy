/**
 * Turns stored submissions into work items, in the background (job kind `intake.submission`,
 * ADR 0107/0110). Without AI: the work item is created in the intake's area (and sub-area) with the
 * configured type and status, the text as description and the origin; `created_by` stays `NULL`.
 */
import {
  capAiError,
  normalizeTitle,
  SUBMISSION_LOG_RETENTION_MS,
  workItemIdentifier,
} from "@leeroy/core";
import { and, eq, lt, sql } from "drizzle-orm";
import type { Actor } from "../activity/actor.ts";
import { recordCreated } from "../activity/record.ts";
import type { Database } from "../db/client.ts";
import { areas, intakeSubmissions, intakes, subAreas, workItems } from "../db/schema.ts";
import type { JobHandler } from "../jobs/worker.ts";
import { findType, isAllowedInArea, loadConfig } from "../types/config.ts";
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

/** What went wrong in a way an owner can act on. */
class SubmissionFailure extends Error {}

async function createWorkItem(
  db: Database,
  submission: typeof intakeSubmissions.$inferSelect,
  intake: typeof intakes.$inferSelect,
  at: Date,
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
 * Processes one submission. Domain failures end as `failed` in the log (owners process again or
 * discard); anything else (the database) is thrown so the job queue retries.
 */
export async function processSubmission(db: Database, submissionId: string, at = new Date()) {
  const [submission] = await db
    .select()
    .from(intakeSubmissions)
    .where(eq(intakeSubmissions.id, submissionId));
  if (!submission || submission.status === "processed") return;
  const [intake] = await db.select().from(intakes).where(eq(intakes.id, submission.intakeId));
  if (!intake) return;
  try {
    await createWorkItem(db, submission, intake, at);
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

export function intakeJobHandler({ db }: { db: Database }): JobHandler {
  return {
    concurrency: 2,
    retry: { maxAttempts: 3, baseDelayMs: 5_000 },
    async run(job) {
      const { submissionId } = job.payload as { submissionId?: string };
      if (submissionId) await processSubmission(db, submissionId);
    },
  };
}

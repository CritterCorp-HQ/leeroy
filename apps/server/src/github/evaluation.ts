/**
 * The AI evaluation of a work item an issue became (job kind `github.evaluate`, ADR 0112). The
 * issue's title and text are untrusted input, like a submission of an intake; the author's login
 * is not sent.
 */
import { AI_RETRY_DELAY_MS, GITHUB_DUPLICATE_MODES, parseClassifyOptions } from "@leeroy/core";
import { and, eq } from "drizzle-orm";
import { applyEvaluation } from "../ai/apply.ts";
import type { AiClient } from "../ai/client.ts";
import { evaluate, loadEvaluationContext } from "../ai/evaluation.ts";
import type { Database } from "../db/client.ts";
import { areas, githubConnections, githubIssues, workItems } from "../db/schema.ts";
import type { JobHandler } from "../jobs/worker.ts";
import { localToday } from "../lib/clock.ts";

export const GITHUB_EVALUATE_JOB = "github.evaluate";

/** One retry after five minutes, then the work item stays without AI. */
const MAX_ATTEMPTS = 2;

export async function evaluateImported(
  db: Database,
  { connectionId, issueId }: { connectionId: string; issueId: string },
  {
    ai,
    at = new Date(),
    today = localToday(),
    attempts = 1,
  }: { ai: AiClient; at?: Date; today?: string; attempts?: number },
) {
  const [row] = await db
    .select({ item: workItems, areaArchivedAt: areas.archivedAt })
    .from(githubIssues)
    .innerJoin(workItems, eq(workItems.id, githubIssues.workItemId))
    .innerJoin(areas, eq(areas.id, workItems.areaId))
    .where(and(eq(githubIssues.id, issueId), eq(githubIssues.aiPending, true)));
  const [connection] = await db
    .select()
    .from(githubConnections)
    .where(eq(githubConnections.id, connectionId));
  // Deleted, archived or evaluated in the meantime: nothing to do.
  if (!row || !connection || row.item.archivedAt || row.areaArchivedAt) return;
  const { item } = row;
  const target = {
    workspaceId: item.workspaceId,
    areaId: item.areaId,
    // A connection of one sub-area looks only there, as long as the work item is still in it.
    subAreaId: connection.subAreaId === null ? null : item.subAreaId,
    typeId: item.typeId,
    duplicate: GITHUB_DUPLICATE_MODES.find((m) => m === connection.aiDuplicateMode) ?? null,
    classify: parseClassifyOptions(connection.aiClassify),
    hints: connection.aiHints,
    excludeItemId: item.id,
  };
  const context = await loadEvaluationContext(db, target, today);
  const outcome = await evaluate(
    ai,
    context,
    target,
    { title: item.title, text: item.description },
    today,
    attempts < MAX_ATTEMPTS,
  );
  await db.transaction(async (tx) => {
    // Claimed in the same transaction, so a repeated run applies nothing twice.
    const [claimed] = await tx
      .update(githubIssues)
      .set({ aiPending: false })
      .where(and(eq(githubIssues.id, issueId), eq(githubIssues.aiPending, true)))
      .returning({ id: githubIssues.id });
    if (claimed)
      await applyEvaluation(
        tx as unknown as Database,
        {
          workspaceId: item.workspaceId,
          duplicate: target.duplicate,
          commentKey: "github.evaluation",
        },
        item.id,
        { outcome, context },
        at,
      );
  });
}

export function githubEvaluationJobHandler({ db, ai }: { db: Database; ai: AiClient }): JobHandler {
  return {
    concurrency: 2,
    retry: { maxAttempts: MAX_ATTEMPTS, baseDelayMs: AI_RETRY_DELAY_MS },
    async run(job) {
      const payload = job.payload as { connectionId?: string; issueId?: string };
      if (payload.connectionId && payload.issueId)
        await evaluateImported(
          db,
          { connectionId: payload.connectionId, issueId: payload.issueId },
          { ai, attempts: job.attempts },
        );
    },
  };
}

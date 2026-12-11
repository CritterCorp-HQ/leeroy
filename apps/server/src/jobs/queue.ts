import { failureOutcome, leaseEnd, type RetryPolicy, retentionCutoff } from "@leeroy/core";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { executedRows } from "../db/client.ts";
import { jobs } from "../db/schema.ts";

export interface ClaimedJob {
  id: string;
  workspaceId: string;
  kind: string;
  payload: unknown;
  /** Runs including this one. */
  attempts: number;
}

export interface EnqueueOptions {
  workspaceId: string;
  kind: string;
  payload?: unknown;
  /** Not before this time (default: now). */
  runAfter?: Date;
}

/** Adds a job. Pass a transaction as `db` to make it atomic with the change that causes it. */
export async function enqueueJob(db: Database, options: EnqueueOptions): Promise<string> {
  const [row] = await db
    .insert(jobs)
    .values({
      workspaceId: options.workspaceId,
      kind: options.kind,
      payload: options.payload ?? {},
      ...(options.runAfter ? { runAfter: options.runAfter } : {}),
    })
    .returning({ id: jobs.id });
  if (!row) throw new Error("job was not inserted");
  return row.id;
}

/**
 * Claims up to `limit` jobs of `kind` that are due (waiting, or running with an expired lease) in
 * one statement. `FOR UPDATE SKIP LOCKED` lets concurrent claimers pass each other's rows, so no
 * job is handed out twice.
 */
export async function claimJobs(
  db: Database,
  kind: string,
  limit: number,
  now: Date,
  leaseMs: number,
): Promise<ClaimedJob[]> {
  if (limit <= 0) return [];
  const result = await db.execute(sql`
    update jobs set
      status = 'running',
      attempts = attempts + 1,
      lease_until = ${leaseEnd(now, leaseMs).toISOString()}::timestamptz,
      updated_at = ${now.toISOString()}::timestamptz
    where id in (
      select id from jobs
      where kind = ${kind}
        and ((status = 'pending' and run_after <= ${now.toISOString()}::timestamptz)
          or (status = 'running' and lease_until <= ${now.toISOString()}::timestamptz))
      order by run_after, created_at
      limit ${limit}
      for update skip locked
    )
    returning id, workspace_id, kind, payload, attempts`);
  return executedRows(result).map((row) => ({
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    kind: String(row.kind),
    payload: row.payload,
    attempts: Number(row.attempts),
  }));
}

/** Pushes the lease of running jobs out; a job whose lease was lost to another process is skipped. */
export async function renewLeases(db: Database, ids: string[], now: Date, leaseMs: number) {
  if (ids.length === 0) return;
  await db
    .update(jobs)
    .set({ leaseUntil: leaseEnd(now, leaseMs) })
    .where(and(inArray(jobs.id, ids), eq(jobs.status, "running")));
}

export async function completeJob(db: Database, id: string, now: Date) {
  await db
    .update(jobs)
    .set({ status: "done", leaseUntil: null, lastError: null, finishedAt: now })
    .where(and(eq(jobs.id, id), eq(jobs.status, "running")));
}

/** Records an error: back to `pending` after the backoff, or `failed` for good. */
export async function failJob(
  db: Database,
  job: Pick<ClaimedJob, "id" | "attempts">,
  policy: RetryPolicy,
  error: string,
  now: Date,
  giveUp = false,
) {
  const outcome = failureOutcome(policy, job.attempts, now, giveUp);
  await db
    .update(jobs)
    .set(
      outcome.status === "pending"
        ? { status: "pending", runAfter: outcome.runAfter, leaseUntil: null, lastError: error }
        : { status: "failed", leaseUntil: null, lastError: error, finishedAt: now },
    )
    .where(and(eq(jobs.id, job.id), eq(jobs.status, "running")));
}

/** Gives a running job back without counting the run (clean shutdown). */
export async function releaseJob(db: Database, id: string) {
  await db
    .update(jobs)
    .set({ status: "pending", leaseUntil: null, attempts: sql`greatest(${jobs.attempts} - 1, 0)` })
    .where(and(eq(jobs.id, id), eq(jobs.status, "running")));
}

/** Deletes `done` jobs of `kind` finished before the retention. Failed jobs stay. */
export async function deleteFinishedJobs(
  db: Database,
  kind: string,
  retentionMs: number | null,
  now: Date,
) {
  const cutoff = retentionCutoff(now, retentionMs);
  if (!cutoff) return;
  await db
    .delete(jobs)
    .where(and(eq(jobs.kind, kind), eq(jobs.status, "done"), lt(jobs.finishedAt, cutoff)));
}

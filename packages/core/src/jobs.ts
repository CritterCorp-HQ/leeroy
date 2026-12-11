/**
 * Scheduling rules of the background job queue (ADR 0107): when a job is due, when it is tried
 * again, when a lease has expired. Pure: the server's queue and worker apply them to rows.
 */

export type JobStatus = "pending" | "running" | "done" | "failed";

/** How a kind of job is run again after an error. */
export interface RetryPolicy {
  /** Total number of runs including the first; 1 = never run again. */
  maxAttempts: number;
  /** Wait before the first retry, in milliseconds. */
  baseDelayMs: number;
  /** Each further retry waits this many times longer than the one before (default 2). */
  factor?: number;
  /** No retry waits longer than this (default: no limit). */
  maxDelayMs?: number;
}

/** The wait before the next run after `attempts` runs that failed (≥ 1). */
export function retryDelayMs(policy: RetryPolicy, attempts: number): number {
  const delay = policy.baseDelayMs * (policy.factor ?? 2) ** Math.max(0, attempts - 1);
  return Math.min(delay, policy.maxDelayMs ?? Number.POSITIVE_INFINITY);
}

export type FailureOutcome = { status: "pending"; runAfter: Date } | { status: "failed" };

/**
 * What happens to a job whose run number `attempts` (counting this one) ended in an error:
 * a new run after the backoff, or `failed` once the attempts are used up or the handler gave up.
 */
export function failureOutcome(
  policy: RetryPolicy,
  attempts: number,
  now: Date,
  giveUp = false,
): FailureOutcome {
  if (giveUp || attempts >= policy.maxAttempts) return { status: "failed" };
  return { status: "pending", runAfter: new Date(now.getTime() + retryDelayMs(policy, attempts)) };
}

/** A job is due when it waits and its time has come. */
export function isDue(job: { status: JobStatus; runAfter: Date }, now: Date): boolean {
  return job.status === "pending" && job.runAfter.getTime() <= now.getTime();
}

/** A running job whose lease ran out belongs to a process that stopped: it is taken up again. */
export function leaseExpired(job: { status: JobStatus; leaseUntil: Date | null }, now: Date) {
  return (
    job.status === "running" &&
    (job.leaseUntil === null || job.leaseUntil.getTime() <= now.getTime())
  );
}

/** The end of a lease that starts (or is renewed) at `now`. */
export function leaseEnd(now: Date, leaseMs: number): Date {
  return new Date(now.getTime() + leaseMs);
}

/** Done jobs older than the retention are deleted; `null` keeps them. */
export function retentionCutoff(now: Date, retentionMs: number | null): Date | null {
  return retentionMs === null ? null : new Date(now.getTime() - retentionMs);
}

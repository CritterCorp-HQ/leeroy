import type { RetryPolicy } from "@leeroy/core";
import type { Logger } from "pino";
import type { Database } from "../db/client.ts";
import {
  type ClaimedJob,
  claimJobs,
  completeJob,
  deleteFinishedJobs,
  failJob,
  releaseJob,
  renewLeases,
} from "./queue.ts";

/** Thrown by a handler to fail the job at once, whatever attempts are left. */
export class GiveUpError extends Error {}

export interface JobHandler {
  /** At most this many jobs of the kind run at once in this process (default 1). */
  concurrency?: number;
  retry: RetryPolicy;
  /** How long `done` jobs are kept, in milliseconds; omitted = deleted right away. */
  retentionMs?: number | null;
  /** `signal` aborts when the worker stops; a handler that can stop early should honour it. */
  run(job: ClaimedJob, signal: AbortSignal): Promise<void>;
}

export interface WorkerOptions {
  db: Database;
  log: Pick<Logger, "info" | "warn" | "error">;
  /** Injected so tests can pin time. */
  now?: () => Date;
  /** How often the loop looks for due jobs. */
  pollMs?: number;
  /** A run holds a lease this long and renews it at a third of it. */
  leaseMs?: number;
}

/**
 * The in-process worker of the job queue (ADR 0107). Knows nothing about what jobs do: handlers
 * are registered per kind. `tick()` runs one round deterministically (tests, demo); `start()`
 * repeats it on a timer.
 */
export class JobWorker {
  readonly #handlers = new Map<string, JobHandler>();
  readonly #schedulers: ((now: Date) => Promise<void>)[] = [];
  readonly #running = new Map<string, Promise<void>>();
  readonly #runningByKind = new Map<string, number>();
  readonly #abort = new AbortController();
  readonly #db: Database;
  readonly #log: WorkerOptions["log"];
  readonly #now: () => Date;
  readonly #pollMs: number;
  readonly #leaseMs: number;
  #timer: ReturnType<typeof setInterval> | undefined;
  #heartbeat: ReturnType<typeof setInterval> | undefined;
  #stopping = false;

  constructor(options: WorkerOptions) {
    this.#db = options.db;
    this.#log = options.log;
    this.#now = options.now ?? (() => new Date());
    this.#pollMs = options.pollMs ?? 2000;
    this.#leaseMs = options.leaseMs ?? 60_000;
  }

  register(kind: string, handler: JobHandler) {
    if (this.#handlers.has(kind)) throw new Error(`job kind "${kind}" is already registered`);
    this.#handlers.set(kind, handler);
  }

  /** Runs before every round: recurring work enqueues the jobs that are due (ADR 0112). */
  every(schedule: (now: Date) => Promise<void>) {
    this.#schedulers.push(schedule);
  }

  /** Claims what is due and starts it; resolves with the number of jobs started, not finished. */
  async tick(): Promise<number> {
    if (this.#stopping) return 0;
    for (const schedule of this.#schedulers) await schedule(this.#now());
    let started = 0;
    for (const [kind, handler] of this.#handlers) {
      const free = (handler.concurrency ?? 1) - (this.#runningByKind.get(kind) ?? 0);
      const claimed = await claimJobs(this.#db, kind, free, this.#now(), this.#leaseMs);
      for (const job of claimed) this.#start(job, handler);
      started += claimed.length;
      await deleteFinishedJobs(this.#db, kind, handler.retentionMs ?? 0, this.#now());
    }
    return started;
  }

  /** Ticks until nothing is running and nothing is due. For tests and scripted runs. */
  async drain(): Promise<void> {
    let started: number;
    do {
      started = await this.tick();
      await this.idle();
    } while (started > 0);
  }

  /** Resolves when every running job has finished. */
  async idle(): Promise<void> {
    while (this.#running.size > 0) await Promise.allSettled([...this.#running.values()]);
  }

  start() {
    if (this.#timer) return;
    const guarded = () =>
      this.tick().catch((error) => this.#log.error({ error }, "job tick failed"));
    this.#timer = setInterval(guarded, this.#pollMs);
    this.#heartbeat = setInterval(
      () =>
        renewLeases(this.#db, [...this.#running.keys()], this.#now(), this.#leaseMs).catch(
          (error) => this.#log.warn({ error }, "renewing job leases failed"),
        ),
      this.#leaseMs / 3,
    );
    void guarded();
  }

  /**
   * Stops claiming, waits up to `graceMs` for running jobs and hands the rest back (they run
   * again on the next start without having used an attempt).
   */
  async stop(graceMs = 10_000): Promise<void> {
    this.#stopping = true;
    clearInterval(this.#timer);
    clearInterval(this.#heartbeat);
    this.#timer = this.#heartbeat = undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<"timeout">((resolve) => {
      timeout = setTimeout(() => resolve("timeout"), graceMs);
    });
    const outcome = await Promise.race([this.idle().then(() => "idle" as const), grace]);
    clearTimeout(timeout);
    if (outcome === "timeout") {
      this.#abort.abort();
      const left = [...this.#running.keys()];
      await Promise.all(left.map((id) => releaseJob(this.#db, id)));
      this.#log.warn({ jobs: left.length }, "released running jobs on shutdown");
    }
  }

  #start(job: ClaimedJob, handler: JobHandler) {
    this.#runningByKind.set(job.kind, (this.#runningByKind.get(job.kind) ?? 0) + 1);
    const run = this.#execute(job, handler).finally(() => {
      this.#running.delete(job.id);
      this.#runningByKind.set(job.kind, (this.#runningByKind.get(job.kind) ?? 1) - 1);
    });
    this.#running.set(job.id, run);
  }

  async #execute(job: ClaimedJob, handler: JobHandler) {
    try {
      await handler.run(job, this.#abort.signal);
      if (this.#abort.signal.aborted) return; // released by stop()
      await completeJob(this.#db, job.id, this.#now());
    } catch (error) {
      if (this.#abort.signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      this.#log.warn(
        { job: job.id, kind: job.kind, attempt: job.attempts, error: message },
        "job failed",
      );
      await failJob(
        this.#db,
        job,
        handler.retry,
        message,
        this.#now(),
        error instanceof GiveUpError,
      ).catch((e) => this.#log.error({ error: e }, "recording a job failure failed"));
    }
  }
}

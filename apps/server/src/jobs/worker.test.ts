import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { jobs, workspaces } from "../db/schema.ts";
import { createTestDatabase } from "../test/harness.ts";
import { claimJobs, enqueueJob as enqueue } from "./queue.ts";
import { GiveUpError, JobWorker } from "./worker.ts";

const test = await createTestDatabase();
const { db } = test;
afterAll(() => test.close());
beforeEach(() => test.reset());

const silent = { info() {}, warn() {}, error() {} };
const retry = { maxAttempts: 3, baseDelayMs: 1000 };

let clock = new Date("2026-12-11T10:00:00Z");
const now = () => clock;
const advance = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};
beforeEach(() => {
  clock = new Date("2026-12-11T10:00:00Z");
});

async function workspace() {
  const [row] = await db.insert(workspaces).values({ name: "W" }).returning();
  if (!row) throw new Error("no workspace");
  return row.id;
}
const makeWorker = (leaseMs = 60_000) => new JobWorker({ db, log: silent, now, leaseMs });
/** Due at the test clock, not at the database's real time. */
const enqueueJob = (database: typeof db, options: Parameters<typeof enqueue>[1]) =>
  enqueue(database, { runAfter: clock, ...options });
const rows = () => db.select().from(jobs);

describe("job queue", () => {
  it("runs a job with its payload and keeps it as done until the retention passed", async () => {
    const workspaceId = await workspace();
    const seen: unknown[] = [];
    const worker = makeWorker();
    worker.register("demo", {
      retry,
      retentionMs: 1000,
      run: async (job) => void seen.push(job.payload),
    });
    await enqueueJob(db, { workspaceId, kind: "demo", payload: { n: 1 } });
    await worker.drain();
    expect(seen).toEqual([{ n: 1 }]);
    expect((await rows()).map((j) => [j.status, j.attempts])).toEqual([["done", 1]]);
    advance(1500);
    await worker.tick();
    expect(await rows()).toEqual([]);
  });

  it("does not run a job before run_after", async () => {
    const workspaceId = await workspace();
    let runs = 0;
    const worker = makeWorker();
    worker.register("demo", { retry, run: async () => void runs++ });
    await enqueueJob(db, { workspaceId, kind: "demo", runAfter: new Date(clock.getTime() + 5000) });
    await worker.drain();
    expect(runs).toBe(0);
    advance(5000);
    await worker.drain();
    expect(runs).toBe(1);
  });

  it("never hands a job to two claimers", async () => {
    const workspaceId = await workspace();
    for (let i = 0; i < 6; i++) await enqueueJob(db, { workspaceId, kind: "demo" });
    const claims = await Promise.all([1, 2, 3].map(() => claimJobs(db, "demo", 4, clock, 60_000)));
    const ids = claims.flat().map((job) => job.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });

  it("limits concurrency per kind", async () => {
    const workspaceId = await workspace();
    let active = 0;
    let peak = 0;
    const worker = makeWorker();
    worker.register("demo", {
      retry,
      concurrency: 2,
      run: async () => {
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
      },
    });
    for (let i = 0; i < 5; i++) await enqueueJob(db, { workspaceId, kind: "demo" });
    await worker.drain();
    expect(peak).toBe(2);
    expect((await rows()).every((j) => j.status === "done")).toBe(true);
  });

  it("retries after the backoff and gives up after the last attempt", async () => {
    const workspaceId = await workspace();
    const worker = makeWorker();
    worker.register("demo", {
      retry,
      run: async (job) => {
        throw new Error(`boom ${job.attempts}`);
      },
    });
    await enqueueJob(db, { workspaceId, kind: "demo" });
    await worker.drain();
    let [job] = await rows();
    expect([job?.status, job?.attempts, job?.lastError]).toEqual(["pending", 1, "boom 1"]);
    await worker.drain(); // backoff not over yet
    expect((await rows())[0]?.attempts).toBe(1);
    advance(1000);
    await worker.drain();
    expect((await rows())[0]?.attempts).toBe(2);
    advance(2000);
    await worker.drain();
    [job] = await rows();
    expect([job?.status, job?.attempts, job?.lastError]).toEqual(["failed", 3, "boom 3"]);
    advance(10 * 3600_000);
    await worker.drain();
    expect(await rows()).toHaveLength(1); // failed jobs stay
  });

  it("fails at once when the handler gives up", async () => {
    const workspaceId = await workspace();
    const worker = makeWorker();
    worker.register("demo", {
      retry,
      run: async () => {
        throw new GiveUpError("no point");
      },
    });
    await enqueueJob(db, { workspaceId, kind: "demo" });
    await worker.drain();
    expect((await rows()).map((j) => [j.status, j.attempts])).toEqual([["failed", 1]]);
  });

  it("takes a job up again once the lease of a stopped process expired", async () => {
    const workspaceId = await workspace();
    await enqueueJob(db, { workspaceId, kind: "demo" });
    await claimJobs(db, "demo", 1, clock, 60_000); // a process claims it and dies
    let runs = 0;
    const worker = makeWorker();
    worker.register("demo", { retry, run: async () => void runs++ });
    await worker.drain();
    expect(runs).toBe(0); // lease still valid: someone may be working on it
    advance(61_000);
    await worker.drain();
    expect(runs).toBe(1);
    expect((await rows()).map((j) => [j.status, j.attempts])).toEqual([["done", 2]]);
  });

  it("releases jobs still running when the grace period ends", async () => {
    const workspaceId = await workspace();
    const worker = makeWorker();
    worker.register("demo", {
      retry,
      run: (_job, signal) => new Promise((_, reject) => signal.addEventListener("abort", reject)),
    });
    await enqueueJob(db, { workspaceId, kind: "demo" });
    await worker.tick();
    await worker.stop(10);
    expect((await rows()).map((j) => [j.status, j.attempts])).toEqual([["pending", 0]]);
  });

  it("deletes a workspace's jobs with the workspace", async () => {
    const workspaceId = await workspace();
    await enqueueJob(db, { workspaceId, kind: "demo" });
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    expect(await rows()).toEqual([]);
  });
});

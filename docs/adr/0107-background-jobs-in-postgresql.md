# 0107 — Background jobs: a PostgreSQL table and an in-process worker

- **Status:** Accepted
- **Date:** 2026-12-11

## Context

Leeroy must do work after a request has been answered: the intake (LR-4) accepts a submission at
once and processes it later, possibly with an AI call of up to two minutes; e-mail intake and
reminders follow. A submission must never be lost and work must resume after a restart. Vision
principle 5 allows no additional service.

## Decision

- **A `jobs` table in PostgreSQL** (ADR 0003), workspace-bound with a cascading foreign key
  (ADR 0027): `kind`, `payload` (JSON), `status` (`pending | running | done | failed`),
  `attempts`, `run_after`, `lease_until`, `last_error`, timestamps. A job can be inserted in the
  same transaction as the change that causes it, so it is never lost nor orphaned.
- **A worker inside the server process** polls for due jobs and runs the handler registered for
  the job's `kind`. The queue knows nothing about intakes or AI.
- **Claiming** is one `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`, so several
  processes never take the same job. Concurrency is limited per kind **per process**.
- **Lease instead of "everything running at start":** a claimed job gets `lease_until`; the worker
  renews it every third of the lease while the handler runs. A `running` job whose lease expired
  belongs to a process that died and is claimed again like a due one. This is also correct with
  several processes, where a start must not touch the other's jobs.
- **Retries per kind:** `maxAttempts`, exponential backoff (`baseDelayMs`, `factor`,
  `maxDelayMs`). A handler can throw `GiveUpError` to fail at once. After the last attempt the job
  is `failed` with its error and stays; the feature decides what that means for the user.
- **Cleanup:** `done` jobs are deleted after the kind's retention (default: right away); `failed`
  jobs are never deleted by the queue.
- **Shutdown:** the worker stops claiming, waits for running jobs up to a grace period, aborts the
  rest through an `AbortSignal` and releases them without counting the attempt.
- **Pure rules in `packages/core`** (backoff, due, lease expiry, retention); the worker takes an
  injected clock and exposes `tick()`/`drain()` so tests and the demo run it deterministically.

## Why not pg-boss or graphile-worker

Both bring their own schema, migrations and conventions outside our migration check and the
workspace rule of ADR 0027 (every table cascades from a workspace, tested in `schema.test.ts`),
and a dependency for what is a few hundred lines here: a table, one claim statement, a loop. We
need no cron, pub/sub or throughput beyond a few jobs per second. If that changes, the table can
be swapped for one of them behind `enqueueJob` and `register`.

## Consequences

- Handlers must be idempotent: a job can run twice (lease expired while the handler was still
  alive, e.g. after a long pause of the process).
- The poll interval (default 2 s) is the latency of a new job; no `LISTEN/NOTIFY` for now.
- Per-kind concurrency is per process; with several processes the limit multiplies.
- PGlite (tests) has one connection, so the tests check that concurrent claims never overlap but
  cannot exercise real lock contention; `SKIP LOCKED` is PostgreSQL's own guarantee.

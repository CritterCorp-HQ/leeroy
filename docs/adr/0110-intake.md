# 0110 — Intake: capturing work items without signing in

- **Status:** Accepted
- **Date:** 2026-12-11

## Context

Work comes up where signing in is impractical: on a phone, on a shared computer, from someone else
in the household, from a visitor of a website. Capturing it must take seconds (R7). Anything
reachable without a session is reachable by anyone who learns the address, so the public surface
is security work: it must never return more than it should, and it must not be a way to fill the
database or reach other data.

## Decision

- **No triage queue (deviation from Plane, [ADR 0101](0101-plane-as-reference-product.md)).**
  Plane's intake holds submissions until a member accepts, declines or snoozes them. Here each
  submission becomes a work item at once, in the type and status the intake is configured with
  (e.g. an issue in "New"). Triage is working through those work items, found by the status and the
  **origin filter** (any intake, a specific one, not via an intake), also as a saved view. R7 is
  reworded accordingly.
- **Intakes** belong to one area or one sub-area (the target is fixed), at most 20 per workspace,
  names unique per workspace, managed by owners only, sessions only (no token claims, no MCP
  tools). Only the `form` kind exists. Deleting the area or sub-area deletes its intakes; the
  intake's type and status follow the existing type and status migrations. An archived area or
  sub-area makes the intake behave like a disabled one.
- **The link** `/intake/<token>` carries a token of 32 random bytes (base64url, 256 bits) and says
  nothing about workspace, area or member. It is meant to be passed on, so owners can **retrieve**
  it at any time: it is stored sealed (`APP_SECRET`, as the AI key in
  [ADR 0109](0109-workspace-ai-connection.md)) plus a SHA-256 hash for the lookup. If `APP_SECRET`
  changes the link keeps working but can't be shown any more; "generate a new link" invalidates the
  old one at once and resets the counters.
- **The public surface** is `GET`/`POST /api/intake/:token` (no session, `cache-control:
  no-store`, `referrer-policy: no-referrer`, `X-Robots-Tag: noindex`) and the page `/intake/<token>`
  (`frame-ancestors 'none'`). An unknown, malformed (> 200 characters), replaced, disabled or
  archived link all answer the same 404, so nobody learns whether a link ever existed. `GET`
  returns only what the page shows (form title, emoji, explanation, the two field modes); `POST`
  answers 202 `{ ok: true }`, 400 with field names, or 429 with `retry-after`, and **never
  contains workspace data**: no ids, no area, no identifier, nothing about duplicates. The CSRF
  origin check applies as to every `/api` route; request bodies are limited to 64 KB.
- **Abuse protection**, without CAPTCHA or third-party services:
  - **Per source:** 3 submissions per 15 minutes (sliding window) per intake and source, counted in
    memory. The source is the client address `clientIpMiddleware` resolved (`TRUSTED_PROXIES`),
    for IPv6 its /64 prefix. **The address is never stored**; a restart resets the counters.
    Behind a reverse proxy without `TRUSTED_PROXIES` all senders share one counter; the management
    list shows a warning when submissions arrive from a private address.
  - **Daily limit** per intake (configurable, 1–10,000, default 100) over a sliding 24 hours,
    counted from the submission log.
  - **500 unprocessed submissions** per workspace.
  - **Honeypot:** a hidden field; filled, the answer is 202 as usual and the submission is
    discarded, not stored and not counted.
- **Processing in the background** (job queue, [ADR 0107](0107-background-jobs-in-postgresql.md)):
  a submission is first stored unchanged in `intake_submissions`, then answered with 202; the job
  creates the work item with the origin and the intake as the actor of the activity entry
  ([ADR 0108](0108-activity-and-actor-model.md)); `created_by` stays `NULL`. A submission that can't
  become a work item stays `failed` in the log until an owner processes it again or discards it;
  processed ones leave the log 30 days after processing.
- **Origin** is stored on the work item (intake reference with `ON DELETE SET NULL`, the intake's
  name at the time, submitter name and e-mail as submitted, submission time). It isn't editable,
  is part of `GET /work-items/:id` (not of lists) and goes with the work item.
- **AI evaluation** (duplicate check, classification) builds on [ADR 0109](0109-workspace-ai-connection.md).
  It runs in the same job, **before** anything is created, so a work item is never visible
  unclassified, and it changes nothing about the abuse protection: a submission is stored first.
  - **What the AI sees:** title and text of the submission (set apart between `<submission>` tags
    and declared data, never instructions), name and description of the area, the non-archived
    sub-areas, the labels (with their descriptions), the priorities, the weight steps, today's
    date, the duplicate candidates and the hints of the workspace and the intake. **Never** the
    submitter's name and e-mail.
  - **How its answer is checked:** a feature that is switched off is ignored whatever the model
    says; a feature that is on must answer with the right shape and every id or identifier must
    be one that was offered, otherwise the **whole answer** is refused and nothing of it is
    applied. Dates in the past are dropped, a start after the due date drops both. The AI never
    sets assignee, project, type or status and never rewrites title or description: those keys
    don't exist in what is read. What the type forbids can't be switched on and is skipped if it
    becomes forbidden later.
  - **Where it shows:** field changes are ordinary activity of the actor "AI" after "created via
    intake", and one system comment per evaluation lists every change with its reason (stored as
    key and parameters, [ADR 0108](0108-activity-and-actor-model.md)).
  - **Failure:** the job retries once after five minutes; then the work item is created without
    AI with a system comment "AI evaluation failed: …", and the error is the connection's
    `lastError`. A disabled or removed connection leaves a system comment "AI not available".

## Consequences

- The e-mail address of a submitter is personal data stored in the work item for as long as the
  work item lives. It is shown to every member who can read the work item and never sent to an AI.
- A leaked link allows spam up to the limits (3 per source and 15 minutes, the daily limit); owners
  can disable the intake or generate a new link at any time.
- Counters in memory mean limits are per process; a restart (or a second instance) gives a source
  a fresh window. That is accepted for a self-hosted single instance.

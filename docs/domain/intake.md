# Intake

Owners define **intakes** on an area or sub-area. An intake receives submissions from people
without an account and turns each into a work item, without a triage queue (LR-4,
[ADR 0110](../adr/0110-intake.md)). The first and only kind is the **form intake**: a public form
under a secret link.

## Intakes

- Belongs to **one area or one sub-area**; the target is fixed (another target is a new intake).
  Several per area, at most **20 per workspace**; deleted with their area or sub-area.
- **Name:** internal, ≤ 80 characters, unique per workspace (case-insensitive); shown in the
  management list, the origin line, the activity and filters, never publicly.
- **Type and status** the work items are created in (the type must be allowed in the area, the
  status belongs to it). The intake creates the work item even if the type requires attributes it
  can't fill; the gaps stay as after a type change (hint in the detail).
- **Enabled** switch and **daily limit** (1–10,000, default 100).
- **Configuration follows the existing migrations:** a deleted status with a target moves the
  intakes to it, a deleted type to the target type's default status, a type removed from an area
  to the migration target. The delete dialogs count intakes with the work items: without a target
  the deletion is refused.
- **Archive:** while the area or sub-area is archived the link answers "not available"; the
  configuration works again after restoring.
- **Roles:** owners create, change, enable, regenerate the link of and delete intakes. Editors and
  viewers see the list read-only, without the link. Sessions only: no token claims, no MCP tools.

## The form

Form title (≤ 80, required) with an optional emoji (exactly one), an optional Markdown explanation
(≤ 5,000), and the **name** and **e-mail** fields, each `hidden`, `optional` or `required`.
Public fields: title (1–255, trimmed), text (optional, ≤ 10,000, becomes the description verbatim),
name (≤ 100), e-mail (format check, ≤ 254). A hidden field sent anyway is ignored.

The page shows the explanation, the fields, and after sending a fixed text ("Danke! Deine Meldung
ist angekommen.") with "Weitere Meldung senden"; on 429 the input is kept and the page says when
to try again. UI texts follow the browser language, German as fallback. It stores nothing on the
device, sends no cookies (`credentials: "omit"`), is `noindex`, can't be embedded and shows only a
discreet "Leeroy". The submitter gets no confirmation, ticket id or status link.

Mentions of members in the explanation are removed before the form is served.

## The link

`/intake/<token>`, 32 random bytes as base64url. Retrievable by owners (copy, QR code as SVG and
PNG), stored sealed with `APP_SECRET` plus a hash for the lookup. After `APP_SECRET` changed the link
still works but can't be shown ("Generate new link"). A new link invalidates the old one at once
and resets the counters. Unknown, malformed, replaced, disabled and archived links all give the same
404.

## Public API

No session; `cache-control: no-store`, `referrer-policy: no-referrer`, `X-Robots-Tag: noindex`.

- `GET /api/intake/:token` → `{ title, emoji, explanation, nameMode, emailMode }`
- `POST /api/intake/:token` `{ title, text?, name?, email?, website? }` →
  **202** `{ ok: true }`, **400** `{ error: "invalid_request", fields }`, **429** `{ error:
  "rate_limited" }` with `retry-after`, **404**, **413** (body over 64 KB).

No response ever contains workspace data.

## Abuse protection

- **Per source:** 3 per 15 minutes (sliding window) per intake and source: the client address
  (`TRUSTED_PROXIES`), for IPv6 the /64 prefix. In memory, **never stored**, reset by a restart, not
  configurable. Behind a reverse proxy without `TRUSTED_PROXIES` all senders share one counter
  ([deployment](../operations/deployment.md#client-ip-and-trusted_proxies)); the list warns when
  submissions come from a private address.
- **Daily limit** per intake (24 hours sliding, from the log); "daily limit reached" in the list.
- **Unprocessed submissions:** at most 500 per workspace.
- **Honeypot:** filled → 202 as usual, discarded, not counted.
- No CAPTCHA, no third-party service.

## Processing

A submission is stored unchanged in `intake_submissions` (`pending`), answered with 202, and a job
(`intake.submission`, [ADR 0107](../adr/0107-background-jobs-in-postgresql.md)) creates the work
item in the intake's area (and sub-area) with its type and status, the text as description and the
origin; `created_by` is `NULL`, the activity entry "created" has the intake as actor. After a restart
pending submissions are taken up again.

**Images** in a submission become links, in the description and wherever a system comment quotes it
(as for [GitHub](github.md)): an embedded image would tell its host who reads and when. If the work item can't be created, the submission is `failed`
in the log, where owners **process it again** or **discard** it.

## AI evaluation

Per intake two features can be switched on, only while the workspace has an enabled
[AI connection](ai.md) (hints and the language for AI texts come from it). Options: `aiDuplicateMode`
(`mark`, `comment`, `skip` or none), `aiClassify` (`subArea`, `labels`, `priority`, `weight`,
`dates`) and `aiHints` (≤ 1,000 characters, appended after the workspace's).

**Duplicate check.** The AI looks for an **open** work item (status group backlog, unstarted,
started) of the **same type**: for a sub-area intake in the same sub-area, for an area intake in the
whole area. Candidates are the 200 most recently updated, each with identifier, title and the first
300 characters of the description; the AI names at most one, only an identifier from that list is
accepted. On a match the intake does one of three things:

1. `mark`: creates the work item as usual and gives it a `duplicate_of` relation to the existing one
   (no status change);
2. `comment`: creates it as usual with a system comment that it may be a duplicate (with a link);
3. `skip`: creates no work item; the existing one gets a system comment that it was reported again,
   with all data of the submission (title, text, name, e-mail, time, intake). The submission's result is
   "recorded as a repeat report on …". Classification doesn't run.

**Classification**, each switchable: **sub-area** (area intakes only; one of the non-archived
sub-areas; a work item is never moved between sub-areas), **labels** (up to 5 existing ones, never
creates labels), **priority**, **weight** (a step of the effective scale), **start and due date**
(only when the submission names a date; the AI gets today's date; dates in the past are dropped,
start ≤ due). What the type forbids can't be switched on. The AI may leave anything empty and never
sets assignee, project, type or status or rewrites title or description.

**Labels have an optional description** (≤ 255 characters, under Manage → Labels, a tooltip in the
label picker, given to the AI).

**What the AI sees:** name and description of the area, the sub-areas, labels with descriptions,
priorities, weight steps, today's date, the duplicate candidates, the hints, and the submission's
title and text, set apart as untrusted input. **Never** the submitter's name and e-mail. The answer is
checked strictly ([ADR 0110](../adr/0110-intake.md)): an answer that names something not offered, or of
the wrong shape, counts as a failure and nothing of it is applied.

**System comment and activity.** One system comment per evaluation lists every change with a short
reason (≤ 200 characters, written in the connection's language for AI texts) and the duplicate
decision; with `skip` it goes to the existing work item. Every field change is also ordinary
activity of the actor "AI". Texts are translatable (key plus parameters).

**Failures.** If the AI call fails (timeout, invalid answer, connection error) the job retries
once after five minutes; if that fails too the work item is created **without AI** with a system
comment "AI evaluation failed: …", and the error is stored as the connection's `lastError`. If the
connection is disabled or removed, submissions are processed at once without AI with a system
comment "AI not available".

## Origin

Work items from an intake store the intake (reference, `SET NULL`) and its name at the time, the
submitter's name and e-mail as submitted and the submission time. Not editable; shown as "Eingereicht
über „<name>“ von <name> <e-mail> · <time>" (for a deleted intake "über ein gelöschtes Intake").
`GET /work-items/:id` returns `origin: { intakeId, intakeName, submitterName, submitterEmail,
submittedAt } | null` (`work_items:read`; not in lists; `submitterEmail` is `null` for API tokens,
[api.md](../integrations/api.md)). The filter has **origin** options: `fromIntake`
(any intake / none) and `intakeIds` (specific ones, `null` = not via an intake), also in saved views.

## Submission log

Owners see per intake the recent submissions: time, title and result ("created as HL-12", "failed:
…") with a link to the work item. Processed rows are deleted **30 days after processing**; the data
lives on in the work item. Failed ones stay until processed again or discarded.

## Management

Manage → Intakes lists all intakes (name, target, kind, enabled, last submission, warnings: daily
limit reached, failed submissions, proxy, link not retrievable). The edit dialog has a live preview
of the form; link and QR code can be copied and downloaded.

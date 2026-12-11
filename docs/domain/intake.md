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
pending submissions are taken up again. If the work item can't be created, the submission is `failed`
in the log, where owners **process it again** or **discard** it.

## Origin

Work items from an intake store the intake (reference, `SET NULL`) and its name at the time, the
submitter's name and e-mail as submitted and the submission time. Not editable; shown as "Eingereicht
über „<name>“ von <name> <e-mail> · <time>" (for a deleted intake "über ein gelöschtes Intake").
`GET /work-items/:id` returns `origin: { intakeId, intakeName, submitterName, submitterEmail,
submittedAt } | null` (`work_items:read`; not in lists). The filter has **origin** options: `fromIntake`
(any intake / none) and `intakeIds` (specific ones, `null` = not via an intake), also in saved views.

## Submission log

Owners see per intake the recent submissions: time, title and result ("created as HL-12", "failed:
…") with a link to the work item. Processed rows are deleted **30 days after processing**; the data
lives on in the work item. Failed ones stay until processed again or discarded.

## Management

Manage → Intakes lists all intakes (name, target, kind, enabled, last submission, warnings: daily
limit reached, failed submissions, proxy, link not retrievable). The edit dialog has a live preview
of the form; link and QR code can be copied and downloaded.

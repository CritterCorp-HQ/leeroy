# Work items

The first usable slice of R1 ([vision](../vision.md)): work items inside an area, with the
starter types. Model: [ADR 0102](../adr/0102-work-item-model.md). Behaviour as in Plane unless
noted ([ADR 0101](../adr/0101-plane-as-reference-product.md)).

## Identifier and moving

Numbers count per area (`HL-42`) from `areas.work_item_counter`, which only goes up: numbers of
deleted or moved work items are never reused. Moving a work item to another area (`PATCH { areaId }`)
gives it the next number there; the old identifier isn't kept, and its sub-area is cleared. Moving
into or out of an archived area is rejected.

## Starter data

Created in the workspace create handler (`workspaces/starter-data.ts`) and by migration
`0001_areas_and_work_items.sql` for existing workspaces (a test keeps both equal). Names are fixed
English until types become configurable.

- **Task** — Backlog (backlog) · Todo (unstarted) · In Progress (started) · Done (completed) ·
  Cancelled (cancelled)
- **Issue** — New (backlog) · Investigating (started) · Resolved (completed) · Not a problem (cancelled)
- **Epic** — like task

The first status of a set is the default (`is_default`). Status colors follow the group: backlog
gray, unstarted dark, started orange, completed green, cancelled red. The weight scale
**Small/Medium/Large** (1/2/3) is used by task and epic; issue has no weight. The first type is the
default for new work items.

## Attributes and validation

Required: title (1–255 characters), area, type, status. Optional: description (Markdown,
≤ 50,000), sub-area, assignee, start and due date (calendar days, due ≥ start), priority
(urgent/high/medium/low/none, default none), labels, weight (only if the type has a scale).
`created_by`, `created_at`, `updated_at` are stored.

The assignee is an owner or editor of the workspace. A member downgraded to viewer stays assigned
(marked in the UI); a member who leaves the workspace is unassigned in it. A sub-area that is
archived can't be newly assigned.

## Changing the type

`PATCH { typeId }`: the status maps by group — the first status of the same group in the target
type, otherwise its default. The weight stays only on the same scale, otherwise it is cleared and
the response says `weightCleared: true` (the UI shows a notice). An explicit `statusId` or
`weightStepId` in the same request wins.

## Labels

Per workspace: name (≤ 50, unique case-insensitive) and color (one of the 12, or none). Created
inline in the label picker or on "Manage → Labels". Deleting a label removes it from all work items
(the dialog shows how many).

## Roles, archive, deleting

Owners and editors create, edit, move and delete work items and manage labels; viewers read.
Deleting is permanent. Work items of an archived area are read-only. There is no work item archive:
completed and cancelled serve that purpose.

## Editing

`PATCH` sends only changed fields; last write wins per field, no version check, no live updates
(lists refetch on focus). Properties save at once; title and description save on blur or "Save".

## Screens

- **Area and sub-area page:** the description (expanded while there are no work items), then the
  list grouped by status group (completed and cancelled collapsed), within a group by priority and
  then number descending. Status, priority and assignee change in the row.
- **Quick create:** "+ New work item" at the end of each group (Enter creates, Esc closes).
  **C** opens the create dialog (Ctrl/Cmd+Enter saves, "Create more" keeps it open).
- **Detail:** `/workspaces/:workspaceId/work-items/:workItemId` — a drawer over the list when
  opened from it, a full page when opened directly.

## API

Session only. Under `/api/workspaces/:workspaceId`; every id in a request is checked against the
workspace (`400 invalid_reference` with the field).

| Route                                               | Purpose                                            |
| --------------------------------------------------- | -------------------------------------------------- |
| `GET /work-items?areaId=&subAreaId=`                | all matches, no pagination yet (`areaId` required) |
| `POST /work-items`                                  | create                                             |
| `GET/PATCH/DELETE /work-items/:workItemId`          | one work item (the list omits the description)     |
| `GET /work-item-types`                              | types with status sets and weight scale            |
| `GET/POST /labels`, `PATCH/DELETE /labels/:labelId` | labels (with work item counts)                     |

Claim names for tokens (ADR 0103): `work_items:read/write/delete`; types with `config:read`;
labels readable with `work_items:read`, created/changed/deleted with `config:write`.

## Not yet

Activity and comments, a rich text editor, configurable types and attribute rules, weight sums,
relations, filters and saved views, attachments.

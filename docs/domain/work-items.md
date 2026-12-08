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

## Relations

Parent/child and three relation kinds between work items of the same workspace, in any areas
(R5, [ADR 0102](../adr/0102-work-item-model.md)).

- **Parent/child:** `work_items.parent_id`; a tree with at most one parent, no cycles, no depth
  limit, any type may be the parent of any type. Setting a parent replaces the old one.
- **Blocks / blocked by**, **duplicate of / duplicated by:** directed, cycles are rejected (409);
  chains are allowed. **Relates to** is symmetric. Marking a duplicate doesn't change its status.
- Between two work items there is **at most one** relation of these kinds, in either direction
  (`work_item_relations`, unique unordered pair; `relates_to` is stored once with the smaller id as
  source). Setting another kind replaces it. A child may also block or relate to its parent.
- **Blocked** while at least one blocker is open (status group backlog, unstarted, started);
  **blocking** while open itself and blocking an open work item. Derived and only shown.
- **Progress** of a parent: direct children, completed/total; cancelled children count towards
  neither. No automation: completing all children doesn't complete the parent.
- **Deleting** a parent keeps its children (they lose their parent); other relations go with the
  deleted work item. Moving or changing the type leaves relations alone.
- **Archived areas:** relations and parents involving their work items can't be added, changed or
  removed (409); existing ones stay visible, marked "archived".
- Roles: owners and editors write, viewers read. Not adopted from Plane: date relations.

API (session only): `PATCH /work-items/:id { parentId }`; `GET /work-items/:id` also returns
`parent`, `children`, `relations: [{ kind, item }]` (`blocks`, `blocked_by`, `relates_to`,
`duplicate_of`, `duplicated_by` from the item's point of view), `blocked`, `blocking`; the list
returns `parentId`, `childCount`, `childCompletedCount`, `blocked`, `blocking`;
`PUT/DELETE /work-items/:id/relations/:otherId` (`{ kind }` is `blocks`, `relates_to` or
`duplicate_of`, stored from `:id` to `:otherId`); `GET /work-items?q=` searches identifier or title
across the workspace (20 hits, no archived areas, `excludeId`). Errors: 422 relation to itself or
itself as parent, 409 cycle or archived area, 404 unknown id. Claims: `work_items:read` /
`work_items:write` (ADR 0103).

The detail shows the parent as property and path line, sub-work items with a progress bar, the
relations grouped by kind and a notice for blocked work items; list rows show "2/5" and a blocked
icon.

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
filters, nested display of children, saved views, attachments.

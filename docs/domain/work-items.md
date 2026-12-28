# Work items

The first usable slice of R1 ([vision](../vision.md)): work items inside an area, with the
starter types. Model: [ADR 0102](../adr/0102-work-item-model.md). Behaviour as in Plane unless
noted ([ADR 0101](../adr/0101-plane-as-reference-product.md)).

## Identifier and moving

Numbers count per area (`HL-42`) from `areas.work_item_counter`, which only goes up: numbers of
deleted or moved work items are never reused. Moving a work item to another area (`PATCH { areaId }`)
gives it the next number there; its sub-area is cleared. Moving into or out of an archived area is
rejected.

**Former identifiers** ([ADR 0114](../adr/0114-work-item-references.md)): a work item keeps every
identifier it had, after a move and after a change of its area's key. They work wherever a work item
is searched by identifier (search, the text filter, MCP). If a key was used again and an identifier
exists twice, the current work item wins. Deleting a work item deletes its former identifiers.

## References in texts

An identifier in Markdown text is shown as a link with the status icon and the current identifier;
title, status, type and "archived" are shown on hover and focus. A click opens the work item in the
same tab, Cmd/Ctrl+click in a new one. A bare URL of a work item of the same workspace looks the
same.

- **Where:** descriptions of work items, areas, sub-areas, projects and milestones, and comments, for
  signed-in members. Not in titles, not on the public intake form.
- **What counts:** upper case and a whole word (`LR-42`, `(LR-42).`), not `lr-42` or `XLR-42b`;
  nothing in inline code, code blocks, URLs or links.
- Unknown and deleted identifiers stay plain text. No relation or activity is created.
- **In the editor** (formatted view, not the Markdown source) references look the same. This is
  display only: the Markdown stays as written. A former identifier or a URL shows the current
  identifier until the cursor is in it. Cmd/Ctrl+click or the popup at the reference opens the work
  item in a new tab, like other links in the editor.
- **Suggestions:** `#` followed by text searches the workspace by title or identifier; a known area
  key with a hyphen (`LR-`, `LR-4`) lists that area's work items. Arrows select, Enter or Tab (or a
  tap) inserts the identifier alone, Escape closes. Archived work items and the edited one are not
  suggested; `# ` still makes a heading. The intake explanation has neither suggestions nor
  references.

## Mentions

A member of the workspace is mentioned as `[@Anna](mention:<userId>)`
([ADR 0116](../adr/0116-mentions.md)); nobody has to type that. Nobody is notified yet (LR-66).

- **Where:** descriptions of work items, areas, sub-areas, projects and milestones, and comments.
  Not the intake explanation: it is public.
- **Who:** every current member, viewers and oneself included.
- **Writing:** `@` at the start of a word (not in e-mail addresses or code) or the toolbar button
  lists members; typing filters by any part of the name, ignoring case and accents. Arrows select,
  Enter or Tab inserts, Escape leaves the `@` as text. In the formatted view a mention is one unit;
  the Markdown source has the same list and inserts the syntax.
- **Shown** as `@` and the member's current name; your own mention is heavier and framed. An id
  that belongs to no member shows the stored name, muted, with "Not a member of this workspace".
  Without signing in only "@member" is shown, and the public intake form doesn't even receive who.
- A plain `@name` stays text. Text from intake or GitHub may contain the syntax and is shown like
  any mention.

## Editing Markdown

Every field whose text is shown as Markdown is edited formatted, with Markdown staying what is
stored ([ADR 0115](../adr/0115-markdown-editor.md)): descriptions of work items, areas, sub-areas,
projects and milestones, comments, and the explanation of an intake form. The public intake form,
type and label descriptions and AI hints are plain fields.

- **Formatted / Markdown:** a switch to the source; formatted is the default, the choice is
  remembered per browser.
- **Toolbar** (while the field has the focus): heading, bold, italic, strikethrough, code, link,
  bulleted, numbered and task list, quote, code block, table. Cmd/Ctrl+B, I and K, and Markdown
  input (`- `, `## `, `[ ] ` in a list item) work too. Comments have a shorter toolbar, without
  headings, strikethrough and tables.
- **Cmd/Ctrl+Enter** saves: the work item, the comment, or the dialog the field is part of.
- **Links** open with Cmd/Ctrl+click or through the popup at the link; checkboxes are ticked
  directly.
- **Saving:** on leaving the field (the toolbar is part of it), with "Save" or Cmd/Ctrl+Enter.
  Opening or focusing never saves; Markdown is only rewritten after a real edit, then as a whole.
  Concurrent changes are not detected.
- **Length:** counted on the Markdown, shown from 90 %. Text above the limit can't be saved and
  stays in the field; nothing is cut off.
- Raw HTML is shown as text, images as links with their alt text. Pasted formatted text is taken
  over, pasted Markdown is recognised.
- Without write access and for archived work items the text is rendered, not edited. Images from
  elsewhere are shown as links there too; the content security policy blocks loading them.

## Starter data

Created in the workspace create handler (`workspaces/starter-data.ts`) and by migration
`0001_areas_and_work_items.sql` for existing workspaces (a test keeps both equal). Names are fixed
English; afterwards they are ordinary types owners can change.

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

`PATCH { typeId }` (or `{ areaId }`): the status maps by group — the first status of the same group
in the target type, otherwise its default. Attributes the target type forbids are cleared. The
weight stays only on the same effective scale, otherwise it is cleared. The response lists
`clearedAttributes` (and `weightCleared`); the UI announces it beforehand. Required attributes the
item lacks stay gaps and don't block. If the weight is required and lost to another scale, the
request needs a new `weightStepId` (422 `missing_required`). The target type must be allowed in
the target area (422 `type_not_allowed`): moving into an area that doesn't allow the type works
only together with a new `typeId`. An explicit `statusId` or `weightStepId` in the request wins.

## Configurable types (LR-16)

Owners manage types, statuses and attribute rules ("Manage → Types"); editors and viewers read.

- **Type:** name (≤ 50, unique case-insensitive), icon (one of 30 Tabler icons), color (12 Mantine
  colors), description (≤ 255, exposed for MCP), one workspace-wide order. At most 50 per workspace;
  the last one can't be deleted. A new type copies the statuses of an existing type or the standard
  set and is allowed in no area yet.
- **Status:** name (≤ 50, unique within the type), group, color; groups have a fixed order,
  statuses are ordered within their group. Exactly one default status (set explicitly; the default
  can't be deleted). At most 50 per type, at least one. Deleting a status with work items needs
  `?targetStatusId=` and moves them in one transaction.
- **Attribute rules:** description, assignee, start date, due date, priority, labels and weight
  are `required`, `allowed` or `forbidden` per type. "Required" means a non-blank description, at
  least one label, a priority other than none. No weight scale means weight is forbidden. Create
  without a required attribute: 422 `missing_required` with `missing`; setting a forbidden one: 422
  `attribute_forbidden` with every forbidden attribute of the call (`forbidden`) and what the type
  allows (`allowed`); both name the `type`. A `PATCH` is refused only where it clears a required value; existing gaps
  stay and the detail shows an orange hint. Forbidding an attribute clears its values after
  confirmation (`confirmClear: true`; without it 409 `confirmation_required` with the counts).
- **Allowed types per area:** the area dialog (owners and editors, not for archived areas) sets
  `allowedTypeIds` and `defaultTypeId`; a new area allows all types. Removing a type that has work
  items there needs `typeMigrations: { from: to }` (409 `migration_required` with counts) and
  converts them. Quick create and **C** use the default type; if it has required attributes
  besides title and status, Enter in the inline input opens the dialog.
- **Deleting a type** needs `?targetTypeId=` when work items use it; they are converted, the target
  becomes allowed where needed and the default where the deleted type was.
- Statuses of the migrations apply to work items in archived areas too; each runs in one
  transaction.

## Weight scales (LR-17)

Owners manage scales ("Manage → Weight scales"); everyone reads. A scale has a name (≤ 50, unique),
an optional unit (≤ 10) and 2–20 steps: label (≤ 20, unique in the scale) and either a number on
every step or on none (≥ 0, two decimals, strictly ascending). Presets (Small/Medium/Large, T-shirt,
Fibonacci, Hours, Empty) only prefill the form. A work item's weight is always a step of its
**effective scale**: the area's override for the type, else the type's scale. An area can only
replace a scale, not give or take one (`weightScaleOverrides` on the area `PATCH`, owners only).

Changes that affect existing weights take `stepMapping: { oldStepId: newStepId | null }`; without
it the answer is 409 `mapping_required` with the work items per old step (the UI builds the mapping
dialog, prefilled by equal label, then number). That covers a type getting another scale, an
override being set, changed or removed, and deleting steps in use (replacement from the same
scale). Where weight is required, "none" is refused. Deleting a scale in use is 409 `scale_in_use`.
List group headers show sums per numeric scale ("Σ 13 SP · 6 h"); named scales and work items
without weight don't count.

## Labels

Per workspace: name (≤ 50, unique case-insensitive), color (one of the 12, or none) and an optional
description (≤ 255 characters, a tooltip in the picker, given to the AI of intakes). Created
inline in the label picker or on "Manage → Labels". Deleting a label removes it from all work items
(the dialog shows how many).

## Roles, archive, deleting

Owners and editors create, edit, move and delete work items and manage labels; viewers read.
Deleting is permanent. Work items of an archived area are read-only. Finished work items can be
archived, see below.

## Archiving (LR-40)

Reversible, behaves like Plane (ADR 0101). Archiving is manual; automatic archiving is a separate
follow-up (LR-52).

- **Only finished work:** a work item whose status group is `completed` or `cancelled` can be
  archived; others are refused (409 `not_archivable`). Archiving an archived or restoring a
  not archived work item is 409 too (`work_item_archived`, `not_archived`); so is anything in an
  archived area (`area_archived`).
- **Data:** `work_items.archived_at` (null = not archived). Archiving and restoring write the
  activity kinds `archived` and `restored` ([activity](activity.md)).
- **Hidden** from the area and project lists, boards, saved views and filters, search
  (`GET /work-items?q=`), `find_work_items`, the counts of areas, sub-areas and projects, and from
  the progress of a parent (its archived children don't count). The list takes `archived=true` for
  only the archived ones (`archived=false` is the default). Intake duplicate checks look at open
  work items only, which are never archived; public views (R8, planned) must leave them out as well.
  What an area or sub-area delete removes still counts them (`archivedWorkItemCount`).
- **Still reachable** by identifier and id: `GET /work-items/:id` (also the MCP `get_work_item`)
  returns `archivedAt`; the timeline is readable.
- **Read-only** while archived, enforced by the server (409 `work_item_archived`): field and status
  changes, moving to another area or project, relations (either side), comments (authors can't edit
  theirs; only owners delete, as in an archived area), becoming a parent (also by creating a child)
  and changing or clearing the parent of a child. **Deleting** an archived work item stays possible.
- **Children and relations stay as they are:** archiving a parent doesn't archive its children;
  relations are kept and shown with `archived: true` (the UI marks them "archived").
- **Who:** `POST /work-items/:id/archive` and `…/restore` need `work_items:write` and the editor or
  owner role, checked by the shared authorization layer
  ([ADR 0103](../adr/0103-api-tokens-and-mcp.md)); a token limited to areas reaches only its areas
  (404 elsewhere). MCP: `archive_work_item` and `restore_work_item`.
- **UI:** "Archive" in the menu of the detail view (and the row menu on the project page), disabled
  with an explanation for open work items. An archived work item's detail shows a banner "Archived
  on …" with "Restore"; its fields can't be edited. Each area has an "Archive" page
  (`/workspaces/:workspaceId/areas/:areaId/archive`, button on the area page) listing its archived
  work items (identifier, title, status, archived date) with restore.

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
- **Archived areas and archived work items:** relations and parents involving them can't be added,
  changed or removed (409); existing ones stay visible, marked "archived".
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
  then number descending. Status, priority and assignee change in the row. Below the `sm` breakpoint (48em, phones) a row
  has two lines: the title (at most two lines), then type icon, identifier, status as icon (name as
  tooltip), priority icon, up to two labels with a "+n" badge for the rest, and the assignee
  avatar on the right; the desktop row is unchanged.
- **Quick create:** "+ New work item" at the end of each group, and **Q** or the header's plus
  button on every page of a workspace, take one line in the [syntax below](#quick-create-syntax).
  **C** opens the create dialog (Ctrl/Cmd+Enter saves, "Create more" keeps it open).
- **Detail:** `/workspaces/:workspaceId/work-items/:workItemId` — a drawer over the list when
  opened from it, a full page when opened directly.

## Quick create syntax

One line makes a work item: `Fix the backup job :Issue !!! @Pascal #Security /HL/Backup >tomorrow`.
The parser is a pure function (`packages/core/src/quick-create.ts`) shared by the inline inputs
and the global modal ("Q"). API, MCP server and intake don't know the syntax.

| Attribute                | Sign                                            | Example                             |
| ------------------------ | ----------------------------------------------- | ----------------------------------- |
| Type                     | `:`                                             | `:Feature`                          |
| Priority                 | `!` low, `!!` medium, `!!!` high, `!!!!` urgent | `!!`                                |
| Assignee                 | `@`                                             | `@Pascal`                           |
| Label (several possible) | `#`                                             | `#Security`                         |
| Area (key or name)       | `/`                                             | `/HL`                               |
| Sub-area                 | `/`                                             | `/HL/Backup`, `/Backup` (this area) |
| Project                  | `+`                                             | `+"New bathroom"`                   |
| Milestone                | `%`                                             | `%1.1`                              |
| Due date                 | `>`                                             | `>tomorrow`                         |

- A sign counts only at the start of a word, priority only as a word of its own: `a/b`, e-mail
  addresses and `broken!!` stay title. A backslash keeps a word in the title (`\@Pascal`).
- Names match case-insensitively by the full name or by one whole word of it, if that is unique.
  Names with spaces are quoted. A full area name wins over an equally named sub-area.
- Dates: today, tomorrow, the day after tomorrow and weekdays (also abbreviated), in German and
  English whatever the UI language; `24.12.`, `24.12.2026`, `2026-12-24`. A weekday is the next
  one after today, a date without a year its next occurrence from today on.
- Only what the create dialog offers is recognised: no viewers, nothing archived, no new labels.
- **What isn't applied stays in the title**, and the preview says why: unknown or ambiguous name,
  type not allowed in the area, attribute forbidden by the type, repeated single value (the last
  one applies).
- **Area without `/`:** the page's area and sub-area, or the open work item's area, else the last
  one created in (per workspace, in the browser). A project page presets the project, a milestone page the milestone. Only milestones that fit the resulting area and sub-area are suggested and recognised. Changing the
  area drops the page's sub-area.
- **Type:** the area's default. **Status:** in an area list the group typed in, mapped to the type,
  else the type's default.
- **Input:** a suggestion list opens after a sign (Enter or Tab takes it; Enter creates if the
  word is already recognised), a preview shows what was recognised. Enter creates and keeps the
  input open. Without an area or with a missing required attribute, the create dialog opens
  prefilled; in the modal, "All fields" does that on demand. Esc closes the list, then the input.

## API

Session only. Under `/api/workspaces/:workspaceId`; every id in a request is checked against the
workspace (`400 invalid_reference` with the field).

| Route                                               | Purpose                                                                                                                                       |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /work-items?areaId=&subAreaId=`                | all matches, no pagination yet (`areaId`, `projectId`, `milestoneId`, `q`, `filter` or `viewId` required); `archived=true` only archived ones |
| `POST /work-items`                                  | create                                                                                                                                        |
| `POST /work-items/:workItemId/archive`, `…/restore` | archive a completed or cancelled work item / restore it (`work_items:write`)                                                                  |
| `GET/PATCH/DELETE /work-items/:workItemId`          | one work item (the list omits the description)                                                                                                |
| `GET /work-item-types`                              | types with statuses, rules, scale, work item count                                                                                            |
| `POST/PATCH/DELETE /work-item-types[/:typeId]`      | owners; `DELETE ?targetTypeId=`                                                                                                               |
| `PUT /work-item-type-order`                         | the complete list of type ids                                                                                                                 |
| `POST/PATCH/DELETE …/:typeId/statuses[/:statusId]`  | owners; `DELETE ?targetStatusId=`                                                                                                             |
| `PUT …/:typeId/status-order`                        | the complete list of status ids                                                                                                               |
| `GET …/:typeId/usage`                               | numbers for the dialogs                                                                                                                       |
| `GET/POST/PATCH/DELETE /weight-scales[/:id]`        | scales; steps as the complete list                                                                                                            |
| `PATCH /areas/:areaId`                              | also `allowedTypeIds`, `defaultTypeId`, `typeMigrations`, `weightScaleOverrides`, `stepMapping`                                               |
| `GET/POST /labels`, `PATCH/DELETE /labels/:labelId` | labels (with work item counts)                                                                                                                |

Claim names for tokens (ADR 0103): `work_items:read/write/delete`; types with `config:read` (a token limited to areas reads only its areas' types);
scales with `config:read`/`config:write`; the work item conversions they cause need no additional `work_items:write`; an area's allowed types and default type go through `structure:write`; labels readable with `work_items:read`, created or changed with `work_items:write` and deleted with `work_items:delete` (all three require whole-workspace scope).

## Not yet

Attachments. Filters, boards, nested display of
children and saved views are in [views.md](views.md), the display options of project pages included;
area pages keep their fixed lists.

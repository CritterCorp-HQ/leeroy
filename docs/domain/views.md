# Views: lists, boards, filters

Work items across areas, filtered by any attribute and shown as a list or a board; filters can be
saved as named views of the workspace (LR-15, [ADR 0105](../adr/0105-filters-and-saved-views.md)).
Behaviour as in Plane unless noted ([ADR 0101](../adr/0101-plane-as-reference-product.md)). The
filter model lives in `packages/core/src/views.ts`; the server filters with it, and public views
(LR-22) will use the same filter.

## Filter

A filter is a JSON object. Every attribute that is set must match (AND); the values of one
attribute are alternatives (OR). An empty filter matches every work item. `null` in a list means
"none".

| Attribute       | Values                                                                   |
| --------------- | ------------------------------------------------------------------------ |
| `text`          | Identifier or title contains (case-insensitive), 1–200 characters        |
| `areaIds`       | Areas                                                                    |
| `subAreaIds`    | Sub-areas, `null` = no sub-area                                          |
| `projectIds`    | Projects, `null` = no project                                            |
| `milestoneIds`  | Milestones, `null` = no milestone                                        |
| `typeIds`       | Types                                                                    |
| `statusIds`     | Statuses (of any type)                                                   |
| `statusGroups`  | `backlog`, `unstarted`, `started`, `completed`, `cancelled`              |
| `assigneeIds`   | Members, `null` = unassigned, `"me"` = the member looking                |
| `priorities`    | `urgent`, `high`, `medium`, `low`, `none`                                |
| `labelIds`      | Has at least one of these labels, `null` = has no label                  |
| `weightStepIds` | Steps of any scale (the picker groups them by scale), `null` = no weight |
| `startDate`     | A date filter, see below                                                 |
| `dueDate`       | A date filter                                                            |
| `blocked`       | `true`/`false`: has an open blocker                                      |
| `blocking`      | `true`/`false`: open and blocks an open work item                        |
| `hasParent`     | `true`/`false`                                                           |
| `parentIds`     | The parent is one of these work items                                    |
| `hasChildren`   | `true`/`false` (cancelled children count)                                |

Lists hold 1–100 values; unknown attributes, empty lists and wrong values are rejected (400).

**Date filters** are either `{ "preset": … }` or a range `{ "from": "YYYY-MM-DD", "to": … }` (both
days included, one end may be missing). Presets, relative to today in the server's time zone
(`TZ`): `none` (no date), `any` (has one), `past` (before today), `today`, `this_week`,
`next_week` (weeks start on Monday), `this_month`, `next_30_days` (today and the 30 days after).
There is no "overdue" preset: due `past` plus open status groups says the same.

**Archived areas** are left out unless the filter names them in `areaIds`. Archived projects and
sub-areas stay selectable, grouped under "archived". Ids that don't exist (any more) match
nothing.

## Display

| Option            | Values                                                                                                                   | Default        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------- |
| `layout`          | `list`, `board`                                                                                                          | `list`         |
| `groupBy`         | `status_group`, `status`, `priority`, `assignee`, `area`, `sub_area`, `project`, `milestone`, `type`, `none` (list only) | `status_group` |
| `orderBy`         | `priority`, `status`, `due_date`, `start_date`, `created_at`, `updated_at`, `weight`, `title`                            | `priority`     |
| `subItems`        | `flat`, `nested` (list only), `hidden`                                                                                   | `flat`         |
| `showEmptyGroups` | `true`/`false`                                                                                                           | `true`         |

- **Grouping by status** across types: statuses with the same name and group share a group or
  column ("In Progress" of task and epic), ordered by status group. Only statuses of the types
  the filter can show appear (the types it names and its areas allow).
- **Order:** priority (most urgent first), status (by status group: backlog, unstarted, started,
  completed, cancelled; then priority, then newest), dates (earliest first), created/updated (newest
  first), weight (heaviest first: the step's number, otherwise its position in the scale), title
  (A–Z). Missing values go last; ties go by priority, then newest.
- **Sub-work items:** `nested` shows children indented under their parent when the parent is in
  the same group; otherwise they stay at the top. `hidden` leaves every work item with a parent
  out. Plane has no sub-grouping; neither do we yet.
- **Weight sums** per numeric scale in every group header and column ("Σ 13 SP · 6 h").
- Completed and cancelled groups start collapsed in a list grouped by status group.

## Board

One column per group, scrolling sideways; on a phone a column is most of the screen wide and
snaps. Cards show type, identifier, blocked icon, title, priority, up to two labels, progress,
due date and assignee. Dragging (at the handle, by mouse, touch or keyboard; dnd-kit, ADR 0008)
between columns changes the grouped attribute:

- **Status group:** the first status of that group in the work item's type; a type without one
  can't be dropped there.
- **Status:** the status of that column in the work item's type; columns its type doesn't have
  are greyed out while dragging.
- **Priority**, **assignee** (owners and editors; viewers' columns take no drops).
- Other groupings are read-only on the board. Work items of archived areas can't be dragged.

The card moves at once; the list reloads afterwards, so a card that no longer matches the
filter disappears.

## Project pages

A project page has the same layout switch and display menu ([structure.md](structure.md)), without
grouping by project. Each member's choice is stored on the server per project and saved with every
change, viewers included; it is not part of the URL and goes with the project, account or
workspace. "Reset to default" appears while it differs from the default and removes the stored
setting.

**Default:** list, grouped by area, ordered by status, sub-work items flat, empty groups hidden.

- In a list, completed and cancelled work items stay at the end of their group behind "n done".
  Grouped by status or status group, the finished groups start collapsed instead. A board shows
  everything.
- Grouped by area, a group's header also has the link to the area, its key and its progress, and
  the list offers quick entry (not in archived areas).
- Work items of archived areas stay hidden until switched on (not stored), and are read-only.
- Viewers, archived projects and archived areas allow no dragging.

`GET`, `PUT` and `DELETE /projects/:projectId/display` serve the web UI only: no API token and no
MCP tool.

## Saved views

A view has a name (1–80 characters, unique case-insensitive in the workspace), a filter and
display options. Views are shared by the workspace: everyone sees and uses them, owners and
editors create, rename, change and delete them (Plane also has personal views; not yet). At most
200 per workspace. Every id in the filter is checked against the workspace when saving (400
`invalid_reference` with `field: "filter.<attribute>"`); later deletions just stop matching.

**Screens:** "Views" in the navigation lists "All work items" (`/workspaces/:id/work-items`) and
the saved views (`/workspaces/:id/views/:viewId`). Filter and display changes go into the URL, so
they can be bookmarked; on a saved view "Save" stores them and "Reset" drops them, "Save as new
view" makes a copy. Viewers can filter but not save. Opening a work item shows it in a drawer over
the view.

## API

| Route                             | Purpose                                                             |
| --------------------------------- | ------------------------------------------------------------------- |
| `GET /work-items?filter=<json>`   | work items matching the filter (with `areaId`/`projectId` too)      |
| `GET /work-items?viewId=`         | work items of a saved view                                          |
| `GET/POST /views`                 | saved views (ordered by name); create `{ name, filter?, display? }` |
| `GET/PATCH/DELETE /views/:viewId` | one view; `PATCH { name?, filter?, display? }`                      |

`display` must be complete when sent. `filter` and `q` exclude each other, as do `filter` and
`viewId`. Claims (ADR 0103): reading views and filtering need `work_items:read`; creating,
changing and deleting views need `work_items:write` and a token for the whole workspace (views
span areas). A token limited to areas only ever gets work items of its areas, whatever the filter
names.

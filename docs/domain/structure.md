# Structure: areas and sub-areas

Every work item belongs to exactly one **area**, optionally to one of its **sub-areas**
([ADR 0102](../adr/0102-work-item-model.md), terms in [GLOSSARY.md](../../GLOSSARY.md)). Projects
that span areas come later. Unless noted, behaviour is Plane's ([ADR 0101](../adr/0101-plane-as-reference-product.md)).

## Area

| Field       | Rules                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------- |
| name        | required, ≤ 80 characters, unique per workspace (case-insensitive, trimmed), archived included |
| key         | required, 2–5 uppercase letters or digits starting with a letter, unique per workspace         |
| description | optional Markdown, ≤ 10,000 characters                                                         |
| emoji       | optional, exactly one emoji grapheme (checked by the server)                                   |
| color       | optional, one of the 12 Mantine colors (`COLOR_NAMES`); none shows as gray                     |

The **key** prefixes work item identifiers (`HL-42`). It can be changed: identifiers follow, the old
key is free at once, and the dialog says so. The old identifiers keep working
([ADR 0114](../adr/0114-work-item-references.md)); the dialog warns about a key that was used
before. URLs use ids, so no link breaks. The form suggests a
key from the name (`suggestAreaKey`). Names and keys that are taken answer **409** (`name_taken`,
`key_taken`) with a readable message.

The navigation and pickers show the emoji, otherwise a dot in the area color; the area page and
work item identifiers show the key as a badge in the area color.

## Sub-area

Name (≤ 80, unique within its area, archived included) and a Markdown description. No status,
dates or lead: sub-areas are lasting parts of an area; time-boxed goals are projects. A sub-area
cannot move to another area.

## Archive and delete

- **Archived area:** not in the navigation, no new work items, its work items are read-only,
  its sub-areas can't be created or edited. Its page stays readable (banner, "restore"); the
  archive section of the management page lists it. Key and name stay reserved. Restoring leaves
  its sub-areas' own archive state as it was.
- **Archived work items** (an area's "Archive" page, [work items](work-items.md#archiving-lr-40))
  are not counted in `workItemCount` of areas and sub-areas; `archivedWorkItemCount` has them, and
  the delete warnings add both.
- **Archived sub-area:** not in the navigation and not offered when assigning; work items that
  already have it keep it (marked as archived).
- **Delete area:** permanent, takes sub-areas and all work items (cascade). Owners only, confirmed
  by typing the name; the dialog shows the number of work items. No trash.
- **Delete sub-area:** its work items stay in the area, their sub-area is cleared
  (`ON DELETE SET NULL`).

## Roles

Owners and editors create, edit, archive, restore and delete sub-areas; only owners delete an area;
viewers read (the archive included). Ordering is personal, so every member can order.

## Personal order

Every member orders the areas, and the sub-areas within an area, for themselves (drag & drop in
the sidebar). Stored in `area_orders` / `sub_area_orders`; without rows a member sees creation
order, and new entries come after ordered ones (`mergeOrder` in `packages/core`). Rows go with the
member.

## Projects

A **project** groups work items from several areas (a family planner touching house, home
automation and homelab). It has no work items of its own: every work item keeps exactly one area
and is in at most one project (`work_items.project_id`, `ON DELETE SET NULL`).

- **Fields:** name (≤ 80 characters, unique per workspace case-insensitively, archived projects
  included; a conflict is a 409), description (Markdown), emoji, color, start and target date
  (target ≥ start; work items' dates are not checked against them). A target date in the past is
  shown red unless the project is completed or cancelled.
- **Project status** (`backlog`, `planned`, `in_progress`, `paused`, `completed`, `cancelled`, default
  `backlog`): a fixed set as for Plane modules, unrelated to work item types and status groups,
  set by hand only.
- **Archive:** any status, any time. An archived project is out of the navigation and can't be
  assigned; work items keep it and show it marked as archived. Its name stays reserved. **Delete**
  is permanent and keeps the work items.
- **Roles:** owners and editors create, edit, archive, restore and delete; viewers read. Putting a
  work item into a project is an ordinary work item edit.
- **Work items:** moving to another area keeps the project. Work items in archived areas are
  read-only, so their project can't change.
- **Progress:** counts by number of work items per status group; "x of y done" with y = all except
  cancelled, x = completed. Work items in archived areas are not counted (`projectProgress` in
  `packages/core`). Progress by weight comes with the weight issue.

### Screens

Sidebar section "Projects" below "Areas" (projects in progress, paused, planned or backlog, sorted
by status, target date, name; "+", "All projects"), the overview `/workspaces/:id/projects`
(grouped by status, collapsed archive), and the project page `/workspaces/:id/projects/:projectId`:
by default work items grouped by area in the member's area order, each group with its own progress,
finished ones behind "n done", quick create per group, **C** with the project preset, "Add
existing" (search by title or identifier) and "Remove from project". Work items of archived areas
are hidden behind a hint. Members can choose list or board, grouping and order
([views.md](views.md#project-pages)).

## Milestones

A **milestone** groups work items of one area or sub-area towards a goal, like a release
([ADR 0113](../adr/0113-milestones.md)). It is defined by its content, not by a period.

- **Belongs to** exactly one area or one sub-area, chosen on creation and fixed afterwards. An
  area milestone takes work items of the area and all its sub-areas, a sub-area milestone only
  those of its sub-area (`milestoneAccepts` in `packages/core`); the server rejects anything else.
- **A work item** is in at most one milestone (`work_items.milestone_id`), independently of its
  project. Parent and child don't inherit it.
- **Fields:** name (required, ≤ 80 characters, unique within the whole area case-insensitively,
  sub-areas and archived milestones included; a conflict is a 409), description (Markdown),
  optional start and target date (target ≥ start). No emoji or color.
- **Status:** the six project statuses, set by hand only.
- **Progress:** "x of y done" by number of work items, y = all except cancelled. Archived
  completed work items keep counting (`milestoneCounts`), unlike for projects.
- **Leaving the scope:** a work item moving to another area, or out of its milestone's sub-area,
  loses the milestone. The UI announces it, the activity records it.
- **Sub-area deleted:** its milestones become milestones of the area and keep their work items.
  **Area deleted:** its milestones are deleted with it.
- **Archive:** any status, any time, reversible. An archived milestone can't be newly assigned;
  work items keep it, marked as archived. **Delete** is permanent and keeps the work items.
- **Area or sub-area archived:** its milestones are read-only and can't be newly assigned.
- **Completing** (completed or cancelled) with open work items: the app offers to keep them
  (preselected), take them out, or move them to another milestone that takes all of them. The API
  sets the status without asking.
- **Roles:** owners and editors create, edit, archive, restore and delete; viewers read.

### Screens

Area and sub-area pages have a section above the list with the open milestones; completed,
cancelled and archived ones are collapsed. The area page shows its sub-areas' milestones too, a
sub-area page also the area's. Nothing in the sidebar. The milestone page
`/workspaces/:id/milestones/:milestoneId` shows status, dates, description and progress, then the
work items by status group as on the area page, with quick entry (milestone preset, also for
**C** and **Q**), "Add existing", "Remove from milestone" and a collapsed group "n archived".

## API

Project routes are listed below the area routes.

Session only; tokens come with the API issue. All under `/api/workspaces/:workspaceId`.

| Route                                                  | Purpose                                                |
| ------------------------------------------------------ | ------------------------------------------------------ |
| `GET/POST /areas` (`?archived=true`)                   | list (with sub-areas and work item counts) / create    |
| `GET/PATCH/DELETE /areas/:areaId`                      | one area; archive and restore via `PATCH { archived }` |
| `GET/POST /areas/:areaId/sub-areas`                    | list / create                                          |
| `PATCH/DELETE /areas/:areaId/sub-areas/:subAreaId`     | edit, archive / delete                                 |
| `PUT /area-order`, `PUT /areas/:areaId/sub-area-order` | `{ ids }` in the caller's order                        |

| `GET/POST /milestones` (`?areaId=`, `?archived=true\|all`) | list (with progress counts) / create |
| `GET/PATCH/DELETE /milestones/:milestoneId` | one milestone; archive and restore via `PATCH { archived }` |
| `POST /milestones/:milestoneId/open-work-items` | `{ action: "remove" }` or `{ action: "move", targetId }`; needs `work_items:write` |
| `PATCH /work-items/:id { milestoneId \| null }` | put into / take out of a milestone |
| `GET/POST /projects` (`?archived=true`) | list (with counts per status group) / create |
| `GET/PATCH/DELETE /projects/:projectId` | one project (counts per area); archive via `PATCH` |
| `PATCH /work-items/:id { projectId \| null }` | put into / take out of a project |
| `GET /work-items?areaId=…` or `?projectId=…`, `?milestoneId=…` or `?q=…` | list by area or project; `q` searches (≤ 20 hits) |

Claim names for tokens (ADR 0103): `structure:read`, `structure:write`. For the API issue: reading
projects needs `structure:read`; creating, changing, archiving and deleting them needs
`structure:write` and a token scoped to the whole workspace (projects span areas); putting a work
item into a project needs `work_items:write`; for an area-scoped token, counts include only work
items in its scope.

## Screens

The sidebar section "Areas" (areas expandable to sub-areas, "+" for owners and editors, empty
state), the area and sub-area pages, and "Manage → Areas". Descriptions are rendered by
`structure/markdown.tsx` (`react-markdown` + `remark-gfm`, **no raw HTML**), which work items and
later public views reuse. The emoji picker is `frimousse`; its data (`emojibase-data`, German
and English) is part of the web build (`apps/web/emojibase.ts`), so the browser contacts no one
else.

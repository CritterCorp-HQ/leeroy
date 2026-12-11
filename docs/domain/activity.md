# Activity

What changed on a work item, when and by whom (LR-23, [ADR 0108](../adr/0108-activity-and-actor-model.md)).
The detail of a work item shows one stream below its relations, oldest at the top, the newest 100
entries with "Load older". Relative times, the absolute time in the tooltip; the list refetches on
focus like the others, there are no live updates.

## What is recorded

Every field except `updated_at`: title, description, type, status, priority, assignee, start and
due date, labels (each added or removed), weight, project, sub-area, area (with the identifier
change, "HL-7 → HA-3"), parent and relations, plus "created". Parent and relation changes are
recorded on **both** work items.

- Every entry has the old and the new value ("changed the status from Backlog to In Progress").
  The description shows only that it changed.
- "Created" has no initial values.
- **Every path** that changes work items records in the same transaction: UI, API, MCP, and the
  cascades below (intake and AI follow with LR-4).
- Entries store ids plus **snapshots of names** and always show the snapshot. A work item referred
  to (parent, relation) is shown with its current identifier as a link; deleted: the snapshot,
  marked "deleted". For a token limited to some areas, a reference outside the scope comes back
  without identifier and title (`item: null`).

## Merging

Changes by the same actor through the same path (the UI and a token of the same member are
different) to the same field extend one entry within a rolling window: **1 minute**, **10 minutes
for the description**. The entry keeps the oldest old and the newest new value; if they are equal
it disappears. Labels and relations (per other work item) merge as set differences. Entries of an
intake, the AI or the system, and cascaded entries, are never merged. Plane doesn't merge.

## Cascaded changes

A change caused by another change and not aimed at the work item (a deleted type, status, label,
sub-area, project, area or work item, weight steps remapped, a member who left, a deleted account)
is recorded per affected work item with the acting member (for a deleted account: the system) and
`cascaded`, shown as "follow-up change". Where the call site knows it, `cause` names what
happened. Consequences of a type or area change on the **same** work item are ordinary entries.

## Actors

`member`, `intake`, `ai`, `system`. A change through an API token is the token's member, shown
"Anna via API token 'Home Assistant'" (the token name is visible to every member). A member who
left keeps their entries; if the account is deleted the entry keeps the name, marked "deleted
account".

## Retention

Activity belongs to the work item: it stays when the work item moves areas and goes with it when it
is deleted. No time limit. The migration creates a "created" entry for every existing work item
from `created_by` and `created_at`; earlier changes can't be reconstructed.

## API

`GET /workspaces/:workspaceId/work-items/:workItemId/timeline?before=&limit=` (claim
`work_items:read`, also under `/api/v1`): `{ entries, nextBefore }`, newest first, `limit` default
100, at most 200; pass `nextBefore` as `before` for the next page. An entry is
`{ id, kind, at, actor: { kind, name, userId, viaToken, intakeId }, cascaded, cause?, field?, from?, to? }`.

# Activity

What changed on a work item, when and by whom (LR-23, [ADR 0108](../adr/0108-activity-and-actor-model.md)).
The detail of a work item shows one stream below its relations, oldest at the top, the newest 100
entries with "Load older". Relative times, the absolute time in the tooltip; the list refetches on
focus like the others, there are no live updates.

## What is recorded

Every field except `updated_at`: title, description, type, status, priority, assignee, start and
due date, labels (each added or removed), weight, project, milestone, sub-area, area (with the identifier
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
sub-area, project, milestone, area or work item, weight steps remapped, a member who left, a deleted account)
is recorded per affected work item with the acting member (for a deleted account: the system) and
`cascaded`, shown as "follow-up change". Where the call site knows it, `cause` names what
happened. Consequences of a type or area change on the **same** work item are ordinary entries.

## Actors

`member`, `intake`, `ai`, `system`, `github` (changes and comments that came from a
[GitHub connection](github.md)). A change through an API token is the token's member, shown
"Anna via API token 'Home Assistant'" (the token name is visible to every member). A token with an
identity ([ADR 0118](../adr/0118-token-identities.md)) is shown as "Claude · for Anna" instead,
with its picture. A member who
left keeps their entries; if the account is deleted the entry keeps the name, marked "deleted
account".

## Comments

Markdown in the same field as descriptions (no raw HTML), at most 10,000 characters, in the same
stream. Owners and editors comment, viewers read.

- Authors edit and delete their own comments; owners can additionally delete any comment (system
  comments included) but not edit others'. "(edited)" is shown (time in the tooltip) only for edits
  more than 5 minutes after writing; there is no edit history.
- **Deleting:** within one hour a comment disappears without a trace. Later its content is removed
  for good and an entry remains: "deleted their own comment", "deleted someone else's comment"
  (deliberately without naming the author), "deleted a system comment".
- **Archived areas and archived work items:** comments are read-only like the work item; only
  deleting by owners stays possible. Comments don't change the work item's `updated_at`.
- **System comments** (intake, AI, system, GitHub; LR-4) are stored as a message key plus parameters and
  rendered in the viewer's language (`systemComments.<key>` in the UI texts). A parameter that
  is a work item (`{ item: { id, identifier, title } }`) becomes a link; other parameters are
  shown as written. They are not editable, owners delete them, and only the server writes them
  (`recordSystemComment`): no API or MCP route creates them.

## Retention

Activity belongs to the work item: it stays when the work item moves areas and goes with it when it
is deleted. No time limit. The migration creates a "created" entry for every existing work item
from `created_by` and `created_at`; earlier changes can't be reconstructed.

## API

`GET /workspaces/:workspaceId/work-items/:workItemId/timeline?before=&limit=` (claim
`work_items:read`, also under `/api/v1`): `{ entries, nextBefore }`, newest first, `limit` default
100, at most 200; pass `nextBefore` as `before` for the next page. An entry is
`{ id, kind, at, actor: { kind, name, userId, viaToken, intakeId }, cascaded, cause?, field?, from?, to? }`;
a comment is `{ id, kind: "comment", at, actor, mine, edited, editedAt?, body }` or, for a system
comment, `system: { key, params }` instead of `body`. The timeline mixes both. Besides `created`,
`change` and `comment_deleted`, entries of kind `archived` and `restored` record archiving a work
item ([work items](work-items.md#archiving-lr-40)); they carry no values.

- `POST /work-items/:workItemId/comments` `{ body }` (`work_items:write`)
- `PATCH /comments/:commentId` `{ body }` (`work_items:write`, the author only)
- `DELETE /comments/:commentId` (`work_items:write` for your own; for others' comments an owner,
  and a token needs `work_items:delete`)

## MCP

`list_comments` (comments oldest first), `add_comment` (as the token's member, shown "via API
token"), and `get_activity` (the timeline in readable form, oldest first within a page, paged with
`limit` and `before`) are built on the routes above, see [MCP server](../integrations/mcp.md).
Editing and deleting comments through MCP is not offered (yet); system comments are never created
through it.

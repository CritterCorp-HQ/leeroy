# 0108 — Activity and the actor model

- **Status:** Accepted
- **Date:** 2026-12-11
- **Extended by:** [ADR 0118](0118-token-identities.md): a token can act under an identity of its own

## Context

LR-14 stores who created a work item and when it last changed; nobody can see what changed, when
and by whom. Plane shows one stream of activity and comments on every work item. The intake
(LR-4) and the MCP tools (LR-11) build on it: changes are made by members in the UI, through API
tokens, by an intake, by an AI, or by the system itself, and one change often causes others
(deleting a status moves work items).

## Decision

- **One entry per change of a field** (`activity_entries`), belonging to the work item (cascading
  delete, no time limit, kept when it moves between areas). Every field is recorded except
  `updated_at`: title, description, type, status, priority, assignee, dates, labels, weight,
  project, sub-area, area (with the identifier change), parent and relations, plus "created".
- **Recording is by snapshot, not by hand.** Every code path that changes work items runs its
  writes inside `trackChanges` (or `beginTracking` … `finish`): the work items it may touch are
  snapshotted before and after in the same transaction and the difference becomes entries. A new
  field or path can't be forgotten in one place only, and cascades (foreign keys with
  `ON DELETE SET NULL` included) get entries because the call site names the work items it reaches.
- **Old and new value, with name snapshots.** Entries store ids and the display names at the time
  and always show the snapshot; the description is the exception and stores only a hash (the entry
  says "changed the description", the hash lets a merge see that it came back unchanged).
- **References to other work items** (parent, children, relations, moves) are a foreign key that
  becomes `NULL` on deletion plus a snapshot of identifier and title. They are shown with the
  current identifier as a link; a deleted work item is shown from the snapshot, marked "deleted".
  Parent and relation changes are recorded on both work items.
- **Merging (deviation from Plane, which doesn't merge).** Changes by the same actor through the
  same path (a session and a token of the same member are different) to the same field extend one
  entry within a rolling window: 1 minute, 10 minutes for the description. The entry keeps the
  oldest old and the newest new value and disappears if they are equal. Labels and relations merge
  as differences. Entries of intake, AI, system and cascaded entries are never merged.
- **Cascaded changes** (type or status deleted, label deleted, weight steps mapped, sub-area,
  project or area deleted, member left, account deleted, work item deleted) are recorded per
  affected work item with the acting member and a `cascaded` flag; a `cause` with a name snapshot
  is stored where the call site has it for free. Consequences of a type or area change on the same
  work item are ordinary entries.
- **Actors:** `actor_kind` (`member`, `intake`, `ai`, `system`), `user_id`, `api_token_id`,
  `intake_id` (all `SET NULL`) and snapshots of the actor's and the token's name. A change through
  a token is the token's member, shown "via API token 'x'" (the name is visible to every member).
  `system` is for changes without an acting workspace member. The foreign key of `intake_id` is
  added with the intake table (LR-4).
- **The timeline API** (`GET …/work-items/:id/timeline`, newest first, cursor-paginated) is
  readable with `work_items:read`. In the area-limited token's view, an entry referring to a work
  item outside the scope carries `item: null`, as `blocked`/`blocking` do (ADR 0103).
- **Comments** (belonging to the same stream, with tombstones and system comments for LR-4) are
  decided in the same issue and built on this model; see [activity.md](../domain/activity.md).

## Consequences

- Every mutation costs two snapshots of the work items it may touch (about eight small queries).
  Bulk changes over thousands of work items are slower; for a household and small-team tool that is
  fine, and it keeps the recording in one place.
- Names in entries never change when something is renamed. That is wanted (history stays
  history), but a renamed status doesn't rename old entries.
- A work item that is deleted takes its activity with it; entries on other work items keep only
  the snapshot of its identifier and title.
- LR-4 (intake, AI) and LR-11 (MCP) write through the same recorder with another `Actor`.

# 0118 — A token can act under an identity of its own

- **Status:** Accepted
- **Date:** 2026-12-29
- **Extends:** [ADR 0108](0108-activity-and-actor-model.md) (actor snapshots),
  [ADR 0117](0117-account-tokens-with-grants.md) (tokens)

## Context

Everything done through a member's token looked as if the member did it, so an agent's question and
the member's own comment were hard to tell apart.

## Decision

- **A setting of the token.** It acts as its member (default) or under an identity: a name and an
  optional picture. The identity is not an object shared by tokens. Only the signed-in account sets
  it; a client can't set or change it. The AI model isn't shown, Leeroy can't learn it reliably.
- **Snapshot name, current picture.** Entries and comments store the identity's name
  (`identity_name`) next to the actor's and token's names. The picture is read from the token when
  shown, also after it was revoked. Switching back to "member" keeps the picture for old entries.
- **The member is always shown** ("Claude · über Pascal") and stays recorded as responsible. This
  can't be switched off, so nobody can pose as someone else. Who may edit or delete a comment
  doesn't change.
- **No merging across identities:** changes with and without an identity, or under different names,
  are separate activity entries.
- **Pictures** follow the rules of profile pictures (PNG, JPEG or WebP, at most 256 KB). An
  uploaded one is visible to the token's account and to members of workspaces where the identity
  appears on an entry or comment; programs get no picture URLs.
- **Built-in icons: only a neutral robot.** The logos of Claude, Codex and GitHub Copilot may not
  be used without written permission; the published rules for Gemini, Vibe, Cursor and OpenCode
  don't clearly allow bundling them as avatars (checked 2026-12-29). Users can upload a picture.
  A logo is added to `IDENTITY_ICONS` once its owner's rules clearly allow it.
- Identities can't be assigned or mentioned, and there is no filter for them.

## Consequences

- The creator shown on a work item comes from its "created" activity entry; work items from before
  activity was recorded show the member.
- Agents and members can hand work over with the assignee alone
  ([MCP setup](../integrations/mcp.md#handing-work-over)).

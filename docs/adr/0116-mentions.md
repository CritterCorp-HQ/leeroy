# 0116 — Mentions are Markdown links with the `mention:` scheme

- **Status:** Accepted
- **Date:** 2026-12-28

## Context

Members should be addressable in descriptions and comments. Markdown stays the stored format
([ADR 0102](0102-work-item-model.md)), and texts are also written by programs and AI. Names are
neither unique nor permanent.

## Decision

A mention is an ordinary Markdown link with its own scheme: `[@Anna](mention:<userId>)`.

- The user id names the member; the text in the link is the name at the time of writing. Stored
  text is never rewritten after a rename: the current name is looked up when shown.
- The server neither validates nor replaces mentions, except on the public intake form, which
  receives them without name and id.
- `mention:` is the only scheme allowed beyond the usual ones when Markdown is shown.
- A plain `@name` is text. Existing texts are not migrated.

## Consequences

- Any Markdown tool reads the text; outside Leeroy the link leads nowhere.
- API and MCP clients need the user id (`list_members`) and can leave an outdated name behind.
- Notifications (LR-66) can find mentions in the text.

# 0114 — Work item references and former identifiers

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

Descriptions and comments name other work items by identifier (`LR-42`). The text was not linked,
and an identifier stopped working when the work item moved to another area or the area's key
changed. Texts are written by members, by AI and by programs through the API and MCP, and come from
GitHub.

## Decision

- **The plain identifier is what is stored.** It is recognised and resolved when a text is shown;
  Leeroy never rewrites a text. API and MCP return texts unchanged.
- **Linking is switched on per use** of the Markdown component, so a public page can't inherit it.
- **Former identifiers stay valid** (`work_item_former_identifiers`), after a move and after a key
  change. They resolve in texts, search and the MCP server, and are shown as the current one.
- **The current identifier wins.** A key is free at once after a change; if another area uses it
  and an identifier exists twice, the current work item is meant, among former ones the latest.
- A token limited to areas resolves nothing outside them, also not by a former identifier.
- Naming a work item creates no relation and no activity.

## Consequences

- Existing texts work without a migration. Earlier moves are taken over from the activity; earlier
  key changes were never recorded and are lost.
- Using a former key again changes what old references mean; the area dialog warns.
- Former identifiers go with their work item.

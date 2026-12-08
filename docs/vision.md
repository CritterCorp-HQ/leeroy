# Vision

## The problem

Work piles up in several places at once: online servers, the homelab, home automation, and the
house itself. Some of it belongs together across those places (introducing a family planner needs
work in the house, in home automation and in the homelab), some of it is a problem to look into
before anyone knows what the task is. The tools that exist were tried or considered, and none of
them fits:

- **Plane** (in use today) has the closest model — work items, modules, intake, public views, an
  API — but needs a lot of resources to run and carries many features that aren't needed here.
- **Redmine** is dated and needs a lot of configuration to follow a personal process.
- **Jira** can do far too much, needs even more configuration and is too expensive.
- **Vikunja** can do too little: no real types, weights or relations.
- **Todoist** enforces one methodology, and it isn't this one.

Leeroy is a task management that does exactly what is needed: a few clear levels of structure,
types of work items that differ where they should, relations between them, and open doors for
other software and AI — light enough to run next to everything else on a home server.

## Product principles

1. **Feels like software, not like a database.** Every screen is designed around a task, not
   around an entity. Sensible defaults, few required fields, keyboard-friendly, fast.
2. **Everything is configurable in the UI.** Environment variables are for infrastructure
   (database, URL, secrets) only. Integrations, schedules and monitoring are set up — and
   repaired — in the app.
3. **Shared by design.** What a person creates belongs to a workspace that others can be invited
   to, with roles.
4. **Self-hosting is boring.** One `docker compose up`, updates from the System page, backups
   before every update, signed images.
5. **Lightweight.** Nothing beyond the app container and PostgreSQL, and modest when idle. A
   feature that needs another service needs an ADR.
6. **Works before it is configured.** A new workspace comes with types, statuses and weight scales
   that are usable as they are. Configuration adapts Leeroy to a process where the defaults don't
   fit; it is never a precondition.
7. **No methodology imposed.** No sprints, no inbox zero, no required dates or estimates. Leeroy
   offers structure; how it is used is up to the people using it.
8. **Open to machines.** What a person can do in the UI, other software and AI can do through the
   API and the MCP server, within the same limits a token grants
   ([ADR 0103](adr/0103-api-tokens-and-mcp.md)).

## Hard requirements

These are non-negotiable. They don't all have to exist on day one, but no decision may make them
impossible. Status is updated as work lands.

### Platform (from the template)

| ID  | Requirement                                                                           | Status                                        | Where                                                               |
| --- | ------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------- |
| P1  | Runs in Docker, one container plus PostgreSQL.                                        | Images on GHCR, releases with update channels | [deployment.md](operations/deployment.md)                           |
| P2  | Updates from the UI, with a database backup first and no unsafe migration path.       | Updater sidecar, migration path check         | [ADR 0009](adr/0009-updates-via-updater-sidecar.md)                 |
| P3  | Only images built by this repository's CI are installed.                              | Keyless signatures, verified by the updater   | [ADR 0025](adr/0025-signed-images-and-verified-updates.md)          |
| P4  | Several people share a workspace, with roles; new people join by invitation only.     | Workspaces, members, roles, invitations       | [platform.md](platform.md)                                          |
| P5  | Accounts are protected: strong passwords, optional TOTP, backoff, session management. | ADRs 0021–0024                                | [architecture.md](architecture.md#authentication-and-authorization) |
| P6  | German and English UI, German first.                                                  | i18n with typed keys                          | [development.md](development.md#conventions)                        |

### The app

| ID  | Requirement                                                                                                                                                                     | Status                                                                                | Where                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------- |
| R1  | Work items are the basic element: title, description, type, status, assignee, start and due date, priority, labels, weight.                                                     | Basics: create, list, edit in an area, starter types ([domain](domain/work-items.md)) | [ADR 0102](adr/0102-work-item-model.md)         |
| R2  | Work items are organized in areas, sub-areas of an area, and projects that span several areas.                                                                                  | Done: areas, sub-areas and projects ([domain](domain/structure.md))                   | [ADR 0102](adr/0102-work-item-model.md)         |
| R3  | Work item types are configurable; an area restricts which types it uses. A type decides its statuses, its weight scale and which attributes are required, allowed or forbidden. | Done                                                                                  | [ADR 0102](adr/0102-work-item-model.md)         |
| R4  | Weight scales are configurable: named steps (small/medium/large, T-shirt sizes), numbers (Fibonacci) or hours.                                                                  | Done                                                                                  | [ADR 0102](adr/0102-work-item-model.md)         |
| R5  | Work items relate to each other: parent/child, blocks/blocked by, relates to, duplicate of.                                                                                     | Done ([domain](domain/work-items.md#relations))                                       | [ADR 0102](adr/0102-work-item-model.md)         |
| R6  | Work items are shown as lists and boards, filtered by any attribute; filters can be saved as views.                                                                             | Done ([domain](domain/views.md))                                                      | [ADR 0105](adr/0105-filters-and-saved-views.md) |
| R7  | An intake captures new work items without signing in, within limits that keep it from leaking data or being abused; a member triages what comes in.                             | Planned                                                                               |                                                 |
| R8  | Public views show selected work items without signing in, with the fields chosen per view and nothing beyond them.                                                              | Planned                                                                               |                                                 |
| R9  | An API gives other software access through tokens limited to a workspace or some of its areas, with granular claims (e.g. write and delete work items, only read areas).        | Done: REST API and tokens (MCP follows with R10)                                      | [ADR 0103](adr/0103-api-tokens-and-mcp.md)      |
| R10 | AI can read and change data through an MCP server in Leeroy, under the same token rules as the API.                                                                             | Planned                                                                               | [ADR 0103](adr/0103-api-tokens-and-mcp.md)      |

## Wishlist

- Import from Plane (areas from Plane projects, sub-areas from modules, work items, relations).
- Recurring work items (house chores, maintenance).
- Reminders for due dates, a calendar feed (iCal) of due work items.

## Non-goals (for now)

- Hosting the app as a service for others.
- Native mobile apps. The web app must work well on phones instead.
- Sprints/cycles, wiki pages, time tracking and analytics dashboards: what Plane and Jira carry
  around that isn't needed here. Hours exist only as a weight scale, as an estimate.

# Glossary

The domain's terms. Code, tables, routes and docs use the English term; the UI uses the German
and English names, which may change without touching code. Decisions:
[ADR 0100](docs/adr/0100-shared-workspaces.md), [ADR 0102](docs/adr/0102-work-item-model.md),
[ADR 0103](docs/adr/0103-api-tokens-and-mcp.md),
[ADR 0117](docs/adr/0117-account-tokens-with-grants.md).

| Term                  | UI (de / en)                      | Meaning                                                                                                              |
| --------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| workspace             | Arbeitsbereich / Workspace        | The shared space and boundary of all data; members with roles.                                                       |
| work item             | Work Item / Work item             | Something that needs doing (or looking into). The basic element.                                                     |
| mention               | Erwähnung / Mention               | A member named in a description or comment, stored as a link with their user id.                                     |
| former identifier     | — (not shown)                     | An identifier a work item had before a move or key change; it keeps working unless the key is used again.            |
| area                  | Bereich / Area                    | What work is about (Homelab, House, …). Every work item is in exactly one. Plane: project.                           |
| sub-area              | Unterbereich / Sub-area           | A part of one area (Backup, Monitoring, …). A work item is in at most one. Plane: module.                            |
| project               | Projekt / Project                 | A goal that groups work items from several areas. A work item is in at most one.                                     |
| milestone             | Meilenstein / Milestone           | A goal inside one area or sub-area that groups work items and shows their progress. A work item is in at most one.   |
| project status        | Projektstatus / Project status    | Backlog, planned, in progress, paused, completed, cancelled: set by hand, independent of types and status groups.    |
| work item type        | Typ / Type                        | Task, issue, epic, …: decides statuses, weight scale and which attributes are required, allowed or forbidden.        |
| status                | Status / Status                   | Where a work item stands; belongs to its type's status set and to one status group.                                  |
| status group          | Statusgruppe / Status group       | Backlog, unstarted, started, completed, cancelled: makes statuses of different types comparable. Plane: state group. |
| weight                | Gewicht / Weight                  | Relative complexity of a work item, a step on a weight scale.                                                        |
| weight scale          | Gewichtsskala / Weight scale      | Ordered steps with label and optional number: S/M/L, T-shirt sizes, Fibonacci, hours.                                |
| relation              | Beziehung / Relation              | Parent/child, blocks/blocked by, relates to.                                                                         |
| archive               | Archiv / Archive                  | Hides a completed or cancelled work item from lists and counts; read-only until restored. Reversible.                |
| view                  | Ansicht / View                    | A saved filter with display options (list or board), shared by the workspace.                                        |
| intake                | Eingang / Intake                  | Capturing work items without signing in; a member triages what comes in.                                             |
| GitHub access         | GitHub-Zugang / GitHub access     | A named, stored GitHub token the workspace's connections use.                                                        |
| repository connection | Verbindung / Connection           | Issues of one GitHub repository become work items of one area and stay linked to them.                               |
| issue link            | –                                 | The lasting link between a GitHub issue and its work item; independent of the connection.                            |
| public view           | Öffentliche Ansicht / Public view | A list of selected work items, readable without signing in, showing only the fields chosen for it.                   |
| API token             | API-Token / API token             | Access for a program or AI: belongs to an account, acts as that member, reaches the workspaces it has a grant for.   |
| scope                 | Umfang / Scope                    | What a token can reach: the whole workspace or some areas.                                                           |
| claim                 | Berechtigung / Claim              | What a token may do, per resource and action (`work_items:write`).                                                   |
| grant                 | –                                 | What one API token may do in one workspace: claims and scope.                                                        |
| ceiling               | Obergrenze / Ceiling              | The most that API tokens may do in a workspace, set by its owners.                                                   |
| identity              | Identität / Identity              | A name and picture an API token acts under; always shown together with its member.                                   |
| activity              | Aktivität / Activity              | The stream of changes (and comments) on a work item: who changed what, when, through which path.                     |

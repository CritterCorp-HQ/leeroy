# Documentation

| Document                                             | What's in it                                                                 |
| ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| [vision.md](vision.md)                               | Why this exists, product principles, hard requirements and their status      |
| [GLOSSARY.md](../GLOSSARY.md)                        | The domain's terms: area, sub-area, project, work item, type, …              |
| [architecture.md](architecture.md)                   | System overview, repository layout, runtime                                  |
| [platform.md](platform.md)                           | Users, workspaces, roles, invitations: what every app gets from the template |
| [template.md](template.md)                           | Starting an app from the template, taking template updates, numbering rules  |
| [operations/deployment.md](operations/deployment.md) | Running Leeroy with Docker                                                   |
| [operations/releasing.md](operations/releasing.md)   | Cutting releases, release notes, update channels                             |
| [development.md](development.md)                     | Local setup, commands, conventions                                           |
| [domain/structure.md](domain/structure.md)           | Areas and sub-areas: fields, archive, order, API                             |
| [domain/work-items.md](domain/work-items.md)         | Work items, starter types, labels, screens, API                              |
| [domain/activity.md](domain/activity.md)             | Activity of work items: what is recorded, merging, actors, timeline API      |
| [domain/ai.md](domain/ai.md)                         | The workspace AI connection: settings, calls, test                           |
| [domain/intake.md](domain/intake.md)                 | Intakes: form, link, limits, processing, origin, submission log              |
| [domain/github.md](domain/github.md)                 | GitHub connection: setup, sync, what comes in, origin, edge cases            |
| [domain/views.md](domain/views.md)                   | Lists and boards across areas, filters, saved views                          |
| [integrations/api.md](integrations/api.md)           | The API for other software: tokens, claims, scope, endpoints                 |
| [integrations/mcp.md](integrations/mcp.md)           | The MCP server for AI: setup for common clients, tools, limits               |
| [adr/](adr/)                                         | Architecture decision records                                                |

The app's own domain gets its documents under `domain/` (model, rules, screens) and
`integrations/` (one per external service), linked here.

Docs are part of the code: a change that alters behaviour described here updates the doc in the
same commit. Decisions that are hard to reverse get an ADR.

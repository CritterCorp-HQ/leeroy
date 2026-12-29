# Architecture decision records

Short records of decisions that are hard to reverse. Format: [template.md](template.md).
Status is one of _Proposed_, _Accepted_, _Superseded by NNNN_.

## Numbering

- **0001–0099: platform** (this template). They were decided in
  [Budget Budget](https://github.com/CritterCorp-HQ/budget-budget), where the platform started, and keep
  their numbers from there, so code comments ("ADR 0024") mean the same in every app. The gaps are
  Budget Budget's domain decisions. Their context talks about budgets, bank import and YNAB: read
  _budget_ as _workspace_; the decisions themselves are what the code implements. A new platform
  decision takes the next number that is free in both the template and Budget Budget.
- **0100 and up: the app.** An app built from the template numbers its own decisions from 0100,
  so template updates never collide with them ([template.md](../template.md#numbering)).

## Platform

| #                                                   | Decision                                                           | Status   |
| --------------------------------------------------- | ------------------------------------------------------------------ | -------- |
| [0001](0001-record-architecture-decisions.md)       | Record architecture decisions                                      | Accepted |
| [0002](0002-typescript-monorepo.md)                 | TypeScript monorepo, server runs on Node type stripping            | Accepted |
| [0003](0003-postgresql.md)                          | PostgreSQL as the only datastore                                   | Accepted |
| [0007](0007-authentication-with-better-auth.md)     | Authentication with better-auth                                    | Proposed |
| [0008](0008-web-stack.md)                           | Web: React SPA with Vite, TanStack, Mantine                        | Accepted |
| [0009](0009-updates-via-updater-sidecar.md)         | Updates from the admin page via an updater sidecar                 | Accepted |
| [0018](0018-release-channels.md)                    | Releases and update channels: moving tags, notes in the image      | Accepted |
| [0019](0019-migration-path-check.md)                | Updates only with a valid migration path, rollback if DB unchanged | Accepted |
| [0021](0021-two-factor-authentication-with-totp.md) | Two-factor authentication with TOTP (optional, per user)           | Accepted |
| [0022](0022-password-rules-and-breach-check.md)     | Password rules: 12 characters, breached passwords rejected         | Accepted |
| [0023](0023-per-account-sign-in-backoff.md)         | Per-account backoff for wrong passwords                            | Accepted |
| [0024](0024-sessions-and-user-management.md)        | Sessions, disabling and deleting users, one instance owner         | Accepted |
| [0025](0025-signed-images-and-verified-updates.md)  | Signed images, verified by the updater; pinned build inputs        | Accepted |
| [0026](0026-csrf-protection-by-origin.md)           | CSRF protection: state-changing requests only from the app origin  | Accepted |
| [0027](0027-workspace-as-isolation-boundary.md)     | The workspace is the boundary of all data                          | Accepted |
| [0033](0033-license-agpl.md)                        | License: AGPL-3.0-or-later, no CLA                                 | Accepted |

## App

| #                                             | Decision                                                      | Status             |
| --------------------------------------------- | ------------------------------------------------------------- | ------------------ |
| [0100](0100-shared-workspaces.md)             | Workspaces stay shared; the UI calls them "Arbeitsbereich"    | Accepted           |
| [0101](0101-plane-as-reference-product.md)    | Plane as the reference product                                | Accepted           |
| [0102](0102-work-item-model.md)               | The work item model: areas, sub-areas, projects, types        | Accepted           |
| [0103](0103-api-tokens-and-mcp.md)            | API tokens with scope and claims; MCP built in                | Accepted           |
| [0104](0104-primary-color-blue.md)            | Blue is the primary color; colors are fixed across the suite  | Superseded by 0111 |
| [0105](0105-filters-and-saved-views.md)       | One filter model on the server; saved views store it as JSON  | Accepted           |
| [0106](0106-mcp-server.md)                    | MCP server: official SDK, in-process calls to the REST routes | Accepted           |
| [0107](0107-background-jobs-in-postgresql.md) | Background jobs: a PostgreSQL table and an in-process worker  | Accepted           |
| [0108](0108-activity-and-actor-model.md)      | Activity entries by snapshot diff, actors, merging, cascades  | Accepted           |
| [0109](0109-workspace-ai-connection.md)       | Workspace AI connection: OpenAI-compatible, key sealed        | Accepted           |
| [0110](0110-intake.md)                        | Intake: no triage queue, secret link, limits, public surface  | Accepted           |
| [0111](0111-crittercorp-styleguide.md)        | Leeroy follows the CritterCorp styleguide                     | Accepted           |
| [0112](0112-github-connection.md)             | GitHub connection: lasting link, polling, access tokens       | Accepted           |
| [0113](0113-milestones.md)                    | Milestones within an area or sub-area                         | Accepted           |
| [0114](0114-work-item-references.md)          | Work item references: plain identifiers; former ones stay     | Accepted           |
| [0115](0115-markdown-editor.md)               | The Markdown editor is Milkdown                               | Accepted           |
| [0116](0116-mentions.md)                      | Mentions are Markdown links with the `mention:` scheme        | Accepted           |
| [0117](0117-account-tokens-with-grants.md)    | API tokens belong to accounts, with a grant per workspace     | Accepted           |
| [0118](0118-token-identities.md)              | A token can act under an identity of its own                  | Accepted           |
| [0119](0119-oauth-for-mcp-clients.md)         | MCP clients sign in with OAuth                                | Accepted           |

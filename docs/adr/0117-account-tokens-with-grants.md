# 0117 — API tokens belong to accounts and have a grant per workspace

- **Status:** Accepted
- **Date:** 2026-12-29
- **Changes:** [ADR 0103](0103-api-tokens-and-mcp.md) (a token belongs to one workspace),
  [ADR 0106](0106-mcp-server.md) (the workspace comes from the token)

## Context

A token belonged to one workspace. Someone who lets several agents work in several workspaces needs
one token and one MCP server entry per agent and workspace, and has to replace all of them whenever
they expire. At the same time the owners of a workspace had no say in what tokens may do there.

## Decision

- **One kind of token.** It belongs to the account, like a session, and has a **grant** for each
  workspace it reaches: claims and area scope per grant. Workspaces are an explicit list; there is
  no "all, including future ones". Grants are added, changed and removed without replacing the
  token. A token is the reasoned exception to [ADR 0027](0027-workspace-as-isolation-boundary.md);
  grants and ceilings belong to their workspace.
- **A token reaches only its granted workspaces.** Any other answers 404, like an unknown one. The
  one thing it can do outside of them is list them (`GET /api/v1/workspaces`). Account settings,
  creating workspaces and managing tokens, grants and ceilings stay with the browser session, so
  an agent can't give itself more rights.
- **Ceiling.** The owners of a workspace set the most that tokens may do there: nothing, or some
  claims; by default everything. Effective access is the intersection of the member's role, the
  grant and the ceiling, checked on every request in the shared authorization layer. It applies to
  the owners' own tokens too. A new or changed grant can't exceed it; one that does because the
  ceiling was lowered later stays stored, works as far as the ceiling allows and is shown as
  limited. A refusal by the ceiling is its own error (`claim_not_allowed`, naming the claim).
- **Owners see, for their workspace only,** the token's name, its member, claims, area scope and
  last use there, and may remove that grant, never the token. Nothing tells them whether the token
  has other grants.
- **Lifecycle.** Expiry is chosen as before. _Renew_ gives a token a new secret and keeps name,
  grants and history, also after expiry; the old secret stops at once. Revoking is final. Leaving
  or being removed from a workspace deletes the grant for it in the same transaction (a foreign key
  on the membership), so rejoining doesn't restore it. A token without grants stays and reaches
  nothing.
- **MCP.** `list_workspaces` names what the connection reaches, every other tool takes a
  `workspace`. It is optional with one grant; with several, leaving it out is an error that lists
  them, never a guess. `POST /api/v1/mcp/<workspaceId>` fixes the workspace for a connection.
- **Existing tokens** become tokens with exactly one grant (data migration) and keep working
  unchanged.
- Built in Leeroy, not in the template, until another app needs the same model.

## Consequences

- One MCP entry and one renewal per agent, however many workspaces it works in.
- Identifiers like `HL-42` are unique only within a workspace, so agents that reach several have to
  name the workspace; a repository's `CLAUDE.md` or `AGENTS.md` can say which.
- Removing a member no longer revokes tokens: it removes what they reached there.
- The OAuth flow (LR-35) issues tokens of this same kind.

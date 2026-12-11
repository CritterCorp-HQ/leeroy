# 0106 — MCP server: the official SDK, in-process calls to the REST routes, stateless

- **Status:** Accepted
- **Date:** 2026-12-11

## Context

AI should read and change Leeroy's data without an adapter to run (R10, #13).
[ADR 0103](0103-api-tokens-and-mcp.md) decided that MCP is built in, uses the API tokens and goes
through the same authorization layer as the REST API. What remains is how: which protocol
implementation, how a tool reaches the data without a second set of rules, and how the endpoint
behaves behind a reverse proxy and next to browsers.

## Decision

- **Protocol:** the official `@modelcontextprotocol/sdk` with its web-standard Streamable HTTP
  transport, mounted in Hono. Tool input is described and validated with zod. No own protocol
  implementation.
- **One authorization layer, by construction:** every tool calls the matching `/api/v1` route
  **in-process** (through the whole app, so CSRF exemption, token resolution, rate limit, claims,
  scope and role are exactly those of an outside request) with the caller's `Authorization`
  header. The MCP layer never checks claims, scope or role itself, and never reads the database
  for work item data: the routes do. Claims, 404 semantics and `created_by` therefore cannot
  differ between REST and MCP.
- **URL and workspace:** `POST /api/v1/mcp`. A token belongs to one workspace, so the workspace
  comes from the token and is filled into the internal route calls.
- **Stateless:** no sessions (`Mcp-Session-Id`) and no server-sent stream; `GET` and every other
  method answer 405. Every request is authenticated on its own, which also means nothing is kept
  per client and any server process can answer.
- **Authentication before MCP:** a missing, invalid, revoked or expired token answers 401 with
  `WWW-Authenticate: Bearer` without entering the protocol. A session cookie never counts.
- **Origin check (DNS rebinding):** a request with an `Origin` header other than the app's own
  origin is refused with 403, also with a valid token; clients that aren't browsers send none.
  No CORS headers are sent, so a foreign page can't read a response either.
- **Tool list filtered by claims:** `tools/list` shows only the tools whose routes' declared claims
  the token has. The claims are read from what the routes declare (`requireWorkspaceRole`, the same
  source as the OpenAPI description), so there is no second list. It is a convenience for the
  model, not enforcement: a hidden tool called directly is still refused by its route.
- **Rate limit:** every internal call counts against the token's 600 per minute like any request,
  there is no bypass. One tool call may cost several requests (reading names takes a request per
  lookup); the docs say so.
- **Names are resolved through the scoped read routes** with the same token, so resolving a name
  never reveals anything outside the token's scope, and the allowed values listed in an error are
  only what the token can read. A token without the claim for a lookup gets that route's error;
  ids work without lookups.
- **Reading configuration with an area-limited token:** names of types, statuses and weights have
  to be resolvable for the tokens an assistant is most likely to get (one area), so
  `config:read` no longer needs the whole workspace for the list and the single read of types
  (`GET /work-item-types[/:id]`) and weight scales (`GET /weight-scales[/:id]`). This changes the
  rule of [ADR 0103](0103-api-tokens-and-mcp.md) that `config:*` is whole-workspace only, for
  reading: such a token sees the types an area of its scope allows (or that its work items still
  have), their statuses and scales, counts only of its areas, and scales only where its types use
  them (usage limited to its areas). Types and scales that are only used elsewhere don't exist
  for it (404). The usage route, and everything that changes configuration, stay
  whole-workspace.
- **Reading configuration with an area-limited token:** names of types, statuses and weights have
  to be resolvable for the tokens an assistant is most likely to get (one area), so
  `config:read` no longer needs the whole workspace for the list and the single read of types
  (`GET /work-item-types[/:id]`) and weight scales (`GET /weight-scales[/:id]`). This changes the
  rule of [ADR 0103](0103-api-tokens-and-mcp.md) that `config:*` is whole-workspace only, for
  reading: such a token sees the types an area of its scope allows (or that its work items still
  have), their statuses and scales, counts only of its areas, and scales only where its types use
  them (usage limited to its areas). Types and scales that are only used elsewhere don't exist
  for it (404). The usage route, and everything that changes configuration, stay
  whole-workspace.
- **Errors:** an internal 4xx becomes a tool result with `isError` and a readable message
  (`missing_claim` names the claim, `scope_too_narrow` says a whole-workspace token is needed,
  `not_found` says "not found or outside the token's scope" and never which). A 5xx becomes a
  JSON-RPC error without internal details, and is logged.
- **Tools, not endpoints:** `list_structure`, `list_types`, `find_work_items`, `get_work_item`,
  `create_work_item`, `update_work_item`, `set_relation`, `remove_relation`. Only tools, no
  resources or prompts; results are compact JSON text, no `outputSchema` in v1. Deleting and
  changing structure or configuration are not offered; they get their own issues if needed.
- **Assignees:** `GET /workspaces/:workspaceId/assignees` (claim `work_items:read`) returns only
  `userId` and `name` of the members who can be assigned, so names can be resolved without opening
  `members` (email, role) to tokens.

## Consequences

- A new REST route is not automatically a tool, but a tool can never do more than its routes allow;
  hardening a route hardens the tool.
- A tool call is several in-process requests: slower than a direct query, and it uses the token's
  rate limit. Acceptable for an assistant's pace.
- Configuration is readable by area-limited tokens in a filtered form (see above); what that
  reveals beyond its areas is at most the name of a type or scale that one of its areas allows.
- Hosted clients that only speak OAuth (Claude Desktop, claude.ai) can't use a pasted token; an
  OAuth flow that issues the same tokens follows in #41.
- The endpoint is security work and is reviewed like the rest of the authorization layer.

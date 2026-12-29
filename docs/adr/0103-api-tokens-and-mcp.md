# 0103 — API tokens with scope and claims; MCP built in

- **Status:** Accepted
- **Date:** 2026-12-07
- **Changed by:** [ADR 0117](0117-account-tokens-with-grants.md): a token belongs to the account and
  has a grant per workspace, within a ceiling the workspace's owners set

## Context

Other software needs access to Leeroy's data (R9 in the [vision](../vision.md)), and so does AI
(R10): reading work items, creating them, changing their status. That access must be limited: a
home automation that reports problems should create issues in one area and see nothing else; a
dashboard only reads. The UI uses session cookies and the CSRF check by origin
([ADR 0026](0026-csrf-protection-by-origin.md)); neither fits a program.

AI clients speak the Model Context Protocol (MCP). It could be added from outside, with a generic
adapter that turns the REST API into MCP tools, but then the tools are generic, the adapter is one
more thing to run (vision principle 5), and nothing keeps it in step with the API.

## Decision

**API tokens:**

- A member creates a token in a workspace. The token **acts as that member** and never exceeds the
  member's current role. Leaving or being removed permanently revokes all of that member's tokens
  in that workspace in the same transaction. Rejoining starts a new membership and cannot restore
  those grants. Disabling an account preserves membership, so it only suspends token access until
  the account is enabled again.
- **Scope:** the whole workspace or a chosen set of its areas. A token limited to areas sees only
  work items of those areas, and only those areas' sub-areas; projects are visible, but only with
  the work items in scope.
- **Claims** say what the token may do, per resource and action, e.g. `work_items:read`,
  `work_items:write`, `work_items:delete`, `structure:read` (areas, sub-areas, projects),
  `structure:write`, `config:read`, `config:write` (types, statuses, scales). The final list is
  set with the API.
- Tokens are random (at least 128 bits), stored only as a hash, shown once, sent as
  `Authorization: Bearer`. They have a name, an optional expiry and a last-used time, and can be
  revoked at once.
- Changes made through a token are recorded as made by its member, through that token.

**One authorization layer:** scope and claims are checked in one place in the server, which both
the REST API and MCP go through. A route or an MCP tool never checks them on its own.

**MCP is built in:** Leeroy serves an MCP endpoint (Streamable HTTP) authenticated with the same
tokens. Its tools are designed for the tasks an AI does (find work items, create one in the right
area with the right type, change status, add a relation), not one tool per REST endpoint. Each tool
needs the claims its REST counterpart needs.

## Details decided with the REST API

- **Claims:** `work_items:read|write|delete`, `structure:read|write`, `config:read|write`. A token
  can only be given the claims its member's role allows, and the role is checked again on every
  request. Labels belong to the work item claims; types, statuses and weight scales to `config`.
- **Area scope:** out-of-scope areas and work items don't exist for the token (404). A token
  limited to areas can't create, change or delete areas, manages only their sub-areas, and has no
  `config:*` (types and scales apply to every area and their counts span them).
- **Projects and labels** require whole-workspace tokens to create, change or delete because
  they are shared across areas. Area tokens can list labels and assign or remove existing labels
  on visible work items. Counts include only visible work items.
- **Parents, children and relations** show only visible work items. A token must cover the current
  parent to detach or replace it (404) and any new parent (404). Deleting an item with children
  outside scope would detach those children, so it fails with 409 `children_out_of_scope`.
  `blocked` and `blocking` are derived from all relations without naming the other work item.
- **Same routes, versioned prefix:** the app's workspace routes are also mounted under `/api/v1`,
  where (and only where) a bearer token is accepted. No second set of handlers means no second set
  of rules; the routes are versioned and documented from now on. A route reachable by tokens
  declares its claim in `requireWorkspaceRole`; one that declares nothing refuses tokens.
- **OpenAPI** is generated from those declarations (operations, claims, scope), with hand-written
  summaries; a test fails when they diverge.
- **Rate limit:** 600 requests per minute per token, in memory.
- The UI lists a member's tokens (owners see all) and revokes them; changes made through a token
  are recorded as made by its member (`created_by`); recording the token itself comes with an
  audit log.

## Consequences

- Access for programs is as narrow as needed, and the same rules apply to the API and the AI.
- No session for programs: token requests are exempt from the CSRF check (they carry no cookie)
  and from sign-in backoff, and get their own rate limit.
- An MCP client that only supports OAuth (some hosted AI products) needs an OAuth flow later that
  issues tokens with the same scope and claims; the token model doesn't change for that.
- A REST API is public surface: its routes are versioned and documented (OpenAPI) from the first
  release that has them.
- This is security work: tokens, the authorization layer and the MCP endpoint are reviewed like
  the platform's authentication.

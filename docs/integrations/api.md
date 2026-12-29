# API for other software

Other software (a home automation that reports problems, a dashboard) reaches a workspace through
the REST API under `/api/v1`, with an **API token** that has only the access it needs
([ADR 0103](../adr/0103-api-tokens-and-mcp.md), requirement R9). The machine-readable description is
served by the app itself: `GET /api/v1/openapi.json` (no token needed). It is generated from what
the routes declare, so it always lists exactly the operations a token can reach and the claim each
one needs.

## Tokens

A token belongs to your **account** and has a **grant** for every workspace it reaches
([ADR 0117](../adr/0117-account-tokens-with-grants.md)). Manage tokens under **Account → API
tokens**. A token:

- **acts as you** and in each workspace never does more than your role there, the grant and the
  workspace's ceiling allow together. Role and ceiling changes apply on the next request;
- reaches **only the workspaces it has a grant for**. Workspaces are an explicit list; new ones are
  not added by themselves. Any other workspace answers 404;
- has per grant **claims** (below) and a **scope**: the whole workspace or a chosen set of areas.
  Grants can be added, changed and removed later without replacing the token;
- has a name, a last-used time and an optional **expiry** (30, 90, 365 days or never; better not
  never). **Renew** gives it a new secret and keeps name and grants, also after it expired; the old
  secret stops working at once. **Revoke** is final;
- stops working while the account is disabled;
- loses the grant of a workspace you leave or are removed from, for good. After rejoining, add it
  again. A token without grants reaches nothing;
- is `lrt_` followed by 256 random bits. Only its SHA-256 is stored, the secret is **shown once**.
  Send it as `Authorization: Bearer lrt_…`.

Tokens work only under `/api/v1/`, never on the app's own `/api/…` routes, and a token can't
manage tokens, grants, ceilings or members: those routes are for signed-in people only.

`GET /api/v1/workspaces` lists what a token reaches, for any token:
`[{ id, name, role, claims, areaIds }]`, with the claims it has right now and `areaIds: null` for
the whole workspace.

An MCP client that signs in with OAuth gets an entry in the same list
([ADR 0119](../adr/0119-oauth-for-mcp-clients.md), [setup](mcp.md#sign-in-with-oauth)). It has no
secret to show or renew; everything else below applies to it alike.

## Identity

A token acts as you, or under an **identity** with a name and an optional picture
([ADR 0118](../adr/0118-token-identities.md)): set it under **Account → API tokens → Identity**.
What happens through the token then appears as "Claude · über Pascal" on comments, in the activity
and as creator. You stay responsible and may edit or delete the comments as your own. Built in is a
robot icon; other pictures can be uploaded (PNG, JPEG or WebP, at most 256 KB). Renaming doesn't
change old entries; the picture is always the current one. In the timeline, `actor.identity` is
`{ name, icon }` or `null`; a work item read on its own carries `createdByIdentity`.

## Ceiling

Under **Workspace → API tokens** the owners set the most that tokens may do in the workspace: some
claims, none, or (the default) everything. It applies to all tokens, the owners' own too. A new or
changed grant can't exceed it. Lowering it below an existing grant keeps the grant stored; it works
as far as the ceiling allows, is shown as limited, and works fully again when the ceiling is
raised. A request refused by it answers 403 `claim_not_allowed` with the claim. Owners also see the
grants for their workspace (token name, member, claims, areas, last use there) and can remove one;
they see nothing about a token's other workspaces.

```sh
curl -H "Authorization: Bearer $LEEROY_TOKEN" \
  "https://leeroy.example.com/api/v1/workspaces/$WORKSPACE/work-items?areaId=$AREA"

curl -X POST -H "Authorization: Bearer $LEEROY_TOKEN" -H "Content-Type: application/json" \
  -d '{"areaId":"…","title":"Basement sensor offline"}' \
  "https://leeroy.example.com/api/v1/workspaces/$WORKSPACE/work-items"
```

The routes and bodies are those of the app's own API (see [structure](../domain/structure.md) and
[work items](../domain/work-items.md)) under `/api/v1/workspaces/{workspaceId}/…`.

AI assistants use the same tokens through the [MCP server](mcp.md) at `/api/v1/mcp`.

## Claims

| Claim               | Opens                                                                                                                                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `work_items:read`   | List, search and read work items (with parent, children, relations); read labels, the timeline (activity and comments) of a work item, who can be assigned (`GET /assignees`: name and id only) and the members (`GET /members`: id, name and role; no e-mail addresses) |
| `work_items:write`  | Create and change work items, set parent, project and relations; archive and restore work items; create and change labels                                                                                                                                                |
| `work_items:delete` | Delete work items and labels                                                                                                                                                                                                                                             |
| `structure:read`    | Read areas, sub-areas, projects and milestones                                                                                                                                                                                                                           |
| `structure:write`   | Manage sub-areas and milestones of the token's areas. Areas and projects: only with a whole-workspace token                                                                                                                                                              |
| `config:read`       | Read types, statuses and weight scales (a token limited to areas: only those of its areas)                                                                                                                                                                               |
| `config:write`      | Change types, statuses and weight scales (whole-workspace token only)                                                                                                                                                                                                    |

`POST /work-item-references` (`work_items:read`) takes `{ identifiers, ids }` (at most 500 each)
and answers `[{ ref, id, identifier, title, typeId, statusId, archived }]`, also for former
identifiers; `ref` is what was asked for, unknown or unreachable ones are left out. Search
(`GET /work-items?q=HL-42`) finds former identifiers too. Texts are returned as written.

**Mentions** in Markdown texts are links with their own scheme: `[@Anna](mention:<userId>)`
([ADR 0116](../adr/0116-mentions.md)). The user id names the member (`GET /members`); the name is
what it was when written, so it can be outdated. The server neither checks nor replaces mentions.

Writing a comment (`POST /work-items/:id/comments`) needs `work_items:write`; it is shown "via API
token" ([activity](../domain/activity.md#api)). `GET /members` answers a token with
`[{ userId, name, role }]` for every member of the workspace, also for a token limited to areas and
for a viewer's token; the same route answers a signed-in session with the e-mail address too (the
UI needs it). Changing or removing members stays for sessions.

Tokens get no e-mail address of an intake submitter either: `origin.submitterEmail` is `null` and
the `email` parameter of the repeat-report system comment in the timeline is empty, so the MCP
tools don't pass it on.

Archiving (`POST /work-items/:id/archive`) and restoring (`…/restore`) a work item need
`work_items:write`; only completed or cancelled work items can be archived (409 `not_archivable`).
Archived work items are left out of `GET /work-items` unless `archived=true` is given (then only
they are listed); `GET /work-items/:id` still returns them with `archivedAt`, and changing them is
refused (409 `work_item_archived`, [work items](../domain/work-items.md#archiving-lr-40)).

Putting a work item into a project or milestone, setting a parent and adding or removing a relation need
`work_items:write` (reading them `work_items:read`). Filtering work items and reading saved views
need `work_items:read`; creating, changing and deleting views need `work_items:write` and a
whole-workspace token ([views](../domain/views.md#api)).

## Scope: tokens limited to areas

A token limited to some areas sees those areas and nothing else:

- Other areas, their sub-areas and their work items **don't exist** for it: reads, changes and
  deletes answer 404 (a list filtered by such an area too), and creating or moving a work item into
  one answers 400 like an unknown area.
- It **can't create, change or delete areas** (403 `scope_too_narrow`); with `structure:write` it
  manages only the sub-areas of its areas.
- **Milestones** of the token's areas can be read and changed; others don't exist for it.
- **Projects** are visible, but their counts and progress include only work items in scope.
  Creating, changing, archiving and deleting projects needs `structure:write` and a token for the
  whole workspace, since projects span areas.
- **Relations and parents:** parent, children (and their progress counts) and relations show only
  work items in scope. `blocked` and `blocking` are still derived from all relations, without
  revealing the other work item. Setting a parent or a relation needs both work items in scope,
  otherwise 404.
- **Types, statuses and scales** apply to every area, so changing them (`config:write`) and their
  usage counts are for whole-workspace tokens only. A token limited to areas may read them
  (`config:read`), but sees only the types its areas allow and the scales they use, with counts of
  its areas ([ADR 0106](../adr/0106-mcp-server.md)); other types and scales don't exist for it (404).
- Replacing or clearing a parent also requires the current parent in scope (404). Deleting an
  item with children outside scope fails with 409 `children_out_of_scope`.
- **Labels** can be listed and assigned to or removed from visible work items. Counts include
  only work items in scope. Creating, changing or deleting a label needs the whole workspace
  (403 `scope_too_narrow`).
- If all of a token's areas are deleted, it sees nothing (it does not become a whole-workspace
  token).

## Errors and limits

| Status                  | Meaning                                                                      |
| ----------------------- | ---------------------------------------------------------------------------- |
| 401 `unauthorized`      | Unknown, revoked or expired token, or its account is disabled                |
| 403 `missing_claim`     | The token lacks the claim (`claim` names it)                                 |
| 403 `claim_not_allowed` | The workspace doesn't allow the claim for tokens (`claim` names it)          |
| 403 `scope_too_narrow`  | The operation needs a whole-workspace token                                  |
| 403 `forbidden`         | The member's role is too low, or the route isn't available to tokens         |
| 404 `not_found`         | Doesn't exist, no grant for the workspace, or outside the token's scope      |
| 429 `rate_limited`      | More than 600 requests per minute for this token; wait `Retry-After` seconds |

Writes that break a type's attribute rules answer 422, with the type and the attributes so a
caller can fix everything in one go:

- `attribute_forbidden`: `forbidden` lists every attribute of the call the type forbids
  (`description`, `assignee`, `startDate`, `dueDate`, `priority`, `labels`, `weight`; weight also
  where the type has no scale in the area), `allowed` the optional attributes it does allow,
  `type` is `{ id, name }` and `message` reads `Type "Feature" does not allow: dueDate, weight.`
- `missing_required`: `missing` lists every required attribute without a value, `type` is
  `{ id, name }`.

Token requests carry no cookie and so are exempt from the CSRF check (only on `/api/v1`, and only
with an `Authorization: Bearer` header) and from sign-in backoff. The rate limit is per token and
in memory, so it is per server process.

## For developers

Every route that tokens may reach declares its claim in `requireWorkspaceRole(minimum, api)`
(`auth/middleware.ts`); **a route without a declaration refuses tokens**. Handlers narrow their
queries with `c.get("areaScope")` (`null` means the whole workspace; helpers `inScope` in
`packages/core` and `areaCondition` in `lib/scope.ts`). `api-tokens/routes.test.ts` covers the
claims and scopes, and checks that every route outside the OpenAPI description refuses a token with
every claim. When a route is added, give it its claim, its scope handling and a summary in
`openapi.ts`; a test fails otherwise. The MCP server (R10, [mcp.md](mcp.md)) goes through the same layer: its tools call these routes
in-process with the caller's token.

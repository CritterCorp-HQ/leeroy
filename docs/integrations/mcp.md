# MCP server for AI

AI assistants read and change a workspace through the Model Context Protocol (MCP), without an
adapter to run: Leeroy serves the endpoint itself (requirement R10,
[ADR 0106](../adr/0106-mcp-server.md)). A client signs in with OAuth
([ADR 0119](../adr/0119-oauth-for-mcp-clients.md)) or sends an [API token](api.md). Either way
what an assistant may see and do is exactly what its entry under **Account → API tokens** allows
(grants, claims, areas, the member's role, the workspaces' ceilings). Give an assistant only the
workspaces, claims and areas it needs.

## Setup

The address is `https://<your Leeroy>/api/v1/mcp`, the transport is Streamable HTTP. Recommended:
one global entry per agent at this address, without a workspace, authorized once for all
workspaces it should reach. The repository's `CLAUDE.md` or `AGENTS.md` names the workspace.

## Sign in with OAuth

The client opens the browser, you sign in to Leeroy and either create a new access (name, optional
identity, workspaces with claims and areas) or reconnect an existing one, which keeps its grants and
signs out the client connected before. The access then appears under **Account → API tokens**.
Access tokens last an hour and the client renews them itself; the authorization ends after 90 days
without use, or when you revoke it.

**Claude Code**

```sh
claude mcp add --transport http --scope user leeroy https://leeroy.example.com/api/v1/mcp
claude mcp login leeroy   # or /mcp inside a session; --no-browser over SSH
```

**Codex CLI** (`codex mcp add` starts the sign-in)

```sh
codex mcp add leeroy --url https://leeroy.example.com/api/v1/mcp
codex mcp login leeroy    # to sign in again
```

**claude.ai and Claude Desktop:** add a custom connector with the address. The instance must be
reachable from the internet over HTTPS, since Anthropic's servers make the requests.

Clients store a sign-in per server entry: a second entry, for example one fixed to a workspace,
is authorized separately.

A reverse proxy must pass `/.well-known/` on to Leeroy, and should be listed in `TRUSTED_PROXIES`
so that the limits on registration (20 per hour) and token requests (300 per minute) count per
client address.

## Use a token

For clients without OAuth, or unattended setups that shouldn't involve a browser.

The address is `https://<your Leeroy>/api/v1/mcp`, the transport is Streamable HTTP, and the token
goes into an `Authorization: Bearer lrt_…` header. Keep the token out of files that are committed:
use an environment variable or your client's secret prompt where it offers one.

**Claude Code**

```sh
claude mcp add --transport http leeroy https://leeroy.example.com/api/v1/mcp \
  --header "Authorization: Bearer $LEEROY_TOKEN"
```

**Codex CLI** (`~/.codex/config.toml`; the token is read from the environment variable)

```toml
[mcp_servers.leeroy]
url = "https://leeroy.example.com/api/v1/mcp"
bearer_token_env_var = "LEEROY_TOKEN"
```

**VS Code (GitHub Copilot)** (`.vscode/mcp.json`; VS Code asks for the token once)

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "leeroy-token",
      "description": "Leeroy API token",
      "password": true
    }
  ],
  "servers": {
    "leeroy": {
      "type": "http",
      "url": "https://leeroy.example.com/api/v1/mcp",
      "headers": { "Authorization": "Bearer ${input:leeroy-token}" }
    }
  }
}
```

**Cursor** (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "leeroy": {
      "url": "https://leeroy.example.com/api/v1/mcp",
      "headers": { "Authorization": "Bearer ${env:LEEROY_TOKEN}" }
    }
  }
}
```

**Any other client:** Streamable HTTP, URL as above, header `Authorization: Bearer <token>`.
Requests are `POST`ed JSON-RPC and answered as JSON. The server is **stateless**: no session id,
no event stream; `GET` (and anything but `POST`) answers 405. A missing, invalid, revoked or
expired token answers 401; its `WWW-Authenticate: Bearer` names the OAuth metadata. A request with an `Origin` header other
than the app's own is refused (403): browsers can't use the endpoint from a foreign page.

## Workspaces

One token, and so one MCP server entry, can reach several workspaces
([ADR 0117](../adr/0117-account-tokens-with-grants.md)). `list_workspaces` names them with what the
token may do in each. Every other tool takes `workspace` (name or id). With one grant it may be
left out; with several, leaving it out is an error that lists them: the server never guesses, since
identifiers like `HL-42` are only unique within a workspace. Say in the repository's `CLAUDE.md` or
`AGENTS.md` which workspace its work belongs to.

A connection can also be fixed to one workspace by its address,
`https://<your Leeroy>/api/v1/mcp/<workspace id>` (the id is in the app's address bar). It can't
reach any other; without a grant for that workspace it answers 404.

## Handing work over

To tell an agent's words from yours, give its access an identity (**Account → API tokens →
Identity**, for example "Claude"): its comments then read "Claude · über Pascal"
([ADR 0118](../adr/0118-token-identities.md)). Handing work over needs nothing else:

1. The agent asks its question in a comment and assigns the work item to the member.
2. The member answers and removes the assignment.
3. Agents only pick up unassigned work items.

Put this into the repository's `CLAUDE.md` or `AGENTS.md` so agents follow it.

## Tools

| Tool                | Does                                                                                                                                                                                                                                                                                                         | Claim (of its route) |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- |
| `list_workspaces`   | The workspaces the connection reaches: name, id, role, claims, areas                                                                                                                                                                                                                                         | none                 |
| `list_structure`    | Areas (key, sub-areas, allowed types) and projects; archived ones with `includeArchived`                                                                                                                                                                                                                     | `structure:read`     |
| `list_milestones`   | Milestones with their progress, optionally of one area; archived ones with `includeArchived`                                                                                                                                                                                                                 | `structure:read`     |
| `create_milestone`  | A milestone on an area or sub-area (fixed afterwards)                                                                                                                                                                                                                                                        | `structure:write`    |
| `update_milestone`  | Name, description, status and dates of a milestone; no archiving or deleting                                                                                                                                                                                                                                 | `structure:write`    |
| `list_types`        | Types with their statuses, status groups and weight scales                                                                                                                                                                                                                                                   | `config:read`        |
| `find_work_items`   | Filter (archived work items are hidden; `archived: true` lists only them) by text, area, sub-area, project, milestone, type, status, status group, assignee, priority, weight, label, blocked, blocking, parent, due dates, saved view; `limit` (50, max 200) and `offset`, result has `total` and `hasMore` | `work_items:read`    |
| `get_work_item`     | One work item in full: description, parent, children, relations, `blocked`, `blocking`                                                                                                                                                                                                                       | `work_items:read`    |
| `create_work_item`  | Create one in an area (default type and first status unless given); answers with the compact item                                                                                                                                                                                                            | `work_items:write`   |
| `update_work_item`  | Change fields; `null` removes an optional value; `addLabels` / `removeLabels`; `parent`; `area` moves; answers with the compact item                                                                                                                                                                         | `work_items:write`   |
| `set_relation`      | `blocks`, `blocked_by`, `relates_to`, `duplicate_of` or `duplicated_by` between two work items (replaces)                                                                                                                                                                                                    | `work_items:write`   |
| `remove_relation`   | Remove the relation between two work items                                                                                                                                                                                                                                                                   | `work_items:write`   |
| `archive_work_item` | Archive a completed or cancelled work item: hidden from lists and counts, read-only until restored (reversible); answers with the compact item                                                                                                                                                               | `work_items:write`   |
| `restore_work_item` | Restore an archived work item                                                                                                                                                                                                                                                                                | `work_items:write`   |
| `delete_work_item`  | Delete a work item for good (no undo): children lose their parent, relations disappear; answers with what was deleted and the children that were detached                                                                                                                                                    | `work_items:delete`  |
| `list_labels`       | The workspace's labels (name, id, colour, number of work items)                                                                                                                                                                                                                                              | `work_items:read`    |
| `create_label`      | Create a label (whole workspace required, name and optional colour); an existing name (case-insensitive) is an error naming it                                                                                                                                                                               | `work_items:write`   |
| `list_comments`     | The comments of a work item, oldest first: id, author (with "via API token …" or the system marker), `createdAt`, `editedAt`, Markdown body (system comments: message key and parameters)                                                                                                                    | `work_items:read`    |
| `add_comment`       | Comment on a work item (Markdown, [mentions](api.md) as `[@Name](mention:<id>)`), as the token's member, shown "via API token …"; answers with the created comment                                                                                                                                           | `work_items:write`   |
| `get_activity`      | The history of a work item, changes and comments mixed: who, when, what ("status: Backlog → Ready"); newest `limit` entries (50, max 200) oldest first, `nextBefore` goes into `before` for older ones                                                                                                       | `work_items:read`    |
| `list_members`      | The workspace's members: name, id (user id, the one `assignee` and mentions take) and role; no e-mail addresses                                                                                                                                                                                              | `work_items:read`    |

Deleting, renaming or recolouring labels, **editing and deleting comments** (not for now: do it in the app), and changing areas, sub-areas, projects, types or views, are not offered. There are no
resources or prompts, only tools.

**Deleting work items.** `delete_work_item` (`item`: identifier or id) removes a work item for
good, like the delete in the app: its children lose their parent, its relations disappear, and the
change is recorded in the activity of the work items left. The tool says in its description to
archive (`archive_work_item`) or set a cancelled status with `update_work_item` for work that was
decided against and to delete only what was created by mistake. It needs the `work_items:delete` claim (and an owner or editor role) on top of
`work_items:read`, because the item is read first to answer what was deleted: a token without both
doesn't see the tool. A token limited to areas deletes only in its areas; elsewhere the answer is
`not_found`, as is a second delete. The tool is marked `destructiveHint` in `tools/list`, so clients
can ask before running it. An archived area or children outside scope prevent deletion (409).
Changing or clearing a parent requires the current parent in scope (404). Area tokens can
use `addLabels` and `removeLabels` with existing labels on visible items.

**What answers contain.** `find_work_items`, `create_work_item` and `update_work_item` return the
compact item (identifier, title, type, status, area, sub-area, project, milestone, priority, assignee, weight,
dates, labels, `blocked`, `blocking`), never the description; the write tools add a `note` saying so.
`weight` is `{ id, name, scale: { id, name } }` (`name` is the step's label) or `null` if the type
has no scale or none is set; without `config:read` it is just `{ id }`. `get_work_item` is the way
to read an item in full (description, parent, children, relations).
`set_relation` returns the item's relations; `remove_relation` returns `{ removed: true }`.

**Comments and activity.** An agent comments as the member who owns the token; the app shows the
comment "via API token <name>", and so it is in `list_comments` and `get_activity`. System comments
(intake, AI) are listed with their message key and parameters but never created through MCP. For a
token limited to areas, a work item outside them is `not_found` for all three tools, and
`get_activity` leaves out the identifier and title of related work items outside the scope. A
description change shows only that it changed, not the text (`get_work_item` has it).

**Names and ids.** Work items are named by identifier (`HL-42`) or id, areas by key or id. A former
identifier (before a move or key change) still works; texts come back as written. Type,
status, project, milestone, sub-area, label and assignee by name (case-insensitive) or id. An unknown or
ambiguous value is an error that lists the allowed values. In filters a name matches every object
of that name (`status: "Done"` is the Done status of every type, `weight: "Medium"` that step of
every weight scale; `weight: "none"` finds work items without weight); in changes it is resolved in
context (the status within the work item's type, the sub-area within its area). A label that
doesn't exist is an error, never created. Names are read with the token itself, so they never
reveal anything outside its scope. A token without the claim for a lookup gets that claim's error;
use ids then. Resolving type, status and weight names needs `config:read`, which a token limited
to areas may have too: it then sees only the types its areas allow.

**Which tools a token sees.** `tools/list` shows only the tools whose routes the token's claims
open, to keep the model from trying what is refused. That is a convenience: every call is
authorized by the REST route behind it, whether the tool is listed or not.

**Errors** come back as a tool result with `isError` and a message: `missing_claim` names the claim,
`scope_too_narrow` says a token for the whole workspace is needed, `not_found` reads "not found or
outside the token's scope" (never which of the two), validation errors list the fields,
`attribute_forbidden` and `missing_required` name the type and all attributes of the call (`type
"Feature" does not allow: dueDate, weight (it allows: …)`; the attribute names are the REST ones,
so `labels` also covers `addLabels`/`removeLabels`), and `rate_limited` says how long to wait. Internal failures are JSON-RPC errors without details.

## Limits

Every tool call is a few requests to the REST API inside the server (looking names up, then the
change), and each one counts against the token's **600 requests per minute**, like any API
request. A search by names costs more than one by ids; if an assistant is told to wait, it should.
Tool descriptions and messages are in English, for the model; the app's own texts are not affected.

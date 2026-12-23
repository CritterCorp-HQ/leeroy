# GitHub connection

Issues of GitHub repositories become work items and stay linked. Decisions:
[ADR 0112](../adr/0112-github-connection.md). Terms: [GLOSSARY.md](../../GLOSSARY.md).

## Setup

Under **Manage → GitHub** an owner adds

1. an **access**: a name and a [fine-grained personal access
token](https://github.com/settings/personal-access-tokens) with the repository permission
   **Issues: read and write** (GitHub adds "Metadata: read"). A token covers one account or
   organization; a workspace has several accesses if it needs them. The token is stored sealed
   and never shown again.
2. a **repository connection**: access, repository (`owner/name` or its address), area
   (optionally a sub-area), type, the status new issues start in, and where work items go whose
   issue is closed as completed, and as not planned or duplicate. A repository is connected
   once per workspace; several repositories may feed one area. Repository and target are fixed:
   for another one, delete the connection and add a new one.

Editors and viewers see the connections read-only; accesses are for owners. Everything is
session-only: API tokens and the MCP server can't manage any of it.

## Sync

Every five minutes, and on **Sync now**. Each connection shows its last successful sync and its
last error. Leeroy keeps trying; when GitHub names a waiting time (rate limit), the access waits.
A rejected token shows owners a notice on the GitHub page and in the navigation. No e-mails.

A connection pauses when it is switched to paused, or its area or sub-area is archived; resuming
catches up.

## What comes in

- **All issues, never pull requests**, and nothing written by bot accounts. Connecting imports
  the open issues; closed ones are not imported (one opened after connecting is, even when it was
  closed again before the next sync).
- **Title and description are copied once** and then belong to Leeroy. A later edit on GitHub
  adds a system comment with a link and changes nothing. Texts longer than Leeroy's limits are cut
  and link to the original. GitHub labels are ignored.
- **Images become links**: an embedded one would reveal the reader's IP address to whoever hosts
  it.
- The activity shows **GitHub** as the actor.

## AI evaluation

Each connection can use the [AI connection](ai.md) like an intake does
([AI evaluation](intake.md#ai-evaluation)): classify new work items (sub-area, labels, priority,
weight, dates) and look for duplicates, which are **marked** or **mentioned**. There is no `skip`:
every issue gets its own work item. The evaluation is a job of its own (`github.evaluate`) after the
import, so a slow AI delays no sync; it fills only empty fields. It sees the work item's title and
text, **never the issue author's login**. If it fails twice, the work item stays as imported, with a
system comment.

## Comments

Comments flow **GitHub → Leeroy only**, with the GitHub author and a link to the original, and
with the time they were written. Existing comments of imported issues come along; bot comments
don't. Later edits and deletions are not followed, a comment deleted in Leeroy stays deleted.
Replies are written on GitHub.

## Closing and reopening

| On one side                                  | On the other                                                                  |
| -------------------------------------------- | ----------------------------------------------------------------------------- |
| Work item to a `completed` status            | Issue closed as "completed"                                                   |
| Work item to a `cancelled` status            | Issue closed as "not planned"                                                 |
| Work item reopened                           | Issue reopened                                                                |
| Issue closed as "completed"                  | Work item to the connection's status for that, unless it is completed already |
| Issue closed as "not planned" or "duplicate" | Work item to the connection's status for that, unless it is cancelled already |
| Issue reopened                               | Work item to the start status, unless it is open already                      |

Opening and closing is **the only thing ever written to GitHub**; no comment is posted. If both
sides changed since the last sync, **Leeroy wins**. A change the sync made is recorded as known on
both sides, so it never travels back (`reconcileIssueState` in `packages/core`).

## Origin

The work item shows `GitHub: owner/name#12 by @login` with a link and the issue's state. Only the
login is stored. The API returns it read-only as `github` on one work item (`repository`,
`number`, `url`, `authorLogin`, `state`, `gone`), and `githubRepoId` in lists. Filters and saved
views take `fromGithub` and `githubRepoIds` (GitHub's repository ids; `null`: of none).

## Edge cases

| Case                                   | What happens                                                                                                      |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Issue deleted or transferred           | The work item stays, gets a system comment and is no longer synced.                                               |
| Transferred into a connected repo      | It becomes a new work item there.                                                                                 |
| Work item deleted                      | The issue stays untouched and is not imported again.                                                              |
| Work item moved or type changed        | The link belongs to the work item and stays.                                                                      |
| Work item archived                     | Reopening the issue restores it in the start status. Comments on an issue that stays closed arrive once restored. |
| Type changed                           | Without the configured status in the type: the first status of the group; reopening uses the type's default.      |
| Connection paused, area archived       | Both directions stop; resuming catches up.                                                                        |
| Connection deleted                     | Work items and links stay. Connecting the repository again finds them instead of importing twice.                 |
| Repository renamed                     | Followed: the connection knows the repository by GitHub's id.                                                     |
| Type or status of a connection deleted | The connection moves along, like an intake.                                                                       |

A closed issue's deletion is noticed with some delay: closed, linked issues are checked a few
per run.

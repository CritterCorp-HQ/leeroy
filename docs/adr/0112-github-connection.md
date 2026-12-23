# 0112 — GitHub connection: a lasting link, polled, with a personal access token

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

Bug reports arrive as issues on GitHub while the work is planned in Leeroy (LR-50). Copying and
closing by hand on both sides doesn't last. The connector has to work for every self-hoster,
behind any network, and must not surprise people on either side.

## Decision

- **Its own concept, the repository connection**, not an intake kind: an intake accepts something
  once, a connection keeps a link for as long as the work item and the issue exist. It reuses the
  intake's AI evaluation.
- **Polling only**, every five minutes, plus "Sync now". No public endpoint is needed and a
  downtime is caught up. A webhook may later accelerate it, not replace it.
- **Fine-grained personal access tokens** ("Issues: read and write"), sealed with `APP_SECRET`
  and write-only like the AI key (ADR 0109), several named ones per workspace. A GitHub App would
  have to be registered by every installation.
- **The link is independent of the connection.** `github_issues` holds one row per issue ever
  imported (`workspace`, repository id, number), pointing to its work item. It makes the import
  exactly-once (the row is inserted in the transaction that creates the work item), lets a
  reconnected repository find its work items again, and keeps the issue of a deleted work item
  from coming back. The repository is identified by GitHub's id, which survives renames.
- **Recurring work** (ADR 0107 had none): the job worker calls registered schedulers before each
  round; the GitHub scheduler enqueues one `github.sync` job per due connection
  (`next_sync_at`), never a second while one is waiting or running. A sync doesn't retry by
  itself, the next one is the retry.
- **Title and description are copied once** and then belong to Leeroy; comments only flow to
  Leeroy; images arrive as links.
- **Owners manage it, sessions only**: no token claim and no MCP tool.

## Consequences

- Changes arrive within five minutes, not at once.
- Leeroy acts on GitHub under the name of the token's owner.
- Every sync lists all open issues, which is how deletions and transfers of open issues are
  noticed; a repository with thousands of open issues costs a request per hundred. Closed,
  linked issues are checked a few per run.
- A public Leeroy instance could one day make parts of this unnecessary.

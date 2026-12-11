# 0105 — One filter model, evaluated on the server; saved views store it as JSON

- **Status:** Accepted
- **Date:** 2026-12-08

## Context

Work needs to be seen across areas and by state: everything due this week, open issues of one
area, a board of the homelab (R6 in the [vision](../vision.md), LR-15). The same filter is needed in
three places: the app's lists and boards, the API (and MCP) for other software, and public views
without sign-in (LR-22), which must never show more than their filter allows. Saved views store
filters for later, so whatever shape they get has to stay readable after upgrades.

Plane filters by every attribute, ORs the values of one attribute and ANDs attributes, and
supports relative dates; its views are personal or shared.

## Decision

- **One filter model in `packages/core`** (`views.ts`): a plain JSON object with one optional key
  per attribute (lists of ids or values, `null` for "none", `"me"` for the member looking,
  booleans for blocked/blocking/parent/children, presets or ranges for dates). `parseFilter`
  validates it strictly; `matchesFilter` evaluates it as a pure function.
- **Evaluated on the server, in memory:** `GET /work-items?filter=` (or `?viewId=`) loads the
  work items of the workspace in the caller's scope, derives blocked/blocking/children from the
  relation graph (already loaded for every list), and applies `matchesFilter`. A workspace is small
  enough for this (the relation graph is loaded whole anyway), and keeps the rules in one tested
  place instead of a second SQL translation. The web groups, sorts and nests with core functions.
- **Saved views store `filter` and `display` as `jsonb`**, shared by the workspace, managed by
  owners and editors. The shape only grows: new attributes are optional keys; removing or
  renaming one needs a data migration. Ids are checked against the workspace when saved; ids
  deleted later simply match nothing (no cleanup on delete).
- **Relative dates resolve against today in the server's time zone** (`TZ`), weeks starting on
  Monday.
- **Board drag and drop uses dnd-kit** as [ADR 0008](0008-web-stack.md) says, with Budget
  Budget's `dnd.tsx` (sensors, localized announcements, drag handle).

## Consequences

- The API and public views get the same filter for free; public views (LR-22) add only the field
  selection on top, and their tests can rely on `matchesFilter`'s tests.
- Filtering cost grows with the workspace, not the result; if workspaces get large, the filter can
  be translated to SQL behind the same model without changing stored views or the API.
- Views are shared only; personal views (Plane has both) would need an owner column and rules
  who sees what.
- Filters live in the URL too, so a filtered list can be bookmarked or sent without saving it.

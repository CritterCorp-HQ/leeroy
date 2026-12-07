# 0100 — Workspaces stay shared; the UI calls them "Arbeitsbereich"

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

The template's workspace is the boundary of all data ([ADR 0027](0027-workspace-as-isolation-boundary.md))
and comes with members, roles and invitations. Leeroy is used by one person at first, but work in
a household is shared: someone else may be assigned a work item, or look at what is planned. The
template offers a single-person mode (a workspace is created on first sign-in, the switcher is
hidden) for apps where nobody ever shares.

## Decision

- **No single-person mode.** The workspace switcher, members, roles and invitations stay visible,
  as in the other apps on the platform. A person who uses Leeroy alone simply has one workspace.
- In the UI a workspace keeps the template's word: **Arbeitsbereich** (German) / **Workspace**
  (English). Code, tables and routes use `workspace`.
- Everything in [ADR 0102](0102-work-item-model.md) — areas, sub-areas, projects, types, scales —
  lives inside one workspace. Nothing is shared between workspaces.

## Consequences

- Assigning work items to other people works from the start: they are members of the workspace.
- "Arbeitsbereich" and "Bereich" (the German name of an area) are close. If that confuses in the
  UI, one of the two gets another German name; code is not affected
  ([GLOSSARY.md](../../GLOSSARY.md)).

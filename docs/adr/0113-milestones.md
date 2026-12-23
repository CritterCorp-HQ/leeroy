# 0113 — Milestones within an area

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

There was no good way to collect everything that has to be finished for a goal inside one area,
like the release "Budget Budget 1.1". A project ([ADR 0102](0102-work-item-model.md)) spans areas
and is too big for that; a label shows no progress. Sprints and cycles stay a non-goal
([vision](../vision.md#non-goals-for-now)).

## Decision

A **milestone** groups work items towards a goal and shows their progress. It is defined by its
content, not by a recurring period. It supplements ADR 0102.

- **Scope:** a milestone belongs to exactly one area or one sub-area, fixed on creation. An area
  milestone takes work items of the area and all its sub-areas, a sub-area milestone only those of
  its sub-area. The server rejects anything else, and leaving the scope clears the milestone.
- **At most one per work item**, independent of the project: a work item can have both, and a
  milestone does not belong to a project.
- **No inheritance** between parent and child work items.
- **Name** unique within the whole area (sub-areas and archived milestones included).
- **Status:** the six project statuses, set by hand, never changed automatically.
- **Progress:** by number of work items, cancelled ones left out. Unlike projects, archived
  completed work items keep counting, so archiving finished work does not shrink the progress.
- **Sub-area deleted:** its milestones become milestones of the area (`ON DELETE SET NULL`).
  **Area deleted:** its milestones go with it.
- **Claims** ([ADR 0103](0103-api-tokens-and-mcp.md)): `structure:read` / `structure:write` for
  milestones, `work_items:write` for assigning. A token limited to areas can do this within its
  areas, because a milestone never reaches beyond one.

Because of the scope rule, a milestone name is unambiguous within its area, so quick entry (`%`)
and the MCP server can name milestones.

## Consequences

- Release-like goals have a progress view without inventing areas, projects or labels for them.
- Every path that changes a work item's area or sub-area has to keep the scope rule.
- Deviations from Plane, where modules and cycles fill this role, are listed in
  [ADR 0101](0101-plane-as-reference-product.md).

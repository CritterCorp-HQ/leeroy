# 0101 — Plane as the reference product

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

Many small domain questions will come up while building Leeroy: which priorities exist, how
statuses are grouped, what a board groups by, how intake triage works, what a public view shows.
Deciding each one from scratch is slow, and the result is often worse than what an established
product already learned. Leeroy replaces [Plane](https://plane.so), which is in use today and has
the closest model of all the tools that were compared ([vision](../vision.md#the-problem)).

## Decision

For open domain questions, Leeroy behaves like **Plane** unless a decision says otherwise.

Deviations are recorded where they are decided (ADR, issue or pull request), with the reason.
Known deviations so far:

- **Areas instead of Plane projects.** What Plane calls a project is an **area** in Leeroy, and
  Plane's modules are **sub-areas** of exactly one area. A Leeroy **project** is something Plane
  doesn't have: a goal that groups work items from several areas
  ([ADR 0102](0102-work-item-model.md)).
- **Types own their statuses and weight scale.** In Plane, states and estimates belong to a
  project; in Leeroy they belong to a work item type, so a task and an issue in the same area can
  move through different statuses ([ADR 0102](0102-work-item-model.md)).
- **A work item is in at most one sub-area and has at most one assignee**; Plane allows several
  modules and assignees.
- **Sub-areas have no status, dates or lead** (Plane's modules do): they are lasting parts of an
  area; time-boxed goals are projects.
- **Projects have Plane's module status but no lead, members, key or cover image**, and can be
  archived at any time, in any status (Plane only archives completed or cancelled modules). A
  project only groups work items; progress is counted by work items and never changes the status.
- **Milestones** ([ADR 0113](0113-milestones.md)) have no Plane counterpart: a goal inside one
  area or sub-area (Plane's cycles are time boxes, its modules are our sub-areas).
- **Work items have no archive** (Plane archives and auto-archives): completed and cancelled serve
  that purpose. Archiving exists for areas and sub-areas.
- **Status sets per type, English starter names:** the starter types are ordinary types, renamable
  and editable; their names are English only because that is what they are created with.
- **Deleting a status moves its work items** to a status of the same type chosen in the dialog
  (Plane blocks the deletion while work items use it). **Deleting a type converts its work
  items** to another type (status by group, forbidden attributes cleared); both also reach work
  items in archived areas.
- **No date relations** (starts before, finishes before): there is no timeline.
- **No cycles, pages, analytics or time tracking** ([vision](../vision.md#non-goals-for-now)).
- **MCP is built in**, with the same tokens as the API ([ADR 0103](0103-api-tokens-and-mcp.md)).

## Consequences

- Open questions have a default answer, and the reason for a deviation is written down.
- Someone coming from Plane finds familiar behaviour, which also makes an import from Plane
  (wishlist) straightforward.
- Plane changes over time; its behaviour is a starting point, not a specification to follow into
  every update.

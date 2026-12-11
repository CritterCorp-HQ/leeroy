# 0102 — The work item model: areas, sub-areas, projects, types

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

Work items are the basic element of Leeroy (R1–R5 in the [vision](../vision.md)). They need
structure on three levels that don't nest into one tree:

- What the work is about: the online servers, the homelab, home automation, the house.
- A part of that: in the homelab, backup, monitoring, Paperless, the rack.
- A goal that needs work in several of those: introducing a family planner touches the house, home
  automation and the homelab.

Work items also differ in kind. A task can be finished; an issue ("the front garden light didn't
turn on") is a problem to look into before anyone knows what the task is; an epic groups several
tasks of a larger software change. Each kind wants its own statuses, its own way of estimating
and sometimes its own fields. This model is the base of every table, route and screen that
follows, so its shape is decided here; details are settled when each part is built.

The names below are the code's terms ([GLOSSARY.md](../../GLOSSARY.md)). UI names may change.

## Decision

**Structure** (all inside one workspace, [ADR 0100](0100-shared-workspaces.md)):

- An **area** (UI: "Bereich") is what work is about. **Every work item belongs to exactly one
  area.**
- A **sub-area** (UI: "Unterbereich"; Plane's module) belongs to exactly one area. A work item is
  in at most one sub-area, and only in one of its own area.
- A **project** (UI: "Projekt") is a goal that groups work items from any areas of the workspace.
  A work item is in at most one project. Areas and projects are independent: a project has no area.

**Types:**

- A **work item type** (Aufgabe/task, Issue, Epic, …) is defined per workspace. Each **area chooses
  the types it allows**; a work item's type must be allowed in its area.
- A type has its own **status set**. Every status belongs to one of Plane's **status groups**
  (backlog, unstarted, started, completed, cancelled), so lists, filters and the API can ask "open
  or done?" across types without knowing each status.
- A type has a **weight scale** (or none). An area may set a different scale for a type it allows,
  so a task can be weighed in T-shirt sizes in the house and in Fibonacci points in software.
- A type decides for each optional attribute (assignee, dates, priority, weight, …) whether it is
  **required, allowed or forbidden**. Attribute groups beyond the standard ones are added when a
  type needs them, not up front.

**Weight scales** are defined per workspace: an ordered list of steps, each with a label and an
optional number (S/M/L; XS–XXL; 1, 2, 3, 5, 8, 13; hours). Numbers allow sums, labels are shown.

**Standard attributes** follow Plane: title, description (Markdown), status, assignee (one member of
the workspace; Plane allows several), start date, due date, priority (urgent, high, medium, low, none), labels (per
workspace), weight.

**Relations** between work items of the same workspace, in any areas:

- **parent/child**: a tree, one parent per work item, no cycles;
- **blocks/blocked by**: directed; a cycle is rejected;
- **relates to**: symmetric;
- **duplicate of/duplicated by**: directed; a cycle is rejected (amended by LR-18).

Between two work items there is at most one relation of the kinds blocks, relates to and
duplicate of; setting another kind replaces it. Details:
[domain/work-items.md](../domain/work-items.md#relations).

**Starter data:** a new workspace gets the types task, issue and epic with Plane-like status sets
and a small/medium/large scale, so it works before anyone configures it (vision principle 6).

## Consequences

- One structure covers both "what is going on in the homelab" (area, sub-area) and "how far is the
  family planner" (project) without forcing one into the other.
- A work item can't exist without an area. Software work (like a Budget Budget feature) needs an
  area of its own, e.g. "Software", and the app is then a sub-area or a project.
- Because statuses belong to types, moving a work item to another type maps its status by group;
  boards across types group by status group, or by status within one type.
- Changing a type's rules after work items exist (an attribute becomes required, a status is
  removed) needs a migration path in the UI for the existing items; that is designed with the type
  configuration.
- Configurable types are the most complex part of the domain. Starting with the three default
  types and adding configurability step by step keeps that complexity visible.

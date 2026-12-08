# Structure: areas and sub-areas

Every work item belongs to exactly one **area**, optionally to one of its **sub-areas**
([ADR 0102](../adr/0102-work-item-model.md), terms in [GLOSSARY.md](../../GLOSSARY.md)). Projects
that span areas come later. Unless noted, behaviour is Plane's ([ADR 0101](../adr/0101-plane-as-reference-product.md)).

## Area

| Field       | Rules                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------- |
| name        | required, ≤ 80 characters, unique per workspace (case-insensitive, trimmed), archived included |
| key         | required, 2–5 uppercase letters or digits starting with a letter, unique per workspace         |
| description | optional Markdown, ≤ 10,000 characters                                                         |
| emoji       | optional, exactly one emoji grapheme (checked by the server)                                   |
| color       | optional, one of the 12 Mantine colors (`COLOR_NAMES`); none shows as gray                     |

The **key** prefixes work item identifiers (`HL-42`). It can be changed: identifiers follow, the old
key is free at once, and the dialog says so. URLs use ids, so no link breaks. The form suggests a
key from the name (`suggestAreaKey`). Names and keys that are taken answer **409** (`name_taken`,
`key_taken`) with a readable message.

The navigation and pickers show the emoji, otherwise a dot in the area color; the area page and
work item identifiers show the key as a badge in the area color.

## Sub-area

Name (≤ 80, unique within its area, archived included) and a Markdown description. No status,
dates or lead: sub-areas are lasting parts of an area; time-boxed goals are projects. A sub-area
cannot move to another area.

## Archive and delete

- **Archived area:** not in the navigation, no new work items, its work items are read-only,
  its sub-areas can't be created or edited. Its page stays readable (banner, "restore"); the
  archive section of the management page lists it. Key and name stay reserved. Restoring leaves
  its sub-areas' own archive state as it was.
- **Archived sub-area:** not in the navigation and not offered when assigning; work items that
  already have it keep it (marked as archived).
- **Delete area:** permanent, takes sub-areas and all work items (cascade). Owners only, confirmed
  by typing the name; the dialog shows the number of work items. No trash.
- **Delete sub-area:** its work items stay in the area, their sub-area is cleared
  (`ON DELETE SET NULL`).

## Roles

Owners and editors create, edit, archive, restore and delete sub-areas; only owners delete an area;
viewers read (the archive included). Ordering is personal, so every member can order.

## Personal order

Every member orders the areas, and the sub-areas within an area, for themselves (drag & drop in
the sidebar). Stored in `area_orders` / `sub_area_orders`; without rows a member sees creation
order, and new entries come after ordered ones (`mergeOrder` in `packages/core`). Rows go with the
member.

## API

Session only; tokens come with the API issue. All under `/api/workspaces/:workspaceId`.

| Route                                                  | Purpose                                                |
| ------------------------------------------------------ | ------------------------------------------------------ |
| `GET/POST /areas` (`?archived=true`)                   | list (with sub-areas and work item counts) / create    |
| `GET/PATCH/DELETE /areas/:areaId`                      | one area; archive and restore via `PATCH { archived }` |
| `GET/POST /areas/:areaId/sub-areas`                    | list / create                                          |
| `PATCH/DELETE /areas/:areaId/sub-areas/:subAreaId`     | edit, archive / delete                                 |
| `PUT /area-order`, `PUT /areas/:areaId/sub-area-order` | `{ ids }` in the caller's order                        |

Claim names for tokens (ADR 0103): `structure:read`, `structure:write`.

## Screens

The sidebar section "Areas" (areas expandable to sub-areas, "+" for owners and editors, empty
state), the area and sub-area pages, and "Manage → Areas". Descriptions are rendered by
`structure/markdown.tsx` (`react-markdown` + `remark-gfm`, **no raw HTML**), which work items and
later public views reuse. The emoji picker is `frimousse`; it loads its emoji data from a CDN the
first time it opens.

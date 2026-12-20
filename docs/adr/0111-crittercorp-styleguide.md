# 0111 — Leeroy follows the CritterCorp styleguide

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

[ADR 0104](0104-primary-color-blue.md) assigned Leeroy a primary colour locally.
The [CritterCorp styleguide](https://styleguide.crittercorp.app) now assigns each app
an accent and publishes shared Mantine components, colours and typography.

## Decision

Pin `@crittercorp/brand` exactly, initially at 1.0.1. Load its fonts and styles after
Mantine and use `themeFor("leeroy")` with `cssVariablesResolver` in production and tests.
Ink is primary on paper (#FEF6EA). Leeroy yellow (#FDDB02) highlights selections and
appears behind the cast head on icons (see [provenance](../../apps/web/public/icons.md)).
Inter and Inter Tight ship locally. Force light in the provider and HTML because the
suite defines only this palette.

Use success, warning, danger and info for feedback. Pair status colours with ink icons
and words. Keep error text in ink and use danger for destructive confirmations.
QR codes retain pure white for scanner contrast.

Clarity beats style in dense views. Keep the 14 px Select chevron
matching adjacent inline pickers. Merge density overrides into the brand theme and keep layout in local CSS modules.

- Subtle and transparent ActionIcons and CloseButtons lose the ink ring so repeated
  actions stay quiet. Keep accent hover and keyboard focus.
- Use `variant="quiet"` on TextInput, Textarea, Select or MultiSelect. For custom inline
  triggers use `quietBorder` from theme.ts and the quiet class from theme.module.css. Use a 1 px gray.4 rule and return to ink on focus. Leave forms alone.
- Use `<Badge variant="compact">` or `<LabelBadge compact>` for a 1 px neutral border
  without changing data fills. Remove the extra frame on empty row avatars.
- Use borderless subtle Buttons for secondary actions such as description toggles.
  Explicit status colours retain their frames. Use the accent with ink for active
  NavLinks and gray.1 for hover, so moving the pointer cannot mimic selection.
- Give Tables gray.4 row rules inside the page or card frame. Keep the brand’s
  tabular figures. Stack intake records with their field labels on phones.
- Use neutral dividers and hover inside framed groups, tabular figures and plain
  weights and dates. Limit tabular figures to numeric cells and identifier suffixes
  because Inter also widens hyphens in prose. Flag overdue dates and dates due today or tomorrow with icons.
  Match toolbar strokes to fields, retaining the yellow selection on the layout switch.
  On phones allow 40 px controls and reflow archive rows to keep restore in reach.

Area, label, type, status, status group, priority, project status and avatar colours
encode data. Preserve their hues, using pale fills with ink text where the shared
variant resolver would otherwise replace them with the app accent.

Colour never carries meaning alone: a status shows its group as a shape (dashed circle,
circle, half circle, check, x; `StatusIcon`) in the status' data colour, and progress bars
mirror those shapes (dashed hatch, outline, half filled, solid) with gaps between segments.
Sub-area and weight in rows carry an icon and an accessible name; unassigned avatar
placeholders have no ring anywhere.

## Consequences

System dark mode no longer changes the app. Review package bumps on desktop and phone,
especially small headings, bordered badges and inline controls in the work item list.
Keep shared theme changes upstream.

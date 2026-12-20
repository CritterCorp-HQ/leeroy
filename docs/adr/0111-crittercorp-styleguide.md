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
matching adjacent inline pickers. Load a small density stylesheet with the theme.

- Subtle and transparent ActionIcons and CloseButtons lose the ink ring so repeated
  actions stay quiet. Keep accent hover and keyboard focus.
- Put `className="quiet"` on a TextInput, Select, MultiSelect or button used as an
  inline field. Use a 1 px gray.4 rule and return to ink on focus. Leave forms alone.
- Wrap metadata badges in `className="compact-meta"` for a 1 px neutral border
  without changing data fills. Remove the extra frame on empty row avatars.
- Use neutral dividers and hover inside framed groups, tabular figures and plain
  weights and dates. Flag overdue dates and dates due today or tomorrow with icons.
  Match toolbar strokes to fields, retaining the yellow selection on the layout switch.
  On phones allow 40 px controls and reflow archive rows to keep restore in reach.

Area, label, type, status, status group, priority, project status and avatar colours
encode data. Preserve their hues, using pale fills with ink text where the shared
variant resolver would otherwise replace them with the app accent.

## Consequences

System dark mode no longer changes the app. Review package bumps on desktop and phone,
especially small headings, bordered badges and inline controls in the work item list.
Keep shared theme changes upstream.

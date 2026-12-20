# 0104 — Blue is the primary color of Leeroy; colors are fixed across the software suite

- **Status:** Superseded by [ADR 0111](0111-crittercorp-styleguide.md)
- **Date:** 2026-12-07

## Context

Leeroy is one app of a software suite that shares one platform. To tell the apps apart at a glance
(browser tabs, screenshots, several instances side by side), each app needs a recognisable
identity. Budget Budget is green, CATS is yellow.

## Decision

- **Every app of the suite has its own primary color, and the assignment is fixed across the whole
  suite.** The color is part of the app's identity, not a per-instance or per-user setting.
- **The primary color of Leeroy is blue.** It is set once as `primaryColor: "blue"` in the Mantine
  theme (`apps/web/src/theme.ts`); components use the primary color and never hard-code it.
- The logo (a chicken knight on a blue disc) and favicon use the same blue (Mantine `blue.6`, `#228be6`).

## Consequences

- Replaces the template's default (`teal`). Places that use teal as a semantic color (available,
  enabled, success) keep it; next to a blue primary they stay distinguishable.
- Blue is dark enough for white text on filled surfaces, so `autoContrast` is not needed.
- The chicken logo, when it comes, uses this blue.

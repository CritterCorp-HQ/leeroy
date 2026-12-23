# 0115 — The Markdown editor is Milkdown

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

Markdown is the stored format ([ADR 0102](0102-work-item-model.md)) and was edited as source.
Descriptions come from members, AI assistants, programs and GitHub, and contain raw HTML,
footnotes, `<name>` placeholders and `snake_case` names regularly. An editor that reads and writes
Markdown must not lose or mangle any of it.

## Decision

**Milkdown** (`@milkdown/kit`), wrapped in our own `MarkdownEditor` so that it stays replaceable,
loaded on demand. Toolbar and popup are built from Mantine components.

Measured with 25 Markdown samples (Milkdown 7.26.1, TipTap 3.35.3 with `@tiptap/markdown`, default
configuration):

- TipTap drops raw HTML tags (`<details>`), turns `<name>` into `&lt;name&gt;`, breaks footnotes
  and escapes `snake_case_name`. So `@mantine/tiptap` is ruled out although it brings a toolbar.
- Milkdown keeps the content of all samples. It rewrites some cosmetically: aligned table columns,
  hard breaks as `\`, bare URLs as `<url>`, reference links resolved, a few escapes and entities.
  `apps/web/src/editor/roundtrip.test.ts` pins both lists.
- Both are about 155–165 kB gzipped without UI; our chunk is about 117 kB.

Rules around it:

- Nothing is rewritten without a real edit: until the document differs from what was opened, the
  stored text stays byte for byte.
- Milkdown's empty-line preservation is off: it writes `<br />`, which we show as text.
- Raw HTML is shown as text and images as links, so nothing is executed or loaded.

## Consequences

- A switch to the Markdown source stays available for what the editor can't express.
- If the editor fails on phones, the fallback is a `Textarea` with a formatting toolbar. TipTap is
  no alternative there: it builds on ProseMirror like Milkdown.

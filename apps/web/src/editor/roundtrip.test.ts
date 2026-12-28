// @vitest-environment jsdom
/** What opening a text in the editor and writing it back does to it (ADR 0115). */
import { describe, expect, it } from "vitest";
import { createEditor, toMarkdown } from "./setup.ts";

async function written(markdown: string) {
  const editor = await createEditor(document.createElement("div"), markdown).create();
  const out = editor.action((ctx) => toMarkdown(ctx));
  await editor.destroy();
  return out;
}

const UNCHANGED = [
  // Mentions of members (ADR 0116).
  "[@Anna](mention:aB3_-x) und [@Tom Müller](mention:u2).",
  "- [ ] **[@Anna](mention:u1)**",
  "# Heading\n\n## Second\n\ntext",
  "**bold** *emphasis* ~~struck~~ `code`",
  "- a\n- b\n  - nested\n    - deeper",
  "* star\n* list",
  "1. one\n2. two\n   1. sub",
  "- [ ] open\n- [x] done\n  - [ ] nested",
  "> quote\n>\n> more",
  "```ts\nconst a = 1;\n\n```",
  "above\n\n---\n\nbelow",
  "a\\\nb",
  "soft\nbreak",
  '[title](https://example.com "Title")',
  "![alt](https://example.com/i.png)",
  "text[^1]\n\n[^1]: note",
  "<details>\n<summary>x</summary>\n\nbody\n\n</details>",
  "a <br> b",
  "use <name> here",
  "snake_case_name and __init__ stay".replace("__init__", "a_b_c"),
  "see LR-42, #5 and @me",
  "[@Anna](mention:abc)",
  "- a\n\n- b",
  "",
];

/** Accepted: the same rendered text, written differently. Only after an edit. */
const REWRITTEN: [string, string][] = [
  // Table columns are aligned.
  ["| a | bbbbbb |\n|---|---|\n| 1 | 2 |", "| a | bbbbbb |\n| - | ------ |\n| 1 | 2      |"],
  // Hard breaks as a backslash.
  ["a  \nb", "a\\\nb"],
  // Bare URLs in angle brackets.
  ["https://example.com/a_b", "<https://example.com/a_b>"],
  // Reference links resolved.
  ["[ref][x]\n\n[x]: https://example.com", "[ref](https://example.com)"],
  // Entities resolved, a few escapes added or removed.
  ["&amp; &copy;", "& ©"],
  ["a * b", "a \\* b"],
  ["AT&T", "AT\\&T"],
  // One blank line between blocks.
  ["one\n\n\n\ntwo", "one\n\ntwo"],
];

describe("Markdown round trip", () => {
  it.each(UNCHANGED)("keeps %j", async (markdown) => {
    expect(await written(markdown)).toBe(markdown);
  });

  it.each(REWRITTEN)("writes %j as %j", async (markdown, expected) => {
    expect(await written(markdown)).toBe(expected);
  });
});

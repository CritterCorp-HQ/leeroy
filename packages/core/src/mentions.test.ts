import { describe, expect, it } from "vitest";
import {
  anonymizeMentions,
  isInCode,
  mentionedUserId,
  mentionMarkdown,
  nameMatches,
} from "./mentions.ts";

describe("mentions", () => {
  it("reads only the mention scheme", () => {
    expect(mentionedUserId("mention:aB3_-x")).toBe("aB3_-x");
    for (const href of ["mention:", "mention:a b", "javascript:alert(1)", "MENTION:a", "https://x"])
      expect(mentionedUserId(href), href).toBeNull();
  });

  it("writes a link with the name escaped", () => {
    expect(mentionMarkdown("Anna", "u1")).toBe("[@Anna](mention:u1)");
    expect(mentionMarkdown("a_b [x]", "u1")).toBe("[@a\\_b \\[x\\]](mention:u1)");
  });

  it("finds any part of a name, ignoring case and accents", () => {
    for (const query of ["", "anna", "MÜL", "mul", "na mü"])
      expect(nameMatches("Anna Müller", query), query).toBe(true);
    expect(nameMatches("Anna Müller", "tom")).toBe(false);
  });

  it("anonymizes every mention", () => {
    expect(
      anonymizeMentions("Ask [@Anna](mention:u1) or [@a\\]b](mention:u2), [x](https://y)"),
    ).toBe("Ask [@…](mention:-) or [@…](mention:-), [x](https://y)");
  });

  it("knows where code is in the source", () => {
    const at = (text: string) => isInCode(text, text.length);
    for (const text of ["`a @", "``a ` @", "```\n@", "~~~\n```\n@", "text\n\n    @"])
      expect(at(text), text).toBe(true);
    for (const text of ["`a` @", "```\nx\n```\n@", "- item\n    @", "@"])
      expect(at(text), text).toBe(false);
  });
});

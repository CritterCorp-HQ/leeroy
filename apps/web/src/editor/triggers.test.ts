import { describe, expect, it } from "vitest";
import { findMentionTrigger, findReferenceTrigger } from "./triggers.ts";

const find = (text: string) => findReferenceTrigger(text, ["LR", "HL"]);

describe("findReferenceTrigger", () => {
  it("opens on # followed by text", () => {
    expect(find("#back")).toEqual({ start: 0, query: "back" });
    expect(find("see (#backup server")).toEqual({ start: 5, query: "backup server" });
    expect(find("#lr-4")).toEqual({ start: 0, query: "lr-4" });
  });

  it("opens on a known area key with a hyphen", () => {
    expect(find("see LR-")).toEqual({ start: 4, query: "LR-" });
    expect(find("#title and HL-12")).toEqual({ start: 11, query: "HL-12" });
  });

  it("stays closed for headings, unknown keys and # inside a word", () => {
    for (const text of ["#", "# ", "# Title", "## Title", "a#b", "UTF-", "lr-", "XLR-", "LR-1 "])
      expect(find(text), text).toBeNull();
  });
});

describe("findMentionTrigger", () => {
  it("opens on @ at the start of a word", () => {
    expect(findMentionTrigger("@")).toEqual({ start: 0, query: "" });
    expect(findMentionTrigger("hi (@anna mü")).toEqual({ start: 4, query: "anna mü" });
  });

  it("stays closed in e-mail addresses and before a space", () => {
    for (const text of ["name@", "name@example.com", "@ ", "@@"])
      expect(findMentionTrigger(text), text).toBeNull();
  });
});

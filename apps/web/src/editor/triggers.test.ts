import { describe, expect, it } from "vitest";
import { findReferenceTrigger } from "./triggers.ts";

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

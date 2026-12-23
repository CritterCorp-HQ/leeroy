import { describe, expect, it } from "vitest";
import { findReferences, parseIdentifier, workItemIdFromUrl } from "./references.ts";

const found = (text: string) => findReferences(text).map((m) => m.identifier);

describe("findReferences", () => {
  it("finds identifiers as whole words, also next to punctuation", () => {
    expect(found("LR-42 (HL-7), A2-3. See HA-1: done; feat/LR-9 HL-2/HL-3")).toEqual([
      "LR-42",
      "HL-7",
      "A2-3",
      "HA-1",
      "LR-9",
      "HL-2",
      "HL-3",
    ]);
  });

  it("ignores lower case and parts of longer words", () => {
    expect(found("lr-42 Lr-42 XLR-42b LR-42b _LR-42 LR-42_ foo-LR-42 LR-42-bit ÄLR-1")).toEqual([]);
    expect(found("LR-0 L-1 ABCDEF-1")).toEqual([]);
  });

  it("reports where the identifier is", () => {
    expect(findReferences("see LR-42.")).toEqual([{ start: 4, end: 9, identifier: "LR-42" }]);
  });
});

describe("parseIdentifier", () => {
  it("accepts any case and rejects other text", () => {
    expect(parseIdentifier(" hl-7 ")).toEqual({ key: "HL", number: 7 });
    expect(parseIdentifier("HL-7b")).toBeNull();
    expect(parseIdentifier("backup")).toBeNull();
  });
});

describe("workItemIdFromUrl", () => {
  const workspace = "11111111-1111-4111-8111-111111111111";
  const item = "22222222-2222-4222-8222-222222222222";
  const origin = "https://leeroy.example";

  it("reads only work items of this workspace on this instance", () => {
    const url = `${origin}/workspaces/${workspace}/work-items/${item}`;
    expect(workItemIdFromUrl(url, origin, workspace)).toBe(item);
    expect(workItemIdFromUrl(url, "https://other.example", workspace)).toBeNull();
    expect(workItemIdFromUrl(url, origin, item)).toBeNull();
    expect(workItemIdFromUrl(`${url}/more`, origin, workspace)).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import {
  isSingleEmoji,
  mergeOrder,
  nameIdentity,
  normalizeAreaKey,
  normalizeName,
  suggestAreaKey,
} from "./structure.ts";

describe("normalizeName", () => {
  it("trims, collapses whitespace and rejects blank or too long names", () => {
    expect(normalizeName("  Home   lab ")).toBe("Home lab");
    expect(normalizeName("   ")).toBeNull();
    expect(normalizeName("x".repeat(80))).toHaveLength(80);
    expect(normalizeName("x".repeat(81))).toBeNull();
  });

  it("counts characters, not UTF-16 units", () => {
    expect(normalizeName("😀".repeat(80))).not.toBeNull();
  });
});

describe("nameIdentity", () => {
  it("ignores case and surrounding or repeated whitespace", () => {
    expect(nameIdentity("  Home  Lab")).toBe(nameIdentity("home lab "));
  });
});

describe("normalizeAreaKey", () => {
  it("accepts 2–5 uppercase letters or digits starting with a letter", () => {
    expect(normalizeAreaKey("hl")).toBe("HL");
    expect(normalizeAreaKey(" HAUS ")).toBe("HAUS");
    expect(normalizeAreaKey("A1B2C")).toBe("A1B2C");
  });

  it("rejects everything else", () => {
    for (const key of ["H", "ABCDEF", "1AB", "A-B", "Ä1", ""]) {
      expect(normalizeAreaKey(key)).toBeNull();
    }
  });
});

describe("suggestAreaKey", () => {
  it("uses initials of several words and the first letters of one word", () => {
    expect(suggestAreaKey("Digitale Infrastruktur")).toBe("DI");
    expect(suggestAreaKey("Homelab")).toBe("HOM");
    expect(suggestAreaKey("Über uns")).toBe("UU");
  });

  it("suggests nothing when no valid key can be made", () => {
    expect(suggestAreaKey("")).toBe("");
    expect(suggestAreaKey("😀")).toBe("");
    expect(suggestAreaKey("7")).toBe("");
  });

  it("always suggests a valid key", () => {
    for (const name of ["Haus", "A B C D E F G", "3D Druck", "Küche & Garten"]) {
      const key = suggestAreaKey(name);
      expect(key === "" || normalizeAreaKey(key) === key).toBe(true);
    }
  });
});

describe("isSingleEmoji", () => {
  it("accepts one emoji grapheme, however it is built", () => {
    for (const emoji of ["🌐", "🖥️", "💡", "👨‍👩‍👧", "🇩🇪", "👍🏽", "1️⃣"]) {
      expect(isSingleEmoji(emoji), emoji).toBe(true);
    }
  });

  it("rejects text, several emoji and nothing", () => {
    for (const value of ["", "a", "1", "🌐🌐", "🌐 ", "ab🌐", "<b>"]) {
      expect(isSingleEmoji(value), value).toBe(false);
    }
  });
});

describe("mergeOrder", () => {
  it("puts the member's order first and appends new entries in creation order", () => {
    expect(mergeOrder(["a", "b", "c", "d"], ["c", "a"])).toEqual(["c", "a", "b", "d"]);
  });

  it("drops ids that are gone and ignores duplicates", () => {
    expect(mergeOrder(["a", "b"], ["x", "b", "b"])).toEqual(["b", "a"]);
  });

  it("keeps creation order without an order of its own", () => {
    expect(mergeOrder(["a", "b"], [])).toEqual(["a", "b"]);
  });
});

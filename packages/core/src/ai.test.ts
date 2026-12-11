import { describe, expect, it } from "vitest";
import { capAiError, normalizeAiBaseUrl, resolveAiLanguage } from "./ai.ts";

describe("normalizeAiBaseUrl", () => {
  it("accepts http(s), removes trailing slashes, keeps the path", () => {
    expect(normalizeAiBaseUrl("https://api.example.com/v1/")).toBe("https://api.example.com/v1");
    expect(normalizeAiBaseUrl(" http://localhost:11434/v1 ")).toBe("http://localhost:11434/v1");
    expect(normalizeAiBaseUrl("http://192.168.1.5:8080")).toBe("http://192.168.1.5:8080");
  });

  it("refuses other schemes, user info, query strings and fragments", () => {
    for (const bad of [
      "ftp://example.com",
      "javascript:alert(1)",
      "https://user:pw@example.com/v1",
      "https://example.com/v1?key=1",
      "https://example.com/v1?",
      "https://example.com/v1#x",
      "not a url",
      "",
    ])
      expect(normalizeAiBaseUrl(bad), bad).toBeNull();
    expect(normalizeAiBaseUrl(`https://example.com/${"a".repeat(500)}`)).toBeNull();
  });
});

describe("capAiError / resolveAiLanguage", () => {
  it("caps to one line of 200 characters", () => {
    expect(capAiError("a\n b")).toBe("a b");
    expect(capAiError("x".repeat(300))).toHaveLength(200);
  });
  it("lets a call override the workspace language", () => {
    expect(resolveAiLanguage("de")).toBe("de");
    expect(resolveAiLanguage("de", "en")).toBe("en");
  });
});

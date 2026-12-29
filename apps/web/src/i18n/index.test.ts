import { API_CLAIMS } from "@leeroy/core";
import { describe, expect, it } from "vitest";
import { de } from "./de.ts";
import { en } from "./en.ts";
import { i18next } from "./index.ts";

describe("translations of API claims", () => {
  it("reads keys with a colon whole, not as a namespace", () => {
    for (const [lng, texts] of [
      ["de", de],
      ["en", en],
    ] as const) {
      for (const claim of API_CLAIMS) {
        expect(i18next.t(`apiTokens.claim.${claim}`, { lng })).toBe(texts.apiTokens.claim[claim]);
      }
    }
  });
});

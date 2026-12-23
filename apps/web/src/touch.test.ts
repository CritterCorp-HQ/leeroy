// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { theme } from "./theme.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("zooming on phones", () => {
  it("is not disabled by the viewport", () => {
    expect(read("../index.html")).not.toMatch(/user-scalable|maximum-scale|minimum-scale/);
  });

  it("stays possible while a modal or drawer is open", () => {
    for (const name of ["Modal", "Drawer"]) {
      const props = theme.components?.[name]?.defaultProps;
      expect(props.removeScrollProps.allowPinchZoom).toBe(true);
    }
  });
});

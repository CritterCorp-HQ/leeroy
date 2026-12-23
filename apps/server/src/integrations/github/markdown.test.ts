import { describe, expect, it } from "vitest";
import { imagesAsLinks } from "./markdown.ts";

describe("images from GitHub", () => {
  it.each([
    ["![a cat](https://example.com/c.png)", "[a cat](<https://example.com/c.png>)"],
    ["![](https://example.com/c.png)", "[https://example.com/c.png](<https://example.com/c.png>)"],
    ["[![build](https://ci/badge.svg)](https://ci/run)", "[build](https://ci/run)"],
    ["![x][ref]\n\n[ref]: https://e.com/x.png", "[x][ref]\n\n[ref]: https://e.com/x.png"],
    ['<img width="10" alt="shot" src="https://e.com/s.png">', "[shot](<https://e.com/s.png>)"],
    ["> ![q](https://e.com/q.png) text", "> [q](<https://e.com/q.png>) text"],
  ])("turns %s into a link", (input, expected) => {
    expect(imagesAsLinks(input)).toBe(expected);
  });

  it("leaves code and other text alone", () => {
    const text = "`![a](b)` and vec![1]\n\n```rust\nlet v = vec![0; 3];\n![x](y)\n```\n";
    expect(imagesAsLinks(text)).toBe(text);
  });
});

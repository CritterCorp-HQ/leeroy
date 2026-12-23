// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { providerProps } from "../theme.ts";
import { MarkdownText } from "./markdown.tsx";

afterEach(cleanup);

const show = (markdown: string) =>
  render(
    <MantineProvider {...providerProps} env="test">
      <MarkdownText>{markdown}</MarkdownText>
    </MantineProvider>,
  ).container;

describe("images in Markdown", () => {
  it.each([
    "![pixel](https://evil.example/p.png)",
    "![pixel][r]\n\n[r]: https://evil.example/p.png",
    "![pixel](//evil.example/p.png)",
  ])("links an image from elsewhere instead of loading it: %s", (markdown) => {
    const page = show(markdown);
    expect(page.querySelector("img")).toBeNull();
    expect(screen.getByRole("link", { name: "pixel" }).getAttribute("href")).toContain(
      "//evil.example/p.png",
    );
  });

  it("keeps a linked badge one link", () => {
    const page = show("[![badge](https://evil.example/b.svg)](https://example.com)");
    expect(page.querySelector("img")).toBeNull();
    expect(page.querySelectorAll("a")).toHaveLength(1);
    expect(screen.getByRole("link").textContent).toBe("badge");
  });

  it("shows images of this instance", () => {
    const page = show(`![own](/logo.png) ![inline](data:image/png;base64,AA==)`);
    expect(page.querySelector("img[src='/logo.png']")).toBeTruthy();
  });
});

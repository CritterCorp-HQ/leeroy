// @vitest-environment jsdom

import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Footer } from "./footer.tsx";
import { providerProps } from "./theme.ts";

afterEach(cleanup);

const renderFooter = (version?: string) =>
  render(
    <MantineProvider {...providerProps} env="test">
      <Footer version={version} />
    </MantineProvider>,
  );

describe("Footer", () => {
  it("links the suite and the source code in new tabs, without a version", () => {
    renderFooter();
    const suite = screen.getByRole("link", { name: "Teil von CritterCorp" });
    expect(suite.getAttribute("href")).toBe("https://crittercorp.app");
    expect(suite.getAttribute("target")).toBe("_blank");
    expect(suite.getAttribute("rel")).toBe("noopener noreferrer");
    const source = screen.getByRole("link", { name: "Quellcode" });
    expect(source.getAttribute("href")).toBe("https://github.com/CritterCorp-HQ/leeroy");
    expect(source.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.queryByText(/Version/)).toBeNull();
  });

  it("links a released version to its release", () => {
    renderFooter("1.2.3");
    const link = screen.getByRole("link", { name: "Version 1.2.3" });
    expect(link.getAttribute("href")).toBe(
      "https://github.com/CritterCorp-HQ/leeroy/releases/tag/v1.2.3",
    );
  });

  it("shows other builds as plain text", () => {
    renderFooter("main@abc1234");
    expect(screen.getByText("Version main@abc1234")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Version/ })).toBeNull();
  });
});

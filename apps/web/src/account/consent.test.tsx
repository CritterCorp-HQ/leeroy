// @vitest-environment jsdom

import { MantineProvider } from "@mantine/core";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n/index.ts";
import { queryClient } from "../query-client.ts";
import { providerProps } from "../theme.ts";
import { ConsentPage } from "./consent.tsx";

vi.setConfig({ testTimeout: 20_000 });

const posted: { path: string; body: unknown }[] = [];
const respond = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

beforeEach(() => {
  posted.length = 0;
  window.history.replaceState(null, "", "/oauth/authorize?client_id=c&state=123&other=x");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (init?.body) posted.push({ path, body: JSON.parse(String(init.body)) });
    if (path === "/api/account/oauth/request") {
      return respond({
        client: { name: "Agent" },
        redirectUri: "https://agent.example.com/callback",
        accesses: [{ id: "a1", name: "Old", clientName: "Agent", workspaces: ["Home"] }],
      });
    }
    if (path === "/api/account/oauth/approve") return respond({ redirectTo: "https://back" });
    return respond({ user: { id: "u" }, workspaces: [{ id: "w", name: "Home", role: "owner" }] });
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("consent page", () => {
  it("preselects no workspace, says where the access goes and reconnects", async () => {
    const leave = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <MantineProvider {...providerProps} env="test">
          <ConsentPage leave={leave} />
        </MantineProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/https:\/\/agent\.example\.com/)).toBeTruthy();
    const allow = screen.getByRole<HTMLButtonElement>("button", { name: /Erlauben|Allow/ });
    expect(allow.disabled).toBe(true);
    // The client's parameters as they stand, nothing else.
    expect(posted[0]?.body).toEqual({ client_id: "c", state: "123" });

    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: /neu verbinden|Reconnect/ }));
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Old (Home)" }));
    await user.click(allow);
    await vi.waitFor(() => expect(leave).toHaveBeenCalledWith("https://back"));
    expect(posted.at(-1)?.body).toMatchObject({ choice: { kind: "reconnect", tokenId: "a1" } });
  });
});

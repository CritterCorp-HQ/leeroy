// @vitest-environment jsdom

import { MantineProvider } from "@mantine/core";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../query-client.ts";
import { providerProps } from "../theme.ts";
import { EditDialog } from "./intakes.tsx";

vi.setConfig({ testTimeout: 20_000 });

vi.mock("./workspaces.tsx", () => ({
  useWorkspaceId: () => "w1",
  useCurrentWorkspace: () => ({ id: "w1", role: "owner" }),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

const respond = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const fakeFetch = vi.fn(async (input: RequestInfo | URL) => {
  const path = new URL(String(input), "http://localhost").pathname;
  return respond(path.endsWith("/ai") ? { available: true } : []);
});

beforeEach(() => {
  vi.stubGlobal("fetch", fakeFetch);
  // The form's autosizing textarea listens for font loading, which jsdom does not model.
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { addEventListener() {}, removeEventListener() {} },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  queryClient.clear();
});

const LABELS = [
  "Unterbereich zuordnen",
  "Labels vergeben (bis zu 5)",
  "Priorität setzen",
  "Start- und Fälligkeitsdatum übernehmen, wenn genannt",
];

describe("intake form AI classification switches", () => {
  it("toggles several switches in a row without crashing", async () => {
    const user = userEvent.setup();
    render(
      <MantineProvider {...providerProps} env="test">
        <QueryClientProvider client={queryClient}>
          <EditDialog intake={null} onClose={() => {}} />
        </QueryClientProvider>
      </MantineProvider>,
    );
    const first = await screen.findByLabelText(LABELS[0] as string);
    await waitFor(() => expect((first as HTMLInputElement).disabled).toBe(false));

    for (const label of LABELS) await user.click(screen.getByLabelText(label));
    for (const label of LABELS)
      expect((screen.getByLabelText(label) as HTMLInputElement).checked).toBe(true);

    await user.click(screen.getByLabelText(LABELS[1] as string));
    expect((screen.getByLabelText(LABELS[1] as string) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText(LABELS[0] as string) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText(LABELS[3] as string) as HTMLInputElement).checked).toBe(true);
  });
});

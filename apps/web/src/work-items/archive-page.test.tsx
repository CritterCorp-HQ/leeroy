// @vitest-environment jsdom

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerProps } from "../theme.ts";
import "../i18n/index.ts";

vi.setConfig({ testTimeout: 20_000 });
afterEach(cleanup);

const archivedItem = {
  id: "item-1",
  identifier: "HL-7",
  title: "Replace the router",
  typeId: "type-1",
  statusId: "status-1",
  archivedAt: "2026-12-01T10:00:00.000Z",
};
const restorePost = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
const listGet = vi.fn(async () => ({ ok: true, status: 200, json: async () => [archivedItem] }));
let canWrite = true;

vi.mock("../api.ts", () => ({
  api: {
    workspaces: {
      ":workspaceId": {
        "work-items": Object.assign(
          { $get: listGet },
          { ":workItemId": { restore: { $post: restorePost }, archive: { $post: vi.fn() } } },
        ),
      },
    },
  },
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../routes/workspaces.tsx", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("../structure/shared.tsx", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../structure/shared.tsx")>()),
  useAccess: () => ({ canWrite, isOwner: false }),
  useArea: () => ({
    isPending: false,
    isError: false,
    data: { id: "area-1", name: "Homelab", key: "HL", archivedAt: null, emoji: null, color: null },
  }),
  useWorkItemTypes: () => ({
    isPending: false,
    isError: false,
    data: [
      {
        id: "type-1",
        name: "Task",
        icon: null,
        color: null,
        statuses: [{ id: "status-1", name: "Done", group: "completed", color: "green" }],
      },
    ],
  }),
}));

const { WorkItemArchivePage } = await import("./archive-page.tsx");

function show() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MantineProvider {...providerProps}>
        <WorkItemArchivePage areaId="area-1" />
      </MantineProvider>
    </QueryClientProvider>,
  );
}

describe("the archive page of an area", () => {
  it("lists archived work items and restores one", async () => {
    canWrite = true;
    show();
    expect(await screen.findByText("Replace the router")).toBeTruthy();
    const identifier = screen.getByText("HL-");
    expect(identifier.textContent).toBe("HL-7");
    expect(identifier.querySelector("span")?.style.fontVariantNumeric).toBe("tabular-nums");
    expect(listGet).toHaveBeenCalledWith({
      param: { workspaceId: "ws-1" },
      query: { areaId: "area-1", archived: "true" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Wiederherstellen" }));
    expect(restorePost).toHaveBeenCalledWith({
      param: { workspaceId: "ws-1", workItemId: "item-1" },
    });
  });

  it("offers no restore to viewers", async () => {
    canWrite = false;
    show();
    expect(await screen.findByText("Replace the router")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Wiederherstellen" })).toBeNull();
  });
});

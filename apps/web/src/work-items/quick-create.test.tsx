// @vitest-environment jsdom
import { resolveAttributeRules } from "@leeroy/core";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { providerProps } from "../theme.ts";
import "../i18n/index.ts";
import { QuickCreateInput } from "./quick-create.tsx";

vi.setConfig({ testTimeout: 20_000 });
vi.mock("../routes/workspaces.tsx", () => ({ useWorkspaceId: () => "workspace" }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

const status = { id: "todo", name: "Todo", group: "unstarted", isDefault: true };
const data: Record<string, unknown> = {
  areas: [
    {
      id: "hl",
      key: "HL",
      name: "Home Lab",
      defaultTypeId: "task",
      allowedTypes: [{ typeId: "task" }, { typeId: "bug" }],
      subAreas: [],
    },
  ],
  "work-item-types": [
    { id: "task", name: "Task", attributes: resolveAttributeRules({}, false), statuses: [status] },
    {
      id: "bug",
      name: "Bug",
      attributes: resolveAttributeRules({ assignee: "required" }, false),
      statuses: [status],
    },
  ],
  members: [{ userId: "p", name: "Pascal Greilach", role: "owner" }],
  labels: [],
  projects: [],
  milestones: [],
};

const posted: unknown[] = [];
const openDialog = vi.fn();

beforeEach(() => {
  posted.length = 0;
  openDialog.mockReset();
  localStorage.clear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname.split("/").at(-1) ?? "";
    if (init?.method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      return Response.json({ id: "new", identifier: "HL-1", areaId: "hl" });
    }
    return Response.json(data[path]);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function show(areaId: string | undefined) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineProvider {...providerProps}>
        <QuickCreateInput global place={{ areaId }} onOpenDialog={openDialog} />
      </MantineProvider>
    </QueryClientProvider>,
  );
  // "All fields" is enabled once everything that can be named is loaded.
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Alle Felder" })).toHaveProperty("disabled", false),
  );
  return screen.getByRole<HTMLInputElement>("textbox");
}

describe("QuickCreateInput", () => {
  it("takes a suggestion, then creates and clears", async () => {
    const input = await show("hl");
    await userEvent.type(input, "Backup !! @Pas{Enter}");
    expect(input.value).toBe('Backup !! @"Pascal Greilach" ');
    expect(posted).toEqual([]);
    await userEvent.type(input, "{Enter}");
    await waitFor(() => expect(input.value).toBe(""));
    expect(posted).toEqual([
      {
        title: "Backup",
        areaId: "hl",
        typeId: "task",
        statusId: "todo",
        assigneeId: "p",
        priority: "medium",
      },
    ]);
  });

  it("creates with Enter when the word is already recognised", async () => {
    const input = await show("hl");
    await userEvent.type(input, "Backup @Pascal{Enter}");
    await waitFor(() => expect(posted).toHaveLength(1));
  });

  it("closes the list with Esc", async () => {
    const input = await show("hl");
    await userEvent.type(input, "x @Pas{Escape}{Enter}");
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ title: "x @Pas" });
  });

  it("opens the dialog for a missing required attribute or area", async () => {
    const input = await show("hl");
    await userEvent.type(input, "Crash :Bug {Enter}");
    expect(openDialog).toHaveBeenLastCalledWith({ title: "Crash", areaId: "hl", typeId: "bug" });
    cleanup();
    await userEvent.type(await show(undefined), "Crash{Enter}");
    expect(openDialog).toHaveBeenLastCalledWith({ title: "Crash" });
    expect(posted).toEqual([]);
  });
});

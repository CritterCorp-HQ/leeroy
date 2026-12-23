// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownText } from "../structure/markdown.tsx";
import { providerProps } from "../theme.ts";
import "../i18n/index.ts";

vi.setConfig({ testTimeout: 20_000 });

const workspaceId = "11111111-1111-4111-8111-111111111111";
const itemId = "22222222-2222-4222-8222-222222222222";
const mocks = vi.hoisted(() => ({ post: vi.fn(), open: vi.fn() }));

vi.mock("../api.ts", () => ({
  api: { workspaces: { ":workspaceId": { "work-item-references": { $post: mocks.post } } } },
}));
vi.mock("../routes/workspaces.tsx", () => ({ useWorkspaceId: () => workspaceId }));
vi.mock("./relations.tsx", () => ({ useOpenItem: () => mocks.open }));
vi.mock("../structure/shared.tsx", () => ({
  ok: async (res: Response) => res.json(),
  StatusIcon: () => <svg data-testid="status" />,
  useWorkItemTypes: () => ({
    data: [{ id: "type", name: "Task", statuses: [{ id: "todo", name: "Todo" }] }],
  }),
}));

/** Knows LR-1 (by itself and by id), the former HL-7 of it, and the archived LR-2. */
mocks.post.mockImplementation(
  async ({ json }: { json: { identifiers: string[]; ids: string[] } }) => {
    const item = (ref: string, identifier: string, archived = false) => ({
      ref,
      id: itemId,
      identifier,
      title: `Title of ${identifier}`,
      typeId: "type",
      statusId: "todo",
      archived,
    });
    const found = [...json.identifiers, ...json.ids].flatMap((ref) => {
      if (ref === "LR-1" || ref === itemId) return [item(ref, "LR-1")];
      if (ref === "HL-7") return [item(ref, "LR-1")];
      if (ref === "LR-2") return [item(ref, "LR-2", true)];
      return [];
    });
    return Response.json(found);
  },
);

afterEach(() => {
  cleanup();
  mocks.post.mockClear();
  mocks.open.mockClear();
});

const show = (text: string, references = true) =>
  render(
    <MantineProvider {...providerProps} env="test">
      <QueryClientProvider client={new QueryClient()}>
        <MarkdownText references={references}>{text}</MarkdownText>
      </QueryClientProvider>
    </MantineProvider>,
  );
const links = () => screen.queryAllByRole("link").map((a) => a.textContent);

describe("work item references", () => {
  it("links identifiers with one request for the whole text", async () => {
    show("LR-1, (LR-1) and HL-7. Not UTF-8 or LR-99.");
    await waitFor(() => expect(links()).toEqual(["LR-1", "LR-1", "LR-1"]));
    expect(screen.getAllByTestId("status")).toHaveLength(3);
    expect(document.body.textContent).toContain("UTF-8 or LR-99.");
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it("leaves code, links and URLs alone", async () => {
    const other = "33333333-3333-4333-8333-333333333333";
    const foreign = `${location.origin}/workspaces/${other}/work-items/${itemId}`;
    show(
      `\`LR-1\`\n\n\`\`\`\nLR-1\n\`\`\`\n\n[see LR-1](https://example.com) https://example.com/LR-1 ${foreign}\n\nlr-1 XLR-1b\n\n**LR-2**`,
    );
    await waitFor(() => expect(links()).toContain("LR-2"));
    expect(links()).toEqual(["see LR-1", "https://example.com/LR-1", foreign, "LR-2"]);
    expect(mocks.post.mock.calls[0]?.[0].json).toEqual({ identifiers: ["LR-2"], ids: [] });
  });

  it("shows the URL of a work item of this workspace like a reference", async () => {
    show(`See ${location.origin}/workspaces/${workspaceId}/work-items/${itemId}`);
    await waitFor(() => expect(links()).toEqual(["LR-1"]));
  });

  it("opens in place by click and keyboard, and leaves modified clicks to the browser", async () => {
    show("LR-1");
    const link = await screen.findByRole("link");
    expect(link.getAttribute("target")).toBeNull();
    expect(link.getAttribute("href")).toBe(`/workspaces/${workspaceId}/work-items/${itemId}`);
    const user = userEvent.setup();
    await user.keyboard("{Meta>}");
    await user.click(link);
    await user.keyboard("{/Meta}");
    expect(mocks.open).not.toHaveBeenCalled();
    await user.click(link);
    link.focus();
    await user.keyboard("{Enter}");
    expect(mocks.open.mock.calls).toEqual([[itemId], [itemId]]);
  });

  it("shows title, status, type and that it is archived on focus", async () => {
    show("LR-2");
    (await screen.findByRole("link")).focus();
    expect(await screen.findByText("Title of LR-2")).toBeTruthy();
    expect(screen.getByText("Todo · Task · archiviert")).toBeTruthy();
  });

  it("is off unless asked for, as on the public intake form", async () => {
    show(`LR-1 ${location.origin}/workspaces/${workspaceId}/work-items/${itemId}`, false);
    expect(links()).toHaveLength(1);
    expect(screen.getByRole("link").getAttribute("target")).toBe("_blank");
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

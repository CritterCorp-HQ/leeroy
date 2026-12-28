// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, configure, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerProps } from "../theme.ts";
import "../i18n/index.ts";
import { MarkdownEditor } from "./markdown-editor.tsx";

vi.setConfig({ testTimeout: 20_000 });
// Typing, the debounce and the request take a while on a busy machine.
configure({ asyncUtilTimeout: 5000 });
// jsdom has no layout; ProseMirror asks for it when it follows the cursor.
const noRects = () => [] as unknown as DOMRectList;
const emptyRect = () => new DOMRect();
for (const proto of [Text.prototype, Range.prototype, Element.prototype] as object[])
  Object.assign(proto, { getClientRects: noRects, getBoundingClientRect: emptyRect });
document.elementFromPoint = () => null;
Object.defineProperty(document, "fonts", { value: new EventTarget() });

const workspaceId = "11111111-1111-4111-8111-111111111111";
const edited = "44444444-4444-4444-8444-444444444444";
const mocks = vi.hoisted(() => ({ resolve: vi.fn(), list: vi.fn() }));
vi.mock("../api.ts", () => ({
  api: {
    workspaces: {
      ":workspaceId": {
        "work-item-references": { $post: mocks.resolve },
        "work-items": { $get: mocks.list },
      },
    },
  },
}));
vi.mock("../session.ts", () => ({
  meQuery: { queryKey: ["me"], queryFn: async () => ({ user: { id: "me" } }) },
}));
vi.mock("../structure/shared.tsx", () => ({
  ok: async (res: Response) => res.json(),
  StatusIcon: () => <svg data-testid="status" />,
  TypeIcon: () => <svg />,
  useAreas: () => ({ data: [{ id: "area", key: "LR" }] }),
  useMembers: () => ({ data: [] }),
  useWorkItemTypes: () => ({
    data: [{ id: "type", name: "Task", statuses: [{ id: "todo", name: "Todo" }] }],
  }),
}));

const item = (identifier: string, title: string) => ({
  id: `id-${identifier}`,
  identifier,
  title,
  typeId: "type",
  statusId: "todo",
  areaId: "area",
  archived: false,
});

/** `HL-7` is the former identifier of LR-1. */
mocks.resolve.mockImplementation(async ({ json }: { json: { identifiers: string[] } }) =>
  Response.json(
    json.identifiers.flatMap((ref) =>
      ref === "LR-1" || ref === "HL-7" ? [{ ...item("LR-1", "Backup"), ref }] : [],
    ),
  ),
);
mocks.list.mockImplementation(async () =>
  Response.json([item("LR-1", "Backup"), item("LR-12", "Restore"), item("LR-2", "Mail")]),
);

afterEach(() => {
  cleanup();
  mocks.list.mockClear();
  mocks.resolve.mockClear();
});

function Field({
  initial,
  change,
  handle,
}: {
  initial: string;
  change: (value: string) => void;
  handle: { value: string };
}) {
  const [value, setValue] = useState(initial);
  handle.value = value;
  return (
    <MarkdownEditor
      label="Text"
      value={value}
      maxLength={1000}
      references={{ workspaceId, excludeId: edited }}
      onChange={(next) => {
        change(next);
        setValue(next);
      }}
    />
  );
}

function setup(initial: string) {
  const change = vi.fn();
  const handle = { value: initial };
  render(
    <MantineProvider {...providerProps} env="test">
      <QueryClientProvider client={new QueryClient()}>
        <Field initial={initial} change={change} handle={handle} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { change, value: () => handle.value };
}

const textbox = () => screen.findByRole("textbox", { name: "Text" }, { timeout: 10_000 });
const options = () => screen.queryAllByRole("option").map((o) => o.textContent);

/** Slowly enough for ProseMirror to follow jsdom's typing. */
async function type(text: string) {
  const user = userEvent.setup({ delay: 20 });
  await user.click(await textbox());
  await user.keyboard(text);
  return user;
}

describe("references in the editor", () => {
  it("shows them without changing the Markdown", async () => {
    const original = "* LR-1 and HL-7\n\n`LR-1` LR-99";
    const field = setup(original);
    const box = await textbox();
    await waitFor(() => expect(screen.getAllByTestId("status")).toHaveLength(2));
    // The former identifier is shown as the current one; the text stays.
    expect(box.querySelector('[data-reference="HL-7"]')?.textContent).toBe("LR-1");
    expect(box.querySelector("[data-reference]")?.parentElement?.innerHTML).toContain("Backup");
    await userEvent.click(box);
    await userEvent.click(document.body);
    expect(field.change).not.toHaveBeenCalled();
    expect(field.value()).toBe(original);
  });

  it("searches after # and stores exactly the identifier", async () => {
    const field = setup("");
    const user = await type("#back");
    await waitFor(() =>
      expect(mocks.list.mock.calls.at(-1)?.[0].query).toEqual({ q: "back", excludeId: edited }),
    );
    await waitFor(() => expect(options()[0]).toContain("Backup"));
    await user.keyboard("{Enter}");
    expect(field.value()).toBe("LR-1");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("lists an area after its key and picks with the arrows", async () => {
    const field = setup("");
    const user = await type("LR-1");
    await waitFor(() => expect(options()).toHaveLength(2));
    expect(mocks.list.mock.calls.at(-1)?.[0].query).toEqual({ areaId: "area", excludeId: edited });
    await user.keyboard("{ArrowDown}{Tab}");
    expect(field.value()).toBe("LR-12");
  });

  it("picks by click", async () => {
    const field = setup("");
    const user = await type("#mail");
    await user.click(await screen.findByRole("option", { name: /Mail/ }));
    expect(field.value()).toBe("LR-2");
  });

  it("closes with Escape and leaves the text", async () => {
    const field = setup("");
    const user = await type("#back");
    await screen.findByRole("listbox");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.keyboard("u");
    expect(screen.queryByRole("listbox")).toBeNull();
    // Escaped as Markdown asks at the start of a line.
    expect(field.value()).toBe("\\#backu");
  });

  it("leaves `# ` to the heading and code alone", async () => {
    const field = setup("");
    const user = await type("# Title");
    expect(field.value()).toBe("# Title");
    expect((await textbox()).querySelector("h1")?.textContent).toBe("Title");
    expect(mocks.list).not.toHaveBeenCalled();
    cleanup();
    setup("```\ncode\n```");
    await user.click(await textbox());
    await user.keyboard(" #back");
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

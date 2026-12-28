// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, configure, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownText } from "../structure/markdown.tsx";
import { providerProps } from "../theme.ts";
import "../i18n/index.ts";
import { MarkdownEditor } from "./markdown-editor.tsx";

vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 5000 });
// jsdom has no layout; ProseMirror asks for it when it follows the cursor.
const noRects = () => [] as unknown as DOMRectList;
const emptyRect = () => new DOMRect();
for (const proto of [Text.prototype, Range.prototype, Element.prototype] as object[])
  Object.assign(proto, { getClientRects: noRects, getBoundingClientRect: emptyRect });
document.elementFromPoint = () => null;
Object.defineProperty(document, "fonts", { value: new EventTarget() });

const workspaceId = "11111111-1111-4111-8111-111111111111";

vi.mock("../api.ts", () => ({ api: {} }));
vi.mock("../routes/workspaces.tsx", () => ({ useWorkspaceId: () => workspaceId }));
vi.mock("../session.ts", () => ({
  meQuery: { queryKey: ["me"], queryFn: async () => ({ user: { id: "me" } }) },
}));
vi.mock("../structure/shared.tsx", () => ({
  ok: async (res: Response) => res.json(),
  StatusIcon: () => <svg />,
  TypeIcon: () => <svg />,
  useAreas: () => ({ data: [] }),
  useWorkItemTypes: () => ({ data: [] }),
  // Anna was renamed; whoever `gone` was has left.
  useMembers: () => ({
    data: [
      { userId: "anna", name: "Anna Müller" },
      { userId: "me", name: "Ich" },
    ],
  }),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const within = (ui: React.ReactNode) =>
  render(
    <MantineProvider {...providerProps} env="test">
      <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>
    </MantineProvider>,
  );

function Field({ initial, handle }: { initial: string; handle: { value: string } }) {
  const [value, setValue] = useState(initial);
  handle.value = value;
  return (
    <MarkdownEditor
      label="Text"
      value={value}
      maxLength={1000}
      references={{ workspaceId }}
      onChange={setValue}
    />
  );
}

function setup(initial: string) {
  const handle = { value: initial };
  within(<Field initial={initial} handle={handle} />);
  return { value: () => handle.value };
}

const textbox = () => screen.findByRole("textbox", { name: "Text" }, { timeout: 10_000 });
/** Slowly enough for ProseMirror to follow jsdom's typing. */
async function type(text: string) {
  const user = userEvent.setup({ delay: 20 });
  await user.click(await textbox());
  await user.keyboard(text);
  return user;
}

describe("mentions in shown text", () => {
  const text =
    "[@Anna](mention:anna) [@Ich](mention:me) [@Weg](mention:gone) @plain [x](javascript:alert)";

  it("names the current member, mutes others and marks yourself", async () => {
    within(<MarkdownText references>{text}</MarkdownText>);
    const own = await screen.findByText("@Ich");
    await waitFor(() => expect(own.className).toMatch(/own/));
    expect(screen.getByText("@Anna Müller").className).not.toMatch(/own|unknown/);
    expect(screen.getByText("@Weg").className).toMatch(/unknown/);
    // Plain text stays text, and no other scheme gets through.
    expect(document.body.textContent).toContain("@plain");
    expect([...document.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([""]);
  });

  it("tells nobody who is meant without signing in", () => {
    within(<MarkdownText>{text}</MarkdownText>);
    expect(screen.getAllByText("@Mitglied")).toHaveLength(3);
    expect(document.body.textContent).not.toContain("Anna");
  });
});

describe("mentions in the editor", () => {
  it("keeps the stored syntax and shows the current name", async () => {
    const stored = "Hallo [@Anna](mention:anna)";
    const field = setup(stored);
    await screen.findByText("@Anna Müller");
    const user = userEvent.setup({ delay: 20 });
    await user.click(await textbox());
    expect(field.value()).toBe(stored);
    await user.keyboard("!");
    await waitFor(() => expect(field.value()).toContain("[@Anna](mention:anna)"));
  });

  it("offers members after @, by any part of the name", async () => {
    const field = setup("");
    const user = await type("@mull");
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
      expect.stringContaining("Anna Müller"),
    ]);
    await user.keyboard("{Enter}");
    expect(field.value()).toBe("[@Anna Müller](mention:anna)");
  });

  it("stays closed inside an e-mail address", async () => {
    setup("");
    await type("name@ann");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("opens from the toolbar", async () => {
    setup("Hallo");
    const user = userEvent.setup({ delay: 20 });
    await user.click(await textbox());
    await user.click(screen.getByRole("button", { name: "Mitglied erwähnen" }));
    expect(await screen.findAllByRole("option")).toHaveLength(2);
  });

  it("works the same in the Markdown source", async () => {
    localStorage.setItem("leeroy.editorMode", "source");
    const field = setup("");
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: "Text" }), "a@b @an");
    await user.keyboard("{Enter}");
    expect(field.value()).toBe("a@b [@Anna Müller](mention:anna)");
    await user.keyboard(" `@an");
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

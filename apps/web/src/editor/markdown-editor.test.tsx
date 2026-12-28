// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerProps } from "../theme.ts";
import "../i18n/index.ts";
import { MarkdownEditor } from "./markdown-editor.tsx";

vi.setConfig({ testTimeout: 20_000 });
// jsdom has no layout; ProseMirror asks for it when it follows the cursor.
const noRects = () => [] as unknown as DOMRectList;
const emptyRect = () => new DOMRect();
for (const proto of [Text.prototype, Range.prototype, Element.prototype] as object[])
  Object.assign(proto, { getClientRects: noRects, getBoundingClientRect: emptyRect });
document.elementFromPoint = () => null;
// The autosizing textarea listens for fonts loading.
Object.defineProperty(document, "fonts", { value: new EventTarget() });
afterEach(() => {
  cleanup();
  localStorage.clear();
});

interface Spies {
  change: (value: string) => void;
  blur: () => void;
  submit: () => void;
}

/** The editor with its value held as the screens hold it. */
function Field({
  initial,
  maxLength,
  spies,
  handle,
}: {
  initial: string;
  maxLength: number;
  spies: Spies;
  handle: { value: string; replace: (next: string) => void };
}) {
  const [state, setState] = useState(initial);
  handle.value = state;
  handle.replace = setState;
  return (
    <>
      <MarkdownEditor
        label="Text"
        value={state}
        maxLength={maxLength}
        onChange={(next) => {
          spies.change(next);
          setState(next);
        }}
        onBlur={spies.blur}
        onSubmit={spies.submit}
      />
      <button type="button">elsewhere</button>
    </>
  );
}

function setup(initial: string, { maxLength = 1000 } = {}) {
  const spies = { change: vi.fn(), blur: vi.fn(), submit: vi.fn() };
  const handle = { value: initial, replace: (_: string) => {} };
  render(
    <MantineProvider {...providerProps} env="test">
      <Field initial={initial} maxLength={maxLength} spies={spies} handle={handle} />
    </MantineProvider>,
  );
  return { ...spies, value: () => handle.value, replace: (next: string) => handle.replace(next) };
}

const textbox = () => screen.findByRole("textbox", { name: "Text" }, { timeout: 10_000 });
const elsewhere = () => screen.getByRole("button", { name: "elsewhere" });

describe("MarkdownEditor", () => {
  it("changes nothing by opening, focusing and leaving", async () => {
    // Written differently by the editor, which must not show without an edit.
    const original = "* a\n* b\n\n| x |\n|---|\n| 1 |\n";
    const field = setup(original);
    const user = userEvent.setup();
    await user.click(await textbox());
    await user.click(elsewhere());
    expect(field.change).not.toHaveBeenCalled();
    expect(field.blur).toHaveBeenCalledTimes(1);
    expect(field.value()).toBe(original);
  });

  it("does not count using the toolbar as leaving", async () => {
    const field = setup("text");
    const user = userEvent.setup();
    await user.click(await textbox());
    await user.click(screen.getByRole("button", { name: "Tabelle" }));
    await waitFor(() => expect(field.value()).toContain("|"));
    await user.click(screen.getByRole("button", { name: "Überschrift" }));
    await user.click(await screen.findByRole("menuitem", { name: "Überschrift 2" }));
    expect(field.blur).not.toHaveBeenCalled();
  });

  it("reaches the toolbar by keyboard", async () => {
    const field = setup("- item");
    const user = userEvent.setup();
    const button = screen.findByRole("button", { name: "Aufgabenliste" });
    (await button).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(field.value()).toBe("- [ ] item"));
  });

  it("ticks task list items directly", async () => {
    const field = setup("- [ ] one\n- [x] two");
    await textbox();
    const [first] = await screen.findAllByRole("checkbox");
    await userEvent.click(first as HTMLElement);
    expect(field.value()).toBe("- [x] one\n- [x] two");
  });

  it("shows images as links and raw HTML as text", async () => {
    setup('![diagram](https://example.com/i.png) <b onclick="x()">bold</b>');
    const box = await textbox();
    expect(box.querySelector("img:not(.ProseMirror-separator)")).toBeNull();
    expect(box.querySelector("b")).toBeNull();
    expect(screen.getByText("diagram").getAttribute("href")).toBe("https://example.com/i.png");
    expect(box.textContent).toContain('<b onclick="x()">');
  });

  it("takes over a value from outside", async () => {
    const field = setup("before");
    const box = await textbox();
    field.replace("after");
    await waitFor(() => expect(box.textContent).toBe("after"));
    expect(field.change).not.toHaveBeenCalled();
  });

  it("keeps unsaved changes when switching and remembers the choice", async () => {
    const field = setup("- item");
    const user = userEvent.setup();
    await user.click(await textbox());
    await user.click(screen.getByRole("button", { name: "Aufgabenliste" }));
    await user.click(screen.getByRole("radio", { name: "Markdown" }));
    const source = screen.getByRole("textbox", { name: "Text" }) as HTMLTextAreaElement;
    expect(source.value).toBe("- [ ] item");
    await user.type(source, " more");
    expect(localStorage.getItem("leeroy.editorMode")).toBe("source");
    await user.click(screen.getByRole("radio", { name: "Formatiert" }));
    await waitFor(async () => expect((await textbox()).textContent).toBe("item more"));
    expect(field.value()).toBe("- [ ] item more");
    expect(field.blur).not.toHaveBeenCalled();
  });

  it("saves with Ctrl+Enter", async () => {
    const field = setup("text");
    const user = userEvent.setup();
    await user.click(await textbox());
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(field.submit).toHaveBeenCalledTimes(1);
    expect(field.change).not.toHaveBeenCalled();
  });

  it("submits the surrounding form with Ctrl+Enter, unless its button is disabled", async () => {
    const submit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    const form = (disabled: boolean) => (
      <MantineProvider {...providerProps} env="test">
        <form onSubmit={submit}>
          <MarkdownEditor label="Text" value="text" maxLength={10} onChange={() => {}} />
          <button type="submit" disabled={disabled}>
            save
          </button>
        </form>
      </MantineProvider>
    );
    const view = render(form(false));
    const user = userEvent.setup();
    await user.click(await textbox());
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(submit).toHaveBeenCalledTimes(1);
    view.rerender(form(true));
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("offers a shorter toolbar for comments", async () => {
    render(
      <MantineProvider {...providerProps} env="test">
        <MarkdownEditor
          compact
          hideLabel
          label="Text"
          value=""
          maxLength={10}
          onChange={() => {}}
        />
      </MantineProvider>,
    );
    await textbox();
    expect(screen.getByRole("button", { name: "Fett" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tabelle" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Überschrift" })).toBeNull();
  });

  it("counts from 90 % and keeps text above the limit", async () => {
    localStorage.setItem("leeroy.editorMode", "source");
    setup("12345678", { maxLength: 10 });
    const user = userEvent.setup();
    expect(screen.queryByText(/Zeichen/)).toBeNull();
    const source = screen.getByRole("textbox", { name: "Text" }) as HTMLTextAreaElement;
    await user.type(source, "9");
    expect(screen.getByText("9 von 10 Zeichen")).toBeTruthy();
    await user.type(source, "0ab");
    expect(source.value).toBe("1234567890ab");
    expect(screen.getByRole("alert").textContent).toContain("12 von 10");
  });
});

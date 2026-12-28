/**
 * Work item references in the editor (ADR 0114): found by the same rules as in shown text and
 * displayed by decorations only, so the document and its Markdown never change.
 */
import { findReferences, workItemIdFromUrl } from "@leeroy/core";
import type { Node } from "@milkdown/kit/prose/model";
import { type EditorState, Plugin } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import classes from "./editor.module.css";

export interface EditorReference {
  from: number;
  to: number;
  /** An identifier or, from a URL, an id. */
  target: string;
  written: string;
}

export interface ShownReference {
  /** The current identifier. */
  identifier: string;
  /** Where the work item is. */
  href: string;
  title: string;
  /** Status, type and "archived". */
  details: string;
  /** Changes when the icon does. */
  iconKey: string;
  renderIcon: (into: HTMLElement) => () => void;
}

/** What the editor and the React side share. */
export interface ReferenceStore {
  workspaceId: string;
  resolved: ReadonlyMap<string, ShownReference>;
  focused: boolean;
  listener: ((view: EditorView, previous: EditorState | null) => void) | null;
}

/** Opens the work item in a new tab, like other links in the editor: nothing typed is lost. */
export function openReference(store: ReferenceStore, target: string) {
  const href = store.resolved.get(target)?.href;
  if (href) window.open(href, "_blank", "noopener,noreferrer");
}

export function referencesIn(doc: Node, workspaceId: string): EditorReference[] {
  const found: EditorReference[] = [];
  doc.descendants((node, pos) => {
    if (node.type.spec.code) return false;
    if (!node.isText) return true;
    const text = node.text ?? "";
    const link = node.marks.find((m) => m.type.name === "link");
    if (link) {
      // A bare URL is a link whose text is its address.
      const id =
        link.attrs.href === text && workItemIdFromUrl(text, window.location.origin, workspaceId);
      if (id) found.push({ from: pos, to: pos + text.length, target: id, written: text });
    } else if (!node.marks.some((m) => m.type.name === "inlineCode")) {
      for (const match of findReferences(text))
        found.push({
          from: pos + match.start,
          to: pos + match.end,
          target: match.identifier,
          written: match.identifier,
        });
    }
    return true;
  });
  return found;
}

export const referenceAt = (doc: Node, pos: number, workspaceId: string) =>
  referencesIn(doc, workspaceId).find((r) => pos >= r.from && pos <= r.to);

function decorations(state: EditorState, store: ReferenceStore) {
  const all: Decoration[] = [];
  const { selection } = state;
  for (const ref of referencesIn(state.doc, store.workspaceId)) {
    const shown = store.resolved.get(ref.target);
    if (!shown) continue;
    // A former identifier or a URL is shown as the current identifier, except while the cursor
    // is in it: then the text is there to be edited.
    const editing = store.focused && selection.from <= ref.to && selection.to >= ref.from;
    const replaced = ref.written !== shown.identifier && !editing;
    const hint = `${shown.title}\n${shown.details}`;
    let dispose = () => {};
    all.push(
      Decoration.widget(
        ref.from,
        () => {
          const widget = document.createElement("span");
          widget.className = classes.referenceMark ?? "";
          widget.contentEditable = "false";
          widget.dataset.reference = ref.target;
          const icon = widget.appendChild(document.createElement("span"));
          icon.className = classes.referenceIcon ?? "";
          dispose = shown.renderIcon(icon);
          if (replaced) {
            widget.title = hint;
            const text = widget.appendChild(document.createElement("span"));
            text.className = classes.reference ?? "";
            text.textContent = shown.identifier;
          }
          return widget;
        },
        {
          side: -1,
          key: `${ref.target}:${shown.identifier}:${shown.iconKey}:${replaced}:${hint}`,
          destroy: () => dispose(),
        },
      ),
      Decoration.inline(ref.from, ref.to, {
        class: (replaced ? classes.referenceHidden : classes.reference) ?? "",
        title: hint,
        "data-reference": ref.target,
      }),
    );
  }
  return DecorationSet.create(state.doc, all);
}

export function referencePlugin(store: ReferenceStore) {
  const focus = (view: EditorView, focused: boolean) => {
    store.focused = focused;
    view.dispatch(view.state.tr.setMeta("references", true));
    return false;
  };
  return new Plugin({
    view: () => ({
      update: (view, previous) => store.listener?.(view, previous),
    }),
    props: {
      decorations: (state) => decorations(state, store),
      handleDOMEvents: {
        focus: (view) => focus(view, true),
        blur: (view) => focus(view, false),
      },
      handleClick: (view, pos, event) => {
        if (!event.metaKey && !event.ctrlKey) return false;
        const ref = referenceAt(view.state.doc, pos, store.workspaceId);
        if (!ref || !store.resolved.has(ref.target)) return false;
        openReference(store, ref.target);
        return true;
      },
    },
  });
}

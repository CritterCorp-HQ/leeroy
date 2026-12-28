/**
 * Mentions in the editor (ADR 0116): a link with the `mention:` scheme is one unit in the
 * document and is written back as the same link.
 */

import { mentionedUserId, mentionHref } from "@leeroy/core";
import type { Node } from "@milkdown/kit/prose/model";
import type { NodeView } from "@milkdown/kit/prose/view";
import { $nodeSchema, $remark } from "@milkdown/kit/utils";
import { type Member, mentionLook } from "../mentions/mention.tsx";

interface Mdast {
  type: string;
  value?: string;
  url?: string;
  children?: Mdast[] | undefined;
  userId?: string;
  label?: string;
}

const textOf = (node: Mdast): string => node.value ?? (node.children ?? []).map(textOf).join("");

/** Before the link mark sees them. */
const remarkMentions = $remark("mentions", () => () => (tree: unknown) => {
  const visit = (node: Mdast) => {
    node.children = node.children?.map((child): Mdast => {
      const userId = child.type === "link" ? mentionedUserId(child.url ?? "") : null;
      if (userId) return { type: "mention", userId, label: textOf(child) };
      visit(child);
      return child;
    });
  };
  visit(tree as Mdast);
});

const mentionSchema = $nodeSchema("mention", () => ({
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,
  attrs: { userId: { default: "" }, label: { default: "" } },
  parseDOM: [
    {
      tag: "span[data-mention]",
      getAttrs: (dom) => ({
        userId: (dom as HTMLElement).dataset.mention ?? "",
        label: (dom as HTMLElement).dataset.label ?? "",
      }),
    },
  ],
  toDOM: (node) => [
    "span",
    { "data-mention": node.attrs.userId, "data-label": node.attrs.label },
    node.attrs.label,
  ],
  parseMarkdown: {
    match: ({ type }) => type === "mention",
    runner: (state, node, type) => {
      state.addNode(type, { userId: node.userId as string, label: node.label as string });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "mention",
    runner: (state, node) => {
      state.addNode("link", [{ type: "text", value: node.attrs.label }], undefined, {
        url: mentionHref(node.attrs.userId),
      });
    },
  },
}));

export const mentionPlugins = [remarkMentions, mentionSchema].flat();
export const mentionNode = mentionSchema.node;
export const mentionType = mentionSchema.type;

/** What the node views need to show current names; the React side keeps it up to date. */
export interface MentionStore {
  members: readonly Member[] | undefined;
  myId: string | undefined;
  notAMember: string;
  redraw: Set<() => void>;
}

export const createMentionStore = (): MentionStore => ({
  members: undefined,
  myId: undefined,
  notAMember: "",
  redraw: new Set(),
});

export function mentionView(node: Node, store: MentionStore): NodeView {
  const dom = document.createElement("span");
  dom.contentEditable = "false";
  let current = node;
  const draw = () => {
    const { userId, label } = current.attrs;
    const look = mentionLook(userId, label, store.members, store.myId, store.notAMember);
    dom.textContent = look.text;
    dom.className = look.className;
    dom.title = look.title ?? "";
    // So that copying and pasting keeps the mention.
    dom.dataset.mention = userId;
    dom.dataset.label = label;
  };
  draw();
  store.redraw.add(draw);
  return {
    dom,
    update: (next) => {
      if (next.type !== current.type) return false;
      current = next;
      draw();
      return true;
    },
    ignoreMutation: () => true,
    destroy: () => store.redraw.delete(draw),
  };
}

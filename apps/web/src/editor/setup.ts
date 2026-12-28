/**
 * The Milkdown editor behind `MarkdownEditor` (ADR 0115): which syntax it knows and how it writes
 * Markdown. Kept apart from the React component so the round trip is testable on its own.
 */
import {
  defaultValueCtx,
  Editor,
  editorViewCtx,
  remarkStringifyOptionsCtx,
  rootCtx,
  serializerCtx,
} from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { clipboard } from "@milkdown/kit/plugin/clipboard";
import { history } from "@milkdown/kit/plugin/history";
import { commonmark, remarkPreserveEmptyLinePlugin } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import type { Node } from "@milkdown/kit/prose/model";
import { mentionPlugins } from "./mention-node.ts";

/** Without it, empty paragraphs would be written as `<br />`, which `MarkdownText` shows as text. */
const preset = commonmark.filter(
  (plugin) =>
    plugin !== remarkPreserveEmptyLinePlugin.plugin &&
    plugin !== remarkPreserveEmptyLinePlugin.options,
);

export function createEditor(
  root: HTMLElement,
  markdown: string,
  configure: (ctx: Ctx) => void = () => {},
) {
  return Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, markdown);
      // `---` stays a `---`, and lists keep the usual `-`.
      ctx.update(remarkStringifyOptionsCtx, (options) => ({
        ...options,
        rule: "-" as const,
        bullet: "-" as const,
      }));
      configure(ctx);
    })
    .use(preset)
    .use(gfm)
    .use(mentionPlugins)
    .use(history)
    .use(clipboard);
}

/** The document as Markdown, without the final newline the serializer adds. */
export const toMarkdown = (ctx: Ctx, doc: Node = ctx.get(editorViewCtx).state.doc) =>
  ctx.get(serializerCtx)(doc).replace(/\n+$/, "");

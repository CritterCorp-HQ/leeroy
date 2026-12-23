/**
 * Images in content from outside (GitHub, intakes) become links: an embedded image would tell
 * whoever hosts it the reader's IP address (LR-50, LR-54). Only the image syntax is rewritten; code and all other text stay
 * as they were written.
 */
import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";

interface Replacement {
  start: number;
  end: number;
  text: string;
}

const escapeLabel = (value: string) => value.replace(/[\\[\]]/g, "\\$&");
const destination = (url: string) => `<${url.replace(/[<>\s]/g, (c) => encodeURIComponent(c))}>`;

/** `<img src="…">` (GitHub's editor writes these) would show as raw text: make it a link too. */
const htmlImages = (html: string, inLink: boolean) =>
  html.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const alt = /\salt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const url = src?.[1] ?? src?.[2] ?? src?.[3];
    const label = escapeLabel(alt?.[1] || alt?.[2] || url || "image");
    return url && !inLink ? `[${label}](${destination(url)})` : label;
  });

export function imagesAsLinks(markdown: string): string {
  const replacements: Replacement[] = [];
  const visit = (node: Nodes | Root, inLink: boolean) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      if (node.type === "image") {
        const label = escapeLabel(node.alt || node.url || "image");
        // A link can't hold a link: the image of a badge becomes its text.
        replacements.push({
          start,
          end,
          text: inLink ? label : `[${label}](${destination(node.url)})`,
        });
        return;
      }
      if (node.type === "imageReference") {
        const label = escapeLabel(node.alt || node.label || "image");
        replacements.push({
          start,
          end,
          text: inLink ? label : `[${label}][${node.label ?? node.identifier}]`,
        });
        return;
      }
      if (node.type === "html") {
        const source = markdown.slice(start, end);
        const text = htmlImages(source, inLink);
        if (text !== source) replacements.push({ start, end, text });
        return;
      }
    }
    if ("children" in node)
      for (const child of node.children)
        visit(child, inLink || node.type === "link" || node.type === "linkReference");
  };
  visit(fromMarkdown(markdown), false);
  let result = markdown;
  for (const { start, end, text } of replacements.sort((a, b) => b.start - a.start))
    result = result.slice(0, start) + text + result.slice(end);
  return result;
}

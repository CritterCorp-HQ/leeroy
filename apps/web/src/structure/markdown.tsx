/**
 * Markdown for descriptions, rendered by react-markdown + remark-gfm. Raw HTML is never rendered
 * (no `rehype-raw`; it is shown as text), so descriptions can't inject markup — also once public
 * views show them. Links open in a new tab without a referrer.
 */
import { mentionedUserId } from "@leeroy/core";
import { Typography } from "@mantine/core";
import Markdown, { defaultUrlTransform, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { AnonymousMention, Mention } from "../mentions/mention.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { remarkWorkItemReferences, WorkItemReference } from "../work-items/references.tsx";

/** As much of hast as the plugin touches. */
interface Element {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { src?: unknown; alt?: unknown; href?: unknown };
  children?: Element[] | undefined;
}

/** Images of this instance are shown; `data:` ones carry their content and ask nobody. */
function isOwnImage(src: string) {
  if (src.startsWith("data:")) return true;
  try {
    return new URL(src, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * An image from elsewhere would tell its host who reads and when. The content security policy
 * blocks it; this shows its address as a link instead of a broken image.
 */
function externalImagesAsLinks() {
  const visit = (node: Element, inLink: boolean) => {
    node.children = node.children?.map((child): Element => {
      const src = String(child.properties?.src ?? "");
      if (child.tagName === "img" && !isOwnImage(src)) {
        const label: Element[] = [{ type: "text", value: String(child.properties?.alt || src) }];
        // A link can't hold a link; an address that was refused leaves only the text.
        return inLink || src === ""
          ? { type: "element", tagName: "span", properties: {}, children: label }
          : { type: "element", tagName: "a", properties: { href: src }, children: label };
      }
      visit(child, inLink || child.tagName === "a");
      return child;
    });
  };
  return (tree: unknown) => visit(tree as Element, false);
}

/** `mention:` is allowed for links, and no other scheme beyond the usual ones. */
const urlTransform = (url: string, key: string) =>
  key === "href" && mentionedUserId(url) ? url : defaultUrlTransform(url);

/** The text of a mention as stored, without formatting. */
const textOf = (node: Element): string => node.value ?? (node.children ?? []).map(textOf).join("");

export function MarkdownText({
  children,
  references = false,
}: {
  children: string;
  /**
   * Link work item identifiers (ADR 0114) and name mentioned members (ADR 0116). Only for signed-in members of a workspace; off by
   * default, so a public page can't inherit it by accident.
   */
  references?: boolean;
}) {
  return references ? (
    <LinkedMarkdown>{children}</LinkedMarkdown>
  ) : (
    <Rendered plugins={[remarkGfm]}>{children}</Rendered>
  );
}

function LinkedMarkdown({ children }: { children: string }) {
  const workspaceId = useWorkspaceId();
  return (
    <Rendered
      members
      plugins={[
        remarkGfm,
        [remarkWorkItemReferences, { origin: window.location.origin, workspaceId }],
      ]}
    >
      {children}
    </Rendered>
  );
}

function Rendered({
  children,
  plugins,
  members = false,
}: {
  children: string;
  plugins: NonNullable<Options["remarkPlugins"]>;
  /** The reader is a signed-in member: mentions name who is meant. */
  members?: boolean;
}) {
  return (
    <Typography>
      <Markdown
        remarkPlugins={plugins}
        rehypePlugins={[externalImagesAsLinks]}
        urlTransform={urlTransform}
        components={{
          a: ({ node, ...props }) => {
            const userId = mentionedUserId(props.href ?? "");
            if (!userId) return <a {...props} target="_blank" rel="noopener noreferrer nofollow" />;
            return members ? (
              <Mention userId={userId} label={textOf(node as Element)} />
            ) : (
              <AnonymousMention />
            );
          },
          span: ({ node: _node, children, ...props }) => {
            const target = (props as { "data-work-item"?: string })["data-work-item"];
            return target ? (
              <WorkItemReference target={target}>{children}</WorkItemReference>
            ) : (
              <span {...props}>{children}</span>
            );
          },
        }}
      >
        {children}
      </Markdown>
    </Typography>
  );
}

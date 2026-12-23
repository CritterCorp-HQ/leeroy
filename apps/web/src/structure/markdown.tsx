/**
 * Markdown for descriptions, rendered by react-markdown + remark-gfm. Raw HTML is never rendered
 * (no `rehype-raw`; it is shown as text), so descriptions can't inject markup — also once public
 * views show them. Links open in a new tab without a referrer.
 */
import { Typography } from "@mantine/core";
import Markdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { remarkWorkItemReferences, WorkItemReference } from "../work-items/references.tsx";

export function MarkdownText({
  children,
  references = false,
}: {
  children: string;
  /**
   * Link work item identifiers (ADR 0114). Only for signed-in members of a workspace; off by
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
}: {
  children: string;
  plugins: NonNullable<Options["remarkPlugins"]>;
}) {
  return (
    <Typography>
      <Markdown
        remarkPlugins={plugins}
        components={{
          a: ({ node: _node, ...props }) => (
            <a {...props} target="_blank" rel="noopener noreferrer nofollow" />
          ),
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

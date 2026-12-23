/**
 * Markdown for descriptions, rendered by react-markdown + remark-gfm. Raw HTML is never rendered
 * (no `rehype-raw`; it is shown as text), so descriptions can't inject markup — also once public
 * views show them. Links open in a new tab without a referrer.
 */
import { Box, Tabs, Text, Textarea, Typography } from "@mantine/core";
import { useTranslation } from "react-i18next";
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

/** A Markdown field: Write and Preview tabs. */
export function MarkdownEditor({
  quiet = false,
  value,
  onChange,
  onBlur,
  maxLength,
  label,
  minRows = 6,
  disabled,
  required,
  error,
  warning,
  references = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  maxLength: number;
  label?: string;
  quiet?: boolean;
  minRows?: number;
  disabled?: boolean;
  /** Marks the field as required (an asterisk). */
  required?: boolean;
  error?: string | undefined;
  /** An orange hint, e.g. "required field missing" on an existing work item. */
  warning?: string | undefined;
  /** As `MarkdownText`: link work items in the preview. */
  references?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Box>
      {label && (
        <Text size="sm" fw={500} mb={4}>
          {label}
          {required && " *"}
        </Text>
      )}
      <Tabs
        styles={{
          tab: { padding: "6px 12px" },
          list: {
            "--tabs-list-border-width": "1px",
            "--tab-border-color": "var(--mantine-color-gray-4)",
          },
        }}
        defaultValue="write"
        variant="outline"
      >
        <Tabs.List>
          <Tabs.Tab value="write">{t("markdown.write")}</Tabs.Tab>
          <Tabs.Tab value="preview">{t("markdown.preview")}</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="write" pt="xs">
          <Textarea
            variant={quiet ? "quiet" : "default"}
            autosize
            minRows={minRows}
            maxRows={24}
            maxLength={maxLength}
            value={value}
            disabled={disabled ?? false}
            placeholder={t("markdown.placeholder")}
            aria-label={label ?? t("markdown.write")}
            onChange={(e) => onChange(e.currentTarget.value)}
            {...(onBlur && { onBlur })}
          />
        </Tabs.Panel>
        <Tabs.Panel value="preview" pt="xs" mih={minRows * 24}>
          {value.trim() ? (
            <MarkdownText references={references}>{value}</MarkdownText>
          ) : (
            <Text c="dimmed" size="sm">
              {t("markdown.empty")}
            </Text>
          )}
        </Tabs.Panel>
      </Tabs>
      {error && (
        <Text size="xs" mt={4}>
          {error}
        </Text>
      )}
      {warning && (
        <Text size="xs" mt={4}>
          {warning}
        </Text>
      )}
    </Box>
  );
}

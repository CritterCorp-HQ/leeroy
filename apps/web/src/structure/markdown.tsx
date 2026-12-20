/**
 * Markdown for descriptions, rendered by react-markdown + remark-gfm. Raw HTML is never rendered
 * (no `rehype-raw`; it is shown as text), so descriptions can't inject markup — also once public
 * views show them. Links open in a new tab without a referrer.
 */
import { Box, Tabs, Text, Textarea, Typography } from "@mantine/core";
import { useTranslation } from "react-i18next";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function MarkdownText({ children }: { children: string }) {
  return (
    <Typography>
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, ...props }) => (
            <a {...props} target="_blank" rel="noopener noreferrer nofollow" />
          ),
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
            <MarkdownText>{value}</MarkdownText>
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

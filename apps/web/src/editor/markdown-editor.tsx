/**
 * A field for Markdown: formatted (Milkdown, loaded on demand) or as source. Markdown is what is
 * edited and stored either way (ADR 0102, ADR 0115).
 */
import {
  Box,
  Group,
  Loader,
  SegmentedControl,
  Text,
  Textarea,
  type TextareaProps,
} from "@mantine/core";
import { lazy, Suspense, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import classes from "./editor.module.css";
import type { References } from "./rich-text.tsx";
import { SourceWithMentions } from "./source-mentions.tsx";

const RichText = lazy(() => import("./rich-text.tsx"));

export type EditorMode = "formatted" | "source";
const MODE_KEY = "leeroy.editorMode";

const storedMode = (): EditorMode => {
  try {
    return localStorage.getItem(MODE_KEY) === "source" ? "source" : "formatted";
  } catch {
    return "formatted";
  }
};

function PlainSource({
  onChange,
  ...props
}: Omit<TextareaProps, "onChange"> & { onChange: (value: string) => void }) {
  return <Textarea {...props} onChange={(event) => onChange(event.currentTarget.value)} />;
}

/** Above this share of the limit the length is shown. */
const COUNTER_FROM = 0.9;

export function MarkdownEditor({
  value,
  onChange,
  onBlur,
  onSubmit,
  maxLength,
  label,
  minRows = 6,
  compact = false,
  hideLabel = false,
  placeholder,
  autoFocus = false,
  references,
  required,
  error,
  warning,
}: {
  value: string;
  onChange: (value: string) => void;
  /** The focus left the field as a whole, toolbar included. */
  onBlur?: () => void;
  /** Cmd/Ctrl+Enter. Without it, the surrounding form is submitted through its button. */
  onSubmit?: () => void;
  /**
   * Counts the Markdown. Typing beyond it is possible so that nothing is cut off; the caller
   * must not save a longer value.
   */
  maxLength: number;
  label: string;
  minRows?: number;
  /** A shorter toolbar, for comments. */
  compact?: boolean;
  /** The label only names the field for screen readers. */
  hideLabel?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  /**
   * Suggest and show work item references (ADR 0114), in the formatted view. Only where the
   * shown text links them: never for text that is public.
   */
  references?: References | undefined;
  /** Marks the field as required (an asterisk). */
  required?: boolean;
  error?: string | undefined;
  /** An orange hint, e.g. "required field missing" on an existing work item. */
  warning?: string | undefined;
}) {
  const { t } = useTranslation();
  const labelId = useId();
  const [mode, setMode] = useState(storedMode);
  // After switching, the new editor takes the focus the old one had.
  const [switched, setSwitched] = useState(false);
  const change = (next: string) => {
    setMode(next as EditorMode);
    setSwitched(true);
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      // Not remembered then.
    }
  };
  const modeSwitch = (
    <SegmentedControl
      size="xs"
      aria-label={t("markdown.mode")}
      data={[
        { value: "formatted", label: t("markdown.formatted") },
        { value: "source", label: t("markdown.source") },
      ]}
      value={mode}
      onChange={change}
    />
  );
  const tooLong = value.length > maxLength;
  const Source = references ? SourceWithMentions : PlainSource;
  return (
    <Box
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onBlur?.();
      }}
    >
      <Group justify={hideLabel ? "flex-end" : "space-between"} wrap="nowrap" mb={4}>
        <Text id={labelId} size="sm" fw={500} {...(hideLabel && { display: "none" })}>
          {label}
          {required && " *"}
        </Text>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: keeps the focus in the text */}
        <div onMouseDown={(event) => event.preventDefault()}>{modeSwitch}</div>
      </Group>
      <div
        className={classes.field}
        onKeyDownCapture={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
          // A click on the button respects what disables it.
          const button = event.currentTarget
            .closest("form")
            ?.querySelector<HTMLButtonElement>('button[type="submit"]');
          const submit = onSubmit ?? (button && (() => button.click()));
          if (!submit) return;
          event.preventDefault();
          event.stopPropagation();
          submit();
        }}
      >
        {mode === "formatted" ? (
          <Suspense
            fallback={
              <Group justify="center" mih={minRows * 24}>
                <Loader size="sm" />
              </Group>
            }
          >
            <RichText
              value={value}
              onChange={onChange}
              labelId={labelId}
              minRows={minRows}
              autoFocus={autoFocus || switched}
              compact={compact}
              placeholder={placeholder ?? t("markdown.placeholder")}
              references={references}
            />
          </Suspense>
        ) : (
          <Source
            variant="unstyled"
            px="sm"
            autosize
            minRows={minRows}
            maxRows={24}
            autoFocus={autoFocus || switched}
            value={value}
            placeholder={placeholder ?? t("markdown.placeholder")}
            aria-labelledby={labelId}
            onChange={onChange}
          />
        )}
      </div>
      {value.length >= maxLength * COUNTER_FROM && (
        <Text size="xs" mt={4} {...(tooLong ? { role: "alert" } : { c: "dimmed" })}>
          {t(tooLong ? "markdown.tooLong" : "markdown.count", {
            count: value.length,
            max: maxLength,
          })}
        </Text>
      )}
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

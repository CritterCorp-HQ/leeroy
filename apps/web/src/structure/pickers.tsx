/** Small pickers: color, emoji, labels. */

import { COLOR_NAMES, normalizeLabelName } from "@leeroy/core";
import {
  ActionIcon,
  Badge,
  Box,
  Button,
  CheckIcon,
  ColorSwatch,
  Group,
  Loader,
  Popover,
  ScrollArea,
  Stack,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { IconMoodSmile, IconPlus, IconX } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  EmojiPicker,
  type EmojiPickerListCategoryHeaderProps,
  type EmojiPickerListEmojiProps,
} from "frimousse";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import classes from "../theme.module.css";
import { quietBorder } from "../theme.ts";
import { colorVar, type Label, ok, queryKeys, useAccess, useLabels } from "./shared.tsx";

/** One of the 12 colors, or none (gray). */
export function ColorInput({
  value,
  onChange,
  label,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  label: string;
}) {
  const { t } = useTranslation();
  return (
    <Box>
      <Text size="sm" fw={500} mb={4}>
        {label}
      </Text>
      <Group gap={6}>
        <ColorSwatch
          component="button"
          type="button"
          color={colorVar(null)}
          size={26}
          aria-label={t("colors.none")}
          aria-pressed={value === null}
          onClick={() => onChange(null)}
        >
          {value === null && <CheckIcon size={12} color="white" />}
        </ColorSwatch>
        {COLOR_NAMES.map((color) => (
          <ColorSwatch
            key={color}
            component="button"
            type="button"
            color={colorVar(color)}
            size={26}
            aria-label={t(`colors.${color}`)}
            aria-pressed={value === color}
            onClick={() => onChange(color)}
          >
            {value === color && <CheckIcon size={12} color="white" />}
          </ColorSwatch>
        ))}
      </Group>
    </Box>
  );
}

const EmojiCategoryHeader = ({ category, ...props }: EmojiPickerListCategoryHeaderProps) => (
  <Text
    size="xs"
    fw={600}
    c="dimmed"
    px="xs"
    py={4}
    style={{ background: "var(--mantine-color-body)" }}
    {...props}
  >
    {category.label}
  </Text>
);

const EmojiButton = ({ emoji, ...props }: EmojiPickerListEmojiProps) => (
  <button
    type="button"
    {...props}
    style={{
      fontSize: 22,
      width: 36,
      height: 36,
      border: 0,
      borderRadius: "var(--mantine-radius-sm)",
      background: emoji.isActive ? "var(--mantine-color-default-hover)" : "transparent",
      cursor: "pointer",
    }}
  >
    {emoji.emoji}
  </button>
);

/** Set by the build (`emojibase.ts`); without it (tests) no data is needed. */
declare const __EMOJIBASE_URL__: string | undefined;
const EMOJIBASE_URL = typeof __EMOJIBASE_URL__ === "string" ? __EMOJIBASE_URL__ : "/emojibase";

/** An optional emoji, picked with frimousse inside a popover. */
export function EmojiInput({
  value,
  onChange,
  label,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  label: string;
}) {
  const { t, i18n } = useTranslation();
  const [opened, setOpened] = useState(false);
  return (
    <Box>
      <Text size="sm" fw={500} mb={4}>
        {label}
      </Text>
      <Group gap={4} wrap="nowrap">
        <Popover
          opened={opened}
          onChange={setOpened}
          withinPortal
          trapFocus
          position="bottom-start"
        >
          <Popover.Target>
            <Button
              variant="default"
              onClick={() => setOpened((o) => !o)}
              aria-label={t("emoji.choose")}
              leftSection={value ? undefined : <IconMoodSmile size={18} />}
              w={80}
            >
              {value ?? t("emoji.none")}
            </Button>
          </Popover.Target>
          <Popover.Dropdown p={0}>
            <EmojiPicker.Root
              emojibaseUrl={EMOJIBASE_URL}
              locale={i18n.language === "en" ? "en" : "de"}
              style={{ display: "flex", flexDirection: "column", width: 320, height: 340 }}
              onEmojiSelect={({ emoji }) => {
                onChange(emoji);
                setOpened(false);
              }}
            >
              <Box p="xs">
                <EmojiPicker.Search
                  placeholder={t("emoji.search")}
                  style={{
                    width: "100%",
                    padding: "6px 10px",
                    borderRadius: "var(--mantine-radius-sm)",
                    border: "1px solid var(--mantine-color-default-border)",
                    background: "var(--mantine-color-body)",
                    color: "var(--mantine-color-text)",
                    font: "inherit",
                  }}
                />
              </Box>
              <EmojiPicker.Viewport style={{ flex: 1, outline: "none" }}>
                <EmojiPicker.Loading>
                  <Group justify="center" p="md">
                    <Loader size="sm" />
                  </Group>
                </EmojiPicker.Loading>
                <EmojiPicker.Empty>
                  <Text c="dimmed" size="sm" p="md">
                    {t("emoji.empty")}
                  </Text>
                </EmojiPicker.Empty>
                <EmojiPicker.List
                  components={{ CategoryHeader: EmojiCategoryHeader, Emoji: EmojiButton }}
                />
              </EmojiPicker.Viewport>
            </EmojiPicker.Root>
          </Popover.Dropdown>
        </Popover>
        {value && (
          <ActionIcon
            variant="subtle"
            aria-label={t("emoji.remove")}
            onClick={() => onChange(null)}
          >
            <IconX size={16} />
          </ActionIcon>
        )}
      </Group>
    </Box>
  );
}

export function LabelBadge({
  compact,
  label,
  onRemove,
}: {
  compact?: boolean;
  label: Pick<Label, "name" | "color">;
  onRemove?: () => void;
}) {
  return (
    <Badge
      variant={compact ? "compact" : "light"}
      bg={colorVar(label.color, 2)}
      tt="none"
      fw={500}
      rightSection={
        onRemove ? (
          <ActionIcon
            size="xs"
            variant="transparent"
            color="inherit"
            onClick={onRemove}
            aria-label="×"
          >
            <IconX size={10} />
          </ActionIcon>
        ) : undefined
      }
    >
      {label.name}
    </Badge>
  );
}

/** Choose labels of the workspace; editors can create a new one from what they typed. */
export function LabelPicker({
  quiet = false,
  value,
  onChange,
  disabled,
}: {
  quiet?: boolean;
  value: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const { canWrite } = useAccess();
  const labels = useLabels();
  const [opened, setOpened] = useState(false);
  const [search, setSearch] = useState("");

  const all = labels.data ?? [];
  const query = search.trim().toLowerCase();
  const visible = all.filter((label) => label.name.toLowerCase().includes(query));
  const normalized = normalizeLabelName(search);
  const exists = all.some((label) => label.name.toLowerCase() === normalized?.toLowerCase());

  const create = useMutation({
    mutationFn: async (name: string) =>
      ok(
        await api.workspaces[":workspaceId"].labels.$post({
          param: { workspaceId },
          json: { name },
        }),
        t,
      ),
    onSuccess: async (label) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.labels(workspaceId) });
      setSearch("");
      onChange([...value, label.id]);
    },
  });

  const toggle = (id: string) =>
    onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  const chosen = all.filter((label) => value.includes(label.id));

  return (
    <Popover opened={opened} onChange={setOpened} withinPortal position="bottom-start" width={260}>
      <Popover.Target>
        <UnstyledButton
          className={quiet ? classes.quiet : undefined}
          disabled={disabled}
          onClick={() => setOpened((o) => !o)}
          aria-label={t("labels.choose")}
          style={{
            width: "100%",
            minHeight: 36,
            padding: quiet ? "4px 8px" : "4px 12px",
            border: quiet ? quietBorder : "var(--house-rule)",
            borderRadius: quiet ? "var(--mantine-radius-sm)" : "var(--mantine-radius-default)",
          }}
        >
          {chosen.length === 0 ? (
            <Text c="dimmed" size="sm">
              {t("labels.none")}
            </Text>
          ) : (
            <Group gap={4}>
              {chosen.map((label) => (
                <LabelBadge compact={quiet} key={label.id} label={label} />
              ))}
            </Group>
          )}
        </UnstyledButton>
      </Popover.Target>
      <Popover.Dropdown p="xs">
        <Stack gap="xs">
          <TextInput
            size="xs"
            data-autofocus
            placeholder={t("labels.search")}
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
          />
          <ScrollArea.Autosize mah={220}>
            <Stack gap={2}>
              {visible.map((label) => (
                <Tooltip
                  key={label.id}
                  label={label.description}
                  disabled={!label.description}
                  position="left"
                  multiline
                  maw={260}
                >
                  <UnstyledButton
                    onClick={() => toggle(label.id)}
                    p={6}
                    style={{ borderRadius: "var(--mantine-radius-sm)" }}
                  >
                    <Group gap="xs" wrap="nowrap">
                      <span
                        style={{
                          width: 10,
                          height: 10,
                          borderRadius: "50%",
                          background: colorVar(label.color),
                          flexShrink: 0,
                        }}
                      />
                      <Text size="sm" style={{ flex: 1 }} lineClamp={1}>
                        {label.name}
                      </Text>
                      {value.includes(label.id) && <CheckIcon size={12} />}
                    </Group>
                  </UnstyledButton>
                </Tooltip>
              ))}
              {visible.length === 0 && !normalized && (
                <Text c="dimmed" size="sm" p={6}>
                  {t("labels.noneYet")}
                </Text>
              )}
            </Stack>
          </ScrollArea.Autosize>
          {canWrite && normalized && !exists && (
            <Button
              size="compact-sm"
              variant="light"
              leftSection={<IconPlus size={14} />}
              loading={create.isPending}
              onClick={() => create.mutate(normalized)}
            >
              {t("labels.createNamed", { name: normalized })}
            </Button>
          )}
          {create.isError && <Text size="xs">{create.error.message}</Text>}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

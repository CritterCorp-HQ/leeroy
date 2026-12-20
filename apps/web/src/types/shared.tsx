/** What the type, status and weight scale screens share. */
import { COLOR_NAMES, prefillStepMapping, TYPE_ICONS } from "@leeroy/core";
import {
  Alert,
  Box,
  Button,
  CheckIcon,
  ColorSwatch,
  Group,
  Modal,
  Select,
  Stack,
  Text,
  UnstyledButton,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconCircle,
  IconCircleCheck,
  IconCircleDashed,
  IconCircleHalf2,
  IconCircleX,
} from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../i18n/format.ts";
import {
  colorVar,
  formatStep,
  type ScaleView,
  TYPE_ICON_COMPONENTS,
} from "../structure/shared.tsx";

/** A response with its body; unlike `ok` it keeps error bodies for the dialogs that need them. */
export async function raw(res: { ok: boolean; status: number; json(): Promise<unknown> }) {
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { ok: res.ok, status: res.status, body: body ?? {} };
}
export type Raw = Awaited<ReturnType<typeof raw>>;

/** Plane's group icons: dashed circle, empty circle, half circle, check, x. */
const GROUP_ICONS = {
  backlog: IconCircleDashed,
  unstarted: IconCircle,
  started: IconCircleHalf2,
  completed: IconCircleCheck,
  cancelled: IconCircleX,
} as const;

export function GroupIcon({
  group,
  color,
  size = 16,
}: {
  group: keyof typeof GROUP_ICONS;
  color: string;
  size?: number;
}) {
  const Icon = GROUP_ICONS[group];
  return <Icon size={size} stroke={1.75} color={colorVar(color, 8)} style={{ flexShrink: 0 }} />;
}

/** One of the curated type icons. */
export function IconPicker({
  value,
  onChange,
  label,
  color,
}: {
  value: string;
  onChange: (icon: string) => void;
  label: string;
  color: string;
}) {
  return (
    <Box>
      <Text size="sm" fw={500} mb={4}>
        {label}
      </Text>
      <Group gap={4}>
        {TYPE_ICONS.map((name) => {
          const Icon = TYPE_ICON_COMPONENTS[name];
          if (!Icon) return null;
          const selected = name === value;
          return (
            <UnstyledButton
              key={name}
              type="button"
              aria-label={name.replace(/^Icon/, "")}
              aria-pressed={selected}
              onClick={() => onChange(name)}
              style={{
                padding: 6,
                borderRadius: "var(--mantine-radius-sm)",
                border: `1px solid ${
                  selected ? colorVar(color) : "var(--mantine-color-default-border)"
                }`,
                display: "flex",
              }}
            >
              <Icon size={18} stroke={1.75} color={selected ? colorVar(color) : undefined} />
            </UnstyledButton>
          );
        })}
      </Group>
    </Box>
  );
}

/** One of the 12 Mantine colors (a type always has one). */
export function TypeColorInput({
  value,
  onChange,
  label,
  extra,
}: {
  value: string;
  onChange: (color: string) => void;
  label: string;
  /** Also offered: gray and dark, for statuses. */
  extra?: readonly string[];
}) {
  return (
    <Box>
      <Text size="sm" fw={500} mb={4}>
        {label}
      </Text>
      <Group gap={6}>
        {[...COLOR_NAMES, ...(extra ?? [])].map((name) => (
          <ColorSwatch
            key={name}
            component="button"
            type="button"
            color={colorVar(name)}
            size={24}
            aria-label={name}
            aria-pressed={value === name}
            onClick={() => onChange(name)}
          >
            {value === name && <CheckIcon size={11} color="white" />}
          </ColorSwatch>
        ))}
      </Group>
    </Box>
  );
}

export interface StepUse {
  stepId: string;
  count: number;
  noneAllowed: boolean;
}

/**
 * "Where do these weights go?": every step in use of the old scale needs a step of the new one
 * (prefilled by label, then number) or none. Used wherever a scale changes (LR-17).
 */
export function MappingDialog({
  opened,
  title,
  body,
  uses,
  oldSteps,
  newSteps,
  pending,
  error,
  confirmLabel,
  onClose,
  onConfirm,
}: {
  opened: boolean;
  title: string;
  body: string;
  uses: StepUse[];
  oldSteps: ScaleView["steps"];
  newSteps: ScaleView["steps"];
  pending?: boolean | undefined;
  error?: string | undefined;
  confirmLabel: string;
  onClose: () => void;
  onConfirm: (mapping: Record<string, string | null>) => void;
}) {
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={<Text fw={600}>{title}</Text>}
      keepMounted={false}
    >
      <MappingForm
        body={body}
        uses={uses}
        oldSteps={oldSteps}
        newSteps={newSteps}
        pending={pending}
        error={error}
        confirmLabel={confirmLabel}
        onClose={onClose}
        onConfirm={onConfirm}
      />
    </Modal>
  );
}

function MappingForm({
  body,
  uses,
  oldSteps,
  newSteps,
  pending,
  error,
  confirmLabel,
  onClose,
  onConfirm,
}: Omit<Parameters<typeof MappingDialog>[0], "opened" | "title">) {
  const { t } = useTranslation();
  const { locale } = useFormat();
  const [mapping, setMapping] = useState<Record<string, string | null>>(() =>
    Object.fromEntries(
      Object.entries(
        prefillStepMapping(
          oldSteps.filter((s) => uses.some((u) => u.stepId === s.id)),
          newSteps,
        ),
      ).map(([id, target]) => [
        id,
        target ??
          (uses.find((u) => u.stepId === id)?.noneAllowed ? null : (newSteps[0]?.id ?? null)),
      ]),
    ),
  );
  const none = "__none__";
  const complete = uses.every(
    (u) => mapping[u.stepId] !== undefined && (mapping[u.stepId] !== null || u.noneAllowed),
  );
  return (
    <Stack gap="md">
      <Text size="sm">{body}</Text>
      {uses.map((use) => {
        const old = oldSteps.find((s) => s.id === use.stepId);
        return (
          <Select
            key={use.stepId}
            label={t("scales.mappingStep", {
              step: old ? formatStep(old, { unit: "" }, locale).main : "?",
              count: use.count,
            })}
            allowDeselect={false}
            data={[
              ...(use.noneAllowed ? [{ value: none, label: t("scales.noWeight") }] : []),
              ...newSteps.map((s) => ({ value: s.id, label: s.label })),
            ]}
            value={mapping[use.stepId] ?? (use.noneAllowed ? none : null)}
            onChange={(value) =>
              setMapping((m) => ({ ...m, [use.stepId]: value === none ? null : value }))
            }
          />
        );
      })}
      {error && (
        <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
          {error}
        </Alert>
      )}
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button loading={pending ?? false} disabled={!complete} onClick={() => onConfirm(mapping)}>
          {confirmLabel}
        </Button>
      </Group>
    </Stack>
  );
}

/** A yes/no dialog that lists what will be cleared or converted, with the numbers. */
export function ConfirmDialog({
  opened,
  title,
  children,
  confirmLabel,
  color = "danger",
  pending,
  error,
  onClose,
  onConfirm,
}: {
  opened: boolean;
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  color?: string;
  pending?: boolean | undefined;
  error?: string | undefined;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal opened={opened} onClose={onClose} title={<Text fw={600}>{title}</Text>}>
      <Stack gap="md">
        {children}
        {error && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {error}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button color={color} loading={pending ?? false} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Pickers that change one property of a work item in place (status, priority, assignee). */
import { PRIORITIES, type Priority } from "@leeroy/core";
import { Group, Menu, Text, UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconFlag, IconUserOff } from "@tabler/icons-react";
import type { ComponentPropsWithRef, MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MemberAvatar } from "../account/member-avatar.tsx";
import { colorVar, type Member, type Status, StatusLabel } from "../structure/shared.tsx";
import classes from "../theme.module.css";
import { quietBorder } from "../theme.ts";

export const PRIORITY_COLORS: Record<Priority, string> = {
  urgent: "red",
  high: "orange",
  medium: "yellow",
  low: "blue",
  none: "gray",
};

export function PriorityIcon({ priority, size = 16 }: { priority: Priority; size?: number }) {
  return (
    <IconFlag
      size={size}
      stroke={1.75}
      color={colorVar(PRIORITY_COLORS[priority], priority === "none" ? 6 : 8)}
      fill={priority === "urgent" ? colorVar("red") : "none"}
    />
  );
}

/**
 * A trigger that doesn't open the row it sits in. `Menu.Target` hands its child the ref and the
 * click handler that open the menu, so they must reach the button.
 */
function Trigger({
  children,
  label,
  field,
  onClick,
  ...rest
}: {
  children: ReactNode;
  label: string;
  /** Looks like an input (border, full width) so it reads as changeable. */
  field?: boolean;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
} & Omit<ComponentPropsWithRef<"button">, "onClick" | "children" | "style">) {
  return (
    <UnstyledButton
      {...rest}
      className={field ? classes.quiet : undefined}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.(e);
      }}
      style={
        field
          ? {
              borderRadius: "var(--mantine-radius-sm)",

              border: quietBorder,
              padding: "6px 10px",
              width: "100%",
            }
          : { borderRadius: "var(--mantine-radius-sm)", padding: "2px 4px" }
      }
    >
      {children}
    </UnstyledButton>
  );
}

export function StatusMenu({
  statuses,
  value,
  onChange,
  disabled,
}: {
  statuses: Status[];
  value: string;
  onChange: (statusId: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const current = statuses.find((s) => s.id === value);
  const label = current ? <StatusLabel status={current} /> : null;
  if (disabled) return label;
  return (
    <Menu withinPortal position="bottom-start">
      <Menu.Target>
        <Trigger label={t("workItems.status")}>{label}</Trigger>
      </Menu.Target>
      <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
        {statuses.map((status) => (
          <Menu.Item
            key={status.id}
            onClick={() => status.id !== value && onChange(status.id)}
            fw={status.id === value ? 600 : undefined}
          >
            <StatusLabel status={status} />
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

export function PriorityMenu({
  value,
  onChange,
  disabled,
  withLabel,
}: {
  value: Priority;
  onChange: (priority: Priority) => void;
  disabled?: boolean;
  withLabel?: boolean;
}) {
  const { t } = useTranslation();
  const label = (
    <Group gap={6} wrap="nowrap" justify={withLabel ? "space-between" : undefined}>
      <Group gap={6} wrap="nowrap">
        <PriorityIcon priority={value} />
        {withLabel && <Text size="sm">{t(`priority.${value}`)}</Text>}
      </Group>
      {withLabel && !disabled && <IconChevronDown size={14} />}
    </Group>
  );
  if (disabled) return label;
  return (
    <Menu withinPortal position="bottom-start">
      <Menu.Target>
        <Trigger label={t("workItems.priority")} field={withLabel === true}>
          {label}
        </Trigger>
      </Menu.Target>
      <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
        {PRIORITIES.map((priority) => (
          <Menu.Item
            key={priority}
            leftSection={<PriorityIcon priority={priority} />}
            onClick={() => priority !== value && onChange(priority)}
            fw={priority === value ? 600 : undefined}
          >
            {t(`priority.${priority}`)}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

export { MemberAvatar };

/**
 * Owners and editors can be assigned; someone downgraded to viewer stays on the work item they
 * already have, marked as such.
 */
export function AssigneeMenu({
  members,
  value,
  onChange,
  disabled,
  withName,
}: {
  members: Member[];
  value: string | null;
  onChange: (userId: string | null) => void;
  disabled?: boolean;
  withName?: boolean;
}) {
  const { t } = useTranslation();
  const current = members.find((m) => m.userId === value);
  const assignable = members.filter((m) => m.role !== "viewer");
  const display = (
    <Group gap={6} wrap="nowrap" justify={withName ? "space-between" : undefined}>
      <Group gap={6} wrap="nowrap">
        <MemberAvatar compact={!withName} member={current} />
        {withName && (
          <Text size="sm" {...(!current && { c: "dimmed" })}>
            {current
              ? current.role === "viewer"
                ? `${current.name} (${t("roles.viewer")})`
                : current.name
              : t("workItems.unassigned")}
          </Text>
        )}
      </Group>
      {withName && !disabled && <IconChevronDown size={14} />}
    </Group>
  );
  if (disabled) return display;
  return (
    <Menu withinPortal position="bottom-start">
      <Menu.Target>
        <Trigger label={t("workItems.assignee")} field={withName === true}>
          {display}
        </Trigger>
      </Menu.Target>
      <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
        <Menu.Item
          leftSection={<IconUserOff size={14} />}
          onClick={() => value !== null && onChange(null)}
        >
          {t("workItems.unassigned")}
        </Menu.Item>
        {assignable.map((member) => (
          <Menu.Item
            key={member.userId}
            leftSection={<MemberAvatar member={member} size={20} />}
            onClick={() => member.userId !== value && onChange(member.userId)}
            fw={member.userId === value ? 600 : undefined}
          >
            {member.name}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

export function WeightBadge({ label }: { label: string }) {
  return (
    <Text size="xs" fw={500} ta="right" style={{ fontVariantNumeric: "tabular-nums" }}>
      {label}
    </Text>
  );
}

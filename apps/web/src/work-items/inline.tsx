/** Pickers that change one property of a work item in place (status, priority, assignee). */
import { PRIORITIES, type Priority } from "@leeroy/core";
import { Avatar, Badge, Group, Menu, Text, UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconFlag, IconUserOff } from "@tabler/icons-react";
import type { ComponentPropsWithRef, MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { colorVar, type Member, type Status, StatusLabel } from "../structure/shared.tsx";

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
      color={colorVar(PRIORITY_COLORS[priority], priority === "none" ? 4 : 6)}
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
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.(e);
      }}
      style={
        field
          ? {
              borderRadius: "var(--mantine-radius-sm)",
              border: "1px solid var(--mantine-color-default-border)",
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

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

export function MemberAvatar({
  member,
  size = 24,
}: {
  member: Pick<Member, "name"> | undefined;
  size?: number;
}) {
  if (!member) return <Avatar size={size} radius="xl" variant="default" />;
  return (
    <Avatar size={size} radius="xl" color="blue" title={member.name}>
      {initials(member.name)}
    </Avatar>
  );
}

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
        <MemberAvatar member={current} />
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
    <Badge variant="outline" color="gray" size="sm" tt="none">
      {label}
    </Badge>
  );
}

/** The two-line layout of a work item row on phones (below the `sm` breakpoint). */
import { Badge, Box, Group, Text, Tooltip } from "@mantine/core";
import { IconBan } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { LabelBadge } from "../structure/pickers.tsx";
import {
  type Label,
  type Member,
  type Status,
  StatusDot,
  TypeIcon,
  type WorkItem,
  type WorkItemType,
} from "../structure/shared.tsx";
import { Identifier } from "./identifier.tsx";
import { MemberAvatar, PriorityIcon } from "./inline.tsx";
import { splitVisibleLabels } from "./visible-labels.ts";

export function MobileRowContent({
  item,
  type,
  status,
  labels,
  assignee,
}: {
  item: WorkItem;
  type: WorkItemType;
  status: Status;
  labels: Label[];
  assignee: Member | undefined;
}) {
  const { t } = useTranslation();
  const { visible, rest } = splitVisibleLabels(labels);
  return (
    <Box style={{ flex: 1, minWidth: 0 }}>
      <Text size="sm" lineClamp={2}>
        {item.title}
      </Text>
      <Group gap={8} wrap="nowrap" mt={4}>
        <TypeIcon type={type} />
        <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
          <Identifier value={item.identifier} />
        </Text>
        <Tooltip label={status.name} events={{ hover: true, focus: false, touch: true }}>
          <span
            role="img"
            aria-label={status.name}
            style={{ display: "inline-flex", flexShrink: 0 }}
          >
            <StatusDot status={status} />
          </span>
        </Tooltip>
        {item.priority !== "none" && (
          <span style={{ display: "inline-flex", flexShrink: 0 }}>
            <PriorityIcon priority={item.priority} size={14} />
          </span>
        )}
        {item.blocked && (
          <IconBan
            size={14}
            color="var(--cc-ink)"
            aria-label={t("relations.blockedIcon")}
            style={{ flexShrink: 0 }}
          />
        )}
        <Group gap={4} wrap="nowrap" style={{ minWidth: 0, overflow: "hidden" }}>
          {visible.map((label) => (
            <LabelBadge compact key={label.id} label={label} />
          ))}
        </Group>
        {rest.length > 0 && (
          <Tooltip
            label={t("workItems.moreLabels", { names: rest.map((l) => l.name).join(", ") })}
            events={{ hover: true, focus: false, touch: true }}
          >
            <Badge
              bg="gray.1"
              variant="compact"
              tt="none"
              fw={500}
              style={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}
            >
              +{rest.length}
            </Badge>
          </Tooltip>
        )}
        <Box ml="auto" style={{ flexShrink: 0 }}>
          <MemberAvatar compact member={assignee} size={20} />
        </Box>
      </Group>
    </Box>
  );
}

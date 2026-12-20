/** One work item as a row of a list (area page, project page). */
import { ActionIcon, Box, Group, Menu, Text, useMantineTheme } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconArchive, IconBan, IconDots, IconX } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../i18n/format.ts";
import { ProjectIcon, todayDate, useProjects } from "../projects/shared.tsx";
import { LabelBadge } from "../structure/pickers.tsx";
import {
  type SubArea,
  TypeIcon,
  useEffectiveScaleOf,
  useLabels,
  useMembers,
  useWorkItemTypes,
  type WorkItem,
} from "../structure/shared.tsx";
import { AssigneeMenu, PriorityMenu, StatusMenu, WeightBadge } from "./inline.tsx";
import { MobileRowContent } from "./mobile-row.tsx";
import { useArchiveWorkItem, useUpdateWorkItem } from "./mutations.ts";

export function WorkItemRow({
  item,
  first,
  subAreas = [],
  writable,
  showProject = true,
  depth = 0,
  onOpen,
  onRemoveFromProject,
}: {
  item: WorkItem;
  /** The first row of a list has no top border. */
  first: boolean;
  subAreas?: SubArea[];
  writable: boolean;
  /** The project page leaves the project out: every row has it. */
  showProject?: boolean;
  /** Nesting level under a parent shown above (views with nested sub-work items). */
  depth?: number;
  onOpen: () => void;
  /** Set on the project page for owners and editors: "Remove from project" in the row menu. */
  onRemoveFromProject?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const { calendarDate } = useFormat();
  const types = useWorkItemTypes();
  const members = useMembers();
  const labels = useLabels();
  const projects = useProjects(false);
  const archivedProjects = useProjects(true);
  const update = useUpdateWorkItem();
  const archive = useArchiveWorkItem();
  const theme = useMantineTheme();
  const mobile = useMediaQuery(`(max-width: calc(${theme.breakpoints.sm} - 0.02em))`, false, {
    getInitialValueInEffect: false,
  });

  const type = types.data?.find((x) => x.id === item.typeId);
  const scale = useEffectiveScaleOf(item.areaId, type);
  const status = type?.statuses.find((s) => s.id === item.statusId);
  if (!type || !status) return null;

  const weight = scale?.steps.find((s) => s.id === item.weightStepId);
  const sub = item.subAreaId ? subAreas.find((s) => s.id === item.subAreaId) : undefined;
  const project =
    showProject && item.projectId
      ? [...(projects.data ?? []), ...(archivedProjects.data ?? [])].find(
          (p) => p.id === item.projectId,
        )
      : undefined;
  const overdue =
    item.dueDate !== null &&
    item.dueDate < todayDate() &&
    !["completed", "cancelled"].includes(status.group);
  const archivable = status.group === "completed" || status.group === "cancelled";
  const labelById = new Map((labels.data ?? []).map((l) => [l.id, l]));

  return (
    <Group
      role="button"
      tabIndex={0}
      gap="sm"
      wrap="nowrap"
      px="sm"
      py={8}
      {...(depth > 0 && { pl: `calc(var(--mantine-spacing-sm) + ${depth * 20}px)` })}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onOpen();
        }
      }}
      style={{
        cursor: "pointer",
        borderTop: first ? undefined : "1px solid var(--mantine-color-default-border)",
      }}
    >
      {mobile ? (
        <MobileRowContent
          item={item}
          type={type}
          status={status}
          labels={item.labelIds.flatMap((id) => labelById.get(id) ?? [])}
          assignee={members.data?.find((m) => m.userId === item.assigneeId)}
        />
      ) : (
        <>
          <TypeIcon type={type} />
          <Text
            size="xs"
            c="dimmed"
            w={64}
            style={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}
          >
            {item.identifier}
          </Text>
          <Text size="sm" style={{ flex: 1, minWidth: 0 }} truncate>
            {item.title}
          </Text>
          {item.childCount > 0 && (
            <Text
              size="xs"
              c="dimmed"
              style={{ flexShrink: 0 }}
              title={t("relations.progress", {
                done: item.childCompletedCount,
                total: item.childCount,
              })}
            >
              {item.childCompletedCount}/{item.childCount}
            </Text>
          )}
          {item.blocked && (
            <IconBan
              size={14}
              color="var(--cc-ink)"
              aria-label={t("relations.blockedIcon")}
              style={{ flexShrink: 0 }}
            >
              <title>{t("relations.blockedIcon")}</title>
            </IconBan>
          )}
          <Group gap={6} wrap="nowrap" visibleFrom="md">
            {item.labelIds.map((id) => {
              const label = labelById.get(id);
              return label ? <LabelBadge key={id} label={label} /> : null;
            })}
          </Group>
          {project && (
            <Group gap={4} wrap="nowrap" visibleFrom="md" maw={160}>
              <ProjectIcon area={project} size={14} />
              <Text size="xs" {...(project.archivedAt && { c: "dimmed" })} truncate>
                {project.archivedAt
                  ? t("projects.archivedMark", { name: project.name })
                  : project.name}
              </Text>
            </Group>
          )}
          {sub && (
            <Text
              size="xs"
              {...(sub.archivedAt && { c: "dimmed" })}
              visibleFrom="md"
              truncate
              maw={120}
            >
              {sub.name}
              {sub.archivedAt ? ` (${t("areas.archived")})` : ""}
            </Text>
          )}
          {weight && (
            <Box visibleFrom="md">
              <WeightBadge label={weight.label} />
            </Box>
          )}
          {item.dueDate && (
            <Text
              size="xs"
              c={overdue ? "black" : "dimmed"}
              bg={overdue ? "warning" : "transparent"}
              fw={overdue ? 600 : undefined}
              visibleFrom="sm"
              style={{ flexShrink: 0 }}
            >
              {calendarDate(item.dueDate)}
            </Text>
          )}
          <Box visibleFrom="sm">
            <PriorityMenu
              value={item.priority}
              disabled={!writable}
              onChange={(priority) => update.mutate({ id: item.id, patch: { priority } })}
            />
          </Box>
          <StatusMenu
            statuses={type.statuses}
            value={item.statusId}
            disabled={!writable}
            onChange={(statusId) => update.mutate({ id: item.id, patch: { statusId } })}
          />
          <AssigneeMenu
            members={members.data ?? []}
            value={item.assigneeId}
            disabled={!writable}
            onChange={(assigneeId) => update.mutate({ id: item.id, patch: { assigneeId } })}
          />
        </>
      )}
      {onRemoveFromProject && (
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              size="sm"
              aria-label={t("areas.actions")}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <IconDots size={16} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={<IconX size={14} />} onClick={onRemoveFromProject}>
              {t("projects.removeFromProject")}
            </Menu.Item>
            <Menu.Item
              leftSection={<IconArchive size={14} />}
              disabled={!archivable}
              onClick={() => archive.mutate({ id: item.id, archive: true })}
            >
              {t("workItems.archive")}
            </Menu.Item>
            {!archivable && (
              <Text size="xs" c="dimmed" px="sm" py={4} maw={260}>
                {t("workItems.archiveDisabled")}
              </Text>
            )}
          </Menu.Dropdown>
        </Menu>
      )}
    </Group>
  );
}

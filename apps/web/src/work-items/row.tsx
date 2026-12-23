/** One work item as a row of a list (area, project and milestone page). */
import { addDays } from "@leeroy/core";
import { ActionIcon, Box, Group, Menu, Text, useMantineTheme } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
  IconAlertTriangle,
  IconArchive,
  IconBan,
  IconClock,
  IconDots,
  IconX,
} from "@tabler/icons-react";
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
import { Identifier } from "./identifier.tsx";
import { AssigneeMenu, PriorityMenu, StatusMenu, SubAreaBadge, WeightBadge } from "./inline.tsx";
import { MobileRowContent } from "./mobile-row.tsx";
import { useArchiveWorkItem, useUpdateWorkItem } from "./mutations.ts";
import classes from "./row.module.css";

export function WorkItemRow({
  item,
  subAreas = [],
  writable,
  showProject = true,
  depth = 0,
  onOpen,
  onRemoveFromProject,
  onRemoveFromMilestone,
}: {
  item: WorkItem;
  subAreas?: SubArea[];
  writable: boolean;
  /** The project page leaves the project out: every row has it. */
  showProject?: boolean;
  /** Nesting level under a parent shown above (views with nested sub-work items). */
  depth?: number;
  onOpen: () => void;
  /** Set on the project page for owners and editors: "Remove from project" in the row menu. */
  onRemoveFromProject?: (() => void) | undefined;
  /** The same on a milestone page: "Remove from milestone". */
  onRemoveFromMilestone?: (() => void) | undefined;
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
  const archivable = status.group === "completed" || status.group === "cancelled";
  const deadline = archivable ? null : item.dueDate;
  const today = deadline && todayDate();
  const overdue = deadline && today && deadline < today;
  const dueSoon = deadline && today && deadline <= addDays(today, 1);
  const labelById = new Map((labels.data ?? []).map((l) => [l.id, l]));

  return (
    <Group
      className={classes.row}
      role="button"
      tabIndex={0}
      gap="sm"
      wrap="nowrap"
      px="sm"
      py={5}
      {...(depth > 0 && {
        pl: `calc(var(--mantine-spacing-sm) + ${Math.min(depth * 20, mobile ? 40 : 160)}px)`,
      })}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onOpen();
        }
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
          <Text size="xs" c="dimmed" w={64} style={{ flexShrink: 0 }}>
            <Identifier value={item.identifier} />
          </Text>
          <Text size="sm" style={{ flex: 1, minWidth: 0 }} truncate>
            {item.title}
          </Text>
          {item.childCount > 0 && (
            <Text
              size="xs"
              c="dimmed"
              style={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}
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
          <Group
            gap={6}
            wrap="nowrap"
            visibleFrom="md"
            maw="20%"
            style={{ minWidth: 0, overflow: "hidden" }}
          >
            {item.labelIds.map((id) => {
              const label = labelById.get(id);
              return label ? <LabelBadge compact key={id} label={label} /> : null;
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
            <Box visibleFrom="md" style={{ minWidth: 0 }}>
              <SubAreaBadge
                name={sub.archivedAt ? `${sub.name} (${t("areas.archived")})` : sub.name}
                archived={sub.archivedAt !== null}
              />
            </Box>
          )}
          <Box visibleFrom="md" miw={60}>
            {weight && scale && <WeightBadge label={weight.label} scale={scale.name} />}
          </Box>
          <Box w={108} style={{ flexShrink: 0 }}>
            {item.dueDate && (
              <Text
                size="xs"
                c={overdue ? "black" : "dimmed"}
                ta="right"
                style={{ fontVariantNumeric: "tabular-nums" }}
                fw={overdue ? 600 : undefined}
                visibleFrom="sm"
              >
                {overdue ? (
                  <IconAlertTriangle size={14} style={{ verticalAlign: "middle" }} />
                ) : dueSoon ? (
                  <IconClock size={14} style={{ verticalAlign: "middle" }} />
                ) : null}{" "}
                {calendarDate(item.dueDate)}
              </Text>
            )}
          </Box>
          <Box visibleFrom="sm">
            <PriorityMenu
              value={item.priority}
              disabled={!writable}
              onChange={(priority) => update.mutate({ id: item.id, patch: { priority } })}
            />
          </Box>
          <Box w={124} style={{ flexShrink: 0, minWidth: 0 }}>
            <StatusMenu
              statuses={type.statuses}
              value={item.statusId}
              disabled={!writable}
              onChange={(statusId) => update.mutate({ id: item.id, patch: { statusId } })}
            />
          </Box>
          <AssigneeMenu
            members={members.data ?? []}
            value={item.assigneeId}
            disabled={!writable}
            onChange={(assigneeId) => update.mutate({ id: item.id, patch: { assigneeId } })}
          />
        </>
      )}
      {(onRemoveFromProject || onRemoveFromMilestone) && (
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              size={mobile ? 40 : "sm"}
              aria-label={t("areas.actions")}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <IconDots size={16} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            {onRemoveFromProject && (
              <Menu.Item leftSection={<IconX size={14} />} onClick={onRemoveFromProject}>
                {t("projects.removeFromProject")}
              </Menu.Item>
            )}
            {onRemoveFromMilestone && (
              <Menu.Item leftSection={<IconX size={14} />} onClick={onRemoveFromMilestone}>
                {t("milestones.removeFromMilestone")}
              </Menu.Item>
            )}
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

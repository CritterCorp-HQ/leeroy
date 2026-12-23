/**
 * The groups of a list and the columns of a board: which exist, what is in them, their header,
 * and what dropping a work item into one changes (docs/domain/views.md#display).
 */
import {
  arrangeItems,
  compareItems,
  groupKeyOf,
  isClosedGroup,
  NO_GROUP,
  PRIORITIES,
  STATUS_GROUP_COLORS,
  STATUS_GROUPS,
  type StatusGroup,
  statusColumnKey,
  sumsByScale,
  type ViewDisplay,
  type WorkItemFilter,
} from "@leeroy/core";
import { Group, Text, Tooltip } from "@mantine/core";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../i18n/format.ts";
import { ProjectIcon } from "../projects/shared.tsx";
import {
  AreaIcon,
  effectiveScale,
  StatusIcon,
  StatusLabel,
  TypeIcon,
  type WorkItem,
} from "../structure/shared.tsx";
import { MemberAvatar, PriorityIcon } from "../work-items/inline.tsx";
import type { ReferenceData } from "./shared.ts";

export interface WeightInfo {
  scaleId: string;
  value: number | null;
  position: number;
}

/** The step of a work item's weight on its effective scale, with its position there. */
export function weightOf(item: WorkItem, ref: ReferenceData): WeightInfo | null {
  if (item.weightStepId === null) return null;
  const type = ref.types.find((x) => x.id === item.typeId);
  const area = ref.allAreas.find((a) => a.id === item.areaId);
  const scale = effectiveScale(area, type, ref.scales);
  const position = scale?.steps.findIndex((s) => s.id === item.weightStepId) ?? -1;
  if (!scale || position < 0) return null;
  return { scaleId: scale.id, value: scale.steps[position]?.value ?? null, position };
}

export interface ItemGroup {
  key: string;
  title: ReactNode;
  /** For screen readers and drag announcements. */
  name: string;
  rows: { item: WorkItem; depth: number }[];
  /** Completed and cancelled work items, when they are folded away behind "n done". */
  done: { item: WorkItem; depth: number }[];
  /** A status or status group grouping's group of completed or cancelled work items. */
  closed: boolean;
  count: number;
  sums: { scaleId: string; sum: number; count: number }[];
  collapsedByDefault: boolean;
  /** What dropping `item` here changes; `null` where it can't go. */
  dropPatch: ((item: WorkItem) => Record<string, unknown> | null) | null;
}

interface Candidate {
  key: string;
  title: ReactNode;
  name: string;
  /** Shown even when empty (if empty groups are shown at all). */
  always: boolean;
  closed?: boolean;
  dropPatch: ItemGroup["dropPatch"];
}

const label = (icon: ReactNode, text: string, dimmed = false) => (
  <Group gap={6} wrap="nowrap">
    {icon}
    <Text span size="sm" fw={600} lineClamp={1} {...(dimmed && { c: "dimmed" })}>
      {text}
    </Text>
  </Group>
);

/**
 * The types whose statuses become groups: those the filter names and its areas allow, plus any
 * type a listed work item has.
 */
function relevantTypes(filter: WorkItemFilter, ref: ReferenceData, present: ReadonlySet<string>) {
  const areas = filter.areaIds ? ref.allAreas.filter((a) => filter.areaIds?.includes(a.id)) : null;
  return ref.types.filter(
    (type) =>
      present.has(type.id) ||
      ((filter.typeIds?.includes(type.id) ?? true) &&
        (areas === null || areas.some((a) => a.allowedTypes.some((x) => x.typeId === type.id)))),
  );
}

/** Every group the grouping can have, in order, with how a drop changes a work item. */
function candidates(
  display: ViewDisplay,
  filter: WorkItemFilter,
  ref: ReferenceData,
  t: TFunction,
  statusKey: (statusId: string) => string,
  present: ReadonlySet<string>,
): Candidate[] {
  const typeOf = (item: WorkItem) => ref.types.find((x) => x.id === item.typeId);
  switch (display.groupBy) {
    case "status_group":
      return STATUS_GROUPS.map((group) => ({
        key: group,
        name: t(`statusGroups.${group}`),
        title: label(dot(group), t(`statusGroups.${group}`)),
        closed: isClosedGroup(group),
        always: filter.statusGroups?.includes(group) ?? true,
        dropPatch: (item) => {
          const target = typeOf(item)?.statuses.find((s) => s.group === group);
          if (!target) return null;
          return target.id === item.statusId ? {} : { statusId: target.id };
        },
      }));
    case "status": {
      const types = relevantTypes(filter, ref, present);
      const columns = new Map<string, Candidate & { group: StatusGroup }>();
      for (const type of types) {
        for (const status of type.statuses) {
          const key = statusKey(status.id);
          if (columns.has(key)) continue;
          columns.set(key, {
            key,
            group: status.group,
            closed: isClosedGroup(status.group),
            name: status.name,
            title: <StatusLabel status={status} />,
            always: filter.statusIds?.some((id) => statusKey(id) === key) ?? true,
            dropPatch: (item) => {
              const target = typeOf(item)?.statuses.find((s) => statusKey(s.id) === key);
              if (!target) return null;
              return target.id === item.statusId ? {} : { statusId: target.id };
            },
          });
        }
      }
      return [...columns.values()].sort(
        (a, b) => STATUS_GROUPS.indexOf(a.group) - STATUS_GROUPS.indexOf(b.group),
      );
    }
    case "priority":
      return PRIORITIES.map((priority) => ({
        key: priority,
        name: t(`priority.${priority}`),
        title: label(<PriorityIcon priority={priority} />, t(`priority.${priority}`)),
        always: filter.priorities?.includes(priority) ?? true,
        dropPatch: (item) => (item.priority === priority ? {} : { priority }),
      }));
    case "assignee": {
      const assignable = ref.members.filter((m) => m.role !== "viewer");
      const viewers = ref.members.filter((m) => m.role === "viewer");
      return [
        ...assignable.map((member) => ({
          key: member.userId,
          name: member.name,
          title: label(<MemberAvatar member={member} size={20} />, member.name),
          always: true,
          dropPatch: (item: WorkItem) =>
            item.assigneeId === member.userId ? {} : { assigneeId: member.userId },
        })),
        ...viewers.map((member) => ({
          key: member.userId,
          name: member.name,
          title: label(
            <MemberAvatar member={member} size={20} />,
            `${member.name} (${t("roles.viewer")})`,
          ),
          always: false,
          dropPatch: (item: WorkItem) => (item.assigneeId === member.userId ? {} : null),
        })),
        {
          key: NO_GROUP,
          name: t("workItems.unassigned"),
          title: label(<MemberAvatar member={undefined} size={20} />, t("workItems.unassigned")),
          always: true,
          dropPatch: (item: WorkItem) => (item.assigneeId === null ? {} : { assigneeId: null }),
        },
      ];
    }
    case "area":
      return [
        ...ref.areas.map((area) => ({ area, archived: false })),
        ...ref.archivedAreas.map((area) => ({ area, archived: true })),
      ].map(({ area, archived }) => ({
        key: area.id,
        name: area.name,
        title: label(
          <AreaIcon area={area} size={16} />,
          archived ? `${area.name} (${t("areas.archived")})` : area.name,
          archived,
        ),
        always: !archived && (filter.areaIds?.includes(area.id) ?? true),
        dropPatch: null,
      }));
    case "sub_area":
      return [
        ...ref.subAreas.map((sub) => ({
          key: sub.id,
          name: `${sub.area.name} › ${sub.name}`,
          title: label(
            <AreaIcon area={sub.area} size={16} />,
            `${sub.area.name} › ${sub.name}`,
            sub.archivedAt !== null || sub.area.archivedAt !== null,
          ),
          always: sub.archivedAt === null && sub.area.archivedAt === null,
          dropPatch: null,
        })),
        {
          key: NO_GROUP,
          name: t("views.noSubArea"),
          title: label(null, t("views.noSubArea"), true),
          always: true,
          dropPatch: null,
        },
      ];
    case "project":
      return [
        ...ref.projects.map((project) => ({ project, archived: false })),
        ...ref.archivedProjects.map((project) => ({ project, archived: true })),
      ]
        .map(({ project, archived }) => ({
          key: project.id,
          name: project.name,
          title: label(
            <ProjectIcon area={project} size={16} />,
            archived ? t("projects.archivedMark", { name: project.name }) : project.name,
            archived,
          ),
          always: !archived,
          dropPatch: null,
        }))
        .concat({
          key: NO_GROUP,
          name: t("views.noProject"),
          title: label(null, t("views.noProject"), true),
          always: true,
          dropPatch: null,
        });
    case "milestone":
      // Names are unique within an area only, so each is named with its area.
      return ref.milestones
        .map((milestone) => {
          const area = ref.allAreas.find((a) => a.id === milestone.areaId);
          const name = area ? `${area.name} › ${milestone.name}` : milestone.name;
          const archived = milestone.archivedAt !== null || milestone.readOnly;
          return {
            key: milestone.id,
            name,
            title: label(
              area ? <AreaIcon area={area} size={16} /> : null,
              milestone.archivedAt ? t("projects.archivedMark", { name }) : name,
              archived,
            ),
            always: !archived && (filter.areaIds?.includes(milestone.areaId) ?? true),
            dropPatch: null,
          };
        })
        .concat({
          key: NO_GROUP,
          name: t("views.noMilestone"),
          title: label(null, t("views.noMilestone"), true),
          always: true,
          dropPatch: null,
        });
    case "type":
      return relevantTypes(filter, ref, present).map((type) => ({
        key: type.id,
        name: type.name,
        title: label(<TypeIcon type={type} />, type.name),
        always: filter.typeIds?.includes(type.id) ?? true,
        dropPatch: null,
      }));
    case "none":
      return [
        {
          key: NO_GROUP,
          name: t("views.allItems"),
          title: label(null, t("views.allItems")),
          always: true,
          dropPatch: null,
        },
      ];
  }
}

const dot = (group: StatusGroup) => (
  <StatusIcon status={{ group, color: STATUS_GROUP_COLORS[group] }} />
);

/** The groups of `items` for a display, sorted and arranged; empty ones only where wanted. */
export function buildGroups(
  items: readonly WorkItem[],
  display: ViewDisplay,
  filter: WorkItemFilter,
  ref: ReferenceData,
  t: TFunction,
  locale: string,
  /** Keep completed and cancelled work items apart, in `done` (not under status groupings). */
  { foldDone = false }: { foldDone?: boolean } = {},
): ItemGroup[] {
  const statusKey = (statusId: string) => {
    const status = ref.statusById.get(statusId)?.status;
    return status ? statusColumnKey(status) : statusId;
  };
  const statusGroupOf = (item: WorkItem): StatusGroup =>
    ref.statusById.get(item.statusId)?.status.group ?? "backlog";
  const weights = new Map(items.map((item) => [item.id, weightOf(item, ref)]));
  const compare = compareItems<WorkItem>(
    display.orderBy,
    (item) => {
      const w = weights.get(item.id);
      return w ? (w.value ?? w.position) : null;
    },
    locale,
    statusGroupOf,
  );
  const folds = foldDone && display.groupBy !== "status_group" && display.groupBy !== "status";
  const isDone = (item: WorkItem) => folds && isClosedGroup(statusGroupOf(item));

  const byKey = new Map<string, WorkItem[]>();
  for (const item of items) {
    const key = groupKeyOf(
      { ...item, statusGroup: statusGroupOf(item) },
      display.groupBy,
      statusKey,
    );
    byKey.set(key, [...(byKey.get(key) ?? []), item]);
  }

  const present = new Set(items.map((item) => item.typeId));
  const known = candidates(display, filter, ref, t, statusKey, present);
  const knownKeys = new Set(known.map((c) => c.key));
  // Work items in a group nobody listed (a member who left, a deleted project): shown, not droppable.
  const extra: Candidate[] = [...byKey.keys()]
    .filter((key) => !knownKeys.has(key))
    .map((key) => ({
      key,
      name: t("views.unknownGroup"),
      title: label(null, t("views.unknownGroup"), true),
      always: false,
      dropPatch: null,
    }));

  return [...known, ...extra]
    .map((candidate) => {
      const list = byKey.get(candidate.key) ?? [];
      // Hidden sub-work items go before the split, so both parts see the same rules.
      const shown =
        display.subItems === "hidden" ? list.filter((item) => item.parentId === null) : list;
      const arrange = (part: WorkItem[]) => arrangeItems(part, display.subItems, compare);
      return {
        candidate,
        rows: arrange(shown.filter((item) => !isDone(item))),
        done: arrange(shown.filter(isDone)),
      };
    })
    .filter(
      ({ candidate, rows, done }) =>
        rows.length + done.length > 0 || (display.showEmptyGroups && candidate.always),
    )
    .map(({ candidate, rows, done }) => ({
      key: candidate.key,
      title: candidate.title,
      name: candidate.name,
      rows,
      done,
      closed: candidate.closed ?? false,
      count: rows.length + done.length,
      sums: sumsByScale([...rows, ...done].map(({ item }) => weights.get(item.id) ?? null)),
      collapsedByDefault: display.groupBy === "status_group" && (candidate.closed ?? false),
      dropPatch: candidate.dropPatch,
    }));
}

/** "Σ 13 SP · 6 h": the sums of a group per numeric scale. */
export function GroupSums({
  sums,
  total,
  data,
}: {
  sums: ItemGroup["sums"];
  total: number;
  data: ReferenceData;
}) {
  const { t } = useTranslation();
  const { locale } = useFormat();
  if (sums.length === 0) return null;
  return (
    <Group gap={4} wrap="nowrap">
      <Text size="sm" c="dimmed">
        Σ
      </Text>
      {sums.map((sum, index) => {
        const scale = data.scales.find((s) => s.id === sum.scaleId);
        const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(sum.sum);
        return (
          <Tooltip
            key={sum.scaleId}
            label={t("scales.sumTitle", { scale: scale?.name ?? "", count: sum.count, total })}
          >
            <Text
              size="sm"
              c="dimmed"
              style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}
            >
              {index > 0 && "· "}
              {number}
              {scale?.unit ? ` ${scale.unit}` : ""}
            </Text>
          </Tooltip>
        );
      })}
    </Group>
  );
}

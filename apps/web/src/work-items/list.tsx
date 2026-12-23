/** The work items of an area, sub-area or milestone, grouped by status group, with inline edits. */
import { priorityRank, STATUS_GROUPS, type StatusGroup, sumsByScale } from "@leeroy/core";
import {
  Box,
  Collapse,
  Group,
  Loader,
  Paper,
  Stack,
  Text,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { IconChevronDown, IconChevronRight, IconPlus } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import type { Milestone } from "../milestones/shared.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import {
  type Area,
  effectiveScale,
  ok,
  queryKeys,
  type Status,
  useAccess,
  useWeightScales,
  useWorkItemTypes,
  type WorkItem,
  type WorkItemType,
} from "../structure/shared.tsx";
import listClasses from "./list.module.css";
import { useUpdateWorkItem } from "./mutations.ts";
import { QuickCreateInput, useQuickDialog } from "./quick-create.tsx";
import { backgroundRefresh, useRefreshOnWindowFocus } from "./refresh.ts";
import { WorkItemRow } from "./row.tsx";

const COLLAPSED_BY_DEFAULT: StatusGroup[] = ["completed", "cancelled"];

export function WorkItemList({
  area,
  subAreaId,
  milestone,
}: {
  area: Area;
  subAreaId?: string;
  /** Only the work items of this milestone of the area. */
  milestone?: Milestone;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const workspaceId = useWorkspaceId();
  const { canWrite } = useAccess();
  const archived = area.archivedAt !== null;
  const writable = canWrite && !archived;
  // An archived (or read-only) milestone takes no new work items.
  const addable = writable && !(milestone && (milestone.archivedAt || milestone.readOnly));
  const update = useUpdateWorkItem();

  const types = useWorkItemTypes();
  const items = useQuery({
    ...backgroundRefresh,
    queryKey: milestone
      ? queryKeys.milestoneItems(workspaceId, milestone.id)
      : queryKeys.items(workspaceId, area.id, subAreaId),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"].$get({
          param: { workspaceId },
          query: milestone
            ? { milestoneId: milestone.id }
            : { areaId: area.id, ...(subAreaId && { subAreaId }) },
        }),
        t,
      ),
  });
  useRefreshOnWindowFocus(items.refetch);
  const scales = useWeightScales();
  const { locale } = useFormat();
  const { openDialog, dialog } = useQuickDialog();

  const [open, setOpen] = useState<Partial<Record<StatusGroup, boolean>>>({});
  const [quick, setQuick] = useState<StatusGroup | null>(null);

  const typeList = types.data ?? [];
  const statusById = useMemo(() => {
    const map = new Map<string, { status: Status; type: WorkItemType }>();
    for (const type of typeList)
      for (const status of type.statuses) map.set(status.id, { status, type });
    return map;
  }, [typeList]);

  const grouped = useMemo(() => {
    const groups = new Map<StatusGroup, WorkItem[]>(STATUS_GROUPS.map((g) => [g, []]));
    for (const item of items.data ?? []) {
      const group = statusById.get(item.statusId)?.status.group;
      if (group) groups.get(group)?.push(item);
    }
    for (const list of groups.values()) {
      list.sort(
        (a, b) => priorityRank(a.priority) - priorityRank(b.priority) || b.number - a.number,
      );
    }
    return groups;
  }, [items.data, statusById]);

  /** Per group: sums of the weights that are numbers, per scale ("Σ 13 SP · 6 h"). */
  const sumsOf = (list: WorkItem[]) => {
    const weighted = list.map((item) => {
      const type = typeList.find((x) => x.id === item.typeId);
      const scale = effectiveScale(area, type, scales.data);
      const step = scale?.steps.find((s) => s.id === item.weightStepId);
      return scale && step ? { scaleId: scale.id, value: step.value } : null;
    });
    return sumsByScale(weighted).map((sum) => {
      const scale = scales.data?.find((s) => s.id === sum.scaleId);
      const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(sum.sum);
      return {
        scaleId: sum.scaleId,
        text: `${number}${scale?.unit ? ` ${scale.unit}` : ""}`,
        title: t("scales.sumTitle", {
          scale: scale?.name ?? "",
          count: sum.count,
          total: list.length,
        }),
      };
    });
  };

  const openItem = (item: WorkItem) =>
    navigate({
      to: "/workspaces/$workspaceId/work-items/$workItemId",
      params: { workspaceId, workItemId: item.id },
      state: {
        peek: milestone
          ? { milestoneId: milestone.id }
          : { areaId: area.id, ...(subAreaId && { subAreaId }) },
      },
    });

  if (items.isPending || types.isPending) {
    return (
      <Group justify="center" p="xl">
        <Loader size="sm" />
      </Group>
    );
  }
  if (items.isLoadingError || types.isError) return <Text>{t("errors.generic")}</Text>;

  return (
    <Stack className={listClasses.groups} gap="xs">
      {STATUS_GROUPS.map((group) => {
        const list = grouped.get(group) ?? [];
        const expanded = open[group] ?? !COLLAPSED_BY_DEFAULT.includes(group);
        return (
          <Box key={group}>
            <Group gap={4} mb={4}>
              <UnstyledButton
                onClick={() => setOpen((o) => ({ ...o, [group]: !expanded }))}
                aria-expanded={expanded}
              >
                <Group gap={4}>
                  {expanded ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
                  <Text fw={600} size="sm">
                    {t(`statusGroups.${group}`)}
                  </Text>
                  <Text size="sm" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
                    {list.length}
                  </Text>
                </Group>
              </UnstyledButton>
              {sumsOf(list).length > 0 && (
                <Group gap={4} ml="xs">
                  <Text size="sm" c="dimmed">
                    Σ
                  </Text>
                  {sumsOf(list).map((sum, index) => (
                    <Tooltip key={sum.scaleId} label={sum.title}>
                      <Text size="sm" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
                        {index > 0 && "· "}
                        {sum.text}
                      </Text>
                    </Tooltip>
                  ))}
                </Group>
              )}
            </Group>
            <Collapse expanded={expanded}>
              <Paper withBorder radius="md">
                {list.map((item) => (
                  <WorkItemRow
                    key={item.id}
                    item={item}
                    subAreas={area.subAreas}
                    writable={writable}
                    onOpen={() => openItem(item)}
                    onRemoveFromMilestone={
                      milestone && writable
                        ? () => update.mutate({ id: item.id, patch: { milestoneId: null } })
                        : undefined
                    }
                  />
                ))}
                {list.length === 0 && !(addable && quick === group) && (
                  <Text size="sm" c="dimmed" px="sm" py={4}>
                    {t("workItems.emptyGroup")}
                  </Text>
                )}
                {addable && (
                  <Box px="sm" py={2} className={list.length ? listClasses.separator : undefined}>
                    {quick === group ? (
                      <QuickCreateInput
                        place={{
                          areaId: area.id,
                          subAreaId: milestone?.subAreaId ?? subAreaId,
                          milestoneId: milestone?.id,
                          statusGroup: group,
                        }}
                        onOpenDialog={(initial) => {
                          openDialog(initial);
                          setQuick(null);
                        }}
                        onCancel={() => setQuick(null)}
                      />
                    ) : (
                      <UnstyledButton onClick={() => setQuick(group)} c="dimmed">
                        <Group gap={4}>
                          <IconPlus size={14} />
                          <Text size="sm">{t("workItems.new")}</Text>
                        </Group>
                      </UnstyledButton>
                    )}
                  </Box>
                )}
              </Paper>
            </Collapse>
          </Box>
        );
      })}
      {dialog}
    </Stack>
  );
}

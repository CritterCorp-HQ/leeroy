/** The work items of an area or sub-area, grouped by status group, with inline edits. */
import {
  EMPTY_VALUES,
  mapStatusOnTypeChange,
  missingRequired,
  priorityRank,
  STATUS_GROUPS,
  type StatusGroup,
  sumsByScale,
} from "@leeroy/core";
import {
  Box,
  Collapse,
  Group,
  Loader,
  Paper,
  Stack,
  Text,
  TextInput,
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
import { useWorkspaceId } from "../routes/workspaces.tsx";
import {
  type Area,
  allowedTypesOf,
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
import { CreateWorkItemModal } from "./create-modal.tsx";
import { useCreateWorkItem } from "./mutations.ts";
import { backgroundRefresh, useRefreshOnWindowFocus } from "./refresh.ts";
import { WorkItemRow } from "./row.tsx";

const COLLAPSED_BY_DEFAULT: StatusGroup[] = ["completed", "cancelled"];

export function WorkItemList({ area, subAreaId }: { area: Area; subAreaId?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const workspaceId = useWorkspaceId();
  const { canWrite } = useAccess();
  const archived = area.archivedAt !== null;
  const writable = canWrite && !archived;

  const types = useWorkItemTypes();
  const items = useQuery({
    ...backgroundRefresh,
    queryKey: queryKeys.items(workspaceId, area.id, subAreaId),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"].$get({
          param: { workspaceId },
          query: { areaId: area.id, ...(subAreaId && { subAreaId }) },
        }),
        t,
      ),
  });
  useRefreshOnWindowFocus(items.refetch);
  const create = useCreateWorkItem();
  const scales = useWeightScales();
  const { locale } = useFormat();
  // Enter in the inline input opens the create dialog when the type needs more than a title.
  const [fullCreate, setFullCreate] = useState<{ title: string; statusId: string } | null>(null);

  const [open, setOpen] = useState<Partial<Record<StatusGroup, boolean>>>({});
  const [quick, setQuick] = useState<StatusGroup | null>(null);
  const [title, setTitle] = useState("");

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

  // The area's default type; the first allowed one if it is somehow missing.
  const allowed = allowedTypesOf(area, typeList);
  const defaultType = allowed.find((x) => x.id === area.defaultTypeId) ?? allowed[0];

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

  const submitQuick = (group: StatusGroup) => {
    const text = title.trim();
    const status = defaultType
      ? defaultType.statuses.find(
          (s) => s.id === mapStatusOnTypeChange(group, defaultType.statuses),
        )
      : undefined;
    if (!text || !defaultType || !status) return;
    if (missingRequired(defaultType.attributes, EMPTY_VALUES).length > 0) {
      setFullCreate({ title: text, statusId: status.id });
      setTitle("");
      setQuick(null);
      return;
    }
    create.mutate(
      {
        areaId: area.id,
        title: text,
        typeId: defaultType.id,
        statusId: status.id,
        ...(subAreaId && { subAreaId }),
      },
      { onSuccess: () => setTitle("") },
    );
  };

  const openItem = (item: WorkItem) =>
    navigate({
      to: "/workspaces/$workspaceId/work-items/$workItemId",
      params: { workspaceId, workItemId: item.id },
      state: { peek: { areaId: area.id, ...(subAreaId && { subAreaId }) } },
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
    <Stack className="item-groups" gap="xs">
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
                  <Text size="sm" c="dimmed">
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
                      <Text size="sm" c="dimmed">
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
                {list.map((item, index) => (
                  <WorkItemRow
                    key={item.id}
                    item={item}
                    first={index === 0}
                    subAreas={area.subAreas}
                    writable={writable}
                    onOpen={() => openItem(item)}
                  />
                ))}
                {list.length === 0 && !(writable && quick === group) && (
                  <Text size="sm" c="dimmed" px="sm" py={4}>
                    {t("workItems.emptyGroup")}
                  </Text>
                )}
                {writable && (
                  <Box
                    px="sm"
                    py={2}
                    style={{
                      borderTop: list.length ? "1px solid var(--mantine-color-gray-3)" : undefined,
                    }}
                  >
                    {quick === group ? (
                      <TextInput
                        className="quiet"
                        size="sm"
                        data-autofocus
                        autoFocus
                        placeholder={t("workItems.quickPlaceholder")}
                        aria-label={t("workItems.quickPlaceholder")}
                        value={title}
                        disabled={create.isPending}
                        maxLength={255}
                        onChange={(e) => setTitle(e.currentTarget.value)}
                        onBlur={() => !title.trim() && setQuick(null)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            submitQuick(group);
                          } else if (e.key === "Escape") {
                            setQuick(null);
                            setTitle("");
                          }
                        }}
                      />
                    ) : (
                      <UnstyledButton
                        onClick={() => {
                          setTitle("");
                          setQuick(group);
                        }}
                        c="dimmed"
                      >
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
      {fullCreate && defaultType && (
        <CreateWorkItemModal
          area={area}
          subAreaId={subAreaId}
          initial={{
            title: fullCreate.title,
            typeId: defaultType.id,
            statusId: fullCreate.statusId,
          }}
          opened
          onClose={() => setFullCreate(null)}
        />
      )}
    </Stack>
  );
}

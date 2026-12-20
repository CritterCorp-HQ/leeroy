/** The page of one project: its work items grouped by area, with progress. */
import {
  addGroupCounts,
  emptyGroupCounts,
  type GroupCounts,
  isClosedGroup,
  priorityRank,
  STATUS_GROUPS,
  type StatusGroup,
} from "@leeroy/core";
import {
  Alert,
  Badge,
  Box,
  Button,
  Collapse,
  Group,
  Loader,
  Menu,
  Paper,
  Stack,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from "@mantine/core";
import { useHotkeys } from "@mantine/hooks";
import {
  IconAlertTriangle,
  IconArchive,
  IconArchiveOff,
  IconChevronDown,
  IconChevronRight,
  IconDots,
  IconInfoCircle,
  IconPencil,
  IconPlus,
  IconSearch,
  IconTrash,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { MarkdownText } from "../structure/markdown.tsx";
import {
  type Area,
  AreaIcon,
  AreaLink,
  KeyBadge,
  ok,
  queryKeys,
  useAccess,
  useAreas,
  useWorkItemTypes,
  type WorkItem,
} from "../structure/shared.tsx";
import { CreateWorkItemModal } from "../work-items/create-modal.tsx";
import listClasses from "../work-items/list.module.css";
import { useCreateWorkItem, useUpdateWorkItem } from "../work-items/mutations.ts";
import { WorkItemRow } from "../work-items/row.tsx";
import { AddExistingModal } from "./add-existing.tsx";
import { DeleteProjectDialog, ProjectDialog } from "./project-dialogs.tsx";
import { useArchiveProject } from "./projects-page.tsx";
import {
  ProgressBar,
  ProjectDates,
  ProjectIcon,
  ProjectStatusBadge,
  useProject,
} from "./shared.tsx";

export function ProjectPage({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const navigate = useNavigate();
  const { canWrite } = useAccess();
  const project = useProject(projectId);
  const areas = useAreas(false);
  const archivedAreas = useAreas(true);
  const types = useWorkItemTypes();
  const archive = useArchiveProject();
  const items = useQuery({
    queryKey: queryKeys.projectItems(workspaceId, projectId),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"].$get({
          param: { workspaceId },
          query: { projectId },
        }),
        t,
      ),
  });

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [showDescription, setShowDescription] = useState<boolean | null>(null);
  const [showArchivedAreas, setShowArchivedAreas] = useState(false);

  const archived = project.data?.archivedAt != null;
  const writable = canWrite && !archived;
  useHotkeys([["c", () => writable && setCreating(true)]]);

  const groupOf = useMemo(() => {
    const map = new Map<string, StatusGroup>();
    for (const type of types.data ?? [])
      for (const status of type.statuses) map.set(status.id, status.group);
    return map;
  }, [types.data]);

  /** Work items per area, in the order of `areaList`; areas without work items are left out. */
  const groups = useMemo(() => {
    const byArea = new Map<string, WorkItem[]>();
    for (const item of items.data ?? []) {
      const list = byArea.get(item.areaId) ?? [];
      list.push(item);
      byArea.set(item.areaId, list);
    }
    const order = (list: Area[] | undefined) =>
      (list ?? []).flatMap((area) => {
        const own = byArea.get(area.id);
        return own ? [{ area, items: own }] : [];
      });
    return { active: order(areas.data), archived: order(archivedAreas.data) };
  }, [items.data, areas.data, archivedAreas.data]);

  if (project.isPending) {
    return (
      <Group justify="center" p="xl">
        <Loader size="sm" />
      </Group>
    );
  }
  if (project.isError)
    return (
      <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
        {t("projects.notFound")}
      </Alert>
    );

  const data = project.data;
  const expanded = showDescription ?? data.workItemCount === 0;
  const openItem = (item: WorkItem) =>
    navigate({
      to: "/workspaces/$workspaceId/work-items/$workItemId",
      params: { workspaceId, workItemId: item.id },
      state: { peek: { projectId } },
    });

  const group = (area: Area, list: WorkItem[], readOnly: boolean) => (
    <AreaGroup
      key={area.id}
      area={area}
      items={list}
      projectId={projectId}
      groupOf={groupOf}
      writable={writable && !readOnly}
      onOpen={openItem}
    />
  );

  return (
    <Stack gap="md">
      {archived && (
        <Alert color="info" icon={<IconArchive size={16} />} title={t("projects.archivedBanner")}>
          <Group justify="space-between">
            <Text size="sm">{t("projects.archivedBannerBody")}</Text>
            {canWrite && (
              <Button
                size="compact-sm"
                variant="default"
                leftSection={<IconArchiveOff size={14} />}
                loading={archive.isPending}
                onClick={() => archive.mutate({ project: data, value: false })}
              >
                {t("projects.restore")}
              </Button>
            )}
          </Group>
        </Alert>
      )}
      <Group justify="space-between" wrap="wrap" align="flex-start">
        <Stack gap={6} style={{ minWidth: 0, flex: "1 1 280px" }}>
          <Group gap="sm" wrap="wrap">
            <ProjectIcon area={data} size={26} />
            <Title order={2} lineClamp={2}>
              {data.name}
            </Title>
            <ProjectStatusBadge status={data.status} />
            {archived && (
              <Badge variant="light" color="info" leftSection={<IconInfoCircle size={14} />}>
                {t("projects.archived")}
              </Badge>
            )}
          </Group>
          <ProjectDates project={data} />
          <Box maw={420}>
            <ProgressBar counts={data.counts} />
          </Box>
        </Stack>
        <Group className={listClasses.actions} gap={6}>
          {writable && (
            <>
              <Button
                variant="default"
                classNames={{ section: listClasses.actionIcon }}
                leftSection={<IconSearch size={14} />}
                onClick={() => setAdding(true)}
              >
                {t("projects.addExisting")}
              </Button>
              <Button
                classNames={{ section: listClasses.actionIcon }}
                leftSection={<IconPlus size={16} />}
                onClick={() => setCreating(true)}
              >
                {t("workItems.new")}
              </Button>
            </>
          )}
          {canWrite && (
            <Menu position="bottom-end" withinPortal>
              <Menu.Target>
                <Button variant="default" px={8} aria-label={t("projects.actions")}>
                  <IconDots size={18} />
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item leftSection={<IconPencil size={14} />} onClick={() => setEditing(true)}>
                  {t("projects.edit")}
                </Menu.Item>
                {!archived && (
                  <Menu.Item
                    leftSection={<IconArchive size={14} />}
                    onClick={() => archive.mutate({ project: data, value: true })}
                  >
                    {t("projects.archive")}
                  </Menu.Item>
                )}
                <Menu.Item leftSection={<IconTrash size={14} />} onClick={() => setDeleting(true)}>
                  {t("projects.delete")}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          )}
        </Group>
      </Group>

      {data.description.trim() !== "" && (
        <Stack gap={4}>
          <Button
            variant="subtle"
            size="compact-sm"
            justify="flex-start"
            style={{ alignSelf: "flex-start" }}
            leftSection={expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
            onClick={() => setShowDescription(!expanded)}
          >
            {t("projects.description")}
          </Button>
          <Collapse expanded={expanded}>
            <MarkdownText>{data.description}</MarkdownText>
          </Collapse>
        </Stack>
      )}

      {(items.isPending || types.isPending) && (
        <Group justify="center" p="xl">
          <Loader size="sm" />
        </Group>
      )}
      {items.isError && <Text>{t("errors.generic")}</Text>}
      {items.data && groups.active.length === 0 && groups.archived.length === 0 && (
        <Text c="dimmed">{t("projects.noWorkItems")}</Text>
      )}
      {groups.active.map(({ area, items: list }) => group(area, list, false))}

      {data.archivedAreaWorkItemCount > 0 && (
        <Stack gap="md">
          <Group gap="xs">
            <Text size="sm" c="dimmed">
              {t("projects.archivedAreaItems", { count: data.archivedAreaWorkItemCount })}
            </Text>
            <Button
              size="compact-xs"
              variant="subtle"
              onClick={() => setShowArchivedAreas((s) => !s)}
            >
              {showArchivedAreas
                ? t("projects.hideArchivedAreaItems")
                : t("projects.showArchivedAreaItems")}
            </Button>
          </Group>
          {showArchivedAreas &&
            groups.archived.map(({ area, items: list }) => group(area, list, true))}
        </Stack>
      )}

      {writable && (
        <>
          <CreateWorkItemModal
            projectId={projectId}
            opened={creating}
            onClose={() => setCreating(false)}
          />
          <AddExistingModal project={data} opened={adding} onClose={() => setAdding(false)} />
        </>
      )}
      {editing && <ProjectDialog project={data} opened onClose={() => setEditing(false)} />}
      <DeleteProjectDialog
        project={deleting ? data : null}
        onClose={() => setDeleting(false)}
        onDeleted={() =>
          navigate({ to: "/workspaces/$workspaceId/projects", params: { workspaceId } })
        }
      />
    </Stack>
  );
}

/** The project's work items of one area: open ones, finished ones behind "n done". */
function AreaGroup({
  area,
  items,
  projectId,
  groupOf,
  writable,
  onOpen,
}: {
  area: Area;
  items: WorkItem[];
  projectId: string;
  groupOf: Map<string, StatusGroup>;
  writable: boolean;
  onOpen: (item: WorkItem) => void;
}) {
  const { t } = useTranslation();
  const types = useWorkItemTypes();
  const create = useCreateWorkItem();
  const update = useUpdateWorkItem();
  const [showDone, setShowDone] = useState(false);
  const [quick, setQuick] = useState(false);
  const [title, setTitle] = useState("");

  const { open, done, counts } = useMemo(() => {
    const sorted = [...items].sort(
      (a, b) =>
        STATUS_GROUPS.indexOf(groupOf.get(a.statusId) ?? "backlog") -
          STATUS_GROUPS.indexOf(groupOf.get(b.statusId) ?? "backlog") ||
        priorityRank(a.priority) - priorityRank(b.priority) ||
        b.number - a.number,
    );
    const counts: GroupCounts = emptyGroupCounts();
    const open: WorkItem[] = [];
    const done: WorkItem[] = [];
    for (const item of sorted) {
      const group = groupOf.get(item.statusId);
      if (!group) continue;
      counts[group] += 1;
      (isClosedGroup(group) ? done : open).push(item);
    }
    return { open, done, counts: addGroupCounts(emptyGroupCounts(), counts) };
  }, [items, groupOf]);

  const submitQuick = () => {
    const text = title.trim();
    const type = types.data?.[0];
    const status = type?.statuses.find((s) => s.isDefault);
    if (!text || !type || !status) return;
    create.mutate(
      { areaId: area.id, projectId, title: text, typeId: type.id, statusId: status.id },
      { onSuccess: () => setTitle("") },
    );
  };

  const rows = (list: WorkItem[]) =>
    list.map((item) => (
      <WorkItemRow
        key={item.id}
        item={item}
        subAreas={area.subAreas}
        writable={writable}
        showProject={false}
        onOpen={() => onOpen(item)}
        onRemoveFromProject={
          writable ? () => update.mutate({ id: item.id, patch: { projectId: null } }) : undefined
        }
      />
    ));

  return (
    <Box className={listClasses.groups}>
      <Group justify="space-between" wrap="nowrap" mb={4} gap="md">
        <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
          <AreaIcon area={area} />
          <AreaLink areaId={area.id}>
            <Text fw={600} size="sm" truncate>
              {area.name}
            </Text>
          </AreaLink>
          <KeyBadge areaKey={area.key} color={area.color} />
          <Text size="sm" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
            {items.length}
          </Text>
        </Group>
        <Box style={{ flex: "0 1 260px", minWidth: 0 }} visibleFrom="sm">
          <ProgressBar counts={counts} />
        </Box>
      </Group>
      <Paper withBorder radius="md">
        {rows(open)}
        {done.length > 0 && (
          <Box className={open.length ? listClasses.separator : undefined}>
            <UnstyledButton
              px="sm"
              py={2}
              c="dimmed"
              aria-expanded={showDone}
              onClick={() => setShowDone((s) => !s)}
            >
              <Group gap={4}>
                {showDone ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                <Text size="sm" style={{ fontVariantNumeric: "tabular-nums" }}>
                  {t("projects.doneCount", { count: done.length })}
                </Text>
              </Group>
            </UnstyledButton>
            <Collapse expanded={showDone}>
              <Box className={listClasses.separator}>{rows(done)}</Box>
            </Collapse>
          </Box>
        )}
        {writable && (
          <Box px="sm" py={2} className={listClasses.separator}>
            {quick ? (
              <TextInput
                variant="quiet"
                size="sm"
                data-autofocus
                autoFocus
                placeholder={t("workItems.quickPlaceholder")}
                aria-label={t("workItems.quickPlaceholder")}
                value={title}
                disabled={create.isPending}
                maxLength={255}
                onChange={(e) => setTitle(e.currentTarget.value)}
                onBlur={() => !title.trim() && setQuick(false)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    submitQuick();
                  } else if (e.key === "Escape") {
                    setQuick(false);
                    setTitle("");
                  }
                }}
              />
            ) : (
              <UnstyledButton c="dimmed" onClick={() => setQuick(true)}>
                <Group gap={4}>
                  <IconPlus size={14} />
                  <Text size="sm">{t("workItems.new")}</Text>
                </Group>
              </UnstyledButton>
            )}
          </Box>
        )}
      </Paper>
    </Box>
  );
}

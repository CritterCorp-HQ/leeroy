/** The page of one project: its work items, grouped by area unless the member chose otherwise. */
import { emptyGroupCounts, type GroupCounts, PROJECT_GROUP_BYS } from "@leeroy/core";
import {
  Alert,
  Badge,
  Box,
  Button,
  Collapse,
  Group,
  Loader,
  Menu,
  Stack,
  Text,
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
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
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
  type WorkItem,
} from "../structure/shared.tsx";
import { DisplayMenu, LayoutSwitch, withLayout } from "../views/display.tsx";
import { buildGroups, GroupSums, type ItemGroup } from "../views/groups.tsx";
import { type ReferenceData, useReferenceData } from "../views/shared.ts";
import { ViewBoard } from "../views/view-board.tsx";
import { ViewList } from "../views/view-list.tsx";
import { CreateWorkItemModal } from "../work-items/create-modal.tsx";
import listClasses from "../work-items/list.module.css";
import { useUpdateWorkItem } from "../work-items/mutations.ts";
import { QuickCreateInput, useQuickDialog } from "../work-items/quick-create.tsx";
import { AddExistingModal } from "./add-existing.tsx";
import { useProjectDisplay } from "./display.ts";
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

  const reference = useReferenceData();
  const { display, save, reset, ready, changed } = useProjectDisplay(projectId);
  const { locale } = useFormat();
  const queryClient = useQueryClient();
  const update = useUpdateWorkItem();

  /** Work items of archived areas are hidden until switched on. */
  const shown = useMemo(
    () => (items.data ?? []).filter((item) => showArchivedAreas || !item.areaArchived),
    [items.data, showArchivedAreas],
  );
  const groups = useMemo(
    () =>
      reference.ready
        ? buildGroups(shown, display, {}, reference, t, locale, {
            foldDone: display.layout === "list",
          }).map((group) => ({ ...group, collapsedByDefault: group.closed }))
        : [],
    [shown, display, reference, t, locale],
  );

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

  const moveItem = (item: WorkItem, patch: Record<string, unknown>) => {
    // Shown in the new column at once; the refetch afterwards has the last word.
    queryClient.setQueryData<WorkItem[]>(queryKeys.projectItems(workspaceId, projectId), (old) =>
      old?.map((x) => (x.id === item.id ? { ...x, ...patch } : x)),
    );
    update.mutate({ id: item.id, patch });
  };

  const areaOf = (group: ItemGroup) =>
    display.groupBy === "area" ? reference.allAreas.find((a) => a.id === group.key) : undefined;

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
            <MarkdownText references>{data.description}</MarkdownText>
          </Collapse>
        </Stack>
      )}

      <Group gap="xs">
        <LayoutSwitch
          value={display.layout}
          onChange={(layout) => save(withLayout(display, layout, "status_group"))}
        />
        <DisplayMenu
          display={display}
          onChange={save}
          groupings={PROJECT_GROUP_BYS}
          onReset={changed ? reset : undefined}
        />
      </Group>

      {items.isError ? (
        <Text>{t("errors.generic")}</Text>
      ) : items.isPending || !reference.ready || !ready ? (
        <Group justify="center" p="xl">
          <Loader size="sm" />
        </Group>
      ) : shown.length === 0 && !display.showEmptyGroups ? (
        data.archivedAreaWorkItemCount === 0 && <Text c="dimmed">{t("projects.noWorkItems")}</Text>
      ) : display.layout === "board" ? (
        <ViewBoard
          groups={groups}
          data={reference}
          canWrite={writable}
          onOpen={openItem}
          onMove={moveItem}
        />
      ) : (
        <ViewList
          groups={groups}
          data={reference}
          canWrite={writable}
          onOpen={openItem}
          alwaysHeaders={display.groupBy !== "none"}
          rowProps={(item) => ({
            showProject: false,
            onRemoveFromProject:
              writable && !item.areaArchived
                ? () => update.mutate({ id: item.id, patch: { projectId: null } })
                : undefined,
          })}
          renderHeader={(group, expanded, toggle) => {
            const area = areaOf(group);
            return (
              area && (
                <AreaHeader
                  area={area}
                  group={group}
                  data={reference}
                  expanded={expanded}
                  onToggle={toggle}
                />
              )
            );
          }}
          renderFooter={(group) => {
            const area = areaOf(group);
            return writable && area && area.archivedAt === null ? (
              <QuickEntry areaId={area.id} projectId={projectId} />
            ) : null;
          }}
        />
      )}

      {data.archivedAreaWorkItemCount > 0 && (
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
      )}

      {writable && (
        <>
          <CreateWorkItemModal
            projectId={projectId}
            opened={creating}
            onClose={() => setCreating(false)}
          />
          <AddExistingModal
            target={{ kind: "project", id: data.id, name: data.name }}
            opened={adding}
            onClose={() => setAdding(false)}
          />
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

/** A group of one area: the link to it, its key and its progress within the project. */
function AreaHeader({
  area,
  group,
  data,
  expanded,
  onToggle,
}: {
  area: Area;
  group: ItemGroup;
  data: ReferenceData;
  expanded: boolean;
  onToggle: () => void;
}) {
  const counts: GroupCounts = emptyGroupCounts();
  for (const { item } of [...group.rows, ...group.done]) {
    const statusGroup = data.statusById.get(item.statusId)?.status.group;
    if (statusGroup) counts[statusGroup] += 1;
  }
  return (
    <Group justify="space-between" wrap="nowrap" mb={4} gap="md">
      <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
        <UnstyledButton onClick={onToggle} aria-expanded={expanded} aria-label={area.name}>
          <Group gap={4} wrap="nowrap">
            {expanded ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
            <AreaIcon area={area} />
          </Group>
        </UnstyledButton>
        <AreaLink areaId={area.id}>
          <Text fw={600} size="sm" truncate>
            {area.name}
          </Text>
        </AreaLink>
        <KeyBadge areaKey={area.key} color={area.color} />
        <Text size="sm" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
          {group.count}
        </Text>
        <GroupSums sums={group.sums} total={group.count} data={data} />
      </Group>
      <Box style={{ flex: "0 1 260px", minWidth: 0 }} visibleFrom="sm">
        <ProgressBar counts={counts} />
      </Box>
    </Group>
  );
}

/** "+ New work item" at the end of an area's group. */
function QuickEntry({ areaId, projectId }: { areaId: string; projectId: string }) {
  const { t } = useTranslation();
  const { openDialog, dialog } = useQuickDialog();
  const [quick, setQuick] = useState(false);
  return (
    <>
      {quick ? (
        <QuickCreateInput
          place={{ areaId, projectId }}
          onOpenDialog={(initial) => {
            openDialog(initial);
            setQuick(false);
          }}
          onCancel={() => setQuick(false)}
        />
      ) : (
        <UnstyledButton c="dimmed" onClick={() => setQuick(true)}>
          <Group gap={4}>
            <IconPlus size={14} />
            <Text size="sm">{t("workItems.new")}</Text>
          </Group>
        </UnstyledButton>
      )}
      {dialog}
    </>
  );
}

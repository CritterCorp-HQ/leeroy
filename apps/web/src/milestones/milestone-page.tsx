/** The page of one milestone: status, dates, progress, then its work items by status group. */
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
  IconFlag,
  IconPencil,
  IconPlus,
  IconSearch,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { notify } from "../notify.tsx";
import { AddExistingModal } from "../projects/add-existing.tsx";
import { ProgressBar, ProjectDates, ProjectStatusBadge } from "../projects/shared.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { MarkdownText } from "../structure/markdown.tsx";
import {
  type Area,
  AreaIcon,
  AreaLink,
  invalidateStructure,
  ok,
  okEmpty,
  queryKeys,
  useAccess,
  useAreas,
} from "../structure/shared.tsx";
import { CreateWorkItemModal } from "../work-items/create-modal.tsx";
import listClasses from "../work-items/list.module.css";
import { WorkItemList } from "../work-items/list.tsx";
import { WorkItemRow } from "../work-items/row.tsx";
import { DeleteMilestoneDialog, MilestoneDialog } from "./dialogs.tsx";
import { type Milestone, useMilestones } from "./shared.tsx";

export function MilestonePage({ milestoneId }: { milestoneId: string }) {
  const { t } = useTranslation();
  const milestones = useMilestones();
  const areas = useAreas();
  const archivedAreas = useAreas(true);

  if (milestones.isPending || areas.isPending || archivedAreas.isPending) {
    return (
      <Group justify="center" p="xl">
        <Loader size="sm" />
      </Group>
    );
  }
  const milestone = milestones.data?.find((m) => m.id === milestoneId);
  const area = [...(areas.data ?? []), ...(archivedAreas.data ?? [])].find(
    (a) => a.id === milestone?.areaId,
  );
  if (!milestone || !area)
    return (
      <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
        {t("milestones.notFound")}
      </Alert>
    );
  return <Loaded milestone={milestone} area={area} />;
}

function Loaded({ milestone, area }: { milestone: Milestone; area: Area }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { canWrite } = useAccess();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [showDescription, setShowDescription] = useState<boolean | null>(null);

  const archived = milestone.archivedAt !== null;
  const editable = canWrite && !milestone.readOnly;
  const addable = editable && !archived;
  useHotkeys([["c", () => addable && setCreating(true)]]);

  const archive = useMutation({
    mutationFn: async (value: boolean) =>
      okEmpty(
        await api.workspaces[":workspaceId"].milestones[":milestoneId"].$patch({
          param: { workspaceId, milestoneId: milestone.id },
          json: { archived: value },
        }),
        t,
      ),
    onError: (error) => notify({ color: "danger", message: error.message }),
    onSettled: () => invalidateStructure(queryClient, workspaceId),
  });

  const subArea = area.subAreas.find((s) => s.id === milestone.subAreaId);
  const expanded = showDescription ?? milestone.workItemCount === 0;

  return (
    <Stack gap="md">
      {archived && (
        <Alert color="info" icon={<IconArchive size={16} />} title={t("milestones.archivedBanner")}>
          <Group justify="space-between">
            <Text size="sm">{t("milestones.archivedBannerBody")}</Text>
            {editable && (
              <Button
                size="compact-sm"
                variant="default"
                leftSection={<IconArchiveOff size={14} />}
                loading={archive.isPending}
                onClick={() => archive.mutate(false)}
              >
                {t("projects.restore")}
              </Button>
            )}
          </Group>
        </Alert>
      )}
      <Group justify="space-between" wrap="wrap" align="flex-start">
        <Stack gap={6} style={{ minWidth: 0, flex: "1 1 280px" }}>
          <Group gap={6} wrap="wrap" c="dimmed">
            <AreaIcon area={area} size={14} />
            <AreaLink areaId={area.id}>
              <Text size="sm">{area.name}</Text>
            </AreaLink>
            {subArea && (
              <>
                <Text size="sm">/</Text>
                <AreaLink areaId={area.id} subAreaId={subArea.id}>
                  <Text size="sm">{subArea.name}</Text>
                </AreaLink>
              </>
            )}
          </Group>
          <Group gap="sm" wrap="wrap">
            <IconFlag size={24} />
            <Title order={2} lineClamp={2}>
              {milestone.name}
            </Title>
            <ProjectStatusBadge status={milestone.status} />
            {archived && (
              <Badge variant="light" color="info" leftSection={<IconArchive size={14} />}>
                {t("projects.archived")}
              </Badge>
            )}
          </Group>
          <ProjectDates project={milestone} />
          <Box maw={420}>
            <ProgressBar counts={milestone.counts} />
          </Box>
        </Stack>
        <Group className={listClasses.actions} gap={6}>
          {addable && (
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
          {editable && (
            <Menu position="bottom-end" withinPortal>
              <Menu.Target>
                <Button variant="default" px={8} aria-label={t("milestones.actions")}>
                  <IconDots size={18} />
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item leftSection={<IconPencil size={14} />} onClick={() => setEditing(true)}>
                  {t("milestones.edit")}
                </Menu.Item>
                {!archived && (
                  <Menu.Item
                    leftSection={<IconArchive size={14} />}
                    onClick={() => archive.mutate(true)}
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

      {milestone.description.trim() !== "" && (
        <Stack gap={4}>
          <Button
            variant="subtle"
            size="compact-sm"
            justify="flex-start"
            style={{ alignSelf: "flex-start" }}
            leftSection={expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
            onClick={() => setShowDescription(!expanded)}
          >
            {t("milestones.description")}
          </Button>
          <Collapse expanded={expanded}>
            <MarkdownText references>{milestone.description}</MarkdownText>
          </Collapse>
        </Stack>
      )}

      <WorkItemList area={area} milestone={milestone} />
      {milestone.archivedWorkItemCount > 0 && <ArchivedItems milestone={milestone} area={area} />}

      {addable && (
        <>
          <CreateWorkItemModal
            area={area}
            subAreaId={milestone.subAreaId ?? undefined}
            milestoneId={milestone.id}
            opened={creating}
            onClose={() => setCreating(false)}
          />
          <AddExistingModal
            target={{ kind: "milestone", ...milestone }}
            opened={adding}
            onClose={() => setAdding(false)}
          />
        </>
      )}
      {editing && (
        <MilestoneDialog area={area} milestone={milestone} onClose={() => setEditing(false)} />
      )}
      {deleting && (
        <DeleteMilestoneDialog
          milestone={milestone}
          onClose={() => setDeleting(false)}
          onDeleted={() =>
            navigate({
              to: "/workspaces/$workspaceId/areas/$areaId",
              params: { workspaceId, areaId: area.id },
            })
          }
        />
      )}
    </Stack>
  );
}

/** "n archived": the archived work items of the milestone, read-only. */
function ArchivedItems({ milestone, area }: { milestone: Milestone; area: Area }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const navigate = useNavigate();
  const [shown, setShown] = useState(false);
  const items = useQuery({
    queryKey: queryKeys.milestoneItems(workspaceId, milestone.id, true),
    enabled: shown,
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"].$get({
          param: { workspaceId },
          query: { milestoneId: milestone.id, archived: "true" },
        }),
        t,
      ),
  });
  return (
    <Box>
      <UnstyledButton c="dimmed" aria-expanded={shown} onClick={() => setShown((s) => !s)}>
        <Group gap={4}>
          {shown ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
          <Text size="sm">
            {t("milestones.archivedCount", { count: milestone.archivedWorkItemCount })}
          </Text>
        </Group>
      </UnstyledButton>
      <Collapse expanded={shown}>
        {items.isError && <Text size="sm">{t("errors.generic")}</Text>}
        {items.data && (
          <Paper withBorder radius="md" mt={4}>
            {items.data.map((item) => (
              <WorkItemRow
                key={item.id}
                item={item}
                subAreas={area.subAreas}
                writable={false}
                onOpen={() =>
                  navigate({
                    to: "/workspaces/$workspaceId/work-items/$workItemId",
                    params: { workspaceId, workItemId: item.id },
                    state: { peek: { milestoneId: milestone.id } },
                  })
                }
              />
            ))}
          </Paper>
        )}
      </Collapse>
    </Box>
  );
}

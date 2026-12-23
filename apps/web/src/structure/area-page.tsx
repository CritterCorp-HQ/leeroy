/** The page of an area or one of its sub-areas: description, then the work items. */
import { Alert, Badge, Button, Collapse, Group, Loader, Stack, Text, Title } from "@mantine/core";
import { useHotkeys } from "@mantine/hooks";
import {
  IconAlertTriangle,
  IconArchive,
  IconArchiveOff,
  IconBoxMultiple,
  IconChevronDown,
  IconChevronRight,
  IconInfoCircle,
  IconPencil,
  IconPlus,
} from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { MilestoneSection } from "../milestones/section.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { CreateWorkItemModal } from "../work-items/create-modal.tsx";
import listClasses from "../work-items/list.module.css";
import { WorkItemList } from "../work-items/list.tsx";
import { AreaDialog } from "./area-dialogs.tsx";
import { MarkdownText } from "./markdown.tsx";
import {
  AreaIcon,
  AreaLink,
  invalidateStructure,
  KeyBadge,
  okEmpty,
  useAccess,
  useArea,
} from "./shared.tsx";

export function AreaPage({
  areaId,
  subAreaId,
}: {
  areaId: string;
  subAreaId?: string | undefined;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { canWrite } = useAccess();
  const area = useArea(areaId);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showDescription, setShowDescription] = useState<boolean | null>(null);

  const archived = area.data?.archivedAt != null;
  const writable = canWrite && !archived;
  useHotkeys([["c", () => writable && setCreating(true)]]);

  const restore = useMutation({
    mutationFn: async () =>
      okEmpty(
        await api.workspaces[":workspaceId"].areas[":areaId"].$patch({
          param: { workspaceId, areaId },
          json: { archived: false },
        }),
        t,
      ),
    onSettled: () => invalidateStructure(queryClient, workspaceId),
  });

  if (area.isPending) {
    return (
      <Group justify="center" p="xl">
        <Loader size="sm" />
      </Group>
    );
  }
  if (area.isError)
    return (
      <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
        {t("areas.notFound")}
      </Alert>
    );

  const data = area.data;
  const subArea = subAreaId ? data.subAreas.find((s) => s.id === subAreaId) : undefined;
  if (subAreaId && !subArea)
    return (
      <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
        {t("areas.notFound")}
      </Alert>
    );
  const shown = subArea ?? data;
  const description = shown.description;
  // Expanded while there is nothing else to look at.
  const count = subArea ? subArea.workItemCount : data.workItemCount;
  const expanded = showDescription ?? count === 0;

  return (
    <Stack gap="md">
      {archived && (
        <Alert color="info" icon={<IconArchive size={16} />} title={t("areas.archivedBanner")}>
          <Group justify="space-between">
            <Text size="sm">{t("areas.archivedBannerBody")}</Text>
            {canWrite && (
              <Button
                size="compact-sm"
                variant="default"
                leftSection={<IconArchiveOff size={14} />}
                loading={restore.isPending}
                onClick={() => restore.mutate()}
              >
                {t("areas.restore")}
              </Button>
            )}
          </Group>
        </Alert>
      )}
      <Group justify="space-between" wrap="wrap" align="flex-start">
        <Stack gap={4} style={{ minWidth: 0, flex: "1 1 240px" }}>
          <Group gap="sm" wrap="wrap">
            <AreaIcon area={data} size={26} />
            {subArea ? (
              <Title order={2} lineClamp={2}>
                <Text span inherit c="dimmed">
                  <AreaLink areaId={areaId}>{data.name}</AreaLink>
                </Text>
                {" / "}
                {subArea.name}
              </Title>
            ) : (
              <Title order={2} lineClamp={2}>
                {data.name}
              </Title>
            )}
            <KeyBadge areaKey={data.key} color={data.color} />
            {shown.archivedAt && (
              <Badge variant="light" color="info" leftSection={<IconInfoCircle size={14} />}>
                {t("areas.archived")}
              </Badge>
            )}
          </Group>
        </Stack>
        <Group className={listClasses.actions} gap={6}>
          {!subArea && (
            <Button
              variant="default"
              classNames={{ section: listClasses.actionIcon }}
              leftSection={<IconBoxMultiple size={14} />}
              onClick={() =>
                navigate({
                  to: "/workspaces/$workspaceId/areas/$areaId/archive",
                  params: { workspaceId, areaId },
                })
              }
            >
              {t("areas.workItemArchive")}
            </Button>
          )}
          {canWrite && !subArea && !archived && (
            <Button
              variant="default"
              classNames={{ section: listClasses.actionIcon }}
              leftSection={<IconPencil size={14} />}
              onClick={() => setEditing(true)}
            >
              {t("areas.edit")}
            </Button>
          )}
          {writable && (
            <Button
              classNames={{ section: listClasses.actionIcon }}
              leftSection={<IconPlus size={16} />}
              onClick={() => setCreating(true)}
            >
              {t("workItems.new")}
            </Button>
          )}
        </Group>
      </Group>

      {description.trim() !== "" && (
        <Stack gap={4}>
          <Button
            variant="subtle"
            size="compact-sm"
            justify="flex-start"
            style={{ alignSelf: "flex-start" }}
            leftSection={expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
            onClick={() => setShowDescription(!expanded)}
          >
            {t("areas.description")}
          </Button>
          <Collapse expanded={expanded}>
            <MarkdownText references>{description}</MarkdownText>
          </Collapse>
        </Stack>
      )}

      <MilestoneSection area={data} subAreaId={subAreaId} />

      <WorkItemList area={data} {...(subAreaId && { subAreaId })} />

      {writable && (
        <CreateWorkItemModal
          area={data}
          subAreaId={subAreaId}
          opened={creating}
          onClose={() => setCreating(false)}
        />
      )}
      {editing && <AreaDialog area={data} opened onClose={() => setEditing(false)} />}
    </Stack>
  );
}

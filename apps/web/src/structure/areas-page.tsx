/** "Manage → Areas": create, edit, archive, restore and delete areas and sub-areas. */
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Collapse,
  Group,
  Menu,
  Stack,
  Text,
  Title,
} from "@mantine/core";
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
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import {
  AreaDialog,
  DeleteAreaDialog,
  DeleteSubAreaDialog,
  SubAreaDialog,
} from "./area-dialogs.tsx";
import {
  type Area,
  AreaIcon,
  AreaLink,
  invalidateStructure,
  KeyBadge,
  okEmpty,
  type SubArea,
  useAccess,
  useAreas,
} from "./shared.tsx";

export function AreasPage() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const { canWrite, isOwner } = useAccess();
  const active = useAreas(false);
  const archived = useAreas(true);

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Area | null>(null);
  const [deleting, setDeleting] = useState<Area | null>(null);
  const [subAreaDialog, setSubAreaDialog] = useState<{ area: Area; subArea?: SubArea } | null>(
    null,
  );
  const [deletingSub, setDeletingSub] = useState<{ area: Area; subArea: SubArea } | null>(null);
  const [showArchive, setShowArchive] = useState(false);

  const archive = useMutation({
    mutationFn: async ({ area, value }: { area: Area; value: boolean }) =>
      okEmpty(
        await api.workspaces[":workspaceId"].areas[":areaId"].$patch({
          param: { workspaceId, areaId: area.id },
          json: { archived: value },
        }),
        t,
      ),
    onSettled: () => invalidateStructure(queryClient, workspaceId),
  });
  const archiveSub = useMutation({
    mutationFn: async ({
      area,
      subArea,
      value,
    }: {
      area: Area;
      subArea: SubArea;
      value: boolean;
    }) =>
      okEmpty(
        await api.workspaces[":workspaceId"].areas[":areaId"]["sub-areas"][":subAreaId"].$patch({
          param: { workspaceId, areaId: area.id, subAreaId: subArea.id },
          json: { archived: value },
        }),
        t,
      ),
    onSettled: () => invalidateStructure(queryClient, workspaceId),
  });

  const error = archive.error ?? archiveSub.error;
  const archivedAreas = archived.data ?? [];

  return (
    <Stack gap="lg">
      <Group justify="space-between">
        <Title order={2}>{t("areas.title")}</Title>
        {canWrite && (
          <Button leftSection={<IconPlus size={16} />} onClick={() => setCreating(true)}>
            {t("areas.new")}
          </Button>
        )}
      </Group>
      {error && (
        <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
          {error.message}
        </Alert>
      )}
      {active.data?.length === 0 && <Text c="dimmed">{t("areas.empty")}</Text>}
      {active.data?.map((area) => (
        <Card key={area.id} withBorder padding="md">
          <Stack gap="sm">
            <Group justify="space-between" wrap="nowrap">
              <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
                <AreaIcon area={area} size={22} />
                <AreaLink areaId={area.id}>
                  <Text fw={600} truncate>
                    {area.name}
                  </Text>
                </AreaLink>
                <KeyBadge areaKey={area.key} color={area.color} />
                <Text size="sm" c="dimmed" visibleFrom="sm">
                  {t("areas.workItemCount", { count: area.workItemCount })}
                </Text>
              </Group>
              {canWrite && (
                <Menu position="bottom-end" withinPortal>
                  <Menu.Target>
                    <ActionIcon variant="subtle" aria-label={t("areas.actions")}>
                      <IconDots size={18} />
                    </ActionIcon>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item
                      leftSection={<IconPencil size={14} />}
                      onClick={() => setEditing(area)}
                    >
                      {t("areas.edit")}
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<IconPlus size={14} />}
                      onClick={() => setSubAreaDialog({ area })}
                    >
                      {t("subAreas.add")}
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<IconArchive size={14} />}
                      onClick={() => archive.mutate({ area, value: true })}
                    >
                      {t("areas.archive")}
                    </Menu.Item>
                    {isOwner && (
                      <Menu.Item
                        leftSection={<IconTrash size={14} />}
                        onClick={() => setDeleting(area)}
                      >
                        {t("areas.delete")}
                      </Menu.Item>
                    )}
                  </Menu.Dropdown>
                </Menu>
              )}
            </Group>
            {area.subAreas.length > 0 && (
              <Stack gap={4} pl="md">
                {area.subAreas.map((subArea) => (
                  <SubAreaRow
                    key={subArea.id}
                    area={area}
                    subArea={subArea}
                    canWrite={canWrite}
                    onEdit={() => setSubAreaDialog({ area, subArea })}
                    onDelete={() => setDeletingSub({ area, subArea })}
                    onArchive={(value) => archiveSub.mutate({ area, subArea, value })}
                  />
                ))}
              </Stack>
            )}
          </Stack>
        </Card>
      ))}

      {archivedAreas.length > 0 && (
        <Stack gap="xs">
          <Button
            variant="subtle"
            justify="flex-start"
            leftSection={
              showArchive ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />
            }
            onClick={() => setShowArchive((s) => !s)}
            style={{ alignSelf: "flex-start" }}
          >
            {t("areas.archiveSection", { count: archivedAreas.length })}
          </Button>
          <Collapse expanded={showArchive}>
            <Stack gap="xs">
              {archivedAreas.map((area) => (
                <Card key={area.id} withBorder padding="sm">
                  <Group justify="space-between" wrap="nowrap">
                    <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
                      <AreaIcon area={area} size={20} />
                      <AreaLink areaId={area.id}>
                        <Text truncate>{area.name}</Text>
                      </AreaLink>
                      <KeyBadge areaKey={area.key} color={area.color} />
                      <Badge
                        variant="light"
                        color="info"
                        leftSection={<IconInfoCircle size={14} />}
                      >
                        {t("areas.archived")}
                      </Badge>
                    </Group>
                    {canWrite && (
                      <Group gap="xs" wrap="nowrap">
                        <Button
                          size="compact-sm"
                          variant="default"
                          leftSection={<IconArchiveOff size={14} />}
                          onClick={() => archive.mutate({ area, value: false })}
                        >
                          {t("areas.restore")}
                        </Button>
                        {isOwner && (
                          <ActionIcon
                            variant="subtle"
                            aria-label={t("areas.delete")}
                            onClick={() => setDeleting(area)}
                          >
                            <IconTrash size={16} />
                          </ActionIcon>
                        )}
                      </Group>
                    )}
                  </Group>
                </Card>
              ))}
            </Stack>
          </Collapse>
        </Stack>
      )}

      <AreaDialog opened={creating} onClose={() => setCreating(false)} />
      {editing && <AreaDialog area={editing} opened onClose={() => setEditing(null)} />}
      {subAreaDialog && (
        <SubAreaDialog
          opened
          area={subAreaDialog.area}
          {...(subAreaDialog.subArea && { subArea: subAreaDialog.subArea })}
          onClose={() => setSubAreaDialog(null)}
        />
      )}
      <DeleteAreaDialog area={deleting} onClose={() => setDeleting(null)} />
      <DeleteSubAreaDialog
        area={deletingSub?.area ?? null}
        subArea={deletingSub?.subArea ?? null}
        onClose={() => setDeletingSub(null)}
      />
    </Stack>
  );
}

function SubAreaRow({
  subArea,
  canWrite,
  onEdit,
  onDelete,
  onArchive,
}: {
  area: Area;
  subArea: SubArea;
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onArchive: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const archived = subArea.archivedAt !== null;
  return (
    <Group justify="space-between" wrap="nowrap">
      <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
        <Text size="sm" {...(archived && { c: "dimmed" })} truncate>
          {subArea.name}
        </Text>
        {archived && (
          <Badge size="sm" variant="light" color="info" leftSection={<IconInfoCircle size={14} />}>
            {t("areas.archived")}
          </Badge>
        )}
        <Text size="xs" c="dimmed">
          {t("areas.workItemCount", { count: subArea.workItemCount })}
        </Text>
      </Group>
      {canWrite && (
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <ActionIcon variant="subtle" size="sm" aria-label={t("areas.actions")}>
              <IconDots size={16} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={<IconPencil size={14} />} onClick={onEdit}>
              {t("subAreas.edit")}
            </Menu.Item>
            <Menu.Item
              leftSection={archived ? <IconArchiveOff size={14} /> : <IconArchive size={14} />}
              onClick={() => onArchive(!archived)}
            >
              {archived ? t("areas.restore") : t("areas.archive")}
            </Menu.Item>
            <Menu.Item leftSection={<IconTrash size={14} />} onClick={onDelete}>
              {t("subAreas.delete")}
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      )}
    </Group>
  );
}

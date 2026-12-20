/** All projects, grouped by status, with a collapsed archive. */
import { addGroupCounts, emptyGroupCounts, PROJECT_STATUSES } from "@leeroy/core";
import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Collapse,
  Group,
  Loader,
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
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { invalidateStructure, okEmpty, useAccess } from "../structure/shared.tsx";
import { DeleteProjectDialog, ProjectDialog } from "./project-dialogs.tsx";
import {
  ProgressBar,
  type Project,
  ProjectDates,
  ProjectIcon,
  ProjectStatusBadge,
  useProjects,
} from "./shared.tsx";

/** Archive or restore a project (any status). */
export function useArchiveProject() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ project, value }: { project: { id: string }; value: boolean }) =>
      okEmpty(
        await api.workspaces[":workspaceId"].projects[":projectId"].$patch({
          param: { workspaceId, projectId: project.id },
          json: { archived: value },
        }),
        t,
      ),
    onSettled: () => invalidateStructure(queryClient, workspaceId),
  });
}

export function ProjectsPage() {
  const { t } = useTranslation();
  const { canWrite } = useAccess();
  const active = useProjects(false);
  const archived = useProjects(true);
  const archive = useArchiveProject();

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [showArchive, setShowArchive] = useState(false);

  const archivedProjects = archived.data ?? [];

  return (
    <Stack gap="lg">
      <Group justify="space-between">
        <Title order={2}>{t("projects.title")}</Title>
        {canWrite && (
          <Button leftSection={<IconPlus size={16} />} onClick={() => setCreating(true)}>
            {t("projects.new")}
          </Button>
        )}
      </Group>
      {archive.error && (
        <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
          {archive.error.message}
        </Alert>
      )}
      {active.isPending && (
        <Group justify="center" p="xl">
          <Loader size="sm" />
        </Group>
      )}
      {active.data?.length === 0 && <Text c="dimmed">{t("projects.empty")}</Text>}
      {PROJECT_STATUSES.map((status) => {
        const list = (active.data ?? []).filter((p) => p.status === status);
        if (list.length === 0) return null;
        return (
          <Stack key={status} gap="xs">
            <Group gap="xs">
              <ProjectStatusBadge status={status} />
              <Text size="sm" c="dimmed">
                {list.length}
              </Text>
            </Group>
            {list.map((project) => (
              <ProjectRow
                key={project.id}
                project={project}
                canWrite={canWrite}
                onEdit={() => setEditing(project)}
                onDelete={() => setDeleting(project)}
                onArchive={(value) => archive.mutate({ project, value })}
              />
            ))}
          </Stack>
        );
      })}

      {archivedProjects.length > 0 && (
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
            {t("projects.archiveSection", { count: archivedProjects.length })}
          </Button>
          <Collapse expanded={showArchive}>
            <Stack gap="xs">
              {archivedProjects.map((project) => (
                <ProjectRow
                  key={project.id}
                  project={project}
                  canWrite={canWrite}
                  onEdit={() => setEditing(project)}
                  onDelete={() => setDeleting(project)}
                  onArchive={(value) => archive.mutate({ project, value })}
                />
              ))}
            </Stack>
          </Collapse>
        </Stack>
      )}

      {creating && <ProjectDialog opened onClose={() => setCreating(false)} />}
      {editing && <ProjectDialog project={editing} opened onClose={() => setEditing(null)} />}
      <DeleteProjectDialog project={deleting} onClose={() => setDeleting(null)} />
    </Stack>
  );
}

function ProjectRow({
  project,
  canWrite,
  onEdit,
  onDelete,
  onArchive,
}: {
  project: Project;
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onArchive: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const archived = project.archivedAt !== null;
  const counts = addGroupCounts(emptyGroupCounts(), project.counts);
  return (
    <Card withBorder padding="sm">
      <Group justify="space-between" wrap="wrap" gap="md">
        <Group gap="sm" wrap="nowrap" style={{ minWidth: 0, flex: "1 1 220px" }}>
          <ProjectIcon area={project} size={22} />
          <Stack gap={2} style={{ minWidth: 0, flex: 1 }}>
            <Group gap="xs" wrap="nowrap">
              <Link
                to="/workspaces/$workspaceId/projects/$projectId"
                params={{ workspaceId, projectId: project.id }}
                style={{ color: "inherit", textDecoration: "none", minWidth: 0 }}
              >
                <Text fw={600} truncate>
                  {project.name}
                </Text>
              </Link>
              {archived && (
                <Badge variant="light" color="info" leftSection={<IconInfoCircle size={14} />}>
                  {t("projects.archived")}
                </Badge>
              )}
            </Group>
            <ProjectDates project={project} />
          </Stack>
        </Group>
        <Box style={{ flex: "0 1 280px", minWidth: 120 }}>
          <ProgressBar counts={counts} />
        </Box>
        {canWrite && (
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <ActionIcon variant="subtle" aria-label={t("projects.actions")}>
                <IconDots size={18} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item leftSection={<IconPencil size={14} />} onClick={onEdit}>
                {t("projects.edit")}
              </Menu.Item>
              <Menu.Item
                leftSection={archived ? <IconArchiveOff size={14} /> : <IconArchive size={14} />}
                onClick={() => onArchive(!archived)}
              >
                {archived ? t("projects.restore") : t("projects.archive")}
              </Menu.Item>
              <Menu.Item leftSection={<IconTrash size={14} />} onClick={onDelete}>
                {t("projects.delete")}
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        )}
      </Group>
    </Card>
  );
}

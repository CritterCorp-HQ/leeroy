/** The "Projects" section of the navigation: non-archived projects that are still going. */
import { sidebarProjects } from "@leeroy/core";
import { ActionIcon, Box, Button, Group, NavLink, Text } from "@mantine/core";
import { IconPlus } from "@tabler/icons-react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAccess } from "../structure/shared.tsx";
import { ProjectDialog } from "./project-dialogs.tsx";
import { ProjectIcon, useProjects } from "./shared.tsx";

export function ProjectNav({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { canWrite } = useAccess();
  const projects = useProjects();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [creating, setCreating] = useState(false);
  const base = `/workspaces/${workspaceId}/projects`;
  const listed = sidebarProjects(projects.data ?? []);
  const empty = projects.data?.length === 0;

  return (
    <Box>
      <Group justify="space-between" px="sm" mb={2}>
        <Text size="xs" fw={600} c="dimmed" tt="uppercase">
          {t("workspace.projects")}
        </Text>
        {canWrite && (
          <ActionIcon
            variant="subtle"
            color="gray"
            size="sm"
            aria-label={t("projects.new")}
            onClick={() => setCreating(true)}
          >
            <IconPlus size={14} />
          </ActionIcon>
        )}
      </Group>
      {empty && (
        <Box px="sm" py={4}>
          {canWrite ? (
            <Button
              variant="light"
              size="compact-sm"
              leftSection={<IconPlus size={14} />}
              onClick={() => setCreating(true)}
            >
              {t("projects.createFirst")}
            </Button>
          ) : (
            <Text size="sm" c="dimmed">
              {t("projects.empty")}
            </Text>
          )}
        </Box>
      )}
      {listed.map((project) => (
        <NavLink
          key={project.id}
          renderRoot={(props) => (
            <Link
              to="/workspaces/$workspaceId/projects/$projectId"
              params={{ workspaceId, projectId: project.id }}
              {...props}
            />
          )}
          label={project.name}
          leftSection={<ProjectIcon area={project} />}
          active={pathname === `${base}/${project.id}`}
          style={{ borderRadius: "var(--mantine-radius-sm)" }}
        />
      ))}
      {!empty && (
        <NavLink
          renderRoot={(props) => (
            <Link
              to="/workspaces/$workspaceId/projects"
              params={{ workspaceId }}
              activeOptions={{ exact: true }}
              {...props}
            />
          )}
          label={t("projects.all")}
          active={pathname === base}
          c="dimmed"
          style={{ borderRadius: "var(--mantine-radius-sm)" }}
        />
      )}
      {creating && (
        <ProjectDialog
          opened
          onClose={() => setCreating(false)}
          onSaved={(project) =>
            navigate({
              to: "/workspaces/$workspaceId/projects/$projectId",
              params: { workspaceId, projectId: project.id },
            })
          }
        />
      )}
    </Box>
  );
}

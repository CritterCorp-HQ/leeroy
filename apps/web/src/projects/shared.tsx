/** What the project screens share: queries, types, the progress bar. */

import type { GroupCounts, ProjectStatus } from "@leeroy/core";
import {
  isTargetOverdue,
  PROJECT_STATUSES,
  projectProgress,
  STATUS_GROUP_COLORS,
  STATUS_GROUPS,
} from "@leeroy/core";
import { Badge, Group, Text, Tooltip } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { colorVar, ok, queryKeys } from "../structure/shared.tsx";
import classes from "./progress-bar.module.css";

type ListProjects = (typeof api.workspaces)[":workspaceId"]["projects"]["$get"];
export type Project = Extract<InferResponseType<ListProjects>, unknown[]>[number];
type GetProject = (typeof api.workspaces)[":workspaceId"]["projects"][":projectId"]["$get"];
export type ProjectDetail = Extract<InferResponseType<GetProject, 200>, { id: string }>;

export type { ProjectStatus };
export { PROJECT_STATUSES };

/** Mantine color of each project status. */
export const projectStatusColor: Record<ProjectStatus, string> = {
  backlog: "gray",
  planned: "blue",
  in_progress: "orange",
  paused: "yellow",
  completed: "green",
  cancelled: "red",
};

export function useProjects(archived = false) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: queryKeys.projects(workspaceId, archived),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"].projects.$get({
          param: { workspaceId },
          query: archived ? { archived: "true" } : {},
        }),
        t,
      ) as Promise<Project[]>,
  });
}

export function useProject(projectId: string) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: queryKeys.project(workspaceId, projectId),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"].projects[":projectId"].$get({
          param: { workspaceId, projectId },
        }),
        t,
      ) as Promise<ProjectDetail>,
  });
}

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  const { t } = useTranslation();
  return (
    <Badge variant="light" bg={colorVar(projectStatusColor[status], 2)}>
      {t(`projectStatus.${status}`)}
    </Badge>
  );
}

/** Emoji, otherwise a dot in the project's color. */
export { AreaIcon as ProjectIcon } from "../structure/shared.tsx";

/** A bar split by status group (colors of the groups) and "x of y done". */
export function ProgressBar({
  counts,
  withText = true,
}: {
  counts: GroupCounts;
  withText?: boolean;
}) {
  const { t } = useTranslation();
  const { done, total } = projectProgress(counts);
  const sections = STATUS_GROUPS.filter((group) => group !== "cancelled" && counts[group] > 0);
  return (
    <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
      <div
        className={classes.bar}
        role="img"
        aria-label={
          total === 0 ? t("projects.progressNone") : t("projects.progress", { done, total })
        }
      >
        {sections.map((group) => (
          <Tooltip key={group} label={`${t(`statusGroups.${group}`)}: ${counts[group]}`}>
            <div
              className={classes.segment}
              data-group={group}
              style={
                {
                  flexGrow: counts[group],
                  flexBasis: 0,
                  "--segment": colorVar(STATUS_GROUP_COLORS[group], 7),
                } as CSSProperties
              }
            />
          </Tooltip>
        ))}
      </div>
      {withText && (
        <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
          {total === 0 ? t("projects.progressNone") : t("projects.progress", { done, total })}
        </Text>
      )}
    </Group>
  );
}

/** Today as `YYYY-MM-DD` in the browser's time zone. */
export const todayDate = () => new Intl.DateTimeFormat("sv-SE").format(new Date());

/** A project's dates; a target date in the past is red while the project isn't over. */
export function ProjectDates({
  project,
}: {
  project: Pick<Project, "startDate" | "targetDate" | "status">;
}) {
  const { t } = useTranslation();
  const { calendarDate } = useFormat();
  if (!project.startDate && !project.targetDate) return null;
  const overdue = isTargetOverdue(project, todayDate());
  return (
    <Group gap={4} wrap="nowrap">
      {project.startDate && (
        <Text size="xs" c="dimmed">
          {calendarDate(project.startDate)}
        </Text>
      )}
      {project.startDate && project.targetDate && (
        <Text size="xs" c="dimmed">
          →
        </Text>
      )}
      {project.targetDate && (
        <Tooltip label={t("projects.targetOverdue")} disabled={!overdue}>
          <Text
            size="xs"
            c={overdue ? "black" : "dimmed"}
            bg={overdue ? "warning" : "transparent"}
            fw={overdue ? 600 : undefined}
          >
            {calendarDate(project.targetDate)}
          </Text>
        </Tooltip>
      )}
    </Group>
  );
}

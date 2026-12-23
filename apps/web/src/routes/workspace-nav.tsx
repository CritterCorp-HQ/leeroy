/** The navigation of a workspace (sidebar, a drawer on phones): the app's screens, then management. */
import { Box, Divider, NavLink, Stack, Text, Title } from "@mantine/core";
import {
  IconAlertTriangle,
  IconBrandGithub,
  IconCategory,
  IconHome,
  IconInbox,
  IconKey,
  IconLayoutGrid,
  IconRuler2,
  IconSettings,
  IconTags,
  IconUsers,
} from "@tabler/icons-react";
import { Link, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ProjectNav } from "../projects/project-nav.tsx";
import { useSinglePerson } from "../session.ts";
import { AreaNav } from "../structure/area-nav.tsx";
import { ViewNav } from "../views/view-nav.tsx";
import { useGitHubAccesses } from "./github.tsx";
import { useCurrentWorkspace } from "./workspaces.tsx";

type Section =
  | "areas"
  | "labels"
  | "types"
  | "weight-scales"
  | "members"
  | "intakes"
  | "github"
  | "api-tokens"
  | "settings";

export function WorkspaceNav({ workspaceId, name }: { workspaceId: string; name: string }) {
  const { t } = useTranslation();
  const singlePerson = useSinglePerson();
  // A token GitHub rejects is a notice for owners (ADR 0112).
  const isOwner = useCurrentWorkspace()?.role === "owner";
  const rejected = useGitHubAccesses(isOwner).data?.some((access) => access.rejectedAt);
  // Subscribes to navigation; reading `router.state` directly wouldn't re-render the links.
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const base = `/workspaces/${workspaceId}`;
  const overviewActive = pathname === base || pathname === `${base}/`;
  const isActive = (path: string) => pathname === `${base}/${path}`;

  const link = (
    label: string,
    icon: ReactNode,
    to: "/workspaces/$workspaceId" | `/workspaces/$workspaceId/${Section}`,
    active: boolean,
    warning?: string,
  ) => (
    <NavLink
      renderRoot={(props) => (
        <Link to={to} params={{ workspaceId }} activeOptions={{ exact: true }} {...props} />
      )}
      label={label}
      leftSection={icon}
      rightSection={
        warning && (
          <IconAlertTriangle size={16} color="var(--mantine-color-danger-8)" aria-label={warning} />
        )
      }
      active={active}
      style={{ borderRadius: "var(--mantine-radius-sm)" }}
    />
  );
  const icon = (Icon: typeof IconSettings) => <Icon size={18} stroke={1.5} />;

  return (
    <Stack gap="xs" p="xs" component="nav" aria-label={name}>
      <Title order={4} px="sm" mb={4} lineClamp={2}>
        {name}
      </Title>
      {link(t("workspace.overview"), icon(IconHome), "/workspaces/$workspaceId", overviewActive)}
      <Divider size={1} color="gray.4" my="xs" />
      <ViewNav workspaceId={workspaceId} />
      <Divider size={1} color="gray.4" my="xs" />
      <AreaNav workspaceId={workspaceId} />
      <Divider size={1} color="gray.4" my="xs" />
      <ProjectNav workspaceId={workspaceId} />
      <Divider size={1} color="gray.4" my="xs" />
      <Box>
        <Text size="xs" fw={700} c="gray.8" tt="uppercase" px="sm" mb={2}>
          {t("workspace.manage")}
        </Text>
        {link(
          t("workspace.areasManage"),
          icon(IconLayoutGrid),
          "/workspaces/$workspaceId/areas",
          pathname === `${base}/areas`,
        )}
        {link(
          t("workspace.labels"),
          icon(IconTags),
          "/workspaces/$workspaceId/labels",
          isActive("labels"),
        )}
        {link(
          t("workspace.types"),
          icon(IconCategory),
          "/workspaces/$workspaceId/types",
          pathname === `${base}/types` || pathname.startsWith(`${base}/types/`),
        )}
        {link(
          t("workspace.weightScales"),
          icon(IconRuler2),
          "/workspaces/$workspaceId/weight-scales",
          isActive("weight-scales"),
        )}
        {link(
          t("workspace.intakes"),
          icon(IconInbox),
          "/workspaces/$workspaceId/intakes",
          isActive("intakes"),
        )}
        {link(
          t("workspace.github"),
          icon(IconBrandGithub),
          "/workspaces/$workspaceId/github",
          isActive("github"),
          rejected ? t("github.access.rejectedBadge") : undefined,
        )}
        {!singlePerson &&
          link(
            t("workspace.members"),
            icon(IconUsers),
            "/workspaces/$workspaceId/members",
            isActive("members"),
          )}
        {link(
          t("workspace.apiTokens"),
          icon(IconKey),
          "/workspaces/$workspaceId/api-tokens",
          isActive("api-tokens"),
        )}
        {link(
          t("workspace.settings"),
          icon(IconSettings),
          "/workspaces/$workspaceId/settings",
          isActive("settings"),
        )}
      </Box>
    </Stack>
  );
}

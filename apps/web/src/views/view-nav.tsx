/** The "Views" section of the navigation: all work items, then the saved views of the workspace. */
import { ActionIcon, Box, Group, NavLink, Text } from "@mantine/core";
import { IconLayoutList, IconPlus, IconStack2 } from "@tabler/icons-react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAccess } from "../structure/shared.tsx";
import { useSaveView, useViews } from "./shared.ts";
import { ViewNameModal } from "./view-page.tsx";

export function ViewNav({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { canWrite } = useAccess();
  const views = useViews();
  const save = useSaveView();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [creating, setCreating] = useState(false);
  const base = `/workspaces/${workspaceId}`;
  const style = { borderRadius: "var(--mantine-radius-sm)" };

  return (
    <Box>
      <Group justify="space-between" px="sm" mb={2}>
        <Text size="xs" fw={700} c="gray.8" tt="uppercase">
          {t("views.section")}
        </Text>
        {canWrite && (
          <ActionIcon
            variant="subtle"
            size="sm"
            aria-label={t("views.new")}
            onClick={() => setCreating(true)}
          >
            <IconPlus size={14} />
          </ActionIcon>
        )}
      </Group>
      <NavLink
        renderRoot={(props) => (
          <Link
            to="/workspaces/$workspaceId/work-items"
            params={{ workspaceId }}
            search={{}}
            {...props}
          />
        )}
        label={t("views.allTitle")}
        leftSection={<IconStack2 size={18} stroke={1.5} />}
        active={pathname === `${base}/work-items` || pathname.startsWith(`${base}/work-items/`)}
        style={style}
      />
      {(views.data ?? []).map((view) => (
        <NavLink
          key={view.id}
          renderRoot={(props) => (
            <Link
              to="/workspaces/$workspaceId/views/$viewId"
              params={{ workspaceId, viewId: view.id }}
              search={{}}
              {...props}
            />
          )}
          label={view.name}
          leftSection={<IconLayoutList size={18} stroke={1.5} />}
          active={pathname === `${base}/views/${view.id}`}
          style={style}
        />
      ))}
      {creating && (
        <ViewNameModal
          title={t("views.new")}
          initial=""
          pending={save.isPending}
          error={save.error?.message}
          onClose={() => {
            setCreating(false);
            save.reset();
          }}
          onSubmit={(name) =>
            save.mutate(
              { name },
              {
                onSuccess: (created) => {
                  setCreating(false);
                  navigate({
                    to: "/workspaces/$workspaceId/views/$viewId",
                    params: { workspaceId, viewId: created.id },
                    search: {},
                  });
                },
              },
            )
          }
        />
      )}
    </Box>
  );
}

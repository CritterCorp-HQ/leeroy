import { MAX_WORKSPACE_NAME_LENGTH } from "@leeroy/core";
import {
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Flex,
  Group,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { meQuery, useSinglePerson } from "../session.ts";
import { AreaDialog } from "../structure/area-dialogs.tsx";
import { AreaIcon, AreaLink, KeyBadge, useAreas } from "../structure/shared.tsx";
import { AiSettingsCard } from "./ai-settings.tsx";
import { WorkspaceNav } from "./workspace-nav.tsx";

export function useWorkspaceId() {
  const { workspaceId } = useParams({ strict: false }) as { workspaceId?: string };
  if (!workspaceId) throw new Error("workspaceId missing in route");
  return workspaceId;
}

/** The current workspace (from the URL) with the user's role in it. */
export function useCurrentWorkspace() {
  const workspaceId = useWorkspaceId();
  const me = useQuery(meQuery);
  return me.data?.workspaces.find((b) => b.id === workspaceId);
}

export function WorkspacesPage() {
  const { t } = useTranslation();
  const me = useQuery(meQuery);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");

  const create = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces.$post({ json: { name: name.trim() } });
      if (!res.ok) throw new Error(t("workspaces.createFailed"));
      return res.json();
    },
    onSuccess: async (workspace) => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await navigate({ to: "/workspaces/$workspaceId", params: { workspaceId: workspace.id } });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <Stack gap="lg" maw={640} mx="auto">
      <Title order={2}>{t("workspaces.title")}</Title>
      {me.isError && (
        <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
          {t("workspaces.loadFailed")}
        </Alert>
      )}
      {me.data?.workspaces.length === 0 && <Text c="dimmed">{t("workspaces.empty")}</Text>}
      {me.data?.workspaces.map((workspace) => (
        <Card key={workspace.id} withBorder padding="md">
          <Group justify="space-between">
            <div>
              <Text fw={600}>{workspace.name}</Text>
              <Badge variant="light">{t(`roles.${workspace.role}`)}</Badge>
            </div>
            <Button
              variant="default"
              onClick={() =>
                navigate({ to: "/workspaces/$workspaceId", params: { workspaceId: workspace.id } })
              }
            >
              {t("workspaces.open")}
            </Button>
          </Group>
        </Card>
      ))}

      <Card withBorder padding="lg">
        <form onSubmit={submit}>
          <Stack gap="sm">
            <Title order={4}>{t("workspaces.createTitle")}</Title>
            <TextInput
              label={t("workspaces.name")}
              placeholder={t("workspaces.namePlaceholder")}
              required
              maxLength={MAX_WORKSPACE_NAME_LENGTH}
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            {create.isError && (
              <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
                {create.error.message}
              </Alert>
            )}
            <Group>
              <Button type="submit" loading={create.isPending}>
                {t("workspaces.create")}
              </Button>
            </Group>
          </Stack>
        </form>
      </Card>
    </Stack>
  );
}

/** Frame of everything under `/workspaces/$workspaceId`: navigation (wide screens) next to the page. */
export function WorkspaceLayout() {
  const workspace = useCurrentWorkspace();
  const workspaceId = useWorkspaceId();
  if (!workspace) return null;
  // The navigation scrolls with the page: one scroll position, not two.
  return (
    <Flex gap="xl" align="flex-start" maw={1500} mx="auto">
      <Box w={260} visibleFrom="sm" style={{ flexShrink: 0 }}>
        <WorkspaceNav workspaceId={workspaceId} name={workspace.name} />
      </Box>
      <Box style={{ flex: 1, minWidth: 0 }}>
        <Outlet />
      </Box>
    </Flex>
  );
}

/** The workspace's start page: its areas, or the invitation to create the first one. */
export function WorkspaceOverviewPage() {
  const { t } = useTranslation();
  const workspace = useCurrentWorkspace();
  const areas = useAreas();
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const workspaceId = useWorkspaceId();
  if (!workspace) return null;
  const canWrite = workspace.role !== "viewer";
  return (
    <Stack gap="md">
      <Title order={2}>{workspace.name}</Title>
      {areas.data?.length === 0 && (
        <Card withBorder padding="xl">
          <Stack align="center" gap="sm">
            <Title order={4}>{t("areas.emptyTitle")}</Title>
            <Text c="dimmed" ta="center">
              {canWrite ? t("areas.emptyBody") : t("areas.emptyViewer")}
            </Text>
            {canWrite && (
              <Button onClick={() => setCreating(true)}>{t("areas.createFirst")}</Button>
            )}
          </Stack>
        </Card>
      )}
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
        {areas.data?.map((area) => (
          <AreaLink key={area.id} areaId={area.id}>
            <Card withBorder padding="md">
              <Group gap="sm" wrap="nowrap">
                <AreaIcon area={area} size={24} />
                <Stack gap={2} style={{ minWidth: 0 }}>
                  <Group gap="xs" wrap="nowrap">
                    <Text fw={600} truncate>
                      {area.name}
                    </Text>
                    <KeyBadge areaKey={area.key} color={area.color} />
                  </Group>
                  <Text size="sm" c="dimmed">
                    {t("areas.workItemCount", { count: area.workItemCount })}
                  </Text>
                </Stack>
              </Group>
            </Card>
          </AreaLink>
        ))}
      </SimpleGrid>
      {creating && (
        <AreaDialog
          opened
          onClose={() => setCreating(false)}
          onSaved={(area) =>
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

export function WorkspaceSettingsPage() {
  const { t } = useTranslation();
  const workspace = useCurrentWorkspace();
  const workspaceId = useWorkspaceId();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const singlePerson = useSinglePerson();

  const rename = useMutation({
    mutationFn: async (next: string) => {
      const res = await api.workspaces[":workspaceId"].$patch({
        param: { workspaceId },
        json: { name: next },
      });
      if (!res.ok) throw new Error(t("members.failed"));
    },
    onSuccess: async () => {
      setName(null);
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    },
  });
  const remove = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces[":workspaceId"].$delete({ param: { workspaceId } });
      if (!res.ok) throw new Error(t("members.failed"));
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await navigate({ to: "/workspaces" });
    },
  });

  if (!workspace) return null;
  return (
    <Stack gap="lg">
      <Title order={2}>{t("workspace.settings")}</Title>
      {!singlePerson && (
        <Text>{t("workspace.yourRole", { role: t(`roles.${workspace.role}`) })}</Text>
      )}

      {workspace.role === "owner" && <AiSettingsCard />}

      {workspace.role === "owner" && (
        <Card withBorder padding="lg">
          <Stack gap="md">
            <Title order={4}>{workspace.name}</Title>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (name?.trim()) rename.mutate(name.trim());
              }}
            >
              <Group align="flex-end">
                <TextInput
                  label={t("workspace.rename")}
                  maxLength={MAX_WORKSPACE_NAME_LENGTH}
                  value={name ?? workspace.name}
                  onChange={(e) => setName(e.currentTarget.value)}
                  style={{ flex: 1 }}
                />
                <Button
                  type="submit"
                  variant="default"
                  loading={rename.isPending}
                  disabled={name === null}
                >
                  {t("workspace.save")}
                </Button>
              </Group>
            </form>
            {singlePerson ? null : confirmDelete ? (
              <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
                <Stack gap="sm">
                  <Text size="sm">{t("workspace.deleteConfirm", { name: workspace.name })}</Text>
                  <Group>
                    <Button
                      color="danger"
                      loading={remove.isPending}
                      onClick={() => remove.mutate()}
                    >
                      {t("workspace.deleteReally")}
                    </Button>
                    <Button variant="default" onClick={() => setConfirmDelete(false)}>
                      {t("workspace.cancel")}
                    </Button>
                  </Group>
                </Stack>
              </Alert>
            ) : (
              <Group>
                <Button variant="subtle" onClick={() => setConfirmDelete(true)}>
                  {t("workspace.delete")}
                </Button>
              </Group>
            )}
          </Stack>
        </Card>
      )}
    </Stack>
  );
}

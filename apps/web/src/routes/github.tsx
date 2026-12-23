/** Manage → GitHub: accesses and repository connections (ADR 0112). */

import {
  GITHUB_DUPLICATE_MODES,
  GITHUB_ERROR_CODES,
  type GitHubDuplicateMode,
  type GitHubErrorCode,
} from "@leeroy/core";
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Menu,
  Modal,
  PasswordInput,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconCheck,
  IconDots,
  IconInfoCircle,
  IconPlus,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { notify } from "../notify.tsx";
import { allowedTypesOf, ok, okEmpty, useAreas, useWorkItemTypes } from "../structure/shared.tsx";
import { AiOptionsFields, type CLASSIFY, noClassify } from "./ai-options.tsx";
import classes from "./intakes.module.css";
import { useCurrentWorkspace, useWorkspaceId } from "./workspaces.tsx";

export const githubKeys = (workspaceId: string) => ({
  accesses: ["workspaces", workspaceId, "github", "accesses"],
  connections: ["workspaces", workspaceId, "github", "connections"],
});

export function useGitHubConnections() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: githubKeys(workspaceId).connections,
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"].github.connections.$get({ param: { workspaceId } }),
        t,
      ),
  });
}
type Connection = NonNullable<ReturnType<typeof useGitHubConnections>["data"]>[number];

/** Owners only; for others the query stays off. */
export function useGitHubAccesses(enabled: boolean) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: githubKeys(workspaceId).accesses,
    enabled,
    queryFn: async () =>
      ok(await api.workspaces[":workspaceId"].github.accesses.$get({ param: { workspaceId } }), t),
  });
}
type Access = NonNullable<ReturnType<typeof useGitHubAccesses>["data"]>[number];

function useRefresh() {
  const queryClient = useQueryClient();
  const workspaceId = useWorkspaceId();
  return () => queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "github"] });
}

const onError = (error: Error) => notify({ color: "danger", message: error.message });

function AccessDialog({ access, onClose }: { access: Access | null; onClose: () => void }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const refresh = useRefresh();
  const [name, setName] = useState(access?.name ?? "");
  const [token, setToken] = useState("");
  const save = useMutation({
    mutationFn: async () =>
      access
        ? ok(
            await api.workspaces[":workspaceId"].github.accesses[":accessId"].$patch({
              param: { workspaceId, accessId: access.id },
              json: { name, ...(token.trim() !== "" && { token }) },
            }),
            t,
          )
        : ok(
            await api.workspaces[":workspaceId"].github.accesses.$post({
              param: { workspaceId },
              json: { name, token },
            }),
            t,
          ),
    onError,
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <Modal
      opened
      onClose={onClose}
      title={access ? t("github.access.edit") : t("github.access.new")}
    >
      <Stack gap="sm">
        <TextInput
          required
          label={t("github.access.name")}
          description={t("github.access.nameHint")}
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <PasswordInput
          required={!access}
          label={t("github.access.token")}
          description={access ? t("github.access.tokenKeep") : t("github.access.tokenHint")}
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.currentTarget.value)}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={name.trim() === "" || (!access && token.trim() === "")}
            loading={save.isPending}
            onClick={() => save.mutate()}
          >
            {t("common.save")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

interface Draft {
  accessId: string | null;
  repository: string;
  /** `areaId` or `areaId/subAreaId`. */
  target: string | null;
  typeId: string | null;
  statusId: string | null;
  completedStatusId: string | null;
  cancelledStatusId: string | null;
  paused: boolean;
  aiDuplicateMode: GitHubDuplicateMode | null;
  aiClassify: Record<(typeof CLASSIFY)[number], boolean>;
  aiHints: string;
}

export function ConnectionDialog({
  connection,
  accesses,
  onClose,
}: {
  connection: Connection | null;
  accesses: Access[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const refresh = useRefresh();
  const areas = useAreas();
  const types = useWorkItemTypes();
  const [draft, setDraft] = useState<Draft>(
    connection
      ? {
          accessId: connection.accessId,
          repository: connection.repository,
          target: connection.subAreaId
            ? `${connection.areaId}/${connection.subAreaId}`
            : connection.areaId,
          typeId: connection.typeId,
          statusId: connection.statusId,
          completedStatusId: connection.completedStatusId,
          cancelledStatusId: connection.cancelledStatusId,
          paused: connection.paused,
          aiDuplicateMode: connection.aiDuplicateMode as GitHubDuplicateMode | null,
          aiClassify: { ...noClassify, ...connection.aiClassify },
          aiHints: connection.aiHints,
        }
      : {
          accessId: accesses.length === 1 ? (accesses[0]?.id ?? null) : null,
          repository: "",
          target: null,
          typeId: null,
          statusId: null,
          completedStatusId: null,
          cancelledStatusId: null,
          paused: false,
          aiDuplicateMode: null,
          aiClassify: noClassify,
          aiHints: "",
        },
  );
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const [areaId = "", subAreaId = null] = (draft.target ?? "").split("/");
  const area = areas.data?.find((a) => a.id === areaId);
  const allowed = area ? allowedTypesOf(area, types.data) : [];
  const type = allowed.find((x) => x.id === draft.typeId);
  const targets = (areas.data ?? []).flatMap((a) => [
    { value: a.id, label: a.name },
    ...a.subAreas
      .filter((s) => !s.archivedAt)
      .map((s) => ({ value: `${a.id}/${s.id}`, label: `${a.name} › ${s.name}` })),
  ]);
  const statusesOf = (group?: "completed" | "cancelled") =>
    (type?.statuses ?? [])
      .filter((s) => !group || s.group === group)
      .map((s) => ({ value: s.id, label: s.name }));
  const statuses = statusesOf();

  const forbidden = (attribute: "labels" | "priority" | "weight" | "startDate" | "dueDate") =>
    (type?.attributes as Record<string, string> | undefined)?.[attribute] === "forbidden";
  const classifyOffered = {
    subArea: subAreaId === null,
    labels: !forbidden("labels"),
    priority: !forbidden("priority"),
    weight: !forbidden("weight"),
    dates: !forbidden("startDate") && !forbidden("dueDate"),
  };

  const save = useMutation({
    mutationFn: async () => {
      const common = {
        accessId: draft.accessId as string,
        typeId: draft.typeId as string,
        statusId: draft.statusId as string,
        completedStatusId: draft.completedStatusId as string,
        cancelledStatusId: draft.cancelledStatusId as string,
        paused: draft.paused,
        aiDuplicateMode: draft.aiDuplicateMode,
        aiClassify: draft.aiClassify,
        aiHints: draft.aiHints,
      };
      if (connection)
        return ok(
          await api.workspaces[":workspaceId"].github.connections[":connectionId"].$patch({
            param: { workspaceId, connectionId: connection.id },
            json: common,
          }),
          t,
        );
      return ok(
        await api.workspaces[":workspaceId"].github.connections.$post({
          param: { workspaceId },
          json: { ...common, repository: draft.repository, areaId, subAreaId },
        }),
        t,
      );
    },
    onError,
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });

  const valid =
    draft.accessId !== null &&
    draft.repository.trim() !== "" &&
    draft.target !== null &&
    draft.typeId !== null &&
    draft.statusId !== null &&
    draft.completedStatusId !== null &&
    draft.cancelledStatusId !== null;
  return (
    <Modal
      opened
      onClose={onClose}
      size="lg"
      title={connection ? t("github.connection.edit") : t("github.connection.new")}
    >
      <Stack gap="sm">
        <Select
          required
          allowDeselect={false}
          label={t("github.connection.access")}
          data={accesses.map((a) => ({ value: a.id, label: a.name }))}
          value={draft.accessId}
          onChange={(value) => set("accessId", value)}
        />
        <TextInput
          required
          label={t("github.connection.repository")}
          description={connection ? t("github.connection.fixed") : undefined}
          placeholder={t("github.connection.repositoryPlaceholder")}
          disabled={connection !== null}
          value={draft.repository}
          onChange={(e) => set("repository", e.currentTarget.value)}
        />
        <Select
          required
          searchable
          label={t("github.connection.target")}
          description={connection ? t("github.connection.fixed") : undefined}
          disabled={connection !== null}
          data={targets}
          value={draft.target}
          onChange={(value) =>
            setDraft((d) => ({
              ...d,
              target: value,
              typeId: null,
              statusId: null,
              completedStatusId: null,
              cancelledStatusId: null,
            }))
          }
        />
        <Select
          required
          label={t("github.connection.type")}
          data={allowed.map((x) => ({ value: x.id, label: x.name }))}
          value={draft.typeId}
          onChange={(value) => {
            // Preselect the first status of each target group.
            const next = allowed.find((x) => x.id === value);
            const first = (group: string) => next?.statuses.find((s) => s.group === group)?.id;
            setDraft((d) => ({
              ...d,
              typeId: value,
              statusId: null,
              completedStatusId: first("completed") ?? null,
              cancelledStatusId: first("cancelled") ?? null,
            }));
          }}
        />
        <Select
          required
          label={t("github.connection.status")}
          description={t("github.connection.statusHint")}
          data={statuses}
          value={draft.statusId}
          onChange={(value) => set("statusId", value)}
        />
        <Select
          required
          label={t("github.connection.completedStatus")}
          data={statusesOf("completed")}
          value={draft.completedStatusId}
          onChange={(value) => set("completedStatusId", value)}
        />
        <Select
          required
          label={t("github.connection.cancelledStatus")}
          data={statusesOf("cancelled")}
          value={draft.cancelledStatusId}
          onChange={(value) => set("cancelledStatusId", value)}
        />
        <AiOptionsFields
          modes={GITHUB_DUPLICATE_MODES}
          intro={t("github.aiIntro")}
          hintsLabel={t("github.aiHints")}
          value={draft}
          offered={classifyOffered}
          onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
        />
        <Switch
          label={t("github.connection.paused")}
          checked={draft.paused}
          onChange={(e) => set("paused", e.currentTarget.checked)}
        />
        <Text size="xs" c="dimmed">
          {t("github.connection.hint")}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button disabled={!valid} loading={save.isPending} onClick={() => save.mutate()}>
            {t("common.save")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

const errorCode = (code: string): GitHubErrorCode =>
  GITHUB_ERROR_CODES.find((c) => c === code) ?? "internal";

export function GitHubPage() {
  const { t } = useTranslation();
  const { relativeTime } = useFormat();
  const workspaceId = useWorkspaceId();
  const isOwner = useCurrentWorkspace()?.role === "owner";
  const accesses = useGitHubAccesses(isOwner);
  const connections = useGitHubConnections();
  const areas = useAreas();
  const refresh = useRefresh();
  const [access, setAccess] = useState<Access | "new" | null>(null);
  const [editing, setEditing] = useState<Connection | "new" | null>(null);

  const removeAccess = useMutation({
    mutationFn: async (id: string) =>
      okEmpty(
        await api.workspaces[":workspaceId"].github.accesses[":accessId"].$delete({
          param: { workspaceId, accessId: id },
        }),
        t,
      ),
    onError,
    onSettled: refresh,
  });
  const removeConnection = useMutation({
    mutationFn: async (id: string) =>
      okEmpty(
        await api.workspaces[":workspaceId"].github.connections[":connectionId"].$delete({
          param: { workspaceId, connectionId: id },
        }),
        t,
      ),
    onError,
    onSettled: refresh,
  });
  const pause = useMutation({
    mutationFn: async (connection: Connection) =>
      ok(
        await api.workspaces[":workspaceId"].github.connections[":connectionId"].$patch({
          param: { workspaceId, connectionId: connection.id },
          json: { paused: !connection.paused },
        }),
        t,
      ),
    onError,
    onSettled: refresh,
  });
  const syncNow = useMutation({
    mutationFn: async (id: string) =>
      okEmpty(
        await api.workspaces[":workspaceId"].github.connections[":connectionId"].sync.$post({
          param: { workspaceId, connectionId: id },
        }),
        t,
      ),
    onError,
    onSuccess: () => {
      notify({ color: "success", message: t("github.connection.syncStarted") });
      // The worker takes a few seconds.
      setTimeout(refresh, 5000);
    },
  });

  const targetName = (connection: Connection) => {
    const area = areas.data?.find((a) => a.id === connection.areaId);
    const sub = area?.subAreas.find((s) => s.id === connection.subAreaId);
    return sub ? `${area?.name} › ${sub.name}` : (area?.name ?? t("github.connection.archived"));
  };

  return (
    <Stack gap="md">
      <Title order={2}>{t("github.title")}</Title>
      <Text size="sm" c="dimmed">
        {t("github.intro")}
      </Text>
      {accesses.data
        ?.filter((a) => a.rejectedAt)
        .map((a) => (
          <Alert key={a.id} color="danger" icon={<IconAlertTriangle size={16} />}>
            {t("github.access.rejected", { name: a.name })}
          </Alert>
        ))}

      {isOwner && (
        <Stack gap="xs">
          <Group justify="space-between">
            <Title order={3}>{t("github.access.title")}</Title>
            <Button
              variant="default"
              leftSection={<IconPlus size={16} />}
              onClick={() => setAccess("new")}
            >
              {t("github.access.new")}
            </Button>
          </Group>
          <Table verticalSpacing="sm">
            <Table.Tbody>
              {(accesses.data ?? []).map((a) => (
                <Table.Tr key={a.id}>
                  <Table.Td>
                    <Group gap="xs">
                      <Text fw={500}>{a.name}</Text>
                      {a.rejectedAt && (
                        <Badge
                          size="xs"
                          color="danger"
                          leftSection={<IconAlertTriangle size={14} />}
                        >
                          {t("github.access.rejectedBadge")}
                        </Badge>
                      )}
                    </Group>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" c="dimmed">
                      {t("github.access.used", { count: a.connectionCount })}
                    </Text>
                  </Table.Td>
                  <Table.Td ta="end">
                    <Menu position="bottom-end">
                      <Menu.Target>
                        <ActionIcon variant="subtle" aria-label={t("github.actions")}>
                          <IconDots size={16} />
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item onClick={() => setAccess(a)}>{t("common.edit")}</Menu.Item>
                        <Menu.Item
                          disabled={a.connectionCount > 0}
                          onClick={() => removeAccess.mutate(a.id)}
                        >
                          {t("common.delete")}
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          {accesses.data?.length === 0 && <Text c="dimmed">{t("github.access.empty")}</Text>}
        </Stack>
      )}

      <Stack gap="xs">
        <Group justify="space-between">
          <Title order={3}>{t("github.connection.title")}</Title>
          {isOwner && (
            <Button
              leftSection={<IconPlus size={16} />}
              disabled={!accesses.data?.length}
              onClick={() => setEditing("new")}
            >
              {t("github.connection.new")}
            </Button>
          )}
        </Group>
        <Table className={classes.intakes} verticalSpacing="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t("github.connection.repository")}</Table.Th>
              <Table.Th>{t("github.connection.target")}</Table.Th>
              <Table.Th>{t("github.connection.lastSync")}</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {(connections.data ?? []).map((connection) => (
              <Table.Tr key={connection.id}>
                <Table.Td>
                  <Text fw={500}>{connection.repository}</Text>
                  <Group gap={4} mt={2}>
                    <Badge
                      size="xs"
                      color={connection.paused ? "info" : "success"}
                      leftSection={
                        connection.paused ? <IconInfoCircle size={14} /> : <IconCheck size={14} />
                      }
                    >
                      {connection.paused ? t("github.connection.off") : t("github.connection.on")}
                    </Badge>
                  </Group>
                  {connection.lastErrorCode && (
                    <Alert mt="xs" color="danger" icon={<IconAlertTriangle size={14} />}>
                      {t(`github.syncErrors.${errorCode(connection.lastErrorCode)}`)}
                      {connection.lastError && (
                        <Text size="xs" c="dimmed">
                          {connection.lastError}
                        </Text>
                      )}
                    </Alert>
                  )}
                </Table.Td>
                <Table.Td data-label={t("github.connection.target")}>
                  {targetName(connection)}
                </Table.Td>
                <Table.Td data-label={t("github.connection.lastSync")}>
                  {connection.lastSyncAt ? relativeTime(connection.lastSyncAt) : "–"}
                </Table.Td>
                <Table.Td className={classes.actions}>
                  {isOwner && (
                    <Menu position="bottom-end">
                      <Menu.Target>
                        <ActionIcon variant="subtle" aria-label={t("github.actions")}>
                          <IconDots size={16} />
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item
                          disabled={connection.paused}
                          onClick={() => syncNow.mutate(connection.id)}
                        >
                          {t("github.connection.syncNow")}
                        </Menu.Item>
                        <Menu.Item onClick={() => setEditing(connection)}>
                          {t("common.edit")}
                        </Menu.Item>
                        <Menu.Item onClick={() => pause.mutate(connection)}>
                          {connection.paused
                            ? t("github.connection.resume")
                            : t("github.connection.pause")}
                        </Menu.Item>
                        <Menu.Item onClick={() => removeConnection.mutate(connection.id)}>
                          {t("common.delete")}
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        {connections.data?.length === 0 && <Text c="dimmed">{t("github.connection.empty")}</Text>}
      </Stack>

      {access && (
        <AccessDialog
          key={access === "new" ? "new" : access.id}
          access={access === "new" ? null : access}
          onClose={() => setAccess(null)}
        />
      )}
      {editing && (
        <ConnectionDialog
          key={editing === "new" ? "new" : editing.id}
          connection={editing === "new" ? null : editing}
          accesses={accesses.data ?? []}
          onClose={() => setEditing(null)}
        />
      )}
    </Stack>
  );
}

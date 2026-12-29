/** Account → API tokens (ADR 0117): create, change grants, renew, revoke. */
import { type ApiClaim, claimsForRole, MAX_TOKEN_NAME_LENGTH } from "@leeroy/core";
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Divider,
  Group,
  Loader,
  Modal,
  MultiSelect,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle, IconCheck, IconInfoCircle } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import {
  AreaNames,
  CopyField,
  emptyGrant,
  type GrantDraft,
  GrantFields,
  grantBody,
  isComplete,
  type Lifetime,
  LifetimeSelect,
  lifetimeDays,
  lifetimeOf,
  mcpUrl,
  useWorkspaceTokens,
} from "../api-tokens/shared.tsx";
import { useFormat } from "../i18n/format.ts";
import { meQuery } from "../session.ts";
import { IdentityAvatar } from "./identity-avatar.tsx";
import { IdentityDialog } from "./identity-dialog.tsx";

const KEY = ["account", "api-tokens"];

function useTokens() {
  const { t } = useTranslation();
  return useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const res = await api.account["api-tokens"].$get();
      if (!res.ok) throw new Error(t("apiTokens.failed"));
      return res.json();
    },
  });
}

type Token = NonNullable<ReturnType<typeof useTokens>["data"]>[number];
type Grant = Token["grants"][number];

/** A refused request: the server's own words for a ceiling or a role, else "failed". */
function useFailure() {
  const { t } = useTranslation();
  return async (res: { json: () => Promise<unknown> }) => {
    const body = (await res.json().catch(() => ({}))) as { error?: string; claim?: string };
    if (body.error === "claim_not_allowed")
      return new Error(t("apiTokens.claimNotAllowed", { claim: body.claim ?? "" }));
    return new Error(t("apiTokens.failed"));
  };
}

/** Invalidates everything that shows tokens or grants. */
function useRefresh() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      predicate: ({ queryKey }) => queryKey.includes("api-tokens"),
    });
}

function ErrorAlert({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
      {error.message}
    </Alert>
  );
}

/** The claims the member may give in this workspace now: role and ceiling. */
function useOffered(workspaceId: string) {
  const me = useQuery(meQuery);
  const tokens = useWorkspaceTokens(workspaceId);
  const role = me.data?.workspaces.find((w) => w.id === workspaceId)?.role ?? "viewer";
  const ceiling = tokens.data?.ceiling ?? [];
  return claimsForRole(role).filter((claim) => ceiling.includes(claim));
}

/** The grant form for one workspace; keeps only what may be given. */
export function WorkspaceGrant({
  workspaceId,
  value,
  onChange,
}: {
  workspaceId: string;
  value: GrantDraft;
  onChange: (value: GrantDraft) => void;
}) {
  const offered = useOffered(workspaceId);
  return (
    <GrantFields
      workspaceId={workspaceId}
      offered={offered}
      value={{ ...value, claims: value.claims.filter((c) => offered.includes(c)) }}
      onChange={onChange}
    />
  );
}

function Secret({ name, secret }: { name: string; secret: string }) {
  const { t } = useTranslation();
  return (
    <Alert color="success" title={t("apiTokens.ready", { name })} icon={<IconCheck size={14} />}>
      <Stack gap="xs">
        <CopyField label={t("apiTokens.ready", { name })} value={secret} />
        <Text size="sm">{t("apiTokens.mcpCommand")}</Text>
        <CopyField
          label={t("apiTokens.mcpCommand")}
          value={`claude mcp add --transport http leeroy ${mcpUrl()} --header "Authorization: Bearer ${secret}"`}
        />
      </Stack>
    </Alert>
  );
}

function CreateToken({ onCreated }: { onCreated: (name: string, secret: string) => void }) {
  const { t } = useTranslation();
  const me = useQuery(meQuery);
  const refresh = useRefresh();
  const failure = useFailure();
  const [name, setName] = useState("");
  const [lifetime, setLifetime] = useState<Lifetime>("90");
  const [workspaceIds, setWorkspaceIds] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, GrantDraft>>({});
  const workspaces = me.data?.workspaces ?? [];
  const draftOf = (id: string) => drafts[id] ?? emptyGrant;

  const create = useMutation({
    mutationFn: async () => {
      const res = await api.account["api-tokens"].$post({
        json: {
          name,
          expiresInDays: lifetimeDays(lifetime),
          grants: workspaceIds.map((workspaceId) => ({
            workspaceId,
            ...grantBody(draftOf(workspaceId)),
          })),
        },
      });
      if (!res.ok) throw await failure(res);
      return res.json();
    },
    onSuccess: async (created) => {
      onCreated(created.name, created.token);
      setName("");
      setWorkspaceIds([]);
      setDrafts({});
      await refresh();
    },
  });
  const ready =
    name.trim() !== "" &&
    workspaceIds.length > 0 &&
    workspaceIds.every((id) => isComplete(draftOf(id)));

  return (
    <Card withBorder padding="lg">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Stack gap="md">
          <Title order={3}>{t("apiTokens.create")}</Title>
          <TextInput
            label={t("apiTokens.name")}
            description={t("apiTokens.nameHint")}
            maxLength={MAX_TOKEN_NAME_LENGTH}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <MultiSelect
            label={t("apiTokens.workspaces")}
            description={t("apiTokens.workspacesHint")}
            data={workspaces.map((w) => ({ value: w.id, label: w.name }))}
            value={workspaceIds}
            onChange={setWorkspaceIds}
          />
          {workspaceIds.map((id) => (
            <Stack key={id} gap="sm">
              <Divider label={workspaces.find((w) => w.id === id)?.name} labelPosition="left" />
              <WorkspaceGrant
                workspaceId={id}
                value={draftOf(id)}
                onChange={(draft) => setDrafts((all) => ({ ...all, [id]: draft }))}
              />
            </Stack>
          ))}
          <LifetimeSelect value={lifetime} onChange={setLifetime} />
          <ErrorAlert error={create.error} />
          <Group>
            <Button type="submit" disabled={!ready} loading={create.isPending}>
              {t("apiTokens.create")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Card>
  );
}

/** Changes a grant, or adds one for a workspace the token doesn't reach yet. */
function GrantDialog({
  token,
  grant,
  onClose,
}: {
  token: Token;
  /** `null`: a new grant. */
  grant: Grant | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const me = useQuery(meQuery);
  const refresh = useRefresh();
  const failure = useFailure();
  const [workspaceId, setWorkspaceId] = useState(grant?.workspaceId ?? "");
  const [draft, setDraft] = useState<GrantDraft>(
    grant
      ? {
          claims: grant.claims as ApiClaim[],
          scope: grant.areaIds === null ? "all" : "areas",
          areaIds: grant.areaIds ?? [],
        }
      : emptyGrant,
  );
  const offered = useOffered(workspaceId);
  // What the role or ceiling no longer allows can't be saved again.
  const claims = draft.claims.filter((c) => offered.includes(c));
  const save = useMutation({
    mutationFn: async () => {
      const res = await api.account["api-tokens"][":tokenId"].grants[":workspaceId"].$put({
        param: { tokenId: token.id, workspaceId },
        json: grantBody({ ...draft, claims }),
      });
      if (!res.ok) throw await failure(res);
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const free = (me.data?.workspaces ?? []).filter(
    (w) => !token.grants.some((g) => g.workspaceId === w.id),
  );

  return (
    <Modal
      opened
      onClose={onClose}
      size="lg"
      title={
        grant
          ? t("apiTokens.changeGrant", { name: token.name, workspace: grant.workspaceName })
          : t("apiTokens.addGrant", { name: token.name })
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Stack gap="md">
          {!grant && (
            <Select
              label={t("apiTokens.workspace")}
              data={free.map((w) => ({ value: w.id, label: w.name }))}
              value={workspaceId || null}
              onChange={(value) => {
                setWorkspaceId(value ?? "");
                setDraft(emptyGrant);
              }}
            />
          )}
          {workspaceId && (
            <WorkspaceGrant workspaceId={workspaceId} value={draft} onChange={setDraft} />
          )}
          <ErrorAlert error={save.error} />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t("apiTokens.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={!workspaceId || !isComplete({ ...draft, claims })}
              loading={save.isPending}
            >
              {t("apiTokens.save")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

function RenewDialog({
  token,
  onClose,
  onRenewed,
}: {
  token: Token;
  onClose: () => void;
  onRenewed: (name: string, secret: string) => void;
}) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const failure = useFailure();
  const [lifetime, setLifetime] = useState<Lifetime>(lifetimeOf(token.lifetimeDays));
  const renew = useMutation({
    mutationFn: async () => {
      const res = await api.account["api-tokens"][":tokenId"].renew.$post({
        param: { tokenId: token.id },
        json: { expiresInDays: lifetimeDays(lifetime) },
      });
      if (!res.ok) throw await failure(res);
      return res.json();
    },
    onSuccess: async (renewed) => {
      onRenewed(token.name, renewed.token);
      await refresh();
      onClose();
    },
  });
  return (
    <Modal opened onClose={onClose} title={t("apiTokens.renewTitle", { name: token.name })}>
      <Stack gap="md">
        <Text size="sm">{t("apiTokens.renewText")}</Text>
        <LifetimeSelect value={lifetime} onChange={setLifetime} />
        <ErrorAlert error={renew.error} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("apiTokens.cancel")}
          </Button>
          <Button loading={renew.isPending} onClick={() => renew.mutate()}>
            {t("apiTokens.renew")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function RevokeDialog({ token, onClose }: { token: Token; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const failure = useFailure();
  const revoke = useMutation({
    mutationFn: async () => {
      const res = await api.account["api-tokens"][":tokenId"].$delete({
        param: { tokenId: token.id },
      });
      if (!res.ok) throw await failure(res);
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <Modal opened onClose={onClose} title={t("apiTokens.revokeTitle", { name: token.name })}>
      <Stack gap="md">
        <Text size="sm">{t("apiTokens.revokeText")}</Text>
        <ErrorAlert error={revoke.error} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("apiTokens.cancel")}
          </Button>
          <Button color="danger" loading={revoke.isPending} onClick={() => revoke.mutate()}>
            {t("apiTokens.revoke")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

type Dialog =
  | { kind: "grant"; token: Token; grant: Grant | null }
  | { kind: "renew"; token: Token }
  | { kind: "identity"; token: Token }
  | { kind: "revoke"; token: Token };

function StateBadge({ children }: { children: string }) {
  return (
    <Badge color="info" leftSection={<IconInfoCircle size={14} />}>
      {children}
    </Badge>
  );
}

function TokenCard({ token, open }: { token: Token; open: (dialog: Dialog) => void }) {
  const { t } = useTranslation();
  const { dateTime } = useFormat();
  const me = useQuery(meQuery);
  const refresh = useRefresh();
  const failure = useFailure();
  const revoked = token.revokedAt !== null;
  const expired = token.expiresAt !== null && new Date(token.expiresAt) <= new Date();
  const remove = useMutation({
    mutationFn: async (workspaceId: string) => {
      const res = await api.account["api-tokens"][":tokenId"].grants[":workspaceId"].$delete({
        param: { tokenId: token.id, workspaceId },
      });
      if (!res.ok) throw await failure(res);
    },
    onSuccess: refresh,
  });
  const canAdd = me.data?.workspaces.some((w) => !token.grants.some((g) => g.workspaceId === w.id));

  return (
    <Card withBorder padding="lg" component="section" aria-label={token.name}>
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start">
          <div>
            <Group gap="xs">
              <Title order={4}>{token.name}</Title>
              {revoked && <StateBadge>{t("apiTokens.revoked")}</StateBadge>}
              {!revoked && expired && <StateBadge>{t("apiTokens.expired")}</StateBadge>}
            </Group>
            <Text size="xs" c="dimmed">
              {token.oauth ? (
                t("apiTokens.oauth.connected", { client: token.oauth.clientName ?? "?" })
              ) : (
                <Text span inherit ff="monospace">
                  {token.prefix}…
                </Text>
              )}
              {" · "}
              {token.expiresAt
                ? t("apiTokens.expiresOn", { date: dateTime(token.expiresAt) })
                : t("apiTokens.noExpiry")}
              {" · "}
              {token.lastUsedAt
                ? t("apiTokens.lastUsedOn", { date: dateTime(token.lastUsedAt) })
                : t("apiTokens.neverUsed")}
            </Text>
          </div>
          {!revoked && (
            <Group gap="xs">
              <Button variant="default" size="xs" onClick={() => open({ kind: "identity", token })}>
                {t("apiTokens.identity.button")}
              </Button>
              {!token.oauth && (
                <Button variant="default" size="xs" onClick={() => open({ kind: "renew", token })}>
                  {t("apiTokens.renew")}
                </Button>
              )}
              <Button
                variant="subtle"
                color="danger"
                size="xs"
                onClick={() => open({ kind: "revoke", token })}
              >
                {t("apiTokens.revoke")}
              </Button>
            </Group>
          )}
        </Group>
        {token.identity && (
          <Group gap="xs">
            <IdentityAvatar identity={token.identity} />
            <Text size="sm">
              {t("apiTokens.identity.current", { identity: token.identity.name })}
            </Text>
          </Group>
        )}
        {!revoked && token.grants.length === 0 && (
          <Text size="sm" c="dimmed">
            {t("apiTokens.noGrants")}
          </Text>
        )}
        {!revoked && token.grants.length > 0 && (
          <Table.ScrollContainer minWidth={560}>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t("apiTokens.workspace")}</Table.Th>
                  <Table.Th>{t("apiTokens.claims")}</Table.Th>
                  <Table.Th>{t("apiTokens.scope")}</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {token.grants.map((grant) => (
                  <Table.Tr key={grant.workspaceId}>
                    <Table.Td>{grant.workspaceName}</Table.Td>
                    <Table.Td>
                      <Text size="xs">{grant.claims.join(", ")}</Text>
                      {grant.limited.length > 0 && (
                        <Badge
                          color="warning"
                          leftSection={<IconAlertTriangle size={14} />}
                          title={t("apiTokens.limitedHint", {
                            claims: grant.limited.join(", "),
                          })}
                        >
                          {t("apiTokens.limited")}
                        </Badge>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <AreaNames workspaceId={grant.workspaceId} areaIds={grant.areaIds} />
                    </Table.Td>
                    <Table.Td ta="right">
                      <Group gap={4} justify="flex-end" wrap="nowrap">
                        <Button
                          variant="subtle"
                          size="xs"
                          aria-label={t("apiTokens.changeGrant", {
                            name: token.name,
                            workspace: grant.workspaceName,
                          })}
                          onClick={() => open({ kind: "grant", token, grant })}
                        >
                          {t("apiTokens.change")}
                        </Button>
                        <Button
                          variant="subtle"
                          color="danger"
                          size="xs"
                          loading={remove.isPending && remove.variables === grant.workspaceId}
                          onClick={() => remove.mutate(grant.workspaceId)}
                        >
                          {t("apiTokens.removeGrant")}
                        </Button>
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
        <ErrorAlert error={remove.error} />
        {!revoked && canAdd && (
          <Group>
            <Button
              variant="light"
              size="xs"
              onClick={() => open({ kind: "grant", token, grant: null })}
            >
              {t("apiTokens.addWorkspace")}
            </Button>
          </Group>
        )}
      </Stack>
    </Card>
  );
}

export function AccountTokensPage() {
  const { t } = useTranslation();
  const tokens = useTokens();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [secret, setSecret] = useState<{ name: string; secret: string } | null>(null);
  const show = (name: string, value: string) => setSecret({ name, secret: value });
  const close = () => setDialog(null);

  return (
    <Stack gap="lg" maw={900}>
      <Group justify="space-between" align="flex-start">
        <div>
          <Title order={2}>{t("apiTokens.title")}</Title>
          <Text size="sm" c="dimmed" maw={640}>
            {t("apiTokens.intro")}
          </Text>
        </div>
        <Anchor href="/api/v1/openapi.json" target="_blank" size="sm">
          {t("apiTokens.docs")}
        </Anchor>
      </Group>

      <Card withBorder padding="lg">
        <Stack gap="xs">
          <Title order={3}>{t("apiTokens.mcpTitle")}</Title>
          <Text size="sm" c="dimmed" maw={640}>
            {t("apiTokens.mcpIntro")}
          </Text>
          <CopyField label={t("apiTokens.mcpTitle")} value={mcpUrl()} />
          <Text size="sm" c="dimmed" maw={640}>
            {t("apiTokens.oauth.hint")}
          </Text>
        </Stack>
      </Card>

      {secret && <Secret name={secret.name} secret={secret.secret} />}
      <CreateToken onCreated={show} />

      <Title order={3}>{t("apiTokens.list")}</Title>
      {tokens.isPending && <Loader size="sm" />}
      <ErrorAlert error={tokens.error} />
      {tokens.data?.length === 0 && <Text c="dimmed">{t("apiTokens.none")}</Text>}
      {tokens.data?.map((token) => (
        <TokenCard key={token.id} token={token} open={setDialog} />
      ))}

      {dialog?.kind === "grant" && (
        <GrantDialog token={dialog.token} grant={dialog.grant} onClose={close} />
      )}
      {dialog?.kind === "renew" && (
        <RenewDialog token={dialog.token} onClose={close} onRenewed={show} />
      )}
      {dialog?.kind === "identity" && <IdentityDialog token={dialog.token} onClose={close} />}
      {dialog?.kind === "revoke" && <RevokeDialog token={dialog.token} onClose={close} />}
    </Stack>
  );
}

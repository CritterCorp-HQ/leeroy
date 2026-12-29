/** `/oauth/authorize` (ADR 0119): a member lets an MCP client in, or doesn't. */
import { MAX_TOKEN_NAME_LENGTH } from "@leeroy/core";
import {
  Alert,
  Button,
  Checkbox,
  Divider,
  Group,
  Loader,
  MultiSelect,
  Radio,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle, IconInfoCircle } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { emptyGrant, type GrantDraft, grantBody, isComplete } from "../api-tokens/shared.tsx";
import { meQuery } from "../session.ts";
import { WorkspaceGrant } from "./api-tokens.tsx";
import {
  IdentityFields,
  identityComplete,
  identityDraft,
  identityRequest,
} from "./identity-fields.tsx";

const PARAMETERS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "state",
  "resource",
] as const;

/** Exactly what the client put on the address; the router's own parsing would change values. */
function requestFromAddress() {
  const search = new URLSearchParams(window.location.search);
  return Object.fromEntries(
    PARAMETERS.flatMap((name) => {
      const value = search.get(name);
      return value === null ? [] : [[name, value]];
    }),
  ) as Partial<Record<(typeof PARAMETERS)[number], string>>;
}

/** Where the code goes, as a member can judge it. */
function destination(redirectUri: string) {
  const url = new URL(redirectUri);
  const local = url.protocol === "http:";
  return { local, address: url.host ? `${url.protocol}//${url.host}` : url.protocol };
}

export function ConsentPage({ leave = (to: string) => window.location.assign(to) }) {
  const { t } = useTranslation();
  const [request] = useState(requestFromAddress);
  const me = useQuery(meQuery);
  const asked = useQuery({
    queryKey: ["account", "oauth", request],
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      const res = await api.account.oauth.request.$post({ json: request });
      if (!res.ok) throw new Error(t("consent.invalid"));
      return res.json();
    },
  });

  const [mode, setMode] = useState<"new" | "reconnect">("new");
  const [name, setName] = useState<string | null>(null);
  const [accessId, setAccessId] = useState<string | null>(null);
  const [ownIdentity, setOwnIdentity] = useState(false);
  const [identity, setIdentity] = useState(identityDraft(null));
  const [workspaceIds, setWorkspaceIds] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, GrantDraft>>({});
  const workspaces = me.data?.workspaces ?? [];
  const draftOf = (id: string) => drafts[id] ?? emptyGrant;
  const accessName = name ?? asked.data?.client.name.slice(0, MAX_TOKEN_NAME_LENGTH) ?? "";

  const answer = useMutation({
    mutationFn: async (allow: boolean) => {
      const res = allow
        ? await api.account.oauth.approve.$post({
            json: {
              request,
              choice:
                mode === "reconnect"
                  ? { kind: "reconnect", tokenId: accessId ?? "" }
                  : {
                      kind: "new",
                      name: accessName,
                      identity: ownIdentity ? identityRequest(identity) : null,
                      grants: workspaceIds.map((workspaceId) => ({
                        workspaceId,
                        ...grantBody(draftOf(workspaceId)),
                      })),
                    },
            },
          })
        : await api.account.oauth.deny.$post({ json: request });
      if (!res.ok) throw new Error(t("apiTokens.failed"));
      return (await res.json()).redirectTo;
    },
    onSuccess: (redirectTo) => leave(redirectTo),
  });

  if (asked.isPending) return <Loader size="sm" />;
  if (asked.isError) {
    return (
      <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
        {asked.error.message}
      </Alert>
    );
  }
  const { client, redirectUri, accesses } = asked.data;
  const to = destination(redirectUri);
  const ready =
    mode === "reconnect"
      ? accessId !== null
      : accessName.trim() !== "" &&
        (!ownIdentity || identityComplete(identity)) &&
        workspaceIds.length > 0 &&
        workspaceIds.every((id) => isComplete(draftOf(id)));

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        answer.mutate(true);
      }}
    >
      <Stack gap="md">
        <Title order={2}>{t("consent.title")}</Title>
        <Text>{t("consent.intro", { client: client.name })}</Text>
        <Alert color="info" icon={<IconInfoCircle size={16} />}>
          <Stack gap={4}>
            <Text size="sm">
              {to.local
                ? t("consent.toThisComputer")
                : t("consent.toAddress", { address: to.address })}
            </Text>
            <Text size="sm">{t("consent.nameWarning")}</Text>
          </Stack>
        </Alert>
        {accesses.length > 0 && (
          <Radio.Group
            label={t("consent.which")}
            value={mode}
            onChange={(value) => setMode(value as typeof mode)}
          >
            <Stack gap={6} mt={6}>
              <Radio value="new" label={t("consent.create")} />
              <Radio value="reconnect" label={t("consent.reconnect")} />
            </Stack>
          </Radio.Group>
        )}
        {mode === "reconnect" ? (
          <Select
            label={t("consent.access")}
            description={t("consent.reconnectHint")}
            data={accesses.map((a) => ({
              value: a.id,
              label: `${a.name} (${a.workspaces.join(", ") || "–"})`,
            }))}
            value={accessId}
            onChange={setAccessId}
          />
        ) : (
          <>
            <TextInput
              label={t("apiTokens.name")}
              description={t("apiTokens.nameHint")}
              maxLength={MAX_TOKEN_NAME_LENGTH}
              value={accessName}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            <Checkbox
              label={t("consent.identity")}
              checked={ownIdentity}
              onChange={(e) => setOwnIdentity(e.currentTarget.checked)}
            />
            {ownIdentity && <IdentityFields value={identity} onChange={setIdentity} />}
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
          </>
        )}
        {answer.isError && (
          <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
            {answer.error.message}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={() => answer.mutate(false)}>
            {t("consent.deny")}
          </Button>
          <Button type="submit" disabled={!ready} loading={answer.isPending}>
            {t("consent.allow")}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

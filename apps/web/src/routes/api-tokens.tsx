import { API_CLAIMS, type ApiClaim, claimsForRole } from "@leeroy/core";
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Checkbox,
  CopyButton,
  Group,
  MultiSelect,
  Radio,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconAlertTriangle, IconCheck, IconCopy, IconInfoCircle } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { useAreas } from "../structure/shared.tsx";
import { useCurrentWorkspace, useWorkspaceId } from "./workspaces.tsx";

const LIFETIMES = ["30", "90", "365", "never"] as const;

/** Where AI clients reach this instance (docs/integrations/mcp.md). */
const mcpUrl = () => `${window.location.origin}/api/v1/mcp`;

function CopyField({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  return (
    <Group wrap="nowrap" gap="xs">
      <TextInput
        readOnly
        aria-label={label}
        value={value}
        onFocus={(e) => e.currentTarget.select()}
        style={{ flex: 1 }}
        styles={{ input: { fontFamily: "var(--mantine-font-family-monospace)" } }}
      />
      <CopyButton value={value}>
        {({ copied, copy }) => (
          <Button
            variant="light"
            onClick={copy}
            leftSection={copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
          >
            {copied ? t("apiTokens.copied") : t("apiTokens.copy")}
          </Button>
        )}
      </CopyButton>
    </Group>
  );
}

export function ApiTokensPage() {
  const { t } = useTranslation();
  const { dateTime } = useFormat();
  const workspaceId = useWorkspaceId();
  const role = useCurrentWorkspace()?.role ?? "viewer";
  const queryClient = useQueryClient();
  const areas = useAreas();
  const allowed = claimsForRole(role);

  const [name, setName] = useState("");
  const [claims, setClaims] = useState<ApiClaim[]>([]);
  const [scope, setScope] = useState<"all" | "areas">("all");
  const [areaIds, setAreaIds] = useState<string[]>([]);
  const [lifetime, setLifetime] = useState<(typeof LIFETIMES)[number]>("90");

  const key = ["workspaces", workspaceId, "api-tokens"];
  const tokens = useQuery({
    queryKey: key,
    queryFn: async () => {
      const res = await api.workspaces[":workspaceId"]["api-tokens"].$get({
        param: { workspaceId },
      });
      if (!res.ok) throw new Error(t("apiTokens.failed"));
      return res.json();
    },
  });
  const create = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces[":workspaceId"]["api-tokens"].$post({
        param: { workspaceId },
        json: {
          name,
          claims,
          areaIds: scope === "all" ? null : areaIds,
          expiresInDays: lifetime === "never" ? null : Number(lifetime),
        },
      });
      if (!res.ok) throw new Error(t("apiTokens.failed"));
      return res.json();
    },
    onSuccess: async () => {
      setName("");
      setClaims([]);
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const revoke = useMutation({
    mutationFn: async (tokenId: string) => {
      const res = await api.workspaces[":workspaceId"]["api-tokens"][":tokenId"].$delete({
        param: { workspaceId, tokenId },
      });
      if (!res.ok) throw new Error(t("apiTokens.failed"));
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  const me = useCurrentWorkspace();
  const areaName = (id: string) => areas.data?.find((a) => a.id === id)?.name ?? id;
  const canCreate =
    name.trim() !== "" && claims.length > 0 && (scope === "all" || areaIds.length > 0);
  const error = create.error ?? revoke.error ?? (tokens.isError ? tokens.error : null);

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start">
        <div>
          <Title order={2}>{t("apiTokens.title")}</Title>
          <Text size="sm" c="dimmed" maw={640}>
            {t("apiTokens.intro", { name: me?.name ?? "" })}
          </Text>
        </div>
        <Anchor href="/api/v1/openapi.json" target="_blank" size="sm">
          {t("apiTokens.docs")}
        </Anchor>
      </Group>
      {error && (
        <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
          {error.message}
        </Alert>
      )}

      <Card withBorder padding="lg">
        <Stack gap="xs">
          <Title order={4}>{t("apiTokens.mcpTitle")}</Title>
          <Text size="sm" c="dimmed" maw={640}>
            {t("apiTokens.mcpIntro")}
          </Text>
          <CopyField label={t("apiTokens.mcpTitle")} value={mcpUrl()} />
        </Stack>
      </Card>

      <Card withBorder padding="lg">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Stack gap="md">
            <Title order={4}>{t("apiTokens.create")}</Title>
            <TextInput
              label={t("apiTokens.name")}
              description={t("apiTokens.nameHint")}
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            <Checkbox.Group
              label={t("apiTokens.claims")}
              value={claims}
              onChange={(value) => setClaims(value as ApiClaim[])}
            >
              <Stack gap={6} mt={6}>
                {API_CLAIMS.filter((claim) => allowed.includes(claim)).map((claim) => (
                  <Checkbox
                    key={claim}
                    value={claim}
                    label={t(`apiTokens.claim.${claim}`)}
                    description={claim}
                  />
                ))}
              </Stack>
            </Checkbox.Group>
            <Radio.Group
              label={t("apiTokens.scope")}
              value={scope}
              onChange={(value) => setScope(value as "all" | "areas")}
            >
              <Stack gap={6} mt={6}>
                <Radio value="all" label={t("apiTokens.scopeAll")} />
                <Radio value="areas" label={t("apiTokens.scopeAreas")} />
              </Stack>
            </Radio.Group>
            {scope === "areas" && (
              <MultiSelect
                label={t("apiTokens.areas")}
                data={(areas.data ?? []).map((a) => ({ value: a.id, label: a.name }))}
                value={areaIds}
                onChange={setAreaIds}
              />
            )}
            <Select
              label={t("apiTokens.expires")}
              w={220}
              allowDeselect={false}
              data={LIFETIMES.map((days) => ({
                value: days,
                label:
                  days === "never"
                    ? t("apiTokens.expiresNever")
                    : t("apiTokens.expiresDays", { count: Number(days) }),
              }))}
              value={lifetime}
              onChange={(value) => value && setLifetime(value as (typeof LIFETIMES)[number])}
            />
            <Group>
              <Button type="submit" disabled={!canCreate} loading={create.isPending}>
                {t("apiTokens.create")}
              </Button>
            </Group>
          </Stack>
        </form>
        {create.data && (
          <Alert
            color="success"
            mt="md"
            title={t("apiTokens.ready", { name: create.data.name })}
            icon={<IconCheck size={14} />}
          >
            <Stack gap="xs">
              <CopyField
                label={t("apiTokens.ready", { name: create.data.name })}
                value={create.data.token}
              />
              <Text size="sm">{t("apiTokens.mcpCommand")}</Text>
              <CopyField
                label={t("apiTokens.mcpCommand")}
                value={`claude mcp add --transport http leeroy ${mcpUrl()} --header "Authorization: Bearer ${create.data.token}"`}
              />
            </Stack>
          </Alert>
        )}
      </Card>

      <Title order={4}>{t("apiTokens.list")}</Title>
      {tokens.data?.length === 0 && <Text c="dimmed">{t("apiTokens.none")}</Text>}
      {tokens.data && tokens.data.length > 0 && (
        <Table.ScrollContainer minWidth={640}>
          <Table verticalSpacing="sm">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t("apiTokens.name")}</Table.Th>
                <Table.Th>{t("apiTokens.owner")}</Table.Th>
                <Table.Th>{t("apiTokens.claims")}</Table.Th>
                <Table.Th>{t("apiTokens.scope")}</Table.Th>
                <Table.Th>{t("apiTokens.lastUsed")}</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {tokens.data.map((token) => {
                const expired = token.expiresAt !== null && new Date(token.expiresAt) <= new Date();
                return (
                  <Table.Tr key={token.id}>
                    <Table.Td>
                      {token.name}
                      <Text size="xs" c="dimmed" ff="monospace">
                        {token.prefix}…
                      </Text>
                      {token.revokedAt && (
                        <Badge color="info" leftSection={<IconInfoCircle size={14} />}>
                          {t("apiTokens.revoked")}
                        </Badge>
                      )}
                      {!token.revokedAt && expired && (
                        <Badge color="info" leftSection={<IconInfoCircle size={14} />}>
                          {t("apiTokens.expired")}
                        </Badge>
                      )}
                    </Table.Td>
                    <Table.Td>{token.userName}</Table.Td>
                    <Table.Td>
                      <Text size="xs">{token.claims.join(", ")}</Text>
                    </Table.Td>
                    <Table.Td>
                      {token.areaIds === null
                        ? t("apiTokens.allAreas")
                        : token.areaIds.map(areaName).join(", ")}
                    </Table.Td>
                    <Table.Td>
                      {token.lastUsedAt ? dateTime(token.lastUsedAt) : t("apiTokens.neverUsed")}
                    </Table.Td>
                    <Table.Td ta="right">
                      {!token.revokedAt && (
                        <Button
                          variant="subtle"
                          color="danger"
                          size="xs"
                          loading={revoke.isPending && revoke.variables === token.id}
                          onClick={() => revoke.mutate(token.id)}
                        >
                          {t("apiTokens.revoke")}
                        </Button>
                      )}
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Stack>
  );
}

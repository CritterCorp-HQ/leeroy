/**
 * Workspace → API tokens (ADR 0117): what tokens may do here (owners set it) and, for owners, the
 * grants for this workspace. Tokens themselves belong to accounts.
 */
import { API_CLAIMS, type ApiClaim } from "@leeroy/core";
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  Loader,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import { IconAlertTriangle, IconCheck } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import {
  AreaNames,
  ClaimsInput,
  useWorkspaceTokens,
  workspaceTokensKey,
} from "../api-tokens/shared.tsx";
import { useFormat } from "../i18n/format.ts";
import { useCurrentWorkspace, useWorkspaceId } from "./workspaces.tsx";

function Ceiling({
  workspaceId,
  ceiling,
  owner,
}: {
  workspaceId: string;
  ceiling: ApiClaim[];
  owner: boolean;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [claims, setClaims] = useState(ceiling);
  const save = useMutation({
    mutationFn: async () => {
      const res = await api.workspaces[":workspaceId"]["api-tokens"].ceiling.$put({
        param: { workspaceId },
        json: { claims },
      });
      if (!res.ok) throw new Error(t("apiTokens.failed"));
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: workspaceTokensKey(workspaceId) }),
  });
  return (
    <Card withBorder padding="lg">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Stack gap="md">
          <Title order={3}>{t("apiTokens.ceilingTitle")}</Title>
          <ClaimsInput
            label={t("apiTokens.ceilingLabel")}
            description={t("apiTokens.ceilingHint")}
            offered={API_CLAIMS}
            value={claims}
            readOnly={!owner}
            onChange={(next) => {
              setClaims(next);
              save.reset();
            }}
          />
          {claims.length === 0 && (
            <Alert color="info" icon={<IconAlertTriangle size={16} />}>
              {t("apiTokens.ceilingNothing")}
            </Alert>
          )}
          {save.isError && (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
              {save.error.message}
            </Alert>
          )}
          {save.isSuccess && (
            <Alert color="success" icon={<IconCheck size={16} />}>
              {t("apiTokens.ceilingSaved")}
            </Alert>
          )}
          {owner && (
            <Group>
              <Button type="submit" loading={save.isPending}>
                {t("apiTokens.save")}
              </Button>
            </Group>
          )}
        </Stack>
      </form>
    </Card>
  );
}

export function ApiTokensPage() {
  const { t } = useTranslation();
  const { dateTime } = useFormat();
  const workspaceId = useWorkspaceId();
  const owner = useCurrentWorkspace()?.role === "owner";
  const queryClient = useQueryClient();
  const tokens = useWorkspaceTokens(workspaceId);
  const remove = useMutation({
    mutationFn: async (tokenId: string) => {
      const res = await api.workspaces[":workspaceId"]["api-tokens"][":tokenId"].$delete({
        param: { workspaceId, tokenId },
      });
      if (!res.ok) throw new Error(t("apiTokens.failed"));
    },
    onSuccess: () =>
      queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey.includes("api-tokens"),
      }),
  });
  const error = remove.error ?? tokens.error;

  return (
    <Stack gap="lg">
      <div>
        <Title order={2}>{t("apiTokens.title")}</Title>
        <Text size="sm" c="dimmed" maw={640}>
          {t("apiTokens.workspaceIntro")}
        </Text>
        <Anchor renderRoot={(props) => <Link to="/account/api-tokens" {...props} />} size="sm">
          {t("apiTokens.toAccount")}
        </Anchor>
      </div>
      {error && (
        <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
          {error.message}
        </Alert>
      )}
      {tokens.isPending && <Loader size="sm" />}
      {tokens.data && (
        <Ceiling
          key={workspaceId}
          workspaceId={workspaceId}
          ceiling={tokens.data.ceiling as ApiClaim[]}
          owner={owner}
        />
      )}
      {owner && tokens.data && (
        <>
          <Title order={3}>{t("apiTokens.grantsTitle")}</Title>
          {tokens.data.grants.length === 0 && <Text c="dimmed">{t("apiTokens.none")}</Text>}
          {tokens.data.grants.length > 0 && (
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
                  {tokens.data.grants.map((grant) => (
                    <Table.Tr key={grant.tokenId}>
                      <Table.Td>{grant.name}</Table.Td>
                      <Table.Td>{grant.userName}</Table.Td>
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
                        <AreaNames workspaceId={workspaceId} areaIds={grant.areaIds} />
                      </Table.Td>
                      <Table.Td>
                        {grant.lastUsedAt ? dateTime(grant.lastUsedAt) : t("apiTokens.neverUsed")}
                      </Table.Td>
                      <Table.Td ta="right">
                        <Button
                          variant="subtle"
                          color="danger"
                          size="xs"
                          loading={remove.isPending && remove.variables === grant.tokenId}
                          onClick={() => remove.mutate(grant.tokenId)}
                        >
                          {t("apiTokens.removeGrant")}
                        </Button>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )}
        </>
      )}
    </Stack>
  );
}

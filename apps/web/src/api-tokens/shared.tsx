/** What both token screens use: the account's tokens and a workspace's ceiling. */
import { API_CLAIMS, type ApiClaim } from "@leeroy/core";
import {
  Alert,
  Button,
  Checkbox,
  CopyButton,
  Group,
  MultiSelect,
  Radio,
  Select,
  Stack,
  TextInput,
} from "@mantine/core";
import { IconAlertTriangle, IconCheck, IconCopy } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { areasQuery } from "../structure/shared.tsx";

export const LIFETIMES = ["30", "90", "365", "never"] as const;
export type Lifetime = (typeof LIFETIMES)[number];

export const lifetimeDays = (lifetime: Lifetime) =>
  lifetime === "never" ? null : Number(lifetime);

/** The lifetime to offer for a token that already has one. */
export const lifetimeOf = (days: number | null): Lifetime =>
  days === null ? "never" : (LIFETIMES.find((l) => l === String(days)) ?? "90");

/** Where AI clients reach this instance (docs/integrations/mcp.md). */
export const mcpUrl = () => `${window.location.origin}/api/v1/mcp`;

export function CopyField({ label, value }: { label: string; value: string }) {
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

export function LifetimeSelect({
  value,
  onChange,
}: {
  value: Lifetime;
  onChange: (value: Lifetime) => void;
}) {
  const { t } = useTranslation();
  return (
    <Stack gap="xs">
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
        value={value}
        onChange={(next) => next && onChange(next as Lifetime)}
      />
      {value === "never" && (
        <Alert
          color="warning"
          icon={<IconAlertTriangle size={16} />}
          title={t("apiTokens.neverTitle")}
        >
          {t("apiTokens.neverWarning")}
        </Alert>
      )}
    </Stack>
  );
}

export function ClaimsInput({
  label,
  description,
  offered,
  value,
  onChange,
  readOnly = false,
}: {
  label: string;
  description?: string | undefined;
  offered: readonly string[];
  value: ApiClaim[];
  onChange?: (value: ApiClaim[]) => void;
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Checkbox.Group
      label={label}
      description={description}
      value={value}
      readOnly={readOnly}
      onChange={(next) => onChange?.(next as ApiClaim[])}
    >
      <Stack gap={6} mt={6}>
        {API_CLAIMS.filter((claim) => offered.includes(claim)).map((claim) => (
          <Checkbox
            key={claim}
            value={claim}
            label={t(`apiTokens.claim.${claim}`)}
            description={claim}
          />
        ))}
      </Stack>
    </Checkbox.Group>
  );
}

/** What a grant says, as the form holds it. */
export interface GrantDraft {
  claims: ApiClaim[];
  scope: "all" | "areas";
  areaIds: string[];
}

export const emptyGrant: GrantDraft = { claims: [], scope: "all", areaIds: [] };

export const isComplete = (grant: GrantDraft) =>
  grant.claims.length > 0 && (grant.scope === "all" || grant.areaIds.length > 0);

export const grantBody = (grant: GrantDraft) => ({
  claims: grant.claims,
  areaIds: grant.scope === "all" ? null : grant.areaIds,
});

/** The workspace's ceiling and, for its owners, the grants for it. */
export const workspaceTokensKey = (workspaceId: string) => [
  "workspaces",
  workspaceId,
  "api-tokens",
];

export function useWorkspaceTokens(workspaceId: string) {
  const { t } = useTranslation();
  return useQuery({
    queryKey: workspaceTokensKey(workspaceId),
    queryFn: async () => {
      const res = await api.workspaces[":workspaceId"]["api-tokens"].$get({
        param: { workspaceId },
      });
      if (!res.ok) throw new Error(t("apiTokens.failed"));
      return res.json();
    },
  });
}

/** Claims, and whole workspace or some areas, for one workspace. */
export function GrantFields({
  workspaceId,
  offered,
  value,
  onChange,
}: {
  workspaceId: string;
  /** The claims the member's role and the workspace's ceiling allow. */
  offered: readonly string[];
  value: GrantDraft;
  onChange: (value: GrantDraft) => void;
}) {
  const { t } = useTranslation();
  const areas = useQuery(areasQuery(workspaceId, false, t));
  return (
    <Stack gap="md">
      {offered.length === 0 ? (
        <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
          {t("apiTokens.nothingAllowed")}
        </Alert>
      ) : (
        <ClaimsInput
          label={t("apiTokens.claims")}
          offered={offered}
          value={value.claims}
          onChange={(claims) => onChange({ ...value, claims })}
        />
      )}
      <Radio.Group
        label={t("apiTokens.scope")}
        value={value.scope}
        onChange={(scope) => onChange({ ...value, scope: scope as GrantDraft["scope"] })}
      >
        <Stack gap={6} mt={6}>
          <Radio value="all" label={t("apiTokens.scopeAll")} />
          <Radio value="areas" label={t("apiTokens.scopeAreas")} />
        </Stack>
      </Radio.Group>
      {value.scope === "areas" && (
        <MultiSelect
          label={t("apiTokens.areas")}
          data={(areas.data ?? []).map((a) => ({ value: a.id, label: a.name }))}
          value={value.areaIds}
          onChange={(areaIds) => onChange({ ...value, areaIds })}
        />
      )}
    </Stack>
  );
}

/** The names of a grant's areas in its workspace; "whole workspace" for `null`. */
export function AreaNames({
  workspaceId,
  areaIds,
}: {
  workspaceId: string;
  areaIds: string[] | null;
}) {
  const { t } = useTranslation();
  const areas = useQuery(areasQuery(workspaceId, false, t));
  const archived = useQuery(areasQuery(workspaceId, true, t));
  if (areaIds === null) return t("apiTokens.allAreas");
  if (areaIds.length === 0) return t("apiTokens.noAreas");
  const known = [...(areas.data ?? []), ...(archived.data ?? [])];
  return areaIds.map((id) => known.find((a) => a.id === id)?.name ?? "…").join(", ");
}

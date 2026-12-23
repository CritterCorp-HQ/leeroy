/** What the AI may do with what comes in: shared by intakes and GitHub connections. */
import { type DuplicateMode, MAX_INTAKE_HINTS_LENGTH } from "@leeroy/core";
import { Alert, Anchor, Select, Stack, Switch, Text, Textarea } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { ok } from "../structure/shared.tsx";
import { useWorkspaceId } from "./workspaces.tsx";

export const CLASSIFY = ["subArea", "labels", "priority", "weight", "dates"] as const;
export const noClassify = {
  subArea: false,
  labels: false,
  priority: false,
  weight: false,
  dates: false,
};

export interface AiOptions<Mode extends DuplicateMode> {
  aiDuplicateMode: Mode | null;
  aiClassify: Record<(typeof CLASSIFY)[number], boolean>;
  aiHints: string;
}

export function AiOptionsFields<Mode extends DuplicateMode>({
  modes,
  value,
  offered,
  intro,
  hintsLabel,
  onChange,
}: {
  /** The duplicate modes this target can use. */
  modes: readonly Mode[];
  value: AiOptions<Mode>;
  /** What the type and target allow the AI to set. */
  offered: Record<(typeof CLASSIFY)[number], boolean>;
  intro?: string;
  hintsLabel?: string;
  onChange: (patch: Partial<AiOptions<Mode>>) => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const navigate = useNavigate();
  const available = useQuery({
    queryKey: ["workspaces", workspaceId, "ai", "available"],
    queryFn: async () =>
      ok(await api.workspaces[":workspaceId"].ai.$get({ param: { workspaceId } }), t),
  }).data?.available;
  const on = value.aiDuplicateMode !== null || CLASSIFY.some((key) => value.aiClassify[key]);
  return (
    <Stack gap="xs" mt="xs">
      <Text fw={600}>{t("intakes.ai.title")}</Text>
      <Text size="xs" c="dimmed">
        {intro ?? t("intakes.ai.intro")}
      </Text>
      {!available && (
        <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
          {t("intakes.ai.unavailable")}{" "}
          <Anchor
            component="button"
            type="button"
            onClick={() =>
              navigate({ to: "/workspaces/$workspaceId/settings", params: { workspaceId } })
            }
          >
            {t("intakes.ai.settings")}
          </Anchor>
        </Alert>
      )}
      <Select
        clearable
        disabled={!available && !on}
        label={t("intakes.ai.duplicate")}
        description={t("intakes.ai.duplicateHint")}
        data={modes.map((m) => ({ value: m, label: t(`intakes.ai.modes.${m as DuplicateMode}`) }))}
        value={value.aiDuplicateMode}
        onChange={(mode) => onChange({ aiDuplicateMode: (mode as Mode | null) ?? null })}
      />
      {CLASSIFY.map((key) => (
        <Switch
          key={key}
          disabled={!offered[key] || (!available && !on)}
          label={t(`intakes.ai.classify.${key}`)}
          description={offered[key] ? undefined : t("intakes.ai.notOffered")}
          checked={value.aiClassify[key] && offered[key]}
          onChange={(e) =>
            onChange({ aiClassify: { ...value.aiClassify, [key]: e.currentTarget.checked } })
          }
        />
      ))}
      <Textarea
        label={hintsLabel ?? t("intakes.ai.hints")}
        description={t("intakes.ai.hintsHint")}
        autosize
        minRows={2}
        maxLength={MAX_INTAKE_HINTS_LENGTH}
        value={value.aiHints}
        onChange={(e) => onChange({ aiHints: e.currentTarget.value })}
      />
    </Stack>
  );
}

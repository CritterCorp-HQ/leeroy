/** The workspace's AI connection: a card on the settings page, for owners (docs/domain/ai.md). */
import { AI_LANGUAGES, MAX_AI_HINTS_LENGTH, MAX_AI_MODEL_LENGTH } from "@leeroy/core";
import {
  Alert,
  Button,
  Card,
  Group,
  PasswordInput,
  Select,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
  Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconAlertTriangle, IconCircleCheck } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { ok, okEmpty } from "../structure/shared.tsx";
import { useWorkspaceId } from "./workspaces.tsx";

export function AiSettingsCard() {
  const { t } = useTranslation();
  const { dateTime } = useFormat();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const key = ["workspaces", workspaceId, "ai", "settings"];
  const settings = useQuery({
    queryKey: key,
    queryFn: async () =>
      ok(await api.workspaces[":workspaceId"].ai.settings.$get({ param: { workspaceId } }), t),
  });
  const [form, setForm] = useState({
    baseUrl: "",
    apiKey: "",
    removeKey: false,
    model: "",
    enabled: true,
    hints: "",
    language: "de",
  });
  const data = settings.data;
  useEffect(() => {
    if (data?.configured)
      setForm({
        baseUrl: data.baseUrl,
        apiKey: "",
        removeKey: false,
        model: data.model,
        enabled: data.enabled,
        hints: data.hints,
        language: data.language,
      });
  }, [data]);

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "ai"] });
  const onError = (error: Error) => notifications.show({ color: "red", message: error.message });
  const save = useMutation({
    mutationFn: async () =>
      ok(
        await api.workspaces[":workspaceId"].ai.settings.$put({
          param: { workspaceId },
          json: {
            baseUrl: form.baseUrl,
            // Left empty: keep the stored key; removing it is explicit.
            ...(form.removeKey ? { apiKey: null } : form.apiKey ? { apiKey: form.apiKey } : {}),
            model: form.model,
            enabled: form.enabled,
            hints: form.hints,
            language: form.language as "de",
          },
        }),
        t,
      ),
    onError,
    onSuccess: () => notifications.show({ color: "teal", message: t("ai.saved") }),
    onSettled: refresh,
  });
  const test = useMutation({
    mutationFn: async () =>
      ok(await api.workspaces[":workspaceId"].ai.test.$post({ param: { workspaceId } }), t),
    onError,
    onSuccess: (result) =>
      notifications.show(
        result.ok
          ? { color: "teal", message: t("ai.testOk") }
          : { color: "red", message: result.error.message },
      ),
    onSettled: refresh,
  });
  const disconnect = useMutation({
    mutationFn: async () =>
      okEmpty(
        await api.workspaces[":workspaceId"].ai.settings.$delete({ param: { workspaceId } }),
        t,
      ),
    onError,
    onSuccess: () => setForm((f) => ({ ...f, apiKey: "", removeKey: false, model: "", hints: "" })),
    onSettled: refresh,
  });

  const configured = data?.configured === true;
  return (
    <Card withBorder padding="lg">
      <Stack gap="md">
        <Group justify="space-between">
          <Title order={4}>{t("ai.title")}</Title>
          {configured && (
            <Switch
              label={t("ai.enabled")}
              checked={form.enabled}
              onChange={(event) => setForm({ ...form, enabled: event.currentTarget.checked })}
            />
          )}
        </Group>
        <Text size="sm" c="dimmed">
          {t("ai.intro")}
        </Text>
        {configured && data.lastError && (
          <Alert color="red" icon={<IconAlertTriangle size={16} />} title={t("ai.lastError")}>
            {data.lastError}
            {data.lastErrorAt && (
              <Text size="xs" c="dimmed">
                {dateTime(data.lastErrorAt)}
              </Text>
            )}
          </Alert>
        )}
        {configured && data.enabled && !data.lastError && (
          <Group gap={4}>
            <IconCircleCheck size={16} color="var(--mantine-color-teal-6)" />
            <Text size="sm" c="teal">
              {t("ai.connected")}
            </Text>
          </Group>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <Stack gap="sm">
            <TextInput
              required
              label={t("ai.baseUrl")}
              description={t("ai.baseUrlHint")}
              placeholder="https://api.example.com/v1"
              maxLength={500}
              value={form.baseUrl}
              onChange={(event) => setForm({ ...form, baseUrl: event.currentTarget.value })}
            />
            <PasswordInput
              label={t("ai.apiKey")}
              description={configured && data.hasApiKey ? t("ai.apiKeyStored") : t("ai.apiKeyHint")}
              maxLength={500}
              autoComplete="off"
              disabled={form.removeKey}
              value={form.apiKey}
              onChange={(event) => setForm({ ...form, apiKey: event.currentTarget.value })}
            />
            {configured && data.hasApiKey && (
              <Switch
                size="xs"
                label={t("ai.removeKey")}
                checked={form.removeKey}
                onChange={(event) => setForm({ ...form, removeKey: event.currentTarget.checked })}
              />
            )}
            <TextInput
              required
              label={t("ai.model")}
              maxLength={MAX_AI_MODEL_LENGTH}
              value={form.model}
              onChange={(event) => setForm({ ...form, model: event.currentTarget.value })}
            />
            <Select
              label={t("ai.language")}
              description={t("ai.languageHint")}
              allowDeselect={false}
              data={AI_LANGUAGES.map((l) => ({ value: l, label: t(`ai.languages.${l}`) }))}
              value={form.language}
              onChange={(value) => setForm({ ...form, language: value ?? "de" })}
            />
            <Textarea
              label={t("ai.hints")}
              description={t("ai.hintsHint")}
              autosize
              minRows={2}
              maxLength={MAX_AI_HINTS_LENGTH}
              value={form.hints}
              onChange={(event) => setForm({ ...form, hints: event.currentTarget.value })}
            />
            <Group>
              <Button type="submit" loading={save.isPending}>
                {t("ai.save")}
              </Button>
              {configured && (
                <>
                  <Button variant="default" loading={test.isPending} onClick={() => test.mutate()}>
                    {t("ai.test")}
                  </Button>
                  <Button
                    variant="subtle"
                    color="red"
                    loading={disconnect.isPending}
                    onClick={() => disconnect.mutate()}
                  >
                    {t("ai.disconnect")}
                  </Button>
                </>
              )}
            </Group>
          </Stack>
        </form>
      </Stack>
    </Card>
  );
}

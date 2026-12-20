/** Manage → Intakes: the workspace's intakes, their links and submission logs (ADR 0110). */

import {
  DEFAULT_DAILY_LIMIT,
  DUPLICATE_MODES,
  FIELD_MODES,
  MAX_FORM_EXPLANATION_LENGTH,
  MAX_INTAKE_HINTS_LENGTH,
} from "@leeroy/core";
import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  CopyButton,
  Group,
  Menu,
  Modal,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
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
import { useNavigate } from "@tanstack/react-router";
import { QRCodeSVG } from "qrcode.react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { notify } from "../notify.tsx";
import { allowedTypesOf, ok, okEmpty, useAreas, useWorkItemTypes } from "../structure/shared.tsx";
import { IntakeForm } from "./intake-form.tsx";
import classes from "./intakes.module.css";
import { useCurrentWorkspace, useWorkspaceId } from "./workspaces.tsx";

const linkOf = (token: string) => `${window.location.origin}/intake/${token}`;

function useIntakes() {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  return useQuery({
    queryKey: ["workspaces", workspaceId, "intakes"],
    queryFn: async () =>
      ok(await api.workspaces[":workspaceId"].intakes.$get({ param: { workspaceId } }), t),
  });
}
type Intake = NonNullable<ReturnType<typeof useIntakes>["data"]>[number];

interface Draft {
  name: string;
  /** `areaId` or `areaId/subAreaId`. */
  target: string | null;
  typeId: string | null;
  statusId: string | null;
  enabled: boolean;
  dailyLimit: number;
  formTitle: string;
  formEmoji: string;
  formExplanation: string;
  nameMode: (typeof FIELD_MODES)[number];
  emailMode: (typeof FIELD_MODES)[number];
  aiDuplicateMode: (typeof DUPLICATE_MODES)[number] | null;
  aiClassify: Record<(typeof CLASSIFY)[number], boolean>;
  aiHints: string;
}

const CLASSIFY = ["subArea", "labels", "priority", "weight", "dates"] as const;
const noClassify = { subArea: false, labels: false, priority: false, weight: false, dates: false };

const emptyDraft: Draft = {
  name: "",
  target: null,
  typeId: null,
  statusId: null,
  enabled: true,
  dailyLimit: DEFAULT_DAILY_LIMIT,
  formTitle: "",
  formEmoji: "",
  formExplanation: "",
  nameMode: "optional",
  emailMode: "optional",
  aiDuplicateMode: null,
  aiClassify: noClassify,
  aiHints: "",
};

export function EditDialog({ intake, onClose }: { intake: Intake | null; onClose: () => void }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const areas = useAreas();
  const types = useWorkItemTypes();
  const [draft, setDraft] = useState<Draft>(
    intake
      ? {
          name: intake.name,
          target: intake.subAreaId ? `${intake.areaId}/${intake.subAreaId}` : intake.areaId,
          typeId: intake.typeId,
          statusId: intake.statusId,
          enabled: intake.enabled,
          dailyLimit: intake.dailyLimit,
          formTitle: intake.formTitle,
          formEmoji: intake.formEmoji ?? "",
          formExplanation: intake.formExplanation,
          nameMode: intake.nameMode as Draft["nameMode"],
          emailMode: intake.emailMode as Draft["emailMode"],
          aiDuplicateMode: (intake.aiDuplicateMode as Draft["aiDuplicateMode"]) ?? null,
          aiClassify: { ...noClassify, ...intake.aiClassify },
          aiHints: intake.aiHints,
        }
      : emptyDraft,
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

  const aiAvailable = useQuery({
    queryKey: ["workspaces", workspaceId, "ai", "available"],
    queryFn: async () =>
      ok(await api.workspaces[":workspaceId"].ai.$get({ param: { workspaceId } }), t),
  });
  const navigate = useNavigate();
  const forbidden = (attribute: "labels" | "priority" | "weight" | "startDate" | "dueDate") =>
    (type?.attributes as Record<string, string> | undefined)?.[attribute] === "forbidden";
  const classifyOffered: Record<(typeof CLASSIFY)[number], boolean> = {
    subArea: subAreaId === null,
    labels: !forbidden("labels"),
    priority: !forbidden("priority"),
    weight: !forbidden("weight"),
    dates: !forbidden("startDate") && !forbidden("dueDate"),
  };
  const aiOn = draft.aiDuplicateMode !== null || CLASSIFY.some((key) => draft.aiClassify[key]);

  const save = useMutation({
    mutationFn: async () => {
      const common = {
        name: draft.name,
        typeId: draft.typeId as string,
        statusId: draft.statusId as string,
        enabled: draft.enabled,
        dailyLimit: draft.dailyLimit,
        formTitle: draft.formTitle,
        formEmoji: draft.formEmoji.trim() === "" ? null : draft.formEmoji.trim(),
        formExplanation: draft.formExplanation,
        nameMode: draft.nameMode,
        emailMode: draft.emailMode,
        aiDuplicateMode: draft.aiDuplicateMode,
        aiClassify: draft.aiClassify,
        aiHints: draft.aiHints,
      };
      if (intake)
        return ok(
          await api.workspaces[":workspaceId"].intakes[":intakeId"].$patch({
            param: { workspaceId, intakeId: intake.id },
            json: common,
          }),
          t,
        );
      return ok(
        await api.workspaces[":workspaceId"].intakes.$post({
          param: { workspaceId },
          json: { ...common, areaId, subAreaId },
        }),
        t,
      );
    },
    onError: (error) => notify({ color: "danger", message: error.message }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "intakes"] });
      onClose();
    },
  });

  const valid =
    draft.name.trim() !== "" &&
    draft.formTitle.trim() !== "" &&
    draft.target !== null &&
    draft.typeId !== null &&
    draft.statusId !== null;
  return (
    <Modal opened onClose={onClose} size="xl" title={intake ? t("intakes.edit") : t("intakes.new")}>
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
        <Stack gap="sm">
          <TextInput
            required
            label={t("intakes.name")}
            description={t("intakes.nameHint")}
            maxLength={80}
            value={draft.name}
            onChange={(e) => set("name", e.currentTarget.value)}
          />
          <Select
            required
            label={t("intakes.target")}
            description={intake ? t("intakes.targetFixed") : undefined}
            disabled={intake !== null}
            searchable
            data={targets}
            value={draft.target}
            onChange={(value) =>
              setDraft((d) => ({ ...d, target: value, typeId: null, statusId: null }))
            }
          />
          <Select
            required
            label={t("intakes.type")}
            data={allowed.map((x) => ({ value: x.id, label: x.name }))}
            value={draft.typeId}
            onChange={(value) => setDraft((d) => ({ ...d, typeId: value, statusId: null }))}
          />
          <Select
            required
            label={t("intakes.status")}
            data={(type?.statuses ?? []).map((s) => ({ value: s.id, label: s.name }))}
            value={draft.statusId}
            onChange={(value) => set("statusId", value)}
          />
          <NumberInput
            label={t("intakes.dailyLimit")}
            description={t("intakes.dailyLimitHint")}
            min={1}
            max={10_000}
            allowDecimal={false}
            value={draft.dailyLimit}
            onChange={(value) => set("dailyLimit", Number(value) || DEFAULT_DAILY_LIMIT)}
          />
          <Switch
            label={t("intakes.enabled")}
            checked={draft.enabled}
            onChange={(e) => set("enabled", e.currentTarget.checked)}
          />
          <TextInput
            required
            label={t("intakes.formTitle")}
            maxLength={80}
            value={draft.formTitle}
            onChange={(e) => set("formTitle", e.currentTarget.value)}
          />
          <TextInput
            label={t("intakes.emoji")}
            maxLength={16}
            value={draft.formEmoji}
            onChange={(e) => set("formEmoji", e.currentTarget.value)}
          />
          <Textarea
            label={t("intakes.explanation")}
            description={t("intakes.explanationHint")}
            autosize
            minRows={2}
            maxLength={MAX_FORM_EXPLANATION_LENGTH}
            value={draft.formExplanation}
            onChange={(e) => set("formExplanation", e.currentTarget.value)}
          />
          <Stack gap="xs" mt="xs">
            <Text fw={600}>{t("intakes.ai.title")}</Text>
            <Text size="xs" c="dimmed">
              {t("intakes.ai.intro")}
            </Text>
            {!aiAvailable.data?.available && (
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
              disabled={!aiAvailable.data?.available && !aiOn}
              label={t("intakes.ai.duplicate")}
              description={t("intakes.ai.duplicateHint")}
              data={DUPLICATE_MODES.map((m) => ({ value: m, label: t(`intakes.ai.modes.${m}`) }))}
              value={draft.aiDuplicateMode}
              onChange={(value) =>
                set("aiDuplicateMode", (value as Draft["aiDuplicateMode"] | null) ?? null)
              }
            />
            {CLASSIFY.map((key) => (
              <Switch
                key={key}
                disabled={!classifyOffered[key] || (!aiAvailable.data?.available && !aiOn)}
                label={t(`intakes.ai.classify.${key}`)}
                description={classifyOffered[key] ? undefined : t("intakes.ai.notOffered")}
                checked={draft.aiClassify[key] && classifyOffered[key]}
                onChange={(e) => {
                  const checked = e.currentTarget.checked;
                  setDraft((d) => ({ ...d, aiClassify: { ...d.aiClassify, [key]: checked } }));
                }}
              />
            ))}
            <Textarea
              label={t("intakes.ai.hints")}
              description={t("intakes.ai.hintsHint")}
              autosize
              minRows={2}
              maxLength={MAX_INTAKE_HINTS_LENGTH}
              value={draft.aiHints}
              onChange={(e) => set("aiHints", e.currentTarget.value)}
            />
          </Stack>
          <Group grow>
            {(["nameMode", "emailMode"] as const).map((key) => (
              <Select
                key={key}
                allowDeselect={false}
                label={t(key === "nameMode" ? "intakes.nameField" : "intakes.emailField")}
                data={FIELD_MODES.map((m) => ({ value: m, label: t(`intakes.modes.${m}`) }))}
                value={draft[key]}
                onChange={(value) => set(key, (value ?? "optional") as Draft["nameMode"])}
              />
            ))}
          </Group>
        </Stack>
        <Stack gap="xs">
          <Text size="sm" fw={500}>
            {t("intakes.preview")}
          </Text>
          <Stack
            gap="sm"
            p="md"
            style={{ border: "1px solid var(--mantine-color-default-border)", borderRadius: 8 }}
          >
            <IntakeForm
              key={`${draft.nameMode}${draft.emailMode}`}
              config={{
                title: draft.formTitle || t("intakes.formTitle"),
                emoji: draft.formEmoji.trim() || null,
                explanation: draft.formExplanation,
                nameMode: draft.nameMode,
                emailMode: draft.emailMode,
              }}
            />
          </Stack>
        </Stack>
      </SimpleGrid>
      <Group justify="flex-end" mt="md">
        <Button variant="default" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button disabled={!valid} loading={save.isPending} onClick={() => save.mutate()}>
          {t("common.save")}
        </Button>
      </Group>
    </Modal>
  );
}

function LinkDialog({ intake, onClose }: { intake: Intake; onClose: () => void }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const qr = useRef<HTMLDivElement>(null);
  const [confirm, setConfirm] = useState(false);
  const link = useQuery({
    queryKey: ["workspaces", workspaceId, "intakes", intake.id, "link"],
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"].intakes[":intakeId"].link.$get({
          param: { workspaceId, intakeId: intake.id },
        }),
        t,
      ),
    gcTime: 0,
  });
  const regenerate = useMutation({
    mutationFn: async () =>
      ok(
        await api.workspaces[":workspaceId"].intakes[":intakeId"].link.regenerate.$post({
          param: { workspaceId, intakeId: intake.id },
        }),
        t,
      ),
    onSuccess: async () => {
      setConfirm(false);
      await queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "intakes"] });
    },
    onError: (error) => notify({ color: "danger", message: error.message }),
  });
  const token = link.data?.token ?? null;
  const url = token ? linkOf(token) : null;

  const downloadSvg = () => {
    const svg = qr.current?.querySelector("svg");
    if (!svg) return;
    const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "intake-qr.svg";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const downloadPng = () => {
    const svg = qr.current?.querySelector("svg");
    if (!svg) return;
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 512;
      canvas.height = 512;
      const context = canvas.getContext("2d");
      if (!context) return;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, 512, 512);
      context.drawImage(image, 0, 0, 512, 512);
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = "intake-qr.png";
      a.click();
    };
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  };

  return (
    <Modal opened onClose={onClose} title={t("intakes.linkTitle", { name: intake.name })}>
      <Stack gap="md">
        <Text size="sm" c="dimmed">
          {t("intakes.linkHint")}
        </Text>
        {link.isPending ? null : url ? (
          <>
            <Group wrap="nowrap" gap="xs">
              <TextInput
                readOnly
                aria-label={t("intakes.link")}
                value={url}
                onFocus={(e) => e.currentTarget.select()}
                style={{ flex: 1 }}
              />
              <CopyButton value={url}>
                {({ copied, copy }) => (
                  <Button variant="light" onClick={copy}>
                    {copied ? t("intakes.copied") : t("intakes.copy")}
                  </Button>
                )}
              </CopyButton>
            </Group>
            <div ref={qr} style={{ background: "#fff", padding: 12, width: "fit-content" }}>
              <QRCodeSVG value={url} size={180} />
            </div>
            <Group>
              <Button variant="default" size="xs" onClick={downloadSvg}>
                {t("intakes.downloadSvg")}
              </Button>
              <Button variant="default" size="xs" onClick={downloadPng}>
                {t("intakes.downloadPng")}
              </Button>
            </Group>
          </>
        ) : (
          <Alert color="warning" icon={<IconAlertTriangle size={16} />}>
            {t("intakes.linkUnreadable")}
          </Alert>
        )}
        {confirm ? (
          <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
            <Stack gap="xs">
              <Text size="sm">{t("intakes.regenerateConfirm")}</Text>
              <Group>
                <Button
                  color="danger"
                  loading={regenerate.isPending}
                  onClick={() => regenerate.mutate()}
                >
                  {t("intakes.regenerate")}
                </Button>
                <Button variant="default" onClick={() => setConfirm(false)}>
                  {t("common.cancel")}
                </Button>
              </Group>
            </Stack>
          </Alert>
        ) : (
          <Group>
            <Button variant="subtle" onClick={() => setConfirm(true)}>
              {t("intakes.regenerate")}
            </Button>
          </Group>
        )}
      </Stack>
    </Modal>
  );
}

function LogDialog({ intake, onClose }: { intake: Intake; onClose: () => void }) {
  const { t } = useTranslation();
  const { dateTime } = useFormat();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const key = ["workspaces", workspaceId, "intakes", intake.id, "submissions"];
  const log = useQuery({
    queryKey: key,
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"].intakes[":intakeId"].submissions.$get({
          param: { workspaceId, intakeId: intake.id },
        }),
        t,
      ),
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "intakes"] });
  const retry = useMutation({
    mutationFn: async (submissionId: string) =>
      okEmpty(
        await api.workspaces[":workspaceId"].intakes[":intakeId"].submissions[
          ":submissionId"
        ].retry.$post({ param: { workspaceId, intakeId: intake.id, submissionId } }),
        t,
      ),
    onSettled: refresh,
  });
  const discard = useMutation({
    mutationFn: async (submissionId: string) =>
      okEmpty(
        await api.workspaces[":workspaceId"].intakes[":intakeId"].submissions[
          ":submissionId"
        ].$delete({ param: { workspaceId, intakeId: intake.id, submissionId } }),
        t,
      ),
    onSettled: refresh,
  });
  return (
    <Modal opened onClose={onClose} size="xl" title={t("intakes.logTitle", { name: intake.name })}>
      <Text size="sm" c="dimmed" mb="sm">
        {t("intakes.logHint")}
      </Text>
      <Table className={classes.intakes} verticalSpacing="sm">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{t("intakes.logTime")}</Table.Th>
            <Table.Th>{t("intakes.logTitleColumn")}</Table.Th>
            <Table.Th>{t("intakes.logResult")}</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {(log.data ?? []).map((row) => (
            <Table.Tr key={row.id}>
              <Table.Td>{dateTime(row.createdAt)}</Table.Td>
              <Table.Td>{row.title}</Table.Td>
              <Table.Td>
                {row.status === "pending" && (
                  <Badge color="info" leftSection={<IconInfoCircle size={14} />}>
                    {t("intakes.pending")}
                  </Badge>
                )}
                {row.status === "processed" && row.workItemId && (
                  <Anchor
                    component="button"
                    type="button"
                    onClick={() =>
                      navigate({
                        to: "/workspaces/$workspaceId/work-items/$workItemId",
                        params: { workspaceId, workItemId: row.workItemId as string },
                      })
                    }
                  >
                    {t(row.outcome === "repeat" ? "intakes.repeatOn" : "intakes.createdAs", {
                      identifier: row.workItemIdentifier,
                    })}
                  </Anchor>
                )}
                {row.status === "processed" && !row.workItemId && t("intakes.processed")}
                {row.status === "failed" && (
                  <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
                    {t("intakes.failed", { error: row.error ?? "" })}
                  </Alert>
                )}
              </Table.Td>
              <Table.Td>
                {row.status === "failed" && (
                  <Group gap="xs">
                    <Button
                      size="compact-xs"
                      variant="default"
                      onClick={() => retry.mutate(row.id)}
                    >
                      {t("intakes.retry")}
                    </Button>
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="danger"
                      onClick={() => discard.mutate(row.id)}
                    >
                      {t("intakes.discard")}
                    </Button>
                  </Group>
                )}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      {log.data?.length === 0 && <Text c="dimmed">{t("intakes.logEmpty")}</Text>}
    </Modal>
  );
}

export function IntakesPage() {
  const { t } = useTranslation();
  const { relativeTime } = useFormat();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const isOwner = useCurrentWorkspace()?.role === "owner";
  const intakes = useIntakes();
  const areas = useAreas();
  const [editing, setEditing] = useState<Intake | "new" | null>(null);
  const [link, setLink] = useState<Intake | null>(null);
  const [log, setLog] = useState<Intake | null>(null);
  const remove = useMutation({
    mutationFn: async (intake: Intake) =>
      okEmpty(
        await api.workspaces[":workspaceId"].intakes[":intakeId"].$delete({
          param: { workspaceId, intakeId: intake.id },
        }),
        t,
      ),
    onError: (error) => notify({ color: "danger", message: error.message }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["workspaces", workspaceId, "intakes"] }),
  });

  const targetName = (intake: Intake) => {
    const area = areas.data?.find((a) => a.id === intake.areaId);
    const sub = area?.subAreas.find((s) => s.id === intake.subAreaId);
    return sub ? `${area?.name} › ${sub.name}` : (area?.name ?? "");
  };

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={2}>{t("intakes.title")}</Title>
        {isOwner && (
          <Button leftSection={<IconPlus size={16} />} onClick={() => setEditing("new")}>
            {t("intakes.new")}
          </Button>
        )}
      </Group>
      <Text size="sm" c="dimmed">
        {t("intakes.intro")}
      </Text>
      <Table className={classes.intakes} verticalSpacing="sm">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{t("intakes.name")}</Table.Th>
            <Table.Th>{t("intakes.target")}</Table.Th>
            <Table.Th>{t("intakes.kind")}</Table.Th>
            <Table.Th>{t("intakes.lastSubmission")}</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {(intakes.data ?? []).map((intake) => (
            <Table.Tr key={intake.id}>
              <Table.Td>
                <Text fw={500}>{intake.name}</Text>
                <Group gap={4} mt={2}>
                  <Badge
                    size="xs"
                    color={intake.enabled ? "success" : "info"}
                    leftSection={
                      intake.enabled ? <IconCheck size={14} /> : <IconInfoCircle size={14} />
                    }
                  >
                    {intake.enabled ? t("intakes.on") : t("intakes.off")}
                  </Badge>
                  {intake.dailyLimitReachedUntil && (
                    <Badge size="xs" color="warning" leftSection={<IconAlertTriangle size={14} />}>
                      {t("intakes.dailyLimitReached")}
                    </Badge>
                  )}
                  {intake.failedCount > 0 && (
                    <Badge size="xs" color="danger" leftSection={<IconAlertTriangle size={14} />}>
                      {t("intakes.failedCount", { count: intake.failedCount })}
                    </Badge>
                  )}
                  {"proxyWarning" in intake && intake.proxyWarning && (
                    <Badge
                      size="xs"
                      color="warning"
                      title={t("intakes.proxyWarningHint")}
                      leftSection={<IconAlertTriangle size={14} />}
                    >
                      {t("intakes.proxyWarning")}
                    </Badge>
                  )}
                  {"linkRetrievable" in intake && !intake.linkRetrievable && (
                    <Badge size="xs" color="warning" leftSection={<IconAlertTriangle size={14} />}>
                      {t("intakes.linkUnreadableBadge")}
                    </Badge>
                  )}
                </Group>
              </Table.Td>
              <Table.Td data-label={t("intakes.target")}>{targetName(intake)}</Table.Td>
              <Table.Td data-label={t("intakes.kind")}>{t("intakes.kinds.form")}</Table.Td>
              <Table.Td data-label={t("intakes.lastSubmission")}>
                {intake.lastSubmissionAt ? relativeTime(intake.lastSubmissionAt) : "–"}
              </Table.Td>
              <Table.Td className={classes.actions}>
                {isOwner && (
                  <Menu position="bottom-end">
                    <Menu.Target>
                      <ActionIcon variant="subtle" aria-label={t("intakes.actions")}>
                        <IconDots size={16} />
                      </ActionIcon>
                    </Menu.Target>
                    <Menu.Dropdown>
                      <Menu.Item onClick={() => setEditing(intake)}>{t("common.edit")}</Menu.Item>
                      <Menu.Item onClick={() => setLink(intake)}>{t("intakes.showLink")}</Menu.Item>
                      <Menu.Item onClick={() => setLog(intake)}>{t("intakes.showLog")}</Menu.Item>
                      <Menu.Item onClick={() => remove.mutate(intake)}>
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
      {intakes.data?.length === 0 && <Text c="dimmed">{t("intakes.empty")}</Text>}
      {editing && (
        <EditDialog
          key={editing === "new" ? "new" : editing.id}
          intake={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
      {link && <LinkDialog intake={link} onClose={() => setLink(null)} />}
      {log && <LogDialog intake={log} onClose={() => setLog(null)} />}
    </Stack>
  );
}

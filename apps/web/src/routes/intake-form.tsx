/** The public intake form (docs/domain/intake.md): also the live preview in the owner's dialog. */
import { Alert, Button, Stack, Text, Textarea, TextInput, Title } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MarkdownText } from "../structure/markdown.tsx";

export type FieldMode = "hidden" | "optional" | "required";

export interface FormConfig {
  title: string;
  emoji: string | null;
  explanation: string;
  nameMode: FieldMode;
  emailMode: FieldMode;
}

export type SubmitResult =
  | { kind: "sent" }
  | { kind: "invalid"; fields: Record<string, string> }
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | { kind: "unavailable" }
  | { kind: "failed" };

/** Renders the form; `onSubmit` is missing in the preview, which only looks like the form. */
export function IntakeForm({
  config,
  onSubmit,
}: {
  config: FormConfig;
  onSubmit?: (values: Record<string, string>) => Promise<SubmitResult>;
}) {
  const { t } = useTranslation();
  const [values, setValues] = useState({ title: "", text: "", name: "", email: "", website: "" });
  const [result, setResult] = useState<SubmitResult | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof values) => (value: string) =>
    setValues((v) => ({ ...v, [key]: value }));

  if (result?.kind === "sent")
    return (
      <Stack gap="md" align="flex-start">
        <Title order={3}>{t("intakePublic.thanks")}</Title>
        <Button
          variant="default"
          onClick={() => {
            setValues({ title: "", text: "", name: "", email: "", website: "" });
            setResult(null);
          }}
        >
          {t("intakePublic.another")}
        </Button>
      </Stack>
    );
  if (result?.kind === "unavailable")
    return (
      <Alert color="warning" icon={<IconAlertTriangle size={14} />}>
        {t("intakePublic.unavailable")}
      </Alert>
    );

  const fieldError = (key: string) =>
    result?.kind === "invalid" && result.fields[key]
      ? t(`intakePublic.errors.${result.fields[key] as "required"}`, {
          defaultValue: t("intakePublic.errors.invalid"),
        })
      : undefined;
  const mode = (field: FieldMode) => ({ required: field === "required" });

  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        if (!onSubmit) return;
        setBusy(true);
        setResult(await onSubmit(values).finally(() => setBusy(false)));
      }}
    >
      <Stack gap="md">
        <Title order={2}>
          {config.emoji ? `${config.emoji} ` : ""}
          {config.title}
        </Title>
        {config.explanation && <MarkdownText>{config.explanation}</MarkdownText>}
        <TextInput
          required
          label={t("intakePublic.title")}
          maxLength={255}
          value={values.title}
          error={fieldError("title")}
          onChange={(e) => set("title")(e.currentTarget.value)}
        />
        <Textarea
          label={t("intakePublic.text")}
          autosize
          minRows={4}
          maxLength={10_000}
          value={values.text}
          error={fieldError("text")}
          onChange={(e) => set("text")(e.currentTarget.value)}
        />
        {config.nameMode !== "hidden" && (
          <TextInput
            {...mode(config.nameMode)}
            label={t("intakePublic.name")}
            maxLength={100}
            autoComplete="name"
            value={values.name}
            error={fieldError("name")}
            onChange={(e) => set("name")(e.currentTarget.value)}
          />
        )}
        {config.emailMode !== "hidden" && (
          <TextInput
            {...mode(config.emailMode)}
            type="email"
            label={t("intakePublic.email")}
            maxLength={254}
            autoComplete="email"
            value={values.email}
            error={fieldError("email")}
            onChange={(e) => set("email")(e.currentTarget.value)}
          />
        )}
        {/* The trap for bots: it looks like a field of the form, people never see or reach it. */}
        <div aria-hidden="true" style={{ position: "absolute", left: "-10000px" }}>
          <input
            tabIndex={-1}
            autoComplete="off"
            name="website"
            value={values.website}
            onChange={(e) => set("website")(e.currentTarget.value)}
          />
        </div>
        {result?.kind === "rate_limited" && (
          <Alert color="warning" icon={<IconAlertTriangle size={14} />}>
            {t("intakePublic.rateLimited", { time: formatWait(result.retryAfterSeconds, t) })}
          </Alert>
        )}
        {result?.kind === "failed" && (
          <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
            {t("intakePublic.failed")}
          </Alert>
        )}
        <Button type="submit" loading={busy} disabled={!onSubmit}>
          {t("intakePublic.send")}
        </Button>
        <Text size="xs" c="dimmed" ta="center">
          Leeroy
        </Text>
      </Stack>
    </form>
  );
}

function formatWait(
  seconds: number,
  t: (key: "intakePublic.minutes" | "intakePublic.seconds", o: { count: number }) => string,
) {
  return seconds >= 90
    ? t("intakePublic.minutes", { count: Math.ceil(seconds / 60) })
    : t("intakePublic.seconds", { count: Math.max(1, seconds) });
}

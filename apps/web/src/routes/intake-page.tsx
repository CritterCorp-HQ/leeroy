/**
 * `/intake/<token>`: the public form (ADR 0110). No sign-in, nothing stored on the device, no
 * cookies sent; the page says nothing about the workspace or the instance.
 */
import { Box, Container, Loader, Paper } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Footer } from "../footer.tsx";
import { type FormConfig, IntakeForm, type SubmitResult } from "./intake-form.tsx";

export function IntakePage() {
  const { t } = useTranslation();
  const { token } = useParams({ strict: false }) as { token: string };
  const form = useQuery({
    queryKey: ["intake-form", token],
    queryFn: async (): Promise<FormConfig | null> => {
      const res = await fetch(`/api/intake/${encodeURIComponent(token)}`, { credentials: "omit" });
      if (!res.ok) return null;
      const body = (await res.json()) as {
        title: string;
        emoji: string | null;
        explanation: string;
        nameMode: FormConfig["nameMode"];
        emailMode: FormConfig["emailMode"];
      };
      return body;
    },
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });

  const config = form.data ?? null;
  useEffect(() => {
    document.title = config ? `${config.emoji ? `${config.emoji} ` : ""}${config.title}` : "Leeroy";
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex, nofollow";
    document.head.append(robots);
    return () => robots.remove();
  }, [config]);

  const submit = async (values: Record<string, string>): Promise<SubmitResult> => {
    try {
      const res = await fetch(`/api/intake/${encodeURIComponent(token)}`, {
        method: "POST",
        credentials: "omit",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(values),
      });
      if (res.status === 202) return { kind: "sent" };
      if (res.status === 400)
        return {
          kind: "invalid",
          fields: ((await res.json()) as { fields?: Record<string, string> }).fields ?? {},
        };
      if (res.status === 429)
        return {
          kind: "rate_limited",
          retryAfterSeconds: Number(res.headers.get("retry-after")) || 60,
        };
      if (res.status === 404) return { kind: "unavailable" };
      return { kind: "failed" };
    } catch {
      return { kind: "failed" };
    }
  };

  return (
    <Box mih="100vh" py="xl">
      <Container size={560}>
        <Paper withBorder p={{ base: "md", sm: "xl" }} radius="md">
          {form.isPending ? (
            <Loader size="sm" />
          ) : config ? (
            <IntakeForm config={config} onSubmit={submit} />
          ) : (
            <p>{t("intakePublic.unavailable")}</p>
          )}
        </Paper>
      </Container>
      <Footer />
    </Box>
  );
}

/** Whether a token acts as its member or under an identity of its own (ADR 0118). */
import { Alert, Button, Group, Modal, Radio, Stack, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import {
  IdentityFields,
  identityComplete,
  identityDraft,
  identityRequest,
} from "./identity-fields.tsx";

export function IdentityDialog({
  token,
  onClose,
}: {
  token: {
    id: string;
    name: string;
    identity: { name: string; icon: string | null; image: string | null } | null;
  };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const current = token.identity;
  const [mode, setMode] = useState<"member" | "identity">(current ? "identity" : "member");
  const [draft, setDraft] = useState(identityDraft(current));
  const save = useMutation({
    mutationFn: async () => {
      const res = await api.account["api-tokens"][":tokenId"].identity.$put({
        param: { tokenId: token.id },
        json: {
          identity: mode === "member" ? null : identityRequest(draft),
        },
      });
      if (!res.ok) throw new Error(t("apiTokens.failed"));
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey.includes("api-tokens") || queryKey.includes("timeline"),
      });
      onClose();
    },
  });
  const ready = mode === "member" || identityComplete(draft, Boolean(current?.image));

  return (
    <Modal opened onClose={onClose} title={t("apiTokens.identity.title", { name: token.name })}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Stack gap="md">
          <Text size="sm">{t("apiTokens.identity.intro")}</Text>
          <Radio.Group
            label={t("apiTokens.identity.actsAs")}
            value={mode}
            onChange={(value) => setMode(value as typeof mode)}
          >
            <Stack gap={6} mt={6}>
              <Radio value="member" label={t("apiTokens.identity.asMember")} />
              <Radio value="identity" label={t("apiTokens.identity.asIdentity")} />
            </Stack>
          </Radio.Group>
          {mode === "identity" && (
            <IdentityFields value={draft} onChange={setDraft} image={current?.image ?? null} />
          )}
          {save.isError && (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
              {save.error.message}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t("apiTokens.cancel")}
            </Button>
            <Button type="submit" disabled={!ready} loading={save.isPending}>
              {t("apiTokens.save")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

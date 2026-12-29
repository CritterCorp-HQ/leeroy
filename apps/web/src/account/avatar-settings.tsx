import { Alert, Button, FileButton, Group, Paper, Stack, Title } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { MemberAvatar } from "./member-avatar.tsx";
import { encodePicture } from "./picture.ts";

export function AvatarSettings({
  user,
}: {
  user: { id: string; name: string; image: string | null };
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const resetFile = useRef<() => void>(null);
  const save = useMutation({
    mutationFn: async (file: File | null) => {
      const response = file
        ? await api.account.avatar.$put({ json: { image: await encodePicture(file) } })
        : await api.account.avatar.$delete();
      if (!response.ok) throw new Error("Avatar update failed");
    },
    onSuccess: async () => {
      await client.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey[0] === "me" ||
          (queryKey[0] === "workspaces" &&
            (queryKey[2] === "members" || queryKey[3] === "timeline")),
      });
    },
  });
  return (
    <Paper withBorder p="lg" radius="md">
      <Stack gap="sm">
        <Title order={3}>{t("account.avatar.title")}</Title>
        <Group align="center">
          <MemberAvatar member={{ ...user, userId: user.id }} size={64} />
          <FileButton
            accept="image/png,image/jpeg,image/webp"
            resetRef={resetFile}
            onChange={(file) => {
              if (file) {
                save.mutate(file);
                resetFile.current?.();
              }
            }}
          >
            {(props) => (
              <Button {...props} disabled={save.isPending}>
                {t(user.image ? "account.avatar.change" : "account.avatar.upload")}
              </Button>
            )}
          </FileButton>
          {user.image && (
            <Button variant="default" disabled={save.isPending} onClick={() => save.mutate(null)}>
              {t("account.avatar.remove")}
            </Button>
          )}
        </Group>
        {save.isError && (
          <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
            {t("account.avatar.failed")}
          </Alert>
        )}
      </Stack>
    </Paper>
  );
}

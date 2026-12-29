/** Whether a token acts as its member or under an identity of its own (ADR 0118). */
import { MAX_TOKEN_NAME_LENGTH } from "@leeroy/core";
import {
  Alert,
  Button,
  FileButton,
  Group,
  Modal,
  Radio,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { IdentityAvatar } from "./identity-avatar.tsx";
import { encodePicture } from "./picture.ts";

type Picture = "none" | "robot" | "upload";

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
  const [name, setName] = useState(current?.name ?? "");
  const [picture, setPicture] = useState<Picture>(
    current?.image ? "upload" : current?.icon === "robot" ? "robot" : "none",
  );
  /** A newly chosen file, ready to send. */
  const [upload, setUpload] = useState<string | null>(null);
  const read = useMutation({
    mutationFn: async (file: File) => setUpload(await encodePicture(file)),
  });
  const save = useMutation({
    mutationFn: async () => {
      const res = await api.account["api-tokens"][":tokenId"].identity.$put({
        param: { tokenId: token.id },
        json: {
          identity:
            mode === "member"
              ? null
              : {
                  name,
                  picture:
                    picture === "robot"
                      ? { kind: "icon", icon: "robot" }
                      : picture === "none"
                        ? { kind: "none" }
                        : upload
                          ? { kind: "upload", image: upload }
                          : { kind: "keep" },
                },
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
  const ready =
    mode === "member" ||
    (name.trim() !== "" && (picture !== "upload" || upload !== null || Boolean(current?.image)));
  const preview = {
    name: name.trim() || "?",
    icon: picture === "robot" ? "robot" : null,
    image: picture === "upload" && !upload ? current?.image : null,
  };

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
            <>
              <TextInput
                label={t("apiTokens.identity.name")}
                placeholder={t("apiTokens.identity.nameHint")}
                maxLength={MAX_TOKEN_NAME_LENGTH}
                value={name}
                onChange={(e) => setName(e.currentTarget.value)}
              />
              <Radio.Group
                label={t("apiTokens.identity.picture")}
                value={picture}
                onChange={(value) => setPicture(value as Picture)}
              >
                <Stack gap={6} mt={6}>
                  <Radio value="none" label={t("apiTokens.identity.pictureNone")} />
                  <Radio value="robot" label={t("apiTokens.identity.pictureRobot")} />
                  <Radio value="upload" label={t("apiTokens.identity.pictureUpload")} />
                </Stack>
              </Radio.Group>
              <Group>
                {upload && picture === "upload" ? (
                  <img
                    src={`data:image/webp;base64,${upload}`}
                    alt={name}
                    width={48}
                    height={48}
                    style={{ borderRadius: "50%" }}
                  />
                ) : (
                  <IdentityAvatar identity={preview} size={48} />
                )}
                {picture === "upload" && (
                  <FileButton
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(file) => file && read.mutate(file)}
                  >
                    {(props) => (
                      <Button {...props} variant="default" loading={read.isPending}>
                        {t("apiTokens.identity.choose")}
                      </Button>
                    )}
                  </FileButton>
                )}
              </Group>
            </>
          )}
          {(save.isError || read.isError) && (
            <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
              {read.isError ? t("apiTokens.identity.tooLarge") : save.error?.message}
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

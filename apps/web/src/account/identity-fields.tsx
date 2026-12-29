/** Name and picture of a token's identity (ADR 0118), for the dialog and the consent page. */
import { MAX_TOKEN_NAME_LENGTH } from "@leeroy/core";
import { Alert, Button, FileButton, Group, Radio, Stack, TextInput } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { IdentityAvatar } from "./identity-avatar.tsx";
import { encodePicture } from "./picture.ts";

type Picture = "none" | "robot" | "upload";

export interface IdentityDraft {
  name: string;
  picture: Picture;
  /** A newly chosen file, ready to send. */
  upload: string | null;
}

export const identityDraft = (
  current: { name: string; icon: string | null; image: string | null } | null,
): IdentityDraft => ({
  name: current?.name ?? "",
  picture: current?.image ? "upload" : current?.icon === "robot" ? "robot" : "none",
  upload: null,
});

export const identityComplete = (draft: IdentityDraft, hasImage = false) =>
  draft.name.trim() !== "" && (draft.picture !== "upload" || draft.upload !== null || hasImage);

export const identityRequest = ({ name, picture, upload }: IdentityDraft) => ({
  name,
  picture:
    picture === "robot"
      ? { kind: "icon" as const, icon: "robot" as const }
      : picture === "none"
        ? { kind: "none" as const }
        : upload
          ? { kind: "upload" as const, image: upload }
          : { kind: "keep" as const },
});

export function IdentityFields({
  value,
  onChange,
  image = null,
}: {
  value: IdentityDraft;
  onChange: (value: IdentityDraft) => void;
  /** The picture uploaded earlier. */
  image?: string | null;
}) {
  const { t } = useTranslation();
  const { name, picture, upload } = value;
  const read = useMutation({
    mutationFn: async (file: File) => onChange({ ...value, upload: await encodePicture(file) }),
  });
  const preview = {
    name: name.trim() || "?",
    icon: picture === "robot" ? "robot" : null,
    image: picture === "upload" ? image : null,
  };

  return (
    <>
      <TextInput
        label={t("apiTokens.identity.name")}
        placeholder={t("apiTokens.identity.nameHint")}
        maxLength={MAX_TOKEN_NAME_LENGTH}
        value={name}
        onChange={(e) => onChange({ ...value, name: e.currentTarget.value })}
      />
      <Radio.Group
        label={t("apiTokens.identity.picture")}
        value={picture}
        onChange={(next) => onChange({ ...value, picture: next as Picture })}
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
      {read.isError && (
        <Alert color="danger" icon={<IconAlertTriangle size={16} />}>
          {t("apiTokens.identity.tooLarge")}
        </Alert>
      )}
    </>
  );
}

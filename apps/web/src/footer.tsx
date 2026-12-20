/**
 * Small footer below the page content (not fixed to the viewport): the app suite, the source
 * code and, for signed-in users only, the running version.
 */
import { REPOSITORY_URL, SUITE_URL } from "@leeroy/core";
import { Anchor, Group, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";

const external = { target: "_blank", rel: "noopener noreferrer" } as const;

/** Release tag URL for a released version (`1.2.3`), `null` for builds like `main@abc1234`. */
function releaseUrl(version: string): string | null {
  const match = /^v?(\d+\.\d+\.\d+\S*)$/.exec(version);
  return match ? `${REPOSITORY_URL}/releases/tag/v${match[1]}` : null;
}

export function Footer({ version }: { version?: string | undefined }) {
  const { t } = useTranslation();
  const release = version ? releaseUrl(version) : null;
  return (
    <Group component="footer" justify="center" gap="xs" py="md" px="xs">
      <Text size="xs" c="dimmed">
        <Anchor size="xs" href={SUITE_URL} c="dimmed" {...external}>
          {t("footer.suite")}
        </Anchor>
      </Text>
      <Text size="xs" c="dimmed">
        <Anchor size="xs" href={REPOSITORY_URL} c="dimmed" {...external}>
          {t("footer.source")}
        </Anchor>
      </Text>
      {version && (
        <Text size="xs" c="dimmed">
          {release ? (
            <Anchor size="xs" href={release} c="dimmed" {...external}>
              {t("footer.version", { version })}
            </Anchor>
          ) : (
            t("footer.version", { version })
          )}
        </Text>
      )}
    </Group>
  );
}

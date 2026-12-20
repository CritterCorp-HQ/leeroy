/** The archive of an area: its archived work items, with restore. */
import {
  Alert,
  Anchor,
  Button,
  Group,
  Loader,
  Paper,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import { IconAlertTriangle, IconArchiveOff, IconArrowLeft } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useFormat } from "../i18n/format.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import {
  AreaIcon,
  ok,
  queryKeys,
  StatusLabel,
  TypeIcon,
  useAccess,
  useArea,
  useWorkItemTypes,
} from "../structure/shared.tsx";
import classes from "./archive-page.module.css";
import { Identifier } from "./identifier.tsx";
import { useArchiveWorkItem } from "./mutations.ts";

export function WorkItemArchivePage({ areaId }: { areaId: string }) {
  const { t } = useTranslation();
  const { dateTime } = useFormat();
  const navigate = useNavigate();
  const workspaceId = useWorkspaceId();
  const { canWrite } = useAccess();
  const area = useArea(areaId);
  const types = useWorkItemTypes();
  const restore = useArchiveWorkItem();
  const items = useQuery({
    queryKey: [...queryKeys.items(workspaceId, areaId), "archived"],
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"].$get({
          param: { workspaceId },
          query: { areaId, archived: "true" },
        }),
        t,
      ),
  });

  if (area.isPending || items.isPending || types.isPending) {
    return (
      <Group justify="center" p="xl">
        <Loader size="sm" />
      </Group>
    );
  }
  if (area.isError)
    return (
      <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
        {t("areas.notFound")}
      </Alert>
    );
  if (items.isError || types.isError)
    return (
      <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
        {t("errors.generic")}
      </Alert>
    );

  const writable = canWrite && area.data.archivedAt === null;
  const open = (workItemId: string) =>
    navigate({
      to: "/workspaces/$workspaceId/work-items/$workItemId",
      params: { workspaceId, workItemId },
    });
  // Most recently archived first.
  const rows = [...items.data].sort((a, b) =>
    (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""),
  );

  return (
    <Stack gap="md">
      <Anchor
        mih={{ base: 40, sm: 0 }}
        component="button"
        type="button"
        size="sm"
        onClick={() =>
          navigate({
            to: "/workspaces/$workspaceId/areas/$areaId",
            params: { workspaceId, areaId },
          })
        }
      >
        <Group gap={4}>
          <IconArrowLeft size={14} />
          {t("areas.workItemArchiveBack")}
        </Group>
      </Anchor>
      <Group gap="sm" wrap="nowrap">
        <AreaIcon area={area.data} size={26} />
        <Title order={2} lineClamp={2}>
          {t("areas.workItemArchiveTitle")} · {area.data.name}
        </Title>
      </Group>
      <Text size="sm" c="dimmed">
        {t("areas.workItemArchiveBody")}
      </Text>
      {rows.length === 0 ? (
        <Text c="dimmed">{t("areas.workItemArchiveEmpty")}</Text>
      ) : (
        <Paper withBorder radius="md">
          <Table
            className={classes.archive}
            styles={{ table: { fontVariantNumeric: "normal" } }}
            verticalSpacing={5}
          >
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t("workItems.identifier")}</Table.Th>
                <Table.Th>{t("workItems.title")}</Table.Th>
                <Table.Th>{t("workItems.status")}</Table.Th>
                <Table.Th>{t("areas.archivedAt")}</Table.Th>
                {writable && <Table.Th />}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((item) => {
                const type = types.data.find((x) => x.id === item.typeId);
                const status = type?.statuses.find((s) => s.id === item.statusId);
                return (
                  <Table.Tr key={item.id}>
                    <Table.Td style={{ whiteSpace: "nowrap" }}>
                      <Group gap="xs" wrap="nowrap">
                        {type && <TypeIcon type={type} />}
                        <Text size="xs" c="dimmed">
                          <Identifier value={item.identifier} />
                        </Text>
                      </Group>
                    </Table.Td>
                    <Table.Td>
                      <Anchor
                        component="button"
                        type="button"
                        size="sm"
                        ta="left"
                        onClick={() => open(item.id)}
                      >
                        {item.title}
                      </Anchor>
                    </Table.Td>
                    <Table.Td>{status && <StatusLabel status={status} />}</Table.Td>
                    <Table.Td style={{ whiteSpace: "nowrap" }}>
                      <Text size="sm" style={{ fontVariantNumeric: "tabular-nums" }}>
                        {item.archivedAt ? dateTime(item.archivedAt) : "–"}
                      </Text>
                    </Table.Td>
                    {writable && (
                      <Table.Td>
                        <Button
                          classNames={{ label: classes.restoreLabel, section: classes.restoreIcon }}
                          aria-label={t("workItems.restore")}
                          size="compact-sm"
                          variant="default"
                          leftSection={<IconArchiveOff size={14} />}
                          loading={restore.isPending && restore.variables?.id === item.id}
                          onClick={() => restore.mutate({ id: item.id, archive: false })}
                        >
                          {t("workItems.restore")}
                        </Button>
                      </Table.Td>
                    )}
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Paper>
      )}
    </Stack>
  );
}

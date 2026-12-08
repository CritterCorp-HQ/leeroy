/** "Add existing": search work items of the workspace by title or identifier and put them in. */
import { Button, Group, Loader, Modal, Paper, Stack, Text, TextInput } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { IconSearch } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { ok, TypeIcon, useWorkItemTypes } from "../structure/shared.tsx";
import { useUpdateWorkItem } from "../work-items/mutations.ts";
import { type Project, useProjects } from "./shared.tsx";

export function AddExistingModal({
  project,
  opened,
  onClose,
}: {
  project: Pick<Project, "id" | "name">;
  opened: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size="lg"
      keepMounted={false}
      title={<Text fw={600}>{t("projects.addExistingTitle", { name: project.name })}</Text>}
    >
      <Search project={project} />
    </Modal>
  );
}

function Search({ project }: { project: Pick<Project, "id" | "name"> }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const types = useWorkItemTypes();
  const projects = useProjects(false);
  const update = useUpdateWorkItem();
  const [term, setTerm] = useState("");
  const [debounced] = useDebouncedValue(term.trim(), 250);
  const hits = useQuery({
    queryKey: ["workspaces", workspaceId, "work-items", "search", debounced],
    enabled: debounced !== "",
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"].$get({
          param: { workspaceId },
          query: { q: debounced },
        }),
        t,
      ),
  });
  const typeById = new Map((types.data ?? []).map((x) => [x.id, x]));
  const projectName = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? "…";

  return (
    <Stack gap="md">
      <TextInput
        data-autofocus
        leftSection={<IconSearch size={16} />}
        placeholder={t("projects.searchPlaceholder")}
        aria-label={t("projects.searchPlaceholder")}
        value={term}
        onChange={(e) => setTerm(e.currentTarget.value)}
        rightSection={hits.isFetching ? <Loader size={14} /> : undefined}
      />
      {debounced === "" && (
        <Text size="sm" c="dimmed">
          {t("projects.searchHint")}
        </Text>
      )}
      {debounced !== "" && hits.data?.length === 0 && (
        <Text size="sm" c="dimmed">
          {t("projects.searchNone")}
        </Text>
      )}
      {hits.data && hits.data.length > 0 && (
        <Paper withBorder radius="md">
          {hits.data.map((item, index) => {
            const type = typeById.get(item.typeId);
            const inThis = item.projectId === project.id;
            return (
              <Group
                key={item.id}
                gap="sm"
                wrap="nowrap"
                px="sm"
                py={8}
                style={{
                  borderTop:
                    index === 0 ? undefined : "1px solid var(--mantine-color-default-border)",
                }}
              >
                {type && <TypeIcon type={type} />}
                <Text size="xs" c="dimmed" w={64} style={{ flexShrink: 0 }}>
                  {item.identifier}
                </Text>
                <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
                  <Text size="sm" truncate>
                    {item.title}
                  </Text>
                  {item.projectId && !inThis && (
                    <Text size="xs" c="dimmed" truncate>
                      {t("projects.inOtherProject", { name: projectName(item.projectId) })}
                    </Text>
                  )}
                </Stack>
                {inThis ? (
                  <Text size="xs" c="dimmed">
                    {t("projects.inThisProject")}
                  </Text>
                ) : (
                  <Button
                    size="compact-sm"
                    variant="default"
                    loading={update.isPending && update.variables?.id === item.id}
                    onClick={() => update.mutate({ id: item.id, patch: { projectId: project.id } })}
                  >
                    {t("projects.add")}
                  </Button>
                )}
              </Group>
            );
          })}
        </Paper>
      )}
    </Stack>
  );
}

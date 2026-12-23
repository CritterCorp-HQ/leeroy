/**
 * "Add existing": search work items by title or identifier and put them in a project (from the
 * whole workspace) or a milestone (from its area or sub-area).
 */
import { Button, Group, Loader, Modal, Paper, Stack, Text, TextInput } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { IconSearch } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useMilestones } from "../milestones/shared.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { ok, TypeIcon, useWorkItemTypes } from "../structure/shared.tsx";
import { useUpdateWorkItem } from "../work-items/mutations.ts";
import { useProjects } from "./shared.tsx";

export type AddTarget =
  | { kind: "project"; id: string; name: string }
  | { kind: "milestone"; id: string; name: string; areaId: string; subAreaId: string | null };

export function AddExistingModal({
  target,
  opened,
  onClose,
}: {
  target: AddTarget;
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
      title={<Text fw={600}>{t("projects.addExistingTitle", { name: target.name })}</Text>}
    >
      <Search target={target} />
    </Modal>
  );
}

function Search({ target }: { target: AddTarget }) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const types = useWorkItemTypes();
  const projects = useProjects(false);
  const milestones = useMilestones();
  const update = useUpdateWorkItem();
  const [term, setTerm] = useState("");
  const [debounced] = useDebouncedValue(term.trim(), 250);
  const hits = useQuery({
    queryKey: [
      "workspaces",
      workspaceId,
      "work-items",
      "search",
      debounced,
      target.kind === "milestone" ? target.id : null,
    ],
    enabled: debounced !== "",
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"].$get({
          param: { workspaceId },
          query: {
            q: debounced,
            // A milestone only takes work items of its area (and sub-area).
            ...(target.kind === "milestone" && { areaId: target.areaId }),
            ...(target.kind === "milestone" && target.subAreaId && { subAreaId: target.subAreaId }),
          },
        }),
        t,
      ),
  });
  const typeById = new Map((types.data ?? []).map((x) => [x.id, x]));
  const field = target.kind === "project" ? "projectId" : "milestoneId";
  const nameOf = (id: string) =>
    (target.kind === "project" ? projects.data : milestones.data)?.find((x) => x.id === id)?.name ??
    "…";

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
            const current = item[field];
            const inThis = current === target.id;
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
                  {current && !inThis && (
                    <Text size="xs" c="dimmed" truncate>
                      {t("projects.inOtherProject", { name: nameOf(current) })}
                    </Text>
                  )}
                </Stack>
                {inThis ? (
                  <Text size="xs" c="dimmed">
                    {target.kind === "project"
                      ? t("projects.inThisProject")
                      : t("milestones.inThisMilestone")}
                  </Text>
                ) : (
                  <Button
                    size="compact-sm"
                    variant="default"
                    loading={update.isPending && update.variables?.id === item.id}
                    onClick={() => update.mutate({ id: item.id, patch: { [field]: target.id } })}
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

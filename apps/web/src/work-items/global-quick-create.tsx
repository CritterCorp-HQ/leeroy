/** "Q" or the plus button in the header: quick create on every page of a workspace. */
import { ActionIcon, Modal, Text, Tooltip } from "@mantine/core";
import { useDisclosure, useHotkeys } from "@mantine/hooks";
import { IconPlus } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useMilestones } from "../milestones/shared.tsx";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { ok, queryKeys, useAccess } from "../structure/shared.tsx";
import { QuickCreateInput, useQuickDialog } from "./quick-create.tsx";

export function GlobalQuickCreate() {
  const { canWrite } = useAccess();
  return canWrite ? <Writer /> : null;
}

function Writer() {
  const { t } = useTranslation();
  const [opened, modal] = useDisclosure(false);
  const { openDialog, dialog } = useQuickDialog();
  // Not over another dialog; typing in fields is ignored by the hook itself.
  useHotkeys([["q", () => !document.querySelector(".mantine-Modal-content") && modal.open()]]);

  return (
    <>
      <Tooltip label={t("quickCreate.button")}>
        <ActionIcon size="lg" aria-label={t("quickCreate.button")} onClick={modal.open}>
          <IconPlus size={20} />
        </ActionIcon>
      </Tooltip>
      <Modal
        opened={opened}
        onClose={modal.close}
        size="lg"
        keepMounted={false}
        title={<Text fw={600}>{t("quickCreate.title")}</Text>}
      >
        <Content
          onOpenDialog={(initial) => {
            modal.close();
            openDialog(initial);
          }}
        />
      </Modal>
      {dialog}
    </>
  );
}

function Content({
  onOpenDialog,
}: {
  onOpenDialog: ReturnType<typeof useQuickDialog>["openDialog"];
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const { areaId, subAreaId, projectId, milestoneId, workItemId } = useParams({
    strict: false,
  }) as {
    milestoneId?: string;
    areaId?: string;
    subAreaId?: string;
    projectId?: string;
    workItemId?: string;
  };
  // On a work item the input belongs to its area.
  const item = useQuery({
    queryKey: queryKeys.item(workspaceId, workItemId ?? ""),
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"][":workItemId"].$get({
          param: { workspaceId, workItemId: workItemId ?? "" },
        }),
        t,
      ),
    enabled: workItemId !== undefined,
  });

  const milestones = useMilestones();
  const milestone = milestones.data?.find((m) => m.id === milestoneId);

  return (
    <QuickCreateInput
      global
      loading={item.isLoading || (milestoneId !== undefined && milestones.isPending)}
      place={{
        areaId: areaId ?? milestone?.areaId ?? item.data?.areaId,
        subAreaId: subAreaId ?? milestone?.subAreaId ?? undefined,
        projectId,
        milestoneId,
      }}
      onOpenDialog={onOpenDialog}
    />
  );
}

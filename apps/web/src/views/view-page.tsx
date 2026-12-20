/**
 * All work items of the workspace, or a saved view: filter, display options, then a list or a
 * board. Changes to filter and display live in the URL until they are saved into the view.
 */
import {
  filterCount,
  normalizeViewName,
  type ViewDisplay,
  type WorkItemFilter,
} from "@leeroy/core";
import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Loader,
  Menu,
  Modal,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { useDebouncedCallback } from "@mantine/hooks";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconDeviceFloppy,
  IconDots,
  IconFilter,
  IconPencil,
  IconRestore,
  IconSearch,
  IconTrash,
} from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormat } from "../i18n/format.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { useAccess, type WorkItem } from "../structure/shared.tsx";
import controls from "../theme.module.css";
import { quietBorder } from "../theme.ts";
import { useUpdateWorkItem } from "../work-items/mutations.ts";
import { DisplayMenu, LayoutSwitch } from "./display.tsx";
import { FilterChips, FilterDrawer, setFilterKey } from "./filters.tsx";
import { buildGroups } from "./groups.tsx";
import {
  effectiveState,
  type SavedView,
  useDeleteView,
  useFilteredItems,
  useReferenceData,
  useSaveView,
  useViews,
  type ViewSearch,
  viewKeys,
} from "./shared.ts";
import { ViewBoard } from "./view-board.tsx";
import { ViewList } from "./view-list.tsx";
import classes from "./view-page.module.css";

export function ViewPage({
  viewId,
  search,
  onSearch,
}: {
  /** A saved view; without one, all work items of the workspace. */
  viewId?: string | undefined;
  search: ViewSearch;
  onSearch: (search: ViewSearch) => void;
}) {
  const { t } = useTranslation();
  const views = useViews();
  if (!viewId) return <ViewContent search={search} onSearch={onSearch} />;
  if (views.isPending) {
    return (
      <Group justify="center" p="xl">
        <Loader size="sm" />
      </Group>
    );
  }
  const view = views.data?.find((v) => v.id === viewId);
  if (!view)
    return (
      <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
        {t("views.notFound")}
      </Alert>
    );
  return <ViewContent key={view.id} view={view} search={search} onSearch={onSearch} />;
}

function ViewContent({
  view,
  search,
  onSearch,
}: {
  view?: SavedView;
  search: ViewSearch;
  onSearch: (search: ViewSearch) => void;
}) {
  const { t } = useTranslation();
  const { locale } = useFormat();
  const navigate = useNavigate();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const { canWrite } = useAccess();
  const data = useReferenceData();
  const { filter, display, changed } = effectiveState(search, view);
  const items = useFilteredItems(filter);
  const update = useUpdateWorkItem();
  const save = useSaveView();
  const remove = useDeleteView();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [naming, setNaming] = useState<"new" | "rename" | null>(null);
  const [deleting, setDeleting] = useState(false);

  const setFilter = (next: WorkItemFilter) => onSearch({ ...search, filter: next, display });
  const setDisplay = (next: ViewDisplay) => onSearch({ ...search, filter, display: next });

  // The search box writes `filter.text` once typing pauses, and follows it when a chip clears it.
  const [text, setText] = useState(filter.text ?? "");
  const [shownText, setShownText] = useState(filter.text);
  if (shownText !== filter.text) {
    setShownText(filter.text);
    setText(filter.text ?? "");
  }
  const applyText = useDebouncedCallback((value: string) => {
    const next = value.trim() || undefined;
    if (next !== filter.text) setFilter(setFilterKey(filter, "text", next));
  }, 300);

  const groups = useMemo(
    () =>
      data.ready && items.data ? buildGroups(items.data, display, filter, data, t, locale) : [],
    [items.data, display, filter, data, t, locale],
  );

  const openItem = (item: WorkItem) =>
    navigate({
      to: "/workspaces/$workspaceId/work-items/$workItemId",
      params: { workspaceId, workItemId: item.id },
      state: { peek: { view: { ...(view && { viewId: view.id }), search } } },
    });

  const moveItem = (item: WorkItem, patch: Record<string, unknown>) => {
    // Shown in the new column at once; the refetch afterwards has the last word.
    queryClient.setQueryData<WorkItem[]>(viewKeys.items(workspaceId, filter), (old) =>
      old?.map((x) => (x.id === item.id ? { ...x, ...patch } : x)),
    );
    update.mutate({ id: item.id, patch });
  };

  const saveChanges = () =>
    view && save.mutate({ id: view.id, filter, display }, { onSuccess: () => onSearch({}) });

  const count = filterCount(filter);

  return (
    <Stack gap="md">
      <Group className={classes.heading} justify="space-between" wrap="wrap" align="flex-start">
        <Group gap="xs" wrap="nowrap" style={{ minWidth: 0, flex: "1 1 240px" }}>
          <Title order={2} lineClamp={2}>
            {view ? view.name : t("views.allTitle")}
          </Title>
          {view && canWrite && (
            <Menu position="bottom-end" withinPortal>
              <Menu.Target>
                <ActionIcon variant="subtle" aria-label={t("views.actions")}>
                  <IconDots size={18} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  leftSection={<IconPencil size={14} />}
                  onClick={() => setNaming("rename")}
                >
                  {t("views.rename")}
                </Menu.Item>
                <Menu.Item leftSection={<IconTrash size={14} />} onClick={() => setDeleting(true)}>
                  {t("views.delete")}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          )}
        </Group>
        <Group gap="xs">
          {view && changed && (
            <Button
              variant="subtle"
              size="sm"
              leftSection={<IconRestore size={14} />}
              onClick={() => onSearch({})}
            >
              {t("views.reset")}
            </Button>
          )}
          {canWrite && view && changed && (
            <Button.Group>
              <Button
                size="sm"
                leftSection={<IconDeviceFloppy size={14} />}
                loading={save.isPending}
                onClick={saveChanges}
              >
                {t("views.save")}
              </Button>
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <Button size="sm" px={6} aria-label={t("views.moreSave")}>
                    <IconChevronDown size={14} />
                  </Button>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={() => setNaming("new")}>{t("views.saveAsNew")}</Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </Button.Group>
          )}
          {canWrite && !view && (
            <Button
              size="sm"
              variant="default"
              leftSection={<IconDeviceFloppy size={14} />}
              onClick={() => setNaming("new")}
            >
              {t("views.saveAsView")}
            </Button>
          )}
        </Group>
      </Group>

      <Group className={classes.tools} gap="xs" wrap="wrap">
        <TextInput
          variant="quiet"
          size="xs"
          leftSection={<IconSearch size={14} />}
          placeholder={t("views.searchPlaceholder")}
          aria-label={t("views.text")}
          value={text}
          maxLength={200}
          onChange={(e) => {
            setText(e.currentTarget.value);
            applyText(e.currentTarget.value);
          }}
          style={{ flex: "1 1 180px", maxWidth: 320 }}
        />
        <Button
          size="xs"
          variant="default"
          className={controls.quiet}
          style={{ border: quietBorder }}
          leftSection={<IconFilter size={14} />}
          rightSection={
            count > 0 ? (
              <span style={{ fontVariantNumeric: "tabular-nums" }}>{count}</span>
            ) : undefined
          }
          onClick={() => setFiltersOpen(true)}
        >
          {t("views.filter")}
        </Button>
        <LayoutSwitch
          value={display.layout}
          onChange={(layout) =>
            setDisplay({
              ...display,
              layout,
              ...(layout === "board" && display.groupBy === "none" && { groupBy: "status_group" }),
              ...(layout === "board" && display.subItems === "nested" && { subItems: "flat" }),
            })
          }
        />
        <DisplayMenu display={display} onChange={setDisplay} />
        {items.isPlaceholderData && items.isFetching && <Loader size="xs" />}
      </Group>

      <FilterChips filter={filter} onChange={setFilter} data={data} />

      {items.isLoadingError ? (
        <Alert color="danger" icon={<IconAlertTriangle size={14} />}>
          {t("errors.generic")}
        </Alert>
      ) : !data.ready || items.isPending ? (
        <Group justify="center" p="xl">
          <Loader size="sm" />
        </Group>
      ) : items.data.length === 0 && !display.showEmptyGroups ? (
        <Text c="dimmed" ta="center" py="xl">
          {t("views.noMatches")}
        </Text>
      ) : display.layout === "board" ? (
        <ViewBoard
          groups={groups}
          data={data}
          canWrite={canWrite}
          onOpen={openItem}
          onMove={moveItem}
        />
      ) : (
        <ViewList groups={groups} data={data} canWrite={canWrite} onOpen={openItem} />
      )}

      <FilterDrawer
        opened={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        filter={filter}
        onChange={setFilter}
        data={data}
      />
      {naming && (
        <ViewNameModal
          title={naming === "rename" ? t("views.rename") : t("views.saveAsView")}
          initial={naming === "rename" ? (view?.name ?? "") : ""}
          pending={save.isPending}
          error={save.error?.message}
          onClose={() => {
            setNaming(null);
            save.reset();
          }}
          onSubmit={(name) =>
            naming === "rename" && view
              ? save.mutate(
                  { id: view.id, name },
                  {
                    onSuccess: () => {
                      setNaming(null);
                    },
                  },
                )
              : save.mutate(
                  { name, filter, display },
                  {
                    onSuccess: (created) => {
                      setNaming(null);
                      navigate({
                        to: "/workspaces/$workspaceId/views/$viewId",
                        params: { workspaceId, viewId: created.id },
                        search: {},
                      });
                    },
                  },
                )
          }
        />
      )}
      {view && (
        <Modal
          opened={deleting}
          onClose={() => setDeleting(false)}
          title={<Text fw={600}>{t("views.deleteTitle", { name: view.name })}</Text>}
        >
          <Stack gap="md">
            <Text size="sm">{t("views.deleteBody")}</Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setDeleting(false)}>
                {t("common.cancel")}
              </Button>
              <Button
                color="danger"
                loading={remove.isPending}
                onClick={() =>
                  remove.mutate(view.id, {
                    onSuccess: () =>
                      navigate({
                        to: "/workspaces/$workspaceId/work-items",
                        params: { workspaceId },
                        search: {},
                      }),
                  })
                }
              >
                {t("common.delete")}
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
    </Stack>
  );
}

/** Name a new view or rename one. */
export function ViewNameModal({
  title,
  initial,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  title: string;
  initial: string;
  pending: boolean;
  error?: string | undefined;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial);
  const normalized = normalizeViewName(name);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (normalized) onSubmit(normalized);
  };
  return (
    <Modal opened onClose={onClose} title={<Text fw={600}>{title}</Text>}>
      <form onSubmit={submit}>
        <Stack gap="md">
          <TextInput
            data-autofocus
            label={t("views.name")}
            placeholder={t("views.namePlaceholder")}
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.currentTarget.value)}
            error={error}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={!normalized} loading={pending}>
              {t("common.save")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

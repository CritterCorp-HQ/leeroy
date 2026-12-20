/** The "Areas" section of the navigation: areas and their sub-areas in the member's own order. */

import { DragDropContext, Draggable, Droppable, type DropResult } from "@hello-pangea/dnd";
import { ActionIcon, Box, Button, Group, NavLink, Text, UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconChevronRight, IconPlus } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { AreaDialog } from "./area-dialogs.tsx";
import { type Area, AreaIcon, okEmpty, queryKeys, useAccess, useAreas } from "./shared.tsx";

function reorder<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(to, 0, moved);
  return next;
}

export function AreaNav({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { canWrite } = useAccess();
  const areas = useAreas();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [creating, setCreating] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const base = `/workspaces/${workspaceId}/areas`;

  const saveOrder = useMutation({
    mutationFn: async (input: { areaId?: string; ids: string[] }) =>
      okEmpty(
        input.areaId
          ? await api.workspaces[":workspaceId"].areas[":areaId"]["sub-area-order"].$put({
              param: { workspaceId, areaId: input.areaId },
              json: { ids: input.ids },
            })
          : await api.workspaces[":workspaceId"]["area-order"].$put({
              param: { workspaceId },
              json: { ids: input.ids },
            }),
        t,
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.areas(workspaceId) }),
  });

  /** Shows the new order at once, then stores it. */
  const reorderAreas = (result: DropResult) => {
    const { source, destination, type } = result;
    if (
      !destination ||
      (destination.index === source.index && destination.droppableId === source.droppableId)
    )
      return;
    const key = queryKeys.areas(workspaceId);
    const current = queryClient.getQueryData<Area[]>(key);
    if (!current) return;
    if (type === "area") {
      const next = reorder(current, source.index, destination.index);
      queryClient.setQueryData(key, next);
      saveOrder.mutate({ ids: next.map((a) => a.id) });
      return;
    }
    const areaId = type.replace("sub:", "");
    const area = current.find((a) => a.id === areaId);
    if (!area) return;
    // Archived sub-areas aren't in the navigation; they keep their place behind the others.
    const visible = area.subAreas.filter((s) => !s.archivedAt);
    const hidden = area.subAreas.filter((s) => s.archivedAt);
    const moved = reorder(visible, source.index, destination.index);
    const subAreas = [...moved, ...hidden];
    queryClient.setQueryData(
      key,
      current.map((a) => (a.id === areaId ? { ...a, subAreas } : a)),
    );
    saveOrder.mutate({ areaId, ids: subAreas.map((s) => s.id) });
  };

  const active = (path: string) => pathname === path || pathname.startsWith(`${path}/`);

  return (
    <Box>
      <Group justify="space-between" px="sm" mb={2}>
        <Text size="xs" fw={700} c="gray.8" tt="uppercase">
          {t("workspace.areas")}
        </Text>
        {canWrite && (
          <ActionIcon
            variant="subtle"
            size="sm"
            aria-label={t("areas.new")}
            onClick={() => setCreating(true)}
          >
            <IconPlus size={14} />
          </ActionIcon>
        )}
      </Group>
      {areas.data?.length === 0 && (
        <Box px="sm" py={4}>
          {canWrite ? (
            <Button
              variant="light"
              size="compact-sm"
              leftSection={<IconPlus size={14} />}
              onClick={() => setCreating(true)}
            >
              {t("areas.createFirst")}
            </Button>
          ) : (
            <Text size="sm" c="dimmed">
              {t("areas.empty")}
            </Text>
          )}
        </Box>
      )}
      <DragDropContext onDragEnd={reorderAreas}>
        <Droppable droppableId="areas" type="area">
          {(provided) => (
            <div ref={provided.innerRef} {...provided.droppableProps}>
              {areas.data?.map((area, index) => {
                const path = `${base}/${area.id}`;
                const subAreas = area.subAreas.filter((s) => !s.archivedAt);
                const open = !(collapsed[area.id] ?? !active(path));
                return (
                  <Draggable key={area.id} draggableId={area.id} index={index}>
                    {(drag, snapshot) => (
                      <div
                        ref={drag.innerRef}
                        {...drag.draggableProps}
                        style={{
                          ...drag.draggableProps.style,
                          background: snapshot.isDragging ? "var(--mantine-color-body)" : undefined,
                          borderRadius: "var(--mantine-radius-sm)",
                        }}
                      >
                        <div {...drag.dragHandleProps}>
                          <NavLink
                            renderRoot={(props) => (
                              <Link
                                activeOptions={{ exact: true }}
                                to="/workspaces/$workspaceId/areas/$areaId"
                                params={{ workspaceId, areaId: area.id }}
                                {...props}
                              />
                            )}
                            label={area.name}
                            leftSection={<AreaIcon area={area} />}
                            active={pathname === path}
                            style={{ borderRadius: "var(--mantine-radius-sm)" }}
                            rightSection={
                              subAreas.length > 0 ? (
                                <UnstyledButton
                                  aria-label={open ? t("areas.collapse") : t("areas.expand")}
                                  aria-expanded={open}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setCollapsed((c) => ({ ...c, [area.id]: open }));
                                  }}
                                >
                                  {open ? (
                                    <IconChevronDown size={14} />
                                  ) : (
                                    <IconChevronRight size={14} />
                                  )}
                                </UnstyledButton>
                              ) : undefined
                            }
                          />
                        </div>
                        {open && subAreas.length > 0 && (
                          <Droppable droppableId={`sub-${area.id}`} type={`sub:${area.id}`}>
                            {(subProvided) => (
                              <div
                                ref={subProvided.innerRef}
                                {...subProvided.droppableProps}
                                style={{ paddingLeft: 20 }}
                              >
                                {subAreas.map((sub, subIndex) => {
                                  const subPath = `${path}/sub-areas/${sub.id}`;
                                  return (
                                    <Draggable key={sub.id} draggableId={sub.id} index={subIndex}>
                                      {(subDrag) => (
                                        <div
                                          ref={subDrag.innerRef}
                                          {...subDrag.draggableProps}
                                          {...subDrag.dragHandleProps}
                                        >
                                          <NavLink
                                            renderRoot={(props) => (
                                              <Link
                                                to="/workspaces/$workspaceId/areas/$areaId/sub-areas/$subAreaId"
                                                params={{
                                                  workspaceId,
                                                  areaId: area.id,
                                                  subAreaId: sub.id,
                                                }}
                                                {...props}
                                              />
                                            )}
                                            label={sub.name}
                                            active={pathname === subPath}
                                            style={{ borderRadius: "var(--mantine-radius-sm)" }}
                                          />
                                        </div>
                                      )}
                                    </Draggable>
                                  );
                                })}
                                {subProvided.placeholder}
                              </div>
                            )}
                          </Droppable>
                        )}
                      </div>
                    )}
                  </Draggable>
                );
              })}
              {provided.placeholder}
            </div>
          )}
        </Droppable>
      </DragDropContext>
      {creating && (
        <AreaDialog
          opened
          onClose={() => setCreating(false)}
          onSaved={(area) =>
            navigate({
              to: "/workspaces/$workspaceId/areas/$areaId",
              params: { workspaceId, areaId: area.id },
            })
          }
        />
      )}
    </Box>
  );
}

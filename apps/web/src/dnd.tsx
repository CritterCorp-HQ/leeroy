/**
 * Shared drag-and-drop pieces (dnd-kit, ADR 0008), taken over from Budget Budget: sensors,
 * localized screen-reader texts and the drag handle. Dragging only starts at the handle, so
 * scrolling a list or board by touch never drags.
 */
import {
  type Announcements,
  KeyboardSensor,
  PointerSensor,
  type ScreenReaderInstructions,
  type UniqueIdentifier,
  type useDraggable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { ActionIcon } from "@mantine/core";
import { IconGripVertical } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";

/** Pointer (mouse, touch, pen) after a few pixels of movement, plus keyboard. */
export function useDragSensors() {
  return useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );
}

export interface Placement {
  name: string;
  /** Where it is (would be) dropped: a column, a group. */
  target: string;
}

/** Screen-reader instructions and announcements in the UI language. */
export function useDragAccessibility(
  describe: (active: UniqueIdentifier, over: UniqueIdentifier | null) => Placement | null,
) {
  const { t } = useTranslation();
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const d = describe(active.id, null);
      return d ? t("dnd.picked", { name: d.name }) : undefined;
    },
    onDragOver: ({ active, over }) => {
      const d = over ? describe(active.id, over.id) : null;
      return d ? t("dnd.over", { ...d }) : undefined;
    },
    onDragEnd: ({ active, over }) => {
      const d = over ? describe(active.id, over.id) : null;
      return d ? t("dnd.dropped", { ...d }) : undefined;
    },
    onDragCancel: ({ active }) => {
      const d = describe(active.id, null);
      return d ? t("dnd.cancelled", { name: d.name }) : undefined;
    },
  };
  const screenReaderInstructions: ScreenReaderInstructions = { draggable: t("dnd.instructions") };
  return { announcements, screenReaderInstructions };
}

type Handle = Pick<
  ReturnType<typeof useDraggable>,
  "attributes" | "listeners" | "setActivatorNodeRef"
>;

/** The grip that starts a drag. */
export function DragHandle({ handle, label }: { handle: Handle; label: string }) {
  return (
    <ActionIcon
      ref={handle.setActivatorNodeRef}
      variant="subtle"
      color="gray"
      size={28}
      aria-label={label}
      {...handle.attributes}
      {...handle.listeners}
      onClick={(e) => e.stopPropagation()}
      // `touch-action: none` makes touch drags start here instead of scrolling the page.
      style={{ touchAction: "none", cursor: "grab", flexShrink: 0 }}
    >
      <IconGripVertical size={16} />
    </ActionIcon>
  );
}

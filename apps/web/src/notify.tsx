import { notifications } from "@mantine/notifications";
import { IconAlertTriangle, IconCheck, IconCircleX } from "@tabler/icons-react";
import type { ReactNode } from "react";

const icons = { success: IconCheck, warning: IconAlertTriangle, danger: IconCircleX };

export function notify({ color, message }: { color: keyof typeof icons; message: ReactNode }) {
  const Icon = icons[color];
  return notifications.show({ color, message, icon: <Icon size={18} /> });
}

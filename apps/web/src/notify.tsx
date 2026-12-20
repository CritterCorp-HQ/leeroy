import { notifications } from "@mantine/notifications";
import { IconAlertTriangle, IconCheck, IconCircleX } from "@tabler/icons-react";

const icons = { success: IconCheck, warning: IconAlertTriangle, danger: IconCircleX };

export function notify({ color, message }: { color: keyof typeof icons; message: string }) {
  const Icon = icons[color];
  return notifications.show({ color, message, icon: <Icon size={18} /> });
}

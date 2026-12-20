import { createEffect, onCleanup } from "solid-js";
import { ActionIcon, Box, Text } from "@/ui";
import { Icon, IconX } from "../common/Icons";
import * as palette from "@/ui/palette";
import type { Notification } from "../../state/store/notificationsSlice";

type NotificationItemProps = {
  notification: Notification;
  onDismiss: (id: string) => void;
};

export const typeConfig = {
  success: {
    icon: "check",
    color: palette.POSITIVE,
    borderColor: palette.POSITIVE,
  },
  error: {
    icon: "x",
    color: palette.NEGATIVE,
    borderColor: palette.NEGATIVE,
  },
  warning: {
    icon: "alert-triangle",
    color: palette.WARNING,
    borderColor: palette.WARNING,
  },
  info: {
    icon: "info-circle",
    color: palette.INFO,
    borderColor: palette.INFO,
  },
};

export function NotificationItem(props: NotificationItemProps) {
  const config = () => typeConfig[props.notification.type];

  createEffect(() => {
    const duration = props.notification.duration;
    if (duration && duration > 0) {
      const id = props.notification.id;
      const timer = setTimeout(() => {
        props.onDismiss(id);
      }, duration);
      onCleanup(() => clearTimeout(timer));
    }
  });

  return (
    <Box
      role="alert"
      aria-live="polite"
      aria-atomic="true"
      data-testid={`notification-${props.notification.type}`}
      data-notification-id={props.notification.id}
      className="flex items-start gap-2 rounded-sm bg-fin-surface px-3 py-2"
      style={{
        "border-left": `2px solid ${config().borderColor}`,
        "font-variant-numeric": "tabular-nums",
      }}
    >
      <Box
        aria-hidden="true"
        className="inline-flex shrink-0 items-center pt-0.5"
        style={{ color: config().color }}
      >
        <Icon name={config().icon} size={12} />
      </Box>
      <Text size="sm" data-testid="notification-message" style={{ flex: 1, "min-width": "0px" }}>
        {props.notification.message}
      </Text>
      <ActionIcon size="sm" onClick={() => props.onDismiss(props.notification.id)} aria-label="Dismiss notification" data-testid="notification-dismiss-btn" variant="transparent">
        <IconX size={12} />
      </ActionIcon>
    </Box>
  );
}

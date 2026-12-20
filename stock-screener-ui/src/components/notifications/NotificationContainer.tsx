import { For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { Box } from "@/ui";
import { useAppSelector } from "../../state/store/hooks";
import { removeNotification } from "../../state/store/notificationsSlice";
import { NotificationItem } from "./Notification";

export function NotificationContainer() {
  // An accessor: the store is read live, so a notification added later renders.
  const notifications = useAppSelector((state) => state.notifications.items);

  const handleDismiss = (id: string) => {
    removeNotification(id);
  };

  // The shell (#app-shell) is a paint-containment and overflow clip, so a
  // fixed child would be clipped and its z-index trapped in the shell's
  // stacking context. Portal to <body>: Solid keeps the owner/context across
  // the portal, so the store accessor and UI theme still resolve.
  return (
    <Portal>
      <Show when={notifications().length > 0}>
        <Box
          role="region"
          aria-label="Notifications"
          id="notification-container"
          data-testid="notification-container"
          className="fixed z-[10000] flex flex-col-reverse gap-2 overflow-y-auto pointer-events-auto"
          style={{
            bottom: "84px",
            right: "16px",
            width: "min(360px, calc(100vw - 32px))",
            "max-height": "calc(100vh - 180px)",
          }}
        >
          <For each={notifications()}>
            {(notification) => (
              <NotificationItem
                notification={notification}
                onDismiss={handleDismiss}
              />
            )}
          </For>
        </Box>
      </Show>
    </Portal>
  );
}

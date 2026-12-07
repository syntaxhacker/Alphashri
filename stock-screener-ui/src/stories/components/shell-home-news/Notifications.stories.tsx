import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Box, Stack } from "@/ui";
import { NotificationItem } from "@/components/notifications/Notification";
import { NotificationContainer } from "@/components/notifications/NotificationContainer";
import {
  MarketAlertCard,
  MarketAlertLog,
  MarketAlertRow,
  MarketAlertStack,
} from "@/components/notifications/MarketAlertCard";
import { setNotificationsStore } from "@/state/store/notificationsSlice";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import {
  BREAKOUT_ALERT,
  OI_BURST_ALERT,
  PRICE_SPIKE_ALERT,
  STORY_ALERTS,
  STORY_NOTIFICATIONS,
  SYSTEM_ALERT,
  noop,
} from "./fixtures";

const meta: Meta = {
  title: "ShellHomeNews/Notifications/Alerts",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Notification surfaces from src/components/notifications: NotificationItem (the four " +
          "toast types), NotificationContainer (the fixed bottom-right region over the real " +
          "notifications slice store, seeded with frozen items for this lane), and the terminal " +
          "market-alert family — MarketAlertCard in comfortable/compact density, MarketAlertRow, " +
          "the capped MarketAlertStack and the keyboard-driven MarketAlertLog. Alert timestamps " +
          "are fixed instants rendered in IST, so the times never drift. Dismiss/open callbacks " +
          "here are story-local no-ops (the container dismisses through the real store); the " +
          "fetch-driven NotificationsPanel modal is excluded — see ShellHomeNews/Coverage Notes.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const NotificationItemTones: Story = {
  name: "NotificationItem — four tones",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="NotificationItem"
          detail="Left rail and glyph carry the tone; fixtures carry no auto-dismiss duration"
          meta="success / error / warning / info"
          testId="story-notification-item-frame"
        >
          <Specimen label="All types" detail="Dismiss buttons are inert in the story; the container story dismisses for real.">
            <Stack gap="sm">
              <For each={STORY_NOTIFICATIONS}>
                {(notification) => <NotificationItem notification={notification} onDismiss={noop} />}
              </For>
            </Stack>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const NotificationContainerSeeded: Story = {
  name: "NotificationContainer — seeded store region",
  render: () =>
    solidStory(() => {
      // The container reads the slice store live; seed the same store the app uses.
      setNotificationsStore("items", STORY_NOTIFICATIONS);
      return (
        <DemoStack>
          <DemoPanel
            title="NotificationContainer"
            detail="Fixed bottom-right region over the seeded store — look to the corner of the canvas"
            meta="role=region"
            testId="story-notification-container-frame"
          >
            <Specimen label="Region" detail="Dismissing an item removes it from the store. With an empty store the container renders nothing.">
              <NotificationContainer />
            </Specimen>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const MarketAlertCardDensities: Story = {
  name: "MarketAlertCard — comfortable and compact",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="MarketAlertCard"
          detail="Stacked terminal alert; severity rail is the only colour"
          meta="OI / PX / VOL / BRK / SYS"
          testId="story-market-alert-card-frame"
        >
          <Stack gap="md">
            <Specimen label="Comfortable" detail="Notification-centre density with detail and metrics.">
              <Box style={{ width: "560px", "max-width": "100%", border: "1px solid var(--color-fin-border)" }}>
                <MarketAlertCard alert={OI_BURST_ALERT} onDismiss={noop} />
                <MarketAlertCard alert={BREAKOUT_ALERT} />
              </Box>
            </Specimen>
            <Specimen label="Compact with link" detail="Toast density; the symbol becomes an anchor when href is set.">
              <Box style={{ width: "420px", "max-width": "100%", border: "1px solid var(--color-fin-border)" }}>
                <MarketAlertCard alert={PRICE_SPIKE_ALERT} density="compact" onDismiss={noop} />
                <MarketAlertCard alert={SYSTEM_ALERT} density="compact" />
              </Box>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const MarketAlertRowsAndStack: Story = {
  name: "MarketAlertRow and MarketAlertStack",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="MarketAlertRow / MarketAlertStack"
          detail="One 20px log line; the stack caps visible cards and coalesces the tail"
          meta="+N more alerts"
          testId="story-market-alert-row-frame"
        >
          <Stack gap="md">
            <Specimen label="Wide row" detail="Kind code, severity, symbol, headline, facts and IST on one line; detail lives in the tooltip.">
              <Box style={{ width: "720px", "max-width": "100%", border: "1px solid var(--color-fin-border)" }}>
                <MarketAlertRow alert={OI_BURST_ALERT} active onDismiss={noop} />
                <MarketAlertRow alert={PRICE_SPIKE_ALERT} onDismiss={noop} />
              </Box>
            </Specimen>
            <Specimen label="Compact stack" detail="Five alerts with a cap of three leaves one overflow line.">
              <Box style={{ width: "520px", "max-width": "100%" }}>
                <MarketAlertStack alerts={STORY_ALERTS} max={3} onDismiss={noop} />
              </Box>
            </Specimen>
            <Specimen label="Empty stack" detail="Renders nothing at all when there are no alerts.">
              <MarketAlertStack alerts={[]} />
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const MarketAlertLogView: Story = {
  name: "MarketAlertLog — keyboard log and empty state",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="MarketAlertLog"
          detail="Sticky-header log; arrow keys move, Enter opens, Esc dismisses the active row"
          meta="fill=false"
          testId="story-market-alert-log-frame"
        >
          <Stack gap="md">
            <Specimen label="Log" detail="Column geometry follows the canvas width, as in the app.">
              <Box style={{ width: "880px", "max-width": "100%", height: "240px" }}>
                <MarketAlertLog alerts={STORY_ALERTS} fill={false} height={220} onDismiss={noop} />
              </Box>
            </Specimen>
            <Specimen label="Empty" detail="One terse line instead of a blank grid.">
              <Box style={{ width: "880px", "max-width": "100%", height: "120px" }}>
                <MarketAlertLog alerts={[]} fill={false} height={96} />
              </Box>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

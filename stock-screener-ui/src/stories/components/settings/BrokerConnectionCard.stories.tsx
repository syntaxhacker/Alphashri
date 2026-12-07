import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { BrokerConnectionCard } from "@/components/settings/BrokerConnectionCard";
import type { BrokerStatus } from "@/api/brokers";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Settings/Broker Connection Card",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Pure-props broker card from src/components/settings/BrokerConnectionCard.tsx in its two forms: " +
          "the read-only Upstox analytics-token card (configured / not configured / checking, no buttons) " +
          "and the Fyers control card (connected with expiry, disconnected with hint, expired, loading). " +
          "Status fixtures mirror BrokerConnectionCard.test.tsx. SettingsPage, which fetches both statuses, " +
          "is excluded — see Settings Coverage Notes.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const UPSTOX_CONFIGURED: BrokerStatus = {
  connected: true,
  broker: "upstox",
  expires_in_hours: null,
  expires_at: null,
};

const UPSTOX_MISSING: BrokerStatus = { ...UPSTOX_CONFIGURED, connected: false };

const FYERS_CONNECTED: BrokerStatus = {
  connected: true,
  broker: "fyers",
  expires_in_hours: 12.5,
  expires_at: "2026-12-06T04:30:00.000Z",
};

const FYERS_HINT = "Connect your Fyers account to enable Fyers order flow (5-level depth)";

export const UpstoxConfigured: Story = {
  name: "Upstox · configured",
  render: () =>
    solidStory(() => (
      <DemoStack width={640}>
        <DemoPanel title="Upstox analytics token · configured" testId="story-broker-upstox-configured-frame">
          <BrokerConnectionCard status={UPSTOX_CONFIGURED} loading={false} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const UpstoxNotConfigured: Story = {
  name: "Upstox · not configured",
  parameters: {
    docs: {
      description: {
        story:
          "Missing token reads Not configured with the environment guidance copy; this variant never " +
          "shows connect/disconnect/refresh controls, even if legacy callbacks are passed.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={640}>
        <DemoPanel title="Upstox analytics token · missing" testId="story-broker-upstox-missing-frame">
          <BrokerConnectionCard status={UPSTOX_MISSING} loading={false} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const UpstoxChecking: Story = {
  name: "Upstox · checking",
  render: () =>
    solidStory(() => (
      <DemoStack width={640}>
        <DemoPanel title="Upstox analytics token · checking" testId="story-broker-upstox-checking-frame">
          <BrokerConnectionCard status={null} loading />
        </DemoPanel>
      </DemoStack>
    )),
};

export const FyersConnected: Story = {
  name: "Fyers · connected",
  parameters: {
    docs: {
      description: {
        story:
          "Connected badge plus the formatted expiry (Expires in 12h 30m), with Disconnect as the primary " +
          "action and Refresh beside it.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={640}>
        <DemoPanel title="Fyers connection · connected" testId="story-broker-fyers-connected-frame">
          <BrokerConnectionCard
            broker="fyers"
            title="Fyers Connection"
            hint={FYERS_HINT}
            status={FYERS_CONNECTED}
            loading={false}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const FyersDisconnectedInteractive: Story = {
  name: "Fyers · disconnected → connect",
  parameters: {
    docs: {
      description: {
        story:
          "Disconnected shows the hint and a Connect button; clicking it drives a signal to the connected " +
          "state (Disconnect + expiry), standing in for SettingsPage's connectFyers() redirect. Refresh " +
          "is a no-op specimen because the page owns the status refetch.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [connected, setConnected] = createSignal(false);
      return (
        <DemoStack width={640}>
          <DemoPanel title="Fyers connection · interactive" testId="story-broker-fyers-interactive-frame">
            <BrokerConnectionCard
              broker="fyers"
              title="Fyers Connection"
              hint={FYERS_HINT}
              status={connected() ? FYERS_CONNECTED : { ...FYERS_CONNECTED, connected: false }}
              loading={false}
              onConnect={() => setConnected(true)}
              onDisconnect={() => setConnected(false)}
              onRefresh={() => undefined}
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const FyersExpired: Story = {
  name: "Fyers · expired",
  parameters: {
    docs: {
      description: {
        story:
          "A connected status with a negative expires_in_hours reads Expired and falls back to the " +
          "Connect action, since isConnected() requires a non-negative expiry.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={640}>
        <DemoPanel title="Fyers connection · expired" testId="story-broker-fyers-expired-frame">
          <BrokerConnectionCard
            broker="fyers"
            title="Fyers Connection"
            hint={FYERS_HINT}
            status={{ ...FYERS_CONNECTED, expires_in_hours: -1 }}
            loading={false}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const FyersLoading: Story = {
  name: "Fyers · loading",
  render: () =>
    solidStory(() => (
      <DemoStack width={640}>
        <DemoPanel title="Fyers connection · loading" testId="story-broker-fyers-loading-frame">
          <BrokerConnectionCard
            broker="fyers"
            title="Fyers Connection"
            hint={FYERS_HINT}
            status={FYERS_CONNECTED}
            loading
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const FyersUnknown: Story = {
  name: "Fyers · unknown status",
  parameters: {
    docs: {
      description: {
        story:
          "A null status with loading=false reads Unknown (not Checking — that state is Upstox-only) " +
          "and offers Connect.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={640}>
        <DemoPanel title="Fyers connection · unknown" testId="story-broker-fyers-unknown-frame">
          <BrokerConnectionCard
            broker="fyers"
            title="Fyers Connection"
            hint={FYERS_HINT}
            status={null}
            loading={false}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

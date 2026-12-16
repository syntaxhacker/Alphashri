import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack } from "@/ui";
import { BotConfigModal } from "@/components/bots/BotConfigModal";
import { BotStatusPanel } from "@/components/bots/BotStatusPanel";
import { solidStory } from "@/stories/solidStory";
import {
  Frame,
  Section,
  STORY_AVAILABLE_STRATEGIES,
  STORY_BOT_STATUS,
  STORY_BOT_STATUS_IDLE,
  STORY_TRADES,
  makeBot,
} from "./fixtures";

const meta: Meta = {
  title: "App/Bots/Config & Status",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "BotConfigModal (opened create/edit specimens) and BotStatusPanel (idle placeholder / running portfolio with strategy cards, positions and trades), both props-driven for display. " +
          "Render-only: saving BotConfigModal calls the global create/update bot actions and BotStatusPanel's Refresh/Start/Stop call the global bot-status loaders, so those interactions are not exercised here — no network is issued by rendering. " +
          "BotStatusPanel's Start button is disabled outside IST market hours (live clock read). StrategyPerformance.tsx (bots) is excluded: zero-prop, it fetches /api/strategy-performance?days=30 on mount.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const ConfigModalCreate: Story = {
  name: "Config modal · create",
  parameters: {
    docs: {
      description: {
        story:
          "BotConfigModal opened in create mode (bot=null) over the frozen available-strategies list: name field, strategy picker rows and empty allocation state. Saving is not exercised — it would call the global create-bot action.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BotConfigModal opened bot={null} availableStrategies={STORY_AVAILABLE_STRATEGIES} onClose={() => undefined} />
    )),
};

export const ConfigModalEdit: Story = {
  name: "Config modal · edit with allocations",
  parameters: {
    docs: {
      description: {
        story:
          "BotConfigModal opened in edit mode for ORB Morning: existing name, ORB + SR Breakout allocations (50%/30%) and limits pre-filled from the fixture bot. Saving/deleting is not exercised.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BotConfigModal opened bot={makeBot()} availableStrategies={STORY_AVAILABLE_STRATEGIES} onClose={() => undefined} />
    )),
};

export const StatusPanelIdle: Story = {
  name: "Status panel · stopped, no portfolio (empty)",
  parameters: {
    docs: {
      description: {
        story:
          "BotStatusPanel at its designed empty state: stopped bot, status idle (no portfolio, no strategies, no positions, no trades) at a 880px panel width. This is also the positions-empty state — PositionsTable mounts this panel when there is nothing open.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Section label="Bot status · stopped" note="ORB Morning · not running · no portfolio snapshot yet">
          <BotStatusPanel
            bot={makeBot()}
            status={STORY_BOT_STATUS_IDLE}
            trades={[]}
            onStart={async () => undefined}
            onStop={async () => undefined}
          />
        </Section>
      </Frame>
    )),
};

export const StatusPanelRunning: Story = {
  name: "Status panel · running with portfolio",
  parameters: {
    docs: {
      description: {
        story:
          "BotStatusPanel running: live-trading SR Intraday bot (pid 4821) with the ₹5L portfolio summary, ORB running + SR stopped strategy cards, 2 open positions and the 2-trade history — the full populated composition at 880px.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <Section label="Bot status · running" note="SR Intraday · live trading · pid 4821 · last update 11:20 IST">
            <BotStatusPanel
              bot={makeBot({ id: "bot-live-1", name: "SR Intraday", live_trading: true })}
              status={STORY_BOT_STATUS}
              trades={STORY_TRADES}
              onStart={async () => undefined}
              onStop={async () => undefined}
            />
          </Section>
        </Stack>
      </Frame>
    )),
};

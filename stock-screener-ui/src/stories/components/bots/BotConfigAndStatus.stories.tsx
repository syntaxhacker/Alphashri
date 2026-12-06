import type { Meta, StoryObj } from "@storybook/html-vite";
import { BotConfigModal } from "@/components/bots/BotConfigModal";
import { BotStatusPanel } from "@/components/bots/BotStatusPanel";
import { solidStory } from "@/stories/solidStory";
import {
  Frame,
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
  render: () =>
    solidStory(() => (
      <BotConfigModal opened bot={null} availableStrategies={STORY_AVAILABLE_STRATEGIES} onClose={() => undefined} />
    )),
};

export const ConfigModalEdit: Story = {
  name: "Config modal · edit with allocations",
  render: () =>
    solidStory(() => (
      <BotConfigModal opened bot={makeBot()} availableStrategies={STORY_AVAILABLE_STRATEGIES} onClose={() => undefined} />
    )),
};

export const StatusPanelIdle: Story = {
  name: "Status panel · stopped, no portfolio",
  render: () =>
    solidStory(() => (
      <Frame>
        <BotStatusPanel
          bot={makeBot()}
          status={STORY_BOT_STATUS_IDLE}
          trades={[]}
          onStart={async () => undefined}
          onStop={async () => undefined}
        />
      </Frame>
    )),
};

export const StatusPanelRunning: Story = {
  name: "Status panel · running with portfolio",
  render: () =>
    solidStory(() => (
      <Frame>
        <BotStatusPanel
          bot={makeBot({ id: "bot-live-1", name: "SR Intraday", live_trading: true })}
          status={STORY_BOT_STATUS}
          trades={STORY_TRADES}
          onStart={async () => undefined}
          onStop={async () => undefined}
        />
      </Frame>
    )),
};

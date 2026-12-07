import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import { ReplayPositions } from "@/components/replay/ReplayPositions";
import { ReplayStats } from "@/components/replay/ReplayStats";
import { ReplaySummaryPanel } from "@/components/replay/ReplaySummary";
import { ReplayTradeLog } from "@/components/replay/ReplayTradeLog";
import { solidStory } from "@/stories/solidStory";
import { Frame, REPLAY_POSITIONS, REPLAY_SUMMARY, REPLAY_TRADES } from "./fixtures";

const meta: Meta = {
  title: "App/Replay/Tables & Stats",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Prop-driven replay outcome tables: open positions, stats grid, per-strategy summary and the trade log. Empty states are captioned where the component renders nothing.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PositionsLoaded: Story = {
  name: "Positions · loaded",
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <ReplayPositions positions={REPLAY_POSITIONS} />
      </Frame>
    )),
};

export const PositionsEmpty: Story = {
  name: "Positions · empty (renders nothing)",
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="xs">
          <Text size="xs" c="dimmed">No open positions — the panel is absent:</Text>
          <ReplayPositions positions={[]} />
        </Stack>
      </Frame>
    )),
};

export const StatsStates: Story = {
  name: "Stats · empty / running / loaded",
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <ReplayStats trades={[]} summary={null} progress={null} totalCandles={0} isRunning={false} />
          <ReplayStats
            trades={[]}
            summary={null}
            progress={{ candle: 50, total: 200, time: "10:30", symbol: "NETWEB" }}
            totalCandles={200}
            isRunning
          />
          <ReplayStats trades={REPLAY_TRADES} summary={REPLAY_SUMMARY} progress={null} totalCandles={200} isRunning={false} />
        </Stack>
      </Frame>
    )),
};

export const SummaryLoadedAndEmpty: Story = {
  name: "Summary panel · loaded / empty",
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <ReplaySummaryPanel summary={REPLAY_SUMMARY} />
          <Text size="xs" c="dimmed">Null summary below renders nothing:</Text>
          <ReplaySummaryPanel summary={null} />
        </Stack>
      </Frame>
    )),
};

export const TradeLogLoadedHighlighted: Story = {
  name: "Trade log · loaded, trade 1 highlighted",
  render: () =>
    solidStory(() => {
      const [filter, setFilter] = createSignal("ALL");
      return (
        <Frame width={880} height={380}>
          <ReplayTradeLog
            trades={REPLAY_TRADES}
            strategyFilter={filter()}
            setStrategyFilter={setFilter}
            isRunning={false}
            highlightedTradeId={1}
            onTradeClick={() => undefined}
          />
        </Frame>
      );
    }),
};

export const TradeLogEmpty: Story = {
  name: "Trade log · empty",
  render: () =>
    solidStory(() => (
      <Frame width={880} height={260}>
        <ReplayTradeLog trades={[]} strategyFilter="ALL" setStrategyFilter={() => undefined} isRunning={false} highlightedTradeId={null} onTradeClick={() => undefined} />
      </Frame>
    )),
};

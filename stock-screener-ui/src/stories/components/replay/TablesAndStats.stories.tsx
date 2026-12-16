import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import { ReplayPositions } from "@/components/replay/ReplayPositions";
import { ReplayStats } from "@/components/replay/ReplayStats";
import { ReplaySummaryPanel } from "@/components/replay/ReplaySummary";
import { ReplayTradeLog } from "@/components/replay/ReplayTradeLog";
import { solidStory } from "@/stories/solidStory";
import { Frame, REPLAY_POSITIONS, REPLAY_SUMMARY, REPLAY_TRADES } from "./fixtures";

const DETAIL = "frozen replay outcome fixtures · prop-driven, no stream";

const meta: Meta = {
  title: "App/Replay/TablesAndStats",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Prop-driven replay outcome tables: open positions, stats grid, per-strategy summary and the trade log. " +
          "Each state is its own story (loaded / empty / running); components that render nothing when empty are " +
          "captioned so the frame reads deliberately instead of blank.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PositionsLoaded: Story = {
  name: "ReplayPositions · loaded",
  parameters: {
    docs: {
      description: {
        story: "Two open positions (ORB LONG NETWEB, 52W Chaser SHORT RELIANCE) with SL/TP rails from the fixture.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} title="Positions · loaded" detail={DETAIL} testId="story-replay-positions-frame">
        <ReplayPositions positions={REPLAY_POSITIONS} />
      </Frame>
    )),
};

export const PositionsEmpty: Story = {
  name: "ReplayPositions · empty (renders nothing)",
  parameters: {
    docs: {
      description: {
        story: "No open positions: the panel is absent by design — the caption marks where it would mount.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} title="Positions · empty" detail={DETAIL} testId="story-replay-positions-empty-frame">
        <Stack gap="xs">
          <Text size="xs" c="dimmed">No open positions — the panel is absent:</Text>
          <ReplayPositions positions={[]} />
        </Stack>
      </Frame>
    )),
};

export const StatsEmpty: Story = {
  name: "ReplayStats · empty",
  parameters: {
    docs: { description: { story: "Pre-run stats grid: zeroed counters, no progress bar." } },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180} title="Stats · empty" detail={DETAIL} testId="story-replay-stats-empty-frame">
        <ReplayStats trades={[]} summary={null} progress={null} totalCandles={0} isRunning={false} />
      </Frame>
    )),
};

export const StatsRunning: Story = {
  name: "ReplayStats · running (progress)",
  parameters: {
    docs: {
      description: {
        story:
          "Mid-run read: progress at candle 50/200 (10:30, NETWEB) over still-empty trade lists — " +
          "the grid shows progress, not zeroes, while the stream is feeding.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180} title="Stats · running" detail={DETAIL} testId="story-replay-stats-running-frame">
        <ReplayStats
          trades={[]}
          summary={null}
          progress={{ candle: 50, total: 200, time: "10:30", symbol: "NETWEB" }}
          totalCandles={200}
          isRunning
        />
      </Frame>
    )),
};

export const StatsLoaded: Story = {
  name: "ReplayStats · loaded",
  parameters: {
    docs: {
      description: {
        story: "Closed-run read over the frozen trades + summary fixture (8 trades, 62.5% win rate, PF 1.8).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180} title="Stats · loaded" detail={DETAIL} testId="story-replay-stats-loaded-frame">
        <ReplayStats trades={REPLAY_TRADES} summary={REPLAY_SUMMARY} progress={null} totalCandles={200} isRunning={false} />
      </Frame>
    )),
};

export const SummaryLoaded: Story = {
  name: "ReplaySummaryPanel · loaded",
  parameters: {
    docs: {
      description: {
        story: "Per-strategy breakdown (ORB 3 trades +600, EMA Cross 5 trades +1300) over the frozen summary.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} title="Summary panel · loaded" detail={DETAIL} testId="story-replay-summary-frame">
        <ReplaySummaryPanel summary={REPLAY_SUMMARY} />
      </Frame>
    )),
};

export const SummaryEmpty: Story = {
  name: "ReplaySummaryPanel · empty (renders nothing)",
  parameters: {
    docs: {
      description: {
        story: "A null summary renders nothing by design — the caption marks the absent panel's place.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} title="Summary panel · empty" detail={DETAIL} testId="story-replay-summary-empty-frame">
        <Stack gap="md">
          <Text size="xs" c="dimmed">Null summary below renders nothing:</Text>
          <ReplaySummaryPanel summary={null} />
        </Stack>
      </Frame>
    )),
};

export const TradeLogLoadedHighlighted: Story = {
  name: "ReplayTradeLog · loaded, trade 1 highlighted",
  parameters: {
    docs: {
      description: {
        story:
          "Strategy filter is a live signal (ALL default); trade 1 (ORB TP +372 net) carries the highlight ring.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [filter, setFilter] = createSignal("ALL");
      return (
        <Frame width={880} height={380} title="Trade log · loaded, trade 1 highlighted" detail={DETAIL} testId="story-replay-tradelog-frame">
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
  name: "ReplayTradeLog · empty",
  parameters: {
    docs: {
      description: {
        story: "Filter bar mounted over an empty log — the pre-run read inside ReplayMainView.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} height={260} title="Trade log · empty" detail={DETAIL} testId="story-replay-tradelog-empty-frame">
        <ReplayTradeLog trades={[]} strategyFilter="ALL" setStrategyFilter={() => undefined} isRunning={false} highlightedTradeId={null} onTradeClick={() => undefined} />
      </Frame>
    )),
};

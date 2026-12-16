import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack } from "@/ui";
import { BacktestEdgePanel } from "@/components/backtest/BacktestEdgePanel";
import { solidStory } from "@/stories/solidStory";
import {
  BacktestFrame,
  STORY_EDGE_POOLED_PNL,
  STORY_EDGE_STATS,
  STORY_RAIL_WIDTH,
  STORY_TRADES,
} from "./BacktestStoryFixtures";

const meta: Meta = {
  title: "App/Backtest/Edge Panel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Edge AI right-rail breakdown (440px) for the selected symbol: diverging bars by side, time of day, " +
          "weekday, hold duration and exit reason, with best/worst insights. Sourcing contract: on the unfiltered " +
          "payload the panel prefers backend stats.edge buckets (with PF/expectancy sublines — null PF renders ∞); " +
          "under any active trade filter, or with no stats, it falls back to client bucketBy over the symbol's " +
          "trades (no PF sublines). Mismatched bucket counts are flagged as pooled scope, not hidden.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const BackendBuckets: Story = {
  name: "Loaded · backend buckets with PF ∞ and expectancy",
  parameters: {
    docs: {
      description: {
        story:
          "stats.edge wins over the client trades: 10–11 shows \"PF ∞ · Exp +₹100/trade\" (null backend PF via " +
          "formatPf), 14–15 shows PF 0.0, and the pooled-scope note flags that buckets describe the wider run.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <BacktestEdgePanel symbol="NETWEB" trades={STORY_TRADES} stats={STORY_EDGE_STATS} />
      </BacktestFrame>
    )),
};

export const BackendPooledBestWorst: Story = {
  name: "Loaded · backend buckets plus pooled best/worst symbol",
  parameters: {
    docs: {
      description: {
        story:
          "With pooledTrades supplied, the panel adds the run-level lines (BacktestEdgePanel.test.tsx R51 shape): " +
          "best symbol by pooled net P&L, worst symbol, pooled long/short line and the run exits mix.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <BacktestEdgePanel
          symbol="NETWEB"
          trades={STORY_TRADES}
          stats={STORY_EDGE_STATS}
          pooledTrades={STORY_EDGE_POOLED_PNL}
        />
      </BacktestFrame>
    )),
};

export const ClientBuckets: Story = {
  name: "Loaded · client buckets from trades, no stats",
  parameters: {
    docs: {
      description: {
        story:
          "No stats prop: hour/side/weekday/hold/exit buckets are computed client-side from the four frozen NETWEB " +
          "trades (TP/SL/TP/EOD across Thu–Tue). Client buckets carry no PF/expectancy, so no meta sublines render.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <BacktestEdgePanel symbol="NETWEB" trades={STORY_TRADES} />
      </BacktestFrame>
    )),
};

export const EmptyNoTrades: Story = {
  name: "Empty · no trades for selected symbol",
  parameters: {
    docs: {
      description: {
        story: "No trades at all: the panel renders its \"Select a symbol with trades\" prompt instead of empty sections.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH} height={280}>
        <BacktestEdgePanel symbol="NETWEB" trades={[]} />
      </BacktestFrame>
    )),
};

export const EmptyFilteredOut: Story = {
  name: "Empty · every trade filtered out",
  parameters: {
    docs: {
      description: {
        story:
          "Losing-only trades under a WIN result filter: nothing matches the current filters, and the client " +
          "fallback (not backend buckets) is what reports it.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH} height={280}>
        <Stack gap="md">
          <BacktestEdgePanel
            symbol="NETWEB"
            trades={STORY_TRADES.filter((t) => t.net_pnl < 0)}
            filters={{ side: "ALL", result: "WIN", reason: "ALL" }}
          />
        </Stack>
      </BacktestFrame>
    )),
};

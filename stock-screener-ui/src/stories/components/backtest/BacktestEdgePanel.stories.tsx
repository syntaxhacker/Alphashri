import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack } from "@/ui";
import { BacktestEdgePanel } from "@/components/backtest/BacktestEdgePanel";
import type { BacktestStats, Trade } from "@/types/backtest";
import { solidStory } from "@/stories/solidStory";
import { BT_TRADES, Frame } from "./fixtures";

function edgeTrade(overrides: Partial<Trade> = {}): Trade {
  return {
    entry_price: 100,
    exit_price: 102,
    entry_time: "2026-02-16T09:30:00+05:30",
    exit_time: "2026-02-16T10:00:00+05:30",
    quantity: 10,
    gross_pnl: 20,
    gross_pnl_pct: 1,
    trading_costs: 2,
    net_pnl: 18,
    net_pnl_pct: 1.8,
    exit_reason: "TP",
    hold_duration_minutes: 30,
    date: "2026-02-16",
    side: "LONG",
    ...overrides,
  } as Trade;
}

// Client-side hour-bucket specimen: a 09:30 TP winner, a 10:15 SL loser and a
// 13:30 SL loser — best window 09–10, worst 13–14, no PF sublines (client
// bucketBy buckets carry no backend profit_factor/expectancy).
const CLIENT_TRADES: Trade[] = [
  edgeTrade({ entry_time: "2026-02-16T09:30:00+05:30", exit_time: "2026-02-16T10:00:00+05:30", net_pnl: 180, exit_reason: "TP", hold_duration_minutes: 30 }),
  edgeTrade({ entry_time: "2026-02-16T10:15:00+05:30", exit_time: "2026-02-16T11:00:00+05:30", net_pnl: -60, exit_reason: "SL", hold_duration_minutes: 45 }),
  edgeTrade({ entry_time: "2026-02-17T13:30:00+05:30", exit_time: "2026-02-17T15:10:00+05:30", net_pnl: -240, exit_reason: "SL", hold_duration_minutes: 200 }),
];

// Backend canonical buckets (stats.edge): hour 10–11 has profits and no
// losses, so profit_factor is null → rendered "PF ∞" with its expectancy
// subline; hour 14–15 is all losses (PF 0.0). Counts sum past the 3 symbol
// trades, so the pooled-scope honesty note appears under the header.
const BACKEND_STATS: BacktestStats = {
  edge: {
    byHour: [
      { key: "10", label: "10–11", count: 5, wins: 4, losses: 1, net_pnl: 500, profit_factor: null, expectancy: 100 },
      { key: "14", label: "14–15", count: 3, wins: 0, losses: 3, net_pnl: -90, profit_factor: 0, expectancy: -30 },
    ],
    bySide: [
      { key: "LONG", label: "Long", count: 6, wins: 4, losses: 2, net_pnl: 650, profit_factor: 2.1, expectancy: 108 },
      { key: "SHORT", label: "Short", count: 2, wins: 0, losses: 2, net_pnl: -240, profit_factor: 0, expectancy: -120 },
    ],
  },
  exits: { TP: 3, SL: 4, EOD: 1 },
};

const LOSING_TRADES: Trade[] = [
  edgeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: -50, exit_reason: "SL" }),
  edgeTrade({ entry_time: "2026-02-16T13:30:00+05:30", net_pnl: -80, exit_reason: "SL", hold_duration_minutes: 120 }),
];

const meta: Meta = {
  title: "App/Backtest/Edge Panel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Edge AI right-rail breakdown for the selected symbol: diverging bars by side, time of day, weekday, hold duration and exit reason, with " +
          "best/worst time-of-day insights. Sourcing is the interesting contract: on the unfiltered payload the panel prefers backend stats.edge " +
          "buckets (canonical counts plus per-row PF/expectancy sublines — null PF renders ∞); under any active trade filter, or with no stats at " +
          "all, it falls back to client bucketBy over the symbol's trades (no PF sublines). The Results group keeps a basic loaded/empty specimen; " +
          "this group isolates the backend-vs-client sourcing and the two empty prompts. When backend bucket counts do not sum to the symbol's " +
          "trades the panel says so (\"Buckets pooled across symbols\") instead of implying single-symbol scope.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const BackendBuckets: Story = {
  name: "Backend buckets · PF ∞ + expectancy sublines",
  parameters: {
    docs: {
      description: {
        story:
          "stats.edge byHour/bySide buckets win over the 3 client trades: 10–11 shows \"PF ∞ · Exp +₹100/trade\" (a null backend profit_factor " +
          "renders as ∞ via formatPf), 14–15 shows PF 0.0 with negative expectancy, and the pooled-scope note flags that the buckets " +
          "describe the wider run, not just NETWEB's 3 trades.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={520}>
        <BacktestEdgePanel symbol="NETWEB" trades={BT_TRADES} stats={BACKEND_STATS} />
      </Frame>
    )),
};

export const ClientHourBuckets: Story = {
  name: "Client buckets · hour edge, no stats",
  parameters: {
    docs: {
      description: {
        story:
          "No stats prop: hour/side/weekday/hold/exit buckets are computed client-side from the symbol's trades (best window 09–10, worst 13–14). " +
          "Client buckets carry no PF/expectancy, so no meta sublines render under the rows.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={520}>
        <BacktestEdgePanel symbol="NETWEB" trades={CLIENT_TRADES} />
      </Frame>
    )),
};

export const EmptyAndFilteredOut: Story = {
  name: "Empty · no trades / filtered out",
  parameters: {
    docs: {
      description: {
        story:
          "Both empty prompts: no trades at all asks for a symbol selection, and losing-only trades under a WIN filter report that nothing matches " +
          "the current filters. Neither specimen carries stats.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={520}>
        <Stack gap="md">
          <BacktestEdgePanel symbol="NETWEB" trades={[]} />
          <BacktestEdgePanel symbol="NETWEB" trades={LOSING_TRADES} filters={{ side: "ALL", result: "WIN", reason: "ALL" }} />
        </Stack>
      </Frame>
    )),
};

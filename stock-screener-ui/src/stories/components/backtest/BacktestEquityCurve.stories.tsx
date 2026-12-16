import type { Meta, StoryObj } from "@storybook/html-vite";
import { BacktestEquityCurve } from "@/components/backtest/BacktestEquityCurve";
import type { PooledRawTrade } from "@/types/backtest";
import { solidStory } from "@/stories/solidStory";
import { Frame } from "./fixtures";

function pooled(symbol: string, exitTime: string, netPnl: number): PooledRawTrade {
  return { symbol, entry_time: exitTime, exit_time: exitTime, net_pnl: netPnl };
}

// Exit-ordered pooled nets: +400/+600/+500/+900/+700 across three symbols.
// No drawdown — the underwater pane stays at ₹0 and no trough is marked.
const RISING_TRADES: PooledRawTrade[] = [
  pooled("NETWEB", "2026-02-16T10:45:00+05:30", 400),
  pooled("RELIANCE", "2026-02-17T11:20:00+05:30", 600),
  pooled("NETWEB", "2026-02-18T09:50:00+05:30", 500),
  pooled("TCS", "2026-02-19T13:05:00+05:30", 900),
  pooled("RELIANCE", "2026-02-20T14:40:00+05:30", 700),
];

// Exit-ordered pooled nets: +1200/-800/-1500/+600/+2000/-900. Equity troughs
// at -1100 under a 1200 peak → Max DD ₹2300 (191.7% of peak), marked on the
// drawdown pane, while the final equity (+600) stays positive/green.
const DRAWDOWN_TRADES: PooledRawTrade[] = [
  pooled("NETWEB", "2026-02-16T10:45:00+05:30", 1200),
  pooled("TCS", "2026-02-17T11:20:00+05:30", -800),
  pooled("NETWEB", "2026-02-18T09:50:00+05:30", -1500),
  pooled("RELIANCE", "2026-02-19T13:05:00+05:30", 600),
  pooled("TCS", "2026-02-20T14:40:00+05:30", 2000),
  pooled("NETWEB", "2026-02-23T10:15:00+05:30", -900),
];

const meta: Meta = {
  title: "App/Backtest/Equity Curve",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Pooled closed-trade equity + underwater drawdown chart: cumulative net P&L in exit order over every symbol's raw trades (realised P&L, NOT " +
          "mark-to-market equity and NOT a percent return on capital — there is no capital concept in a run). Drawdown % uses the running peak of " +
          "cumulative P&L (starting at 0, stats.py parity) and can exceed 100% early in a run. The chart renders through EChartsHost's real lazy load " +
          "in the browser — Storybook has canvas, so no mock is needed here (unit tests stub loadEcharts only because jsdom has no canvas; see " +
          "BacktestEquityCurve.test.tsx). Fixtures pass stored net_pnl (no includeCosts flag), the default canonical-net path.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const RisingEquity: Story = {
  name: "Rising equity · no drawdown",
  parameters: {
    docs: {
      description: {
        story:
          "Five pooled trades, all winners: equity climbs 0 → ₹3,100 and the drawdown pane stays flat at ₹0 (Max DD ₹0, 0.0% of peak, no trough marker).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} height={340}>
        <BacktestEquityCurve trades={RISING_TRADES} />
      </Frame>
    )),
};

export const DrawdownTrough: Story = {
  name: "Drawdown trough · Max DD marked",
  parameters: {
    docs: {
      description: {
        story:
          "Six pooled trades dipping to -₹1,100 under a ₹1,200 peak before recovering to +₹600: Max DD ₹2,300 (191.7% of peak — % of peak, not of " +
          "capital) is marked on the drawdown pane; hover a point for the per-trade tooltip.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} height={340}>
        <BacktestEquityCurve trades={DRAWDOWN_TRADES} />
      </Frame>
    )),
};

export const EmptyTrades: Story = {
  name: "Empty · no trades to chart",
  parameters: {
    docs: {
      description: {
        story:
          "Zero pooled trades: the fixed-height 260px placeholder (\"No trades to chart\") — ECharts never loads and the panel never shifts layout.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} height={340}>
        <BacktestEquityCurve trades={[]} />
      </Frame>
    )),
};

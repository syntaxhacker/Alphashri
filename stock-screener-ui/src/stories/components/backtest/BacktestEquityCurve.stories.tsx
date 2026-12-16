import type { Meta, StoryObj } from "@storybook/html-vite";
import { BacktestEquityCurve } from "@/components/backtest/BacktestEquityCurve";
import { solidStory } from "@/stories/solidStory";
import {
  BacktestFrame,
  STORY_CHART_WIDTH,
  STORY_POOLED_DRAWDOWN,
  STORY_POOLED_RISING,
} from "./BacktestStoryFixtures";

const meta: Meta = {
  title: "App/Backtest/Equity Curve",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Pooled closed-trade equity + underwater drawdown chart under the chart surface (960px column): cumulative " +
          "net P&L in exit order over every symbol's raw trades — realised P&L, NOT mark-to-market equity and NOT a " +
          "percent return on capital. Drawdown % uses the running peak of cumulative P&L (from 0) and can exceed 100% " +
          "early in a run. Renders through EChartsHost's real lazy load; no mock needed in a browser.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const RisingEquity: Story = {
  name: "Loaded · rising equity, no drawdown",
  parameters: {
    docs: {
      description: {
        story:
          "Five pooled winning trades (NETWEB/SBILIFE/RELIANCE): equity climbs 0 → +₹1,308 and the drawdown pane " +
          "stays flat at ₹0 (Max DD ₹0, 0.0% of peak, no trough marker).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_CHART_WIDTH}>
        <BacktestEquityCurve trades={STORY_POOLED_RISING} />
      </BacktestFrame>
    )),
};

export const DrawdownTrough: Story = {
  name: "Loaded · drawdown trough, Max DD marked",
  parameters: {
    docs: {
      description: {
        story:
          "Six pooled trades: peak +₹900, trough −₹70 → Max DD ₹970 (107.8% of peak — % of peak, not of capital) " +
          "marked on the drawdown pane; final equity +₹530 stays positive. Hover a point for the per-trade tooltip.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_CHART_WIDTH}>
        <BacktestEquityCurve trades={STORY_POOLED_DRAWDOWN} />
      </BacktestFrame>
    )),
};

export const EmptyTrades: Story = {
  name: "Empty · no trades to chart",
  parameters: {
    docs: {
      description: {
        story:
          "Zero pooled trades: the fixed-height 260px \"No trades to chart\" placeholder — ECharts never loads and " +
          "the section never shifts layout.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_CHART_WIDTH} height={340}>
        <BacktestEquityCurve trades={[]} />
      </BacktestFrame>
    )),
};

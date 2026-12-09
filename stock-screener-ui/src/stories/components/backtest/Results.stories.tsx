import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack } from "@/ui";
import { BacktestEdgePanel } from "@/components/backtest/BacktestEdgePanel";
import { BacktestProgress } from "@/components/backtest/BacktestProgress";
import { BacktestResultsTable } from "@/components/backtest/BacktestResultsTable";
import { BacktestSummary } from "@/components/backtest/BacktestSummary";
import { TradeHistoryTable } from "@/components/backtest/TradeHistoryTable";
import { solidStory } from "@/stories/solidStory";
import { BT_RESULTS, BT_TOTALS, BT_TRADES, Frame } from "./fixtures";

const meta: Meta = {
  title: "App/Backtest/Results",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Frozen backtest outcomes: summary totals, per-symbol results, run progress, the per-symbol trade table (with edge breakdown) and empty states. " +
          "Sort/row handlers are local signals or no-ops; nothing re-runs a backtest.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const SummaryPositive: Story = {
  name: "Summary · positive totals",
  render: () => solidStory(() => <Frame width={880}><BacktestSummary totals={BT_TOTALS} /></Frame>),
};

export const SummaryNegativeAndEmpty: Story = {
  name: "Summary · negative / no totals",
  parameters: { docs: { description: { story: "Negative net P&L keeps the loss tone; null totals render nothing (captioned here so the empty story is not blank)." } } },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <BacktestSummary totals={{ gross_pnl: -5100, total_costs: 900, net_pnl: -6000, trades: 18, win_rate: 27.8 }} />
          <BacktestSummary totals={null} />
        </Stack>
      </Frame>
    )),
};

export const ResultsTableSelected: Story = {
  name: "Results table · loaded, RELIANCE selected",
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("RELIANCE");
      const [column, setColumn] = createSignal("symbol");
      const [direction, setDirection] = createSignal<"asc" | "desc">("asc");
      return (
        <Frame width={880}>
          <BacktestResultsTable
            results={BT_RESULTS}
            selectedSymbol={selected()}
            sortColumn={column()}
            sortDirection={direction()}
            onRowClick={setSelected}
            onSort={(col) => { setColumn(col); setDirection((d) => (d === "asc" ? "desc" : "asc")); }}
          />
        </Frame>
      );
    }),
};

export const ResultsTableEmpty: Story = {
  name: "Results table · empty",
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <BacktestResultsTable results={[]} selectedSymbol={null} sortColumn="symbol" sortDirection="asc" onRowClick={() => undefined} onSort={() => undefined} />
      </Frame>
    )),
};

export const ProgressRunning: Story = {
  name: "Progress · running",
  render: () =>
    solidStory(() => (
      <Frame width={520}>
        <BacktestProgress progress={{ current: 14, total: 42, message: "Loading NETWEB candles…" }} />
      </Frame>
    )),
};

export const TradeHistoryLoaded: Story = {
  name: "Trade history · loaded",
  render: () =>
    solidStory(() => {
      const [column, setColumn] = createSignal("entry_time");
      const [direction, setDirection] = createSignal<"asc" | "desc">("asc");
      return (
        <Frame width={880}>
          <TradeHistoryTable
            symbol="NETWEB"
            trades={BT_TRADES}
            sortColumn={column()}
            sortDirection={direction()}
            onSort={(col) => { setColumn(col); setDirection((d) => (d === "asc" ? "desc" : "asc")); }}
            onRowClick={() => undefined}
            onClose={() => undefined}
          />
        </Frame>
      );
    }),
};

export const TradeHistoryEmpty: Story = {
  name: "Trade history · empty",
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <TradeHistoryTable symbol="NETWEB" trades={[]} sortColumn="entry_time" sortDirection="asc" onSort={() => undefined} onRowClick={() => undefined} onClose={() => undefined} />
      </Frame>
    )),
};

export const EdgePanelLoadedAndEmpty: Story = {
  name: "Edge panel · loaded / empty",
  render: () =>
    solidStory(() => (
      <Frame width={520}>
        <Stack gap="md">
          <BacktestEdgePanel symbol="NETWEB" trades={BT_TRADES} />
          <BacktestEdgePanel symbol="NETWEB" trades={[]} />
        </Stack>
      </Frame>
    )),
};

import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import { BacktestChart } from "@/components/backtest/BacktestChart";
import { BacktestLeftPanel } from "@/components/backtest/BacktestPanels";
import { BacktestTradeCharts } from "@/components/backtest/BacktestTradeCharts";
import { ChartErrorBoundary } from "@/components/backtest/ChartErrorBoundary";
import { solidStory } from "@/stories/solidStory";
import {
  BacktestFrame,
  STORY_CHART_WIDTH,
  STORY_RAIL_WIDTH,
  STORY_RESULTS,
  STORY_TOTALS_POSITIVE,
  STORY_TRADES,
  storyChartData,
} from "./BacktestStoryFixtures";

const meta: Meta = {
  title: "App/Backtest/Charts & Panels",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Chart surfaces and the left-panel shell at their real BacktestPage widths: the chart in the 960px chart column, " +
          "the left panel in the 440px right rail. Loaded charts use the real lightweight-charts renderer (tests stub " +
          "TradingViewChart because jsdom has no canvas). Symbol tabs and the resizable right rail live in " +
          "\"Chart Tabs & Right Rail\"; saved-run History has its own group.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const ChartLoaded: Story = {
  name: "Loaded · NETWEB session chart with OR zone and TP markers",
  parameters: {
    docs: {
      description: {
        story:
          "30 frozen 1-minute NETWEB bars (2026-05-07 09:15–09:44, ~₹2,500): opening-range band, breakout entry at " +
          "09:32 (₹2,528.40) and TP exit at 09:44 (₹2,548.10) from storyChartData in BacktestStoryFixtures.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_CHART_WIDTH} height={560}>
        <BacktestChart symbol="NETWEB" chartData={storyChartData("NETWEB")} isLoading={false} zoomValue="all" />
      </BacktestFrame>
    )),
};

export const ChartLoading: Story = {
  name: "Loading · chart data pending",
  parameters: {
    docs: {
      description: {
        story: "isLoading with no chart data renders the centred loader in the chart surface (BacktestChartTabs passes this while a timeframe refetch is in flight).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_CHART_WIDTH} height={440}>
        <BacktestChart symbol="NETWEB" chartData={null} isLoading />
      </BacktestFrame>
    )),
};

export const ChartEmpty: Story = {
  name: "Empty · no chart data for symbol",
  parameters: {
    docs: {
      description: {
        story: "Not loading and no chart data: the \"No chart data for NETWEB\" empty surface, centred in the same chart column.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_CHART_WIDTH} height={440}>
        <BacktestChart symbol="NETWEB" chartData={null} isLoading={false} />
      </BacktestFrame>
    )),
};

export const TradeChartsLoaded: Story = {
  name: "Loaded · per-trade charts for NETWEB session",
  parameters: {
    docs: {
      description: {
        story:
          "The per-trade view (toolbar \"Per trade\" mode) over the frozen NETWEB session: trade strip plus the chart " +
          "positioned on the marked TP trade. ORB params come from the real strategy defaults shape.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_CHART_WIDTH} height={600}>
        <BacktestTradeCharts
          chartData={storyChartData("NETWEB")}
          params={{ sl_pct: 1, take_profit_pct: 1.5 }}
          strategyType="ORB"
          symbols={["NETWEB"]}
          selectedSymbol="NETWEB"
          onSymbolSelect={() => undefined}
        />
      </BacktestFrame>
    )),
};

export const TradeChartsEmpty: Story = {
  name: "Empty · per-trade charts, no trades",
  parameters: {
    docs: {
      description: {
        story: "Same session with the trade list emptied: the component's no-trades surface in the chart column.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_CHART_WIDTH} height={340}>
        <BacktestTradeCharts chartData={{ ...storyChartData("NETWEB"), trades: [] }} />
      </BacktestFrame>
    )),
};

export const LeftPanelResults: Story = {
  name: "Loaded · left panel results tab at rail width",
  parameters: {
    docs: {
      description: {
        story:
          "BacktestLeftPanel as mounted inside the rail's Results panel: summary totals (net +₹16,800 over 83 trades) " +
          "above the per-symbol results table, NETWEB selected. Tabs and sort are signal-driven.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [tab, setTab] = createSignal<string | null>("results");
      const [selected, setSelected] = createSignal<string | null>("NETWEB");
      const [column, setColumn] = createSignal("symbol");
      const [direction, setDirection] = createSignal<"asc" | "desc">("asc");
      return (
        <BacktestFrame width={STORY_RAIL_WIDTH} height={540}>
          <BacktestLeftPanel
            activeTab={tab()}
            setActiveTab={setTab}
            isRunning={false}
            progress={{ current: 0, total: 0, message: "" }}
            results={STORY_RESULTS}
            totals={STORY_TOTALS_POSITIVE}
            selectedChartSymbol={selected()}
            sortedResults={STORY_RESULTS}
            resultsSortColumn={column()}
            resultsSortDirection={direction()}
            onRowClick={setSelected}
            onSort={(col) => { setColumn(col); setDirection((d) => (col === column() && d === "asc" ? "desc" : "asc")); }}
          />
        </BacktestFrame>
      );
    }),
};

export const LeftPanelRunning: Story = {
  name: "Running · left panel progress while a run is in flight",
  parameters: {
    docs: {
      description: {
        story: "isRunning swaps the results body for the centred BacktestProgress surface (14 of 42 symbol loads, NETWEB candles).",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [tab, setTab] = createSignal<string | null>("results");
      return (
        <BacktestFrame width={STORY_RAIL_WIDTH} height={340}>
          <BacktestLeftPanel
            activeTab={tab()}
            setActiveTab={setTab}
            isRunning
            progress={{ current: 14, total: 42, message: "Loading NETWEB candles…" }}
            results={null}
            totals={null}
            selectedChartSymbol={null}
            sortedResults={[]}
            resultsSortColumn="symbol"
            resultsSortDirection="asc"
            onRowClick={() => undefined}
            onSort={() => undefined}
          />
        </BacktestFrame>
      );
    }),
};

export const LeftPanelEmpty: Story = {
  name: "Empty · left panel before any run",
  parameters: {
    docs: {
      description: {
        story: "No results yet: the panel shows its \"No results yet. Run a backtest.\" surface under the Results/History tabs.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [tab, setTab] = createSignal<string | null>("results");
      return (
        <BacktestFrame width={STORY_RAIL_WIDTH} height={340}>
          <BacktestLeftPanel
            activeTab={tab()}
            setActiveTab={setTab}
            isRunning={false}
            progress={{ current: 0, total: 0, message: "" }}
            results={[]}
            totals={null}
            selectedChartSymbol={null}
            sortedResults={[]}
            resultsSortColumn="symbol"
            resultsSortDirection="asc"
            onRowClick={() => undefined}
            onSort={() => undefined}
          />
        </BacktestFrame>
      );
    }),
};

const Boom = () => {
  throw new Error("fixture chart crash");
};

export const ChartErrorBoundaryStates: Story = {
  name: "Error · chart error boundary contains a crash",
  parameters: {
    docs: {
      description: {
        story:
          "A healthy child renders normally; a throwing child is contained by the backtest-local boundary and the " +
          "fallback names the error instead of unmounting the page. resetKey re-arms it.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <Stack gap="md">
          <Box>
            <Text size="xs" c="dimmed">Normal child:</Text>
            <ChartErrorBoundary>
              <Box className="p-2"><Text size="xs">NETWEB chart surface (healthy)</Text></Box>
            </ChartErrorBoundary>
          </Box>
          <Box>
            <Text size="xs" c="dimmed">Throwing child:</Text>
            <ChartErrorBoundary resetKey="fixture-1">
              <Boom />
            </ChartErrorBoundary>
          </Box>
          <Text size="xs" c="dimmed">
            Fixture trades behind the healthy surface: {STORY_TRADES.length} NETWEB trades in BacktestStoryFixtures.
          </Text>
        </Stack>
      </BacktestFrame>
    )),
};

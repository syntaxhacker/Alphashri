import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Text } from "@/ui";
import { BacktestChart } from "@/components/backtest/BacktestChart";
import { BacktestChartTabs } from "@/components/backtest/BacktestChartTabs";
import { BacktestLeftPanel } from "@/components/backtest/BacktestPanels";
import { BacktestRightRail } from "@/components/backtest/BacktestRightRail";
import { BacktestTradeCharts } from "@/components/backtest/BacktestTradeCharts";
import { ChartErrorBoundary } from "@/components/backtest/ChartErrorBoundary";
import { CollapsiblePanel } from "@/components/backtest/CollapsiblePanel";
import { solidStory } from "@/stories/solidStory";
import { backtestChartData, BT_RESULTS, BT_TOTALS, Frame } from "./fixtures";

const meta: Meta = {
  title: "App/Backtest/Charts & Panels",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Chart surfaces and the left/right panel shells over one frozen NETWEB session. Loaded charts use the real lightweight-charts renderer in the browser " +
          "(tests stub TradingViewChart because jsdom has no canvas — the story does not stub it). " +
          "Excluded: BacktestHistory — its rows come from fetchBacktestHistory() when the History tab activates and loading a row writes the global backtest store; " +
          "there is no row prop to freeze, and active=false would freeze a permanent loader. The left panel’s History tab is therefore not exercised here.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const ChartLoadingAndEmpty: Story = {
  name: "Chart · loading / empty",
  render: () =>
    solidStory(() => (
      <Frame width={880} height={440}>
        <Box style={{ display: "grid", gap: "8px" }}>
          <BacktestChart symbol="NETWEB" chartData={null} isLoading />
          <BacktestChart symbol="NETWEB" chartData={null} isLoading={false} />
        </Box>
      </Frame>
    )),
};

export const ChartLoaded: Story = {
  name: "Chart · loaded",
  parameters: { docs: { description: { story: "12 frozen 1-minute candles, OR levels and one entry/exit marker pair." } } },
  render: () =>
    solidStory(() => (
      <Frame width={880} height={420}>
        <BacktestChart symbol="NETWEB" chartData={backtestChartData()} isLoading={false} zoomValue="all" />
      </Frame>
    )),
};

export const ChartTabsStates: Story = {
  name: "Chart tabs · empty / no selection / loaded",
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("NETWEB");
      const data = backtestChartData();
      return (
        <Frame width={880}>
          <Box style={{ display: "grid", gap: "12px" }}>
            <BacktestChartTabs
              symbols={[]}
              selectedSymbol={null}
              onSymbolSelect={() => undefined}
              zoomValue="all"
              onZoomChange={() => undefined}
              chartDataMap={new Map()}
              selectedTf={null}
              onTfChange={() => undefined}
            />
            <Text size="xs" c="dimmed">Symbols present but none selected → placeholder:</Text>
            <BacktestChartTabs
              symbols={["NETWEB"]}
              selectedSymbol={null}
              onSymbolSelect={setSelected}
              zoomValue="all"
              onZoomChange={() => undefined}
              chartDataMap={new Map([["NETWEB", data]])}
              selectedTf={null}
              onTfChange={() => undefined}
            />
            <Text size="xs" c="dimmed">Selected symbol → real chart:</Text>
            <BacktestChartTabs
              symbols={["NETWEB", "RELIANCE"]}
              selectedSymbol={selected()}
              onSymbolSelect={setSelected}
              zoomValue="all"
              onZoomChange={() => undefined}
              chartDataMap={new Map([["NETWEB", data]])}
              selectedTf={null}
              onTfChange={() => undefined}
            />
          </Box>
        </Frame>
      );
    }),
};

export const TradeChartsLoadedAndEmpty: Story = {
  name: "Per-trade charts · loaded / empty",
  render: () =>
    solidStory(() => {
      const data = backtestChartData();
      return (
        <Frame width={880} height={560}>
          <Box style={{ display: "grid", gap: "12px", height: "100%" }}>
            <BacktestTradeCharts chartData={data} params={{ sl_pct: 1, take_profit_pct: 2 }} strategyType="ORB" symbols={["NETWEB"]} selectedSymbol="NETWEB" onSymbolSelect={() => undefined} />
            <BacktestTradeCharts chartData={{ ...data, trades: [] }} />
          </Box>
        </Frame>
      );
    }),
};

export const LeftPanelResults: Story = {
  name: "Left panel · results",
  render: () =>
    solidStory(() => {
      const [tab, setTab] = createSignal<string | null>("results");
      return (
        <Frame width={520} height={460}>
          <BacktestLeftPanel
            activeTab={tab()}
            setActiveTab={setTab}
            isRunning={false}
            progress={{ current: 0, total: 0, message: "" }}
            results={BT_RESULTS}
            totals={BT_TOTALS}
            selectedChartSymbol="NETWEB"
            sortedResults={BT_RESULTS}
            resultsSortColumn="symbol"
            resultsSortDirection="asc"
            onRowClick={() => undefined}
            onSort={() => undefined}
          />
        </Frame>
      );
    }),
};

export const LeftPanelRunningAndEmpty: Story = {
  name: "Left panel · running / empty results",
  render: () =>
    solidStory(() => {
      const [tab] = createSignal<string | null>("results");
      return (
        <Frame width={520} height={460}>
          <Box style={{ display: "grid", gap: "12px", height: "100%" }}>
            <BacktestLeftPanel
              activeTab={tab()}
              setActiveTab={() => undefined}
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
            <BacktestLeftPanel
              activeTab={tab()}
              setActiveTab={() => undefined}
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
          </Box>
        </Frame>
      );
    }),
};

export const RightRailWithPanel: Story = {
  name: "Right rail · collapsible child",
  parameters: { docs: { description: { story: "Fixed-width rail (440px) holding one collapsible panel; the resize handle is inert unless dragged." } } },
  render: () =>
    solidStory(() => {
      const [width, setWidth] = createSignal(440);
      const [open, setOpen] = createSignal(true);
      return (
        <Frame width={880} height={320}>
          <BacktestRightRail width={width()} onWidthChange={setWidth}>
            <CollapsiblePanel id="edge" title="Edge breakdown" open={open()} onToggle={() => setOpen((v) => !v)}>
              <Box className="p-2"><Text size="xs">Rail content at {width()}px.</Text></Box>
            </CollapsiblePanel>
          </BacktestRightRail>
        </Frame>
      );
    }),
};

const Boom = () => {
  throw new Error("fixture chart crash");
};

export const ChartErrorBoundaryStates: Story = {
  name: "Chart error boundary · normal / crashed",
  parameters: { docs: { description: { story: "A throwing child is contained by the backtest-local boundary; the fallback names the error." } } },
  render: () =>
    solidStory(() => (
      <Frame width={520}>
        <Box style={{ display: "grid", gap: "12px" }}>
          <ChartErrorBoundary>
            <Box className="p-2"><Text size="xs">Healthy chart child</Text></Box>
          </ChartErrorBoundary>
          <ChartErrorBoundary resetKey="fixture-1">
            <Boom />
          </ChartErrorBoundary>
        </Box>
      </Frame>
    )),
};

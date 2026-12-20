import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, For } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import { BacktestChartTabs } from "@/components/backtest/BacktestChartTabs";
import { BacktestEdgePanel } from "@/components/backtest/BacktestEdgePanel";
import { BacktestRightRail } from "@/components/backtest/BacktestRightRail";
import { BacktestSummary } from "@/components/backtest/BacktestSummary";
import { CollapsiblePanel } from "@/components/backtest/CollapsiblePanel";
import {
  RAIL_DEFAULT_WIDTH,
  RAIL_MAX_WIDTH,
  RAIL_MIN_WIDTH,
  type BacktestPanelId,
} from "@/components/backtest/useBacktestLayout";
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
  title: "App/Backtest/Chart Tabs & Right Rail",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "BacktestChartTabs (symbol tab strip, timeframe + zoom selects, chart body) in the 960px chart column and " +
          "BacktestRightRail (resizable 320–760px right column, 440px default) holding the page's collapsible panels. " +
          "Loaded charts use the real lightweight-charts renderer over the frozen NETWEB/SBILIFE sessions in " +
          "BacktestStoryFixtures; timeframe/zoom changes here only move local select signals — BacktestPage refetches " +
          "chart data for a new timeframe in the app.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const SYMBOLS = ["NETWEB", "SBILIFE"];

function chartDataMap() {
  return new Map([
    ["NETWEB", storyChartData("NETWEB")],
    ["SBILIFE", storyChartData("SBILIFE")],
  ]);
}

export const ChartTabsInteractive: Story = {
  name: "Interactive · symbol tabs, timeframe and zoom selects",
  parameters: {
    docs: {
      description: {
        story:
          "Starts on NETWEB / Native TF / All zoom. Clicking a tab or either select moves the local signals and " +
          "re-renders the frozen session for the selected symbol (caption line under the chart). The frozen candles " +
          "do not change with timeframe — no refetch happens in a story.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("NETWEB");
      const [tf, setTf] = createSignal<string>("");
      const [zoom, setZoom] = createSignal<string>("all");
      const dataMap = chartDataMap();
      return (
        <BacktestFrame width={STORY_CHART_WIDTH} height={600}>
          <Box style={{ display: "flex", "flex-direction": "column", gap: "8px", height: "100%", "min-height": 0 }}>
            <Box style={{ flex: "1 1 auto", "min-height": 0, "min-width": 0 }}>
              <BacktestChartTabs
                symbols={SYMBOLS}
                selectedSymbol={selected()}
                onSymbolSelect={setSelected}
                zoomValue={zoom()}
                onZoomChange={setZoom}
                chartDataMap={dataMap}
                selectedTf={tf()}
                onTfChange={(value) => setTf(value ?? "")}
              />
            </Box>
            <Text size="xs" c="dimmed">
              Selected {selected() ?? "(none)"} · TF {tf() === "" ? "Native" : tf()} · zoom {zoom()}
            </Text>
          </Box>
        </BacktestFrame>
      );
    }),
};

export const ChartTabsSbilife5m: Story = {
  name: "Loaded · SBILIFE selected, 5m timeframe, 30D zoom",
  parameters: {
    docs: {
      description: {
        story:
          "Frozen non-default select state: SBILIFE tab selected (its ~₹412 session with the SL marker pair), timeframe " +
          "5m, zoom 30D. Handlers are inert here — the interactive story above owns the live signals.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_CHART_WIDTH} height={560}>
        <BacktestChartTabs
          symbols={SYMBOLS}
          selectedSymbol="SBILIFE"
          onSymbolSelect={() => undefined}
          zoomValue="30d"
          onZoomChange={() => undefined}
          chartDataMap={chartDataMap()}
          selectedTf="5"
          onTfChange={() => undefined}
        />
      </BacktestFrame>
    )),
};

export const ChartTabsLoading: Story = {
  name: "Loading · selected symbol, chart data pending",
  parameters: {
    docs: {
      description: {
        story:
          "NETWEB selected with an empty chartDataMap and chartLoading set: tabs/selects render and the chart body " +
          "shows the loader (isLoading = chartLoading && no cached data for the symbol).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_CHART_WIDTH} height={560}>
        <BacktestChartTabs
          symbols={SYMBOLS}
          selectedSymbol="NETWEB"
          onSymbolSelect={() => undefined}
          zoomValue="all"
          onZoomChange={() => undefined}
          chartDataMap={new Map()}
          chartLoading
          selectedTf=""
          onTfChange={() => undefined}
        />
      </BacktestFrame>
    )),
};

export const ChartTabsEmptySymbols: Story = {
  name: "Empty · no symbols to chart",
  parameters: {
    docs: {
      description: {
        story: "Empty symbols list renders the centred empty surface in the chart column (no tabs, no selects).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_CHART_WIDTH} height={320}>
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
      </BacktestFrame>
    )),
};

export const ChartTabsNoSelection: Story = {
  name: "Empty · symbols present, none selected",
  parameters: {
    docs: {
      description: {
        story:
          "NETWEB is in the run but nothing is selected: the placeholder prompts for a symbol selection. Clicking the " +
          "NETWEB tab selects it and renders its frozen session.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>(null);
      return (
        <BacktestFrame width={STORY_CHART_WIDTH} height={440}>
          <BacktestChartTabs
            symbols={SYMBOLS}
            selectedSymbol={selected()}
            onSymbolSelect={setSelected}
            zoomValue="all"
            onZoomChange={() => undefined}
            chartDataMap={chartDataMap()}
            selectedTf={null}
            onTfChange={() => undefined}
          />
        </BacktestFrame>
      );
    }),
};

// Panel bodies are the real rail components at rail width where cheap
// (summary totals, edge breakdown); the Config/Walk-forward bodies are the
// captions their own groups story in full, so this file stays about the rail.
function RailPanels(props: { initial: Record<BacktestPanelId, boolean> }) {
  const [panels, setPanels] = createSignal(props.initial);
  const toggle = (id: BacktestPanelId) => setPanels((p) => ({ ...p, [id]: !p[id] }));
  return (
    <BacktestRightRail width={STORY_RAIL_WIDTH} onWidthChange={() => undefined}>
      <CollapsiblePanel id="config" title="Config" open={panels().config} onToggle={() => toggle("config")}>
        <Box className="p-2">
          <Text size="xs" c="dimmed">
            ORB Breakout · NETWEB, SBILIFE · 90 days — the full form is storied in Config &amp; Toolbar.
          </Text>
        </Box>
      </CollapsiblePanel>
      <CollapsiblePanel id="results" title="Results" open={panels().results} onToggle={() => toggle("results")}>
        <Box className="p-2">
          <BacktestSummary totals={STORY_TOTALS_POSITIVE} />
          <Text size="xs" c="dimmed">
            {STORY_RESULTS.length} symbols · best NETWEB +₹15,000 net.
          </Text>
        </Box>
      </CollapsiblePanel>
      <CollapsiblePanel id="trades" title="Trades" open={panels().trades} onToggle={() => toggle("trades")}>
        <Box className="p-2">
          <Text size="xs" c="dimmed">
            {STORY_TRADES.length} NETWEB trades — the table is storied in Results.
          </Text>
        </Box>
      </CollapsiblePanel>
      <CollapsiblePanel id="edge" title="Edge AI" open={panels().edge} onToggle={() => toggle("edge")}>
        <BacktestEdgePanel symbol="NETWEB" trades={STORY_TRADES} />
      </CollapsiblePanel>
      <CollapsiblePanel id="walkforward" title="Walk-forward" open={panels().walkforward} onToggle={() => toggle("walkforward")}>
        <Box className="p-2">
          <Text size="xs" c="dimmed">
            Rolling train/test windows — the panel is storied in Walk-Forward Panel.
          </Text>
        </Box>
      </CollapsiblePanel>
    </BacktestRightRail>
  );
}

export const RightRailParkedPanels: Story = {
  name: "Parked · right rail with all panels closed",
  parameters: {
    docs: {
      description: {
        story:
          "Default 440px rail with all five BacktestPage panels parked shut — only headers render " +
          "(Config / Results / Trades / Edge AI / Walk-forward). Headers toggle real local state.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH} height={340}>
        <RailPanels initial={{ config: false, results: false, trades: false, edge: false, walkforward: false, montecarlo: false }} />
      </BacktestFrame>
    )),
};

export const RightRailProductionDefault: Story = {
  name: "Default · right rail production state (Config open, rest parked)",
  parameters: {
    docs: {
      description: {
        story:
          "The useBacktestLayout default panel state at the 440px default rail width — Config open, the rest parked. " +
          "Expand Results/Edge AI to see the real summary and edge bodies mounted at rail width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH} height={640}>
        <RailPanels initial={{ config: true, results: false, trades: false, edge: false, walkforward: false, montecarlo: false }} />
      </BacktestFrame>
    )),
};

export const RightRailWidths: Story = {
  name: "Loaded · rail at minimum, default and maximum widths",
  parameters: {
    docs: {
      description: {
        story:
          "The rail at RAIL_MIN_WIDTH (320px), RAIL_DEFAULT_WIDTH (440px) and RAIL_MAX_WIDTH (760px) from " +
          "useBacktestLayout, each holding one open panel. Widths are frozen props here, so the drag handle is inert.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const specimens = [
        { label: "Minimum", width: RAIL_MIN_WIDTH, id: "config" as BacktestPanelId, title: "Config" },
        { label: "Default", width: RAIL_DEFAULT_WIDTH, id: "results" as BacktestPanelId, title: "Results" },
        { label: "Maximum", width: RAIL_MAX_WIDTH, id: "trades" as BacktestPanelId, title: "Trades" },
      ];
      return (
        <BacktestFrame width={STORY_CHART_WIDTH}>
          <Stack gap="md">
            <For each={specimens}>
              {(specimen) => (
                <Box style={{ display: "grid", gap: "4px", "min-width": 0 }}>
                  <Text size="xs" c="dimmed">
                    {specimen.label} — {specimen.width}px
                  </Text>
                  <Box style={{ width: `${Math.min(specimen.width + 32, STORY_CHART_WIDTH)}px`, "max-width": "100%", height: "118px", "min-width": 0 }}>
                    <BacktestRightRail width={specimen.width} onWidthChange={() => undefined}>
                      <CollapsiblePanel id={specimen.id} title={specimen.title} open onToggle={() => undefined}>
                        <Box className="p-2">
                          <Text size="xs">Rail content at {specimen.width}px.</Text>
                        </Box>
                      </CollapsiblePanel>
                    </BacktestRightRail>
                  </Box>
                </Box>
              )}
            </For>
          </Stack>
        </BacktestFrame>
      );
    }),
};

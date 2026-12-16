import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, For } from "solid-js";
import { Box, Text } from "@/ui";
import { BacktestChartTabs } from "@/components/backtest/BacktestChartTabs";
import { BacktestRightRail } from "@/components/backtest/BacktestRightRail";
import { CollapsiblePanel } from "@/components/backtest/CollapsiblePanel";
import {
  RAIL_DEFAULT_WIDTH,
  RAIL_MAX_WIDTH,
  RAIL_MIN_WIDTH,
  type BacktestPanelId,
} from "@/components/backtest/useBacktestLayout";
import { solidStory } from "@/stories/solidStory";
import { backtestChartData, Frame } from "./fixtures";

const meta: Meta = {
  title: "App/Backtest/Chart Tabs & Right Rail",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "BacktestChartTabs (symbol tab strip, timeframe select, zoom select, chart body) and BacktestRightRail " +
          "(fixed-width resizable right column) over frozen fixture props. " +
          "Loaded charts use the real lightweight-charts renderer in the browser, exactly as in Charts & Panels " +
          "(tests stub TradingViewChart because jsdom has no canvas — the story does not stub it) and reuse " +
          "backtestChartData() from ./fixtures. Already covered in Charts & Panels and not duplicated here: the " +
          "empty-symbols state, the symbols-present-but-none-selected placeholder, and a single 440px right rail. " +
          "Timeframe/zoom changes here only move the local select signals — in the app BacktestPage refetches " +
          "chart data for the new timeframe; the frozen candles do not change.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const SYMBOLS = ["NETWEB", "SBILIFE"];

function chartDataMap() {
  return new Map([
    ["NETWEB", backtestChartData("NETWEB")],
    ["SBILIFE", backtestChartData("SBILIFE")],
  ]);
}

export const SymbolTabsNetwebNative: Story = {
  name: "Chart tabs · NETWEB selected · Native TF · All zoom",
  parameters: {
    docs: {
      description: {
        story: "NETWEB tab selected (SBILIFE unselected beside it), timeframe at its Native cleared state (\"\"), zoom All.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const dataMap = chartDataMap();
      return (
        <Frame width={880} height={440}>
          <BacktestChartTabs
            symbols={SYMBOLS}
            selectedSymbol="NETWEB"
            onSymbolSelect={() => undefined}
            zoomValue="all"
            onZoomChange={() => undefined}
            chartDataMap={dataMap}
            selectedTf=""
            onTfChange={() => undefined}
          />
        </Frame>
      );
    }),
};

export const SymbolTabsSbilife5m: Story = {
  name: "Chart tabs · SBILIFE selected · 5m TF · 30D zoom",
  parameters: {
    docs: {
      description: {
        story: "SBILIFE tab selected (NETWEB unselected beside it), timeframe 5m (\"5\"), zoom 30D (\"30d\").",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const dataMap = chartDataMap();
      return (
        <Frame width={880} height={440}>
          <BacktestChartTabs
            symbols={SYMBOLS}
            selectedSymbol="SBILIFE"
            onSymbolSelect={() => undefined}
            zoomValue="30d"
            onZoomChange={() => undefined}
            chartDataMap={dataMap}
            selectedTf="5"
            onTfChange={() => undefined}
          />
        </Frame>
      );
    }),
};

export const ChartTabsInteractive: Story = {
  name: "Chart tabs · interactive symbol / 15m TF / 7D zoom",
  parameters: {
    docs: {
      description: {
        story:
          "Starts at SBILIFE with the 15m timeframe (\"15\") and 7D zoom (\"7d\") so that select state is visible " +
          "on load; clicking a tab or either select moves the local signals (caption line under the chart). " +
          "Switching timeframes does not refetch — the frozen candles stay, only the select value moves.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("SBILIFE");
      const [tf, setTf] = createSignal<string>("15");
      const [zoom, setZoom] = createSignal<string>("7d");
      const dataMap = chartDataMap();
      return (
        <Frame width={880} height={480}>
          <Box style={{ display: "flex", "flex-direction": "column", gap: "8px", height: "100%" }}>
            <Box style={{ flex: "1 1 auto", "min-height": 0 }}>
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
              Selected {selected()} · TF {tf() === "" ? "Native" : tf()} · zoom {zoom()}
            </Text>
          </Box>
        </Frame>
      );
    }),
};

export const ChartTabsLoading: Story = {
  name: "Chart tabs · selected but chart data loading",
  parameters: {
    docs: {
      description: {
        story:
          "NETWEB selected with an empty chartDataMap and chartLoading set — the tabs/selects render and the " +
          "chart body shows the loader (isLoading is chartLoading && no cached data for the symbol).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} height={440}>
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
      </Frame>
    )),
};

const RAIL_PANELS: Array<{ id: BacktestPanelId; title: string }> = [
  { id: "config", title: "Config" },
  { id: "results", title: "Results" },
  { id: "trades", title: "Trades" },
  { id: "edge", title: "Edge AI" },
  { id: "walkforward", title: "Walk-forward" },
];

function PanelsRail(props: { width: number; initial: Record<BacktestPanelId, boolean> }) {
  const [panels, setPanels] = createSignal(props.initial);
  const toggle = (id: BacktestPanelId) => setPanels((p) => ({ ...p, [id]: !p[id] }));
  return (
    <BacktestRightRail width={props.width} onWidthChange={() => undefined}>
      <For each={RAIL_PANELS}>
        {(panel) => (
          <CollapsiblePanel id={panel.id} title={panel.title} open={panels()[panel.id]} onToggle={() => toggle(panel.id)}>
            <Box className="p-2">
              <Text size="xs">{panel.title} panel body — parked-panel specimen only, no backtest runs here.</Text>
            </Box>
          </CollapsiblePanel>
        )}
      </For>
    </BacktestRightRail>
  );
}

export const RightRailWidths: Story = {
  name: "Right rail · collapsed 320px / default 440px / expanded 760px",
  parameters: {
    docs: {
      description: {
        story:
          "The rail at its three reference widths — minimum (\"collapsed\"), default and maximum — from " +
          "useBacktestLayout's RAIL_MIN_WIDTH / RAIL_DEFAULT_WIDTH / RAIL_MAX_WIDTH. Widths are frozen props " +
          "here, so the drag handle is inert; each specimen holds one open collapsible panel.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const specimens = [
        { label: "Collapsed (minimum)", width: RAIL_MIN_WIDTH, id: "config" as BacktestPanelId, title: "Config" },
        { label: "Default", width: RAIL_DEFAULT_WIDTH, id: "results" as BacktestPanelId, title: "Results" },
        { label: "Expanded (maximum)", width: RAIL_MAX_WIDTH, id: "trades" as BacktestPanelId, title: "Trades" },
      ];
      return (
        <Frame width={880}>
          <Box style={{ display: "grid", gap: "12px" }}>
            <For each={specimens}>
              {(specimen) => (
                <Box style={{ display: "grid", gap: "4px" }}>
                  <Text size="xs" c="dimmed">
                    {specimen.label} — {specimen.width}px
                  </Text>
                  <Box style={{ height: "120px" }}>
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
          </Box>
        </Frame>
      );
    }),
};

export const RightRailParkedPanels: Story = {
  name: "Right rail · all panels parked (closed)",
  parameters: {
    docs: {
      description: {
        story:
          "Default-width rail with all five BacktestPage panels parked shut — only headers render (" +
          "Config / Results / Trades / Edge AI / Walk-forward). Headers toggle local state only.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} height={320}>
        <PanelsRail
          width={RAIL_DEFAULT_WIDTH}
          initial={{ config: false, results: false, trades: false, edge: false, walkforward: false }}
        />
      </Frame>
    )),
};

export const RightRailDefaultPanels: Story = {
  name: "Right rail · production default (Config open, rest parked)",
  parameters: {
    docs: {
      description: {
        story:
          "Default-width rail at the useBacktestLayout default panel state — Config open, Results / Trades / " +
          "Edge AI / Walk-forward parked shut. Headers toggle local state only.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} height={320}>
        <PanelsRail
          width={RAIL_DEFAULT_WIDTH}
          initial={{ config: true, results: false, trades: false, edge: false, walkforward: false }}
        />
      </Frame>
    )),
};

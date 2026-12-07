import type { Meta, StoryObj } from "@storybook/html-vite";
import type { JSX } from "solid-js";
import { Box, UIProvider } from "@/ui";
import { TradingChart } from "@/components/chart/TradingChart";
import type { ChartInput } from "@/utils/chart/types";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const FIXTURE_LABEL = "frozen NIFTY intraday candles · 20 Nov 2026 · echarts loads lazily in the browser";

/**
 * Dark provider frame, mirroring the replay stories: @/ui colour-scheme reads
 * stay deterministic and the imperative chart gets a sized flex box to fill.
 */
function Frame(props: { height?: number; children: JSX.Element }): JSX.Element {
  return (
    <UIProvider forceColorScheme="dark">
      <Box
        style={{
          display: "flex",
          "flex-direction": "column",
          height: `${props.height ?? 380}px`,
          "min-height": 0,
          border: "1px solid var(--color-fin-border)",
          "border-radius": "4px",
          "background-color": "var(--color-fin-surface)",
          "max-width": "100%",
          "min-width": 0,
        }}
      >
        {props.children}
      </Box>
    </UIProvider>
  );
}

const meta: Meta = {
  title: "Charts/Common/TradingChart",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The imperative ECharts candlestick host from src/components/chart/TradingChart.tsx: it lazy-loads " +
          "ECharts, builds its option from a ChartInput via buildChartOption, and exposes zoom/trade-click " +
          "through an imperative ref handle. It is also shown indirectly inside the replay chart stories; " +
          "these specimens render the component itself from a frozen ChartInput — the same fixture shape its " +
          "unit tests inject (which stub loadEcharts/buildChartOption only because jsdom has no canvas). " +
          "Loading swaps the canvas for a centred Loader and never builds an option; empty candles leave " +
          "the container blank. There is no live fetch: all candles are props.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const bar = (time: string, open: number, high: number, low: number, close: number, volume: number) => ({
  time,
  date: "2026-11-20",
  time_str: time,
  open,
  high,
  low,
  close,
  volume,
});

const INPUT: ChartInput = {
  title: "NIFTY · 20 Nov 2026",
  candles: [
    bar("09:15", 23412.4, 23448.7, 23402.1, 23438.5, 182400),
    bar("09:30", 23438.5, 23466.2, 23421.8, 23458.9, 146700),
    bar("09:45", 23458.9, 23472.4, 23440.3, 23462.5, 121300),
    bar("10:00", 23462.5, 23481.6, 23449.2, 23474.8, 138900),
    bar("10:15", 23474.8, 23492.3, 23461.7, 23484.2, 165200),
    bar("10:30", 23484.2, 23495.1, 23470.4, 23479.6, 119800),
    bar("10:45", 23479.6, 23488.0, 23452.9, 23460.3, 154600),
    bar("11:00", 23460.3, 23469.5, 23443.8, 23455.1, 132700),
  ],
  trades: [],
  overlays: [],
  emaData: [],
  showVolume: true,
  showDataZoomSlider: false,
  showLegend: false,
  isDark: true,
};

export const Loaded: Story = {
  name: "Loaded candles",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="TradingChart · loaded" detail={FIXTURE_LABEL} meta="candlestick + volume, dark theme" testId="story-tradingchart-loaded-frame">
          <Frame>
            <TradingChart input={INPUT} />
          </Frame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const Loading: Story = {
  name: "Loading",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="TradingChart · loading" detail={FIXTURE_LABEL} meta="Loader owns the box; no option is built" testId="story-tradingchart-loading-frame">
          <Frame height={420}>
            <TradingChart input={INPUT} isLoading />
          </Frame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const Empty: Story = {
  name: "Empty candles",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="TradingChart · empty" detail={FIXTURE_LABEL} meta="no candles — blank container, no option pushed" testId="story-tradingchart-empty-frame">
          <Frame height={260}>
            <TradingChart input={{ ...INPUT, candles: [] }} />
          </Frame>
        </DemoPanel>
      </DemoStack>
    )),
};

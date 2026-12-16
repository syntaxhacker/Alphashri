import type { Meta, StoryObj } from "@storybook/html-vite";
import type { JSX } from "solid-js";
import { Box, Stack } from "@/ui";
import { TradingChart } from "@/components/chart/TradingChart";
import type { ChartInput } from "@/utils/chart/types";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "./storyFrame";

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
          "Props: `isLoading` swaps the canvas for a centred Loader and never builds an option; empty candles " +
          "leave the container blank. There is no live fetch: all candles are props.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

/**
 * TradingChart's root is `flex-1 min-h-0 w-full`: it only gets a height
 * inside a flex-column parent with a bound height (its Replay host pattern).
 * A plain block frame collapses it to 0px — the pane below is that contract.
 */
function ChartPane(props: { height?: number; children: JSX.Element }): JSX.Element {
  return (
    <Box
      style={{
        display: "flex",
        "flex-direction": "column",
        height: `${props.height ?? 420}px`,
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
  );
}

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

const CANDLES = [
  bar("09:15", 23412.4, 23448.7, 23402.1, 23438.5, 182400),
  bar("09:30", 23438.5, 23466.2, 23421.8, 23458.9, 146700),
  bar("09:45", 23458.9, 23472.4, 23440.3, 23462.5, 121300),
  bar("10:00", 23462.5, 23481.6, 23449.2, 23474.8, 138900),
  bar("10:15", 23474.8, 23492.3, 23461.7, 23484.2, 165200),
  bar("10:30", 23484.2, 23495.1, 23470.4, 23479.6, 119800),
  bar("10:45", 23479.6, 23488.0, 23452.9, 23460.3, 154600),
  bar("11:00", 23460.3, 23469.5, 23443.8, 23455.1, 132700),
];

const INPUT: ChartInput = {
  title: "NIFTY · 20 Nov 2026",
  candles: CANDLES,
  trades: [],
  overlays: [],
  emaData: [],
  showVolume: true,
  showDataZoomSlider: false,
  showLegend: false,
  isDark: true,
};

/** One closed ORB trade + one open position, anchored to real candle indices. */
const INPUT_WITH_TRADES: ChartInput = {
  ...INPUT,
  trades: [
    {
      id: 1,
      entry_price: 23438.5,
      exit_price: 23492.3,
      entry_time: "2026-11-20T09:30:00",
      exit_time: "2026-11-20T10:15:00",
      exit_reason: "TP",
      quantity: 50,
      side: "BUY",
      pnl: 2690,
      costs: 42,
      stop_loss: 23402.1,
      take_profit: 23492.3,
      candle_idx: 1,
      exit_candle_idx: 4,
    },
  ],
  livePosition: {
    entry_price: 23479.6,
    entry_time: "2026-11-20T10:30:00",
    current_price: 23455.1,
    quantity: 50,
    side: "BUY",
    stop_loss: 23443.8,
    take_profit: 23540,
  } as ChartInput["livePosition"],
};

export const Loaded: Story = {
  name: "Loaded candles · with trades & open position",
  parameters: {
    docs: {
      description: {
        story:
          "Frozen NIFTY intraday candles (20 Nov 2026) at a real 1180×420 chart-pane size: plain candles + volume first, then the same input carrying one closed trade (entry/exit markers, SL/TP lines) and a live position line (EMA/RSI overlays are exercised through their consuming pages).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180}>
        <Stack gap="md">
          <Section label="Candles + volume" note="Frozen NIFTY intraday · 20 Nov 2026 · dark theme · echarts loads lazily in the browser">
            <ChartPane height={420}>
              <TradingChart input={INPUT} />
            </ChartPane>
          </Section>
          <Section label="Closed trade markers + live position" note="BUY 50 · entry 09:30 at 23,438.5 · exit TP 10:15 at 23,492.3 · open BUY below">
            <ChartPane height={420}>
              <TradingChart input={INPUT_WITH_TRADES} />
            </ChartPane>
          </Section>
        </Stack>
      </Frame>
    )),
};

export const LoadingAndEmpty: Story = {
  name: "Loading · empty candles",
  parameters: {
    docs: {
      description: {
        story:
          "The two non-loaded states side by side in labelled sections: `isLoading` owns the box with a centred Loader and builds no option; empty candles leave a blank bordered container (no placeholder copy — that is the component's real behaviour).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180}>
        <Stack gap="md">
          <Section label="Loading" note="Loader owns the box; no option is built">
            <ChartPane height={420}>
              <TradingChart input={INPUT} isLoading />
            </ChartPane>
          </Section>
          <Section label="Empty candles" note="No candles — blank container, no option pushed">
            <ChartPane height={300}>
              <TradingChart input={{ ...INPUT, candles: [] }} />
            </ChartPane>
          </Section>
        </Stack>
      </Frame>
    )),
};

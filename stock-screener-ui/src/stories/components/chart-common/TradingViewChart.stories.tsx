import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Stack } from "@/ui";
import { TradingViewChart } from "@/components/chart/TradingViewChart";
import type { ReplayCandle } from "@/types/replay";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "./storyFrame";

const meta: Meta = {
  title: "Charts/Common/TradingViewChart",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The lightweight-charts host from src/components/chart/TradingViewChart.tsx: pure candle/trade/overlay " +
          "props in, imperative canvas out, sized by a ResizeObserver (or the fixed height prop). Its unit " +
          "tests mock lightweight-charts because jsdom has no canvas; in the Storybook browser the real library " +
          "paints, exactly as the direct PatternTradingViewChart specimen under Patterns/Chart Body and Toolbar " +
          "already does with the same library. There is no loading prop or surface on this component — callers " +
          "own loading chrome — so no loading story exists; empty candles still create the chart and push empty " +
          "series. Overlay props (EMA, RSI, mark lines, markers) are exercised through their consuming pages.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

/**
 * Frozen 1-minute NIFTY session slice: 120 bars from the 09:15 open
 * (09:15–11:14 IST), timestamps in the naive IST wall-clock shape every
 * real consumer passes (`YYYY-MM-DD HH:MM:SS`, pinned to IST by
 * `toEpochSeconds`). A handful of bars reads as a sliver at any realistic
 * bar spacing; a session slice is what the consuming pages actually show.
 */
const CANDLES: ReplayCandle[] = Array.from({ length: 120 }, (_, i) => {
  const open = 25700 + Math.sin(i / 9) * 18 + i * 0.35;
  const close = open + Math.sin(i / 5) * 7 + (i % 7 === 3 ? -6 : 5);
  const totalMinutes = 9 * 60 + 15 + i;
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, "0");
  const mm = String(totalMinutes % 60).padStart(2, "0");
  return {
    time: `2026-10-12 ${hh}:${mm}:00`,
    open: +open.toFixed(2),
    high: +(Math.max(open, close) + 6).toFixed(2),
    low: +(Math.min(open, close) - 6).toFixed(2),
    close: +close.toFixed(2),
    volume: 900 + ((i * 137) % 800),
  };
});

/** Deliberate 1024×340 chart-pane box: the component sizes to its host. */
function ChartBox(props: { height?: number; testId?: string; children: import("solid-js").JSX.Element }) {
  return (
    <Box
      data-testid={props.testId}
      style={{
        height: `${props.height ?? 340}px`,
        "min-height": 0,
        border: "1px solid var(--color-fin-border)",
        "border-radius": "4px",
        "background-color": "var(--color-fin-surface)",
        "max-width": "100%",
        "min-width": 0,
        overflow: "hidden",
      }}
    >
      {props.children}
    </Box>
  );
}

export const LoadedCandlesAndLine: Story = {
  name: "Loaded candles · close-price line",
  parameters: {
    docs: {
      description: {
        story:
          "Frozen NIFTY 1-minute candles (12 Oct 2026, 120 bars from the 09:15 open) in two labelled sections at a real 1024×340 pane: the default candlestick + volume series, then the same candles as a close-price line (`chartType=\"line\"`).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1024}>
        <Stack gap="md">
          <Section label="Candlestick + volume" note="Frozen NIFTY 1-minute candles · 12 Oct 2026 · lightweight-charts canvas, no network">
            <ChartBox testId="story-tradingviewchart-loaded-frame">
              <TradingViewChart candles={CANDLES} height={320} leftOffsetBars={3} />
            </ChartBox>
          </Section>
          <Section label="Close-price line" note="chartType=line over the same frozen candles">
            <ChartBox testId="story-tradingviewchart-line-frame">
              <TradingViewChart candles={CANDLES} chartType="line" height={320} leftOffsetBars={3} />
            </ChartBox>
          </Section>
        </Stack>
      </Frame>
    )),
};

export const Empty: Story = {
  name: "Empty candles",
  parameters: {
    docs: {
      description: {
        story:
          "No candles: the engine surface is created (axes/grid paint) but both series stay empty — the component's real empty behaviour, with no fabricated placeholder copy.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1024}>
        <Section label="Empty candles" note="Chart created, empty series pushed · callers own loading/empty chrome">
          <ChartBox testId="story-tradingviewchart-empty-frame">
            <TradingViewChart candles={[]} height={320} />
          </ChartBox>
        </Section>
      </Frame>
    )),
};

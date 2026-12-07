import type { Meta, StoryObj } from "@storybook/html-vite";
import type { JSX } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import { TradingViewChart } from "@/components/chart/TradingViewChart";
import type { ReplayCandle } from "@/types/replay";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const FIXTURE_LABEL = "frozen NIFTY 1-minute candles · 12 Oct 2026 · lightweight-charts canvas, no network";

function Frame(props: { children: JSX.Element }): JSX.Element {
  return (
    <Box
      style={{
        height: "340px",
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

const bar = (minute: number, open: number, high: number, low: number, close: number, volume: number): ReplayCandle => ({
  time: `2026-10-12 09:${String(minute).padStart(2, "0")}:00`,
  open,
  high,
  low,
  close,
  volume,
});

const CANDLES: ReplayCandle[] = [
  bar(15, 25700, 25720, 25690, 25710, 1000),
  bar(16, 25710, 25730, 25700, 25725, 1200),
  bar(17, 25725, 25728, 25705, 25708, 900),
  bar(18, 25708, 25735, 25702, 25732, 1400),
  bar(19, 25732, 25745, 25720, 25724, 1100),
  bar(20, 25724, 25752, 25718, 25748, 1600),
  bar(21, 25748, 25755, 25730, 25736, 1000),
  bar(22, 25736, 25760, 25728, 25758, 1500),
];

export const LoadedCandles: Story = {
  name: "Loaded candles",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="TradingViewChart · loaded candles" detail={FIXTURE_LABEL} meta="candlestick + volume series, fixed height" testId="story-tradingviewchart-loaded-frame">
          <Frame>
            <TradingViewChart candles={CANDLES} height={320} />
          </Frame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const LoadedLine: Story = {
  name: "Loaded close-price line",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="TradingViewChart · close-price line" detail={FIXTURE_LABEL} meta="chartType=line, same frozen candles" testId="story-tradingviewchart-line-frame">
          <Frame>
            <TradingViewChart candles={CANDLES} chartType="line" height={320} />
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
        <DemoPanel title="TradingViewChart · empty" detail={FIXTURE_LABEL} meta="chart created, empty series pushed" testId="story-tradingviewchart-empty-frame">
          <Stack gap="sm">
            <Text size="xs" c="dimmed">
              No candles: the engine surface is created but both series stay empty.
            </Text>
            <Frame>
              <TradingViewChart candles={[]} height={320} />
            </Frame>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

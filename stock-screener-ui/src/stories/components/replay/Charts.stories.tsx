import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import { ReplayChart } from "@/components/replay/ReplayChart";
import { ReplayMainView } from "@/components/replay/ReplayMainView";
import ReplayChartHost from "@/components/replay/core/ReplayChartHost";
import type { ReplayChartOptions } from "@/types/replay";
import { solidStory } from "@/stories/solidStory";
import { Frame, REPLAY_CANDLES, REPLAY_CHART_OPTIONS, REPLAY_TRADES, TICK_BARS, TICK_T0 } from "./fixtures";

const meta: Meta = {
  title: "App/Replay/Charts",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Replay chart surfaces over one frozen NETWEB session. Loaded charts use the real chart renderers in the browser (ECharts via TradingChart; lightweight-charts via ReplayChartHost) — " +
          "their unit tests stub/map those boundaries because jsdom has no canvas. ReplayConfigBar and ReplayPage are excluded: the config bar fetches bots, holidays and saved configs on mount and searches symbols, " +
          "and the page composes that bar with the SSE-driven replay state hook, so neither has a prop surface to freeze. The loaded chart+log composition is shown through ReplayMainView instead.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const OR_LEVELS = [{ strategy: "ORB", symbol: "NETWEB", or_high: 2512, or_low: 2496, or_range_pct: 0.64, from_index: 0, to_index: 4 }];
const PIVOT_LEVELS = [{ strategy: "S/R Breakout", symbol: "NETWEB", pp: 2504, r1: 2528, s1: 2484, r2: 2552, s2: 2464, from_index: 0, to_index: 11 }];

export const ReplayChartLoaded: Story = {
  name: "Replay chart · loaded",
  parameters: { docs: { description: { story: "Symbol badge, timeframe presets and level switches are signal-driven; one highlighted TP trade." } } },
  render: () =>
    solidStory(() => {
      const [symbol, setSymbol] = createSignal("NETWEB");
      const [options, setOptions] = createSignal<ReplayChartOptions>({ ...REPLAY_CHART_OPTIONS });
      return (
        <Frame width={880} height={460}>
          <ReplayChart
            candlesBySymbol={{ NETWEB: REPLAY_CANDLES }}
            trades={REPLAY_TRADES}
            orLevels={OR_LEVELS}
            pivotLevels={PIVOT_LEVELS}
            high52wLevels={[]}
            emaData={{}}
            selectedSymbol={symbol()}
            setSelectedSymbol={setSymbol}
            chartOptions={options()}
            setChartOptions={(patch) => setOptions((o) => ({ ...o, ...patch }))}
            highlightedTradeId={1}
            onTradeClick={() => undefined}
          />
        </Frame>
      );
    }),
};

export const ReplayChartEmpty: Story = {
  name: "Replay chart · empty",
  render: () =>
    solidStory(() => (
      <Frame width={880} height={260}>
        <ReplayChart
          candlesBySymbol={{}}
          trades={[]}
          orLevels={[]}
          pivotLevels={[]}
          high52wLevels={[]}
          emaData={{}}
          selectedSymbol=""
          setSelectedSymbol={() => undefined}
          chartOptions={REPLAY_CHART_OPTIONS}
          setChartOptions={() => undefined}
          highlightedTradeId={null}
        />
      </Frame>
    )),
};

export const MainViewLoaded: Story = {
  name: "Main view · chart + trade log",
  render: () =>
    solidStory(() => {
      const [filter, setFilter] = createSignal<string | null>(null);
      const chartRef = { current: null as { zoomToTrade: (entryTime: string, exitTime: string) => void } | null };
      return (
        <Frame width={1120} height={520}>
          <ReplayMainView
            candlesBySymbol={{ NETWEB: REPLAY_CANDLES }}
            trades={REPLAY_TRADES}
            orLevels={OR_LEVELS}
            pivotLevels={PIVOT_LEVELS}
            high52wLevels={[]}
            emaData={{}}
            selectedSymbol="NETWEB"
            setSelectedSymbol={() => undefined}
            chartOptions={REPLAY_CHART_OPTIONS}
            setChartOptions={() => undefined}
            highlightedTradeId={1}
            strategyFilter={filter()}
            setStrategyFilter={setFilter}
            isRunning={false}
            chartRef={chartRef}
            onTradeClick={() => undefined}
            onTradeRowClick={() => undefined}
          />
        </Frame>
      );
    }),
};

export const MainViewEmpty: Story = {
  name: "Main view · empty",
  render: () =>
    solidStory(() => {
      const chartRef = { current: null as { zoomToTrade: (entryTime: string, exitTime: string) => void } | null };
      return (
        <Frame width={1120} height={360}>
          <ReplayMainView
            candlesBySymbol={{}}
            trades={[]}
            orLevels={[]}
            pivotLevels={[]}
            high52wLevels={[]}
            emaData={{}}
            selectedSymbol={null}
            setSelectedSymbol={() => undefined}
            chartOptions={REPLAY_CHART_OPTIONS}
            setChartOptions={() => undefined}
            highlightedTradeId={null}
            strategyFilter={null}
            setStrategyFilter={() => undefined}
            isRunning={false}
            chartRef={chartRef}
            onTradeClick={() => undefined}
            onTradeRowClick={() => undefined}
          />
        </Frame>
      );
    }),
};

export const ChartHostLoaded: Story = {
  name: "Core chart host · revealed bars",
  parameters: { docs: { description: { story: "Tick-replay host painted at a fixed clock with OR levels; no playback timer runs in the story." } } },
  render: () =>
    solidStory(() => (
      <Frame width={880} height={420}>
        <Stack gap="xs">
          <ReplayChartHost
            bars={TICK_BARS.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }))}
            subs={[]}
            vwap={[]}
            levels={{ or_high: 2870, or_low: 2855, or_end: TICK_T0 + 900 }}
            trades={[]}
            height={340}
            clock={TICK_T0 + 1200}
            playing={false}
          />
          <Text size="xs" c="dimmed">Clock frozen at +20 min; paused repaint path only.</Text>
        </Stack>
      </Frame>
    )),
};

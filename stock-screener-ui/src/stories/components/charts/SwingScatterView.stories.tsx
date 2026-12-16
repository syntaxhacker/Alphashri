import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Text } from "@/ui";
import { SwingScatterView } from "@/components/market/SwingScatterView";
import type { MarketRow } from "@/types/marketScreener";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, CHART_STAGE_HEIGHT } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { MARKET_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

const meta: Meta = {
  title: "App/Charts/SwingScatterView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Extension × Strength' scatter from src/components/market/SwingScatterView.tsx. " +
          "X is extension vs SMA20 % (clamped ±15%), Y is the 1M-return percentile, marker size follows " +
          "market cap and hue follows above/below SMA50 (grey when SMA50 is missing). Rows without " +
          "close/SMA20/1M return are excluded and counted in the legend; only extreme points carry " +
          "labels (≤3 per corner). Rows-only props: no loading/error surface exists.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const swingStory = (rows: MarketRow[], title: string, detail: string) =>
  solidStory(() => {
    const [picked, setPicked] = createSignal<string | null>(null);
    return (
      <ChartStoryFrame title={title} detail={`${SNAPSHOT_LABEL} · ${detail}`}>
        <Show when={picked()}>
          <Text size="xs" c="dimmed">
            Selected symbol: {picked()}
          </Text>
        </Show>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <SwingScatterView rows={rows} onSymbolClick={setPicked} />
        </ChartStage>
      </ChartStoryFrame>
    );
  });

/** All 18 liquid names carry close/SMA20/1M return, so every point plots. */
export const Populated: Story = {
  name: "Populated · extension vs SMA20 × 1M percentile",
  render: () => swingStory(MARKET_ROWS, "Extension × Strength · NSE snapshot", "18 liquid names"),
};

/** No eligible rows, so the explicit empty message replaces the canvas. */
export const Empty: Story = {
  name: "Empty · no eligible rows",
  render: () => swingStory([], "Extension × Strength · empty", "no SMA20 / 1M return data in the current filter"),
};

/** Rows without SMA50 plot grey and surface the SMA50 n/a legend swatch. */
export const UnknownSma50: Story = {
  name: "Populated · SMA50 unknown plots grey",
  render: () =>
    swingStory(
      MARKET_ROWS.map((row) =>
        ["TCS", "INFY", "KOTAKBANK", "MARUTI"].includes(row.symbol) ? { ...row, sma50: null } : row,
      ),
      "Extension × Strength · SMA50 n/a",
      "TCS · INFY · KOTAKBANK · MARUTI carry no SMA50 (grey, SMA50 n/a)",
    ),
};

/** Rows missing close/SMA20/1M return never plot; the legend counts them excluded. */
export const ExcludedRows: Story = {
  name: "Populated · ineligible rows counted excluded",
  render: () =>
    swingStory(
      [
        ...MARKET_ROWS,
        { ...MARKET_ROWS[0]!, symbol: "NOSMA20", sma20: null },
        { ...MARKET_ROWS[1]!, symbol: "NOP1M", perf1m: null },
      ],
      "Extension × Strength · excluded rows",
      "NOSMA20 + NOP1M are ineligible and counted as excluded",
    ),
};

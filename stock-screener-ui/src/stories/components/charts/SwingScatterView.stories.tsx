import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Text } from "@/ui";
import { SwingScatterView } from "@/components/market/SwingScatterView";
import type { MarketRow } from "@/types/marketScreener";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ChartStage } from "./ChartStage";
import { MARKET_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

type SwingArgs = { scenario: "data" | "empty" };

const meta: Meta<SwingArgs> = {
  title: "App/Components/SwingScatterView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Extension × Strength' scatter from src/components/market/SwingScatterView.tsx. " +
          "X is extension vs SMA20 % (clamped ±15%), Y is the 1M-return percentile, marker size follows " +
          "market cap and hue follows above/below SMA50 (grey when SMA50 is missing). Rows without " +
          "close/SMA20/1M return are excluded and counted in the legend; only extreme points carry " +
          "labels (≤3 per corner).",
      },
    },
  },
  args: { scenario: "data" },
  argTypes: {
    scenario: {
      control: "inline-radio",
      options: ["data", "empty"],
      description: "Frozen rows or the filtered-to-nothing state.",
    },
  },
};
export default meta;
type Story = StoryObj<SwingArgs>;

const swingStory = (rows: MarketRow[], note: string) =>
  solidStory(() => {
    const [picked, setPicked] = createSignal<string | null>(null);
    return (
      <DemoStack width={1024}>
        <DemoPanel
          title="Extension × Strength · NSE snapshot"
          detail={SNAPSHOT_LABEL}
          meta={note}
          testId="story-swing-scatter-frame"
        >
          <Show when={picked()}>
            <Text size="xs" c="dimmed">Selected symbol: {picked()}</Text>
          </Show>
          <ChartStage>
            <SwingScatterView rows={rows} onSymbolClick={setPicked} />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    );
  });

export const Playground: Story = {
  render: (args) =>
    swingStory(
      args.scenario === "data" ? MARKET_ROWS : [],
      "18 liquid names · extension vs SMA20 (x) · 1M percentile (y)",
    ),
};

/** No eligible rows, so the explicit empty message replaces the canvas. */
export const Empty: Story = {
  render: () => swingStory([], "no SMA20 / 1M return data in the current filter"),
};

/** Rows without SMA50 plot grey and surface the SMA50 n/a legend swatch. */
export const UnknownSma50: Story = {
  render: () =>
    swingStory(
      MARKET_ROWS.map((row) =>
        row.sma50 !== null && ["TCS", "INFY", "KOTAKBANK", "MARUTI"].includes(row.symbol)
          ? { ...row, sma50: null }
          : row,
      ),
      "TCS · INFY · KOTAKBANK · MARUTI carry no SMA50 (grey, SMA50 n/a)",
    ),
};

/** Rows missing close/SMA20/1M return never plot; the legend counts them excluded. */
export const ExcludedRows: Story = {
  render: () =>
    swingStory(
      [
        ...MARKET_ROWS,
        { ...MARKET_ROWS[0]!, symbol: "NOSMA20", sma20: null },
        { ...MARKET_ROWS[1]!, symbol: "NOP1M", perf1m: null },
      ],
      "NOSMA20 + NOP1M are ineligible and counted as excluded",
    ),
};

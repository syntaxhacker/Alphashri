import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Text } from "@/ui";
import { RsiAdxScatterView } from "@/components/market/RsiAdxScatterView";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, CHART_STAGE_HEIGHT } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { RSI_ADX_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

const meta: Meta = {
  title: "App/Charts/RsiAdxScatterView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'RSI × ADX' scatter from src/components/market/RsiAdxScatterView.tsx. " +
          "RSI is horizontal, ADX vertical, marker area follows √market cap and hue follows the " +
          "day change on the diverging P&L ramp. Reference lines split weak, trending and " +
          "overbought quadrants. Rows missing either indicator are not plotted. Rows-only props: " +
          "no loading/error surface exists, so the states are populated and empty.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

// Clicking a point reports the symbol in the readout above the stage.
export const Populated: Story = {
  name: "Populated · 12 names across all quadrants",
  render: () =>
    solidStory(() => {
      const [picked, setPicked] = createSignal<string | null>(null);
      return (
        <ChartStoryFrame title="RSI × ADX · NSE snapshot" detail={`${SNAPSHOT_LABEL} · RSI 38–72 · ADX 16–34`}>
          <Show when={picked()}>
            <Text size="xs" c="dimmed">
              Selected symbol: {picked()}
            </Text>
          </Show>
          <ChartStage height={CHART_STAGE_HEIGHT}>
            <RsiAdxScatterView rows={RSI_ADX_ROWS} onSymbolClick={setPicked} />
          </ChartStage>
        </ChartStoryFrame>
      );
    }),
};

/** No row carries both RSI and ADX, so the empty message replaces the canvas. */
export const Empty: Story = {
  name: "Empty · no row carries both indicators",
  render: () =>
    solidStory(() => (
      <ChartStoryFrame title="RSI × ADX · empty" detail={SNAPSHOT_LABEL}>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <RsiAdxScatterView rows={[]} />
        </ChartStage>
      </ChartStoryFrame>
    )),
};

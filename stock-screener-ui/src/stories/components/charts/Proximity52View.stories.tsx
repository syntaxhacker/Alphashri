import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Text } from "@/ui";
import { Proximity52View } from "@/components/market/Proximity52View";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, CHART_STAGE_HEIGHT } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { MARKET_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

const meta: Meta = {
  title: "App/Charts/Proximity52View",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis '52W proximity' view from src/components/market/Proximity52View.tsx. " +
          "Scatter: x = signed gap of close vs the stored 52W high (negative below, 0 at the high at " +
          "the right edge, positive above), y = 1D change %, colour = proximity band (at/above high " +
          "green, ≤1% below teal, ≤3% below amber, else grey), area = √market cap, largest caps carry " +
          "logo overlays. There are no text labels; the tooltip names the row. ETFs and rows missing " +
          "either leg are excluded and counted in the footer. Rows-only props: no loading/error " +
          "surface exists, so the states are populated and empty.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

// Clicking a point reports the symbol in the readout above the stage.
export const Populated: Story = {
  name: "Populated · near-high names hug the 0 line",
  render: () =>
    solidStory(() => {
      const [picked, setPicked] = createSignal<string | null>(null);
      return (
        <ChartStoryFrame title="52W proximity · NSE snapshot" detail={SNAPSHOT_LABEL}>
          <Show when={picked()}>
            <Text size="xs" c="dimmed">
              Selected symbol: {picked()}
            </Text>
          </Show>
          <ChartStage height={CHART_STAGE_HEIGHT}>
            <Proximity52View rows={MARKET_ROWS} onSymbolClick={setPicked} />
          </ChartStage>
        </ChartStoryFrame>
      );
    }),
};

/** No eligible rows (empty universe / all excluded) means nothing to plot. */
export const Empty: Story = {
  name: "Empty · no eligible rows",
  render: () =>
    solidStory(() => (
      <ChartStoryFrame title="52W proximity · empty" detail={SNAPSHOT_LABEL}>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <Proximity52View rows={[]} />
        </ChartStage>
      </ChartStoryFrame>
    )),
};

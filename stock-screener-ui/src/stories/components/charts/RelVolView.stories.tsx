import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Text } from "@/ui";
import { RelVolView } from "@/components/market/RelVolView";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, CHART_STAGE_HEIGHT } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { REL_VOL_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

const meta: Meta = {
  title: "App/Charts/RelVolView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Relative volume' renderer from src/components/market/RelVolView.tsx: " +
          "a lollipop chart ordered by today's volume against its trailing average, with a 2× " +
          "reference line. The track and dot use the diverging P&L ramp while the signed change " +
          "keeps semantic ink. Rows with no finite relative volume are excluded. Rows-only props: " +
          "no loading/error surface exists, so the states are populated and empty.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

// Clicking a lollipop reports the symbol in the readout above the stage.
export const Populated: Story = {
  name: "Populated · top 12 by relative volume",
  render: () =>
    solidStory(() => {
      const [picked, setPicked] = createSignal<string | null>(null);
      return (
        <ChartStoryFrame title="Relative volume · NSE snapshot" detail={`${SNAPSHOT_LABEL} · 1.2× to 4.2×`}>
          <Show when={picked()}>
            <Text size="xs" c="dimmed">
              Selected symbol: {picked()}
            </Text>
          </Show>
          <ChartStage height={CHART_STAGE_HEIGHT}>
            <RelVolView rows={REL_VOL_ROWS} onSymbolClick={setPicked} />
          </ChartStage>
        </ChartStoryFrame>
      );
    }),
};

/** No finite relative-volume reading leaves no lollipops to draw. */
export const Empty: Story = {
  name: "Empty · no relative-volume readings",
  render: () =>
    solidStory(() => (
      <ChartStoryFrame title="Relative volume · empty" detail={SNAPSHOT_LABEL}>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <RelVolView rows={[]} />
        </ChartStage>
      </ChartStoryFrame>
    )),
};

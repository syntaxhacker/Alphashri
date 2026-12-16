import type { Meta, StoryObj } from "@storybook/html-vite";
import { Sector52BreadthView } from "@/components/market/Sector52BreadthView";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, CHART_STAGE_HEIGHT } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { MARKET_AGGREGATES, MARKET_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

const meta: Meta = {
  title: "App/Charts/Sector52BreadthView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Sector 52W' renderer from src/components/market/Sector52BreadthView.tsx: " +
          "one bar per sector showing the share of members within a small distance of their " +
          "52-week high or low, plus the median day change. The toggle switches the measure. " +
          "Universe-level aggregates only — the view reads `aggregates.sector_52w` (backend B8) " +
          "and never re-aggregates filtered rows, so absent aggregates render the empty state " +
          "even with rows present (the earlier story's bug: rows without aggregates).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

// Populated: MARKET_AGGREGATES.sector_52w drives the bars; the near-high/low
// toggle inside the view is live. Rows are the host-threaded snapshot slice.
export const Populated: Story = {
  name: "Populated · backend sector_52w aggregates",
  render: () =>
    solidStory(() => (
      <ChartStoryFrame title="Sector 52-week breadth · NSE snapshot" detail={SNAPSHOT_LABEL}>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <Sector52BreadthView rows={MARKET_ROWS} aggregates={MARKET_AGGREGATES} />
        </ChartStage>
      </ChartStoryFrame>
    )),
};

/** No sector aggregates, so no breadth bars are drawn — rows alone never suffice. */
export const Empty: Story = {
  name: "Empty · aggregates absent",
  render: () =>
    solidStory(() => (
      <ChartStoryFrame title="Sector 52-week breadth · empty" detail={SNAPSHOT_LABEL}>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <Sector52BreadthView rows={[]} />
        </ChartStage>
      </ChartStoryFrame>
    )),
};

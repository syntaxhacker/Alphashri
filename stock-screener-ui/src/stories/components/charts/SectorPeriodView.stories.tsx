import type { Meta, StoryObj } from "@storybook/html-vite";
import { SectorPeriodView } from "@/components/market/SectorPeriodView";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, CHART_STAGE_HEIGHT } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { MARKET_AGGREGATES, MARKET_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

const meta: Meta = {
  title: "App/Charts/SectorPeriodView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Sector × period' renderer from src/components/market/SectorPeriodView.tsx: " +
          "a diverging grid of sector medians for 1D, 1W and 1M performance. Unfiltered it reads the " +
          "backend `aggregates.sector_period` block (universe-level, pre-gate); with " +
          "`hasActiveFilters` it re-aggregates the filtered rows instead, mirroring the backend. " +
          "Absent aggregates on the unfiltered path yield no rows (the earlier story's bug: rows " +
          "without aggregates, which always rendered empty).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

// Populated (unfiltered host path): the backend sector_period block drives the grid.
export const Populated: Story = {
  name: "Populated · backend sector_period aggregates",
  render: () =>
    solidStory(() => (
      <ChartStoryFrame title="Sector × period · NSE snapshot" detail={SNAPSHOT_LABEL}>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <SectorPeriodView rows={MARKET_ROWS} aggregates={MARKET_AGGREGATES} />
        </ChartStage>
      </ChartStoryFrame>
    )),
};

/** Filtered host path: rows are re-aggregated client-side (mirrors backend `_sector_period`). */
export const FilteredRows: Story = {
  name: "Filtered · rows re-aggregated",
  parameters: {
    docs: {
      description: {
        story:
          "hasActiveFilters=true switches the source from aggregates to the filtered rows; the " +
          "filtered note appears in the toolbar and extents recompute over the visible slice.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <ChartStoryFrame title="Sector × period · filtered rows" detail={SNAPSHOT_LABEL}>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <SectorPeriodView rows={MARKET_ROWS} hasActiveFilters />
        </ChartStage>
      </ChartStoryFrame>
    )),
};

/** No aggregates (unfiltered) and no rows leaves the explicit empty grid. */
export const Empty: Story = {
  name: "Empty · no aggregates, no rows",
  render: () =>
    solidStory(() => (
      <ChartStoryFrame title="Sector × period · empty" detail={SNAPSHOT_LABEL}>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <SectorPeriodView rows={[]} />
        </ChartStage>
      </ChartStoryFrame>
    )),
};

import type { Meta, StoryObj } from "@storybook/html-vite";
import { MarketMapView } from "@/components/market/MarketMapView";
import type { MarketSizeMetric } from "@/components/market/marketTreemap";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, CHART_STAGE_HEIGHT } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { MARKET_AGGREGATES, MARKET_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

const meta: Meta = {
  title: "App/Charts/MarketMapView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The flat stock heatmap from src/components/market/MarketMapView.tsx, the first Vis " +
          "renderer. Tile area comes from Size by and the fill from the same metric unless a " +
          "separate Colour by is supplied by the host. The fill's colour domain is the backend " +
          "pre-gate aggregate `aggregates.color_domains[metric]` (from MARKET_AGGREGATES, whose " +
          "per-metric {min,max} bounds are deliberately wider than this 18-row slice's own " +
          "min/max, so the legend shows the backend domain winning); without aggregates the " +
          "component falls back to the visible rows' min/max. Tiles are an ECharts canvas in a " +
          "bounded flex parent. Rows-only props: no loading/error surface, so populated metrics " +
          "plus empty.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const heatmapStory = (sizeBy: MarketSizeMetric, title: string, rows: typeof MARKET_ROWS) =>
  solidStory(() => (
    <ChartStoryFrame title={title} detail={`${SNAPSHOT_LABEL} · backend color_domains · 18 liquid names`}>
      <ChartStage height={CHART_STAGE_HEIGHT}>
        <MarketMapView rows={rows} sizeBy={sizeBy} aggregates={MARKET_AGGREGATES} />
      </ChartStage>
    </ChartStoryFrame>
  ));

/** Default host wiring: size and colour both track day change. */
export const Populated: Story = {
  name: "Populated · sized by day change",
  render: () => heatmapStory("change_pct", "Market heatmap · day change", MARKET_ROWS),
};

/** Area follows market cap while fill stays on the same single metric model. */
export const SizedByMarketCap: Story = {
  name: "Populated · sized by market cap",
  render: () => heatmapStory("market_cap", "Market heatmap · market cap", MARKET_ROWS),
};

/** Area and fill track relative volume (0–8 backend domain). */
export const SizedByRelativeVolume: Story = {
  name: "Populated · sized by relative volume",
  render: () => heatmapStory("relative_volume", "Market heatmap · relative volume", MARKET_ROWS),
};

/** No rows means no drawable tiles, so the canvas is never mounted; aggregates stay universe-level. */
export const Empty: Story = {
  name: "Empty · filtered to nothing",
  render: () => heatmapStory("change_pct", "Market heatmap · empty", []),
};

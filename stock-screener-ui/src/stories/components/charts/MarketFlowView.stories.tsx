import type { Meta, StoryObj } from "@storybook/html-vite";
import { MarketFlowView } from "@/components/market/MarketFlowView";
import type { MarketSnapshotAggregates } from "@/components/market/marketTreemap";
import type { MarketRow } from "@/types/marketScreener";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, CHART_STAGE_HEIGHT } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { INFLOW_ROWS, MARKET_ROWS, OUTFLOW_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

const meta: Meta = {
  title: "App/Charts/MarketFlowView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Money flow' renderer from src/components/market/MarketFlowView.tsx. " +
          "Diverging sector bars read only the backend sector_flow aggregates (unfiltered path): " +
          "bar length is the signed-turnover proxy, the meta line carries the median change, and " +
          "the lists rank inflows and outflows. It is a proxy, never observed buy/sell flow. " +
          "Fixture aggregate values deliberately differ from any sum over the rows passed beside " +
          "them. No loading/error props exist — the states are the aggregate scenarios plus empty.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

// Universe-level sector_flow aggregates. Values are deliberately unlike any
// sum over the rows: Finance signed +6.2bn here while its fixture rows
// trade far larger notionals, so backend-wins bars are provable by eye.
const MIXED_AGGREGATES: MarketSnapshotAggregates = {
  sector_flow: [
    { sector: "Finance", turnover: 48_000_000_000, signed_turnover: 6_200_000_000, positive_turnover: 27_100_000_000, negative_turnover: 20_900_000_000, median_change: 0.84, advances: 41, declines: 18, missing: 2, members: 61 },
    { sector: "Electronic Technology", turnover: 31_500_000_000, signed_turnover: -4_900_000_000, positive_turnover: 13_300_000_000, negative_turnover: 18_200_000_000, median_change: -1.27, advances: 9, declines: 23, missing: 1, stock_count: 34 },
    { sector: "Energy Minerals", turnover: 22_800_000_000, signed_turnover: 1_150_000_000, positive_turnover: 11_975_000_000, negative_turnover: 10_825_000_000, median_change: 0.36, advances: 7, declines: 5, missing: 0, members: 12 },
    { sector: "Process Industries", turnover: 9_400_000_000, signed_turnover: -2_300_000_000, positive_turnover: 3_550_000_000, negative_turnover: 5_850_000_000, median_change: -2.05, advances: 2, declines: 11, missing: 4, members: 17 },
  ],
};

const INFLOW_AGGREGATES: MarketSnapshotAggregates = {
  sector_flow: [
    { sector: "Finance", turnover: 52_000_000_000, signed_turnover: 9_400_000_000, positive_turnover: 30_700_000_000, negative_turnover: 21_300_000_000, median_change: 1.42, advances: 52, declines: 9, missing: 1, members: 61 },
    { sector: "Communications", turnover: 28_000_000_000, signed_turnover: 5_100_000_000, positive_turnover: 16_550_000_000, negative_turnover: 11_450_000_000, median_change: 1.08, advances: 14, declines: 3, missing: 0, stock_count: 18 },
    { sector: "Consumer Durables", turnover: 14_000_000_000, signed_turnover: 1_800_000_000, positive_turnover: 7_900_000_000, negative_turnover: 6_100_000_000, median_change: 0.62, advances: 9, declines: 4, missing: 2, members: 21 },
  ],
};

const OUTFLOW_AGGREGATES: MarketSnapshotAggregates = {
  sector_flow: [
    { sector: "Electronic Technology", turnover: 36_000_000_000, signed_turnover: -8_300_000_000, positive_turnover: 13_850_000_000, negative_turnover: 22_150_000_000, median_change: -1.94, advances: 5, declines: 28, missing: 1, members: 34 },
    { sector: "Process Industries", turnover: 18_000_000_000, signed_turnover: -3_700_000_000, positive_turnover: 7_150_000_000, negative_turnover: 10_850_000_000, median_change: -1.55, advances: 3, declines: 14, missing: 3, stock_count: 19 },
    { sector: "Consumer Non-Durables", turnover: 12_000_000_000, signed_turnover: -1_200_000_000, positive_turnover: 5_400_000_000, negative_turnover: 6_600_000_000, median_change: -0.48, advances: 6, declines: 11, missing: 0, members: 16 },
  ],
};

const flowStory = (
  rows: MarketRow[],
  aggregates: MarketSnapshotAggregates,
  title: string,
  detail: string,
  opts: { initialMode?: "net" | "inflow" | "outflow" | "gross"; currency?: "INR" | "USD" } = {},
) =>
  solidStory(() => (
    <ChartStoryFrame title={title} detail={`${SNAPSHOT_LABEL} · ${detail}`}>
      <ChartStage height={CHART_STAGE_HEIGHT}>
        <MarketFlowView
          rows={rows}
          currency={opts.currency ?? "INR"}
          aggregates={aggregates}
          initialMode={opts.initialMode}
        />
      </ChartStage>
    </ChartStoryFrame>
  ));

/** Mixed signed turnovers: bars grow both ways from the aggregate fixture. */
export const MixedSession: Story = {
  name: "Populated · mixed signed turnover",
  render: () =>
    flowStory(MARKET_ROWS, MIXED_AGGREGATES, "Money flow · sector bars", "signed-turnover bars · median-change meta"),
};

/** Every aggregate signed turnover is positive, so every bar grows right. */
export const InflowSession: Story = {
  name: "Populated · all inflow",
  render: () => flowStory(INFLOW_ROWS, INFLOW_AGGREGATES, "Money flow · inflow session", "all aggregate signed turnovers positive"),
};

/** Every aggregate signed turnover is negative; bars left must not imply observed selling. */
export const OutflowSession: Story = {
  name: "Populated · all outflow",
  render: () => flowStory(OUTFLOW_ROWS, OUTFLOW_AGGREGATES, "Money flow · outflow session", "all aggregate signed turnovers negative"),
};

/** Gross mode: single-sided advancers + decliners magnitude bars from zero. */
export const GrossMode: Story = {
  name: "Populated · gross magnitude mode",
  render: () =>
    flowStory(MARKET_ROWS, MIXED_AGGREGATES, "Money flow · gross mode", "advancers + decliners magnitude", { initialMode: "gross" }),
};

/** The genuine `currency` prop relabels grouping/symbol; amounts stay the frozen fixture notionals. */
export const DollarLabels: Story = {
  name: "Populated · USD currency labels",
  render: () =>
    flowStory(MARKET_ROWS, MIXED_AGGREGATES, "Money flow · USD labels", "currency prop switches symbol/grouping", { currency: "USD" }),
};

/** Empty aggregates have no sectors to draw, so the explicit empty state shows. */
export const Empty: Story = {
  name: "Empty · no sector aggregates",
  render: () => flowStory([], { sector_flow: [] }, "Money flow · empty", "no sector data in the current filter"),
};

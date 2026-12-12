import type { Meta, StoryObj } from "@storybook/html-vite";
import { MarketFlowView } from "@/components/market/MarketFlowView";
import type { MarketSnapshotAggregates } from "@/components/market/marketTreemap";
import type { MarketRow } from "@/types/marketScreener";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ChartStage } from "./ChartStage";
import { INFLOW_ROWS, MARKET_ROWS, OUTFLOW_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

type FlowArgs = {
  scenario: "inflow" | "outflow" | "mixed" | "empty";
  currency: "INR" | "USD";
};

const meta: Meta<FlowArgs> = {
  title: "App/Components/MarketFlowView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Money flow' renderer from src/components/market/MarketFlowView.tsx. " +
          "Diverging sector bars read only the backend sector_flow aggregates: bar length is the " +
          "signed-turnover proxy, the meta line carries the median change, and the lists rank " +
          "inflows and outflows. It is a proxy, never observed buy/sell flow. Fixture aggregate " +
          "values deliberately differ from any sum over the rows passed beside them.",
      },
    },
  },
  args: { scenario: "mixed", currency: "INR" },
  argTypes: {
    scenario: {
      control: "inline-radio",
      options: ["inflow", "outflow", "mixed", "empty"],
      description: "Aggregate fixture slice: all-inflow, all-outflow, mixed or empty aggregates; rows alone never drive the bars.",
    },
    currency: {
      control: "inline-radio",
      options: ["INR", "USD"],
      description: "Amount grouping and symbol for the turnover labels.",
    },
  },
};
export default meta;
type Story = StoryObj<FlowArgs>;

const rowsFor = (args: FlowArgs): MarketRow[] => {
  switch (args.scenario) {
    case "inflow":
      return INFLOW_ROWS;
    case "outflow":
      return OUTFLOW_ROWS;
    case "empty":
      return [];
    default:
      return MARKET_ROWS;
  }
};

// Universe-level sector_flow aggregates (sector, turnover, signed_turnover,
// median_change, advances, declines, missing; members/stock_count optional).
// Values are deliberately unlike any sum over rowsFor(args): Finance signed
// +6.2bn here while its fixture rows trade far larger notionals.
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

const aggregatesFor = (args: FlowArgs): MarketSnapshotAggregates => {
  switch (args.scenario) {
    case "inflow":
      return INFLOW_AGGREGATES;
    case "outflow":
      return OUTFLOW_AGGREGATES;
    case "empty":
      return { sector_flow: [] };
    default:
      return MIXED_AGGREGATES;
  }
};

const flowStory = (args: FlowArgs, note: string, initialMode?: "net" | "inflow" | "outflow" | "gross") =>
  solidStory(() => (
    <DemoStack width={1024}>
      <DemoPanel
        title="Money flow · sector bars"
        detail={SNAPSHOT_LABEL}
        meta={note}
        testId="story-market-flow-frame"
      >
        <ChartStage height={500}>
          <MarketFlowView
            rows={rowsFor(args)}
            currency={args.currency}
            aggregates={aggregatesFor(args)}
            initialMode={initialMode}
          />
        </ChartStage>
      </DemoPanel>
    </DemoStack>
  ));

export const Playground: Story = {
  render: (args) => flowStory(args, "signed-turnover bars · median-change meta · aggregate fixture"),
};

/** Every aggregate signed turnover is positive, so every bar grows right. */
export const InflowSession: Story = {
  render: (args) => flowStory({ ...args, scenario: "inflow" }, "all aggregate signed turnovers positive"),
};

/** Every aggregate signed turnover is negative; bars left must not imply observed selling. */
export const OutflowSession: Story = {
  render: (args) => flowStory({ ...args, scenario: "outflow" }, "all aggregate signed turnovers negative"),
};

export const MixedSession: Story = {
  render: (args) => flowStory({ ...args, scenario: "mixed" }, "aggregate fixture · values distinct from row sums"),
};

/** Gross mode: single-sided advancers + decliners magnitude bars from zero. */
export const GrossMode: Story = {
  render: (args) => flowStory({ ...args, scenario: "mixed" }, "gross magnitude · advancers + decliners", "gross"),
};

/** Empty aggregates have no sectors to draw, so the explicit empty state shows. */
export const Empty: Story = {
  render: (args) => flowStory({ ...args, scenario: "empty" }, "no sector data in the current filter"),
};

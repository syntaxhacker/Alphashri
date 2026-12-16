import type { Meta, StoryObj } from "@storybook/html-vite";
import { OptionAlerts } from "@/components/options/OptionChain/OptionAlerts";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { CHAIN_ROWS, SPOT } from "../shared/fixtures";

const meta: Meta = {
  title: "App/Options/Legacy/Option Alerts",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Smart-money alert timeline derived from the chain: a WALL on a >40% OI build of more " +
          "than 50,000 contracts, a call SQUEEZE when CE OI falls above spot while price rises, " +
          "and a volume spike over 100,000 with >20% OI growth. The OI Analysis story composes " +
          "this panel with the quiet fixture, so only its empty state showed there; the timeline " +
          "rows below cross the same thresholds as the component tests. No API is called.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function contract(marketData: Record<string, number>) {
  return {
    market_data: {
      oi: 0,
      prev_oi: 0,
      volume: 0,
      ltp: 0,
      bid_price: 0,
      ask_price: 0,
      ...marketData,
    },
  };
}

const QUIET_PE = contract({ oi: 100, prev_oi: 100 });

/** One row per detector: wall at 24,000 CE, volume spike at 24,500 CE, squeeze at 25,000 CE. */
const ALERT_ROWS = [
  {
    strike: 24000,
    ce: contract({ oi: 150000, prev_oi: 50000, volume: 60000, ltp: 96, bid_price: 95 }),
    pe: QUIET_PE,
  },
  {
    strike: 24500,
    ce: contract({ oi: 150000, prev_oi: 100000, volume: 200000, ltp: 142, bid_price: 141 }),
    pe: QUIET_PE,
  },
  {
    strike: 25000,
    ce: contract({ oi: 50000, prev_oi: 80000, volume: 30000, ltp: 150, bid_price: 100 }),
    pe: QUIET_PE,
  },
];

function renderAlerts(rows: typeof ALERT_ROWS | typeof CHAIN_ROWS, spot: number | null, title: string) {
  return solidStory(() => (
    <DemoStack width={1180}>
      <DemoPanel title={title} detail={`NIFTY · spot ${spot ?? "—"}`} meta="Derived from the chain rows">
        <OptionAlerts strikeMatrix={rows} spotPrice={spot} />
      </DemoPanel>
    </DemoStack>
  ));
}

export const AlertTimeline: Story = {
  name: "OptionAlerts · timeline (wall / spike / squeeze)",
  parameters: {
    docs: {
      description: {
        story:
          "One row per detector at page width: WALL at 24,000 CE (OI 50k→150k), volume spike at 24,500 CE, SQUEEZE at 25,000 CE.",
      },
    },
  },
  render: () => renderAlerts(ALERT_ROWS, SPOT, "Option alerts · squeeze first"),
};

export const QuietChain: Story = {
  name: "OptionAlerts · quiet chain (waiting state)",
  parameters: {
    docs: {
      description: {
        story: "The frozen fixture chain crosses no threshold: the waiting/empty alert state.",
      },
    },
  },
  render: () => renderAlerts(CHAIN_ROWS, SPOT, "Option alerts · waiting"),
};

export const NoSpot: Story = {
  name: "OptionAlerts · no spot",
  parameters: {
    docs: {
      description: {
        story: "spotPrice null: spot-relative detectors (squeeze/wall vs spot) stay silent, the rest still derive from OI/volume.",
      },
    },
  },
  render: () => renderAlerts(ALERT_ROWS, null, "Option alerts · no spot"),
};

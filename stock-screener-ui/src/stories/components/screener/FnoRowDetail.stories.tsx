import type { Meta, StoryObj } from "@storybook/html-vite";
import { FnoRowDetail } from "@/components/screener/FnoScreenerTab";
import type { FnoScreenerRow } from "@/api/fnoScreener";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const SNAPSHOT_LABEL = "frozen F&O row fixture · payoff computed locally from the leg, no fetch";

// Same row shapes as FnoRowDetail.test.tsx, so the story and the test pin one contract.
const CALL_ROW: FnoScreenerRow = {
  symbol: "RELIANCE",
  spot: 2946,
  d1: 1.25,
  d5: 4.6,
  vol_ratio: 1.4,
  above20: 1,
  setup: "BREAKOUT",
  call: "CE",
  strike: 3000,
  otm_pct: 1.83,
  premium: 45.5,
  cost_lot: 9100,
  breakeven: 3045.5,
  pop: 62,
  delta: 0.55,
  gamma: 0.012,
  theta: -18.5,
  vega: 0.42,
  iv: 22.5,
  oi: 125000,
  volume: 45000,
  spread_pct: 0.8,
  move_2pct_est: 3.4,
};

const PUT_ROW: FnoScreenerRow = {
  ...CALL_ROW,
  symbol: "TCS",
  spot: 4150,
  setup: "BASE",
  call: "4200 PE",
  strike: 4200,
  premium: 32,
  cost_lot: 6400,
  breakeven: 4168,
  pop: 48,
  move_2pct_est: 1.2,
};

const meta: Meta = {
  title: "App/Screener/F&O Row Detail",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "FnoRowDetail, the expandable row panel exported from src/components/screener/" +
          "FnoScreenerTab.tsx: header strip with strike/setup badges and the Δ Γ Θ ν greek " +
          "strip, the local PayoffChartCore curve (ECharts from the bundle, IV converted from " +
          "vol points), and the spot/strike/premium/cost/breakeven/POP metrics rail. The tab " +
          "that owns it is excluded: it fetches via fetchFnoScreener in a createEffect on " +
          "mount and every filter change — see Coverage Notes.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const CallWithExpiry: Story = {
  name: "FnoRowDetail · long CE with expiry",
  parameters: {
    docs: {
      description: {
        story:
          "RELIANCE 3000 CE: expiry drives the ±1σ guides and DTE; the payoff is one bought " +
          "lot leg (lotSize 1 in the detail's leg builder).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="F&O row detail · CE" detail={SNAPSHOT_LABEL} testId="story-fno-detail-ce-frame">
          <FnoRowDetail row={CALL_ROW} expiry="2026-12-24" />
        </DemoPanel>
      </DemoStack>
    )),
};

export const PutFromStrikeLabel: Story = {
  name: "FnoRowDetail · PE from strike label",
  parameters: {
    docs: {
      description: {
        story:
          "TCS row whose API contract label is '4200 PE': the leg type is read from the last " +
          "token, so the detail books a put, not a call.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="F&O row detail · PE" detail={SNAPSHOT_LABEL} testId="story-fno-detail-pe-frame">
          <FnoRowDetail row={PUT_ROW} expiry="2026-12-24" />
        </DemoPanel>
      </DemoStack>
    )),
};

export const NoExpiry: Story = {
  name: "FnoRowDetail · no expiry",
  parameters: {
    docs: {
      description: {
        story:
          "Without an expiry the EXP caption disappears and the payoff core receives no DTE, " +
          "so it hides the ±1σ guides instead of inventing a tenor.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="F&O row detail · no expiry" detail={SNAPSHOT_LABEL} testId="story-fno-detail-noexpiry-frame">
          <FnoRowDetail row={CALL_ROW} />
        </DemoPanel>
      </DemoStack>
    )),
};

import type { Meta, StoryObj } from "@storybook/html-vite";
import { PayoffHeatmap } from "@/components/options/PayoffHeatmap";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { EXPIRY, HEATMAP_LEGS, SPOT } from "../shared/fixtures";

const EXPIRIES = [EXPIRY, "2026-12-31"];
const AS_OF = "2026-11-27";

const meta: Meta = {
  title: "App/Options/Legacy/Payoff Heatmap",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Strike × expiry P&L grid for a two-leg 24,350/24,500 CE debit spread. The colour " +
          "domain is anchored to the leg set; arrow keys move the screen-reader cell mirror. " +
          "The timeframe and quotes are fixture values, with no options API behind them.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const TwoLegSpread: Story = {
  name: "PayoffHeatmap · bull call spread (full width)",
  parameters: {
    docs: {
      description: {
        story: "Strike × expiry P&L grid at full width for buy 24,350 CE / sell 24,500 CE, IV 13.8%, time value on, two expiries.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Payoff heatmap · bull call spread" detail={`NIFTY spot ${SPOT} · 1 lot · IV 13.8%`} meta="Two expiries · time value on">
          <PayoffHeatmap
            legs={HEATMAP_LEGS}
            spot={SPOT}
            expiries={EXPIRIES}
            iv={0.138}
            rangePct={10}
            asOf={AS_OF}
            selectedExpiry={EXPIRY}
            height={420}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const IntrinsicOnly: Story = {
  name: "PayoffHeatmap · intrinsic only (no IV)",
  parameters: {
    docs: {
      description: {
        story: "iv null: intrinsic-only badge and intrinsic P&L cells for the same two legs.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Payoff heatmap · no IV" detail={`NIFTY spot ${SPOT} · same two legs`} meta="Intrinsic-only badge and intrinsic P&L">
          <PayoffHeatmap
            legs={HEATMAP_LEGS}
            spot={SPOT}
            expiries={EXPIRIES}
            iv={null}
            asOf={AS_OF}
            height={420}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const NoExpiries: Story = {
  name: "PayoffHeatmap · no expiries (empty)",
  parameters: {
    docs: {
      description: {
        story: "Empty expiry list: the empty-state affordance, not a crash or a zero grid.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Payoff heatmap · no expiry" detail="Empty expiry list" meta="Empty-state affordance, not a crash">
          <PayoffHeatmap legs={HEATMAP_LEGS} spot={SPOT} expiries={[]} asOf={AS_OF} height={300} />
        </DemoPanel>
      </DemoStack>
    )),
};

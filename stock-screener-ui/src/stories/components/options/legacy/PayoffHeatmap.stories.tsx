import type { Meta, StoryObj } from "@storybook/html-vite";
import { PayoffHeatmap } from "@/components/options/PayoffHeatmap";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { EXPIRY, HEATMAP_LEGS, SPOT } from "../shared/fixtures";

const EXPIRIES = [EXPIRY, "2026-12-31"];
const AS_OF = "2026-11-27";

const meta: Meta = {
  title: "Options/Legacy/Payoff Heatmap",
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
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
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
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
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
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Payoff heatmap · no expiry" detail="Empty expiry list" meta="Empty-state affordance, not a crash">
          <PayoffHeatmap legs={HEATMAP_LEGS} spot={SPOT} expiries={[]} asOf={AS_OF} height={300} />
        </DemoPanel>
      </DemoStack>
    )),
};

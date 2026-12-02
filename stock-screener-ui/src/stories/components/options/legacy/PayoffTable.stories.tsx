import type { Meta, StoryObj } from "@storybook/html-vite";
import { PayoffTable } from "@/components/options/PayoffTable";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { EXPIRY, HEATMAP_LEGS, SPOT } from "../shared/fixtures";

const meta: Meta = {
  title: "Options/Legacy/Payoff Table",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Strike × expiry payoff matrix with IV/range sliders, view switch and per-cell P&L. " +
          "Shares the frozen two-leg spread used by the heatmap; the range and IV controls are live.",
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
        <DemoPanel title="Payoff table · bull call spread" detail={`NIFTY spot ${SPOT} · expiry ${EXPIRY}`} meta="IV 13.8% · range ±10%">
          <PayoffTable legs={HEATMAP_LEGS} spot={SPOT} iv={0.138} rangePct={10} asOf="2026-11-27" height={440} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const IntrinsicOnly: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Payoff table · no IV" detail="Same legs, IV unset" meta="Intrinsic-only cells and note">
          <PayoffTable legs={HEATMAP_LEGS} spot={SPOT} iv={null} asOf="2026-11-27" height={440} />
        </DemoPanel>
      </DemoStack>
    )),
};

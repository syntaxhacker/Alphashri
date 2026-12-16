import type { Meta, StoryObj } from "@storybook/html-vite";
import { PayoffTable } from "@/components/options/PayoffTable";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { EXPIRY, HEATMAP_LEGS, SPOT } from "../shared/fixtures";

const meta: Meta = {
  title: "App/Options/Legacy/Payoff Table",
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
  name: "PayoffTable · bull call spread (full width)",
  parameters: {
    docs: {
      description: {
        story: "Strike × expiry payoff matrix at full width, IV 13.8% and ±10% range; the IV/range sliders and view switch are live.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Payoff table · bull call spread" detail={`NIFTY spot ${SPOT} · expiry ${EXPIRY}`} meta="IV 13.8% · range ±10%">
          <PayoffTable legs={HEATMAP_LEGS} spot={SPOT} iv={0.138} rangePct={10} asOf="2026-11-27" height={440} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const IntrinsicOnly: Story = {
  name: "PayoffTable · intrinsic only (no IV)",
  parameters: {
    docs: {
      description: {
        story: "iv null: intrinsic-only cells and the intrinsic-only note for the same legs.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Payoff table · no IV" detail="Same legs, IV unset" meta="Intrinsic-only cells and note">
          <PayoffTable legs={HEATMAP_LEGS} spot={SPOT} iv={null} asOf="2026-11-27" height={440} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const EmptyLegs: Story = {
  name: "PayoffTable · empty (no legs)",
  parameters: {
    docs: {
      description: {
        story: "No legs: the matrix's empty slot (table-empty testid) instead of a fabricated zero grid.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Payoff table · empty" detail="No legs" meta="Empty slot">
          <PayoffTable legs={[]} spot={SPOT} iv={0.138} rangePct={10} asOf="2026-11-27" height={440} />
        </DemoPanel>
      </DemoStack>
    )),
};

import type { Meta, StoryObj } from "@storybook/html-vite";
import { PayoffChart } from "@/components/options/PremiumTracker/PayoffChart";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { SPOT, TRACKER_LEGS } from "../shared/fixtures";

const meta: Meta = {
  title: "App/Options/Legacy/Payoff Chart",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Paper-setup expiry payoff curve with zero line, breakeven guides and a spot marker. " +
          "Uses the same pure payoff maths as the tracker; the chart library is loaded locally.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const TwoLegSpread: Story = {
  name: "PayoffChart · bull call spread",
  parameters: {
    docs: {
      description: {
        story: "Buy 24,350 CE @142.5 / sell 24,500 CE @68.2 expiry curve: zero line, breakeven guides and spot marker at 24,350 (±8% window).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Payoff chart · 2-leg spread" detail="NIFTY 24,350/24,500 CE · spot 24,350" meta="Range ±8%">
          <PayoffChart legs={TRACKER_LEGS} spot={SPOT} height={220} data-testid="story-payoff-chart" />
        </DemoPanel>
      </DemoStack>
    )),
};

export const NoSpot: Story = {
  name: "PayoffChart · no spot",
  parameters: {
    docs: {
      description: {
        story: "spot null: the window falls back to the first leg strike and no spot marker is drawn.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Payoff chart · no spot" detail="Window falls back to the first leg strike" meta="No spot marker drawn">
          <PayoffChart legs={TRACKER_LEGS} spot={null} height={220} data-testid="story-payoff-chart-nos" />
        </DemoPanel>
      </DemoStack>
    )),
};

export const NoLegs: Story = {
  name: "PayoffChart · empty (no legs)",
  parameters: {
    docs: {
      description: {
        story: "No legs: the add-a-leg affordance instead of a fabricated flat curve.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Payoff chart · empty" detail="No legs added" meta="Add-a-leg affordance">
          <PayoffChart legs={[]} spot={SPOT} height={220} data-testid="story-payoff-chart-empty" />
        </DemoPanel>
      </DemoStack>
    )),
};

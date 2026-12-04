import type { Meta, StoryObj } from "@storybook/html-vite";
import { PayoffChart } from "@/components/options/PremiumTracker/PayoffChart";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { SPOT, TRACKER_LEGS } from "../shared/fixtures";

const meta: Meta = {
  title: "Options/Legacy/Payoff Chart",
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
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Payoff chart · empty" detail="No legs added" meta="Add-a-leg affordance">
          <PayoffChart legs={[]} spot={SPOT} height={220} data-testid="story-payoff-chart-empty" />
        </DemoPanel>
      </DemoStack>
    )),
};

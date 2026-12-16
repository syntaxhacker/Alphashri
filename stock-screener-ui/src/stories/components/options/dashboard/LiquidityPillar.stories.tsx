import type { Meta, StoryObj } from "@storybook/html-vite";
import { LiquidityPillar } from "@/components/options-dashboard/LiquidityPillar";
import { emptyFixture, fullFixture } from "@/components/options-dashboard/fixtures";
import type { OptionsDashboardData } from "@/types/optionsDashboard";
import { solidStory } from "@/stories/solidStory";
import { FIRST_EXPIRY, PILLAR_HEIGHT, PILLAR_WIDTH, PillarSpecimen, useStoryExpiry } from "./dashboardStoryFixtures";

const meta: Meta = {
  title: "App/Options/Dashboard/Liquidity Pillar",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Liquidity pillar: the bid-ask spread heatmap by strike × expiry, volume/OI bars, quote-" +
          "quality badges and the shared expiry chips and metric band. Data is the deterministic " +
          "dashboard test fixture (spot 1,420, strikes 1,380–1,460, expiries 26 Nov / 31 Dec) run " +
          "through the real DTO normalizer; the front expiry's first strike carries a null spread " +
          "cell, which the caption reads as no two-sided quote. Selecting a chip only moves a " +
          "local signal; the empty payload shows each frame's fail-soft reason.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Liquidity(props: { data: OptionsDashboardData }) {
  const { expiry, onExpiry } = useStoryExpiry(FIRST_EXPIRY);
  return <LiquidityPillar data={props.data} selectedExpiry={expiry()} onExpiry={onExpiry} />;
}

function renderPillar(data: OptionsDashboardData) {
  return solidStory(() => (
    <PillarSpecimen width={PILLAR_WIDTH} height={PILLAR_HEIGHT}>
      <Liquidity data={data} />
    </PillarSpecimen>
  ));
}

export const FullFixture: Story = {
  name: "LiquidityPillar · full fixture (page width)",
  parameters: {
    docs: {
      description: {
        story:
          "Bid-ask spread heatmap by strike × expiry with volume/OI bars at page width; the front expiry's null spread cell reads as no two-sided quote.",
      },
    },
  },
  render: () => renderPillar(fullFixture()),
};

export const EmptyPayload: Story = {
  name: "LiquidityPillar · empty payload",
  parameters: {
    docs: {
      description: {
        story: "Empty DTO: fail-soft reasons per frame. Loading/error belong to the page container, not this prop-only pillar.",
      },
    },
  },
  render: () => renderPillar(emptyFixture()),
};

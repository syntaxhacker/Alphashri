import type { Meta, StoryObj } from "@storybook/html-vite";
import { VolatilityPillar } from "@/components/options-dashboard/VolatilityPillar";
import { emptyFixture, fullFixture, withoutBlocks } from "@/components/options-dashboard/fixtures";
import type { OptionsDashboardData } from "@/types/optionsDashboard";
import { solidStory } from "@/stories/solidStory";
import { FIRST_EXPIRY, PILLAR_HEIGHT, PILLAR_WIDTH, PillarSpecimen, useStoryExpiry } from "./dashboardStoryFixtures";

const meta: Meta = {
  title: "App/Options/Dashboard/Volatility Pillar",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Volatility pillar: IV smile, term structure, RND density and the IV/RV cone over the " +
          "shared expiry chips and metric band. Data is the deterministic dashboard test fixture " +
          "(spot 1,420, strikes 1,380–1,460, expiries 26 Nov / 31 Dec) run through the real DTO " +
          "normalizer; selecting a chip only moves a local signal. The middle story is the shipped " +
          "analytics DTO — IV charts stay, the RV cone names its missing block in the caption.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Volatility(props: { data: OptionsDashboardData }) {
  const { expiry, onExpiry } = useStoryExpiry(FIRST_EXPIRY);
  return <VolatilityPillar data={props.data} selectedExpiry={expiry()} onExpiry={onExpiry} />;
}

function renderPillar(data: OptionsDashboardData) {
  return solidStory(() => (
    <PillarSpecimen width={PILLAR_WIDTH} height={PILLAR_HEIGHT}>
      <Volatility data={data} />
    </PillarSpecimen>
  ));
}

export const FullFixture: Story = {
  name: "VolatilityPillar · full fixture (page width)",
  parameters: {
    docs: {
      description: {
        story: "IV smile, term structure, RND density and IV/RV cone at page width over the deterministic dashboard fixture.",
      },
    },
  },
  render: () => renderPillar(fullFixture()),
};

export const WithoutRvBlock: Story = {
  name: "VolatilityPillar · shipped DTO without RV block",
  parameters: {
    docs: {
      description: {
        story: "The shipped analytics DTO shape: IV charts stay, the RV cone names its missing block in the caption.",
      },
    },
  },
  render: () => renderPillar(withoutBlocks()),
};

export const EmptyPayload: Story = {
  name: "VolatilityPillar · empty payload",
  parameters: {
    docs: {
      description: {
        story: "Empty DTO: fail-soft reasons per frame. Loading/error belong to the page container, not this prop-only pillar.",
      },
    },
  },
  render: () => renderPillar(emptyFixture()),
};

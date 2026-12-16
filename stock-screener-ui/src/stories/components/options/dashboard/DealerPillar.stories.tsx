import type { Meta, StoryObj } from "@storybook/html-vite";
import { DealerPillar } from "@/components/options-dashboard/DealerPillar";
import { emptyFixture, fullFixture } from "@/components/options-dashboard/fixtures";
import type { OptionsDashboardData } from "@/types/optionsDashboard";
import { solidStory } from "@/stories/solidStory";
import { FIRST_EXPIRY, PILLAR_HEIGHT, PILLAR_WIDTH, PillarSpecimen, useStoryExpiry } from "./dashboardStoryFixtures";

const meta: Meta = {
  title: "App/Options/Dashboard/Dealer Pillar",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Dealer pillar: net gamma and delta profiles with wall/spot guides, vanna/charm curves " +
          "and theta by tenor over the shared expiry chips and metric band. Data is the " +
          "deterministic dashboard test fixture (spot 1,420, strikes 1,380–1,460, expiries " +
          "26 Nov / 31 Dec) run through the real DTO normalizer; selecting a chip only moves a " +
          "local signal. The empty payload shows each frame's fail-soft reason.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Dealer(props: { data: OptionsDashboardData }) {
  const { expiry, onExpiry } = useStoryExpiry(FIRST_EXPIRY);
  return <DealerPillar data={props.data} selectedExpiry={expiry()} onExpiry={onExpiry} />;
}

function renderPillar(data: OptionsDashboardData) {
  return solidStory(() => (
    <PillarSpecimen width={PILLAR_WIDTH} height={PILLAR_HEIGHT}>
      <Dealer data={data} />
    </PillarSpecimen>
  ));
}

export const FullFixture: Story = {
  name: "DealerPillar · full fixture (page width)",
  parameters: {
    docs: {
      description: {
        story:
          "Net gamma/delta profiles with wall and spot guides at analytics-page width (1180px specimen, 720px tall); expiry chips move a local signal only.",
      },
    },
  },
  render: () => renderPillar(fullFixture()),
};

export const EmptyPayload: Story = {
  name: "DealerPillar · empty payload",
  parameters: {
    docs: {
      description: {
        story: "Empty DTO: each frame shows its fail-soft reason instead of a fabricated profile. Loading/error belong to the page container, not this prop-only pillar.",
      },
    },
  },
  render: () => renderPillar(emptyFixture()),
};

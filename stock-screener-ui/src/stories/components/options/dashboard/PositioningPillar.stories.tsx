import type { Meta, StoryObj } from "@storybook/html-vite";
import { PositioningPillar } from "@/components/options-dashboard/PositioningPillar";
import { emptyFixture, fullFixture } from "@/components/options-dashboard/fixtures";
import type { OptionsDashboardData } from "@/types/optionsDashboard";
import { solidStory } from "@/stories/solidStory";
import { FIRST_EXPIRY, PILLAR_HEIGHT, PILLAR_WIDTH, PillarSpecimen, useStoryExpiry } from "./dashboardStoryFixtures";

const meta: Meta = {
  title: "App/Options/Dashboard/Positioning Pillar",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Positioning pillar: CE/PE OI and OI-change profiles, volume, PCR by strike and the " +
          "max-pain payout curve over the shared expiry chips and metric band. Data is the " +
          "deterministic dashboard test fixture (spot 1,420, strikes 1,380–1,460, expiries " +
          "26 Nov / 31 Dec) run through the real DTO normalizer; selecting a chip only moves a " +
          "local signal. The empty payload shows each frame's fail-soft reason.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Positioning(props: { data: OptionsDashboardData }) {
  const { expiry, onExpiry } = useStoryExpiry(FIRST_EXPIRY);
  return <PositioningPillar data={props.data} selectedExpiry={expiry()} onExpiry={onExpiry} />;
}

function renderPillar(data: OptionsDashboardData) {
  return solidStory(() => (
    <PillarSpecimen width={PILLAR_WIDTH} height={PILLAR_HEIGHT}>
      <Positioning data={data} />
    </PillarSpecimen>
  ));
}

export const FullFixture: Story = {
  name: "PositioningPillar · full fixture (page width)",
  parameters: {
    docs: {
      description: {
        story:
          "CE/PE OI and OI-change profiles, volume, PCR by strike and max-pain payout at page width over spot 1,420, strikes 1,380–1,460.",
      },
    },
  },
  render: () => renderPillar(fullFixture()),
};

export const EmptyPayload: Story = {
  name: "PositioningPillar · empty payload",
  parameters: {
    docs: {
      description: {
        story: "Empty DTO: fail-soft reasons per frame. Loading/error belong to the page container, not this prop-only pillar.",
      },
    },
  },
  render: () => renderPillar(emptyFixture()),
};

import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";

const meta: Meta = {
  title: "Options/Legacy/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the legacy options tree. Every staged story uses frozen NIFTY fixtures " +
          "from `options/shared/fixtures.ts`; nothing here calls an API or starts a server.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES = [
  ["OptionChainPanel / LiveSpotChart", "excluded: LiveSpotChart fetches /api/options/spot-history/:underlying on mount"],
  ["PremiumTrackerPanel", "excluded: fetchPremiumTracker() on mount plus localStorage diary writes"],
  ["PositioningPanel", "excluded: getPositioning() on mount; broker OAuth required for live data"],
  ["OptionsAnalyticsPage / OptionsContainer / OptionsPage", "excluded: useParams + dashboard store fetch lifecycle"],
  ["options/workspace/**", "owned by the workspace lane; not staged here"],
  ["ChainFooter / ChainSubHeader / ChainTableHeader / OptionAlerts / OptionChainGuide", "covered inside the composed option-chain and OI-analysis stories"],
];

export const Exclusions: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel title="Legacy options coverage · exclusions" detail="Why the unstaged surfaces are absent">
          <Stack gap="xs">
            {NOTES.map(([surface, reason]) => (
              <Text size="sm" c="dimmed" data-testid={`story-coverage-${surface.split("/")[0].toLowerCase().replaceAll(/[^a-z]/g, "-")}`}>
                {surface} — {reason}
              </Text>
            ))}
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

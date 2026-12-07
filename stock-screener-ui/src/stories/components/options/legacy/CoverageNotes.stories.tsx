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
  ["OptionChainPanel / LiveSpotChart", "staged with a scoped spot-history fetch stub returning frozen 09:15–09:45 IST points; no API is called"],
  ["PremiumTrackerPanel", "excluded: fetchPremiumTracker() on mount plus localStorage diary writes"],
  ["PositioningPanel", "excluded: getPositioning() on mount; broker OAuth required for live data (its sub-panels are staged)"],
  ["OptionsAnalyticsPage / OptionsContainer / OptionsPage", "excluded: useParams + dashboard store fetch lifecycle"],
  ["options/workspace/**", "staged in the App/Options/Workspace stories (workspace lane)"],
  ["ChainFooter / OptionChainGuide", "covered inside the composed chain-controls story"],
  ["ChainTableHeader / ChainSubHeader", "staged directly (full + compact) and inside the Option Chain Table story"],
  ["OptionAlerts", "staged directly with threshold-crossing rows; its quiet state also appears inside OI Analysis"],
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

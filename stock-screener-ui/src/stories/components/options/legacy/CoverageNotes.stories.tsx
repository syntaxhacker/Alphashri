import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";

const meta: Meta = {
  title: "App/Options/Legacy/Coverage Notes",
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
  ["OptionChainPanel / LiveSpotChart", "staged with a scoped spot-history fetch stub returning frozen 09:15–09:45 IST points; every other /api/* path is answered by the stub, nothing reaches the network"],
  ["PremiumTrackerPanel", "excluded: fetchPremiumTracker() on mount plus localStorage diary writes (its DiaryStrip / SetupCard / StrategyRow sub-surfaces are staged)"],
  ["PositioningPanel", "excluded: getPositioning() on mount; broker OAuth required for live data (its sub-panels are staged)"],
  ["OptionsAnalyticsPage / OptionsContainer", "excluded as pages: useParams + dashboard store fetch lifecycle (the four pillars are staged under App/Options/Dashboard; OptionsPage's prop-driven positions tab is staged under App/Options/Containers)"],
  ["options/workspace/**", "staged in the App/Options/Workspace stories"],
  ["options-dock/**", "staged in the App/Options/Dock stories, including ContractChartPanel"],
  ["ChainFooter / OptionChainGuide", "covered inside the composed chain-controls story"],
  ["ChainTableHeader / ChainSubHeader", "staged directly (full + compact) and inside the Option Chain Table story"],
  ["OptionAlerts", "staged directly with threshold-crossing rows; its quiet state also appears inside OI Analysis"],
];

export const Exclusions: Story = {
  name: "CoverageNotes · exclusions audit",
  parameters: {
    docs: {
      description: {
        story: "Why the unstaged legacy surfaces are absent: each exclusion names the mount fetch, poll or storage write a story would trigger.",
      },
    },
  },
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

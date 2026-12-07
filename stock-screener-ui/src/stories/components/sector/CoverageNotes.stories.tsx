import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Sector/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the sector story lane under src/stories/components/sector. Every staged " +
          "story renders from frozen fixtures in ./fixtures.ts; nothing here calls an API, polls, " +
          "or needs app providers. Containers that own their fetch are excluded below and their " +
          "presentational subcomponents are storied instead.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "SectorPage (src/pages/sector route)",
    "excluded: page container owns sector polling, rotation/correlation/history tab state and URL state; no data props to inject. Its heatmap, controls, section nav, tables and tab subcomponents are storied in SectorHeatmap, SectorTables, Rotation, Correlation and History.",
  ],
  [
    "RotationTab",
    "excluded: fetchRotationOverview() on mount plus URL search-param state; takes only a market prop. RotationRrg, RotationBoard/RankedBoard, RotationMatrix/MultiPeriodHeatmap and RotationDetail are storied in Rotation.",
  ],
  [
    "SectorCorrelationTab",
    "excluded: reads the sectorCorrelation store and fetches on mount; takes no props. BetaDotPlot, CorrelationMatrixBoard, RankChangeBoard and RelativeStrengthBoard are storied in Correlation.",
  ],
  [
    "SectorHistoryTab",
    "excluded: useSectorHistory() fetches on mount; takes only a market prop. HistoryHeader, HistoryOverview, HistoryLab, HistoryScroller, HistoryStates and RiskDrawdownPanel are storied in History; every visual is storied in HistoryVisuals.",
  ],
  [
    "ThemeMembersDrawer",
    "excluded: fetchThemeDetail(slug) fires when opened and the component takes no member data props, so a populated drawer cannot be reached without mocking the api module. The presentational MembersDrawer it wraps is already storied at App/Components/MembersDrawer (populated/loading/empty/error).",
  ],
  [
    "HistoryPanel",
    "covered inside HistoryOverview and HistoryLab stories (it is the shared panel shell for both), not storied standalone.",
  ],
  [
    "RelativeStrengthBoard empty props",
    "no dedicated empty story: with no sectors the board renders a bare container (no empty copy), unlike BetaDotPlot/RankChangeBoard which keep their headers. Covered by the loaded and narrow-390 stories.",
  ],
  [
    "SectorTreemap (SectorHelpers) empty props",
    "no dedicated empty story: empty sectors leave a bare CSS grid with no copy. Loaded story in SectorHeatmap; empty behaviour asserted by SectorHelpers.test.tsx.",
  ],
  [
    "RankedBoard empty props",
    "no dedicated empty story: empty rows leave a bare scroller. RotationMatrix empty (No groups) covers the shared empty read in Rotation.",
  ],
  [
    "Already covered before this lane",
    "MarketSectorTreemap, SectorPeriodView and Sector52BreadthView live under App/Components in src/stories/components/charts; MatrixFrame (the history matrices' shell) and MembersDrawer are also already storied. No direct SectorHeatmapView or SectorPage story existed before this lane.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and grouped coverage",
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel
          title="Sector coverage · exclusions"
          detail="Why the unstaged surfaces are absent"
          testId="story-sector-coverage-frame"
        >
          <Stack gap="xs">
            <For each={NOTES}>
              {([surface, reason], index) => (
                <Text size="sm" c="dimmed" data-testid={`story-sector-coverage-${index()}`}>
                  {surface} — {reason}
                </Text>
              )}
            </For>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

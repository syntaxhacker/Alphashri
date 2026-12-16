import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { SectorFrame, SECTOR_PANEL_WIDTH } from "./SectorFrame";
import { SECTOR_SNAPSHOT_LABEL } from "./fixtures";

const meta: Meta = {
  title: "App/Sector/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Audit note for the sector story lane under src/stories/components/sector. Every staged " +
          "story renders from frozen fixtures in ./fixtures.ts at its deliberate frame width (full " +
          "page width for tables/boards/charts, genuine panel widths for rails and small visuals); " +
          "nothing here calls an API, polls, or needs app providers, except the composed SectorPage " +
          "story, which answers only the sector/heatmap paths through a scoped fetch stub. Containers " +
          "that cannot be reached deterministically are excluded below and their presentational " +
          "subcomponents are storied instead.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "SectorPage (src/components/sector route page)",
    "staged composed in SectorPage.stories.tsx: the real page at 1600px wide in a 980px stage with only /api/sector and /api/heatmap/pe answered by a scoped window.fetch stub (AgriPage precedent), frozen payloads from ./fixtures.ts, and a recording SymbolDock provider. Loaded / loading / error / empty scenarios. Its section tabs other than Overview mount the fetch-owning tabs below, whose presentational parts are storied in Rotation / Correlation / History.",
  ],
  [
    "RotationTab",
    "excluded as a container: fetchRotationOverview() on mount plus URL search-param state; takes only a market prop. RotationRrg, RotationBoard/RankedBoard, RotationMatrix/MultiPeriodHeatmap and RotationDetail are storied in Rotation.",
  ],
  [
    "SectorCorrelationTab",
    "excluded as a container: reads the sectorCorrelation store and fetches on mount; takes no props. BetaDotPlot, CorrelationMatrixBoard, RankChangeBoard and RelativeStrengthBoard are storied in Correlation.",
  ],
  [
    "SectorHistoryTab",
    "excluded as a container: useSectorHistory() fetches on mount; takes only a market prop. HistoryHeader, HistoryOverview, HistoryLab, HistoryScroller, HistoryStates and RiskDrawdownPanel are storied in History; every visual is storied in HistoryVisuals.",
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
    "SectorPeriodView and Sector52BreadthView live under App/Components in src/stories/components/charts; MatrixFrame (the history matrices' shell) and MembersDrawer are also already storied. No direct SectorHeatmapView or SectorPage story existed before this lane.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and grouped coverage",
  parameters: {
    docs: {
      description: {
        story:
          "Audit rows grouped by surface: the composed page story, each excluded fetch-owning container " +
          "and the presentational parts that replace it, the empty-prop gaps with their covering specs, " +
          "and prior coverage. Frame is the deliberate 1180px audit width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={SECTOR_PANEL_WIDTH} testId="story-sector-coverage-frame">
        <Stack gap="sm">
          <Text size="xs" c="dimmed">
            {SECTOR_SNAPSHOT_LABEL} · frozen fixtures only
          </Text>
          <For each={NOTES}>
            {([surface, reason], index) => (
              <Box
                data-testid={`story-sector-coverage-${index()}`}
                className="flex flex-col gap-1 py-2"
                style={{ "border-bottom": "1px solid var(--color-fin-border)" }}
              >
                <Text size="sm" fw={600}>
                  {surface}
                </Text>
                <Text size="sm" c="dimmed">
                  {reason}
                </Text>
              </Box>
            )}
          </For>
        </Stack>
      </SectorFrame>
    )),
};

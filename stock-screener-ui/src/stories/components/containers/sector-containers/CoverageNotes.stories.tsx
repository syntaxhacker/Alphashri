import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "../storyFrame";

const meta: Meta = {
  title: "Containers/Sector/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the remaining sector containers. Each excluded surface owns a fetch, a global " +
          "store subscription or URL state and exposes no data props to freeze (its test replaces those " +
          "boundaries with vi.mock); the two barrels and the RiskTable alias add no UI. Presentational " +
          "children are already storied under App/Sector — see also App/Sector/Coverage Notes.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "SectorPage (src/components/sector/SectorPage.tsx) + src/pages/sector/index.tsx barrel",
    "excluded: page container that polls fetchSectorPerformance(), lazily mounts the rotation/correlation/history tabs, owns section/dashboard URL state and reads the symbol dock; SectorPage.test mocks ../../api/sector, ../../api/heatmap and the RotationTab/SectorCorrelationTab/SectorHistoryTab/SectorTable/IntervalMoversTable/SectorHeatmapView children. The page file is a one-line re-export of this component. Indirect: SectorHeatmapView, SectorTable, IntervalMoversTable and the three tab children below.",
  ],
  [
    "RotationTab",
    "excluded: fetchRotationOverview() on mount (plus refetch on kind/period change) combined with window.location search-param state; takes only a market prop. RotationTab.test mocks ../../api/rotation. Indirect: RotationRrg, RotationBoard, RotationMatrix and RotationDetail in App/Sector/Rotation.",
  ],
  [
    "SectorCorrelationTab",
    "excluded: reads the sectorCorrelation store via useStoreSnapshot and calls fetchCorrelationData() on mount/market/lookback change; takes no props. Its test mocks ../../state/sectorCorrelation and the echarts loader. Indirect: SectorBetaChart/CorrelationMatrixBoard/RankChangeBoard/RelativeStrengthBoard in App/Sector/Correlation.",
  ],
  [
    "ThemeMembersDrawer",
    "excluded: fetchThemeDetail(slug, signal) fires when opened, the drawer takes no member data props, and chart clicks are intercepted through the SymbolDock context (useSymbolDock). ThemeMembersDrawer.test mocks ../../api/rotation and the dock. Indirect: the presentational MembersDrawer at App/Components/MembersDrawer (populated/loading/empty/error).",
  ],
  [
    "history/SectorHistoryTab",
    "excluded: useSectorHistory() fetches on mount/market/years change and the tab owns hyears/hview URL state; takes only a market prop. SectorHistoryTab.test mocks ../../../api/sectorHistory and every visual module. Indirect: HistoryHeader, HistoryOverview, HistoryLab, HistoryScroller, HistoryStates and RiskDrawdownPanel in App/Sector/History, and every visual in HistoryVisuals.",
  ],
  [
    "history/RiskTable.tsx — indirect (verified alias)",
    "compatibility alias only: the 7-line module re-exports RiskDrawdownPanel as RiskTable (plus its props type) so old importers keep working. The aliased panel is already storied as RiskDrawdownPanel in App/Sector/History; the alias adds no UI to story.",
  ],
  [
    "history/visuals/index.tsx — barrel",
    "barrel only: re-exports SectorRankHeatmap, RotationTimeline, SeasonalityHeatmap, PersistenceMatrix and MiniSparkline with no UI of its own; each visual is storied in App/Sector/HistoryVisuals.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and indirect coverage",
  parameters: {
    docs: {
      description: {
        story:
          "Why the sector containers have no live story here (each owns fetch/store/URL state with no data props to freeze) and where their presentational children are covered under App/Sector. Each surface is its own labelled section at 980px.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={980}>
        <Stack gap="md">
          <Section label="Sector containers · coverage notes" note="Why the unstaged surfaces are absent — and where their children are storied">
            <Stack gap="md">
              <For each={NOTES}>
                {([surface, reason]) => (
                  <Stack gap="xs">
                    <Text size="sm" fw={700}>{surface}</Text>
                    <Text size="sm" c="dimmed" style={{ "line-height": 1.6 }}>{reason}</Text>
                  </Stack>
                )}
              </For>
            </Stack>
          </Section>
        </Stack>
      </Frame>
    )),
};

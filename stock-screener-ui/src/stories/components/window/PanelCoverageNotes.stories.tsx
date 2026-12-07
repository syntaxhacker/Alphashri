import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Window/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the window-system story lane. Window, WindowManager, PanelSkeleton, " +
          "ExpirySelect, HeatmapFiltersControl and the NewsList core are staged from frozen props; " +
          "the panel descriptors below own a fetch, a store or a dock context on mount and are " +
          "classified descriptor-only (their presentational inners are staged where noted).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "catalystRadar.tsx:10-18",
    "descriptor-only: the spec mounts CatalystRadarPanel, which reads useCatalystToday() (CatalystRadarPanel.tsx:130) — a store fetch, not props. No clean presentational mount exists to stage.",
  ],
  [
    "marketHeatmap.tsx:137-142,156-157",
    "descriptor-only: MarketHeatmapPanel acquires the shared market-snapshot hook and useSymbolDock, and lazy-loads ECharts. Indirect coverage: HeatmapFiltersControl is staged in HeatmapFilters, and the tiles it renders are MarketMapView, already staged at App/Components/MarketMapView.",
  ],
  [
    "optionsAnalytics.tsx:67-71,126",
    "descriptor-only: the window fetches expiries (useExpiryPicker), chain and analytics flights and renders ECharts tabs. Indirect: ExpirySelect is staged in ExpiryPicker; the analytics charts are staged under App/Options.",
  ],
  [
    "optionsChain.tsx:61-66,107-114",
    "descriptor-only: acquireChain calls fetchChain and the picker fetches expiries. Indirect: ExpirySelect is staged in ExpiryPicker; the chain table is staged at App/Options/Dock.",
  ],
  [
    "optionsPositioning.tsx:16-20,71",
    "descriptor-only: the wrapper fetches expiries and mounts PositioningPanel, which fetches positioning on mount (already excluded at App/Options/Legacy/Coverage Notes). Indirect: ExpirySelect is staged in ExpiryPicker.",
  ],
  [
    "patternResults.tsx:16-29",
    "descriptor-only: reads the chartPatterns store via useStoreSubscription and bootstraps its catalog fetch on mount, plus useSymbolDock. Indirect: the PatternListView it renders is staged at App/Patterns/PatternResults.",
  ],
  [
    "sectorCorrelation.tsx:51-63,83-86",
    "descriptor-only: reads the sectorCorrelation store and calls fetchCorrelationData() on mount. Indirect: CorrelationHeatmap is staged at App/Patterns/ChartCommon and the matrix view at App/Components/CorrelationMatrixView.",
  ],
  [
    "sectorDetail.tsx:34-36,49",
    "descriptor-only: useSectorPanelState attaches the shared sector fetch and row clicks need useSymbolDock. Its exported parseSectorMovers (:24) is pure and UI-free.",
  ],
  [
    "sectorHeatmap.tsx:89-99",
    "descriptor-only: sector-panel store plus useSymbolDock. Indirect: SectorHeatmapView is staged at App/Sector/SectorHeatmap.",
  ],
  [
    "sectorMovers.tsx:19-24",
    "descriptor-only: reads top_stock_movers from the sector-panel store. Indirect: IntervalMoversTable is staged at App/Sector/SectorTables.",
  ],
  [
    "sectorRotation.tsx:35-36,48-63",
    "descriptor-only: fetchRotationOverview on effect plus useSymbolDock. Indirect: RotationRrg is staged at App/Sector/Rotation.",
  ],
  [
    "sectorTable.tsx:16,23-28",
    "descriptor-only: re-exports the sector-panel store hooks and mounts SectorTable from store state. Indirect: SectorTable is staged at App/Sector/SectorTables.",
  ],
  [
    "newsFeed.tsx:9-17,41",
    "covered by core: NewsFeedPanel fetches via useNewsList, but the component it mounts (NewsList) is pure props, so NewsList is staged directly in NewsFeed. The fetch wrapper stays unstaged.",
  ],
  [
    "panelRegistry.ts (lazy descriptors)",
    "not staged as panels: lazyPanelSpec wrappers keep metadata synchronous; the skeleton they paint is staged in LazyPanel and the registry lookup itself is covered by panelRegistry.lazy.test.tsx.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and grouped coverage",
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel title="Window panel coverage · descriptor-only" testId="story-window-coverage-frame">
          <Stack gap="xs">
            <For each={NOTES}>
              {([surface, reason], index) => (
                <Text size="sm" c="dimmed" data-testid={`story-window-coverage-${index()}`}>
                  {surface} — {reason}
                </Text>
              )}
            </For>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

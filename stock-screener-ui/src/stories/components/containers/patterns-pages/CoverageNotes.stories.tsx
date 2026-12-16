import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "../storyFrame";

const meta: Meta = {
  title: "Containers/Patterns Pages/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the patterns page/container lane. Surfaces not given a live story are excluded " +
          "for a concrete boundary reason (own fetch/stream/store, or a test harness that only works under " +
          "vitest module mocking) and their separable presentational children point at the story that " +
          "already covers them. Test-fixture harness files are classified, never storied.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "PatternsContainer (src/pages/patterns/PatternsContainer.tsx)",
    "excluded: subscribes to the global chartPatterns store, calls loadCatalog() on mount and syncs URL ↔ store via the router (useLocation/useNavigate + popstate). PatternsContainer.test mocks @solidjs/router, @/state/chartPatterns and ./PatternsPage itself, so there is no deterministic prop surface to freeze. Indirect: PageChrome, ResultsSurface and FilterModal stories in this folder plus the existing pattern control/result/chart stories.",
  ],
  [
    "PatternsPage + PatternsPage.appliedHarness.tsx / mainHarness.tsx",
    "excluded — harnesses classified as test fixtures, not surfaces: usePatternsPage fetches pattern images and the pattern matrix, and the fullscreen hook fetches symbol charts and polls quotes; both harnesses vi.mock @/ui (layout stub), @/api/chartPatterns, @/api/patternImages, @/api/marketScreener, useECharts and the grid/fullscreen children. Indirect: PageShell/PageHeader/ScanToolbar/ResultsSurface/ResultsView/FilterModal stories here.",
  ],
  [
    "page/WatchPanel.tsx",
    "excluded: a Tabs.Panel shell whose only child is WatchView, which owns its own fetch/stream/polling (next row). The panel wrapper has no separable visual state beyond WatchView's, and PageShell's lazy watchPanel slot is exercised in PageChrome with a placeholder.",
  ],
  [
    "page/ResultsToolbar.tsx",
    "excluded/indirect: ResultsToolbar.test vi.mocks SymbolFilter, TimeframeSelect, LookbackSelect, ResultsSearch and ReplayScanControl — Storybook cannot reuse that module mocking, and the real SymbolFilter fires a debounced symbol search on typing. Indirect: TimeframeSelect/LookbackSelect/ResultsSearch/ReplayScanControl in Patterns/Filters and Controls, PatternScrollRegion in this folder, UniverseBar via ScanToolbar.",
  ],
  [
    "components/patterns/WatchView.tsx",
    "excluded: fetchWatchSetups + fetchWatch + fetchMarketStatus on mount, streamWatch SSE, market-status/snapshot polling intervals and the holiday market gate; WatchView.test mocks @/api/chartPatterns (including the stream) and the holidays API. Indirect: rowBadges (PatternTags) in Patterns/Status, PatternScrollRegion here.",
  ],
  [
    "components/patterns/IndexMembersDrawer.tsx",
    "excluded: fetchIndexMembers(indexId) fires when opened and the drawer takes no member data props, so a populated drawer is unreachable without mocking @/api/chartPatterns (what its test does). Indirect: the presentational MembersDrawer (App/Components/MembersDrawer) and MembersButton trigger (Patterns/Filters and Controls).",
  ],
  [
    "components/patterns/PatternImageManager.tsx",
    "excluded: fetchPatternImages() on mount, plus upload/delete API calls and toasts; PatternImageManager.test mocks @/api/patternImages. Indirect: PatternImage itself in Patterns/Results Grid and Cards.",
  ],
  [
    "components/patterns/SymbolFilter.tsx",
    "excluded: typing fires a debounced (250ms) searchSymbols(term, 20) API call — the Patterns/Filters and Controls lane already excluded it for this reason, and its selected-chip/clear UI is inseparable from that search input. Indirect: the pure readSelectedSymbols helper has no visual surface; the underlying MultiSelect primitives are storied under Inputs.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and indirect coverage",
  parameters: {
    docs: {
      description: {
        story:
          "Why PatternsContainer/PatternsPage and the fetch-owned surfaces have no live story here, and where their presentational children are covered instead. Each surface is its own labelled section at 980px.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={980}>
        <Stack gap="md">
          <Section label="Patterns pages · coverage notes" note="Why the unstaged surfaces are absent — and where their children are storied">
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

import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Screener/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the screener story lane under src/stories/components/screener. Storied " +
          "surfaces render from frozen fixtures only. Containers that own a fetch, router state " +
          "or a global store are excluded below with the exact blocker; their presentational " +
          "sub-surfaces are storied instead. No network mocks were invented for the excluded set.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "CorrelationTab (src/components/screener/CorrelationTab.tsx)",
    "excluded: fetch-on-calculate/deep-link — reads the global correlation store (state/correlation), useSearchParams for ?symbols/?timeframe/?period, and calls fetchCorrelationData() on mount when URL params are present and on Calculate. Its test mocks @solidjs/router, state/correlation, api/symbols and both child panels, so there is no clean fixture harness to reuse. CorrelationChart and CorrelationMatrix (its two result panels) are storied in Correlation.",
  ],
  [
    "FnoScreenerTab (src/components/screener/FnoScreenerTab.tsx, the tab)",
    "excluded: fetch-on-mount — a createEffect calls fetchFnoScreener on mount and on every side/preset/expiry/cost/POP change, aborting the previous request. Its test mocks api/fnoScreener, @solidjs/router and loadEcharts. The presentational FnoRowDetail exported from the same file is storied in F&O Row Detail; the tab's own toolbar/table are exercised by FnoScreenerTab.test.tsx.",
  ],
  [
    "GroupPerformancePanel (src/components/screener/GroupPerformancePanel.tsx)",
    "excluded: fetch-on-mount — a createEffect calls fetchSectorGroups({classify, period}) unconditionally, including in the defaultCollapsed rail form (the collapsed toggle is the only no-fetch surface, and it still fires the request behind the toggle). Its test mocks api/sector. Exercised by GroupPerformancePanel.test.tsx (loaded/empty/error/period/classify).",
  ],
  [
    "ScreenerConfigView (src/components/screener/ScreenerConfigView.tsx)",
    "excluded: fetch-on-mount preview — a debounced createEffect calls fetchWithAuth(buildScreenerPreviewUrl(...)) 500ms after mount/selection, and create/update/delete go through api/screeners. Its test mocks state, useStoreSubscription, SelectionBar, ScreenerTable, api/screeners, api/index, api/screenerQuery and state/auth (eight modules), so no clean story harness exists.",
  ],
  [
    "ScreenerPage (src/components/screener/ScreenerPage.tsx)",
    "excluded: router/store-coupled shell — useParams/useNavigate/useSearchParams own tab+query state, lazy() tabs (ScreenerContent, GroupPerformancePanel, CorrelationTab, ScreenerConfigView, FnoScreenerTab, MarketScreenerPage) fetch on activation, and the Market tab is prefetched on idle/hover. Its constituent presentational surfaces (header, inline filters, selection bar, content sections, states) are storied in ScreenerChrome, Table & Sections and States.",
  ],
  [
    "ScreenerContainer (src/pages/screener/ScreenerContainer.tsx)",
    "excluded: page container — useNavigate/useSearchParams, useSymbolDock, and useScreenerState(urlScreener), which owns screenerOptions, fetching, auto-refresh and provider/mode state for ScreenerPage. It takes no props to inject, so a story would have to mock the hook and router.",
  ],
  [
    "MarketScreenerPanel (src/components/market/MarketScreenerPanel.tsx, the panel)",
    "excluded: large fetch-owning container (1887 lines) — useNavigate, the market snapshot hook/fetchSectionScan on universe/preset changes, saved market filters via the saved-config store, and Sections overlay fetches; its tests mock the api modules and router. The separable presentational sub-surface MarketGrid exported from the same file is storied in Market Grid.",
  ],
  [
    "MarketScreenerPage (src/pages/market/MarketScreenerPage.tsx)",
    "excluded: thin route wrapper over MarketScreenerPanel — reads window.location.search (?view=) and delegates; it has no surface of its own beyond the panel above. Covered indirectly by MarketScreenerPanel tests and the Market Grid story.",
  ],
  [
    "ScreenerInlineFilters filter chips",
    "storied with a seeded store: chips come from profileMetaById (state), so the chips story seeds setProfileMetaById for a story-only screener id and restores it on cleanup (see Header, Filters & Selection). The placeholder/status/notes variants need no seeding. Its unit test additionally mocks @/ui, which stories must not do.",
  ],
  [
    "SelectionBar",
    "storied seeded: the bar renders only when the global selection is non-empty, so its single story seeds setSelectedSymbols(['RELIANCE','TCS']) and restores the previous value on cleanup. The empty (renders nothing) and single-selected (Compare disabled) branches are asserted in SelectionBar.test.tsx rather than shown as blank stories.",
  ],
  [
    "Icons in App/Components/Icons vs screener/icons.tsx",
    "Icons.stories.tsx covers @/components/common/Icons. This lane's ScreenerIcons story covers only the glyphs defined locally in src/components/screener/icons.tsx plus its IconClock adapter; the ~10 names that module re-exports from @/ui/icons are not repeated.",
  ],
  [
    "Sparkline in App/Components/Sparkline vs screener Sparkline",
    "The existing story covers the values-shape Sparkline from @/components/common/Sparkline. This lane's story covers the screener shape (data 0..1 + change) re-exported by src/components/screener/Sparkline.tsx.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and grouped coverage",
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel
          title="Screener coverage · exclusions"
          detail="Why the unstaged surfaces are absent"
          testId="story-screener-coverage-frame"
        >
          <Stack gap="xs">
            <For each={NOTES}>
              {([surface, reason], index) => (
                <Text size="sm" c="dimmed" data-testid={`story-screener-coverage-${index()}`}>
                  {surface} — {reason}
                </Text>
              )}
            </For>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

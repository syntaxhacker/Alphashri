import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Screener/CoverageNotes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the screener story lane under src/stories/components/screener. Storied " +
          "surfaces render from frozen fixtures only; fetch-owning containers are either excluded " +
          "below with the exact blocker or staged behind a scoped fetch stub that answers only " +
          "their own endpoint (FnoScreenerTab, GroupPerformancePanel, ScreenerTable/MarketGrid " +
          "prefs hydration). No fake SSE streams and no broad network mocks.",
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
    "storied with a scoped fetch stub: the tab fetches on mount and on every toolbar change, so its stories intercept only /api/options/screener (frozen response, empty response, 503 envelope, or a never-resolving promise for the loading state) and answer the symbol search with no results; every other URL delegates to the real fetch. Symbol clicks go to the inert default SymbolDockContext. Its expandable FnoRowDetail is storied prop-only in FnoRowDetail.",
  ],
  [
    "GroupPerformancePanel (src/components/screener/GroupPerformancePanel.tsx)",
    "storied with a scoped fetch stub: the rail fetches /api/sector/groups on mount and on classify/period change, so its stories intercept only that path (frozen groups, 503 envelope, never-resolving promise for loading, empty groups for the auto-collapsed rail) and delegate everything else. The 340px rail is framed inside a page-width panel at its real rail width.",
  ],
  [
    "ScreenerConfigView (src/components/screener/ScreenerConfigView.tsx)",
    "excluded: fetch-on-mount preview — a debounced createEffect calls fetchWithAuth(buildScreenerPreviewUrl(...)) 500ms after mount/selection, and create/update/delete go through api/screeners. Its test mocks state, useStoreSubscription, SelectionBar, ScreenerTable, api/screeners, api/index, api/screenerQuery and state/auth (eight modules), so no clean story harness exists.",
  ],
  [
    "ScreenerPage (src/components/screener/ScreenerPage.tsx)",
    "excluded: router/store-coupled shell — useParams/useNavigate/useSearchParams own tab+query state, lazy() tabs (ScreenerContent, GroupPerformancePanel, CorrelationTab, ScreenerConfigView, FnoScreenerTab, MarketScreenerPage) fetch on activation, and the Market tab is prefetched on idle/hover. Its constituent presentational surfaces (header, inline filters, selection bar, content sections, states) are storied in ScreenerChrome, ScreenerTable and ScreenerStates.",
  ],
  [
    "ScreenerContainer (src/pages/screener/ScreenerContainer.tsx)",
    "excluded: page container — useNavigate/useSearchParams, useSymbolDock, and useScreenerState(urlScreener), which owns screenerOptions, fetching, auto-refresh and provider/mode state for ScreenerPage. It takes no props to inject, so a story would have to mock the hook and router.",
  ],
  [
    "MarketScreenerPanel (src/components/market/MarketScreenerPanel.tsx, the panel)",
    "excluded: large fetch-owning container (1887 lines) — useNavigate, the market snapshot hook/fetchSectionScan on universe/preset changes, saved market filters via the saved-config store, and Sections overlay fetches; its tests mock the api modules and router. The separable presentational sub-surface MarketGrid exported from the same file is storied in MarketGrid, including its membersLoading and members-error states.",
  ],
  [
    "MarketScreenerPage (src/pages/market/MarketScreenerPage.tsx)",
    "excluded: thin route wrapper over MarketScreenerPanel — reads window.location.search (?view=) and delegates; it has no surface of its own beyond the panel above. Covered indirectly by MarketScreenerPanel tests and the MarketGrid story.",
  ],
  [
    "ScreenerInlineFilters filter chips",
    "storied with a seeded store: chips come from profileMetaById (state), so the chips story seeds setProfileMetaById for a story-only screener id and restores it on cleanup (see ScreenerChrome). The placeholder/status/notes variants need no seeding. Its unit test additionally mocks @/ui, which stories must not do.",
  ],
  [
    "SelectionBar",
    "storied seeded: the bar renders only when the global selection is non-empty, so its stories seed setSelectedSymbols and restore the previous value on cleanup — 2 selected (Compare enabled) and 1 selected (Compare disabled). The 0-selected branch renders nothing and is asserted in SelectionBar.test.tsx rather than shown as a blank story.",
  ],
  [
    "Icons in App/Components/Icons vs screener/icons.tsx",
    "Icons stories cover @/components/common/Icons. This lane's ScreenerIcons stories cover only the glyphs defined locally in src/components/screener/icons.tsx plus its IconClock adapter; the ~10 names that module re-exports from @/ui/icons are not repeated.",
  ],
  [
    "Sparkline in App/Components/Sparkline vs screener Sparkline",
    "The existing story covers the values-shape Sparkline from @/components/common/Sparkline. This lane's story covers the screener shape (data 0..1 + change) re-exported by src/components/screener/Sparkline.tsx.",
  ],
];

export const Exclusions: Story = {
  name: "CoverageNotes · exclusions and grouped coverage",
  parameters: {
    docs: {
      description: {
        story: "Why the unstaged surfaces are absent, and how the fetch-owning panels that ARE storied are stubbed.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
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

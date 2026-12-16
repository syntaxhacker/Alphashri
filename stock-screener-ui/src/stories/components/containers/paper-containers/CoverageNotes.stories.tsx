import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "../storyFrame";

const meta: Meta = {
  title: "Containers/Paper Trading/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the paper-trading container lane. Every zero-prop container below reads the " +
          "global paper-trading store and fetches/polls/streams on mount; their tests stub those modules " +
          "(state, api, table-prefs transport, chart host), which Storybook cannot reuse, so each is " +
          "excluded with its separable children pointing at the story that covers them. The one separable, " +
          "side-effect-free pair — localOverlays Popover/Menu — is storied in the sibling file.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "PaperTradingView (+ src/pages/paper/index.tsx barrel)",
    "excluded: zero-prop orchestrator — listBots/fetchBotSummaries + setAvailableBots on mount, live/bot auto-refresh timers, URL view param, global store reads, and it mounts LivePriceUpdater (SSE) plus every panel below. PaperTradingView.test mocks the state module, both APIs, LivePriceUpdater and all five child panels. The page file is a one-line re-export of this component. Indirect: PaperTradingTabs (TabsAndFilters), portfolio/positions helpers (PositionsAndCards), settings sections, watchlist scan.",
  ],
  [
    "PaperChart",
    "excluded: zero-prop global-store read (selected symbol/timeframe/strategy) that calls fetchPaperChart on selection/timeframe changes and lazy-loads ECharts; its tests mock the store, the chart API and the echarts host. Indirect: its local Popover (chart options) is storied in LocalOverlays in this folder; chart-option building is exercised via the replay/backtest chart stories.",
  ],
  [
    "PaperHistoryTable",
    "excluded: zero-prop store read whose filter changes call refreshHistoryData and whose row selection calls fetchPaperChart; it also persists via useTablePrefs. PaperHistoryTable.test mocks the state module, the API, useTablePrefs (saved-config transport), the router and the symbol dock. Indirect: history filters/stats helpers are covered through the paper fixtures and common table stories.",
  ],
  [
    "PaperPositionsTable",
    "excluded: zero-prop store read; close/close-all actions call closePaperPosition/closeAllPositions + refresh APIs (with window.confirm) and row selection fetches the chart. Its test mocks state/paperTrading, the API, useTablePrefs, the router and PreviewChartProvider. Indirect: StrategyCard's narrow branch (PositionNarrowCards), PnLDisplay/StrategySummaryFooter and PaperPortfolioCard in PositionsAndCards.",
  ],
  [
    "StrategyCard",
    "excluded/indirect: prop-driven, but its desktop branch embeds PositionsTableBody, whose useTablePrefs saved-config transport StrategyCard.test has to vi.mock out (module stub for PositionsTableBody); a real story would fetch prefs, and the narrow branch is viewport-driven. Indirect: PositionNarrowCards + the pure PnLDisplay/StrategySummaryFooter helpers in PositionsAndCards.",
  ],
  [
    "PaperSettings",
    "excluded: listStrategies() + fetchStrategyConfig() on mount, global store for config/dirty/error, update/reset API calls. PaperSettings.test mocks the state module, ../../api/paperTrading and ../../api/strategies. Indirect: Orb/Runner/Risk/TradingCosts sections and SettingsActions in SettingsSections.",
  ],
  [
    "ActivityFeed",
    "excluded: zero-prop store read plus usePolling(fetchActivityFeed, 15s, immediate) — mounting it polls the production API. ActivityFeed.test mocks ../../api/paperTrading. Indirect: the common TanStackTable stories (same table family, frozen rows).",
  ],
  [
    "AggregatedDashboard",
    "excluded: zero-prop component whose effect calls fetchDashboardAnalytics on preset/bot/date changes and reads the store for loading; AggregatedDashboard.test mocks ../../api/paperTrading and EChartSolid. Its chart/panel subcomponents are not exported, so there is no separable child to freeze. Indirect: EChartSolid host in WatchlistAndSymbols.",
  ],
  [
    "PerformanceAnalytics",
    "excluded: createEffect(fetchAnalytics(daysBack)) against the global store snapshot; PerformanceAnalytics.test mocks ../../api/paperTrading and echarts-for-react. SummaryCards/charts inside are unexported. Indirect: CompactStat primitives in the app stories.",
  ],
  [
    "LivePriceUpdater",
    "excluded: renders only a hidden div and opens the /api/paper/live/stream SSE fetch with reconnect backoff whenever the market is open (auth token, holidays gate, setPositions writes). LivePriceUpdater.test mocks fetch, the SSE reader, auth, config and both stores. No visual surface exists to story; the exported backoff constants are covered by that test.",
  ],
  [
    "BotSelector",
    "excluded: although prop-driven, it reads the live holiday store (useStoreSnapshot) and a wall-clock market gate (useMarketClockTick + isMarketOpenNow), so the Start affordance flips with real time of day/weekend; BotSelector.test injects a fixed clock and mocks ../../state/holidays and the holidays API. The WatchlistAndSymbols lane already excluded it for this reason. Indirect: bot summary fixtures are reused by the watchlist stories.",
  ],
  [
    "TanStackTable (paper-trading shim) — verified",
    "indirect, no new story: src/components/paper-trading/TanStackTable.tsx is a 25-line compatibility wrapper that delegates all rendering/sorting/grouping to components/common/TanStackTable and only supplies paper-family defaults (metricsPreset 'paper', defaultGroupExpanded true, getGroupKey String(value), remountChangedRows true). The common table is storied at App/Components/TanStackTable; the wrapper adds prop defaults, not a distinct visual surface.",
  ],
  [
    "localOverlays.tsx",
    "NEW (separable): Popover/PopoverTarget/PopoverDropdown and Menu/MenuTarget/MenuDropdown/MenuItem/MenuDivider are pure click/outside-click state with no fetch or store — storied directly in LocalOverlays in this folder (the PaperChart options popover is the production consumer).",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and indirect coverage",
  parameters: {
    docs: {
      description: {
        story:
          "Why every zero-prop paper-trading container is excluded here (store + fetch/poll/stream on mount, tests stub those modules) and where each separable child is covered instead. Each surface is its own labelled section at 980px.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={980}>
        <Stack gap="md">
          <Section label="Paper trading containers · coverage notes" note="Why the unstaged surfaces are absent — and where their children are storied">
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

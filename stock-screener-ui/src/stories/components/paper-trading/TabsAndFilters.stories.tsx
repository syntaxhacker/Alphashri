import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import { PaperTradingTabs } from "@/components/paper-trading/PaperTradingHelpers";
import { initialPaperTradingState } from "@/state/paperTrading";
import type { PaperTradingView } from "@/types/paperTrading";
import { solidStory } from "@/stories/solidStory";
import { Frame, PAGE_W, PAPER_POSITIONS, paperEquityTrade } from "./fixtures";

const meta: Meta = {
  title: "App/Paper Trading/Tabs",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The paper-trading view tab strip, fed a frozen copy of the initial store shape (view + counts only). " +
          "Excluded: LiveFilters/HistoryFilters/FiltersBar and the usePaperViewActions/useHistoryFilters hooks — their action objects couple global store setters to API refresh and bot start/stop calls, " +
          "so freezing them would require fabricating hook contracts. LivePriceUpdater is excluded as an SSE side-effect component that renders nothing. " +
          "PaperTradingView, PaperChart, PaperHistoryTable, ActivityFeed, AggregatedDashboard and PerformanceAnalytics are excluded as zero-prop store readers that fetch or poll on mount " +
          "(listBots/chart/analytics/activity/dashboard endpoints, auto-refresh timers, SSE). localOverlays Popover/Menu are excluded as duplicates of the existing @/ui Popover/Menu stories; " +
          "the paper-trading TanStackTable wrapper is excluded as a re-export shim over the common table, which already has a story.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const TabsLiveEmpty: Story = {
  name: "Tabs · live, no counts (page width)",
  parameters: {
    docs: {
      description: {
        story:
          "The view strip at page-header width over the frozen initial store shape with zero counts; switching tabs moves the local view signal and the readout follows.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [view, setView] = createSignal<PaperTradingView>(initialPaperTradingState.currentView);
      const state = () => ({ ...initialPaperTradingState, currentView: view() });
      return (
        <Frame width={PAGE_W}>
          <Stack gap="sm">
            <PaperTradingTabs state={state()} onViewChange={(v) => { if (v) setView(v as PaperTradingView); }} />
            <Text size="xs" c="dimmed">Current view: {view()}</Text>
          </Stack>
        </Frame>
      );
    }),
};

export const TabsHistoryWithCounts: Story = {
  name: "Tabs · history with counts (page width)",
  parameters: {
    docs: {
      description: {
        story: "History view active with live counts from the frozen book (2 positions, 1 trade) at page width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={PAGE_W}>
        <PaperTradingTabs
          state={{ ...initialPaperTradingState, currentView: "history", positions: PAPER_POSITIONS, trades: [paperEquityTrade()] }}
          onViewChange={() => undefined}
        />
      </Frame>
    )),
};

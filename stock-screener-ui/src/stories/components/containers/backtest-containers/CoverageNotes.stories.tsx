import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../../app/StoryFrame";

const meta: Meta = {
  title: "Containers/Backtest/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the backtest container lane: both remaining surfaces own their fetch and the " +
          "global backtest (and holiday) stores, and their tests stub those modules plus the child panels — " +
          "neither harness is reusable in Storybook. Their prop-driven children already have stories.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "BacktestHistory (src/components/backtest/BacktestHistory.tsx)",
    "excluded: rows come from fetchBacktestHistory() in an effect gated on props.active, loading a row writes the global backtest store (setSelectedStrategy/setParams/setResults/setChartDataBatch…), and delete/clear-all call the API behind window.confirm. BacktestHistory.test mocks ../../api/backtest and ../../state/backtest; with active=false the component would freeze on its permanent loader, so there is no deterministic story state. Indirect: the common TanStackTable stories and the common EmptyState/InlineLoader specimens.",
  ],
  [
    "BacktestPage (src/components/backtest/BacktestPage.tsx)",
    "excluded: page orchestrator over useStoreSnapshot(global backtest store + holiday store) whose effects call fetchStrategies()/fetchVariations()/fetchCosts()/loadHolidays(2026), syncs URL query params and persists trade-table sorting via useTablePrefs. BacktestPage.test mocks ../common/useTablePrefs, the ./index barrel children, ../../api/backtest, ../../state/holidays and zoomToTrade. Indirect: BacktestConfig/BacktestToolbar (Config & Toolbar), BacktestChart/BacktestChartTabs/BacktestLeftPanel/BacktestRightRail/CollapsiblePanel/BacktestTradeCharts (Charts & Panels) and the results tables (Results).",
  ],
  [
    "src/pages/backtest/index.tsx",
    "barrel only: a single re-export (`export { BacktestPage } from \"@/components/backtest\"`) with no UI of its own — classification follows BacktestPage above.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and indirect coverage",
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel title="Backtest containers · coverage notes" detail="Why the unstaged surfaces are absent" testId="story-backtest-coverage-frame">
          <Stack gap="xs">
            <For each={NOTES}>
              {([surface, reason], index) => (
                <Text size="sm" c="dimmed" data-testid={`story-backtest-coverage-${index()}`}>
                  {surface} — {reason}
                </Text>
              )}
            </For>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "../storyFrame";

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
    "BacktestPage (src/components/backtest/BacktestPage.tsx) — now storied",
    "page orchestrator over useStoreSnapshot(global backtest store + holiday store) whose effects call fetchStrategies()/fetchVariations()/loadHolidays(2026). BacktestPage.test mocks ../common/useTablePrefs, the ./index barrel children, ../../api/backtest, ../../state/holidays and zoomToTrade. Storied directly under App/Backtest/Page (empty pre-run / results loaded / loading run-in-flight) in the backtest lane; its children remain in Config & Toolbar, Charts & Panels and Results.",
  ],
  [
    "src/pages/backtest/index.tsx",
    "barrel only: a single re-export (`export { BacktestPage } from \"@/components/backtest\"`) with no UI of its own — classification follows BacktestPage above.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and indirect coverage",
  parameters: {
    docs: {
      description: {
        story:
          "Updated audit: BacktestHistory remains excluded here (its loader freezes without the live fetch), while BacktestPage is now storied directly under App/Backtest/Page. Each surface is its own labelled section at 980px.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={980}>
        <Stack gap="md">
          <Section label="Backtest containers · coverage notes" note="Why the unstaged surfaces are absent — and where their children are storied">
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

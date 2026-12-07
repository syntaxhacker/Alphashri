import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../../app/StoryFrame";

const meta: Meta = {
  title: "Containers/Replay/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the replay container lane: the config bar fetches on mount and the page is a " +
          "zero-prop composition over the SSE-driven replay hook; both tests replace those boundaries with " +
          "vi.mock module stubs that Storybook cannot reuse. The composed chart/log surface is already " +
          "storied through its prop-driven children.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "ReplayConfigBar (src/components/replay/ReplayConfig.tsx)",
    "excluded: onMount fires listBots(), loadHolidays(2026) and fetchSavedConfigs(); symbol search is a debounced searchSymbols() call, holiday warnings read the global holiday store via useStoreSnapshot, and save/load/delete go through the replay-config API. ReplayConfig.test mocks ../../api/bots, ../../state/holidays and TradingDatePicker, so its harness is not a storyable prop surface. Indirect: ScreenerSymbolPicker in App/Replay/Controls & Picker (closed-trigger state only — its Load action fetches and is not exercised) and TradingDatePicker in App/Components.",
  ],
  [
    "ReplayPage (src/components/replay/ReplayPage.tsx)",
    "excluded: zero-prop page whose useReplayState() hook drives the replay engine (candle streaming, run/stop, highlighting timers); ReplayPage.test mocks ./useReplayState and every child module (ReplayConfig, ReplayStats, ReplayPositions, ReplayMainView, ReplaySummary). No props exist to freeze. Indirect: the loaded chart+log composition is shown through ReplayMainView/ReplayChart in App/Replay/Charts, with stats/positions/summary in Tables & Stats.",
  ],
  [
    "src/pages/replay/index.tsx",
    "barrel only: a single re-export (`export { ReplayPage } from \"@/components/replay\"`) with no UI of its own — classification follows ReplayPage above.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and indirect coverage",
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel title="Replay containers · coverage notes" detail="Why the unstaged surfaces are absent" testId="story-replay-coverage-frame">
          <Stack gap="xs">
            <For each={NOTES}>
              {([surface, reason], index) => (
                <Text size="sm" c="dimmed" data-testid={`story-replay-coverage-${index()}`}>
                  {surface} — {reason}
                </Text>
              )}
            </For>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

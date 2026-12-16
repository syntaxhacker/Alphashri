import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "../storyFrame";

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
    "ReplayConfigBar (src/components/replay/ReplayConfig.tsx) — now storied",
    "onMount fires listBots(), loadHolidays(2026) and fetchSavedConfigs(); symbol search is a debounced searchSymbols() call, holiday warnings read the global holiday store via useStoreSnapshot, and save/load/delete go through the replay-config API. ReplayConfig.test mocks ../../api/bots, ../../state/holidays and TradingDatePicker. Storied directly under App/Replay/Page Sections (idle / no-date / running / holiday) in the replay lane, with its mount GETs served by a scoped fetch stub; ScreenerSymbolPicker (Controls & Picker) and TradingDatePicker (App/Components) cover the picker states.",
  ],
  [
    "ReplayPage (src/components/replay/ReplayPage.tsx) — now storied (empty state)",
    "zero-prop page whose useReplayState() hook drives the replay engine (candle streaming, run/stop, highlighting timers); ReplayPage.test mocks ./useReplayState and every child module. Storied at its designed empty initial state under App/Replay/Page Sections (store reset to fresh default; the SSE stream only starts from Run, which is never clicked — no fake stream). Loaded chart+log composition remains in App/Replay/Charts + Tables & Stats.",
  ],
  [
    "src/pages/replay/index.tsx",
    "barrel only: a single re-export (`export { ReplayPage } from \"@/components/replay\"`) with no UI of its own — classification follows ReplayPage above.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and indirect coverage",
  parameters: {
    docs: {
      description: {
        story:
          "Updated audit: ReplayConfigBar and ReplayPage are now storied under App/Replay/Page Sections (scoped fetch stub; SSE never started). This file records the boundary reasons and pointers. Each surface is its own labelled section at 980px.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={980}>
        <Stack gap="md">
          <Section label="Replay containers · coverage notes" note="Config bar + page now storied under App/Replay/Page Sections">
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

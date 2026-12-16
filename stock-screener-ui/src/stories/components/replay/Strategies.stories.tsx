import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import week52ChaserPlugin, { DATES } from "@/components/replay/strategies/week52Chaser";
import type { ReplayBundle } from "@/components/replay/tick";
import { solidStory } from "@/stories/solidStory";
import { Frame, TICK_BARS, TICK_TRADES } from "./fixtures";

const DETAIL = "frozen tick bundle · plugin surfaces are pure functions of the bundle";

const meta: Meta = {
  title: "App/Replay/Strategies",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "week52Chaser has no renderable component export: its default export is a ReplayStrategyPlugin object (spec) and its only named export is the DATES constant. " +
          "The honest frozen surface is therefore the plugin itself — panel chips (tradeStatChips), summary string and card explainer over a fixed bundle. " +
          "ReplayShell is storied in PageSections with this manual plugin pre-Run (it owns fetch+abort against the plugin endpoint and the playback clock; " +
          "a loaded shell story would need the /api/poc/replay/week52-chaser payload, which the manual plugin only fetches on Run). StrategySwitcher is storied in PageSections inside its MemoryRouter harness.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const BUNDLE: ReplayBundle = { bars: TICK_BARS, trades: TICK_TRADES };

export const Week52PluginPanel: Story = {
  name: "week52Chaser plugin · panel chips",
  parameters: {
    docs: {
      description: {
        story:
          "plugin.panel(bundle) — the shared stat chips rendered by the plugin object over the frozen tick bundle; mode/runMode/sessions caption below.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} title="52W Chaser · plugin panel" detail={DETAIL} testId="story-replay-strategy-panel-frame">
        <Stack gap="sm">
          {week52ChaserPlugin.panel?.(BUNDLE, {})}
          <Text size="xs" c="dimmed">
            {week52ChaserPlugin.label} · {week52ChaserPlugin.mode} · {week52ChaserPlugin.runMode} · sessions: {DATES.join(", ")}
          </Text>
        </Stack>
      </Frame>
    )),
};

export const Week52PluginSummaryAndExplainer: Story = {
  name: "week52Chaser plugin · summary + explainer",
  parameters: {
    docs: {
      description: {
        story:
          "plugin.summary(bundle) as the headline line, the first trade's card explainer beneath it, and the plugin's declared params as a caption.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} title="52W Chaser · summary + explainer" detail={DETAIL} testId="story-replay-strategy-summary-frame">
        <Stack gap="sm">
          <Text size="sm">{String(week52ChaserPlugin.summary?.(BUNDLE, {}))}</Text>
          <Text size="xs" c="dimmed">{week52ChaserPlugin.card?.explainer?.(TICK_TRADES[0], {})}</Text>
          <Text size="xs" c="dimmed">Params: {week52ChaserPlugin.params.map((p) => p.name).join(", ")}</Text>
        </Stack>
      </Frame>
    )),
};

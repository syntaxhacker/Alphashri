import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import week52ChaserPlugin, { DATES } from "@/components/replay/strategies/week52Chaser";
import type { ReplayBundle } from "@/components/replay/tick";
import { solidStory } from "@/stories/solidStory";
import { Frame, TICK_BARS, TICK_TRADES } from "./fixtures";

const meta: Meta = {
  title: "App/Replay/Strategies",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "week52Chaser has no renderable component export: its default export is a ReplayStrategyPlugin object (spec) and its only named export is the DATES constant. " +
          "The honest frozen surface is therefore the plugin itself — panel chips (tradeStatChips), summary string and card explainer over a fixed bundle. " +
          "ReplayShell is excluded: it owns fetch+abort against the plugin endpoint and the playback clock; even for this manual plugin, " +
          "a shell story would be empty chrome until Run fetches /api/poc/replay/week52-chaser. StrategySwitcher is excluded: it renders nothing without a live Router and navigates on change.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const BUNDLE: ReplayBundle = { bars: TICK_BARS, trades: TICK_TRADES };

export const Week52PluginPanel: Story = {
  name: "52W Chaser · plugin panel",
  parameters: { docs: { description: { story: "plugin.panel(bundle) — the shared stat chips rendered by the plugin object." } } },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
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
  name: "52W Chaser · summary + explainer",
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="sm">
          <Text size="sm">{String(week52ChaserPlugin.summary?.(BUNDLE, {}))}</Text>
          <Text size="xs" c="dimmed">{week52ChaserPlugin.card?.explainer?.(TICK_TRADES[0], {})}</Text>
          <Text size="xs" c="dimmed">Params: {week52ChaserPlugin.params.map((p) => p.name).join(", ")}</Text>
        </Stack>
      </Frame>
    )),
};

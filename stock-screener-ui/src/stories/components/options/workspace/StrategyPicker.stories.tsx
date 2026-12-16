import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack } from "@/ui";
import { StrategyPicker } from "@/components/options/workspace/common/StrategyPicker";
import { solidStory } from "@/stories/solidStory";
import {
  ActionReadout,
  NARROW,
  Specimen,
  strategyChainRows,
  strategyPickerFixture,
  WS_EXPIRY,
  WS_LOT,
  WS_LEFT_W,
  WS_SPOT,
  WS_SYMBOL,
} from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/StrategyPicker",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Tiered preset/template list over the frozen NIFTY chain (17 strikes, 50-point step, 15% ATM IV " +
          "as of 2026-11-20 09:15 IST). Applying a preset only calls the injected store spy; legs are built " +
          "at ₹ per unit × 75 lot, expiry 2026-11-26. In the shell the picker is the 264px left rail, " +
          "so the desktop specimen uses that width (the rail scrolls internally).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Picker() {
  const fixture = strategyPickerFixture();
  return (
    <Stack gap="xs">
      <StrategyPicker
        store={fixture.store}
        symbol={WS_SYMBOL}
        expiry={WS_EXPIRY}
        spot={WS_SPOT}
        rows={strategyChainRows()}
        lotSize={WS_LOT}
        className="min-h-[360px]"
      />
      <ActionReadout value={fixture.applied()} />
    </Stack>
  );
}

export const PickerDesktop: Story = {
  name: "Picker · left rail 264",
  parameters: {
    docs: { description: { story: "Four tiers with live leg summaries at the real 264px rail width; selecting a row records the preset on the spy." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_LEFT_W} height={880}>
        <Picker />
      </Specimen>
    )),
};

export const PickerNarrow: Story = {
  name: "Picker · narrow 390",
  parameters: {
    docs: { description: { story: "Same catalogue at 390px; tier headers and leg summaries stay on one line." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={NARROW} height={500}>
        <Picker />
      </Specimen>
    )),
};

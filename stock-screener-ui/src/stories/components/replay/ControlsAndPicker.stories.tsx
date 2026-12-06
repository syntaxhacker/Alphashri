import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import ReplayControls from "@/components/replay/core/ReplayControls";
import { ScreenerSymbolPicker } from "@/components/replay/ScreenerSymbolPicker";
import { solidStory } from "@/stories/solidStory";
import { Frame, TICK_T0 } from "./fixtures";

const meta: Meta = {
  title: "App/Replay/Controls & Picker",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Playback strip and the screener symbol picker trigger. ReplayControls is purely presentational (speed/scrub/clock props). " +
          "ScreenerSymbolPicker is shown only in its closed-trigger state: opening is safe, but its Load action fetches the screener API and is not exercised.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const ControlsPaused: Story = {
  name: "Controls · paused at start",
  render: () =>
    solidStory(() => {
      const [playing, setPlaying] = createSignal(false);
      const [speed, setSpeed] = createSignal(15);
      const [clock, setClock] = createSignal(TICK_T0);
      return (
        <Frame width={880}>
          <ReplayControls
            playing={playing()}
            loading={false}
            disabled={false}
            speed={speed()}
            t0={TICK_T0}
            tEnd={TICK_T0 + 1800}
            clock={clock()}
            closedCount={0}
            revealedCount={1}
            net={0}
            onPlayToggle={() => setPlaying((v) => !v)}
            onSpeedChange={setSpeed}
            onJump={setClock}
          />
        </Frame>
      );
    }),
};

export const ControlsPlayingLoadingError: Story = {
  name: "Controls · playing / loading / error",
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="sm">
          <ReplayControls
            playing
            loading
            disabled={false}
            speed={60}
            t0={TICK_T0}
            tEnd={TICK_T0 + 1800}
            clock={TICK_T0 + 900}
            closedCount={3}
            revealedCount={5}
            net={-24.5}
            onPlayToggle={() => undefined}
            onSpeedChange={() => undefined}
            onJump={() => undefined}
          />
          <ReplayControls
            playing={false}
            loading={false}
            disabled
            speed={1}
            t0={0}
            tEnd={0}
            clock={0}
            closedCount={0}
            revealedCount={0}
            net={0}
            error="Replay stream unavailable"
            onPlayToggle={() => undefined}
            onSpeedChange={() => undefined}
            onJump={() => undefined}
          />
        </Stack>
      </Frame>
    )),
};

export const SymbolPickerClosed: Story = {
  name: "Symbol picker · closed trigger",
  parameters: { docs: { description: { story: "Closed state only; the modal’s Load button would call the screener endpoint and is intentionally not clicked." } } },
  render: () =>
    solidStory(() => (
      <Frame width={520}>
        <Stack gap="xs">
          <Text size="xs" c="dimmed">Existing symbols: NETWEB. Opening adds screener rows.</Text>
          <ScreenerSymbolPicker symbols={["NETWEB"]} onAddSymbols={() => undefined} />
        </Stack>
      </Frame>
    )),
};

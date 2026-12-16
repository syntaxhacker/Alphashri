import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import ReplayControls from "@/components/replay/core/ReplayControls";
import { ScreenerSymbolPicker } from "@/components/replay/ScreenerSymbolPicker";
import { solidStory } from "@/stories/solidStory";
import { Frame, TICK_T0 } from "./fixtures";

const DETAIL = "frozen tick clock · fixture props, no stream";

const meta: Meta = {
  title: "App/Replay/ControlsAndPicker",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Playback strip and the screener symbol picker trigger. ReplayControls is purely presentational (speed/scrub/clock props): paused, playing+loading and disabled+error are all prop states, so no playback timer or stream is needed. " +
          "ScreenerSymbolPicker is shown only in its closed-trigger state: opening is safe, but its Load action fetches the screener API and is not exercised.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const ControlsPaused: Story = {
  name: "ReplayControls · paused at start",
  parameters: {
    docs: {
      description: {
        story:
          "Live local state: play toggles, speed changes and scrubbing move the clock signal — the strip's own behaviour, with no stream behind it.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [playing, setPlaying] = createSignal(false);
      const [speed, setSpeed] = createSignal(15);
      const [clock, setClock] = createSignal(TICK_T0);
      return (
        <Frame width={1180} title="Controls · paused at start" detail={DETAIL} testId="story-replay-controls-paused-frame">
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

export const ControlsPlayingLoading: Story = {
  name: "ReplayControls · playing + loading",
  parameters: {
    docs: {
      description: {
        story:
          "Playing at 60× while the feed loads: play icon flips to pause, the loading affordance " +
          "shows beside the clock, and counters/net reflect 5 revealed / 3 closed trades at −24.5.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180} title="Controls · playing + loading" detail={DETAIL} testId="story-replay-controls-playing-frame">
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
      </Frame>
    )),
};

export const ControlsDisabledError: Story = {
  name: "ReplayControls · disabled + error",
  parameters: {
    docs: {
      description: {
        story:
          "The pre-run/error read: disabled strip at a zero clock with the stream-error " +
          "message ('Replay stream unavailable') beside the controls.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180} title="Controls · disabled + error" detail={DETAIL} testId="story-replay-controls-error-frame">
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
      </Frame>
    )),
};

export const SymbolPickerClosed: Story = {
  name: "ScreenerSymbolPicker · closed trigger",
  parameters: {
    docs: {
      description: {
        story:
          "Closed trigger only, framed at its real inline width beside the config bar's " +
          "symbol chips. The modal's Load button would call the screener endpoint and is " +
          "intentionally not clicked.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880} title="Symbol picker · closed trigger" detail={DETAIL} testId="story-replay-picker-frame">
        <Stack gap="xs">
          <Text size="xs" c="dimmed">Existing symbols: NETWEB. Opening adds screener rows.</Text>
          <ScreenerSymbolPicker symbols={["NETWEB"]} onAddSymbols={() => undefined} />
        </Stack>
      </Frame>
    )),
};

import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { SegmentedControl, Stack, Text } from "@/ui";
import { FootprintCanvas } from "@/pages/orderflow/FootprintCanvas";
import type { FootprintMode } from "@/pages/orderflow/footprintModel";
import { solidStory } from "@/stories/solidStory";
import { EMPTY_ORDERFLOW_PAYLOAD, emptyFootprintModel, ORDERFLOW_SNAPSHOT_LABEL, STORY_ORDERFLOW_PAYLOAD, storyFootprintModel } from "./fixtures";
import { Frame, Section } from "./storyFrame";

const meta: Meta = {
  title: "App/OrderFlow/FootprintCanvas",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The footprint canvas from src/pages/orderflow/FootprintCanvas.tsx, drawn from the frozen tape " +
          "and the pure buildFootprint/buildLayout model in ./fixtures.ts (the same derivations the unit " +
          "tests assert). The host carries an explicit height so ResizeObserver sizes the plot; in a real " +
          "browser pan (drag), wheel zoom, double-click reset and Tab + Shift+arrows cell inspection work. " +
          "No feed or network: the payload is a literal. The empty-payload story shows the canvas before the first tick.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const MODES: { value: FootprintMode; label: string }[] = [
  { value: "split", label: "Bid × Ask" },
  { value: "delta", label: "Delta" },
  { value: "total", label: "Volume" },
];

export const Modes: Story = {
  name: "FootprintCanvas · cell modes (1024px)",
  parameters: {
    docs: {
      description: {
        story:
          "Signal-driven cell-mode switch at a deliberate 1024×420 pane: split bid×ask (default), signed delta, or total volume cells " +
          "over the same frozen footprint. The readout tracks the active mode.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [mode, setMode] = createSignal<FootprintMode>("split");
      const model = storyFootprintModel();
      return (
        <Frame width={1024}>
          <Section label="Footprint · cell modes" note={ORDERFLOW_SNAPSHOT_LABEL}>
            <Stack gap="sm">
              <SegmentedControl
                size="xs"
                data={MODES}
                value={mode()}
                onChange={(value) => setMode((value as FootprintMode) ?? "split")}
                data-testid="story-footprint-mode"
              />
              <Text size="xs" c="dimmed" data-testid="story-footprint-mode-value">
                Cell mode: {mode()}
              </Text>
              <div style={{ height: "420px", width: "100%" }}>
                <FootprintCanvas payload={STORY_ORDERFLOW_PAYLOAD} mode={mode()} model={model} />
              </div>
            </Stack>
          </Section>
        </Frame>
      );
    }),
};

export const Narrow390: Story = {
  name: "FootprintCanvas · narrow 390",
  parameters: {
    docs: {
      description: {
        story:
          "At 390px the layout drops the book ladder (buildLayout compact branch): the plot and delta " +
          "strip keep the full width and cell numbers give way to the candle strip. The frame is exactly 390px wide.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={390}>
        <Section label="Footprint · narrow (390px)" note="Compact layout: book ladder dropped, candle strip takes the width">
          <div style={{ height: "360px", width: "390px" }}>
            <FootprintCanvas payload={STORY_ORDERFLOW_PAYLOAD} model={storyFootprintModel()} />
          </div>
        </Section>
      </Frame>
    )),
};

export const EmptyPayload: Story = {
  name: "FootprintCanvas · empty payload (pre-tick)",
  parameters: {
    docs: {
      description: {
        story:
          "The zeroed payload (no bars, no profile, no book) the page holds before the first tick: the canvas host still mounts at 1024×360 and paints its empty plot area instead of crashing on missing bars.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1024}>
        <Section label="Footprint · empty payload" note="Zeroed session · no bars/profile/book — pre-first-tick state">
          <div style={{ height: "360px", width: "100%" }}>
            <FootprintCanvas payload={EMPTY_ORDERFLOW_PAYLOAD} model={emptyFootprintModel()} />
          </div>
        </Section>
      </Frame>
    )),
};

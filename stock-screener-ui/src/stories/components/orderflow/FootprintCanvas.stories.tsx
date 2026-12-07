import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { SegmentedControl, Text } from "@/ui";
import { FootprintCanvas } from "@/pages/orderflow/FootprintCanvas";
import type { FootprintMode } from "@/pages/orderflow/footprintModel";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import { ORDERFLOW_SNAPSHOT_LABEL, STORY_ORDERFLOW_PAYLOAD, storyFootprintModel } from "./fixtures";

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
          "No feed or network: the payload is a literal.",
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
  name: "FootprintCanvas · cell modes",
  parameters: {
    docs: {
      description: {
        story:
          "Signal-driven cell-mode switch: split bid×ask (default), signed delta, or total volume cells " +
          "over the same frozen footprint. The readout tracks the active mode.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [mode, setMode] = createSignal<FootprintMode>("split");
      const model = storyFootprintModel();
      return (
        <DemoStack width={1024}>
          <DemoPanel title="Footprint" detail={ORDERFLOW_SNAPSHOT_LABEL} testId="story-footprint-frame">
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
          </DemoPanel>
        </DemoStack>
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
          "strip keep the full width and cell numbers give way to the candle strip.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Footprint · 390" testId="story-footprint-narrow-frame">
          <Specimen label="390px viewport" width="390px">
            <div style={{ height: "360px", width: "390px" }}>
              <FootprintCanvas payload={STORY_ORDERFLOW_PAYLOAD} model={storyFootprintModel()} />
            </div>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

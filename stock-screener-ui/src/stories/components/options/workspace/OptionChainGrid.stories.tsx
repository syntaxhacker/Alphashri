import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text } from "@/ui";
import { OptionChainGrid } from "@/components/options/workspace/common/OptionChainGrid";
import { solidStory } from "@/stories/solidStory";
import { chainGridRows, NARROW, Specimen, WS_RIGHT_W, WS_SPOT } from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/OptionChainGrid",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "CE/PE quote grid over the frozen NIFTY chain (17 strikes, 50-point step, spot 24,150 as of " +
          "2026-11-20 09:15 IST). Bid/ask/last are ₹ per unit, OI is contracts, IV is vol points. " +
          "Picking a cell only updates a local signal; no chain endpoint is called. In the shell " +
          "this grid is the 440px right rail (OptionsWorkspaceShell grid), so specimens use that width.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Grid() {
  const [selected, setSelected] = createSignal(24200);
  return (
    <>
      <OptionChainGrid
        rows={chainGridRows()}
        spot={WS_SPOT}
        selectedStrike={selected()}
        onPick={(strike) => setSelected(strike)}
        className="min-h-[300px]"
      />
      <Text size="xs" c="muted" className="font-mono tabular-nums">{`selected strike: ${selected()}`}</Text>
    </>
  );
}

export const WideGrid: Story = {
  name: "Chain · right rail 440",
  parameters: {
    docs: { description: { story: "Both CE and PE sides with ATM highlight at 24,150 in the 440px right rail; the All toggle reveals all 17 strikes." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_RIGHT_W} height={440}>
        <Grid />
      </Specimen>
    )),
};

export const NarrowGrid: Story = {
  name: "Chain · narrow 390",
  parameters: {
    docs: { description: { story: "One side at a time at 390px with a CE/PE toggle; units are unchanged." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={NARROW} height={440}>
        <Grid />
      </Specimen>
    )),
};

export const EmptyChain: Story = {
  name: "Chain · empty",
  parameters: {
    docs: { description: { story: "No rows: the grid shows the shared empty slot rather than a zero-priced ladder." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_RIGHT_W} height={160}>
        <OptionChainGrid rows={[]} spot={WS_SPOT} />
      </Specimen>
    )),
};

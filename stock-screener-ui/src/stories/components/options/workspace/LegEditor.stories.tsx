import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack } from "@/ui";
import { LegEditor } from "@/components/options/workspace/common/LegEditor";
import { solidStory } from "@/stories/solidStory";
import {
  ActionReadout,
  bearPutLegs,
  ironCondorLegs,
  legEditorFixture,
  LEG_EXPIRIES,
  LEG_STRIKES,
  NARROW,
  Specimen,
  WS_EXPIRY,
  WS_LOT,
  WS_RIGHT_W,
  WS_SPOT,
  WS_SYMBOL,
} from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/LegEditor",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Editable leg chips for the canonical workspace model. Qty is contracts, multiplier is 75 (₹ per " +
          "index point), entry premium is ₹/unit; fixture is NIFTY 26-Nov as of 2026-11-20 09:15 IST. " +
          "All mutations land on local signals/spies, never on a store or endpoint. In the shell the " +
          "editor is the 440px right rail under the chain grid, so desktop specimens use that width.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Editor(props: { legs: ReturnType<typeof bearPutLegs> }) {
  const fixture = legEditorFixture(props.legs);
  return (
    <Stack gap="xs">
      <LegEditor
        store={fixture.store}
        legs={fixture.legs()}
        symbol={WS_SYMBOL}
        expiry={WS_EXPIRY}
        spot={WS_SPOT}
        strikes={LEG_STRIKES}
        expiries={LEG_EXPIRIES}
        lotSize={WS_LOT}
        className="min-h-[300px]"
      />
      <ActionReadout value={fixture.last()} />
    </Stack>
  );
}

export const BearPutSpread: Story = {
  name: "Legs · bear put spread (right rail 440)",
  parameters: {
    docs: {
      description: { story: "Two legs, 1 lot each; net debit ₹7,200 at 168/72 ₹/unit, expiry 2026-11-26." },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_RIGHT_W} height={340}>
        <Editor legs={bearPutLegs()} />
      </Specimen>
    )),
};

export const IronCondorNarrow: Story = {
  name: "Legs · iron condor 390",
  parameters: {
    docs: { description: { story: "Four legs at 390px; chips wrap and the net credit uses the same ₹/unit × 75 units." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={NARROW} height={500}>
        <Editor legs={ironCondorLegs()} />
      </Specimen>
    )),
};

export const EmptyLegs: Story = {
  name: "Legs · empty",
  parameters: {
    docs: { description: { story: "No legs: add/copy/remove are guarded and the net reads an em dash." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_RIGHT_W} height={340}>
        <Editor legs={[]} />
      </Specimen>
    )),
};

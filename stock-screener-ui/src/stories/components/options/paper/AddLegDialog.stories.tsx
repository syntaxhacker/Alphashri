import type { Meta, StoryObj } from "@storybook/html-vite";
import { AddLegDialog } from "@/components/options-paper/AddLegDialog";
import { solidStory } from "@/stories/solidStory";
import { fullPosition, PaperSpecimen, paperPosition } from "./paperStoryFixtures";

const meta: Meta = {
  title: "Options/Paper/Add Leg Dialog",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Add-a-leg modal over an existing paper structure: current legs as chips, ACTION / " +
          "OPTION / STRIKE / LOTS inputs and an IST entry time. Fixture: NIFTY 24DEC bull call " +
          "spread, spot 24,350 as of 2026-11-27 09:45 IST, one lot of 75. Submit is never driven " +
          "to the API in a story — the strike starts empty and a full structure is capped, so " +
          "clicking ADD LEG only surfaces the inline validation the component tests pin; the " +
          "posting path (addOptionPaperLeg) is covered there.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const OpenWithStructure: Story = {
  render: () =>
    solidStory(() => (
      <PaperSpecimen width={640}>
        <AddLegDialog opened position={paperPosition()} onClose={() => undefined} />
      </PaperSpecimen>
    )),
};

export const FullStructure: Story = {
  render: () =>
    solidStory(() => (
      <PaperSpecimen width={640}>
        <AddLegDialog opened position={fullPosition()} onClose={() => undefined} />
      </PaperSpecimen>
    )),
};

export const NoPositionSelected: Story = {
  render: () =>
    solidStory(() => (
      <PaperSpecimen width={640}>
        <AddLegDialog opened position={null} onClose={() => undefined} />
      </PaperSpecimen>
    )),
};

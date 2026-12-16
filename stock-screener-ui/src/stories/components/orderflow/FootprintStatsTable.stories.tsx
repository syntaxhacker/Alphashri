import type { Meta, StoryObj } from "@storybook/html-vite";
import { FootprintStatsTable } from "@/pages/orderflow/FootprintStatsTable";
import { solidStory } from "@/stories/solidStory";
import { ORDERFLOW_SNAPSHOT_LABEL, storyFootprintModel } from "./fixtures";
import { Frame, Section } from "./storyFrame";

const meta: Meta = {
  title: "App/OrderFlow/FootprintStatsTable",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The DOM per-bar strip under the footprint canvas from src/pages/orderflow/FootprintStatsTable.tsx: " +
          "BAR / VOL / Δ / POC for the last 30 bars in a horizontally scrollable region. Pure props " +
          "(FootprintColumn[]), derived from the frozen tape in ./fixtures.ts.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Loaded: Story = {
  name: "FootprintStatsTable · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Twelve frozen bars at the strip's real 1024px width: delta cells carry the buy/sell ink, POC is the per-bar volume peak price. The region scrolls horizontally past 30 bars in the app.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1024}>
        <Section label="Bar stats · loaded" note={ORDERFLOW_SNAPSHOT_LABEL}>
          <FootprintStatsTable columns={storyFootprintModel().columns} />
        </Section>
      </Frame>
    )),
};

export const Empty: Story = {
  name: "FootprintStatsTable · empty",
  parameters: {
    docs: {
      description: {
        story: "No columns renders the explicit 'No bars in view.' state under the BAR STATS header.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1024}>
        <Section label="Bar stats · empty" note="columns=[] — header kept, explicit no-bars line">
          <FootprintStatsTable columns={[]} />
        </Section>
      </Frame>
    )),
};

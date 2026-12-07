import type { Meta, StoryObj } from "@storybook/html-vite";
import { FootprintStatsTable } from "@/pages/orderflow/FootprintStatsTable";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ORDERFLOW_SNAPSHOT_LABEL, storyFootprintModel } from "./fixtures";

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
        story: "Twelve frozen bars: delta cells carry the buy/sell ink, POC is the per-bar volume peak price.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Bar stats" detail={ORDERFLOW_SNAPSHOT_LABEL} testId="story-footprint-stats-frame">
          <FootprintStatsTable columns={storyFootprintModel().columns} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const Empty: Story = {
  name: "FootprintStatsTable · empty",
  parameters: {
    docs: {
      description: { story: "No columns renders the explicit 'No bars in view.' state under the BAR STATS header." },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Bar stats · empty" testId="story-footprint-stats-empty-frame">
          <FootprintStatsTable columns={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};

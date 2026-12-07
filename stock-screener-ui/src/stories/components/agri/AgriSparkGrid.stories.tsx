import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { AgriSparkGrid } from "@/pages/agri/AgriSparkGrid";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { SPARK_ROWS } from "./fixtures";

const meta: Meta = {
  title: "App/Agri/Spark Grid",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Pure-props sparkline cell grid from src/pages/agri/AgriSparkGrid.tsx: each cell is a native " +
          "button labelled with the latest modal ₹/quintal and 1M change; a row with no finite path " +
          "draws the dashed gap line instead of inventing a trend. Fixtures are the AgriSparkGrid.test.tsx " +
          "rows. AgriPage (which builds these rows from the prices payload) is excluded — see Agri Coverage Notes.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const LoadedSelected: Story = {
  name: "Loaded · selected cell",
  parameters: {
    docs: {
      description: {
        story:
          "Onion is selected (accent border/polyline, aria-pressed=true); wheat rises in agri-up ink, " +
          "onion falls in agri-down ink, groundnut has no path and dashes.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Spark grid · onion selected" testId="story-agri-spark-frame">
          <AgriSparkGrid rows={SPARK_ROWS} selected="onion" onSelect={() => undefined} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const Interactive: Story = {
  name: "Interactive · click / Enter / Space",
  parameters: {
    docs: {
      description: {
        story:
          "Selection is a real signal: click, Enter or Space on a cell moves the accent border and " +
          "aria-pressed to that commodity, including the path-less groundnut cell.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal("onion");
      return (
        <DemoStack width={880}>
          <DemoPanel title="Spark grid · interactive" testId="story-agri-spark-interactive-frame">
            <AgriSparkGrid rows={SPARK_ROWS} selected={selected()} onSelect={(key) => setSelected(key)} />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const Empty: Story = {
  name: "Empty · no rows",
  parameters: {
    docs: {
      description: {
        story:
          "No rows renders an empty grid container with no cells and no copy; AgriPage supplies its own " +
          "empty panel around this grid when the universe is empty.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Spark grid · empty" testId="story-agri-spark-empty-frame">
          <AgriSparkGrid rows={[]} selected="" onSelect={() => undefined} />
        </DemoPanel>
      </DemoStack>
    )),
};

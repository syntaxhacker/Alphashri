import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import { AgriSparkGrid } from "@/pages/agri/AgriSparkGrid";
import { solidStory } from "@/stories/solidStory";
import { SPARK_ROWS } from "./fixtures";
import { Frame, Section } from "./storyFrame";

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
          "rows. AgriPage (which builds these rows from the prices payload) is storied in AgriPage.stories.tsx " +
          "— see Agri Coverage Notes. The component has no loading/error props, so none are invented here.",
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
          "onion falls in agri-down ink, groundnut has no path and dashes — at the 1024px spark-universe width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1024}>
        <Section label="Spark grid · onion selected" note="₹/quintal modal + 1M change per cell · groundnut has no finite path and dashes (honest gap)">
          <AgriSparkGrid rows={SPARK_ROWS} selected="onion" onSelect={() => undefined} />
        </Section>
      </Frame>
    )),
};

export const Interactive: Story = {
  name: "Interactive · click / Enter / Space",
  parameters: {
    docs: {
      description: {
        story:
          "Selection is a real signal: click, Enter or Space on a cell moves the accent border and " +
          "aria-pressed to that commodity (including the path-less groundnut cell), proven by the readout.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal("onion");
      return (
        <Frame width={1024}>
          <Section label="Spark grid · interactive" note="Click / Enter / Space a cell to move the selection">
            <Stack gap="sm">
              <AgriSparkGrid rows={SPARK_ROWS} selected={selected()} onSelect={(key) => setSelected(key)} />
              <Text size="xs" c="secondary" aria-live="polite">selected={selected()}</Text>
            </Stack>
          </Section>
        </Frame>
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
          "empty panel around this grid when the universe is empty. The labelled section heading keeps the empty specimen readable.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1024}>
        <Section label="Spark grid · empty" note="rows=[] — grid container only (page owns the empty panel)">
          <AgriSparkGrid rows={[]} selected="" onSelect={() => undefined} />
        </Section>
      </Frame>
    )),
};

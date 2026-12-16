import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Text } from "@/ui";
import { Proximity52View } from "@/components/market/Proximity52View";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ChartStage } from "./ChartStage";
import { MARKET_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

type Proximity52Args = { scenario: "data" | "empty" };

const meta: Meta<Proximity52Args> = {
  title: "App/Components/Proximity52View",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis '52W proximity' view from src/components/market/Proximity52View.tsx. " +
          "Scatter: x = signed gap of close vs the stored 52W high (negative below, 0 at the high at " +
          "the right edge, positive above), y = 1D change %, colour = proximity band (at/above high " +
          "green, ≤1% below teal, ≤3% below amber, else grey), area = √market cap, largest caps carry " +
          "logo overlays. There are no text labels; the tooltip names the row. ETFs and rows missing " +
          "either leg are excluded and counted in the footer.",
      },
    },
  },
  args: { scenario: "data" },
  argTypes: {
    scenario: {
      control: "inline-radio",
      options: ["data", "empty"],
      description: "Frozen rows or the no-eligible-rows state.",
    },
  },
};
export default meta;
type Story = StoryObj<Proximity52Args>;

const proximity52Story = (args: Proximity52Args) =>
  solidStory(() => {
    const [picked, setPicked] = createSignal<string | null>(null);
    return (
      <DemoStack width={1024}>
        <DemoPanel
          title="52W proximity · NSE snapshot"
          detail={SNAPSHOT_LABEL}
          meta="gap to 52W high · 1D change · √market cap"
          testId="story-proximity52-frame"
        >
          <Show when={picked()}>
            <Text size="xs" c="dimmed">Selected symbol: {picked()}</Text>
          </Show>
          <ChartStage>
            <Proximity52View
              rows={args.scenario === "data" ? MARKET_ROWS : []}
              onSymbolClick={setPicked}
            />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    );
  });

export const Playground: Story = {
  render: (args) => proximity52Story(args),
};

/** The proximity scatter: near-high names hug the 0 line at the right edge. */
export const Chart: Story = {
  render: (args) => proximity52Story({ ...args, scenario: "data" }),
};

/** No eligible rows (empty universe / all excluded) means nothing to plot. */
export const Empty: Story = {
  render: (args) => proximity52Story({ ...args, scenario: "empty" }),
};

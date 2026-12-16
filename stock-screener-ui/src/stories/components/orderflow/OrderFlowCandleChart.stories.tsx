import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { SegmentedControl, Stack, Text } from "@/ui";
import { OrderFlowCandleChart } from "@/pages/orderflow/OrderFlowCandleChart";
import { solidStory } from "@/stories/solidStory";
import { EMPTY_ORDERFLOW_PAYLOAD, ORDERFLOW_SNAPSHOT_LABEL, STORY_ORDERFLOW_PAYLOAD } from "./fixtures";
import { Frame, Section } from "./storyFrame";

const meta: Meta = {
  title: "App/OrderFlow/OrderFlowCandleChart",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The candle + absorption view from src/pages/orderflow/OrderFlowCandleChart.tsx over the frozen " +
          "tape in ./fixtures.ts. This is the one place the real lightweight-charts library renders in the " +
          "story: the unit tests mock that library boundary because jsdom has no canvas, but a browser " +
          "story needs no mock — pan/zoom and the absorption overlay use the chart's own coordinates. " +
          "No @/ui mock and no network.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Timeframes: Story = {
  name: "OrderFlowCandleChart · timeframes (1024px)",
  parameters: {
    docs: {
      description: {
        story:
          "Signal-driven 1m / 5m / 15m aggregation of the same twelve 1-minute bars (aggregateBars) at a deliberate 1024×380 pane. " +
          "Day high/low and session POC/VAH/VAL price lines come from the frozen payload profile.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [minutes, setMinutes] = createSignal("1");
      return (
        <Frame width={1024}>
          <Section label="Order-flow candles · timeframes" note={ORDERFLOW_SNAPSHOT_LABEL}>
            <Stack gap="sm">
              <SegmentedControl
                size="xs"
                data={[
                  { value: "1", label: "1m" },
                  { value: "5", label: "5m" },
                  { value: "15", label: "15m" },
                ]}
                value={minutes()}
                onChange={(value) => setMinutes(value ?? "1")}
                data-testid="story-candle-tf"
              />
              <Text size="xs" c="dimmed" data-testid="story-candle-tf-value">
                Timeframe: {minutes()}m
              </Text>
              <div style={{ height: "380px", width: "100%" }}>
                <OrderFlowCandleChart payload={STORY_ORDERFLOW_PAYLOAD} minutes={Number(minutes())} />
              </div>
            </Stack>
          </Section>
        </Frame>
      );
    }),
};

export const EmptyPayload: Story = {
  name: "OrderFlowCandleChart · empty payload",
  parameters: {
    docs: {
      description: {
        story:
          "The zeroed pre-tick payload (no bars/profile): the chart surface mounts at the same 1024×380 pane with empty axes and no price lines — the component guards `bars.length` before fitting, so this is a blank chart, not an error.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1024}>
        <Section label="Order-flow candles · empty" note="Zeroed session · no bars/profile — pre-first-tick state">
          <div style={{ height: "380px", width: "100%" }}>
            <OrderFlowCandleChart payload={EMPTY_ORDERFLOW_PAYLOAD} minutes={5} />
          </div>
        </Section>
      </Frame>
    )),
};

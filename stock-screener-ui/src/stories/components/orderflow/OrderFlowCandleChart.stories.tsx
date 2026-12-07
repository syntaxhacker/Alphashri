import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { SegmentedControl, Text } from "@/ui";
import { OrderFlowCandleChart } from "@/pages/orderflow/OrderFlowCandleChart";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ORDERFLOW_SNAPSHOT_LABEL, STORY_ORDERFLOW_PAYLOAD } from "./fixtures";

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
  name: "OrderFlowCandleChart · timeframes",
  parameters: {
    docs: {
      description: {
        story:
          "Signal-driven 1m / 5m / 15m aggregation of the same twelve 1-minute bars (aggregateBars). " +
          "Day high/low and session POC/VAH/VAL price lines come from the frozen payload profile.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [minutes, setMinutes] = createSignal("5");
      return (
        <DemoStack width={1024}>
          <DemoPanel
            title="Order-flow candles"
            detail={ORDERFLOW_SNAPSHOT_LABEL}
            testId="story-candle-chart-frame"
          >
            <SegmentedControl
              size="xs"
              data={[
                { value: "1", label: "1m" },
                { value: "5", label: "5m" },
                { value: "15", label: "15m" },
              ]}
              value={minutes()}
              onChange={(value) => setMinutes(value ?? "5")}
              data-testid="story-candle-tf"
            />
            <Text size="xs" c="dimmed" data-testid="story-candle-tf-value">
              Timeframe: {minutes()}m
            </Text>
            <div style={{ height: "380px", width: "100%" }}>
              <OrderFlowCandleChart payload={STORY_ORDERFLOW_PAYLOAD} minutes={Number(minutes())} />
            </div>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

import type { Meta, StoryObj } from "@storybook/html-vite";
import { BigOrdersPanel } from "@/pages/orderflow/BigOrdersPanel";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { EMPTY_BIG_ORDERS, ORDERFLOW_SNAPSHOT_LABEL, storyFootprintModel } from "./fixtures";

const meta: Meta = {
  title: "App/OrderFlow/BigOrdersPanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Right-rail companion to the footprint markers from src/pages/orderflow/BigOrdersPanel.tsx: " +
          "the largest resting walls (side, price, quantity, age) and largest individual prints. " +
          "Pure props — the model is buildFootprint's bigOrders derivation over the frozen tape in " +
          "./fixtures.ts, so no feed, polling or network is involved.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Loaded: Story = {
  name: "BigOrdersPanel · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "The persistent 2,400-lot bid wall reads BID with its 11m age; the four frozen big prints " +
          "render newest-size order with IST times. Empty sections swap to the p95 fallbacks (see Empty).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Big orders" detail={ORDERFLOW_SNAPSHOT_LABEL} testId="story-big-orders-frame">
          <div style={{ height: "340px", width: "300px" }}>
            <BigOrdersPanel orders={storyFootprintModel().bigOrders} />
          </div>
        </DemoPanel>
      </DemoStack>
    )),
};

export const Empty: Story = {
  name: "BigOrdersPanel · empty",
  parameters: {
    docs: {
      description: {
        story:
          "No wall or print above the p95 cuts: both sections keep their headings and show the honest " +
          "fallback lines instead of a blank rail.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Big orders · empty" testId="story-big-orders-empty-frame">
          <div style={{ height: "240px", width: "300px" }}>
            <BigOrdersPanel orders={EMPTY_BIG_ORDERS} />
          </div>
        </DemoPanel>
      </DemoStack>
    )),
};

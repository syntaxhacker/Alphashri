import type { Meta, StoryObj } from "@storybook/html-vite";
import { BigOrdersPanel } from "@/pages/orderflow/BigOrdersPanel";
import { solidStory } from "@/stories/solidStory";
import { EMPTY_BIG_ORDERS, ORDERFLOW_SNAPSHOT_LABEL, storyFootprintModel } from "./fixtures";
import { Frame, Section } from "./storyFrame";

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
          "./fixtures.ts, so no feed, polling or network is involved. The panel has no loading prop; " +
          "its empty model is the no-walls/no-prints state below.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Loaded: Story = {
  name: "BigOrdersPanel · loaded (300px right rail)",
  parameters: {
    docs: {
      description: {
        story:
          "The persistent 2,400-lot bid wall reads BID with its 11m age; the four frozen big prints " +
          "render newest-size order with IST times. Framed at the panel's real 300px right-rail width inside a labelled section.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={360}>
        <Section label="Big orders · loaded" note={ORDERFLOW_SNAPSHOT_LABEL}>
          <div style={{ height: "340px", width: "300px" }}>
            <BigOrdersPanel orders={storyFootprintModel().bigOrders} />
          </div>
        </Section>
      </Frame>
    )),
};

export const Empty: Story = {
  name: "BigOrdersPanel · empty",
  parameters: {
    docs: {
      description: {
        story:
          "No wall or print above the p95 cuts: both sections keep their headings and show the honest " +
          "fallback lines instead of a blank rail, at the same 300px rail width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={360}>
        <Section label="Big orders · empty" note="No wall or print above the p95 cuts — fallback lines keep both headings">
          <div style={{ height: "240px", width: "300px" }}>
            <BigOrdersPanel orders={EMPTY_BIG_ORDERS} />
          </div>
        </Section>
      </Frame>
    )),
};

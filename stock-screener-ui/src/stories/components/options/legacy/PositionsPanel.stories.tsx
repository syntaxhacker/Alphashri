import type { Meta, StoryObj } from "@storybook/html-vite";
import { PositionsPanel } from "@/components/options/OptionPositions/PositionsPanel";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { OPEN_POSITIONS } from "../shared/fixtures";

const meta: Meta = {
  title: "App/Options/Legacy/Option Positions",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Broker option positions table with signed P&L, CE/PE type badges and the three " +
          "boundary states. Rows are a frozen two-leg NIFTY book; no positions endpoint is called.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const TwoLegBook: Story = {
  name: "PositionsPanel · two-leg book (full width)",
  parameters: {
    docs: {
      description: {
        story: "Frozen book at full table width: 24,350 CE long (+₹1,177.50) and 24,250 PE (−₹337.50), signed P&L and CE/PE badges.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Option positions · two legs" detail="NIFTY 24DEC · CE long / PE short" meta="2 open positions">
          <PositionsPanel positions={OPEN_POSITIONS} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const Loading: Story = {
  name: "PositionsPanel · loading",
  parameters: {
    docs: {
      description: {
        story: "loading with zero rows: the table's loading slot, no empty claim.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Option positions · loading" detail="Waiting on the broker book">
          <PositionsPanel positions={[]} loading />
        </DemoPanel>
      </DemoStack>
    )),
};

export const Error: Story = {
  name: "PositionsPanel · error (broker session)",
  parameters: {
    docs: {
      description: {
        story: "error prop with the reconnect copy: the panel's error state replaces the table.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Option positions · error" detail="Broker token expired">
          <PositionsPanel positions={[]} error="Broker session expired — reconnect in Settings." />
        </DemoPanel>
      </DemoStack>
    )),
};

export const Empty: Story = {
  name: "PositionsPanel · empty",
  parameters: {
    docs: {
      description: {
        story: "Zero open positions: the designed empty state at full width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Option positions · empty" detail="No open option positions">
          <PositionsPanel positions={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};

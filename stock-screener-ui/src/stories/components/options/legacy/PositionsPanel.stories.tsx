import type { Meta, StoryObj } from "@storybook/html-vite";
import { PositionsPanel } from "@/components/options/OptionPositions/PositionsPanel";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { OPEN_POSITIONS } from "../shared/fixtures";

const meta: Meta = {
  title: "Options/Legacy/Option Positions",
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
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel title="Option positions · two legs" detail="NIFTY 24DEC · CE long / PE short" meta="2 open positions">
          <PositionsPanel positions={OPEN_POSITIONS} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const Loading: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel title="Option positions · loading" detail="Waiting on the broker book">
          <PositionsPanel positions={[]} loading />
        </DemoPanel>
      </DemoStack>
    )),
};

export const Error: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel title="Option positions · error" detail="Broker token expired">
          <PositionsPanel positions={[]} error="Broker session expired — reconnect in Settings." />
        </DemoPanel>
      </DemoStack>
    )),
};

export const Empty: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel title="Option positions · empty" detail="No open option positions">
          <PositionsPanel positions={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};

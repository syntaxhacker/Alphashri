import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box } from "@/ui";
import { PayoffWorkbench } from "@/components/options/PayoffWorkbench";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { EXPIRY, WORKBENCH_LEGS } from "../shared/fixtures";

const AS_OF = "2026-11-27";

const meta: Meta = {
  title: "Options/Legacy/Payoff Workbench",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Replay/paper payoff workbench: one payoff line, NET DEBIT / POP header and a four-cell " +
          "KPI strip, all from one PayoffChartCore snapshot. ReplayWorkspace itself is owned by the " +
          "workspace lane; this story covers the legacy payoff surface without broker or SSE state.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const BoundWorkbench = (props: { iv: number | null }) => (
  <Box style={{ display: "flex", height: "460px", width: "100%" }}>
    <PayoffWorkbench
      legs={WORKBENCH_LEGS}
      spot={24350}
      ivVolPoints={props.iv}
      asOf={AS_OF}
      expiry={EXPIRY}
      rangePct={10}
    />
  </Box>
);

export const BullCallSpread: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Payoff workbench · 2-leg spread" detail="NIFTY 24,350/24,500 CE · IV 13.8%" meta="One lot · 24 DEC expiry">
          <BoundWorkbench iv={13.8} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const IvUnavailable: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Payoff workbench · no IV" detail="Same legs, no implied vol quote" meta="Intrinsic-only tooltip on POP">
          <BoundWorkbench iv={null} />
        </DemoPanel>
      </DemoStack>
    )),
};

import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box } from "@/ui";
import { PayoffPanel } from "@/components/options-dock/PayoffPanel";
import { PayoffChartCore, legGuides } from "@/components/options-dock/PayoffChartCore";
import { solidStory } from "@/stories/solidStory";
import { DOCK_W, Specimen } from "../workspace/workspaceStoryFixtures";
import {
  DOCK_ATM_IV,
  DOCK_BACKEND_SIGMA,
  DOCK_DTE_YEARS,
  DOCK_SPOT,
  dockChainFixture,
  dockLegsForExpiry,
} from "./dockStoryFixtures";

const meta: Meta = {
  title: "App/Options/Dock/Payoff",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The dock PAYOFF band and the shared payoff canvas behind it: expiry payoff for the bear put " +
          "spread (buy PE 24,200 @168, sell PE 24,000 @72), spot 24,150, flat-vol IV 15% (vol points for " +
          "PayoffPanel, decimal for PayoffChartCore), 6 days to expiry. σ is backend-wins: the chain " +
          "summary expected-move range (320, DOCK_BACKEND_SIGMA) is passed as `expectedMove` and wins " +
          "the ±1σ band/footer over the core's local snapshot sigma (~464 at this spot/IV/T). Amounts are " +
          "₹ per position at 75-unit lots. The canvas is the real ECharts core; no data is fetched.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PanelWithLegs: Story = {
  name: "Payoff panel · bear put spread",
  parameters: {
    docs: {
      description: {
        story:
          "Header band with the POP readout published by the core snapshot, leg strike guides, and the " +
          "four-cell footer (BE, max P/L, model E[P&L], ±1σ). The ±1σ band and footer cell are the backend " +
          "`expectedMove` range from the chain fixture (320), winning over the local snapshot sigma.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={320}>
        <Box className="flex h-full min-h-0 flex-col">
          <PayoffPanel
            legs={dockLegsForExpiry()}
            spot={DOCK_SPOT}
            iv={DOCK_ATM_IV}
            dteYears={DOCK_DTE_YEARS}
            expectedMove={dockChainFixture().expectedMove?.range ?? DOCK_BACKEND_SIGMA}
          />
        </Box>
      </Specimen>
    )),
};

export const PanelWithoutHeader: Story = {
  name: "Payoff panel · no header strip",
  parameters: {
    docs: {
      description: {
        story:
          "showHeader={false} is the analytics-band variant: the title strip drops, the POP readout " +
          "moves into the body corner, and every footer metric stays — ±1σ still the backend `expectedMove`.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={280}>
        <Box className="flex h-full min-h-0 flex-col">
          <PayoffPanel
            legs={dockLegsForExpiry()}
            spot={DOCK_SPOT}
            iv={DOCK_ATM_IV}
            dteYears={DOCK_DTE_YEARS}
            expectedMove={dockChainFixture().expectedMove?.range ?? DOCK_BACKEND_SIGMA}
            showHeader={false}
          />
        </Box>
      </Specimen>
    )),
};

export const PanelNoLegs: Story = {
  name: "Payoff panel · no legs",
  parameters: {
    docs: {
      description: {
        story: "No basket: POP reads an em dash and the canvas says to add a leg; nothing is fabricated.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={260}>
        <Box className="flex h-full min-h-0 flex-col">
          <PayoffPanel legs={[]} spot={DOCK_SPOT} iv={15} dteYears={DOCK_DTE_YEARS} />
        </Box>
      </Specimen>
    )),
};

export const CoreDirect: Story = {
  name: "Payoff core · guides and sigma band",
  parameters: {
    docs: {
      description: {
        story:
          "PayoffChartCore on its own (the F&O row-detail surface) at a fixed 180px height, with leg " +
          "strike guides and the ±1σ band shaded (24,150 ±320, the backend `expectedMove`). The footer ±1σ " +
          "is that same backend value, winning over the snapshot sigma. Break-evens come from the snapshot.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={720} height={260}>
        <PayoffChartCore
          legs={dockLegsForExpiry()}
          spot={DOCK_SPOT}
          iv={0.15}
          dteYears={DOCK_DTE_YEARS}
          height={180}
          guides={legGuides(dockLegsForExpiry())}
          expectedMove={dockChainFixture().expectedMove?.range ?? DOCK_BACKEND_SIGMA}
          sigmaBand={[DOCK_SPOT - DOCK_BACKEND_SIGMA, DOCK_SPOT + DOCK_BACKEND_SIGMA]}
        />
      </Specimen>
    )),
};

export const CoreNoLegsNoFooter: Story = {
  name: "Payoff core · no legs, no footer",
  parameters: {
    docs: {
      description: {
        story: "footer={false} with no legs: the height stays reserved and the empty prompt centers.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={720} height={200}>
        <PayoffChartCore legs={[]} spot={DOCK_SPOT} iv={0.15} dteYears={DOCK_DTE_YEARS} height={160} footer={false} />
      </Specimen>
    )),
};

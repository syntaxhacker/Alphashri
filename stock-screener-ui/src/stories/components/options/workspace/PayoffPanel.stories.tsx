import type { Meta, StoryObj } from "@storybook/html-vite";
import { PayoffPanel } from "@/components/options/workspace/build/PayoffPanel";
import { solidStory } from "@/stories/solidStory";
import {
  WS_CENTER_W,
  greeksByLeg,
  ironCondorLegs,
  LEG_EXPIRIES,
  NARROW,
  Specimen,
  WS_AS_OF,
  WS_IV,
  WS_SPOT,
  workspaceStore,
} from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/PayoffPanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "One payoff surface with payoff/heatmap/table modes over the workspace store. Model assumptions: " +
          "flat 15% annual vol, r=0, 6 days to the 2026-11-26 expiry as of 2026-11-20 09:15 IST, " +
          "₹ per qty × 75 multiplier unit. Legs are a NIFTY bear put spread at 168/72 ₹/unit; no adapter is fetched.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PayoffCurve: Story = {
  name: "Payoff · curve (centre 720)",
  parameters: {
    docs: { description: { story: "Expiry payoff curve with spot/strike guides and breakeven dots; ±10% range." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_CENTER_W} height={520}>
        <PayoffPanel
          store={workspaceStore({ chart: "payoff" })}
          spot={WS_SPOT}
          iv={WS_IV}
          asOf={WS_AS_OF}
          expiries={LEG_EXPIRIES}
          greeksByLeg={greeksByLeg}
          data-testid="story-payoff-curve"
        />
      </Specimen>
    )),
};

export const Heatmap: Story = {
  name: "Payoff · heatmap",
  parameters: {
    docs: { description: { story: "Strike × expiry lattice: 26-Nov and 24-Dec columns, P&L in ₹ per unit × 75." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_CENTER_W} height={520}>
        <PayoffPanel
          store={workspaceStore({ chart: "heatmap" })}
          spot={WS_SPOT}
          iv={WS_IV}
          asOf={WS_AS_OF}
          expiries={LEG_EXPIRIES}
          greeksByLeg={greeksByLeg}
          data-testid="story-payoff-heatmap"
        />
      </Specimen>
    )),
};

export const TableNarrow: Story = {
  name: "Payoff · table 390",
  parameters: {
    docs: { description: { story: "Numeric table at 390px with the same flat-vol/r=0 assumptions and em dashes for unpriced cells." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={NARROW} height={520}>
        <PayoffPanel
          store={workspaceStore({ chart: "table", legs: ironCondorLegs(), name: "Iron condor" })}
          spot={WS_SPOT}
          iv={WS_IV}
          asOf={WS_AS_OF}
          expiries={LEG_EXPIRIES}
          greeksByLeg={greeksByLeg}
          data-testid="story-payoff-table"
        />
      </Specimen>
    )),
};

export const NoLegs: Story = {
  name: "Payoff · no legs",
  parameters: {
    docs: { description: { story: "No basket: the surface stays empty and no POP or bounds are fabricated." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_CENTER_W} height={260}>
        <PayoffPanel
          store={workspaceStore({ legs: [], name: "Custom", selection: {} })}
          spot={WS_SPOT}
          iv={WS_IV}
          asOf={WS_AS_OF}
          data-testid="story-payoff-empty"
        />
      </Specimen>
    )),
};

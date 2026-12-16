import type { Meta, StoryObj } from "@storybook/html-vite";
import { RiskStrip } from "@/components/options/workspace/build/RiskStrip";
import { solidStory } from "@/stories/solidStory";
import {
  WS_CENTER_W,
  greeksByLeg,
  ironCondorLegs,
  NARROW,
  Specimen,
  WS_AS_OF,
  WS_IV,
  WS_SPOT,
  workspaceStore,
} from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/RiskStrip",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Bottom risk band derived from the same payoff model as the payoff surface. POP is a flat-vol " +
          "lognormal expiry probability with r=0; max profit/loss and breakevens are ₹ per qty × 75 unit; " +
          "Greeks are Δ units, Γ per ₹, θ ₹/day, ν ₹/pt. Fixture: NIFTY 26-Nov, as of 2026-11-20 09:15 IST.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const BearPutSpread: Story = {
  name: "Risk · bear put spread",
  parameters: {
    docs: { description: { story: "Defined-risk two-leg spread; DTE 6d, flat vol 15%, r=0." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_CENTER_W}>
        <RiskStrip store={workspaceStore()} spot={WS_SPOT} iv={WS_IV} asOf={WS_AS_OF} greeksByLeg={greeksByLeg} />
      </Specimen>
    )),
};

export const IronCondorNarrow: Story = {
  name: "Risk · iron condor 390",
  parameters: {
    docs: { description: { story: "Four-leg condor at 390px; cells wrap instead of clipping." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={NARROW}>
        <RiskStrip
          store={workspaceStore({ legs: ironCondorLegs(), name: "Iron condor" })}
          spot={WS_SPOT}
          iv={WS_IV}
          asOf={WS_AS_OF}
          greeksByLeg={greeksByLeg}
          data-testid="story-risk-condor"
        />
      </Specimen>
    )),
};

export const MissingInputs: Story = {
  name: "Risk · missing inputs",
  parameters: {
    docs: { description: { story: "No legs and no vol quote: every cell reads an em dash with the model disclosure retained." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_CENTER_W}>
        <RiskStrip store={workspaceStore({ legs: [], selection: {} })} spot={WS_SPOT} iv={null} asOf={WS_AS_OF} data-testid="story-risk-empty" />
      </Specimen>
    )),
};

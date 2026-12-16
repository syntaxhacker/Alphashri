import type { Meta, StoryObj } from "@storybook/html-vite";
import { StrategyControl } from "@/components/options-dock/StrategyControl";
import { solidStory } from "@/stories/solidStory";
import { DOCK_W, Specimen } from "../workspace/workspaceStoryFixtures";
import { dockRowsForExpiry, seedDock, seedDockWithPreset } from "./dockStoryFixtures";

const meta: Meta = {
  title: "App/Options/Dock/StrategyControl",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The preset picker above the leg strip. It owns no props: it reads the real options-dock " +
          "store, so each story seeds that store (and, for a selected preset, applies it through the " +
          "store's own setStrategy against the frozen NIFTY chain, spot 24,150, lot 75, expiry " +
          "2026-12-24). Opening the menu is left to the reader; choosing a preset rebuilds the store legs.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const NoStrategy: Story = {
  name: "Strategy · no strategy",
  parameters: {
    docs: {
      description: {
        story: "Wide chain, nothing selected: the trigger reads “No strategy” and carries no risk badge.",
      },
    },
  },
  render: () => {
    seedDock({ legs: [] });
    return solidStory(() => (
      <Specimen width={DOCK_W} height={160}>
        <StrategyControl />
      </Specimen>
    ));
  },
};

export const SelectedPreset: Story = {
  name: "Strategy · iron condor selected",
  parameters: {
    docs: {
      description: {
        story:
          "The iron condor applied through setStrategy: its defined-risk badge and description show, " +
          "and the menu marks the preset selected. The four condor legs live in the store (see LegBuilder).",
      },
    },
  },
  render: () => {
    seedDockWithPreset("iron_condor");
    return solidStory(() => (
      <Specimen width={DOCK_W} height={160}>
        <StrategyControl />
      </Specimen>
    ));
  },
};

export const SelectedSyntheticFuture: Story = {
  name: "Strategy · long synthetic future selected",
  parameters: {
    docs: {
      description: {
        story:
          "The long synthetic future applied through setStrategy: buy the ATM call and sell the ATM put at " +
          "24,150. The undefined-risk badge and its stop-loss description show — the payoff is a future's, " +
          "with no cap on either side.",
      },
    },
  },
  render: () => {
    seedDockWithPreset("long_synthetic_future");
    return solidStory(() => (
      <Specimen width={DOCK_W} height={160}>
        <StrategyControl />
      </Specimen>
    ));
  },
};

export const SelectedBullPutCreditSpread: Story = {
  name: "Strategy · bull put credit spread selected",
  parameters: {
    docs: {
      description: {
        story:
          "The bull put credit spread applied through setStrategy: sell the ATM put at 24,150 and buy the put " +
          "two strikes lower at 24,050. The defined-risk badge and its capped-profit/capped-loss description show.",
      },
    },
  },
  render: () => {
    seedDockWithPreset("bull_put_credit_spread");
    return solidStory(() => (
      <Specimen width={DOCK_W} height={160}>
        <StrategyControl />
      </Specimen>
    ));
  },
};

export const UnavailableNarrowChain: Story = {
  name: "Strategy · unavailable on a narrow chain",
  parameters: {
    docs: {
      description: {
        story:
          "Only strikes 24,100 and 24,200 are listed, so the four-leg condor cannot be built: the id is " +
          "kept, no legs are built, and the inline note says a wider chain is needed. In the open menu " +
          "every preset that needs the missing wings is disabled with that reason.",
      },
    },
  },
  render: () => {
    const narrowRows = dockRowsForExpiry().filter((row) => row.strike === 24100 || row.strike === 24200);
    seedDockWithPreset("iron_condor", narrowRows);
    return solidStory(() => (
      <Specimen width={DOCK_W} height={200}>
        <StrategyControl />
      </Specimen>
    ));
  },
};

export const NoChainYet: Story = {
  name: "Strategy · waiting for the chain",
  parameters: {
    docs: {
      description: {
        story:
          "No frame in the store: opening the menu disables every preset with “waiting for the option " +
          "chain” instead of guessing strikes.",
      },
    },
  },
  render: () => {
    seedDock({ withChain: false });
    return solidStory(() => (
      <Specimen width={DOCK_W} height={160}>
        <StrategyControl />
      </Specimen>
    ));
  },
};

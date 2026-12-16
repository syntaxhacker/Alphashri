import type { Meta, StoryObj } from "@storybook/html-vite";
import { netPremium, optionsDockState, type DockLeg } from "@/state/optionsDock";
import { LegBuilder } from "@/components/options-dock/LegBuilder";
import { solidStory } from "@/stories/solidStory";
import { DOCK_W, Specimen } from "../workspace/workspaceStoryFixtures";
import { DOCK_EXPIRY, dockLegsForExpiry, seedDock } from "./dockStoryFixtures";

const meta: Meta = {
  title: "App/Options/Dock/LegBuilder",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The legs strip over the real dock store: each story seeds the store legs and the specimen " +
          "reads them back reactively, so the side toggle, lots stepper and remove button act on the " +
          "store exactly as in the dock. Premiums are ₹/unit, lots are 75-unit NIFTY lots, expiry " +
          "2026-12-24 unless a story says otherwise.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function LiveLegs(props: { currentExpiry: string | null }) {
  return (
    <LegBuilder legs={optionsDockState.legs} netPremium={netPremium()} currentExpiry={props.currentExpiry} />
  );
}

function leg(partial: Partial<DockLeg> & Pick<DockLeg, "side" | "type" | "strike" | "premium">): DockLeg {
  const expiry = partial.expiry ?? DOCK_EXPIRY;
  return {
    key: `${expiry}|${partial.type}|${partial.strike}`,
    lots: 1,
    lotSize: 75,
    expiry,
    ...partial,
  };
}

export const BearPutDebit: Story = {
  name: "Legs · bear put spread (debit)",
  parameters: {
    docs: {
      description: {
        story:
          "Buy PE 24,200 @168.0, sell PE 24,000 @72.0: net debit ₹7,200 at one lot each. Toggle a side, " +
          "step the lots, or remove a chip and the header total follows.",
      },
    },
  },
  render: () => {
    seedDock({ legs: dockLegsForExpiry() });
    return solidStory(() => (
      <Specimen width={DOCK_W} height={200}>
        <LiveLegs currentExpiry={DOCK_EXPIRY} />
      </Specimen>
    ));
  },
};

export const IronCondorCredit: Story = {
  name: "Legs · iron condor (credit)",
  parameters: {
    docs: {
      description: {
        story:
          "Sell PE 23,800 @48.0 and CE 24,400 @55.0 against buys @18.0/@20.0: net credit ₹4,875 at one " +
          "lot each, shown 4/4 in the header counter.",
      },
    },
  },
  render: () => {
    seedDock({
      legs: [
        leg({ side: "sell", type: "PE", strike: 23800, premium: 48 }),
        leg({ side: "buy", type: "PE", strike: 23600, premium: 18 }),
        leg({ side: "sell", type: "CE", strike: 24400, premium: 55 }),
        leg({ side: "buy", type: "CE", strike: 24600, premium: 20 }),
      ],
    });
    return solidStory(() => (
      <Specimen width={DOCK_W} height={240}>
        <LiveLegs currentExpiry={DOCK_EXPIRY} />
      </Specimen>
    ));
  },
};

export const Empty: Story = {
  name: "Legs · empty",
  parameters: {
    docs: {
      description: {
        story: "No legs: the empty slot explains that a chain price adds a leg and shift-click sells.",
      },
    },
  },
  render: () => {
    seedDock({ legs: [] });
    return solidStory(() => (
      <Specimen width={DOCK_W} height={160}>
        <LiveLegs currentExpiry={DOCK_EXPIRY} />
      </Specimen>
    ));
  },
};

export const StaleExpiryLeg: Story = {
  name: "Legs · leg on another expiry",
  parameters: {
    docs: {
      description: {
        story:
          "The short PE leg belongs to 2026-11-26 while the chain shows 2026-12-24: the strip flags " +
          "“1 leg on a different expiry” instead of silently pricing a mixed basket.",
      },
    },
  },
  render: () => {
    const legs = dockLegsForExpiry();
    legs[1] = { ...legs[1], expiry: "2026-11-26", key: `2026-11-26|${legs[1].type}|${legs[1].strike}` };
    seedDock({ legs });
    return solidStory(() => (
      <Specimen width={DOCK_W} height={220}>
        <LiveLegs currentExpiry={DOCK_EXPIRY} />
      </Specimen>
    ));
  },
};

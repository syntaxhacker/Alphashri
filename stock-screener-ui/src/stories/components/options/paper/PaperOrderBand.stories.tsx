import type { Meta, StoryObj } from "@storybook/html-vite";
import { PaperOrderBand } from "@/components/options-paper/PaperOrderBand";
import type { OrderLegInput } from "@/components/options-paper/optionOrder.spec";
import { solidStory } from "@/stories/solidStory";
// RouterFallback is the workspace lane's no-op navigator; PaperOrderBand calls
// useNavigate() only after a replay preview, which no story drives.
import { DOCK_W, RouterFallback } from "../workspace/workspaceStoryFixtures";
import { PaperSpecimen, STORY_ORDER_LEGS, STORY_SYNTHETIC_ORDER_LEGS } from "./paperStoryFixtures";

const meta: Meta = {
  title: "App/Options/Paper/Paper Order Band",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Dock paper-order ticket: MARKET type at live LTP, lots, slippage ticks and the IST " +
          "replay entry time, with the net debit/credit and estimated entry costs (₹30 per leg " +
          "plus 0.15% STT on sold premium). Fixture: NIFTY 24DEC bull call spread — buy 24,350 " +
          "CE @142.5, sell 24,500 CE @68.2, lot 75, spot 24,350. A short leg raises the " +
          "defined-risk margin warning; the synthetic-future story raises the undefined-risk " +
          "warning instead, and the buy-only story omits it. Placing is never driven to " +
          "the API in a story — the empty-legs ticket only surfaces its inline validation; the " +
          "posting and replay flows are covered by the component tests.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Band(props: { legs: readonly OrderLegInput[] }) {
  return (
    <PaperOrderBand
      symbol="NIFTY"
      expiry="2026-12-24"
      legs={props.legs}
      chainLadder={{ spot: 24350, strikes: [24250, 24350, 24500] }}
    />
  );
}

function renderBand(legs: readonly OrderLegInput[]) {
  return solidStory(() => (
    <PaperSpecimen width={DOCK_W}>
      <RouterFallback>
        <Band legs={legs} />
      </RouterFallback>
    </PaperSpecimen>
  ));
}

export const DebitSpreadWithShortLeg: Story = {
  name: "PaperOrderBand · debit spread with short leg (dock width)",
  parameters: {
    docs: {
      description: {
        story:
          "Bull call spread at the real 576px dock width: net debit ₹5,572.50 with the defined-risk margin warning from the short leg.",
      },
    },
  },
  render: () => renderBand(STORY_ORDER_LEGS),
};

export const SyntheticUndefinedRisk: Story = {
  name: "PaperOrderBand · synthetic future, undefined risk",
  parameters: {
    docs: {
      description: {
        story:
          "Buy 24,350 CE + sell 24,350 PE replicates a future: the undefined-risk warning replaces the defined-risk one.",
      },
    },
  },
  render: () => renderBand(STORY_SYNTHETIC_ORDER_LEGS),
};

export const BuyOnly: Story = {
  name: "PaperOrderBand · buy-only leg",
  parameters: {
    docs: {
      description: {
        story: "A single long CE: no short-leg margin warning, premium-only ticket.",
      },
    },
  },
  render: () => renderBand(STORY_ORDER_LEGS.slice(0, 1)),
};

export const EmptyLegs: Story = {
  name: "PaperOrderBand · empty legs (validation)",
  parameters: {
    docs: {
      description: {
        story: "No legs: the band's inline validation state; placing is never driven to the API from a story.",
      },
    },
  },
  render: () => renderBand([]),
};

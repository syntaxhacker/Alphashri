import type { Meta, StoryObj } from "@storybook/html-vite";
import { OptionPositionsPanel } from "@/components/options-paper/OptionPositionsPanel";
import { DOCK_W, RouterFallback } from "../workspace/workspaceStoryFixtures";
import { paperPosition, PaperSpecimen, renderWithPaperPositions } from "./paperStoryFixtures";

const meta: Meta = {
  title: "App/Options/Paper/Option Positions Panel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Paper book panel: structure, book (LIVE/REPLAY), status, leg summary, net premium, " +
          "mark, exact signed P&L and DTE, with ADD LEG enabled only for a selected structure " +
          "under the four-leg cap. The panel fetches its book on mount with no injection point, " +
          "so each story installs a scoped fetch stub for the positions GET returning frozen " +
          "NIFTY 24DEC rows (spot 24,350, as of 2026-11-27 09:45 IST); no API path ever reaches " +
          "the network. The shared paper store is reset per story. The panel is staged at the " +
          "real dock width (576px = clamp(480px, 36vw, 620px) at a 1600px viewport).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const CLOSED_REPLAY = paperPosition({
  id: 902,
  uuid: "story-pos-902",
  source: "replay",
  status: "closed",
  name: "Bear put spread",
  netDebit: 7200,
  maxProfit: 7800,
  maxLoss: 7200,
  breakevens: [24104],
  unrealizedPnl: 0,
  realizedPnl: -525,
  totalPnl: -525,
  legs: paperPosition().legs.map((leg, index) =>
    index === 0
      ? { ...leg, id: 9021, positionId: 902, optType: "PE" as const, strike: 24200, entryPremium: 168, markPremium: 214, exitPremium: 214, instrumentKey: "NSE_OPTIDX|2026-12-24|24200|PE" }
      : { ...leg, id: 9022, positionId: 902, optType: "PE" as const, strike: 24000, entryPremium: 72, markPremium: 124, exitPremium: 124, instrumentKey: "NSE_OPTIDX|2026-12-24|24000|PE" },
  ),
});

function renderBook(payload: unknown, status = 200) {
  return renderWithPaperPositions(
    payload,
    () => (
      <PaperSpecimen width={DOCK_W} height={560}>
        <RouterFallback><OptionPositionsPanel /></RouterFallback>
      </PaperSpecimen>
    ),
    status,
  );
}

export const LoadedBook: Story = {
  name: "OptionPositionsPanel · loaded book (dock width, stubbed)",
  parameters: {
    docs: {
      description: {
        story:
          "Open bull call spread (+₹1,177.50 unrealised) and the closed replay bear put spread (−₹525) at the real 576px dock width, through the scoped positions stub. Click a row, then ADD LEG, to open the dialog.",
      },
    },
  },
  render: () => renderBook([paperPosition(), CLOSED_REPLAY]),
};

export const EmptyBook: Story = {
  name: "OptionPositionsPanel · empty book (stubbed)",
  parameters: {
    docs: {
      description: {
        story: "The stub answers an empty list: the panel's designed no-positions state at dock width.",
      },
    },
  },
  render: () => renderBook([]),
};

export const FetchFailure: Story = {
  name: "OptionPositionsPanel · fetch failure (stubbed 500)",
  parameters: {
    docs: {
      description: {
        story: "The stub answers 500 for the positions GET: the panel's error state with retry, no live request made.",
      },
    },
  },
  render: () => renderBook({ detail: "positions unavailable" }, 500),
};

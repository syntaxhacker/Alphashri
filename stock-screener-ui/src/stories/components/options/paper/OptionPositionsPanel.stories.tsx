import type { Meta, StoryObj } from "@storybook/html-vite";
import { OptionPositionsPanel } from "@/components/options-paper/OptionPositionsPanel";
import { RouterFallback } from "../workspace/workspaceStoryFixtures";
import { solidStory } from "@/stories/solidStory";
import { paperPosition, PaperSpecimen, renderWithPaperPositions } from "./paperStoryFixtures";

const meta: Meta = {
  title: "Options/Paper/Option Positions Panel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Paper book panel: structure, book (LIVE/REPLAY), status, leg summary, net premium, " +
          "mark, exact signed P&L and DTE, with ADD LEG enabled only for a selected structure " +
          "under the four-leg cap. The panel fetches its book on mount with no injection point, " +
          "so each story installs a scoped fetch stub for the positions GET returning frozen " +
          "NIFTY 24DEC rows (spot 24,350, as of 2026-11-27 09:45 IST); no API is called. The " +
          "shared paper store is reset per story. Click a row, then ADD LEG, to open the dialog.",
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
  unrealizedPnl: 0,
  totalPnl: -525,
  legs: paperPosition().legs.slice(0, 1).map((leg) => ({ ...leg, id: 9021, positionId: 902 })),
});

function renderBook(payload: unknown, status = 200) {
  return renderWithPaperPositions(
    payload,
    () =>
      solidStory(() => (
        <PaperSpecimen width={1180} height={560}>
          <RouterFallback><OptionPositionsPanel /></RouterFallback>
        </PaperSpecimen>
      )),
    status,
  );
}

export const LoadedBook: Story = {
  render: () => renderBook([paperPosition(), CLOSED_REPLAY]),
};

export const EmptyBook: Story = {
  render: () => renderBook([]),
};

export const FetchFailure: Story = {
  render: () => renderBook({ detail: "positions unavailable" }, 500),
};

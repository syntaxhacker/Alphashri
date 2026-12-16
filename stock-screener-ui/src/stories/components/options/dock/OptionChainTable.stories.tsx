import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Text } from "@/ui";
import type { ChainLeg, ChainRow } from "@/api/optionsDock";
import { OptionChainTable } from "@/components/options-dock/OptionChainTable";
import { solidStory } from "@/stories/solidStory";
import { DOCK_W, NARROW, Specimen } from "../workspace/workspaceStoryFixtures";
import { DOCK_EXPIRY, DOCK_SPOT, dockLevels, dockRowsForExpiry, withNarrowMatchMedia } from "./dockStoryFixtures";

const meta: Meta = {
  title: "App/Options/Dock/OptionChainTable",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The dock chain (distinct from the legacy Options/OptionChain table): frozen NIFTY ladder, " +
          "17 strikes at a 50-point step around spot 24,150, expiry 2026-12-24, with CW/PW/MP/SUP/RES/FU " +
          "level badges from a fixed levels block. LTP is ₹/unit, OI is contracts, IV is vol points. " +
          "Picking a price or chart button only updates a local readout.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Chain(props: { rows: ChainRow[]; loading?: boolean; side?: "CE" | "PE" }) {
  const [last, setLast] = createSignal("no pick yet");
  const pick = (strike: number, type: "CE" | "PE", leg: ChainLeg, side: "buy" | "sell") =>
    setLast(`${side} ${strike} ${type} @${leg.ltp ?? "—"}`);
  const chart = (strike: number, type: "CE" | "PE") => setLast(`chart ${strike} ${type}`);
  return (
    <Box className="flex h-full min-h-0 flex-col">
      <OptionChainTable
        rows={props.rows}
        spot={DOCK_SPOT}
        expiry={DOCK_EXPIRY}
        levels={dockLevels()}
        loading={props.loading}
        side={props.side}
        onPick={pick}
        onChart={chart}
      />
      <Text size="xs" c="muted" className="shrink-0 font-mono tabular-nums">
        {last()}
      </Text>
    </Box>
  );
}

export const LoadedWide: Story = {
  name: "Chain · loaded wide",
  parameters: {
    docs: {
      description: {
        story:
          "Nine columns (CE OI/IV/Δ/LTP, strike, PE LTP/Δ/IV/OI) with the ATM row at 24,150 and level " +
          "badges. Click a price to pick (shift-click sells); the chart button opens nothing on its own.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={520}>
        <Chain rows={dockRowsForExpiry()} />
      </Specimen>
    )),
};

export const Loading: Story = {
  name: "Chain · loading",
  parameters: {
    docs: { description: { story: "No frame and loading: the shared table loading slot, no empty claim." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={240}>
        <Chain rows={[]} loading />
      </Specimen>
    )),
};

export const Empty: Story = {
  name: "Chain · empty",
  parameters: {
    docs: { description: { story: "No strikes listed for this expiry: the empty message and its sr-only twin." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={240}>
        <Chain rows={[]} />
      </Specimen>
    )),
};

export const NarrowCalls390: Story = {
  name: "Chain · narrow calls 390",
  parameters: {
    docs: {
      description: {
        story:
          "Forced max-width:639px: the one-sided CE layout (OI/IV/Δ/LTP + strike) with narrow badge " +
          "rails and letters instead of chips. The side prop is ignored at wider viewports.",
      },
    },
  },
  render: () =>
    withNarrowMatchMedia(() =>
      solidStory(() => (
        <Specimen width={NARROW} height={520}>
          <Chain rows={dockRowsForExpiry()} side="CE" />
        </Specimen>
      )),
    ),
};

export const NarrowPuts390: Story = {
  name: "Chain · narrow puts 390",
  parameters: {
    docs: { description: { story: "The mirrored one-sided PE layout (strike + LTP/Δ/IV/OI) at 390px." } },
  },
  render: () =>
    withNarrowMatchMedia(() =>
      solidStory(() => (
        <Specimen width={NARROW} height={520}>
          <Chain rows={dockRowsForExpiry()} side="PE" />
        </Specimen>
      )),
    ),
};

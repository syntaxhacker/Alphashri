import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import { PositionsPanel } from "@/components/options/workspace/positions/PositionsPanel";
import { solidStory } from "@/stories/solidStory";
import { NARROW, PAPER_POSITIONS, RouterFallback, Specimen, WS_PAGE_W } from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/PositionsPanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Workspace paper book with open/closed filters and row actions. Rows are injected static DTOs " +
          "(NIFTY 2026-11-26, as of 2026-11-20 09:15 IST): P&L is ₹, DTE is calendar days. With `positions` set " +
          "the panel skips its mount fetch; callbacks are local spies, no book endpoint is called.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Book() {
  const [action, setAction] = createSignal("no row action");
  return (
    <Stack gap="xs">
      <PositionsPanel
        positions={PAPER_POSITIONS}
        onAddLeg={() => setAction("add leg")}
        onClose={() => setAction("close")}
        onReplay={() => setAction("replay")}
        onBuild={() => setAction("build")}
        className="min-h-[300px]"
      />
      <Text size="xs" c="muted" className="font-mono tabular-nums">{`spy: ${action()}`}</Text>
    </Stack>
  );
}

export const OpenAndClosed: Story = {
  name: "Positions · book (page width)",
  parameters: {
    docs: { description: { story: "Two open structures and one closed condor; switch Open/Closed to compare the filter." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_PAGE_W} height={440}>
        <RouterFallback><Book /></RouterFallback>
      </Specimen>
    )),
};

export const NarrowBook: Story = {
  name: "Positions · book 390",
  parameters: {
    docs: { description: { story: "Same book at 390px with a single horizontal scrollport and visible scroll hint." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={NARROW} height={500}>
        <RouterFallback><Book /></RouterFallback>
      </Specimen>
    )),
};

export const EmptyBook: Story = {
  name: "Positions · empty",
  parameters: {
    docs: { description: { story: "No positions; the empty slot offers a local Build action spy." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_PAGE_W} height={220}>
        <RouterFallback><PositionsPanel positions={[]} onBuild={() => undefined} /></RouterFallback>
      </Specimen>
    )),
};

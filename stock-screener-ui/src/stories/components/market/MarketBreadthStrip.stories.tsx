import type { Meta, StoryObj } from "@storybook/html-vite";
import { MarketBreadthStrip, type BreadthClusterForm } from "@/components/market/MarketBreadthStrip";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { MARKET_ROWS, SNAPSHOT_LABEL } from "../charts/market.fixtures";

const AS_OF = "2026-11-20T15:30:00+05:30";

type BreadthArgs = {
  state: "loaded" | "loading" | "empty" | "thin";
  variant: "strip" | "cluster";
  form: BreadthClusterForm;
};

/** Same rows with the 52W/volume fields stripped, so every coverage gate reads thin. */
const THIN_ROWS = MARKET_ROWS.map((row) => ({
  ...row,
  high52w: null,
  low52w: null,
  to52wHighPct: null,
  from52wLowPct: null,
  volume: null,
  avgVolume: null,
}));

const meta: Meta<BreadthArgs> = {
  title: "App/Components/MarketBreadthStrip",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The compact breadth band under the Market toolbar, from src/components/market/MarketBreadthStrip.tsx: " +
          "advances/declines, new highs/lows, average and median change, up/down-volume counts and the loaded-row " +
          "count, all computed from the full snapshot rows. The cluster variant is the one-line command-bar form " +
          "with the full sentence in its title. A bare load shows the loader; rows without 52W/volume coverage " +
          "show dashes plus an explicit low-coverage note.",
      },
    },
  },
  args: { state: "loaded", variant: "strip", form: "compact" },
  argTypes: {
    state: {
      control: "inline-radio",
      options: ["loaded", "loading", "empty", "thin"],
      description: "Snapshot rows, bare loading, empty snapshot, or thin-coverage rows.",
    },
    variant: {
      control: "inline-radio",
      options: ["strip", "cluster"],
      description: "Standalone band or inline command-bar cluster.",
    },
    form: {
      control: "inline-radio",
      options: ["full", "compact", "counts"],
      description: "Cluster short form (ignored by the strip variant).",
    },
  },
};
export default meta;
type Story = StoryObj<BreadthArgs>;

const breadthStory = (args: BreadthArgs) =>
  solidStory(() => (
    <DemoStack width={880}>
      <DemoPanel
        title={`Market breadth · ${args.variant}`}
        detail={SNAPSHOT_LABEL}
        meta="computed from the loaded snapshot rows, never the filtered table"
        testId="story-market-breadth-frame"
      >
        <MarketBreadthStrip
          rows={
            args.state === "loaded" || args.state === "loading"
              ? args.state === "loaded"
                ? MARKET_ROWS
                : []
              : args.state === "thin"
                ? THIN_ROWS
                : []
          }
          asOf={args.state === "empty" || args.state === "loading" ? null : AS_OF}
          isLoading={args.state === "loading"}
          variant={args.variant}
          form={args.form}
        />
      </DemoPanel>
    </DemoStack>
  ));

export const Playground: Story = {
  render: (args) => breadthStory(args),
};

/** Bare load: no rows yet, so only the loader shows. */
export const Loading: Story = {
  render: (args) => breadthStory({ ...args, state: "loading" }),
};

export const Empty: Story = {
  render: (args) => breadthStory({ ...args, state: "empty" }),
};

/** Thin coverage: affected stats dash out and the note names the missing fields. */
export const ThinCoverage: Story = {
  render: (args) => breadthStory({ ...args, state: "thin" }),
};

/** Compact cluster form — the command-bar one-liner with detail in the title. */
export const ClusterCompact: Story = {
  render: (args) => breadthStory({ ...args, variant: "cluster", form: "compact", state: "loaded" }),
};

export const ClusterFull: Story = {
  render: (args) => breadthStory({ ...args, variant: "cluster", form: "full", state: "loaded" }),
};

export const ClusterCounts: Story = {
  render: (args) => breadthStory({ ...args, variant: "cluster", form: "counts", state: "loaded" }),
};

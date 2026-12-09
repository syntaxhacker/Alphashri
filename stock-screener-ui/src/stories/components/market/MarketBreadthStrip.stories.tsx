import type { Meta, StoryObj } from "@storybook/html-vite";
import { MarketBreadthStrip, type BreadthClusterForm } from "@/components/market/MarketBreadthStrip";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { SNAPSHOT_LABEL } from "../charts/market.fixtures";

const AS_OF = "2026-11-20T15:30:00+05:30";

type BreadthArgs = {
  state: "loaded" | "loading" | "empty" | "thin";
  variant: "strip" | "cluster";
  form: BreadthClusterForm;
};

/**
 * Backend aggregates breadth (`snapshot.aggregates.breadth`, snake_case as
 * shipped) for the loaded story. Derived from the former MARKET_ROWS
 * fixture intent: 11 advances / 7 declines / 0 unchanged over 18 rows,
 * avg_change 0.3683 / median_change 0.43, and no 52W touches. Volume counts
 * stay null — the fixture rows carried volume without avgVolume, so the
 * old volume coverage was 0/18 and up/down-volume dashed with a note.
 */
const BREADTH = {
  total: 18,
  loaded_rows: 18,
  etfs_excluded: 0,
  advances: 11,
  declines: 7,
  unchanged: 0,
  change_coverage: { covered: 18, total: 18, ratio: 1, reliable: true },
  new_highs: 0,
  new_lows: 0,
  high52_coverage: { covered: 18, total: 18, ratio: 1, reliable: true },
  low52_coverage: { covered: 18, total: 18, ratio: 1, reliable: true },
  avg_change: 0.3683,
  median_change: 0.43,
  up_volume_count: null,
  down_volume_count: null,
  volume_coverage: { covered: 0, total: 18, ratio: 0, reliable: false },
};

/** Same day-change stats as BREADTH, but 52W/volume coverage is 0/18 so those stats dash out. */
const THIN_BREADTH = {
  total: 18,
  loaded_rows: 18,
  etfs_excluded: 0,
  advances: 11,
  declines: 7,
  unchanged: 0,
  change_coverage: { covered: 18, total: 18, ratio: 1, reliable: true },
  new_highs: null,
  new_lows: null,
  high52_coverage: { covered: 0, total: 18, ratio: 0, reliable: false },
  low52_coverage: { covered: 0, total: 18, ratio: 0, reliable: false },
  avg_change: 0.3683,
  median_change: 0.43,
  up_volume_count: null,
  down_volume_count: null,
  volume_coverage: { covered: 0, total: 18, ratio: 0, reliable: false },
};

const meta: Meta<BreadthArgs> = {
  title: "App/Components/MarketBreadthStrip",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The compact breadth band under the Market toolbar, from src/components/market/MarketBreadthStrip.tsx: " +
          "advances/declines, new highs/lows, average and median change, up/down-volume counts and the loaded-row " +
          "count, all consumed from the backend aggregates (`snapshot.aggregates.breadth`, computed server-side " +
          "over the full pre-filter snapshot) — never recomputed from rows client-side. The cluster variant is the " +
          "one-line command-bar form with the full sentence in its title. A bare load shows the loader; aggregates " +
          "without 52W/volume coverage show dashes plus an explicit low-coverage note.",
      },
    },
  },
  args: { state: "loaded", variant: "strip", form: "compact" },
  argTypes: {
    state: {
      control: "inline-radio",
      options: ["loaded", "loading", "empty", "thin"],
      description: "Backend breadth aggregates, bare loading, absent aggregates, or thin-coverage aggregates.",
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
        meta="backend aggregates (snapshot.aggregates.breadth), never recomputed from rows or the filtered table"
        testId="story-market-breadth-frame"
      >
        <MarketBreadthStrip
          breadth={
            args.state === "loaded" ? BREADTH : args.state === "thin" ? THIN_BREADTH : undefined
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

/** Bare load: no aggregates yet, so only the loader shows. */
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

import type { Meta, StoryObj } from "@storybook/html-vite";
import { MarketBreadthStrip, type BreadthClusterForm } from "@/components/market/MarketBreadthStrip";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame } from "../charts/chartStoryFrame";
import { SNAPSHOT_LABEL } from "../charts/market.fixtures";

const AS_OF = "2026-11-20T15:30:00+05:30";

type BreadthState = "loaded" | "loading" | "empty" | "thin";

/**
 * Backend aggregates breadth (`snapshot.aggregates.breadth`, snake_case as
 * shipped) for the loaded story. Derived from the frozen MARKET_ROWS
 * fixture: 11 advances / 7 declines / 0 unchanged over 18 rows,
 * avg_change 0.3683 / median_change 0.43, and no 52W touches. Volume counts
 * stay null — the fixture rows carried volume without avgVolume, so the old
 * volume coverage was 0/18 and up/down-volume dashed with a note.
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

const meta: Meta = {
  title: "App/Market/MarketBreadthStrip",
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
          "without 52W/volume coverage show dashes plus an explicit low-coverage note. There is no error prop — " +
          "absent aggregates are the honest empty state.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const breadthStory = (
  state: BreadthState,
  variant: "strip" | "cluster",
  form: BreadthClusterForm,
  title: string,
) =>
  solidStory(() => (
    <ChartStoryFrame title={title} detail={`${SNAPSHOT_LABEL} · backend aggregates, never recomputed from rows`}>
      <MarketBreadthStrip
        breadth={state === "loaded" ? BREADTH : state === "thin" ? THIN_BREADTH : undefined}
        asOf={state === "empty" || state === "loading" ? null : AS_OF}
        isLoading={state === "loading"}
        variant={variant}
        form={form}
      />
    </ChartStoryFrame>
  ));

/** Standalone band with full aggregates at real Market-tab width. */
export const PopulatedStrip: Story = {
  name: "Populated · strip",
  render: () => breadthStory("loaded", "strip", "compact", "Market breadth · strip"),
};

/** Bare load: no aggregates yet, so only the loader shows. */
export const Loading: Story = {
  name: "Loading · bare load",
  render: () => breadthStory("loading", "strip", "compact", "Market breadth · loading"),
};

/** Absent aggregates render the honest empty band — rows are never recomputed client-side. */
export const Empty: Story = {
  name: "Empty · aggregates absent",
  render: () => breadthStory("empty", "strip", "compact", "Market breadth · empty"),
};

/** Thin coverage: affected stats dash out and the note names the missing fields. */
export const ThinCoverage: Story = {
  name: "Populated · thin 52W/volume coverage",
  render: () => breadthStory("thin", "strip", "compact", "Market breadth · thin coverage"),
};

/** Compact cluster form — the command-bar one-liner with detail in the title. */
export const ClusterCompact: Story = {
  name: "Cluster · compact",
  render: () => breadthStory("loaded", "cluster", "compact", "Market breadth · cluster compact"),
};

export const ClusterFull: Story = {
  name: "Cluster · full",
  render: () => breadthStory("loaded", "cluster", "full", "Market breadth · cluster full"),
};

export const ClusterCounts: Story = {
  name: "Cluster · counts",
  render: () => breadthStory("loaded", "cluster", "counts", "Market breadth · cluster counts"),
};

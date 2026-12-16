import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, For, Show } from "solid-js";
import { Text } from "@/ui";
import { Range52Histogram } from "@/components/market/Range52Histogram";
import { Range52ListItem } from "@/components/market/Range52ListItem";
import { Range52QuadrantCanvas } from "@/components/market/Range52QuadrantCanvas";
import {
  buildRange52QuadrantOption,
  mergeRange52Rows,
  range52RowDisplay,
  type Range52Row,
  type Range52Side,
} from "@/components/market/range52Metrics";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, CHART_STAGE_HEIGHT } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { RANGE52_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

const AS_OF = "2026-11-20";

/**
 * The MarketSnapshot rows carry no touch metadata; the LevelBook merge adds it
 * (null here). The story then pins deterministic touch dates against the
 * frozen as-of so recency words and quadrant eligibility are stable.
 */
const HIGH_TOUCHES: ReadonlyArray<{ days: number; date: string; touches: number }> = [
  { days: 0, date: "2026-11-20", touches: 3 },
  { days: 2, date: "2026-11-18", touches: 1 },
  { days: 5, date: "2026-11-15", touches: 2 },
  { days: 12, date: "2026-11-08", touches: 1 },
  { days: 40, date: "2026-10-11", touches: 4 },
  { days: 120, date: "2026-07-23", touches: 1 },
];

function touchedRows(): Range52Row[] {
  return mergeRange52Rows(RANGE52_ROWS, null).map((row, index) => {
    const high = HIGH_TOUCHES[index % HIGH_TOUCHES.length]!;
    const low = HIGH_TOUCHES[(index + 3) % HIGH_TOUCHES.length]!;
    return {
      ...row,
      highDaysAgo: high.days,
      highLastTouch: high.date,
      highTouches: high.touches,
      lowDaysAgo: low.days,
      lowLastTouch: low.date,
      lowTouches: low.touches,
    };
  });
}

const meta: Meta = {
  title: "App/Charts/Range52Parts",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The three parts Range52View composes, from src/components/market/Range52Histogram.tsx, " +
          "Range52ListItem.tsx and Range52QuadrantCanvas.tsx. The histogram pins a position bin " +
          "(click / Enter, Escape or clear to release; empty bins peek but never pin). The list item " +
          "prints one plain recency statement from precomputed display data. The quadrant canvas owns " +
          "only the ECharts lifecycle — its option is built by the pure range52Metrics builder. Each " +
          "part is framed at the width it occupies inside the full Range52View panel.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const histogramStory = (initialPinned: number | null, title: string) =>
  solidStory(() => {
    const [pinned, setPinned] = createSignal<number | null>(initialPinned);
    return (
      <ChartStoryFrame title={title} detail={`${SNAPSHOT_LABEL} · hover/focus peeks · click pins`}>
        <Show when={pinned() !== null}>
          <Text size="xs" c="dimmed">
            Pinned bin: {pinned()}
          </Text>
        </Show>
        <Range52Histogram rows={touchedRows()} pinnedBin={pinned()} onPinnedBinChange={setPinned} />
      </ChartStoryFrame>
    );
  });

export const Histogram: Story = {
  name: "Histogram · unpinned",
  render: () => histogramStory(null, "52-week position histogram"),
};

/** Controlled pin starts on the 90–100% bin, so the clear affordance is visible. */
export const HistogramPinned: Story = {
  name: "Histogram · pinned 90–100% bin",
  render: () => histogramStory(9, "52-week position histogram · pinned"),
};

export const HistogramEmpty: Story = {
  name: "Histogram · empty",
  parameters: {
    docs: { description: { story: "Median is n/a and every bin reads 0 stocks." } },
  },
  render: () =>
    solidStory(() => (
      <ChartStoryFrame title="52-week position histogram · no rows" detail={SNAPSHOT_LABEL}>
        <Range52Histogram rows={[]} />
      </ChartStoryFrame>
    )),
};

const listItemStory = (side: Range52Side, title: string) =>
  solidStory(() => {
    const [picked, setPicked] = createSignal<string | null>(null);
    const rows = touchedRows().slice(0, 3);
    const missing: Range52Row = {
      ...touchedRows()[0]!,
      symbol: "NORANGE",
      name: "No Range Corp",
      close: null,
      high52w: null,
      low52w: null,
      pos52w: null,
      change: null,
      highLastTouch: null,
      lowLastTouch: null,
      highDaysAgo: null,
      lowDaysAgo: null,
    };
    const shown = [...rows, missing];
    return (
      <ChartStoryFrame title={title} detail={`${SNAPSHOT_LABEL} · at-close · recent · older touches, then an n/a range`}>
        <Show when={picked()}>
          <Text size="xs" c="dimmed">
            Selected symbol: {picked()}
          </Text>
        </Show>
        <For each={shown}>
          {(row, index) => (
            <Range52ListItem
              row={row}
              display={range52RowDisplay(row, side, AS_OF)}
              rowKey={`${index()}-${row.symbol}`}
              side={side}
              extent={2.5}
              onSymbolClick={setPicked}
            />
          )}
        </For>
      </ChartStoryFrame>
    );
  });

export const ListItemsHighSide: Story = {
  name: "List items · high side",
  render: () => listItemStory("high", "Range list items · high side"),
};

/** Same rows measured from the low side: distance and recency flip together. */
export const ListItemsLowSide: Story = {
  name: "List items · low side",
  render: () => listItemStory("low", "Range list items · low side"),
};

const quadrantStory = (side: Range52Side, eligible: boolean, title: string) =>
  solidStory(() => {
    const [width, setWidth] = createSignal<number | null>(null);
    const [picked, setPicked] = createSignal<string | null>(null);
    const rows = eligible ? touchedRows() : mergeRange52Rows(RANGE52_ROWS, null);
    return (
      <ChartStoryFrame
        title={title}
        detail={
          eligible
            ? `${SNAPSHOT_LABEL} · distance × bars since touch · area ∝ √market cap`
            : `${SNAPSHOT_LABEL} · no row has a touch age, so the axes plot nothing`
        }
      >
        <Text size="xs" c="dimmed">
          Canvas width: {width() ?? "…"} · clicked: {picked() ?? "—"}
        </Text>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <Range52QuadrantCanvas
            option={buildRange52QuadrantOption(rows, side, false)}
            onSymbolClick={setPicked}
            onWidthChange={setWidth}
          />
        </ChartStage>
      </ChartStoryFrame>
    );
  });

export const QuadrantCanvas: Story = {
  name: "Quadrant canvas · points plotted",
  render: () => quadrantStory("high", true, "Range quadrant canvas · high side"),
};

/** Rows without touch ages are ineligible points: the canvas still mounts, empty. */
export const QuadrantCanvasNoPoints: Story = {
  name: "Quadrant canvas · no eligible points",
  render: () => quadrantStory("high", false, "Range quadrant canvas · no points"),
};

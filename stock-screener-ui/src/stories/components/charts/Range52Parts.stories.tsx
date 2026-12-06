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
import { DemoPanel, DemoStack } from "../app/StoryFrame";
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

type PartsArgs = { side: Range52Side };

const meta: Meta<PartsArgs> = {
  title: "App/Components/Range52Parts",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The three parts Range52View composes, from src/components/market/Range52Histogram.tsx, " +
          "Range52ListItem.tsx and Range52QuadrantCanvas.tsx. The histogram pins a position bin " +
          "(click / Enter, Escape or clear to release; empty bins peek but never pin). The list item " +
          "prints one plain recency statement from precomputed display data. The quadrant canvas owns " +
          "only the ECharts lifecycle — its option is built by the pure range52Metrics builder.",
      },
    },
  },
  args: { side: "high" },
  argTypes: {
    side: {
      control: "inline-radio",
      options: ["high", "low"],
      description: "Selected 52-week side for the list item and quadrant stories.",
    },
  },
};
export default meta;
type Story = StoryObj<PartsArgs>;

const histogramStory = (initialPinned: number | null) =>
  solidStory(() => {
    const [pinned, setPinned] = createSignal<number | null>(initialPinned);
    return (
      <DemoStack width={720}>
        <DemoPanel
          title="52-week position histogram"
          detail={SNAPSHOT_LABEL}
          meta="hover/focus peeks · click pins · Escape or clear releases"
          testId="story-range52-histogram-frame"
        >
          <Show when={pinned() !== null}>
            <Text size="xs" c="dimmed">Pinned bin: {pinned()}</Text>
          </Show>
          <Range52Histogram rows={touchedRows()} pinnedBin={pinned()} onPinnedBinChange={setPinned} />
        </DemoPanel>
      </DemoStack>
    );
  });

export const Histogram: Story = {
  render: () => histogramStory(null),
};

/** Controlled pin starts on the 90–100% bin, so the clear affordance is visible. */
export const HistogramPinned: Story = {
  render: () => histogramStory(9),
};

export const HistogramEmpty: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={720}>
        <DemoPanel
          title="52-week position histogram · no rows"
          detail={SNAPSHOT_LABEL}
          meta="median is n/a and every bin reads 0 stocks"
          testId="story-range52-histogram-empty-frame"
        >
          <Range52Histogram rows={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};

const listItemStory = (args: PartsArgs) =>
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
      <DemoStack width={880}>
        <DemoPanel
          title={`Range list items · ${args.side} side`}
          detail={SNAPSHOT_LABEL}
          meta="at-close · recent · older touches, then an n/a range"
          testId="story-range52-list-frame"
        >
          <Show when={picked()}>
            <Text size="xs" c="dimmed">Selected symbol: {picked()}</Text>
          </Show>
          <For each={shown}>
            {(row, index) => (
              <Range52ListItem
                row={row}
                display={range52RowDisplay(row, args.side, AS_OF)}
                rowKey={`${index()}-${row.symbol}`}
                side={args.side}
                extent={2.5}
                onSymbolClick={setPicked}
              />
            )}
          </For>
        </DemoPanel>
      </DemoStack>
    );
  });

export const ListItems: Story = {
  render: (args) => listItemStory(args),
};

/** Same rows measured from the low side: distance and recency flip together. */
export const ListItemsLowSide: Story = {
  render: (args) => listItemStory({ ...args, side: "low" }),
};

const quadrantStory = (args: PartsArgs, eligible: boolean) =>
  solidStory(() => {
    const [width, setWidth] = createSignal<number | null>(null);
    const [picked, setPicked] = createSignal<string | null>(null);
    const rows = eligible ? touchedRows() : mergeRange52Rows(RANGE52_ROWS, null);
    return (
      <DemoStack width={880}>
        <DemoPanel
          title={`Range quadrant canvas · ${args.side} side`}
          detail={SNAPSHOT_LABEL}
          meta={
            eligible
              ? "distance × bars since touch · area ∝ √market cap"
              : "no row has a touch age, so the axes plot nothing"
          }
          testId="story-range52-quadrant-frame"
        >
          <Text size="xs" c="dimmed">
            Canvas width: {width() ?? "…"} · clicked: {picked() ?? "—"}
          </Text>
          <ChartStage height={360}>
            <Range52QuadrantCanvas
              option={buildRange52QuadrantOption(rows, args.side, false)}
              onSymbolClick={setPicked}
              onWidthChange={setWidth}
            />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    );
  });

export const QuadrantCanvas: Story = {
  render: (args) => quadrantStory(args, true),
};

/** Rows without touch ages are ineligible points: the canvas still mounts, empty. */
export const QuadrantCanvasNoPoints: Story = {
  render: (args) => quadrantStory({ ...args, side: "high" }, false),
};

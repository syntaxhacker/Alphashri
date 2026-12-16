import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup, Show } from "solid-js";
import { Text } from "@/ui";
import { Range52View } from "@/components/market/Range52View";
import type { Week52BulkResponse } from "@/api/levels";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, jsonResponse, stubFetchPath } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { RANGE52_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

const meta: Meta = {
  title: "App/Charts/Range52View",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis '52-week range' renderer from src/components/market/Range52View.tsx: " +
          "one low→high rail per stock with the close marked as a dot, plus a 10-bin position " +
          "histogram. The proximity chips filter by distance from the 52-week high; ICICIBANK, " +
          "BHARTIARTL and SUNPHARMA in this fixture sit within 2% of it. The view also fetches " +
          "LevelBook touch dates (`/api/levels/bulk/week52`) on mount and merges them by symbol: " +
          "pending shows a loading line over the range-only rows, failure degrades to the " +
          "range-only list with a warning, and success groups rows by last-touch date. These " +
          "stories stub only that path — the earlier story left it unstubbed, so every mount " +
          "fired a real request and logged a console error.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

type BulkScenario = "resolved" | "loading" | "error";

/** Deterministic touch ages (same pattern as Range52Parts) keyed by fixture symbol. */
const TOUCHES: ReadonlyArray<{ days: number; date: string; touches: number }> = [
  { days: 0, date: "2026-11-20", touches: 3 },
  { days: 2, date: "2026-11-18", touches: 1 },
  { days: 5, date: "2026-11-15", touches: 2 },
  { days: 12, date: "2026-11-08", touches: 1 },
  { days: 40, date: "2026-10-11", touches: 4 },
  { days: 120, date: "2026-07-23", touches: 1 },
];

const BULK: Week52BulkResponse = {
  as_of: "2026-11-20",
  as_of_min: "2026-11-20",
  as_of_max: "2026-11-20",
  as_of_mixed: false,
  source_hash: "story-fixture",
  rows: Object.fromEntries(
    RANGE52_ROWS.map((row, index) => {
      const high = TOUCHES[index % TOUCHES.length]!;
      const low = TOUCHES[(index + 3) % TOUCHES.length]!;
      return [
        row.symbol,
        {
          high: row.high52w ?? 0,
          low: row.low52w ?? 0,
          close: row.close ?? row.high52w ?? 0,
          days_ago: high.days,
          low_days_ago: low.days,
          high_touches: high.touches,
          low_touches: low.touches,
          high_last_touch: high.date,
          low_last_touch: low.date,
          as_of: "2026-11-20",
        },
      ];
    }),
  ),
};

function stubWeek52Bulk(scenario: BulkScenario): () => void {
  return stubFetchPath("/api/levels/bulk/week52", () => {
    if (scenario === "loading") return new Promise<Response>(() => {});
    if (scenario === "error") return jsonResponse({ detail: "week52 bulk down" }, 503);
    return jsonResponse(BULK);
  });
}

const range52Story = (scenario: BulkScenario, rows: typeof RANGE52_ROWS, title: string) => {
  const restore = stubWeek52Bulk(scenario);
  return solidStory(() => {
    onCleanup(restore);
    const [picked, setPicked] = createSignal<string | null>(null);
    return (
      <ChartStoryFrame title={title} detail={SNAPSHOT_LABEL}>
        <Show when={picked()}>
          <Text size="xs" c="dimmed">
            Selected symbol: {picked()}
          </Text>
        </Show>
        <ChartStage height={640}>
          <Range52View rows={rows} onSymbolClick={setPicked} />
        </ChartStage>
      </ChartStoryFrame>
    );
  });
};

/** Rows plus resolved touch dates: grouped by last-touch date with recency words. */
export const Populated: Story = {
  name: "Populated · touch dates grouped",
  render: () => range52Story("resolved", RANGE52_ROWS, "52-week range · NSE snapshot"),
};

/** Bulk fetch never settles: range rows still paint, with the loading line naming missing touches. */
export const TouchDatesLoading: Story = {
  name: "Loading · touch dates pending",
  render: () => range52Story("loading", RANGE52_ROWS, "52-week range · touch dates loading"),
};

/** Bulk fetch fails: the view degrades to the range-only list with its warning, never a blank panel. */
export const TouchDatesUnavailable: Story = {
  name: "Error · touch dates unavailable",
  render: () => range52Story("error", RANGE52_ROWS, "52-week range · touch dates unavailable"),
};

/** Rows with no usable high/low/close fall back to the explicit empty message. */
export const Empty: Story = {
  name: "Empty · no rows",
  render: () => range52Story("resolved", [], "52-week range · empty"),
};

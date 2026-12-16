import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Text } from "@/ui";
import {
  TREND_VIEW_STORAGE_KEY,
  TrendAlignmentView,
  type TrendViewMode,
} from "@/components/market/TrendAlignmentView";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, CHART_STAGE_HEIGHT } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { SNAPSHOT_LABEL, TREND_ROWS } from "./market.fixtures";

const meta: Meta = {
  title: "App/Charts/TrendAlignmentView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Trend alignment' view from src/components/market/TrendAlignmentView.tsx. " +
          "Default form is the scatter: x = % distance vs SMA200, y = 1D change %, colour = alignment " +
          "count (0/3 red → 3/3 green), area = √market cap, largest caps carry logo overlays. The Table " +
          "form is the dot matrix: three MA-status dots (20/50/200), an aligned-count label and the " +
          "signed day change. The chips filter 3/3, 2+ and below-200 in both forms. The form toggle " +
          "persists in localStorage, so each story presets that key before mount. Rows-only props: " +
          "no loading/error surface exists.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const trendStory = (rows: typeof TREND_ROWS, view: TrendViewMode, title: string) =>
  solidStory(() => {
    // The view toggle reads localStorage on mount; preset it so each frame
    // opens in its named form (the toggle inside still switches live).
    localStorage.setItem(TREND_VIEW_STORAGE_KEY, view);
    const [picked, setPicked] = createSignal<string | null>(null);
    return (
      <ChartStoryFrame title={title} detail={`${SNAPSHOT_LABEL} · 20 / 50 / 200-day MA · 3/3 · 2+ · below 200`}>
        <Show when={picked()}>
          <Text size="xs" c="dimmed">
            Selected symbol: {picked()}
          </Text>
        </Show>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <TrendAlignmentView rows={rows} onSymbolClick={setPicked} />
        </ChartStage>
      </ChartStoryFrame>
    );
  });

/** The default form: the dist-vs-SMA200 × 1D-change scatter. */
export const ChartPopulated: Story = {
  name: "Populated · chart (scatter)",
  render: () => trendStory(TREND_ROWS, "chart", "Trend alignment · chart"),
};

/** The dot-matrix table, via the view toggle's persisted Table choice. */
export const TablePopulated: Story = {
  name: "Populated · table (dot matrix)",
  render: () => trendStory(TREND_ROWS, "table", "Trend alignment · table"),
};

/** No moving-average data means there is no alignment to show. */
export const Empty: Story = {
  name: "Empty · no MA data",
  render: () => trendStory([], "chart", "Trend alignment · empty"),
};

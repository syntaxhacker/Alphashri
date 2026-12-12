import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Text } from "@/ui";
import {
  TREND_VIEW_STORAGE_KEY,
  TrendAlignmentView,
  type TrendViewMode,
} from "@/components/market/TrendAlignmentView";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ChartStage } from "./ChartStage";
import { SNAPSHOT_LABEL, TREND_ROWS } from "./market.fixtures";

type TrendArgs = { scenario: "data" | "empty" };

const meta: Meta<TrendArgs> = {
  title: "App/Components/TrendAlignmentView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Trend alignment' view from src/components/market/TrendAlignmentView.tsx. " +
          "Default form is the scatter: x = % distance vs SMA200, y = 1D change %, colour = alignment " +
          "count (0/3 red → 3/3 green), area = √market cap, largest caps carry logo overlays. The Table " +
          "form is the dot matrix: three MA-status dots (20/50/200), an aligned-count label and the " +
          "signed day change. The chips filter 3/3, 2+ and below-200 in both forms.",
      },
    },
  },
  args: { scenario: "data" },
  argTypes: {
    scenario: {
      control: "inline-radio",
      options: ["data", "empty"],
      description: "Frozen rows or the filtered-to-nothing state.",
    },
  },
};
export default meta;
type Story = StoryObj<TrendArgs>;

const trendStory = (args: TrendArgs, presetView?: TrendViewMode) =>
  solidStory(() => {
    // The view toggle persists in localStorage and reads it on mount; preset
    // before the JSX below mounts so each frame opens in its named form.
    if (presetView) localStorage.setItem(TREND_VIEW_STORAGE_KEY, presetView);
    const [picked, setPicked] = createSignal<string | null>(null);
    return (
      <DemoStack width={1024}>
        <DemoPanel
          title="Trend alignment · NSE snapshot"
          detail={SNAPSHOT_LABEL}
          meta="20 / 50 / 200-day MA · 3/3 · 2+ · below 200"
          testId="story-trend-alignment-frame"
        >
          <Show when={picked()}>
            <Text size="xs" c="dimmed">Selected symbol: {picked()}</Text>
          </Show>
          <ChartStage>
            <TrendAlignmentView
              rows={args.scenario === "data" ? TREND_ROWS : []}
              onSymbolClick={setPicked}
            />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    );
  });

export const Playground: Story = {
  render: (args) => trendStory(args, "chart"),
};

/** The default form: the dist-vs-SMA200 × 1D-change scatter. */
export const Chart: Story = {
  render: (args) => trendStory({ ...args, scenario: "data" }, "chart"),
};

/** The dot-matrix table, via the view toggle's persisted Table choice. */
export const Table: Story = {
  render: (args) => trendStory({ ...args, scenario: "data" }, "table"),
};

/** No moving-average data means there is no alignment to show. */
export const Empty: Story = {
  render: (args) => trendStory({ ...args, scenario: "empty" }, "chart"),
};

import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text, UIProvider } from "@/ui";
import { HeatmapFiltersControl } from "@/components/window/panels/heatmapFilters";
import {
  defaultMarketFilters,
  type MarketFilterState,
} from "@/components/market/marketFilters";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { STORY_MARKET_ROWS } from "./fixtures";

const meta: Meta = {
  title: "App/Window/HeatmapFilters",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The window-local filter affordance from src/components/window/panels/heatmapFilters.tsx: " +
          "a Filters (n) button whose badge counts active filters, opening a portalled popover with " +
          "cap tier, sector (derived from the rows), day-change range and relative-volume controls. " +
          "Pure props — a signal harness applies each patch — so no snapshot hook or ECharts is " +
          "mounted. Click the button in the canvas to open the popover (Esc closes it and returns " +
          "focus, as in heatmapFilters.test.tsx).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function filtersStory(initial: MarketFilterState, ids: string) {
  return solidStory(() => {
    const [filters, setFilters] = createSignal<MarketFilterState>(initial);
    return (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={640}>
          <DemoPanel title="Heatmap filters" testId={`story-heatmap-filters-${ids}-frame`}>
            <HeatmapFiltersControl
              filters={filters()}
              rows={STORY_MARKET_ROWS}
              universe="all_equity"
              onChange={(patch) => setFilters((prev) => ({ ...prev, ...patch }))}
            />
            <Text size="xs" c="dimmed" data-testid={`story-heatmap-filters-${ids}-state`}>
              Tiers: {[...filters().capTiers].join(", ") || "all"} · sectors:{" "}
              {filters().sectors.join(", ") || "all"} · day min: {filters().dayChangeMin ?? "—"}
            </Text>
          </DemoPanel>
        </DemoStack>
      </UIProvider>
    );
  });
}

export const Default: Story = {
  name: "HeatmapFiltersControl · no active filters",
  parameters: {
    docs: {
      description: {
        story: "The closed button reads Filters (0) with a dimmed badge over the frozen four-row snapshot.",
      },
    },
  },
  render: () => filtersStory(defaultMarketFilters("all_equity"), "default"),
};

export const Active: Story = {
  name: "HeatmapFiltersControl · active filters",
  parameters: {
    docs: {
      description: {
        story:
          "A preset cap-tier + sector + day-change floor survives as badge count 3; opening the " +
          "popover shows those controls checked and offers Clear to reset to the defaults.",
      },
    },
  },
  render: () =>
    filtersStory(
      {
        ...defaultMarketFilters("all_equity"),
        capTiers: new Set(["etf"]),
        sectors: ["IT"],
        dayChangeMin: -1,
      },
      "active",
    ),
};

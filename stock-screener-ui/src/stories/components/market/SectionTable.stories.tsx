import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Box, Text } from "@/ui";
import { SectionTable, type SectionScanRow } from "@/components/market/SectionTable";
import type { SectionDefinition } from "@/state/sections/types";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame } from "../charts/chartStoryFrame";
import { SNAPSHOT_LABEL } from "../charts/market.fixtures";

const SECTION: SectionDefinition = {
  id: "momentum-5m",
  name: "Momentum 5m",
  description: "Five-minute momentum with relative volume",
  concept: "momentum_5m",
  side: "long",
  conditions: [{ metric: "change|5", op: "gt", value: 0 }],
  render: { type: "table", columns: ["symbol", "close", "change|5", "relative_volume_10d_calc", "volume", "update_mode"] },
  refreshSec: 60,
  enabled: true,
  pinned: false,
};

// volume is not a labelled field in SectionTable, so it exercises the upper-case fallback header.
const ROWS: SectionScanRow[] = [
  {
    symbol: "RELIANCE",
    name: "Reliance Industries",
    fields: { close: 2981.5, "change|5": 0.84, relative_volume_10d_calc: 1.73, volume: 18_420_000, update_mode: "streaming" },
    signals: { "momentum-5m": true },
  },
  {
    symbol: "TCS",
    name: "Tata Consultancy Services",
    fields: { close: 4120.25, "change|5": -0.31, relative_volume_10d_calc: 0.92, volume: null, update_mode: "delayed" },
    signals: { "momentum-5m": false },
  },
  {
    symbol: "BHARTIARTL",
    name: "Bharti Airtel",
    fields: { close: 1724.5, "change|5": 2.34, relative_volume_10d_calc: 4.2, volume: 14_260_000, update_mode: null },
    signals: { "momentum-5m": true },
  },
];

type TableState = "loaded" | "empty" | "loading" | "error";

const meta: Meta = {
  title: "App/Market/SectionTable",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The only section-result renderer, from src/components/market/SectionTable.tsx: columns derive from the " +
          "section's render.columns (percent fields tone by sign, nulls dash, and only this section's own signal " +
          "earns the MATCH badge). Loading, empty and error replace the table with a named state and its reason. " +
          "Symbol cells are clickable here and forward to the story readout. Framed full-width at screener " +
          "card width with content height (the earlier fixed 320px stage clipped the table's own scroll region).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const sectionTableStory = (state: TableState, title: string) =>
  solidStory(() => {
    const [opened, setOpened] = createSignal<string | null>(null);
    return (
      <ChartStoryFrame title={title} detail={`${SNAPSHOT_LABEL} · columns from render.columns · MATCH = this section's signal only`}>
        <Show when={opened()}>
          <Text size="xs" c="dimmed">
            Opened symbol: {opened()}
          </Text>
        </Show>
        <Box style={{ "min-height": "300px", border: "1px solid var(--color-fin-border)", "border-radius": "4px", overflow: "hidden" }}>
          <SectionTable
            section={SECTION}
            rows={state === "empty" ? [] : ROWS}
            loading={state === "loading"}
            error={state === "error" ? "TradingView scan timed out" : null}
            onOpenSymbol={setOpened}
          />
        </Box>
      </ChartStoryFrame>
    );
  });

/** Three scan rows: MATCH badges on this section's signals, nulls dashed, percent toned by sign. */
export const Populated: Story = {
  name: "Populated · scan rows",
  render: () => sectionTableStory("loaded", "Signal section · Momentum 5m"),
};

export const Empty: Story = {
  name: "Empty · no rows",
  render: () => sectionTableStory("empty", "Signal section · Momentum 5m · empty"),
};

export const Loading: Story = {
  name: "Loading · skeleton",
  render: () => sectionTableStory("loading", "Signal section · Momentum 5m · loading"),
};

export const Error: Story = {
  name: "Error · scan timed out",
  render: () => sectionTableStory("error", "Signal section · Momentum 5m · error"),
};

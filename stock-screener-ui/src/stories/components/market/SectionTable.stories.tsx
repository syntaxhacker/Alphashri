import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Text } from "@/ui";
import { SectionTable, type SectionScanRow } from "@/components/market/SectionTable";
import type { SectionDefinition } from "@/state/sections/types";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ChartStage } from "../charts/ChartStage";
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

type SectionTableArgs = { state: "loaded" | "empty" | "loading" | "error" };

const meta: Meta<SectionTableArgs> = {
  title: "App/Components/SectionTable",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The only section-result renderer, from src/components/market/SectionTable.tsx: columns derive from the " +
          "section's render.columns (percent fields tone by sign, nulls dash, and only this section's own signal " +
          "earns the MATCH badge). Loading, empty and error replace the table with a named state and its reason. " +
          "Symbol cells are clickable here and forward to the story readout.",
      },
    },
  },
  args: { state: "loaded" },
  argTypes: {
    state: {
      control: "inline-radio",
      options: ["loaded", "empty", "loading", "error"],
      description: "Scan rows or one of the named replacement states.",
    },
  },
};
export default meta;
type Story = StoryObj<SectionTableArgs>;

const sectionTableStory = (args: SectionTableArgs) =>
  solidStory(() => {
    const [opened, setOpened] = createSignal<string | null>(null);
    return (
      <DemoStack width={880}>
        <DemoPanel
          title="Signal section · Momentum 5m"
          detail={SNAPSHOT_LABEL}
          meta="columns from render.columns · MATCH = this section's signal only"
          testId="story-section-table-frame"
        >
          <Show when={opened()}>
            <Text size="xs" c="dimmed">Opened symbol: {opened()}</Text>
          </Show>
          <ChartStage height={320}>
            <SectionTable
              section={SECTION}
              rows={args.state === "empty" ? [] : ROWS}
              loading={args.state === "loading"}
              error={args.state === "error" ? "TradingView scan timed out" : null}
              onOpenSymbol={setOpened}
            />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    );
  });

export const Playground: Story = {
  render: (args) => sectionTableStory(args),
};

export const Empty: Story = {
  render: (args) => sectionTableStory({ ...args, state: "empty" }),
};

export const Loading: Story = {
  render: (args) => sectionTableStory({ ...args, state: "loading" }),
};

export const Error: Story = {
  render: (args) => sectionTableStory({ ...args, state: "error" }),
};

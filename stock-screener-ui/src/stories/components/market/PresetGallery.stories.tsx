import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Box, Text } from "@/ui";
import {
  PresetGallery,
  type GalleryValuePreset,
} from "@/components/market/presets/PresetGallery";
import {
  DEEP_VALUE_PRESET,
  defaultMarketFilters,
  MOVER_PRESETS,
  type MarketFilterState,
} from "@/components/market/marketFilters";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { SNAPSHOT_LABEL } from "../charts/market.fixtures";

const volumeSurge = MOVER_PRESETS.find((preset) => preset.id === "volumeSurge")!;

const VALUE_PRESETS: Record<string, GalleryValuePreset> = {
  serious: {
    label: "Serious value",
    description: "Cheap on P/E inside its sector, profitable, and not over-leveraged.",
    gates: { max_pe_pct: 0.35, min_roe: 12, max_de: 1 },
  },
  yield: {
    label: "Dividend yield",
    description: "Yield-first screen with a low leverage ceiling.",
    gates: { min_div_yield: 2.5, max_de: 0.8 },
  },
};

type GalleryArgs = { mode: "market" | "value"; active: boolean };

const meta: Meta<GalleryArgs> = {
  title: "App/Components/PresetGallery",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The presets dialog from src/components/market/presets/PresetGallery.tsx, opened directly: the market " +
          "mode shows the Deep Value card, its manual bounds and the mover presets; the value mode leads with " +
          "value-scan presets and collapses the movers into a secondary band. Search filters every band, and " +
          "Apply writes through the story's signal (readout below the opener).",
      },
    },
  },
  args: { mode: "market", active: false },
  argTypes: {
    mode: {
      control: "inline-radio",
      options: ["market", "value"],
      description: "Market-rail gallery or value-first gallery.",
    },
    active: {
      control: "boolean",
      description: "Start with the Deep Value and Volume Surge presets already applied.",
    },
  },
};
export default meta;
type Story = StoryObj<GalleryArgs>;

const galleryStory = (args: GalleryArgs) =>
  solidStory(() => {
    const [filters, setFilters] = createSignal<MarketFilterState>({
      ...defaultMarketFilters("all_equity"),
      ...(args.active ? { ...DEEP_VALUE_PRESET, ...volumeSurge.filters, sort: volumeSurge.sort } : {}),
    });
    const [valueSelected, setValueSelected] = createSignal<string | undefined>(
      args.active && args.mode === "value" ? "serious" : undefined,
    );
    const [valueBounds, setValueBounds] = createSignal<Record<string, number | null>>({
      max_pe: 20,
      min_roe: null,
    });
    const [lastPatch, setLastPatch] = createSignal<string>("—");
    const [opened, setOpened] = createSignal(true);
    const applyPatch = (patch: Partial<MarketFilterState>) => {
      setFilters((current) => ({ ...current, ...patch }));
      setLastPatch(Object.keys(patch).join(", ") || "—");
    };
    const applyValueBounds = (patch: Record<string, number | null>) => {
      setValueBounds((current) => ({ ...current, ...patch }));
      setLastPatch(Object.keys(patch).join(", ") || "—");
    };
    return (
      <DemoStack width={880}>
        <DemoPanel
          title="Presets & filters dialog"
          detail={SNAPSHOT_LABEL}
          meta="search walks the bands with ↑↓ · Esc closes · Apply writes through the signal"
          testId="story-preset-gallery-frame"
        >
          <Box className="flex flex-col gap-2">
            <Text size="xs" c="dimmed" data-testid="story-preset-gallery-readout">
              Last patch: {lastPatch()}
              <Show when={filters().relVolMin !== null}> · relVolMin {filters().relVolMin}</Show>
              <Show when={valueSelected()}> · value preset {valueSelected()}</Show>
            </Text>
            <Show when={!opened()}>
              <Text size="xs" c="dimmed">Gallery closed — remount the story to reopen it.</Text>
            </Show>
            <PresetGallery
              opened={opened()}
              onClose={() => setOpened(false)}
              mode={args.mode}
              focus={args.mode === "value" ? "value" : "value"}
              universe="all_equity"
              currency="INR"
              filters={args.mode === "market" ? filters() : undefined}
              onChange={args.mode === "market" ? applyPatch : undefined}
              onMarketPreset={applyPatch}
              valuePresets={
                args.mode === "value"
                  ? { selected: valueSelected(), presets: VALUE_PRESETS, onSelect: setValueSelected }
                  : undefined
              }
              valueBounds={
                args.mode === "value"
                  ? { values: valueBounds, onChange: applyValueBounds }
                  : undefined
              }
            />
          </Box>
        </DemoPanel>
      </DemoStack>
    );
  });

export const MarketMode: Story = {
  render: (args) => galleryStory({ ...args, mode: "market" }),
};

/** Deep Value and Volume Surge are already active: badges show and Clear is enabled. */
export const MarketModeActive: Story = {
  render: (args) => galleryStory({ ...args, mode: "market", active: true }),
};

export const ValueMode: Story = {
  render: (args) => galleryStory({ ...args, mode: "value" }),
};

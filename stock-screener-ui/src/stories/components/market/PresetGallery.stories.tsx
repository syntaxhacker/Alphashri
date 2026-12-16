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
import { ChartStoryFrame } from "../charts/chartStoryFrame";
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

const meta: Meta = {
  title: "App/Market/PresetGallery",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The presets dialog from src/components/market/presets/PresetGallery.tsx, opened directly: the market " +
          "mode shows the Deep Value card, its manual bounds and the mover presets; the value mode leads with " +
          "value-scan presets and collapses the movers into a secondary band. Search filters every band, and " +
          "Apply writes through the story's signal (readout below the opener). Props-only: no loading/error " +
          "surface exists on the gallery itself.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const galleryStory = (opts: {
  mode: "market" | "value";
  active: boolean;
  title: string;
  detail: string;
}) =>
  solidStory(() => {
    const [filters, setFilters] = createSignal<MarketFilterState>({
      ...defaultMarketFilters("all_equity"),
      ...(opts.active ? { ...DEEP_VALUE_PRESET, ...volumeSurge.filters, sort: volumeSurge.sort } : {}),
    });
    const [valueSelected, setValueSelected] = createSignal<string | undefined>(
      opts.active && opts.mode === "value" ? "serious" : undefined,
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
      <ChartStoryFrame width={1024} title={opts.title} detail={`${SNAPSHOT_LABEL} · ${opts.detail}`}>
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
            mode={opts.mode}
            focus="value"
            universe="all_equity"
            currency="INR"
            filters={opts.mode === "market" ? filters() : undefined}
            onChange={opts.mode === "market" ? applyPatch : undefined}
            onMarketPreset={applyPatch}
            valuePresets={
              opts.mode === "value"
                ? { selected: valueSelected(), presets: VALUE_PRESETS, onSelect: setValueSelected }
                : undefined
            }
            valueBounds={
              opts.mode === "value"
                ? { values: valueBounds, onChange: applyValueBounds }
                : undefined
            }
          />
        </Box>
      </ChartStoryFrame>
    );
  });

export const MarketMode: Story = {
  name: "Market mode · no preset applied",
  render: () =>
    galleryStory({ mode: "market", active: false, title: "Presets & filters dialog · market", detail: "search walks the bands with ↑↓ · Esc closes" }),
};

/** Deep Value and Volume Surge are already active: badges show and Clear is enabled. */
export const MarketModeActive: Story = {
  name: "Market mode · Deep Value + Volume Surge active",
  render: () =>
    galleryStory({ mode: "market", active: true, title: "Presets & filters dialog · market active", detail: "active badges show · Clear enabled" }),
};

export const ValueMode: Story = {
  name: "Value mode · value presets lead",
  render: () =>
    galleryStory({ mode: "value", active: false, title: "Presets & filters dialog · value", detail: "movers collapse into a secondary band" }),
};

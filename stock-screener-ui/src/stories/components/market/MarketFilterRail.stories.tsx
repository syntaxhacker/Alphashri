import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Box, Text } from "@/ui";
import { MarketFilterRail } from "@/components/market/MarketFilterRail";
import {
  defaultMarketFilters,
  MOVER_PRESETS,
  type MarketFilterState,
} from "@/components/market/marketFilters";
import type { CurrencyCode } from "@/config/currency";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame } from "../charts/chartStoryFrame";
import { MARKET_ROWS } from "../charts/market.fixtures";

const SECTORS = [...new Set(MARKET_ROWS.map((row) => row.sector).filter((sector): sector is string => sector !== null))].sort();
const TIER_COUNTS: Record<string, number> = { large: 12, mid: 4, small: 2 };

const volumeSurge = MOVER_PRESETS.find((preset) => preset.id === "volumeSurge")!;

function activeFilters(): MarketFilterState {
  return {
    ...defaultMarketFilters("all_equity"),
    ...volumeSurge.filters,
    sort: volumeSurge.sort,
    priceMin: 100,
    priceMax: 2500,
    rsiMin: 30,
    rsiMax: 70,
    capTiers: new Set(["large", "mid"]),
    aboveSma200: true,
    fnoOnly: true,
    sectors: ["Finance"],
    pePctMax: 0.35,
    roeMin: 12,
  };
}

const meta: Meta = {
  title: "App/Market/MarketFilterRail",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market filter rail from src/components/market/MarketFilterRail.tsx: price and market-cap ranges, " +
          "cap tiers, momentum ranges, the SMA switches, the India-only F&O switch and the sector multi-select. " +
          "Value and mover bands are gallery entry points with active-count indicators — open one to reach the " +
          "PresetGallery dialog. The story owns the filter state in a signal, so every patch lands for real. " +
          "Framed at the rail's real 300px width (scrollport capped) — widening it to panel width would " +
          "misrepresent the control layout. No loading/error props exist on the rail.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const railStory = (initial: MarketFilterState, currency: CurrencyCode, title: string) =>
  solidStory(() => {
    const [filters, setFilters] = createSignal<MarketFilterState>(initial);
    const [collapsed, setCollapsed] = createSignal(false);
    const applyPatch = (patch: Partial<MarketFilterState>) =>
      setFilters((current) => ({ ...current, ...patch }));
    return (
      <ChartStoryFrame width={360} title={title} detail="frozen snapshot · signal-owned">
        <Show when={collapsed()}>
          <Text size="xs" c="dimmed">Collapse requested (the app hides the rail).</Text>
        </Show>
        <Box
          style={{
            width: "300px",
            "max-width": "100%",
            "max-height": "860px",
            "overflow-y": "auto",
            border: "1px solid var(--color-fin-border)",
            "border-radius": "4px",
          }}
        >
          <MarketFilterRail
            filters={filters()}
            onChange={applyPatch}
            sectors={SECTORS}
            tierCounts={TIER_COUNTS}
            currency={currency}
            onCollapse={() => setCollapsed(true)}
          />
        </Box>
      </ChartStoryFrame>
    );
  });

/** Empty filters: every bound off, switches in their default state. */
export const DefaultFilters: Story = {
  name: "Default · no filters applied",
  render: () => railStory(defaultMarketFilters("all_equity"), "INR", "Market filter rail · default"),
};

/** Bounds, tiers, switches, a sector and a mover preset are all already applied. */
export const ActiveFilters: Story = {
  name: "Populated · preset-loaded filters",
  render: () => railStory(activeFilters(), "INR", "Market filter rail · active"),
};

/** US universe: dollar labels, billions cap unit, and no F&O affordance. */
export const UsCurrency: Story = {
  name: "Populated · USD universe",
  render: () => railStory(defaultMarketFilters("all_equity"), "USD", "Market filter rail · USD"),
};

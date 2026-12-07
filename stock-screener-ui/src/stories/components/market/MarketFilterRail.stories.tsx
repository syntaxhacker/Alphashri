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
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { MARKET_ROWS, SNAPSHOT_LABEL } from "../charts/market.fixtures";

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

type RailArgs = { scenario: "default" | "active"; currency: CurrencyCode };

const meta: Meta<RailArgs> = {
  title: "App/Components/MarketFilterRail",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market filter rail from src/components/market/MarketFilterRail.tsx: price and market-cap ranges, " +
          "cap tiers, momentum ranges, the SMA switches, the India-only F&O switch and the sector multi-select. " +
          "Value and mover bands are gallery entry points with active-count indicators — open one to reach the " +
          "PresetGallery dialog. The story owns the filter state in a signal, so every patch lands for real.",
      },
    },
  },
  args: { scenario: "default", currency: "INR" },
  argTypes: {
    scenario: {
      control: "inline-radio",
      options: ["default", "active"],
      description: "Empty filters or a preset-loaded filter state.",
    },
    currency: {
      control: "inline-radio",
      options: ["INR", "USD"],
      description: "Quote currency; USD drops the F&O switch and relabels cap bounds in billions.",
    },
  },
};
export default meta;
type Story = StoryObj<RailArgs>;

const railStory = (args: RailArgs) =>
  solidStory(() => {
    const [filters, setFilters] = createSignal<MarketFilterState>(
      args.scenario === "active" ? activeFilters() : defaultMarketFilters("all_equity"),
    );
    const [collapsed, setCollapsed] = createSignal(false);
    const applyPatch = (patch: Partial<MarketFilterState>) =>
      setFilters((current) => ({ ...current, ...patch }));
    return (
      <DemoStack width={340}>
        <DemoPanel
          title="Market filter rail"
          detail={SNAPSHOT_LABEL}
          meta="signal-owned filters · value/mover entries open the preset gallery"
          testId="story-market-filter-rail-frame"
        >
          <Show when={collapsed()}>
            <Text size="xs" c="dimmed">Collapse requested (the app hides the rail).</Text>
          </Show>
          <Box style={{ width: "300px", "max-width": "100%" }}>
            <MarketFilterRail
              filters={filters()}
              onChange={applyPatch}
              sectors={SECTORS}
              tierCounts={TIER_COUNTS}
              currency={args.currency}
              onCollapse={() => setCollapsed(true)}
            />
          </Box>
        </DemoPanel>
      </DemoStack>
    );
  });

export const Playground: Story = {
  render: (args) => railStory(args),
};

/** Bounds, tiers, switches, a sector and a mover preset are all already applied. */
export const ActiveFilters: Story = {
  render: (args) => railStory({ ...args, scenario: "active" }),
};

/** US universe: dollar labels, billions cap unit, and no F&O affordance. */
export const UsCurrency: Story = {
  render: (args) => railStory({ ...args, currency: "USD" }),
};

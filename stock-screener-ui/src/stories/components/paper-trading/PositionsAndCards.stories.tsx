import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Stack, Text } from "@/ui";
import { PaperPortfolioCard } from "@/components/paper-trading/PaperPortfolioCard";
import { PositionNarrowCards } from "@/components/paper-trading/PositionNarrowCards";
import { SelectedPositionBar } from "@/components/paper-trading/SelectedPositionBar";
import { StrategySummaryFooter, PnLDisplay } from "@/components/paper-trading/PositionsHelpers";
import { WatchlistNarrowCards } from "@/components/paper-trading/WatchlistNarrowCards";
import { solidStory } from "@/stories/solidStory";
import { Frame, PAGE_W, PAPER_POSITIONS, PAPER_SCAN_ITEMS } from "./fixtures";

const meta: Meta = {
  title: "App/Paper Trading/Positions & Cards",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Prop-driven paper-trading position surfaces: narrow (390px) cards, the selected-position bar, portfolio strip and position-summary helpers. " +
          "Excluded here: PaperPositionsTable and StrategyCard — both are zero-prop reads of the global paper store, and StrategyCard’s desktop branch embeds " +
          "PositionsTableBody whose useTablePrefs saved-config transport is mocked in its tests; a real story would fetch prefs, and simultaneous docs stories " +
          "cannot hold different global-store snapshots. PositionsTableBody is excluded for the same transport reason; the pure PnLDisplay/StrategySummaryFooter helpers are shown.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PositionNarrowCards390: Story = {
  name: "Position narrow cards · 390",
  parameters: {
    docs: {
      description: {
        story:
          "The narrow-card variant at its real 390px column width: RELIANCE long (+₹5,000) over TCS long (−₹1,600), frozen 2026-11-20 session.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={390}>
        <PositionNarrowCards positions={PAPER_POSITIONS} onSelect={() => undefined} onClose={() => undefined} />
      </Frame>
    )),
};

export const PositionNarrowCardsEmpty: Story = {
  name: "Position narrow cards · empty",
  parameters: { docs: { description: { story: "No positions: the list renders its (captioned) empty frame so the story is not blank." } } },
  render: () =>
    solidStory(() => (
      <Frame width={390}>
        <Stack gap="xs">
          <Text size="xs" c="dimmed">Empty positions list:</Text>
          <PositionNarrowCards positions={[]} onSelect={() => undefined} onClose={() => undefined} />
        </Stack>
      </Frame>
    )),
};

export const WatchlistNarrowCards390: Story = {
  name: "Watchlist narrow cards · 390, NETWEB selected",
  parameters: {
    docs: {
      description: {
        story: "Scan narrow cards at 390px with NETWEB (signal) selected; RELIANCE watching and TCS rejected rows follow.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={390}>
        <WatchlistNarrowCards items={PAPER_SCAN_ITEMS} selectedSymbol="NETWEB" onSelect={() => undefined} />
      </Frame>
    )),
};

export const WatchlistNarrowCardsEmpty: Story = {
  name: "Watchlist narrow cards · empty",
  render: () =>
    solidStory(() => (
      <Frame width={390}>
        <Stack gap="xs">
          <Text size="xs" c="dimmed">No scan items:</Text>
          <WatchlistNarrowCards items={[]} selectedSymbol={null} onSelect={() => undefined} />
        </Stack>
      </Frame>
    )),
};

export const SelectedPositionBarStates: Story = {
  name: "Selected position bar · selected / none (page width)",
  parameters: {
    docs: {
      description: {
        story:
          "The bar spans the positions page, so it is framed at 1180px: RELIANCE selected over the none state rendering nothing (captioned stack).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={PAGE_W}>
        <Stack gap="md">
          <SelectedPositionBar position={PAPER_POSITIONS[0]} onClose={() => undefined} />
          <SelectedPositionBar position={null} />
        </Stack>
      </Frame>
    )),
};

export const PortfolioCardStates: Story = {
  name: "Portfolio card · loaded / loading",
  parameters: {
    docs: {
      description: {
        story:
          "Loaded strip (value ₹10,42,500, cash ₹6,12,500, margin ₹3,30,000, day P&L +₹3,400, 2 positions) over the null-portfolio loading form.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="sm">
          <PaperPortfolioCard
            portfolio={{ total_value: 1042500, cash: 612500, margin_used: 330000, daily_pnl: 3400, positions_count: 2, available_margin: 282500 }}
          />
          <PaperPortfolioCard portfolio={null} />
        </Stack>
      </Frame>
    )),
};

export const PositionHelpersPure: Story = {
  name: "Positions helpers · PnL display + summary footer",
  parameters: { docs: { description: { story: "The pure helpers from PositionsHelpers: signed P&L cell and the per-strategy summary table over a Map prop." } } },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <Box className="flex gap-4">
            <PnLDisplay pnl={5000} pnlPct={2} flashKey="story-pnl-pos" />
            <PnLDisplay pnl={-1600} pnlPct={-2} flashKey="story-pnl-neg" />
          </Box>
          <StrategySummaryFooter strategyGroups={new Map([[1, PAPER_POSITIONS]])} />
        </Stack>
      </Frame>
    )),
};

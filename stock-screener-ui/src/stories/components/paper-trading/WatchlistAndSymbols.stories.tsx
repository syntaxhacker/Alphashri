import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Button, Stack, Text } from "@/ui";
import { ClickableSymbolSolid } from "@/components/paper-trading/ClickableSymbolSolid";
import { EChartSolid } from "@/components/paper-trading/EChartSolid";
import { WatchlistScan2 } from "@/components/paper-trading/WatchlistScan";
import { solidStory } from "@/stories/solidStory";
import { Frame, PAPER_SCAN_ITEMS, TABLE_W } from "./fixtures";

const meta: Meta = {
  title: "App/Paper Trading/Watchlist & Symbols",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Watchlist scan table from a frozen bot snapshot, the clickable symbol affordance (explicit onClick, so no dock/route navigation), and the ECharts host. " +
          "WatchlistScan2 renders from its snapshot prop; its row-click handler fetches a chart in the app and is not exercised here. " +
          "BotSelector is excluded: it reads the live holiday store and a wall-clock market gate (useMarketClockTick/isMarketOpenNow), so its Start affordance flips with real time.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const SNAPSHOT = {
  timestamp: "2026-11-20T09:50:00+05:30",
  watchlist: PAPER_SCAN_ITEMS.map((item) => item.symbol),
  strategy_watchlists: { "ORB Strategy": ["NETWEB", "RELIANCE"] },
  open_positions: [],
  scan_items: PAPER_SCAN_ITEMS,
  signals: [{ symbol: "NETWEB", side: "LONG" as const, price: 2862.5, notes: "Opening range breakout" }],
};

export const WatchlistLoaded: Story = {
  name: "Watchlist scan · loaded snapshot (full-width table)",
  parameters: { docs: { description: { story: "Signal/watching/rejected rows ranked by status at full table width (1280px); new-signal sparkle is data-driven from the frozen 2026-11-20 timestamp differential." } } },
  render: () =>
    solidStory(() => (
      <Frame width={TABLE_W} height={360}>
        <WatchlistScan2 snapshot={SNAPSHOT} selectedSymbol="NETWEB" onRefresh={() => undefined} refreshing={false} />
      </Frame>
    )),
};

export const WatchlistEmpty: Story = {
  name: "Watchlist scan · empty snapshot (full-width table)",
  parameters: {
    docs: {
      description: {
        story: "Null-timestamp empty snapshot at full table width: the scan's designed empty state, no fabricated rows.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={TABLE_W} height={240}>
        <WatchlistScan2
          snapshot={{ timestamp: null, watchlist: [], strategy_watchlists: {}, open_positions: [], scan_items: [], signals: [] }}
          selectedSymbol={null}
          onRefresh={() => undefined}
          refreshing={false}
        />
      </Frame>
    )),
};

export const WatchlistRefreshing: Story = {
  name: "Watchlist scan · refreshing (loading)",
  parameters: {
    docs: {
      description: {
        story: "Same frozen snapshot with refreshing=true: the scan's in-flight refresh affordance over the retained rows (no request is made).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={TABLE_W} height={360}>
        <WatchlistScan2 snapshot={SNAPSHOT} selectedSymbol="NETWEB" onRefresh={() => undefined} refreshing />
      </Frame>
    )),
};

export const ClickableSymbols: Story = {
  name: "Clickable symbol · equity / option",
  parameters: { docs: { description: { story: "Option symbols collapse to the canonical label while the raw contract stays in the tooltip/payload." } } },
  render: () =>
    solidStory(() => {
      const [last, setLast] = createSignal("—");
      return (
        <Frame width={520}>
          <Stack gap="sm">
            <ClickableSymbolSolid symbol="RELIANCE" onClick={setLast} />
            <ClickableSymbolSolid symbol="NIFTY 2026-12-24 24350CE" onClick={setLast} />
            <Text size="xs" c="dimmed">Last clicked (raw payload): {last()}</Text>
          </Stack>
        </Frame>
      );
    }),
};

export const EChartSolidLine: Story = {
  name: "EChartSolid · equity curve",
  parameters: { docs: { description: { story: "Thin alias over the shared ECharts host; the option thunk is re-evaluated when signals it reads change." } } },
  render: () =>
    solidStory(() => {
      const [points, setPoints] = createSignal<number[]>([0, 1200, 800, 2400, 3400]);
      return (
        <Frame width={880} height={260}>
          <Stack gap="sm">
            <EChartSolid
              data-testid="story-echart-solid"
              style={{ height: "180px", width: "100%" }}
              option={() => ({
                grid: { left: 48, right: 12, top: 12, bottom: 24 },
                xAxis: { type: "category", data: ["16 Nov", "17 Nov", "18 Nov", "19 Nov", "20 Nov"] },
                yAxis: { type: "value" },
                series: [{ type: "line", smooth: true, data: points(), showSymbol: false }],
                tooltip: { trigger: "axis" },
              })}
            />
            <Text size="xs" c="dimmed">Cumulative P&L ₹{points()[points().length - 1].toLocaleString("en-IN")} — append a point to see the thunk re-apply.</Text>
            <Button size="xs" variant="light" onClick={() => setPoints((p) => [...p, p[p.length - 1] + 600])}>Append point</Button>
          </Stack>
        </Frame>
      );
    }),
};

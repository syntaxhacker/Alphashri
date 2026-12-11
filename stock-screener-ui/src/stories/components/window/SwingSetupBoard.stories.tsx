import type { Meta, StoryObj } from "@storybook/html-vite";
import { createMemo, createSignal } from "solid-js";
import { Text, UIProvider } from "@/ui";
import type { MarketRow } from "@/types/marketScreener";
import {
  SwingSetupBoardView,
  buildSwingBoard,
  capSwingSetups,
  countSwingSetups,
  filterSwingSetups,
  type SwingSetupFilter,
} from "@/components/window/panels/swingSetupBoard";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Window/SwingSetupBoard",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The presentational core the swing setup window mounts: SwingSetupBoardView from " +
          "src/components/window/panels/swingSetupBoard.tsx, fed by buildSwingBoard over frozen " +
          "snapshot rows. The wrapper owns the shared market-snapshot hub and is not mounted here; " +
          "row clicks land on a story readout instead of the symbol dock.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function storyRow(symbol: string, over: Partial<MarketRow>): MarketRow {
  return {
    symbol,
    name: `${symbol} Industries`,
    sector: "Energy",
    exchange: "NSE",
    close: 120,
    change: 2,
    relativeVolume: 2,
    marketCapCr: 100_000,
    capTier: "large",
    rsi: 60,
    adx: 25,
    sma20: 110,
    sma50: 100,
    sma200: 90,
    perfW: 3,
    perf1m: 9,
    high52w: 122,
    low52w: 60,
    pos52w: 90,
    peRatio: null,
    pbRatio: null,
    dividendYield: null,
    roe: null,
    psRatio: null,
    fcfYield: null,
    revenue: null,
    netIncome: null,
    debtToEquity: null,
    currentRatio: null,
    grossMargin: null,
    operatingMargin: null,
    revYoy: null,
    epsYoy: null,
    volume: null,
    avgVolume: null,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: null,
    to52wHighPct: -2,
    from52wLowPct: null,
    rangeVsAtr: null,
    fno: false,
    etf: false,
    aboveSma20: true,
    aboveSma50: true,
    aboveSma200: true,
    smaCount: 3,
    ...over,
  };
}

const STORY_ROWS: MarketRow[] = [
  storyRow("LEAD", {}),
  storyRow("PULL", {
    close: 99,
    sma20: 100,
    sma50: 95,
    sma200: 92,
    perf1m: 8,
    relativeVolume: 1.8,
    pos52w: 70,
    to52wHighPct: -12,
    aboveSma20: false,
    smaCount: 2,
  }),
  ...Array.from({ length: 8 }, (_, i) =>
    storyRow(`FILL${i + 1}`, {
      close: 90,
      sma20: 100,
      sma50: 110,
      sma200: 120,
      perf1m: -(i + 1),
      relativeVolume: 0.5,
      rsi: 30,
      adx: 10,
      pos52w: 20,
      to52wHighPct: -50,
      aboveSma20: false,
      aboveSma50: false,
      aboveSma200: false,
      smaCount: 0,
    }),
  ),
];

function boardStory(rows: MarketRow[]) {
  return solidStory(() => {
    const [filter, setFilter] = createSignal<SwingSetupFilter>("all");
    const [last, setLast] = createSignal("—");
    const board = createMemo(() => buildSwingBoard(rows));
    const counts = createMemo(() => countSwingSetups(board()));
    const visible = createMemo(() => capSwingSetups(filterSwingSetups(board(), filter())));
    return (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={880}>
          <DemoPanel title="Swing setup board" testId="story-swing-setupboard-frame">
            <div style={{ height: "420px" }}>
              <SwingSetupBoardView
                candidates={visible()}
                boardCount={board().length}
                counts={counts()}
                filter={filter()}
                onFilterChange={setFilter}
                scannedCount={rows.length}
                universeLabel="All Equity"
                loading={false}
                error={null}
                stale={false}
                onRefresh={() => setLast("refresh requested (no fetch in a story)")}
                onOpen={(row) => setLast(`opened chart: ${row.symbol}`)}
              />
            </div>
            <Text size="xs" c="dimmed" data-testid="story-swing-setupboard-last">
              Last action: {last()}
            </Text>
          </DemoPanel>
        </DemoStack>
      </UIProvider>
    );
  });
}

export const Loaded: Story = {
  name: "SwingSetupBoardView (screener.setupboard core) · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Two setups pass ≥4 of 6 criteria — a near-high RS leader and a pullback to SMA20 — " +
          "with per-type filter counts and passing-criterion chips on every row.",
      },
    },
  },
  render: () => boardStory(STORY_ROWS),
};

export const Empty: Story = {
  name: "SwingSetupBoardView (screener.setupboard core) · empty",
  parameters: {
    docs: {
      description: {
        story: "No row passes the criteria: the honest empty copy renders instead of a blank panel.",
      },
    },
  },
  render: () => boardStory(STORY_ROWS.slice(2)),
};

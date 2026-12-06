import type { DockPanelSpec } from "@/components/dock/types";
import type { NewsItem } from "@/components/news/news-types";
import type { MarketRow } from "@/types/marketScreener";
import type { WindowState } from "@/components/window/types";

/** A panel body with no fetch, store or dock dependency — window chrome filler. */
export function stubBody(testId: string, label: string) {
  return () => (
    <div data-testid={testId} style={{ padding: "8px" }}>
      <span class="text-ui-micro text-fin-text-muted">{label}</span>
    </div>
  );
}

export function stubSpec(id: string, title: string, testId: string, label: string): DockPanelSpec {
  return {
    id,
    page: "report",
    title,
    size: 1,
    minWidth: 280,
    singleton: false,
    requires: [],
    mount: () => {
      const Body = stubBody(testId, label);
      return <Body />;
    },
  };
}

export function storyWindowState(over: Partial<WindowState> = {}): WindowState {
  return {
    id: "a",
    type: "story.stub",
    title: "OPTIONS ANALYTICS",
    x: 16,
    y: 16,
    w: 340,
    h: 240,
    z: 1,
    ...over,
  };
}

/** Frozen snapshot rows in the shape heatmapFilters.test.tsx feeds the panel. */
function storyRow(symbol: string, over: Partial<MarketRow>): MarketRow {
  return {
    symbol,
    name: symbol,
    sector: null,
    exchange: "NSE",
    close: 100,
    change: 1,
    relativeVolume: 1,
    marketCapCr: 100_000,
    capTier: "large",
    rsi: 55,
    adx: 20,
    sma20: null,
    sma50: null,
    sma200: null,
    perfW: null,
    perf1m: null,
    high52w: null,
    low52w: null,
    pos52w: null,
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
    to52wHighPct: null,
    from52wLowPct: null,
    rangeVsAtr: null,
    fno: true,
    etf: false,
    ...over,
  };
}

export const STORY_MARKET_ROWS: MarketRow[] = [
  storyRow("RELIANCE", { sector: "Energy", change: 1.2, relativeVolume: 1.4 }),
  storyRow("TCS", { sector: "IT", change: -0.8, relativeVolume: 3 }),
  storyRow("HDFCBANK", { sector: "Banking", change: 0.6, relativeVolume: 1.1 }),
  storyRow("NIFTYBEES", { sector: "ETF", change: 0.4, etf: true, capTier: "etf", fno: false }),
];

export const STORY_NEWS_GROUPS: Record<string, NewsItem[]> = {
  Reuters: [
    {
      id: "story-n1",
      headline: "RBI holds repo rate steady at 5.5%",
      description: "The central bank kept rates unchanged, citing balanced growth and inflation.",
      source: "Reuters",
      sourceUrl: "",
      publishedAt: "2026-12-03T10:00:00+05:30",
      fetchedAt: "2026-12-03T10:05:00+05:30",
      sentiment: "NEUTRAL",
      symbols: [],
    },
    {
      id: "story-n2",
      headline: "NIFTY IT index jumps 2% on deal wins",
      description: "Large-cap IT names led Monday's rally after two mega-deal announcements.",
      source: "Reuters",
      sourceUrl: "",
      publishedAt: "2026-12-03T11:30:00+05:30",
      fetchedAt: "2026-12-03T11:35:00+05:30",
      sentiment: "BULLISH",
      impact_score: 72,
      symbols: [{ name: "TCS", code: "TCS", url: "" }],
    },
  ],
  Mint: [
    {
      id: "story-n3",
      headline: "Banking stocks rally as credit growth beats estimates",
      description: "Private lenders reported double-digit loan growth for the September quarter.",
      source: "Mint",
      sourceUrl: "",
      publishedAt: "2026-12-03T12:15:00+05:30",
      fetchedAt: "2026-12-03T12:20:00+05:30",
      sentiment: "BULLISH",
      symbols: [{ name: "HDFCBANK", code: "HDFCBANK", url: "" }],
    },
  ],
};

export const STORY_NEWS_SOURCES = [
  { value: "all", label: "All sources" },
  { value: "reuters", label: "Reuters" },
  { value: "mint", label: "Mint" },
];

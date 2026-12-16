import type {
  SpotlightIndex,
  SpotlightIndexDef,
  SpotlightItem,
  SpotlightRowInput,
  SpotlightThemeInput,
} from "@/components/search/spotlightTypes";
import { buildSpotlightIndex } from "@/components/search/spotlightIndex";

/**
 * Frozen build stamp for the fixture index (2026-11-20 15:30 IST, the same
 * snapshot the sector stories use) so story captures never tick with the clock.
 */
export const SPOTLIGHT_FIXTURE_BUILT_AT = Date.UTC(2026, 10, 20, 10, 0, 0);

/**
 * Synthetic-but-realistic snapshot rows: 9 India stocks, 4 USA stocks and
 * 3 ETFs (`etf: true` is what the builder maps to kind "etf"). No row carries
 * a logoid on purpose — the initials avatar fallback in SpotlightResultRow is
 * the surface these stories prove, and a fake logoid would 404.
 */
export const SPOTLIGHT_FIXTURE_ROWS: SpotlightRowInput[] = [
  { symbol: "RELIANCE", name: "Reliance Industries", sector: "Energy Minerals", exchange: "NSE" },
  { symbol: "HDFCBANK", name: "HDFC Bank", sector: "Finance", exchange: "NSE" },
  { symbol: "ICICIBANK", name: "ICICI Bank", sector: "Finance", exchange: "NSE" },
  { symbol: "SBIN", name: "State Bank of India", sector: "Finance", exchange: "NSE" },
  { symbol: "TCS", name: "Tata Consultancy Services", sector: "Technology Services", exchange: "NSE" },
  { symbol: "INFY", name: "Infosys", sector: "Technology Services", exchange: "NSE" },
  { symbol: "SUNPHARMA", name: "Sun Pharmaceutical Industries", sector: "Health Technology", exchange: "NSE" },
  { symbol: "TATAPOWER", name: "Tata Power Company", sector: "Utilities", exchange: "NSE" },
  { symbol: "ITC", name: "ITC", sector: "Consumer Non-Durables", exchange: "NSE" },
  { symbol: "AAPL", name: "Apple", sector: "Technology Services", exchange: "NASDAQ" },
  { symbol: "MSFT", name: "Microsoft", sector: "Technology Services", exchange: "NASDAQ" },
  { symbol: "NVDA", name: "NVIDIA", sector: "Electronic Technology", exchange: "NASDAQ" },
  { symbol: "JPM", name: "JPMorgan Chase", sector: "Finance", exchange: "NYSE" },
  { symbol: "NIFTYBEES", name: "Nippon India ETF Nifty BeES", exchange: "NSE", etf: true },
  { symbol: "SPY", name: "SPDR S&P 500 ETF Trust", exchange: "AMEX", etf: true },
  { symbol: "QQQ", name: "Invesco QQQ Trust", exchange: "NASDAQ", etf: true },
];

/** Themes are a separate registry from rows; member counts ride along for the row readout. */
export const SPOTLIGHT_FIXTURE_THEMES: SpotlightThemeInput[] = [
  { name: "Private Banks", memberCount: 12 },
  { name: "EV & Batteries", memberCount: 18 },
  { name: "Defence", memberCount: 14 },
  { name: "Renewable Energy", memberCount: 9 },
];

/** Index defs carry their own universe; the fixture index keeps both (no universe opt). */
export const SPOTLIGHT_FIXTURE_INDICES: SpotlightIndexDef[] = [
  { id: "NIFTY", title: "NIFTY 50", universe: "india", memberCount: 50 },
  { id: "BANKNIFTY", title: "NIFTY Bank", universe: "india", memberCount: 12 },
  { id: "SPX", title: "S&P 500", universe: "usa", memberCount: 503 },
  { id: "NDX", title: "Nasdaq 100", universe: "usa", memberCount: 100 },
];

/**
 * 31 items: 13 stocks + 3 ETFs from the rows, 7 sector items the builder
 * derives from row sectors (Finance and Technology Services span both
 * universes), 4 themes and 4 indices.
 */
export const SPOTLIGHT_FIXTURE_INDEX: SpotlightIndex = buildSpotlightIndex(SPOTLIGHT_FIXTURE_ROWS, {
  themes: SPOTLIGHT_FIXTURE_THEMES,
  indices: SPOTLIGHT_FIXTURE_INDICES,
  now: SPOTLIGHT_FIXTURE_BUILT_AT,
});

const SPOTLIGHT_FIXTURE_RECENT_IDS = ["stock:NSE:RELIANCE", "index:NIFTY", "stock:NSE:HDFCBANK"];

/**
 * Recents picked out of the built index (MRU order: RELIANCE, the NIFTY
 * index, then HDFCBANK) so they always satisfy the SpotlightItem shape the
 * builder emits — including the precomputed keywords — instead of drifting
 * as a second hand-written copy.
 */
export const SPOTLIGHT_FIXTURE_RECENTS: SpotlightItem[] = SPOTLIGHT_FIXTURE_RECENT_IDS.flatMap(
  (id) => {
    const item = SPOTLIGHT_FIXTURE_INDEX.items.find((entry) => entry.id === id);
    return item ? [item] : [];
  },
);

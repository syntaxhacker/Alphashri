import { API_BASE } from "@/api/config";
import type { ScreenerOption } from "../types";
export const API_URL = `${API_BASE}/api/screener`;
export const SCREENERS_URL = `${API_BASE}/api/screeners`;

export const NEW_ROW_HIGHLIGHT_MS = 12000;
export const DEFAULT_AUTO_REFRESH_SECONDS = 60;

/** Screener data providers/modes — the one list the header selects, the
 *  state defaults and the inline-filters Apply all read. */
export const SCREENER_PROVIDERS = [
  { value: "upstox", label: "Upstox" },
  { value: "indmoney", label: "IND" },
];
export const SCREENER_MODES = [
  { value: "intraday", label: "Intra" },
  { value: "historical", label: "5D" },
];
export const DEFAULT_SCREENER_PROVIDER = SCREENER_PROVIDERS[0]!.value;
export const DEFAULT_SCREENER_MODE = SCREENER_MODES[0]!.value;

/** Canonical screener-profile registry: ids, labels and legacy status for every
 *  screener mode. Runtime lists come from the API (`/screeners`); this is the
 *  offline fallback (`api/index` installs it when the fetch fails) and the
 *  source local option lists derive from, instead of restating ids/labels. */
export const DEFAULT_SCREENER_OPTIONS: ScreenerOption[] = [
  {
    id: "52w_high",
    label: "52W High",
    description: "52-week high scanner using Upstox daily ranges",
    status: "current",
  },
  {
    id: "52w_low",
    label: "52W Low",
    description: "52-week low scanner using Upstox daily ranges",
    status: "current",
  },
  { id: "trending", label: "Trending", description: "Balanced trend + momentum candidates" },
  {
    id: "high_momentum",
    label: "High Momentum",
    description: "Momentum scanner logic (RSI/MACD/volume)",
  },
  {
    id: "buyer_interest",
    label: "Buyer Interest",
    description: "Wick close + volume surge buyer pressure",
  },
  {
    id: "buyer_interest_enhanced",
    label: "Buyer Interest+",
    description: "Enhanced buyer/seller pattern setup",
  },
  {
    id: "volatility_trend",
    label: "Volatility Trend",
    description: "Volatility with trend confirmation",
  },
  {
    id: "nifty50_activity",
    label: "Nifty50 Activity",
    description: "Nifty-style activity scoring",
  },
  {
    id: "near_52w_breakout",
    label: "Near 52W",
    description: "52-week high breakout candidate logic",
    status: "legacy",
    superseded_by: "52w_high",
    legacy_52w_sections: true,
  },
  {
    id: "touched_52w_high",
    label: "Touched 52W",
    description: "Stocks that recently touched 52-week high",
    status: "legacy",
    superseded_by: "52w_high",
    legacy_52w_sections: true,
  },
  { id: "rsi_reversal", label: "RSI Reversal", description: "Oversold/overbought reversal logic" },
  { id: "market_open_gap", label: "Gap Open", description: "Market open gap scanner logic" },
  {
    id: "nifty_movers",
    label: "Nifty Movers",
    description: "Weighted impact (market-cap × move) logic",
  },
  {
    id: "intraday_5m",
    label: "5-Min Movers",
    description: "Stocks with biggest price move in last 5 minutes",
  },
  {
    id: "intraday_10m",
    label: "10-Min Movers",
    description: "Stocks with biggest price move in last 10 minutes",
  },
  {
    id: "intraday_15m",
    label: "15-Min Movers",
    description: "Stocks with biggest price move in last 15 minutes",
  },
  {
    id: "undervalued",
    label: "Undervalued",
    description: "Financially undervalued stocks (low P/E, strong ROE, low debt)",
  },
];

export const TIMEFRAMES = [
  { value: 1, label: "1m" },
  { value: 5, label: "5m" },
  { value: 15, label: "15m" },
  { value: 30, label: "30m" },
  { value: 60, label: "1h" },
  { value: 120, label: "2h" },
  { value: 240, label: "4h" },
  { value: 720, label: "12h" },
  { value: 1440, label: "1d" },
];

// Timezone — single source for IST (also in root config.py IST, stock-screener-ui/config.py IST)
export const TZ_IST = "Asia/Kolkata" as const;
export const TZ_IST_LABEL = "IST" as const;

export const OR_MINUTES_OPTIONS = [
  { value: 30, label: "OR 30m" },
  { value: 45, label: "OR 45m" },
  { value: 60, label: "OR 60m" },
  { value: 120, label: "OR 2h" },
  { value: 240, label: "OR 4h" },
];

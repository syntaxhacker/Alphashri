/**
 * Universe id → display label, shared by every patterns surface that prints a
 * universe without receiving the registry payload. The backend registry
 * (`GET /universes`, `chart_patterns/universes.py`) is the source of truth;
 * this map is the offline/fallback copy so the same registry label is never
 * spelled in two components.
 */
export const UNIVERSE_LABELS: Record<string, string> = {
  nifty50: "NIFTY 50",
  nifty100: "NIFTY 100",
  nifty200: "NIFTY 200",
  nifty500: "NIFTY 500",
  all_equity: "All NSE Equity",
  all_equity_tradeable: "All NSE Tradeable Equity",
  nse_fo: "NSE F&O",
  // US index universes: the same ids and labels as the market screen
  // (`config/marketUniverses.ts`), registered by the backend US lane.
  us_sp500: "S&P 500",
  us_nasdaq: "Nasdaq-100",
  us_dow: "Dow 30",
};

/** Client pseudo-universe (the backend registry deliberately omits it). */
export const LIVE_UNIVERSE_LABEL = "Live Intraday";

/** Registry label (live pseudo-universe included), or the raw id when unknown. */
export function universeLabel(universe: string): string {
  if (universe === "live") return LIVE_UNIVERSE_LABEL;
  return UNIVERSE_LABELS[universe] ?? universe;
}

/** Registry label for scan-combo text, or the id prettified (`ALL EQUITY`). */
export function universeLabelUpper(universe: string): string {
  return UNIVERSE_LABELS[universe] ?? universe.replace(/_/g, " ").toUpperCase();
}

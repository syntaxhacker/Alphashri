// Shared trade-list filters used by both the Trades blotter and the per-trade
// chart list so a single filter selection drives both views.
//
// The fields stay plain strings on purpose: the same selection is fed by
// different data models (BUY/SELL vs LONG/SHORT) and older callers may still
// hold legacy values. Canonicalisation happens at match time in
// `canonicalSide`, so there is no dead enum member to keep in sync here.
export interface TradeFilters {
  side: string;
  result: string;
  reason: string;
}

/**
 * The single shared "no filtering" value. Frozen because it is handed to
 * several consumers as-is; one accidental mutation would change every view's
 * default for the rest of the session.
 */
export const DEFAULT_TRADE_FILTERS: TradeFilters = Object.freeze({
  side: "ALL",
  result: "ALL",
  reason: "ALL",
});

/** True when any dimension narrows the trade list. */
export function hasActiveTradeFilters(f: TradeFilters): boolean {
  return f.side !== "ALL" || f.result !== "ALL" || f.reason !== "ALL";
}

interface FilterableTrade {
  net_pnl: number;
  exit_reason?: string | null;
  side?: string | null;
}

/** The net a result filter reads; the ledger passes its canonical net here. */
export type TradeNet<T extends FilterableTrade = FilterableTrade> =
  (t: T) => number | null | undefined;

const storedNet: TradeNet = (t) => t.net_pnl;

/**
 * One canonical exit type for sort, display, filter and CSV. A missing reason
 * is UNKNOWN (the backend's stats.exits placeholder), never EOD: end-of-data
 * is a real reason the payload would carry explicitly.
 */
export function tradeExitReason(t: Pick<FilterableTrade, "exit_reason">): string {
  const raw = typeof t.exit_reason === "string" ? t.exit_reason.trim() : "";
  return raw || "UNKNOWN";
}

/** Backwards-compatible alias for the shared reason filter. */
export const tradeReason = tradeExitReason;

/** Canonical side across data models: per-trade uses BUY/SELL, blotter LONG/SHORT. */
export function canonicalSide(side?: string | null): "LONG" | "SHORT" {
  const v = (side || "LONG").toUpperCase();
  return v === "SHORT" || v === "SELL" ? "SHORT" : "LONG";
}

export function matchesTradeFilters<T extends FilterableTrade>(
  t: T,
  f: TradeFilters,
  netOf: TradeNet<T> = storedNet,
): boolean {
  if (f.side !== "ALL" && canonicalSide(t.side) !== f.side) return false;
  if (f.result === "WIN" || f.result === "LOSS") {
    const net = netOf(t);
    // A missing/NaN P&L is neither a win nor a loss: NaN <= 0 and NaN >= 0 are
    // both false, so the old comparisons matched it in BOTH buckets.
    if (!Number.isFinite(net)) return false;
    if (f.result === "WIN" && (net as number) <= 0) return false;
    if (f.result === "LOSS" && (net as number) >= 0) return false;
  }
  if (f.reason !== "ALL" && tradeExitReason(t) !== f.reason) return false;
  return true;
}

// The blotter, the per-trade chart list and the Edge AI panel all filter the
// same trades snapshot with the same filter selection. Trade arrays are immutable
// snapshots in this store, so key the result by array identity + filter values
// and collapse those passes into one. The WeakMap lets discarded snapshots go.
const filteredByTrades = new WeakMap<object, Map<string, FilterableTrade[]>>();

export function filterTrades<T extends FilterableTrade>(
  trades: T[],
  f: TradeFilters,
  netOf?: TradeNet<T>,
  netKey?: string,
): T[] {
  const net: TradeNet<T> = netOf ?? storedNet;
  // A custom net function is only cacheable when the caller names its result
  // space: the same closure can change behaviour (costs on/off) between calls.
  if (netOf && netKey === undefined) return trades.filter((t) => matchesTradeFilters(t, f, net));
  const key = `${f.side}\u0000${f.result}\u0000${f.reason}\u0000${netKey ?? ""}`;
  let byKey = filteredByTrades.get(trades);
  if (!byKey) {
    byKey = new Map();
    filteredByTrades.set(trades, byKey);
  }
  const cached = byKey.get(key);
  if (cached) return cached as T[];
  const result: FilterableTrade[] = trades.filter((t) => matchesTradeFilters(t, f, net));
  byKey.set(key, result);
  return result as T[];
}

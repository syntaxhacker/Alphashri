/**
 * Canonical per-trade P&L helpers shared by the equity curve and Monte Carlo.
 *
 * Extracted from BacktestEquityCurve's local derivation so both views read a
 * pooled trade the same way: families emit different field names, and a trade
 * may carry a stored net or only gross + costs.
 */

/** Loose read of a pooled raw trade: families emit different extra fields. */
export type TradeLike = {
  symbol?: string;
  [key: string]: unknown;
};

/** Finite numeric field, or undefined when absent/non-numeric/non-finite. */
export function numField(trade: TradeLike, key: string): number | undefined {
  const v = trade[key];
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** Non-empty string field, or undefined. */
export function strField(trade: TradeLike, key: string): string | undefined {
  const v = trade[key];
  return typeof v === "string" && v.trim() !== "" ? v : undefined;
}

/**
 * Canonical per-trade net (stats.py parity): `gross - costs` when costs are
 * included, `gross` when they are excluded. With no `includeCosts` signal the
 * stored `net_pnl` wins (it is already cost-inclusive); gross/costs are the
 * fallback when `net_pnl` is absent. Trades with none of the three are
 * skipped — they carry no P&L to chart.
 */
export function canonicalNet(
  trade: TradeLike,
  includeCosts: boolean | undefined,
): number | undefined {
  const net = numField(trade, "net_pnl");
  const gross = numField(trade, "gross_pnl");
  const costs = numField(trade, "trading_costs") ?? 0;
  if (includeCosts === false) return gross ?? net;
  if (includeCosts === true) {
    if (gross !== undefined) return gross - costs;
    return net ?? gross;
  }
  return net ?? (gross !== undefined ? gross - costs : undefined);
}

/** Order key: exit first, entry as fallback (week42 payloads use *_date fields). */
export function tradeSortTime(trade: TradeLike): string {
  return (
    strField(trade, "exit_time") ??
    strField(trade, "exit_date") ??
    strField(trade, "entry_time") ??
    strField(trade, "entry_date") ??
    ""
  );
}

// Naive stamps are IST wall time (backend ist_datetime); date-only stamps are
// IST session dates. Same parsing rule as edgeAnalytics.toDate.
export function parseTradeTimeMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed}T00:00:00+05:30`);
    return Number.isNaN(ms) ? null : ms;
  }
  const iso = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
  const hasTz = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso);
  const ms = Date.parse(hasTz ? iso : `${iso}+05:30`);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Per-trade net P&L in exit order, ready for the Monte Carlo engine. Trades
 * with no readable P&L are skipped (the equity-curve rule); untimed trades
 * keep input order at the tail.
 */
export function tradePnlInExitOrder(
  trades: readonly TradeLike[] | null | undefined,
  includeCosts?: boolean,
): number[] {
  const rows: { net: number; ms: number | null; order: number }[] = [];
  (trades ?? []).forEach((trade, order) => {
    if (!trade || typeof trade !== "object") return;
    const net = canonicalNet(trade, includeCosts);
    if (net === undefined) return;
    rows.push({ net, ms: parseTradeTimeMs(tradeSortTime(trade)), order });
  });
  rows.sort((a, b) => {
    const am = a.ms ?? Number.POSITIVE_INFINITY;
    const bm = b.ms ?? Number.POSITIVE_INFINITY;
    return am !== bm ? am - bm : a.order - b.order;
  });
  return rows.map((row) => row.net);
}

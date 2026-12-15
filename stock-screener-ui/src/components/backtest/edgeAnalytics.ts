// edgeAnalytics — pure aggregations behind the Edge AI panel. All grouping is
// timezone-aware (IST) and returns labelled buckets ready to render as bars.
import type { Trade } from "../../types/backtest";
import { canonicalSide } from "./tradeFilters";

export interface EdgeBucket {
  key: string;
  label: string;
  count: number;
  wins: number;
  losses?: number;
  breakeven?: number;
  netPnl: number;
  /** Backend profit factor; `null` = infinite (profits, no losses). Absent on client `bucketBy` buckets. */
  profitFactor?: number | null;
  /** Backend expectancy (₹/trade). Absent on client `bucketBy` buckets. */
  expectancy?: number;
}

/**
 * Wins / (wins+losses) — breakeven excluded, as in canonical BE stats on aligned inputs.
 * When `losses` is absent but `breakeven` is known, losses are derived exactly
 * (count - wins - breakeven). When both are absent the split is unknowable, so
 * this falls back to wins/count: a conservative lower bound, never treating
 * unknown trades as decided losses.
 */
export const winRate = (b: EdgeBucket): number => {
  if (b.losses !== undefined) {
    const decided = b.wins + b.losses;
    return decided > 0 ? (b.wins / decided) * 100 : 0;
  }
  if (b.breakeven !== undefined) {
    const decided = b.wins + Math.max(0, b.count - b.wins - b.breakeven);
    return decided > 0 ? (b.wins / decided) * 100 : 0;
  }
  return b.count > 0 ? (b.wins / b.count) * 100 : 0;
};

/** First bucket with the highest net P&L (only if positive). */
export function bestBucket(buckets: EdgeBucket[]): EdgeBucket | null {
  const positive = buckets.filter((b) => b.netPnl > 0);
  return positive.length ? positive.reduce((a, b) => (b.netPnl > a.netPnl ? b : a)) : null;
}

/** Bucket with the lowest net P&L (only if negative). */
export function worstBucket(buckets: EdgeBucket[]): EdgeBucket | null {
  const negative = buckets.filter((b) => b.netPnl < 0);
  return negative.length ? negative.reduce((a, b) => (b.netPnl < a.netPnl ? b : a)) : null;
}

export interface SymbolPnl {
  symbol: string;
  count: number;
  netPnl: number;
}

/** R51: best/worst net contributor by symbol over pooled raw trades. */
export function bestWorstBySymbol(
  pooled: readonly { symbol?: unknown; net_pnl?: unknown }[],
): { best: SymbolPnl | null; worst: SymbolPnl | null } {
  const bySymbol = new Map<string, SymbolPnl>();
  for (const t of pooled) {
    const symbol = typeof t.symbol === "string" ? t.symbol.trim() : "";
    if (!symbol) continue;
    const net = Number(t.net_pnl);
    if (!Number.isFinite(net)) continue;
    const cur = bySymbol.get(symbol) ?? { symbol, count: 0, netPnl: 0 };
    cur.count += 1;
    cur.netPnl += net;
    bySymbol.set(symbol, cur);
  }
  let best: SymbolPnl | null = null;
  let worst: SymbolPnl | null = null;
  for (const s of bySymbol.values()) {
    if (!best || s.netPnl > best.netPnl) best = s;
    if (!worst || s.netPnl < worst.netPnl) worst = s;
  }
  return { best, worst };
}

export interface ExitMixEntry {
  label: string;
  count: number;
}

const EXIT_MIX_ORDER = ["TP", "SL", "EOD", "Trailing stop", "Max hold"] as const;

/** R54: cross-family exit mix from canonical stats.exits ({reason: count}). */
export function exitMixFromStats(
  stats: { exits?: unknown } | null | undefined,
): ExitMixEntry[] | null {
  const raw = stats?.exits;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const totals = new Map<string, number>();
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const count = Number(value);
    if (!Number.isFinite(count) || count <= 0) continue;
    const upper = key.toUpperCase();
    const label = upper.startsWith("TP")
      ? "TP"
      : upper.startsWith("SL")
        ? "SL"
        : upper.startsWith("TRAILING")
          ? "Trailing stop"
          : upper.includes("MAX") && upper.includes("HOLD")
            ? "Max hold"
            : upper.startsWith("EOD")
              ? "EOD"
              : key;
    totals.set(label, (totals.get(label) ?? 0) + count);
  }
  if (totals.size === 0) return null;
  const ordered = EXIT_MIX_ORDER.filter((l) => totals.has(l)).map((label) => ({
    label,
    count: totals.get(label)!,
  }));
  const rest = [...totals.entries()]
    .filter(([label]) => !(EXIT_MIX_ORDER as readonly string[]).includes(label))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, count]) => ({ label, count }));
  return [...ordered, ...rest];
}

interface Ordered {
  key: string;
  label: string;
  order: number;
}

export function bucketBy(
  trades: Trade[],
  keyFn: (t: Trade) => Ordered | null,
  sortByNet = false,
): EdgeBucket[] {
  const map = new Map<string, EdgeBucket & { order: number }>();
  for (const t of trades) {
    const k = keyFn(t);
    if (!k) continue;
    let b = map.get(k.key);
    if (!b) {
      b = { key: k.key, label: k.label, count: 0, wins: 0, losses: 0, breakeven: 0, netPnl: 0, order: k.order };
      map.set(k.key, b);
    }
    b.count += 1;
    b.netPnl += t.net_pnl;
    if (t.net_pnl > 0) b.wins += 1;
    else if (t.net_pnl < 0) b.losses = (b.losses ?? 0) + 1;
    else b.breakeven = (b.breakeven ?? 0) + 1;
  }
  const list = [...map.values()];
  list.sort(sortByNet ? (a, b) => b.netPnl - a.netPnl : (a, b) => a.order - b.order);
  return list.map(({ order: _order, ...rest }) => rest);
}

const hourFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false });
const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "short" });

function toDate(s: string | undefined): Date | null {
  if (!s) return null;
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  const hasTz = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso);
  const d = new Date(hasTz ? iso : `${iso}+05:30`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function entryHour(t: Trade): number | null {
  const d = toDate(t.entry_time);
  if (!d) return null;
  const h = Number(hourFmt.format(d));
  if (!Number.isFinite(h)) return null;
  return h === 24 ? 0 : h;
}

const DAY_ORDER: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

export function entryWeekday(t: Trade): string | null {
  const d = toDate(t.entry_time);
  return d ? dayFmt.format(d) : null;
}

export function sideEdge(trades: Trade[]): EdgeBucket[] {
  return bucketBy(trades, (t) => {
    const side = canonicalSide(t.side);
    return { key: side, label: side === "SHORT" ? "Short" : "Long", order: side === "SHORT" ? 1 : 0 };
  });
}

export function hourEdge(trades: Trade[]): EdgeBucket[] {
  return bucketBy(trades, (t) => {
    const h = entryHour(t);
    if (h == null) return null;
    const hh = String(h).padStart(2, "0");
    const next = String((h + 1) % 24).padStart(2, "0");
    return { key: hh, label: `${hh}–${next}`, order: h };
  });
}

export function weekdayEdge(trades: Trade[]): EdgeBucket[] {
  return bucketBy(trades, (t) => {
    const day = entryWeekday(t);
    if (!day) return null;
    return { key: day, label: day, order: DAY_ORDER[day] ?? 9 };
  });
}

const HOLD_BUCKETS: { key: string; label: string; max: number; order: number }[] = [
  { key: "lt15", label: "<15m", max: 15, order: 0 },
  { key: "15to60", label: "15–60m", max: 60, order: 1 },
  { key: "1to4h", label: "1–4h", max: 240, order: 2 },
  { key: "gt4h", label: ">4h", max: Infinity, order: 3 },
];

export function holdEdge(trades: Trade[]): EdgeBucket[] {
  return bucketBy(trades, (t) => {
    const mins = t.hold_duration_minutes;
    if (mins == null) return null;
    const b = HOLD_BUCKETS.find((x) => mins < x.max) ?? HOLD_BUCKETS[HOLD_BUCKETS.length - 1];
    return { key: b.key, label: b.label, order: b.order };
  });
}

export function exitReasonEdge(trades: Trade[]): EdgeBucket[] {
  return bucketBy(
    trades,
    (t) => {
      const reason = t.exit_reason || "EOD";
      return { key: reason, label: reason, order: 0 };
    },
    true,
  );
}

const numOr = (v: unknown): number | undefined => {
  const n = Number(v);
  return v != null && Number.isFinite(n) ? n : undefined;
};

function normalizeBackendBucket(raw: unknown, fallbackKey: string): EdgeBucket | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const key = String(r.key ?? r.label ?? r.name ?? fallbackKey);
  const count = numOr(r.count ?? r.trades ?? r.n) ?? 0;
  const wins = numOr(r.wins ?? r.win_count ?? r.winners) ?? 0;
  const breakeven = numOr(r.breakeven ?? r.breakeven_trades ?? r.breakeven_count);
  // Backend buckets carry canonical {count,wins,losses,breakeven}; when losses
  // is omitted but breakeven is present, losses follow exactly from the invariant.
  const losses =
    numOr(r.losses ?? r.loss_count ?? r.losers) ??
    (breakeven !== undefined ? Math.max(0, count - wins - breakeven) : undefined);
  const netPnl = numOr(r.netPnl ?? r.net_pnl ?? r.pnl ?? r.net) ?? 0;
  // PF null is a value (infinite), not absence — presence must be checked
  // explicitly or `??` in the alias chain would swallow it.
  const pfPresent = "profit_factor" in r || "profitFactor" in r || "pf" in r;
  const pfRaw = "profit_factor" in r ? r.profit_factor : "profitFactor" in r ? r.profitFactor : r.pf;
  const profitFactor = pfRaw === null ? null : numOr(pfRaw);
  const expectancy = numOr(r.expectancy);
  return {
    key,
    label: String(r.label ?? r.name ?? key),
    count,
    wins,
    ...(losses !== undefined ? { losses } : {}),
    ...(breakeven !== undefined ? { breakeven } : {}),
    netPnl,
    ...(pfPresent && profitFactor !== undefined ? { profitFactor } : {}),
    ...(expectancy !== undefined ? { expectancy } : {}),
  };
}

/**
 * Backend `stats.edge` buckets for one dimension, when the payload provides them.
 * Accepts an array, a `{dimension: [...]}` map (several alias spellings), or a
 * `{key: bucket}` map. Returns `null` when absent so callers fall back to `bucketBy`;
 * a present-but-empty dimension returns `[]`, so callers do not fall back.
 * BE `stats.edge` is canonical when present; the FE `bucketBy` fallbacks above
 * mirror its semantics on aligned inputs only — strict parity is not claimed
 * (BE adds `entry_date|date`, date-only weekday, `hold_days`×1440, gross nets
 * under `include_costs=False`; FE uses stored `net_pnl`).
 */
export function backendEdgeBuckets(
  stats: { edge?: unknown } | null | undefined,
  aliases: readonly string[],
): EdgeBucket[] | null {
  const edge = stats?.edge;
  if (!edge) return null;
  // A bare array carries no dimension label — only the hour caller may claim it.
  if (Array.isArray(edge) && aliases[0] !== EDGE_ALIASES.hour[0]) return null;
  let source: unknown = edge;
  let foundPresent = false;
  if (!Array.isArray(edge) && typeof edge === "object") {
    const rec = edge as Record<string, unknown>;
    const hit = aliases.map((a) => rec[a]).find((v) => v !== undefined);
    if (hit !== undefined) {
      source = hit;
      foundPresent = true;
    }
    else if (aliases[0] && Object.values(rec).some((v) => Array.isArray(v) || (v && typeof v === "object"))) {
      // No alias matched — a dimension map we don't recognise; let caller fall back.
      const anyArray = Object.values(rec).find((v) => Array.isArray(v));
      if (!anyArray) {
        const buckets = Object.entries(rec)
          .map(([k, v]) => normalizeBackendBucket(v, k))
          .filter((b): b is EdgeBucket => b !== null);
        return buckets.length ? buckets : null;
      }
      return null;
    }
  }
  if (Array.isArray(source)) {
    const buckets = source
      .map((v, i) => normalizeBackendBucket(v, String(i)))
      .filter((b): b is EdgeBucket => b !== null);
    return buckets.length || foundPresent ? buckets : null;
  }
  if (source && typeof source === "object") {
    const buckets = Object.entries(source as Record<string, unknown>)
      .map(([k, v]) => normalizeBackendBucket(v, k))
      .filter((b): b is EdgeBucket => b !== null);
    return buckets.length || foundPresent ? buckets : null;
  }
  return null;
}

export const EDGE_ALIASES = {
  side: ["bySide", "by_side", "side", "sides"] as const,
  hour: ["byHour", "by_hour", "hour", "hours", "time_of_day", "timeOfDay"] as const,
  weekday: ["byWeekday", "by_weekday", "weekday", "weekdays", "day", "byDay"] as const,
  hold: ["byHold", "by_hold", "hold", "hold_duration", "holdDuration"] as const,
  exitReason: ["byExitReason", "by_exit_reason", "exit_reason", "exitReason", "reason", "reasons"] as const,
} as const;

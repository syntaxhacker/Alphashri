import * as palette from "@/ui/palette";
import { isIndianIndex } from "@/config/tvSymbols";
import { parseTradeTimeMs } from "./tradePnl";

export interface PerTradeBar {
  time: string;
  close: number;
}

export interface PerTradeEmaLine {
  label: string;
  color: string;
  data: (number | null)[];
}

// 09:15–14:45 IST, matching backtest/strategies/ema_cross.py:_CHART_MKT_OPEN_MIN / _CHART_EOD_MIN.
const MARKET_OPEN_MIN = 9 * 60 + 15;
const EOD_MIN = 14 * 60 + 45;
const IST_OFFSET_MS = 19800_000;
const DEFAULT_FAST_PERIOD = 9;
const DEFAULT_SLOW_PERIOD = 21;

function parsePeriod(raw: unknown, fallback: number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}

function istParts(time: string): { date: string; minutes: number } | null {
  const ms = parseTradeTimeMs(time);
  if (ms == null) return null;
  const shifted = new Date(ms + IST_OFFSET_MS);
  const iso = Number.isFinite(shifted.getTime()) ? shifted.toISOString() : "";
  if (!iso) return null;
  return {
    date: iso.slice(0, 10),
    minutes: Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16)),
  };
}

/** SMA-seeded EMA recursion (trading/indicators/trend.py:ema_sma_seed), raw unrounded. */
function emaSmaSeed(
  indices: number[],
  closes: number[],
  period: number,
  out: (number | null)[],
): void {
  const valid = indices.filter((i) => Number.isFinite(closes[i]));
  if (valid.length < period) return;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let j = 0; j < period; j++) sum += closes[valid[j]!]!;
  let e = sum / period;
  out[valid[period - 1]!] = e;
  for (let j = period; j < valid.length; j++) {
    e = closes[valid[j]!]! * k + e * (1 - k);
    out[valid[j]!] = e;
  }
}

/** Continuous SMA-seeded EMA over the supplied closes (daily/date-only frames). */
export function continuousEmaValues(bars: PerTradeBar[], period: number): (number | null)[] {
  const closes = bars.map((b) => (Number.isFinite(b.close) ? b.close : Number.NaN));
  const out: (number | null)[] = Array.from({ length: bars.length }, () => null);
  if (bars.length === 0 || period < 1) return out;
  emaSmaSeed(closes.map((_, i) => i), closes, period, out);
  return out;
}

/**
 * Session-aware EMA values mirroring backtest/strategies/ema_cross.py:_session_ema_values:
 * history resets on every consecutive IST-date run and only 09:15–14:45 bars
 * enter it; bars outside that window stay null. Date-only / non-intraday frames
 * have no session information, so they fall back to one continuous EMA.
 *
 * Exact parity with the backend `ema_series` requires the full symbol candle
 * history (the EMA warm-up bars precede a clipped trade window). Callers pass
 * the full bars array and slice the returned arrays to the trade window rather
 * than seeding EMA on a truncated prefix, which would invent a different warm-up.
 */
export function sessionEmaValues(bars: PerTradeBar[], period: number): (number | null)[] {
  const closes = bars.map((b) => (Number.isFinite(b.close) ? b.close : Number.NaN));
  const parts = bars.map((b) => istParts(b.time));
  const out: (number | null)[] = Array.from({ length: bars.length }, () => null);
  if (bars.length === 0 || period < 1) return out;

  let anyEligible = false;
  let runStart = 0;
  while (runStart < bars.length) {
    const day = parts[runStart]?.date ?? null;
    let runEnd = runStart + 1;
    while (runEnd < bars.length && (parts[runEnd]?.date ?? null) === day) runEnd += 1;
    const members: number[] = [];
    for (let i = runStart; i < runEnd; i++) {
      const minutes = parts[i]?.minutes;
      if (minutes != null && minutes >= MARKET_OPEN_MIN && minutes < EOD_MIN) members.push(i);
    }
    if (members.length > 0) {
      anyEligible = true;
      emaSmaSeed(members, closes, period, out);
    }
    runStart = runEnd;
  }
  return anyEligible ? out : continuousEmaValues(bars, period);
}

/** Canonical EMA strategy family; other families opt in via backend `visuals.ema_series`. */
export const EMA_STRATEGIES = new Set([
  "ema_cross",
  "ema_cross_daily",
  "ema_stack",
  "ema_stack_nogate",
]);

export interface BackendEmaSeries {
  label: string;
  color?: string;
  data: (number | null | undefined)[];
}

export type EmaVisualsInput =
  | { ema_series?: BackendEmaSeries[] | null }
  | BackendEmaSeries[]
  | null
  | undefined;

export interface PerTradeEmaOptions {
  /** Backend `chart_data.visuals` (or its `ema_series`), index-aligned to `candles` when lengths match. */
  emaSeries?: EmaVisualsInput;
  /** Daily bars: continuous EMA over daily closes, no intraday session filter. */
  daily?: boolean;
}

function emaSeriesOf(input: EmaVisualsInput): BackendEmaSeries[] | null {
  return Array.isArray(input) ? input : (input?.ema_series ?? null);
}

export function hasBackendEmaSeries(input: EmaVisualsInput): boolean {
  const series = emaSeriesOf(input);
  return (
    Array.isArray(series) &&
    series.some((s) => Array.isArray(s?.data) && s.data.length > 0)
  );
}

/** EMA indicator availability: backend visuals win, canonical family is the fallback. */
export function isEmaStrategy(strategyType?: string, visuals?: EmaVisualsInput): boolean {
  return hasBackendEmaSeries(visuals) || EMA_STRATEGIES.has((strategyType ?? "").toLowerCase());
}

function labelPeriod(label: string | undefined): number | null {
  const m = /ema\s*(\d+)/i.exec(label ?? "");
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

/**
 * EMA fast/slow overlays for trade cards. Reuses backend `ema_series` verbatim
 * when index-aligned to bars (exact parity with the all-trades chart), otherwise
 * recomputes from full-history closes with daily or intraday-session semantics.
 */
export function perTradeEmas(
  bars: PerTradeBar[],
  params: Record<string, unknown> = {},
  strategyType?: string,
  options: PerTradeEmaOptions = {},
): PerTradeEmaLine[] {
  if (bars.length === 0) return [];
  const backend = emaSeriesOf(options.emaSeries);
  if (!isEmaStrategy(strategyType, backend)) return [];

  if (
    Array.isArray(backend) &&
    backend.length > 0 &&
    backend.every((s) => Array.isArray(s?.data) && s.data.length === bars.length)
  ) {
    return backend.map((s, i) => ({
      label: s.label,
      color: s.color ?? (i === 0 ? palette.VIZ_UP : palette.VIZ_DOWN),
      data: s.data.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null)),
    }));
  }

  const fast = parsePeriod(
    params?.ema_fast_period,
    labelPeriod(backend?.[0]?.label) ?? DEFAULT_FAST_PERIOD,
  );
  const slow = parsePeriod(
    params?.ema_slow_period,
    labelPeriod(backend?.[1]?.label) ?? DEFAULT_SLOW_PERIOD,
  );
  const values = (period: number) =>
    options.daily ? continuousEmaValues(bars, period) : sessionEmaValues(bars, period);
  return [
    { label: `EMA ${fast}`, color: palette.VIZ_UP, data: values(fast) },
    { label: `EMA ${slow}`, color: palette.VIZ_DOWN, data: values(slow) },
  ];
}

/** NSE index tick size in index points. */
export const INDEX_TICK_SIZE = 0.05;

/** Additive backend trade fields; optional so legacy chart payloads still work. */
export interface TradeMetricInput {
  symbol?: string;
  entry_price?: number | null;
  exit_price?: number | null;
  quantity?: number | null;
  lots?: number | null;
  capital?: number | null;
  price_points?: number | null;
  ticks?: number | null;
  instrument_kind?: string | null;
}

export interface TradeDisplayMetrics {
  isIndex: boolean;
  sizeLabel: "Shares" | "Lots";
  sizeValue: number | null;
  capital: number | null;
  points: number | null;
  ticks: number | null;
}

function finiteNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Per-trade card size/capital/points read: index trades report lots and the
 * entry→exit move in points and 0.05-point ticks, equities report shares.
 * Backend additive fields win when present; points/ticks are derived from the
 * fill prices otherwise so older payloads still show the index move.
 */
export function tradeDisplayMetrics(
  trade: TradeMetricInput,
  symbol = trade.symbol ?? "",
): TradeDisplayMetrics {
  const isIndex =
    String(trade.instrument_kind ?? "").toLowerCase() === "index" ||
    isIndianIndex(symbol ?? "");
  const sizeValue = isIndex
    ? (finiteNumber(trade.lots) ?? finiteNumber(trade.quantity))
    : finiteNumber(trade.quantity);
  const entry = finiteNumber(trade.entry_price);
  const exit = finiteNumber(trade.exit_price);
  const derivedPoints = entry != null && exit != null ? exit - entry : null;
  const points = finiteNumber(trade.price_points) ?? (isIndex ? derivedPoints : null);
  const ticks = finiteNumber(trade.ticks) ?? (points != null ? points / INDEX_TICK_SIZE : null);
  const capital = finiteNumber(trade.capital);
  return {
    isIndex,
    sizeLabel: isIndex ? "Lots" : "Shares",
    sizeValue,
    // Zero capital means "not reported" on legacy rows, not a ₹0 position size.
    capital: capital != null && capital > 0 ? capital : null,
    points: isIndex ? points : null,
    ticks: isIndex ? ticks : null,
  };
}

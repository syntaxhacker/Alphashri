/**
 * DATA FORMATS FROM API:
 * - Candles: index is IST without timezone "2025-10-24T09:15:00"
 * - Trades: entry_time/exit_time are IST without timezone "2025-10-27T11:25:00"
 *
 * All times are in IST, no conversion needed.
 */

import type {
  SymbolChartData,
  CandleData,
  ChartTrade,
  ExitReason,
  ORBZone,
  PivotLevels,
  Trade,
  Week52Levels,
} from "../types/backtest";
import { MARKER_ENTRY, EXIT_COLORS, EXIT_DEFAULT } from "../config/colors";
interface RawCandle {
  index: string[]; // IST strings like "2025-10-24T09:15:00"
  open: number[];
  high: number[];
  low: number[];
  close: number[];
  volume: number[];
}
interface RawTrade {
  entry_price: number;
  exit_price: number;
  entry_time: string; // IST without timezone like "2025-10-27T11:25:00"
  exit_time: string;
  quantity: number;
  gross_pnl: number;
  gross_pnl_pct: number;
  trading_costs: number;
  net_pnl: number;
  net_pnl_pct: number;
  exit_reason: ExitReason;
  hold_duration_minutes: number;
  date: string; // YYYY-MM-DD
  /** EMA Cross entry EMAs (ema_cross.py emits both per trade). */
  ema_fast?: number;
  ema_slow?: number;
  or_high?: number;
  or_low?: number;
  pp?: number; // Pivot Point
  r1?: number; // Resistance 1
  s1?: number; // Support 1
  r2?: number; // Resistance 2
  s2?: number; // Support 2
  "52w_high"?: number;
  "52w_high_entry"?: number;
  trailing_active?: boolean;
  /** Trade direction — "LONG" | "SHORT" (backend `base.py:344`). */
  side?: string;
  sl_price?: number | null;
  tp_price?: number | null;
  pattern_id?: string | null;
  pattern_name?: string | null;
  matched_patterns?: string[];
  matched_pattern_names?: string[];
  match_mode?: string | null;
  signal_date?: string | null;
}
export function buildChartData(
  symbol: string,
  rawCandles: RawCandle,
  rawTrades: RawTrade[],
  backendOrbZones?: ORBZone[],
): SymbolChartData {
  const candles = formatCandleData(rawCandles);

  const orbZones = backendOrbZones ?? [];

  const pivotLevels = extractPivotLevels(rawTrades);

  const week52Levels = extractWeek52Levels(rawTrades);
  const trades = formatTradeMarkers(rawTrades, candles);
  // `date` is always populated by formatCandleData (date_raw is optional and
  // never set there), so the range was previously always {null, null}.
  const startDates = candles.map((c) => c.date).filter((d) => d);
  const startDate = startDates[0] || null;
  const endDate = startDates[startDates.length - 1] || null;
  return {
    symbol,
    candles,
    orb_zones: orbZones,
    pivot_levels: pivotLevels,
    week52_levels: week52Levels,
    trades,
    date_range: {
      start: startDate,
      end: endDate,
    },
    total_candles: candles.length,
    total_trades: rawTrades.length,
  };
}

/** A price the chart can draw: a real number, never `undefined`/`NaN`/`Infinity`. */
function finitePrice(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Parse candle time (already in IST) and extract parts
 * Input: "2025-10-24T09:15:00" (IST, no timezone)
 * Output: IST time parts
 */
function formatCandleData(raw: RawCandle): CandleData[] {
  const candles: CandleData[] = [];
  const indices = raw.index || [];
  const opens = raw.open || [];
  const highs = raw.high || [];
  const lows = raw.low || [];
  const closes = raw.close || [];
  const volumes = raw.volume || [];
  for (let i = 0; i < indices.length; i++) {
    try {
      const timeStr = indices[i];
      const cleanTime = timeStr.replace(/\+00:00$|Z$/, "");
      const [datePart, timePart] = cleanTime.split("T");
      if (!datePart || !timePart) {
        console.error("Error parsing candle:", indices[i], "missing date or time part");
        continue;
      }
      const [hours, minutes] = timePart.split(":");
      const dateRaw = datePart; // YYYY-MM-DD for matching
      const timeDisplay = `${hours}:${minutes}`; // HH:MM for display
      const comparableTime = `${dateRaw}T${timeDisplay}`; // For matching with trades

      const close = finitePrice(closes[i]);
      if (close === undefined) {
        // No usable close: the bar has no price to draw. Skipping it beats
        // fabricating a candle at 0, which collapses the whole y-axis to zero.
        continue;
      }
      const open = finitePrice(opens[i]);
      const high = finitePrice(highs[i]);
      const low = finitePrice(lows[i]);
      const hasOhlc = open !== undefined && high !== undefined && low !== undefined;

      candles.push({
        time: comparableTime,
        date: dateRaw,
        time_str: timeDisplay,
        // A bar with a missing/NaN OHLC leg becomes a flat candle at its close
        // (o=h=l=c) so it stays on the price axis instead of dropping to 0.
        open: hasOhlc ? open : close,
        high: hasOhlc ? high : close,
        low: hasOhlc ? low : close,
        close,
        volume: finitePrice(volumes[i]) ?? 0,
      });
    } catch (e) {
      console.error("Error parsing candle:", indices[i], e);
    }
  }
  return candles;
}

/**
 * Extract pivot levels from trades (for S/R Breakout strategy).
 * Pivot levels are day-level: the first trade on a date with pp/r1/s1 seeds the
 * entry (0 is a legitimate level, so only null/undefined is rejected), and
 * later trades on the same date only fill in r2/s2 the seed lacked.
 */
function extractPivotLevels(trades: RawTrade[]): PivotLevels[] {
  const levelsByDate = new Map<string, PivotLevels>();
  for (const trade of trades) {
    if (trade.pp == null || trade.r1 == null || trade.s1 == null) continue;
    const existing = levelsByDate.get(trade.date);
    if (!existing) {
      levelsByDate.set(trade.date, {
        date: trade.date,
        date_raw: trade.date,
        pp: trade.pp,
        r1: trade.r1,
        s1: trade.s1,
        r2: trade.r2,
        s2: trade.s2,
      });
      continue;
    }
    if (existing.r2 == null && trade.r2 != null) existing.r2 = trade.r2;
    if (existing.s2 == null && trade.s2 != null) existing.s2 = trade.s2;
  }
  return Array.from(levelsByDate.values());
}

/**
 * Extract 52W high levels from trades (for 52W Chaser strategy).
 *
 * Rule: one entry per date, and the LATEST trade on that date with a level
 * wins (the backend can emit a level per trade/candle, while the chart draws a
 * single day-level line and looks levels up by date). `trailing_active` keeps
 * the latest defined flag so a later trade without it cannot erase a true one.
 */
function extractWeek52Levels(trades: RawTrade[]): Week52Levels[] {
  const levelsByDate = new Map<string, Week52Levels>();
  for (const trade of trades) {
    // Support both 52w_chaser (52w_high) and 52w_target (52w_high_entry)
    const week52High = trade["52w_high_entry"] ?? trade["52w_high"];
    if (week52High === undefined || week52High === null) continue;
    const existing = levelsByDate.get(trade.date);
    if (!existing) {
      levelsByDate.set(trade.date, {
        date: trade.date,
        date_raw: trade.date,
        "52w_high": week52High,
        trailing_active: trade.trailing_active,
      });
      continue;
    }
    existing["52w_high"] = week52High;
    if (trade.trailing_active !== undefined) {
      existing.trailing_active = trade.trailing_active;
    }
  }
  return Array.from(levelsByDate.values());
}

/**
 * Format trade markers. Match trade times to candle times.
 * Trade times are IST without timezone: "2025-10-27T11:25:00"
 * Candle times are already converted to IST comparable format
 */
function formatTradeMarkers(trades: RawTrade[], candles: CandleData[]): ChartTrade[] {
  const markers: ChartTrade[] = [];

  const candleTimeMap = new Map<string, number>();
  candles.forEach((c, i) => candleTimeMap.set(c.time, i));

  trades.forEach((trade, idx) => {
    const entryNormalized = normalizeTradeTime(trade.entry_time);
    const exitNormalized = normalizeTradeTime(trade.exit_time);
    const entryDateOnly = normalizeTradeTimeToDate(trade.entry_time);
    const exitDateOnly = normalizeTradeTimeToDate(trade.exit_time);

    let entryCandleIdx = candleTimeMap.get(entryNormalized);
    let exitCandleIdx = candleTimeMap.get(exitNormalized);
    if (entryCandleIdx === undefined) entryCandleIdx = candleTimeMap.get(entryDateOnly);
    if (exitCandleIdx === undefined) exitCandleIdx = candleTimeMap.get(exitDateOnly);

    // Shared trade data for both entry and exit markers
    const tradeData = {
      entry_price: trade.entry_price,
      exit_price: trade.exit_price,
      entry_time: trade.entry_time,
      exit_time: trade.exit_time,
      quantity: trade.quantity,
      gross_pnl: trade.gross_pnl,
      gross_pnl_pct: trade.gross_pnl_pct,
      trading_costs: trade.trading_costs,
      net_pnl: trade.net_pnl,
      net_pnl_pct: trade.net_pnl_pct,
      exit_reason: trade.exit_reason,
      hold_duration_minutes: trade.hold_duration_minutes,
      ema_fast: trade.ema_fast,
      ema_slow: trade.ema_slow,
      or_high: trade.or_high,
      or_low: trade.or_low,
      pp: trade.pp,
      r1: trade.r1,
      s1: trade.s1,
      r2: trade.r2,
      s2: trade.s2,
      "52w_high": trade["52w_high"] ?? trade["52w_high_entry"],
      trailing_active: trade.trailing_active,
      side: trade.side,
      sl_price: trade.sl_price,
      tp_price: trade.tp_price,
      pattern_id: trade.pattern_id,
      pattern_name: trade.pattern_name,
      matched_patterns: trade.matched_patterns,
      matched_pattern_names: trade.matched_pattern_names,
      match_mode: trade.match_mode,
      signal_date: trade.signal_date,
    };

    markers.push({
      trade_id: idx + 1,
      type: "entry",
      time: entryNormalized,
      candle_idx: entryCandleIdx,
      date: trade.date,
      price: trade.entry_price,
      marker: {
        symbol: "triangle",
        color: MARKER_ENTRY,
        size: 16,
      },
      trade: tradeData,
    });

    markers.push({
      trade_id: idx + 1,
      type: "exit",
      time: exitNormalized,
      candle_idx: exitCandleIdx,
      date: trade.date,
      price: trade.exit_price,
      marker: {
        symbol: "circle",
        color: EXIT_COLORS[trade.exit_reason] || EXIT_DEFAULT,
        size: 14,
      },
      trade: tradeData,
    });
  });
  return markers;
}

/**
 * Normalize trade time to comparable format
 * Input: "2025-10-27T11:25:00" or "2025-10-27T11:25:00+00:00"
 * Output: "2025-10-27T11:25"
 */
function normalizeTradeTime(time: string): string {
  if (!time) return "";
  return time
    .replace(/\+00:00$/, "")
    .replace(/\+05:30$/, "")
    .replace(/\.\d+Z$/, "Z") // fractional seconds before Z
    .replace(/Z$/, "")
    .substring(0, 16); // "YYYY-MM-DDTHH:MM"
}

/**
 * Normalize trade time to date-only format for matching with daily candles
 * Input: "2025-10-27T11:25:00" or "2025-10-27"
 * Output: "2025-10-27T00:00"
 */
function normalizeTradeTimeToDate(time: string): string {
  if (!time) return "";
  if (time.includes("+")) {
    const date = time.split("T")[0];
    return `${date}T00:00`;
  }
  const datePart = time.split("T")[0];
  return `${datePart}T00:00`;
}

type LooseTrade = Partial<Trade> & Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

/** Unwrap `{trade: {...}}` envelopes (including double-wrapped marker payloads). */
function unwrapTrade(value: unknown): LooseTrade {
  let current: unknown = value;
  for (let depth = 0; depth < 3 && isRecord(current); depth++) {
    if (isRecord(current.trade)) {
      current = current.trade;
      continue;
    }
    return current as LooseTrade;
  }
  return {};
}

/** First defined, non-null, non-empty value wins; 0 and false stay defined. */
function mergeTradeLayers(...layers: (LooseTrade | undefined)[]): LooseTrade {
  const out: LooseTrade = {};
  for (const layer of layers) {
    if (!layer) continue;
    for (const [key, value] of Object.entries(layer)) {
      if (value === undefined || value === null || value === "") continue;
      if (!(key in out)) out[key] = value;
    }
  }
  return out;
}

function toTradeRow(
  merged: LooseTrade,
  fallbackEntryTime?: string,
  fallbackExitTime?: string,
  fallbackDate?: string,
): Trade {
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : (undefined as unknown as number));
  const rest = { ...merged };
  for (const key of ["type", "trade_id", "marker", "price", "candle_idx"]) delete rest[key];
  return {
    ...rest,
    entry_price: num(merged.entry_price),
    exit_price: num(merged.exit_price),
    // The marker `time` is always present; `trade.entry_time` can be absent on
    // open trades, and `Trade` requires both timestamps.
    entry_time: typeof merged.entry_time === "string" ? merged.entry_time : (fallbackEntryTime ?? ""),
    exit_time: typeof merged.exit_time === "string" ? merged.exit_time : (fallbackExitTime ?? ""),
    quantity: num(merged.quantity),
    gross_pnl: num(merged.gross_pnl),
    // Only null/undefined fall back to 0; `||` would also clobber NaN/"".
    gross_pnl_pct: typeof merged.gross_pnl_pct === "number" && Number.isFinite(merged.gross_pnl_pct)
      ? merged.gross_pnl_pct
      : 0,
    trading_costs: num(merged.trading_costs),
    net_pnl: num(merged.net_pnl),
    net_pnl_pct: num(merged.net_pnl_pct),
    exit_reason: merged.exit_reason as Trade["exit_reason"],
    hold_duration_minutes: num(merged.hold_duration_minutes),
    date: typeof merged.date === "string" ? merged.date : (fallbackDate ?? ""),
  } as Trade;
}

/**
 * Project entry/exit marker pairs (or flat raw trade rows) into one blotter row
 * per trade. Backend `/run` sends `chart_data.trades` as entry+exit envelopes
 * whose nested `trade` can be empty when built markers were rebuilt; the
 * marker's own `price`/`time` and the canonical `results[].trade_list` fill
 * those gaps so prices, P&L, side, quantity and exit reason never blank out.
 */
export function chartTradesToTrades(chartTrades: ChartTrade[], fallbackTrades?: Trade[]): Trade[] {
  const entries = new Map<number, LooseTrade>();
  const exits = new Map<number, LooseTrade>();
  const flat = new Map<number, LooseTrade>();

  chartTrades.forEach((raw, idx) => {
    if (!isRecord(raw)) return;
    const marker = raw as unknown as LooseTrade & { price?: number; time?: string };
    const inner = unwrapTrade(marker);
    const type = marker.type;
    const id = typeof marker.trade_id === "number" && Number.isFinite(marker.trade_id)
      ? marker.trade_id
      : idx + 1;
    if (type !== "entry" && type !== "exit") {
      if (inner.entry_price != null) flat.set(id, inner);
      return;
    }
    const fromMarker: LooseTrade = {
      ...(type === "entry"
        ? { entry_price: marker.price, entry_time: marker.time }
        : { exit_price: marker.price, exit_time: marker.time }),
      ...(marker.date ? { date: marker.date } : {}),
    };
    const layered = mergeTradeLayers(inner, fromMarker);
    (type === "entry" ? entries : exits).set(id, layered);
  });

  const canonical = Array.isArray(fallbackTrades) ? fallbackTrades : [];
  const canonicalById = new Map<number, LooseTrade>();
  canonical.forEach((t, idx) => {
    const id = typeof (t as LooseTrade).trade_id === "number"
      ? ((t as LooseTrade).trade_id as number)
      : idx + 1;
    canonicalById.set(id, t as LooseTrade);
  });

  // Exit-only ids are orphan markers (no entry half), not blotter rows.
  const ids = new Set<number>([...entries.keys(), ...flat.keys()]);
  const out: Trade[] = [];
  ids.forEach((id) => {
    const entry = entries.get(id);
    const exit = exits.get(id);
    const raw = flat.get(id);
    // marker date on an exit can be the exit date, so entry wins over exit.
    const canon = canonicalById.get(id);
    const merged = mergeTradeLayers(entry, exit, raw, canon);
    const entryTime = typeof merged.entry_time === "string" ? merged.entry_time : "";
    const matchFromList = canonical.find((t) =>
      t.entry_price === merged.entry_price &&
      (!entryTime || t.entry_time === entryTime),
    ) as LooseTrade | undefined;
    const resolved = mergeTradeLayers(merged, matchFromList);
    out.push(toTradeRow(
      resolved,
      entry?.entry_time as string | undefined,
      (exit?.exit_time ?? entry?.entry_time) as string | undefined,
      entry?.date as string | undefined,
    ));
  });
  return out;
}

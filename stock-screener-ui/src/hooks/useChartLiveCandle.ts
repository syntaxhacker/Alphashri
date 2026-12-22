import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import {
  acquireMarketSnapshot,
  releaseMarketSnapshot,
  type MarketSnapshotEntry,
} from "@/components/window/panels/marketSnapshotHub";
import type { ChartCandle } from "@/types/chartPatterns";
import type { MarketRow, MarketUniverse } from "@/types/marketScreener";
import { normalizeSymbol, type IndianExchange } from "@/config/tvSymbols";
import { lookbackMinutesForTimeframe } from "@/config/patterns";
import { sessionDateKey, toEpochMs, type ChartMarket } from "@/utils/chart/time";
import { isMarketOpenNow } from "@/state/holidays";
import { isUsMarketOpen } from "@/utils/marketClock";

/**
 * One vendor-delayed market quote for the charted symbol.
 *
 * `delayLabel` is deliberately conservative: the market snapshot is a
 * TradingView scan (and its global index rows ride an Upstox feed), so a quote
 * never reads "live"/"real-time" here. The chart's own source chip is the place
 * where a genuinely real-time (0s) feed can say so.
 */
export interface ChartLiveQuote {
  /** Bare uppercase ticker the row matched. */
  symbol: string;
  /** Last traded price from the snapshot row. */
  ltp: number;
  /** Day change in percent, null when the row omits it. */
  changePct: number | null;
  /** Snapshot stamp (IST) the quote came from. */
  asOf: string | null;
  /** Honest vendor-delay wording, e.g. "TV 15m delayed". Never "live". */
  delayLabel: string;
}

export interface UseChartLiveCandleOptions {
  symbol: Accessor<string>;
  /** Chart market; picks the snapshot universe and the session clock. */
  market?: Accessor<ChartMarket>;
  /** Historical replay/as-of frame: a live tick has no meaning there. */
  replay?: Accessor<boolean>;
  /** Session gate; defaults to the market-aware exchange clock. */
  marketOpen?: Accessor<boolean>;
  /** Snapshot universe; defaults to all_equity (India) / us (USA). */
  universe?: Accessor<MarketUniverse>;
  /**
   * Indian exchange of the charted symbol. Defaults to NSE (the app's data
   * base). The market snapshot is the NSE scan, so a BSE symbol has no rows
   * to stream - see {@link UseChartLiveCandleResult.noLiveFeed}.
   */
  exchange?: Accessor<IndianExchange | null>;
}

export interface UseChartLiveCandleResult {
  /** Latest quote for the symbol, null while gated or absent from the frame. */
  quote: Accessor<ChartLiveQuote | null>;
  /** True while the hook holds a snapshot subscription (open, visible, live). */
  active: Accessor<boolean>;
  /**
   * True when the symbol trades on BSE: the snapshot scan is NSE-only, so
   * there is no tick feed to join. Callers show this state instead of letting
   * the chart look frozen; candle revalidation is a separate, working path.
   */
  noLiveFeed: Accessor<boolean>;
}

/** The session gate re-reads the exchange clock at this cadence. */
export const SESSION_RECHECK_MS = 30_000;

/**
 * Exchange clock for a chart market: the holiday-aware IST session for India,
 * the regular-session ET clock for the USA.
 */
export function isExchangeOpen(market: ChartMarket, now: Date = new Date()): boolean {
  return market === "usa" ? isUsMarketOpen(now) : isMarketOpenNow(now);
}

/** Whether the page is visible; a hidden tab keeps no live stream alive. */
export function documentVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden" && !document.hidden;
}

/**
 * First row per normalised symbol for one snapshot rows array.
 *
 * The hub's rows arrays are immutable per snapshot (`mergeSnapshotDelta` and
 * `snapshotFromFullFrame` build a fresh array; `rows()` is a memo over a plain
 * signal, never a mutated Solid store), so the array itself is a safe cache
 * key: entries die with the snapshot. Sharing the index across every chart
 * instance on the same universe turns each quote lookup from an O(rows) scan
 * into O(1), and keeps unrelated invalidations (asOf / updateMode) scan-free.
 */
const rowIndexByRows = new WeakMap<readonly MarketRow[], Map<string, MarketRow>>();

function rowIndex(rows: readonly MarketRow[]): Map<string, MarketRow> {
  let index = rowIndexByRows.get(rows);
  if (!index) {
    index = new Map();
    for (const row of rows) {
      const key = normalizeSymbol(row.symbol);
      // First match wins, exactly like `Array.prototype.find`.
      if (!index.has(key)) index.set(key, row);
    }
    rowIndexByRows.set(rows, index);
  }
  return index;
}

/**
 * Vendor-delay wording for a market snapshot. `update_mode` is the feed's own
 * mode (`delayed_streaming_900`, `streaming`, …); a delayed mode yields its
 * advertised delay, anything else stays a plain "TV delayed" because the
 * snapshot is a scan even when the underlying feed streams. Never "live".
 */
export function quoteDelayLabel(updateMode?: string | null): string {
  const mode = typeof updateMode === "string" ? updateMode.toLowerCase() : "";
  const match = /delayed[^0-9]*(\d+)/.exec(mode);
  const seconds = match ? Number(match[1]) : Number.NaN;
  if (Number.isFinite(seconds) && seconds > 0) {
    if (seconds < 60) return `TV ${Math.round(seconds)}s delayed`;
    if (seconds < 3600) return `TV ${Math.round(seconds / 60)}m delayed`;
    return `TV ${Math.round(seconds / 3600)}h delayed`;
  }
  return "TV delayed";
}

/**
 * Subscribe to the shared market-snapshot hub for one symbol and expose its
 * latest LTP/day change reactively.
 *
 * The hub (not this hook) owns the SSE connection and the snapshot poll:
 * `streamOnly` borrows the stream lifetime without starting a second poll, so
 * a chart page costs no extra market request while a data consumer (the
 * breadth pill, spotlight, market panel) already drives the same universe
 * entry. While the session is closed, the tab hidden, or a replay frame is
 * open the entry is released entirely.
 */
export function useChartLiveCandle(
  options: UseChartLiveCandleOptions,
): UseChartLiveCandleResult {
  const market = () => options.market?.() ?? "india";

  const [visible, setVisible] = createSignal(documentVisible());
  if (typeof document !== "undefined") {
    const onVisibilityChange = () => setVisible(documentVisible());
    document.addEventListener("visibilitychange", onVisibilityChange);
    onCleanup(() => document.removeEventListener("visibilitychange", onVisibilityChange));
  }

  // A plain clock read is not reactive; re-run the gate at a coarse cadence so
  // a session that opens/closes while the chart is mounted flips it. Hosts
  // that already hold live backend session state pass `marketOpen` instead -
  // a fetch-time payload flag is a snapshot and must not be used as the gate
  // (it would keep a pre-open chart dead all session, or a post-close one
  // subscribed).
  const [clockTick, setClockTick] = createSignal(0);
  if (!options.marketOpen) {
    const timer = setInterval(() => setClockTick((n) => n + 1), SESSION_RECHECK_MS);
    onCleanup(() => clearInterval(timer));
  }
  const marketOpen = () => {
    clockTick();
    const override = options.marketOpen;
    if (override) return override();
    return isExchangeOpen(market());
  };
  const replay = () => options.replay?.() ?? false;

  // The snapshot universe is the NSE scan (and the USA scan), so a BSE-listed
  // symbol can never appear in its rows. That is a feed-coverage fact, not a
  // session one: it stays true after the close and must be said, not hidden
  // behind an empty quote that looks like a frozen chart.
  const noLiveFeed = () =>
    market() === "india" && (options.exchange?.() ?? null) === "BSE";

  const active = createMemo(
    () =>
      !noLiveFeed() &&
      Boolean(normalizeSymbol(options.symbol())) &&
      !replay() &&
      marketOpen() &&
      visible(),
  );

  // One hub ref while active; `onCleanup` releases it on every gate flip and on
  // unmount, so a closed market or hidden tab keeps no stream alive for us.
  const [entry, setEntry] = createSignal<MarketSnapshotEntry | null>(null);
  createEffect(() => {
    if (!active()) return;
    const universe =
      options.universe?.() ?? (market() === "usa" ? ("us" as const) : ("all_equity" as const));
    const acquired = acquireMarketSnapshot(universe, { streamOnly: true });
    setEntry(acquired);
    onCleanup(() => {
      setEntry(null);
      releaseMarketSnapshot(acquired);
    });
  });

  const quote = createMemo<ChartLiveQuote | null>(() => {
    const current = entry();
    if (!current || !active()) return null;
    const target = normalizeSymbol(options.symbol());
    const row = rowIndex(current.hook.rows()).get(target);
    const ltp = row?.close;
    if (typeof ltp !== "number" || !Number.isFinite(ltp) || ltp <= 0) return null;
    return {
      symbol: target,
      ltp,
      changePct:
        typeof row?.change === "number" && Number.isFinite(row.change) ? row.change : null,
      asOf: current.hook.asOf() ?? current.hook.snapshot()?.asOf ?? null,
      delayLabel: quoteDelayLabel(current.hook.updateMode()),
    };
  });

  return { quote, active, noLiveFeed };
}

/** Exchange bucket a candle instant belongs to, as a comparable string. */
function bucketKey(ms: number, minutes: number, timeZone: string): string | null {
  const iso = new Date(ms).toISOString();
  if (minutes >= 43_200) {
    // Monthly bars: calendar month in the market zone.
    const key = sessionDateKey(iso, timeZone);
    return key ? key.slice(0, 7) : null;
  }
  if (minutes >= 10_080) {
    // Weekly bars: Monday-anchored calendar week.
    const key = sessionDateKey(iso, timeZone);
    return key ? mondayOf(key) : null;
  }
  if (minutes >= 1_440) {
    // Daily bars: the session date, not an epoch-day (an IST session starts
    // on the previous UTC day).
    return sessionDateKey(iso, timeZone);
  }
  return String(Math.floor(ms / (minutes * 60_000)));
}

/** Monday (`YYYY-MM-DD`) of the calendar week holding `dateKey`. */
function mondayOf(dateKey: string): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  const stamp = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(stamp)) return dateKey;
  const weekday = new Date(stamp).getUTCDay(); // 0 = Sunday
  return new Date(stamp - ((weekday + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Epoch milliseconds for one candle stamp.
 *
 * `toEpochMs` covers ISO strings and numeric epochs, but a *stringified*
 * epoch (some feed serializers stringify seconds, others milliseconds) is not
 * a date and parses to NaN. Left unparsed it would freeze the roll forever:
 * the bar would be patched in place and never append again. Numeric strings
 * are therefore read as epochs - seconds below 1e12, milliseconds above.
 */
function candleEpochMs(timestamp: string, timeZone: string): number {
  const ms = toEpochMs(timestamp, timeZone);
  if (Number.isFinite(ms)) return ms;
  const text = typeof timestamp === "string" ? timestamp.trim() : "";
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return NaN;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return NaN;
  return value < 1e12 ? value * 1000 : value;
}

/**
 * Start of the bar holding `nowMs` on the series' own intraday grid. The last
 * candle anchors the grid (a 09:15-stamped 1h series rolls at 10:15, not at the
 * epoch hour); an unparseable stamp falls back to the epoch grid. Shared by
 * the roll decision and the append timestamp so they can never disagree.
 */
function intradayBucketStart(lastMs: number, nowMs: number, duration: number): number {
  const anchor = Number.isFinite(lastMs) ? lastMs : nowMs - (nowMs % duration);
  return anchor + Math.floor((nowMs - anchor) / duration) * duration;
}

/** Whether the last candle's bucket has rolled over by `nowMs`. */
export function candleBucketRolled(
  lastTimestamp: string,
  timeframe: string,
  timeZone: string,
  nowMs: number = Date.now(),
): boolean {
  const lastMs = candleEpochMs(lastTimestamp, timeZone);
  const minutes = lookbackMinutesForTimeframe(timeframe);
  if (minutes != null && minutes < 1_440) {
    if (!Number.isFinite(lastMs)) return false; // unknown stamp: patch in place, never append blindly
    // Intraday: compare against the bucket holding the wall clock. Anchoring
    // on min(last, now) keeps a candle stamped ahead of the clock (server /
    // browser skew) from pinning the decision to its future timestamp.
    const duration = minutes * 60_000;
    const start = intradayBucketStart(Math.min(lastMs, nowMs), nowMs, duration);
    return start > lastMs;
  }
  if (!Number.isFinite(lastMs)) return false; // unknown stamp: patch in place, never append blindly
  if (minutes == null) return nowMs - lastMs >= 60_000;
  const last = bucketKey(lastMs, minutes, timeZone);
  const now = bucketKey(nowMs, minutes, timeZone);
  return last != null && now != null && last !== now;
}

/**
 * Timestamp for a candle appended after a rollover. Intraday stays on the
 * existing series' grid; daily/weekly/monthly use the current calendar bucket
 * in the market zone (date-only, which the chart time helpers pin to that zone).
 */
export function liveBucketTimestamp(
  lastTimestamp: string,
  timeframe: string,
  timeZone: string,
  nowMs: number = Date.now(),
): string {
  const minutes = lookbackMinutesForTimeframe(timeframe);
  if (minutes != null && minutes >= 1_440) {
    const key = sessionDateKey(new Date(nowMs).toISOString(), timeZone);
    if (!key) return new Date(nowMs).toISOString();
    if (minutes >= 43_200) return `${key.slice(0, 7)}-01`;
    if (minutes >= 10_080) return mondayOf(key);
    return key;
  }
  const duration = (minutes ?? 1) * 60_000;
  const lastMs = candleEpochMs(lastTimestamp, timeZone);
  const start = intradayBucketStart(lastMs, nowMs, duration);
  return new Date(start).toISOString();
}

/**
 * Patch the last candle with a live LTP, or append a fresh one when its
 * bucket has rolled over. High/low never shrink: an in-bucket tick keeps the
 * running extremes and only moves the close. The previous array is returned
 * unchanged when nothing moved, so the chart's data signature stays stable.
 */
export function applyLiveCandle(
  candles: readonly ChartCandle[],
  ltp: number,
  timeframe: string,
  timeZone: string,
  nowMs: number = Date.now(),
): ChartCandle[] {
  const list = candles as ChartCandle[];
  if (list.length === 0) return list;
  if (typeof ltp !== "number" || !Number.isFinite(ltp) || ltp <= 0) return list;
  const last = list[list.length - 1]!;

  if (candleBucketRolled(last.t, timeframe, timeZone, nowMs)) {
    const t = liveBucketTimestamp(last.t, timeframe, timeZone, nowMs);
    if (t === last.t) return list; // same stamp: patching is safer than a duplicate bar
    // Same instant written with another offset/format is still a duplicate.
    const lastMs = candleEpochMs(last.t, timeZone);
    if (Number.isFinite(lastMs) && candleEpochMs(t, timeZone) === lastMs) return list;
    return [...list, { t, o: ltp, h: ltp, l: ltp, c: ltp, v: 0 }];
  }

  const high = Math.max(last.h, ltp);
  const low = Math.min(last.l, ltp);
  if (last.c === ltp && last.h === high && last.l === low) return list;
  return [...list.slice(0, -1), { ...last, c: ltp, h: high, l: low }];
}

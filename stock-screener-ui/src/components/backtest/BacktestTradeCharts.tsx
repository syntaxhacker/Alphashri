// BacktestTradeCharts — "per trade" view: each trade gets its own row/chart with
// only that trade's markers + its strategy reference lines, auto-zoomed to the
// trade window. Reuses the NT TradingViewChart (lightweight-charts).
import { createEffect, createMemo, createSignal, For, Show, onCleanup } from "solid-js";
import * as palette from "@/ui/palette";
import { Badge, Select, Text, Card, Stack } from "@/ui";
import { computeVirtualWindow } from "../common/table/windowing";
import { FOCUS_RING_INSET } from "@/ui/selection";
import { chartTimeframeLabel, chartTfOptions } from "../../config/backtestTimeframes";
import { TradingViewChart } from "../chart/TradingViewChart";
import { formatTradePrice } from "@/utils/chart/tradeAnnotations";
import type { MarkLineData } from "../../utils/chart/types";
import type {
  SymbolChartData,
  ChartTrade,
  PatternOverlayTrade,
  PatternOverlayGeometry,
} from "../../types/backtest";
import type { ReplayTrade } from "../../types/replay";
import {
  PIVOT_OR_HIGH,
  PIVOT_OR_LOW,
  PIVOT_PP,
  PIVOT_R1,
  PIVOT_S1,
  PIVOT_52W_HIGH,
} from "../../config/colors";
import { candlePriceSpan, dedupeNearLevels, RSI_STRATEGIES } from "./BacktestChart";
import { mapTrades } from "./chartTrades";
import { DEFAULT_TRADE_FILTERS, canonicalSide, filterTrades, type TradeFilters } from "./tradeFilters";
import { tradePatternLabel } from "./tradePattern";
import {
  buildPatternChartLines,
  istDateKey,
  overlayTimestampSeconds,
  patternOverlayDateRange,
  type PatternChartLine,
} from "./patternOverlays";
import {
  isEmaStrategy,
  perTradeEmas,
  tradeDisplayMetrics,
  type PerTradeEmaLine,
  type TradeMetricInput,
} from "./perTradeIndicators";
// Times are naive IST strings; parse them explicitly as +05:30 so the browser's
// local timezone never shifts them.
const toSec = (s: string | undefined): number => {
  if (!s) return NaN;
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  const hasTz = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso);
  return Math.floor(new Date(hasTz ? iso : `${iso}+05:30`).getTime() / 1000);
};

// One ₹ format for every money figure in this view (row P&L + header net), so
// the header and rows never disagree on sign or grouping.
const inr0 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const fmtSignedInr0 = (v: number): string => {
  const sign = v < 0 ? "-" : v > 0 ? "+" : "";
  return `${sign}₹${inr0.format(Math.abs(v))}`;
};
const fmtSignedNum = (v: number, minDecimals: number, maxDecimals: number): string => {
  const sign = v < 0 ? "-" : v > 0 ? "+" : "";
  return `${sign}${Math.abs(v).toLocaleString("en-IN", {
    minimumFractionDigits: minDecimals,
    maximumFractionDigits: maxDecimals,
  })}`;
};

type BackendSLTPTrade = ReplayTrade &
  TradeMetricInput & { sl_price?: number | null; tp_price?: number | null };
type BackendSLTPEntry = ChartTrade["trade"] &
  TradeMetricInput & { sl_price?: number | null; tp_price?: number | null };

// Backend chart_data backfills the session's opening range (or_high/or_low) on
// every trade regardless of strategy, so OR-H/OR-L must be gated to ORB.
// Pivots (PP/R*/S*) come from sr_breakout records and 52W from the 52W
// strategies; show each family only where its strategy uses those levels.
// Case-insensitive: DB variations use uppercase strategy_type ("ORB"), while
// backtest runs use lowercase ids ("orb").
const ORB_STRATEGIES = new Set(["orb"]);
const SR_STRATEGIES = new Set(["sr_breakout"]);
const WEEK52_STRATEGIES = new Set(["52w_chaser", "52w_target", "blind_52w"]);

/** Strategy reference lines for a single trade (backend SL/TP + strategy-owned
 *  OR/pivots/52W). Entry and exit are plotted as trade markers (arrow / exit
 *  dot), never as horizontal price lines — those duplicated the markers and
 *  cluttered the per-trade chart. */
function tradeLevels(
  entry: ChartTrade | undefined,
  trade: ReplayTrade,
  strategyType?: string,
): MarkLineData[] {
  const out: MarkLineData[] = [];
  const seen = new Set<string>();
  const push = (
    v: number | null | undefined,
    color: string,
    label: string,
    includeInScale = true,
  ) => {
    if (v == null || !Number.isFinite(v) || v <= 0) return;
    const key = `${label}:${v}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      yAxis: v,
      lineStyle: { color, type: "solid", width: 1 },
      label: { position: "insideEndTop", formatter: `${label} ${formatTradePrice(v)}` },
      includeInScale,
    });
  };

  const sl = (entry?.trade as BackendSLTPEntry | undefined)?.sl_price ?? (trade as BackendSLTPTrade).sl_price;
  const tp = (entry?.trade as BackendSLTPEntry | undefined)?.tp_price ?? (trade as BackendSLTPTrade).tp_price;
  push(sl, palette.NEGATIVE, "SL");
  push(tp, palette.POSITIVE, "TP");

  const t = entry?.trade;
  const sid = (strategyType ?? "").toLowerCase();
  if (t) {
    if (ORB_STRATEGIES.has(sid)) {
      push(t.or_high, PIVOT_OR_HIGH, "OR-H");
      push(t.or_low, PIVOT_OR_LOW, "OR-L");
    }
    if (SR_STRATEGIES.has(sid)) {
      push(t.pp, PIVOT_PP, "PP");
      push(t.r1, PIVOT_R1, "R1");
      push(t.s1, PIVOT_S1, "S1");
      push(t.r2, PIVOT_R1, "R2");
      push(t.s2, PIVOT_S1, "S2");
    }
    if (WEEK52_STRATEGIES.has(sid)) {
      // 52W is a far reference wall: draw it, but keep it out of the price scale
      // (the chart shows an edge badge instead of pinning its label to the pane).
      push(t["52w_high"], PIVOT_52W_HIGH, "52W", false);
    }
  }
  return out;
}

function findIdx(secs: number[], sec: number): number {
  if (!Number.isFinite(sec) || secs.length === 0) return -1;
  let lo = 0, hi = secs.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (secs[mid] <= sec) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return ans;
}

const TRADE_WINDOW_PAD = 90;
// On daily+ bars 90 bars is ~4.5 months of irrelevant candles around a typical
// same-day trade; keep a tight ~3-week context so the trade sits clearly in view.
export const DAILY_TRADE_WINDOW_PAD = 15;

// One shared IntersectionObserver for the whole per-trade list (instead of one
// per row) — keeps observer count at 1 even for very large trade counts.
const rowVisibility = new WeakMap<Element, (visible: boolean) => void>();
let sharedObserver: IntersectionObserver | null = null;
function observeRow(el: Element, cb: (visible: boolean) => void): () => void {
  if (typeof IntersectionObserver === "undefined") {
    cb(true);
    return () => {};
  }
  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) rowVisibility.get(e.target)?.(e.isIntersecting);
      },
      { root: null, rootMargin: "400px 0px", threshold: 0 },
    );
  }
  rowVisibility.set(el, cb);
  sharedObserver.observe(el);
  return () => {
    rowVisibility.delete(el);
    sharedObserver?.unobserve(el);
  };
}

const EMPTY_LEVELS: MarkLineData[] = [];
const EMPTY_PATTERN_LINES: PatternChartLine[] = [];

type Bar = { time: string; open: number; high: number; low: number; close: number; volume: number };
type TradeWindow = {
  bars: Bar[];
  rsiData?: { period: number; data: (number | null)[] };
  emaData?: PerTradeEmaLine[];
};

const patternStampDate = (value: string | null | undefined): string | null =>
  istDateKey(overlayTimestampSeconds(value));

const patternKey = (p: PatternOverlayGeometry): string => {
  const first = p.trendlines?.[0]?.[0];
  return [
    p.pattern_id ?? "",
    p.start_date ?? "",
    p.end_date ?? "",
    first?.t ?? "",
    first?.price ?? "",
  ].join("|");
};

function patternDateStamps(pattern: PatternOverlayGeometry): string[] {
  const out: string[] = [];
  const add = (value: string | null | undefined) => {
    const key = value?.slice(0, 10);
    if (key && /^\d{4}-\d{2}-\d{2}$/.test(key)) out.push(key);
  };
  add(pattern.start_date);
  add(pattern.end_date);
  for (const line of pattern.trendlines ?? []) {
    for (const point of line) add(patternStampDate(point?.t));
  }
  for (const pivot of pattern.pivots ?? []) add(patternStampDate(pivot?.t));
  return out;
}

/** A trade-less detected pattern belongs only on cards whose candle window
 *  overlaps its date span; patterns with no dates pass through defensively. */
function patternOverlapsWindow(pattern: PatternOverlayGeometry, windowBars: Bar[]): boolean {
  if (windowBars.length === 0) return true;
  const stamps = patternDateStamps(pattern);
  if (stamps.length === 0) return true;
  let min = stamps[0]!;
  let max = stamps[0]!;
  for (const s of stamps) {
    if (s < min) min = s;
    if (s > max) max = s;
  }
  const start = (windowBars[0].time || "").slice(0, 10);
  const end = (windowBars[windowBars.length - 1].time || "").slice(0, 10);
  if (!start || !end) return true;
  return min <= end && max >= start;
}

// A card is a 340px chart plus its header; the same figure the row already
// declares as contain-intrinsic-size, so spacer maths and the rendered row agree.
export const TRADE_CHART_ROW_HEIGHT = 371;
// Mounted-row budget for the scroll window (the viewport itself may mount more
// when it is taller than the budget — computeVirtualWindow treats it as a floor).
export const TRADE_CHART_ROW_WINDOW = 12;
// Chart instances are the expensive part of a row: keep at most this many
// mounted, evicting the least recently requested row first.
export const TRADE_CHART_MAX_MOUNTED = 8;

export interface TradeChartBudget {
  request: (id: number) => void;
  release: (id: number) => void;
  isGranted: (id: number) => boolean;
}

/** Bounded LRU of rows allowed to mount a chart. Rows ask on entering view and
 *  release on leaving, so only the most recent `max` keep their chart. */
export function createTradeChartBudget(max: number): TradeChartBudget {
  const [order, setOrder] = createSignal<number[]>([]);
  const granted = createMemo(() => {
    const ids = order();
    return new Set(ids.slice(Math.max(0, ids.length - max)));
  });
  return {
    request: (id) =>
      setOrder((prev) =>
        prev[prev.length - 1] === id ? prev : [...prev.filter((x) => x !== id), id],
      ),
    release: (id) => setOrder((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : prev)),
    isGranted: (id) => granted().has(id),
  };
}

export type TradeWindowFor = (bars: Bar[], key: string, compute: () => TradeWindow) => TradeWindow;

/** One window cache per bars array. Every row shares the same bars reference,
 *  so an identical (trade, overlay, pad) key reuses the slice instead of
 *  re-running findIdx + slice per row; a new bars array invalidates it. */
export function createTradeWindowCache(): TradeWindowFor {
  let cachedBars: Bar[] | null = null;
  const cache = new Map<string, TradeWindow>();
  return (bars, key, compute) => {
    if (bars !== cachedBars) {
      cache.clear();
      cachedBars = bars;
    }
    const hit = cache.get(key);
    if (hit) return hit;
    const value = compute();
    cache.set(key, value);
    return value;
  };
}

function TradeChartRow(props: {
  bars: Bar[];
  /** One date string per bar, memoised once per bars array by the parent. */
  barDates: string[];
  barSecs: number[];
  trade: ReplayTrade;
  entry: ChartTrade | undefined;
  overlay?: PatternOverlayTrade | null;
  /** Trade-less chart-detected patterns; gated per row by date overlap. */
  detectedPatterns?: PatternOverlayGeometry[];
  strategyType?: string;
  index: number;
  number: number;
  daily: boolean;
  symbol: string;
  rsi?: { period: number; data: (number | null)[] };
  /** EMA toggle + line gate derived from chart visuals or canonical EMA family. */
  emaEnabled: boolean;
  /** Full-history EMA overlays for the strategy; sliced to the row's window below. */
  emaLines: PerTradeEmaLine[];
  chartBudget: TradeChartBudget;
  tradeWindowFor: TradeWindowFor;
}) {
  let containerRef: HTMLDivElement | undefined;
  const [inView, setInView] = createSignal(false);
  const [showEma, setShowEma] = createSignal(true);
  const [showPattern, setShowPattern] = createSignal(true);

  const fmt = (s: string | undefined) => {
    const ts = toSec(s);
    if (!Number.isFinite(ts)) return "—";
    return new Date(ts * 1000).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      ...(props.daily
        ? { day: "2-digit", month: "short", year: "numeric" }
        : { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }),
    });
  };

  // Mount the (heavy) lightweight-charts instance only while the row is near the
  // viewport, so a 100+ trade list never creates all charts at once.
  createEffect(() => {
    if (!containerRef) return;
    const el = containerRef;
    const unobserve = observeRow(el, setInView);
    onCleanup(unobserve);
  });

  // ...and only while the row holds a slot in the bounded chart budget. The
  // observer gate stays: a row outside the viewport never asks for a slot.
  const chartGranted = createMemo(() => inView() && props.chartBudget.isGranted(props.number));
  createEffect(() => {
    if (!inView()) return;
    const id = props.number;
    props.chartBudget.request(id);
    onCleanup(() => props.chartBudget.release(id));
  });

  // Only feed the chart the trade's own window (± padding). Rendering ~200 bars
  // instead of the full multi-thousand-bar series keeps render + symbol switch fast.
  // Windows are cached per bars array + trade inputs, so a row reusing the same
  // trade across chartData updates does not re-slice the shared series.
  const tradeWindow = createMemo(() => {
    const bars = props.bars;
    const barSecs = props.barSecs;
    const trade = props.trade;
    // Gate here so both slice paths (empty-bars passthrough and window slice)
    // agree: non-RSI strategies pass no rsiData to the chart at all.
    const rsi = RSI_STRATEGIES.has((props.strategyType ?? "").toLowerCase()) ? props.rsi : undefined;
    const range = patternOverlayDateRange(props.overlay);
    const key = [
      trade.id,
      trade.entry_time ?? "",
      trade.exit_time ?? "",
      range?.start ?? "",
      range?.end ?? "",
      props.daily ? "D" : "I",
      rsi?.period ?? "",
      props.emaLines.map((line) => `${line.label}:${line.data.length}`).join(","),
    ].join("|");
    return props.tradeWindowFor(bars, key, () => {
      if (barSecs.length === 0) return { bars, rsiData: rsi, emaData: props.emaLines };
      const total = barSecs.length;
      const entryIdxRaw = findIdx(barSecs, toSec(trade.entry_time));
      const entryIdx = entryIdxRaw < 0 ? 0 : entryIdxRaw;
      const exitIdx = findIdx(barSecs, toSec(trade.exit_time));
      const pad = props.daily ? DAILY_TRADE_WINDOW_PAD : TRADE_WINDOW_PAD;
      let start = Math.max(0, entryIdx - pad);
      // Missing/unparseable exit: centre the window on the entry bar instead of
      // collapsing it to [entry - pad, pad].
      let end = Math.min(total - 1, (exitIdx < 0 ? entryIdx : exitIdx) + pad);
      // A stale/out-of-order exit can put end before start; never slice backwards.
      if (end < start) start = end;
      // Include the complete detected pattern (its start may sit well before the
      // entry bar) so the boundary trendlines are fully visible, not cut off.
      if (range) {
        const dates = props.barDates;
        let patternStartIdx = -1;
        for (let i = 0; i < total; i++) {
          if (dates[i]! >= range.start) {
            patternStartIdx = i;
            break;
          }
        }
        let patternEndIdx = -1;
        for (let i = total - 1; i >= 0; i--) {
          if (dates[i]! <= range.end) {
            patternEndIdx = i;
            break;
          }
        }
        if (patternStartIdx >= 0 && patternEndIdx >= 0) {
          start = Math.min(start, Math.max(0, patternStartIdx - 3));
          end = Math.max(end, Math.min(total - 1, patternEndIdx + 3));
        }
      }
      return {
        bars: bars.slice(start, end + 1),
        rsiData: rsi ? { period: rsi.period, data: rsi.data.slice(start, end + 1) } : undefined,
        // EMA is computed on the full symbol history (session warm-up + resets)
        // before clipping, so the visible curves match the all-trades chart.
        emaData: props.emaLines.map((line) => ({
          ...line,
          data: line.data.slice(start, end + 1),
        })),
      };
    });
  });

  // Level lines are only needed for rows that are actually on screen. Dedupe
  // against the visible price span so two labels at (nearly) the same price
  // (e.g. OR-L and SL) do not stack on the axis.
  const levels = createMemo(() =>
    chartGranted()
      ? dedupeNearLevels(
          tradeLevels(props.entry, props.trade, props.strategyType),
          candlePriceSpan(tradeWindow().bars),
        )
      : EMPTY_LEVELS,
  );
  // Trade-linked patterns keep their window expansion above; detected bundles
  // have no trade id, so gate each hit to cards whose visible window overlaps.
  const rowPatterns = createMemo(() => {
    const linked = props.overlay?.patterns ?? [];
    const seen = new Set(linked.map(patternKey));
    const bars = tradeWindow().bars;
    const out = [...linked];
    for (const p of props.detectedPatterns ?? []) {
      const key = patternKey(p);
      if (seen.has(key) || !patternOverlapsWindow(p, bars)) continue;
      seen.add(key);
      out.push(p);
    }
    return out;
  });
  const patternLines = createMemo(() =>
    chartGranted()
      ? buildPatternChartLines(rowPatterns(), tradeWindow().bars)
      : EMPTY_PATTERN_LINES,
  );
  const hasPatternGeometry = createMemo(() =>
    rowPatterns().some((p) => (p.trendlines?.length ?? 0) > 0),
  );
  // Distinct labels keep EMA curves (EMA 9 / EMA 21) separate from pattern
  // trendlines (pattern:*) in TradingViewChart's line-overlay slot.
  const indicatorLines = createMemo(() => [
    ...(showEma() && props.emaEnabled ? tradeWindow().emaData ?? [] : []),
    ...(showPattern() ? patternLines() : []),
  ]);

  const pnlTone = (): "success" | "error" => (props.trade.pnl >= 0 ? "success" : "error");
  const metrics = createMemo(() => {
    const t = props.entry?.trade as BackendSLTPEntry | undefined;
    const r = props.trade as BackendSLTPTrade;
    return tradeDisplayMetrics({
      symbol: props.symbol,
      entry_price: r.entry_price,
      exit_price: r.exit_price,
      quantity: t?.quantity ?? r.quantity,
      lots: t?.lots ?? r.lots,
      capital: t?.capital ?? r.capital,
      price_points: t?.price_points ?? r.price_points,
      ticks: t?.ticks ?? r.ticks,
      instrument_kind: t?.instrument_kind ?? r.instrument_kind,
    });
  });
  const patternText = () => tradePatternLabel(props.entry?.trade as Parameters<typeof tradePatternLabel>[0]);

  return (
    <Card
      data-trade-number={props.number}
      bg={palette.NT_BG}
      className="flex-shrink-0 overflow-hidden rounded-fin border border-fin-border"
      style={{
        // Perf hint: skip off-screen rows until they scroll near the viewport.
        "content-visibility": "auto",
        "contain-intrinsic-size": `auto ${TRADE_CHART_ROW_HEIGHT}px`,
      }}
    >
      <Stack
        direction="row"
        align="center"
        spacing={1}
        className="border-b border-fin-border px-0 py-1"
      >
        <Badge size="sm" style={{ "background-color": palette.SURFACE_ALT, color: palette.TEXT }}>
          {`#${props.number}`}
        </Badge>
        <Badge
          size="sm"
          data-testid={`trade-symbol-${props.index}`}
          style={{ "font-weight": 700, "background-color": palette.PRIMARY, color: palette.NT_BG }}
        >
          {props.symbol}
        </Badge>
        <Badge
          size="sm"
          style={{ "font-weight": 700 }}
          color={canonicalSide(props.trade.side) === "SHORT" ? "negative" : "positive"}
          variant="filled"
        >
          {canonicalSide(props.trade.side)}
        </Badge>
        <Show when={patternText()}>
          <Badge
            data-testid={`trade-pattern-badge-${props.index}`}
            title={patternText()}
            size="sm"
            variant="outline"
            color="secondary"
            className="max-w-[190px] truncate"
            style={{ "text-transform": "none" }}
          >
            {patternText()}
          </Badge>
        </Show>
        <Text size="xs" c="dimmed" style={{ "white-space": "nowrap" }}>
          {fmt(props.trade.entry_time)} → {fmt(props.trade.exit_time)}
        </Text>
        <span
          data-testid={`trade-fills-${props.index}`}
          className="hidden xl:inline-flex items-center gap-1 font-mono text-ui-micro"
          style={{ "white-space": "nowrap", "font-variant-numeric": "tabular-nums" }}
        >
          <span style={{ color: palette.TEXT_MUTED }}>Entry</span>
          <span style={{ color: palette.TEXT, "font-weight": 700 }}>
            {formatTradePrice(props.trade.entry_price)}
          </span>
          <span style={{ color: palette.BORDER_COLOR }}>→</span>
          <span style={{ color: palette.TEXT_MUTED }}>Exit</span>
          <span style={{ color: palette.TEXT, "font-weight": 700 }}>
            {formatTradePrice(props.trade.exit_price)}
          </span>
          <Show when={metrics().sizeValue != null}>
            <span data-testid={`trade-size-${props.index}`} style={{ "white-space": "nowrap" }}>
              <span style={{ color: palette.TEXT_MUTED }}> · {metrics().sizeLabel} </span>
              <span style={{ color: palette.TEXT, "font-weight": 700 }}>
                {inr0.format(metrics().sizeValue!)}
              </span>
            </span>
          </Show>
          <Show when={metrics().capital != null}>
            <span data-testid={`trade-capital-${props.index}`} style={{ "white-space": "nowrap" }}>
              <span style={{ color: palette.TEXT_MUTED }}> · Capital </span>
              <span style={{ color: palette.TEXT, "font-weight": 700 }}>
                ₹{inr0.format(metrics().capital!)}
              </span>
            </span>
          </Show>
          <Show when={metrics().isIndex && metrics().points != null}>
            <span data-testid={`trade-points-${props.index}`} style={{ "white-space": "nowrap" }}>
              <span style={{ color: palette.TEXT_MUTED }}> · </span>
              <span
                style={{
                  color: metrics().points! >= 0 ? palette.POSITIVE : palette.NEGATIVE,
                  "font-weight": 700,
                }}
              >
                {fmtSignedNum(metrics().points!, 2, 2)} pts
              </span>
              <Show when={metrics().ticks != null}>
                <span style={{ color: palette.TEXT_MUTED }}> / </span>
                <span
                  style={{
                    color: metrics().points! >= 0 ? palette.POSITIVE : palette.NEGATIVE,
                    "font-weight": 700,
                  }}
                >
                  {fmtSignedNum(metrics().ticks!, 0, 1)} ticks
                </span>
              </Show>
            </span>
          </Show>
        </span>
        <div class="flex-1" />
        <Show when={props.emaEnabled}>
          <button
            type="button"
            data-testid="trade-indicator-toggle-ema"
            aria-pressed={showEma() ? "true" : "false"}
            onClick={() => setShowEma((v) => !v)}
            className={`inline-flex flex-none items-center rounded-[4px] border px-1.5 py-0.5 font-mono text-ui-micro leading-none ${FOCUS_RING_INSET}`}
            style={{
              color: showEma() ? palette.TEXT : palette.TEXT_MUTED,
              "background-color": showEma() ? palette.SURFACE_ALT : "transparent",
              "border-color": showEma() ? palette.BORDER_CONTROL : palette.BORDER_SUBTLE,
            }}
          >
            EMA
          </button>
        </Show>
        <Show when={hasPatternGeometry()}>
          <button
            type="button"
            data-testid="trade-indicator-toggle-pattern"
            aria-pressed={showPattern() ? "true" : "false"}
            onClick={() => setShowPattern((v) => !v)}
            className={`inline-flex flex-none items-center rounded-[4px] border px-1.5 py-0.5 font-mono text-ui-micro leading-none ${FOCUS_RING_INSET}`}
            style={{
              color: showPattern() ? palette.TEXT : palette.TEXT_MUTED,
              "background-color": showPattern() ? palette.SURFACE_ALT : "transparent",
              "border-color": showPattern() ? palette.BORDER_CONTROL : palette.BORDER_SUBTLE,
            }}
          >
            Pattern
          </button>
        </Show>
        <Text size="xs" c="dimmed">{props.trade.exit_reason}</Text>
        <Text size="xs" fw={700} c={pnlTone()} className="font-mono tabular-nums">
          {fmtSignedInr0(props.trade.pnl ?? 0)}
        </Text>
      </Stack>
      <div ref={(el) => { containerRef = el; }} class="h-[340px] min-h-[340px] flex-shrink-0 flex">
        <Show
          when={chartGranted()}
          fallback={<div class="flex-1" style={{ "background-color": palette.NT_BG }} />}
        >
          <TradingViewChart
            theme="nt"
            chartLabel={`Trade #${props.number} price chart for ${props.symbol}`}
            entryLabels
            executionLabels
            hideLastPriceLine
            candles={tradeWindow().bars}
            rsiData={tradeWindow().rsiData}
            trades={[props.trade]}
            showAllTrades
            fitMarkLines
            markLines={levels()}
            emaData={indicatorLines()}
          />
        </Show>
      </div>
    </Card>
  );
}

export function BacktestTradeCharts(props: {
  chartData: SymbolChartData | null | undefined;
  params?: Record<string, unknown>;
  strategyType?: string;
  filters?: TradeFilters;
  symbols?: string[];
  selectedSymbol?: string;
  onSymbolSelect?: (symbol: string) => void;
  selectedTf?: string | null;
  onTfChange?: (tf: string | null) => void;
}) {
  const bars = createMemo(() =>
    (props.chartData?.candles ?? []).map((c) => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume ?? 0,
    })),
  );
  const barSecs = createMemo(() => bars().map((b) => toSec(b.time)));
  const barSeconds = () => (barSecs().length > 1 ? Math.round((barSecs()[barSecs().length - 1] - barSecs()[0]) / (barSecs().length - 1)) : 60);
  const daily = () => barSeconds() >= 86400;
  const allTrades = createMemo(() => (props.chartData ? mapTrades(props.chartData) : []));
  const active = () => props.filters ?? DEFAULT_TRADE_FILTERS;
  const trades = createMemo(() => filterTrades(allTrades(), active()));
  const entryByTrade = createMemo(() => {
    const m = new Map<number, ChartTrade>();
    for (const t of props.chartData?.trades ?? []) if (t.type === "entry") m.set(t.trade_id, t);
    return m;
  });
  const overlayByTrade = createMemo(() => {
    const m = new Map<number, PatternOverlayTrade>();
    for (const o of props.chartData?.pattern_overlays ?? []) {
      if (o.trade_id != null) m.set(o.trade_id, o);
    }
    return m;
  });
  const detectedPatterns = createMemo(() => {
    const out: PatternOverlayGeometry[] = [];
    for (const o of props.chartData?.pattern_overlays ?? []) {
      // chart_data.py emits chart-detected hits in a trade-less bundle
      // (trade_id: null, pattern_id: null) alongside trade-linked bundles.
      const tradeId = (o as { trade_id?: number | null }).trade_id;
      if (tradeId == null || o.pattern_id == null) out.push(...(o.patterns ?? []));
    }
    return out;
  });

  const symbol = () => props.selectedSymbol ?? props.chartData?.symbol ?? "";
  const rsi = () => props.chartData?.rsi;
  const symbolList = () => (props.symbols && props.symbols.length > 0 ? props.symbols : symbol() ? [symbol()] : []);
  const netPnl = () => trades().reduce((s, t) => s + (t.net_pnl ?? 0), 0);
  // Numbering is the trade id (it must match the blotter for scroll-to-trade),
  // so render in id order: the source list is entry-time ordered and could
  // otherwise print #3 above #2.
  const orderedTrades = createMemo(() => [...trades()].sort((a, b) => a.id - b.id));
  // Rows key on the trade id (a primitive), never on the trade object: mapTrades
  // allocates fresh objects for every chartData update, which would make <For>
  // dispose and remount every row. The id list keeps rows alive while the maps
  // below feed them the current object.
  const orderedIds = createMemo(() => orderedTrades().map((t) => t.id));
  const tradeById = createMemo(() => {
    const m = new Map<number, ReplayTrade>();
    for (const t of orderedTrades()) m.set(t.id, t);
    return m;
  });

  // One date-string pass per bars array (was one per row inside tradeWindow).
  const barDates = createMemo(() => bars().map((b) => (b.time || "").slice(0, 10)));
  const emaVisuals = () => props.chartData?.visuals;
  const emaEnabled = () => isEmaStrategy(props.strategyType, emaVisuals());
  const emaLines = createMemo(() =>
    perTradeEmas(bars(), props.params ?? {}, props.strategyType, {
      emaSeries: emaVisuals(),
      daily: daily(),
    }),
  );

  // Scroll window: mount only rows around the viewport. The chart budget below
  // is the second gate, so even a tall viewport never mounts more than ~8 charts.
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(0);
  // Every scroll event remounts the windowed chart rows and reading clientHeight
  // forces layout, so coalesce to one window update per frame: the handler only
  // records scrollTop, the frame reads geometry and writes both signals.
  let listEl: HTMLDivElement | undefined;
  let scrollFrame = 0;
  let pendingScrollTop = 0;
  let scrollPending = false;
  const flushListScroll = () => {
    scrollFrame = 0;
    if (!scrollPending) return;
    scrollPending = false;
    setScrollTop(pendingScrollTop);
    setViewportHeight(listEl?.clientHeight ?? 0);
  };
  const onListScroll = (e: Event & { currentTarget: HTMLDivElement }) => {
    pendingScrollTop = e.currentTarget.scrollTop;
    scrollPending = true;
    if (scrollFrame !== 0) return;
    if (typeof requestAnimationFrame !== "function") {
      flushListScroll();
      return;
    }
    scrollFrame = requestAnimationFrame(flushListScroll);
  };
  onCleanup(() => {
    if (scrollFrame !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(scrollFrame);
    }
    scrollFrame = 0;
    scrollPending = false;
  });
  const rowWindow = createMemo(() =>
    computeVirtualWindow({
      total: orderedIds().length,
      scrollTop: scrollTop(),
      clientHeight: viewportHeight(),
      rowHeight: TRADE_CHART_ROW_HEIGHT,
      windowSize: TRADE_CHART_ROW_WINDOW,
    }),
  );
  const windowIds = createMemo(() => {
    const win = rowWindow();
    return orderedIds().slice(win.startIndex, win.endIndex);
  });
  const chartBudget = createTradeChartBudget(TRADE_CHART_MAX_MOUNTED);
  const tradeWindowFor = createTradeWindowCache();

  const activeTfLabel = () => chartTimeframeLabel(props.chartData, props.selectedTf);
  const tfOptions = () => chartTfOptions(props.chartData);

  return (
    <div class="flex h-full min-h-0 flex-col overflow-hidden bg-fin-bg">
      <Stack
        direction="row"
        align="center"
        spacing={0.5}
        className="sticky top-0 z-2 flex-none border-b border-fin-border bg-fin-surface px-0 py-1"
        data-testid="trade-charts-header"
      >
        <For each={symbolList()}>{(s) => {
          const isActive = () => s === (props.selectedSymbol ?? symbol());
          return (
            <button
              type="button"
              data-testid={`trade-symbol-tab-${s}`}
              aria-pressed={isActive() ? "true" : "false"}
              disabled={!props.onSymbolSelect}
              onClick={() => props.onSymbolSelect?.(s)}
              className={`inline-flex rounded-[4px] border-0 bg-transparent p-0 ${
                props.onSymbolSelect ? "cursor-pointer" : "cursor-default"
              } ${FOCUS_RING_INSET}`}
            >
              <Badge
                size="md"
                variant={isActive() ? "filled" : "light"}
                color={isActive() ? "primary" : "secondary"}
                style={{
                  "font-weight": 700,
                  cursor: props.onSymbolSelect ? "pointer" : "default",
                }}
              >
                {s}
              </Badge>
              {/* One global TF control drives every tab, so the resolved TF is
                  shown only on the active tab (mirrors BacktestChartTabs). */}
              <Show when={isActive()}>
                <span
                  data-testid={`trade-symbol-tf-${s}`}
                  aria-hidden={props.onTfChange ? "true" : undefined}
                  className="ml-1 rounded-[3px] bg-fin-surface-alt px-1 py-0.5 font-mono text-ui-micro font-semibold leading-none"
                  style={{ color: palette.TEXT_MUTED }}
                >
                  {activeTfLabel()}
                </span>
              </Show>
            </button>
          );
        }}</For>
        <div class="flex-1" />
        <Show when={props.onTfChange}>
          <Text
            size="xs"
            c="dimmed"
            style={{ "white-space": "nowrap" }}
            className="font-mono text-ui-micro"
            data-testid="trade-charts-tf-caption"
          >
            TF
          </Text>
          <div class="inline-flex min-w-[126px] flex-none items-center" style={{ width: "126px" }}>
            <Select
              size="xs"
              w="100%"
              data-testid="chart-tf-select"
              aria-label="Chart timeframe"
              value={props.selectedTf ?? ""}
              onChange={(value) => props.onTfChange?.(value)}
              data={tfOptions()}
            />
          </div>
        </Show>
        <Text size="xs" c="dimmed" style={{ "white-space": "nowrap" }} className="ml-1">
          {trades().length}/{allTrades().length} trades · net{" "}
          <Text span fw={700} c={netPnl() >= 0 ? "success" : "error"} className="font-mono tabular-nums">
            {fmtSignedInr0(netPnl())}
          </Text>
        </Text>
      </Stack>

      <Show
        when={props.chartData && allTrades().length > 0}
        fallback={
          <div class="flex-1 flex flex-col items-center justify-center gap-1">
            <Text size="xs" c="dimmed">No trades to show.</Text>
            <Text size="xs" c="dimmed">Run a backtest or pick another symbol.</Text>
          </div>
        }
      >
        <Show
          when={trades().length > 0}
          fallback={
            <div class="flex-1 flex flex-col items-center justify-center gap-1">
              <Text size="xs" c="dimmed">No trades match the current filters.</Text>
              <Text size="xs" c="dimmed">Adjust the filters to see more trades.</Text>
            </div>
          }
        >
          <div
            data-testid="trade-charts"
            role="region"
            aria-label="Per-trade charts"
            tabIndex={0}
            class={`flex-1 min-h-0 overflow-auto p-2 flex flex-col gap-2 ${FOCUS_RING_INSET}`}
            ref={(el) => {
              listEl = el;
              setViewportHeight(el.clientHeight);
            }}
            onScroll={onListScroll}
          >
            <Show when={rowWindow().topSpacerHeight > 0}>
              <div aria-hidden="true" class="flex-none" style={{ height: `${rowWindow().topSpacerHeight}px` }} />
            </Show>
            <For each={windowIds()}>{(id, i) => (
              <TradeChartRow
                index={rowWindow().startIndex + i()}
                number={id}
                bars={bars()}
                barDates={barDates()}
                barSecs={barSecs()}
                trade={tradeById().get(id)!}
                symbol={symbol()}
                entry={entryByTrade().get(id)}
                overlay={overlayByTrade().get(id)}
                detectedPatterns={detectedPatterns()}
                strategyType={props.strategyType}
                daily={daily()}
                rsi={rsi()}
                emaEnabled={emaEnabled()}
                emaLines={emaLines()}
                chartBudget={chartBudget}
                tradeWindowFor={tradeWindowFor}
              />
            )}</For>
            <Show when={rowWindow().bottomSpacerHeight > 0}>
              <div aria-hidden="true" class="flex-none" style={{ height: `${rowWindow().bottomSpacerHeight}px` }} />
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  );
}

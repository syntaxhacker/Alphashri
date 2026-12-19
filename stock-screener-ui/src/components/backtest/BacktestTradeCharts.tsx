// BacktestTradeCharts — "per trade" view: each trade gets its own row/chart with
// only that trade's markers + its strategy reference lines, auto-zoomed to the
// trade window. Reuses the NT TradingViewChart (lightweight-charts).
import { createEffect, createMemo, createSignal, For, Show, onCleanup } from "solid-js";
import * as palette from "@/ui/palette";
import { Badge, Select, Text, Card, Stack } from "@/ui";
import { FOCUS_RING_INSET } from "@/ui/selection";
import { chartTimeframeLabel, chartTfOptions } from "../../config/backtestTimeframes";
import { TradingViewChart } from "../chart/TradingViewChart";
import { formatTradePrice } from "@/utils/chart/tradeAnnotations";
import type { MarkLineData } from "../../utils/chart/types";
import type { SymbolChartData, ChartTrade, PatternOverlayTrade } from "../../types/backtest";
import type { ReplayTrade } from "../../types/replay";
import {
  PIVOT_OR_HIGH,
  PIVOT_OR_LOW,
  PIVOT_PP,
  PIVOT_R1,
  PIVOT_S1,
  PIVOT_52W_HIGH,
} from "../../config/colors";
import { mapTrades } from "./BacktestChart";
import { DEFAULT_TRADE_FILTERS, canonicalSide, filterTrades, type TradeFilters } from "./tradeFilters";
import { tradePatternLabel } from "./tradePattern";
import {
  buildPatternChartLines,
  patternOverlayDateRange,
  type PatternChartLine,
} from "./patternOverlays";
// Times are naive IST strings; parse them explicitly as +05:30 so the browser's
// local timezone never shifts them.
const toSec = (s: string | undefined): number => {
  if (!s) return NaN;
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  const hasTz = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso);
  return Math.floor(new Date(hasTz ? iso : `${iso}+05:30`).getTime() / 1000);
};

type BackendSLTPTrade = ReplayTrade & { sl_price?: number | null; tp_price?: number | null };
type BackendSLTPEntry = ChartTrade["trade"] & { sl_price?: number | null; tp_price?: number | null };

/** Strategy reference lines for a single trade (backend SL/TP + OR/pivots/52W).
 *  Entry and exit are plotted as trade markers (arrow / exit dot), never as
 *  horizontal price lines — those duplicated the markers and cluttered the
 *  per-trade chart. */
function tradeLevels(entry: ChartTrade | undefined, trade: ReplayTrade): MarkLineData[] {
  const out: MarkLineData[] = [];
  const seen = new Set<string>();
  const push = (v: number | null | undefined, color: string, label: string) => {
    if (v == null || !Number.isFinite(v) || v <= 0) return;
    const key = `${label}:${v}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      yAxis: v,
      lineStyle: { color, type: "solid", width: 1 },
      label: { position: "insideEndTop", formatter: `${label} ${v.toFixed(1)}` },
    });
  };

  const sl = (entry?.trade as BackendSLTPEntry | undefined)?.sl_price ?? (trade as BackendSLTPTrade).sl_price;
  const tp = (entry?.trade as BackendSLTPEntry | undefined)?.tp_price ?? (trade as BackendSLTPTrade).tp_price;
  push(sl, palette.NEGATIVE, "SL");
  push(tp, palette.POSITIVE, "TP");

  const t = entry?.trade;
  if (t) {
    push(t.or_high, PIVOT_OR_HIGH, "OR-H");
    push(t.or_low, PIVOT_OR_LOW, "OR-L");
    push(t.pp, PIVOT_PP, "PP");
    push(t.r1, PIVOT_R1, "R1");
    push(t.s1, PIVOT_S1, "S1");
    push(t.r2, PIVOT_R1, "R2");
    push(t.s2, PIVOT_S1, "S2");
    push(t["52w_high"], PIVOT_52W_HIGH, "52W");
  }
  return out;
}

function findIdx(secs: number[], sec: number): number {
  if (!Number.isFinite(sec) || secs.length === 0) return 0;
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

// Only these adapters consume RSI (52w_chaser gates entries on it, rsi_thrust is
// built on it); other strategies get no RSI pane — mirrors the all-trades gate in
// BacktestChart, same set, so per-trade charts don't reserve a pane they never used.
const RSI_STRATEGIES = new Set(["52w_chaser", "rsi_thrust"]);

function TradeChartRow(props: {
  bars: { time: string; open: number; high: number; low: number; close: number; volume: number }[];
  barSecs: number[];
  trade: ReplayTrade;
  entry: ChartTrade | undefined;
  overlay?: PatternOverlayTrade | null;
  params?: Record<string, unknown>;
  strategyType?: string;
  index: number;
  number: number;
  daily: boolean;
  symbol: string;
  rsi?: { period: number; data: (number | null)[] };
}) {
  let containerRef: HTMLDivElement | undefined;
  const [inView, setInView] = createSignal(false);

  const fmt = (s: string | undefined) => {
    const ts = toSec(s);
    if (!Number.isFinite(ts)) return "—";
    return new Date(ts * 1000).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      ...(props.daily
        ? { day: "2-digit", month: "short" }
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

  // Only feed the chart the trade's own window (± padding). Rendering ~200 bars
  // instead of the full multi-thousand-bar series keeps render + symbol switch fast.
  const tradeWindow = createMemo(() => {
    const bars = props.bars;
    const barSecs = props.barSecs;
    // Gate here so both slice paths (empty-bars passthrough and window slice)
    // agree: non-RSI strategies pass no rsiData to the chart at all.
    const rsi = RSI_STRATEGIES.has((props.strategyType ?? "").toLowerCase()) ? props.rsi : undefined;
    if (barSecs.length === 0) return { bars, rsiData: rsi };
    const total = barSecs.length;
    const entryIdx = findIdx(barSecs, toSec(props.trade.entry_time));
    const exitIdx = findIdx(barSecs, toSec(props.trade.exit_time));
    const pad = props.daily ? DAILY_TRADE_WINDOW_PAD : TRADE_WINDOW_PAD;
    let start = Math.max(0, entryIdx - pad);
    let end = Math.min(total - 1, exitIdx + pad);
    // Include the complete detected pattern (its start may sit well before the
    // entry bar) so the boundary trendlines are fully visible, not cut off.
    const range = patternOverlayDateRange(props.overlay);
    if (range) {
      const dates = bars.map((b) => (b.time || "").slice(0, 10));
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
    };
  });

  // Level lines are only needed for rows that are actually on screen.
  const levels = createMemo(() =>
    inView() ? tradeLevels(props.entry, props.trade) : EMPTY_LEVELS,
  );
  const patternLines = createMemo(() =>
    inView()
      ? buildPatternChartLines(props.overlay?.patterns ?? [], tradeWindow().bars)
      : EMPTY_PATTERN_LINES,
  );

  const pnlColor = () => props.trade.pnl >= 0 ? palette.POSITIVE : palette.NEGATIVE;
  const patternText = () => tradePatternLabel(props.entry?.trade as Parameters<typeof tradePatternLabel>[0]);

  return (
    <Card
      data-trade-number={props.number}
      className="flex-shrink-0 rounded-fin overflow-hidden"
      style={{
        border: `1px solid ${palette.BORDER}`,
        "background-color": palette.NT_BG,
        "content-visibility": "auto",
        "contain-intrinsic-size": "auto 371px",
      }}
    >
      <Stack
        direction="row"
        align="center"
        spacing={1}
        className="px-0 py-1"
        style={{ "border-bottom": `1px solid ${palette.BORDER}` }}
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
          <span
            data-testid={`trade-pattern-badge-${props.index}`}
            title={patternText()}
            className="inline-flex max-w-[190px] items-center truncate rounded-[4px] border px-1.5 py-0.5 text-ui-micro font-medium leading-none"
            style={{
              "border-color": palette.BORDER,
              "background-color": palette.SURFACE_ALT,
              color: palette.TEXT,
            }}
          >
            {patternText()}
          </span>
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
        </span>
        <div class="flex-1" />
        <Text size="xs" c="dimmed">{props.trade.exit_reason}</Text>
        <Text size="xs" fw={700} c={pnlColor()} style={{ "font-variant-numeric": "tabular-nums" }} className="font-mono">
          {(props.trade.pnl ?? 0) >= 0 ? "+" : ""}{(props.trade.pnl ?? 0).toFixed(0)}
        </Text>
      </Stack>
      <div ref={(el) => { containerRef = el; }} class="h-[340px] min-h-[340px] flex-shrink-0 flex">
        <Show
          when={inView()}
          fallback={<div class="flex-1" style={{ "background-color": palette.NT_BG }} />}
        >
          <TradingViewChart
            theme="nt"
            entryLabels
            executionLabels
            hideLastPriceLine
            candles={tradeWindow().bars}
            rsiData={tradeWindow().rsiData}
            trades={[props.trade]}
            showAllTrades
            markLines={levels()}
            emaData={patternLines()}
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
    for (const o of props.chartData?.pattern_overlays ?? []) m.set(o.trade_id, o);
    return m;
  });

  const symbol = () => props.chartData?.symbol ?? props.selectedSymbol ?? "";
  const rsi = () => props.chartData?.rsi;
  const symbolList = () => (props.symbols && props.symbols.length > 0 ? props.symbols : symbol() ? [symbol()] : []);
  const netPnl = () => trades().reduce((s, t) => s + (t.net_pnl ?? 0), 0);
  const activeTfLabel = () => chartTimeframeLabel(props.chartData, props.selectedTf);
  const tfOptions = () => chartTfOptions(props.chartData);

  return (
    <div class="flex h-full min-h-0 flex-col overflow-hidden" style={{ "background-color": palette.BG }}>
      <Stack
        direction="row"
        align="center"
        spacing={0.5}
        className="px-0 py-1"
        data-testid="trade-charts-header"
        style={{
          position: "sticky",
          top: 0,
          "z-index": 2,
          flex: "0 0 auto",
          "border-bottom": `1px solid ${palette.BORDER}`,
          "background-color": palette.SURFACE,
        }}
      >
        <For each={symbolList()}>{(s) => {
          const isActive = () => s === (props.selectedSymbol ?? symbol());
          return (
            <button
              type="button"
              data-testid={`trade-symbol-tab-${s}`}
              aria-pressed={isActive() ? "true" : "false"}
              onClick={() => props.onSymbolSelect?.(s)}
              className={`inline-flex rounded-[4px] ${FOCUS_RING_INSET}`}
              style={{
                background: "transparent",
                border: "none",
                padding: 0,
                cursor: props.onSymbolSelect ? "pointer" : "default",
                display: "inline-flex",
              }}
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
              <span
                data-testid={`trade-symbol-tf-${s}`}
                className="ml-1 rounded-[3px] bg-fin-surface-alt px-1 py-0.5 font-mono text-ui-micro font-semibold leading-none"
                style={{ color: palette.TEXT_MUTED }}
              >
                {activeTfLabel()}
              </span>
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
          <span style={{ color: netPnl() >= 0 ? palette.POSITIVE : palette.NEGATIVE, "font-weight": 700 }} className="font-mono tabular-nums">
            {netPnl() >= 0 ? "+" : ""}₹{netPnl().toFixed(0)}
          </span>
        </Text>
      </Stack>

      <Show
        when={props.chartData && allTrades().length > 0}
        fallback={
          <div class="flex-1 flex items-center justify-center">
            <Text size="xs" c="dimmed">No trades to show.</Text>
          </div>
        }
      >
        <Show
          when={trades().length > 0}
          fallback={
            <div class="flex-1 flex items-center justify-center">
              <Text size="xs" c="dimmed">No trades match the current filters.</Text>
            </div>
          }
        >
          <div data-testid="trade-charts" class="flex-1 min-h-0 overflow-auto p-2 flex flex-col gap-2">
            <For each={trades()}>{(t, i) => (
              <TradeChartRow
                index={i()}
                number={t.id}
                bars={bars()}
                barSecs={barSecs()}
                trade={t}
                symbol={symbol()}
                entry={entryByTrade().get(t.id)}
                overlay={overlayByTrade().get(t.id)}
                params={props.params}
                strategyType={props.strategyType}
                daily={daily()}
                rsi={rsi()}
              />
            )}</For>
          </div>
        </Show>
      </Show>
    </div>
  );
}

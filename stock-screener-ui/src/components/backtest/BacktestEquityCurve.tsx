// BacktestEquityCurve — pooled closed-trade equity + drawdown chart (U15 /
// benchmark P1-1+P1-2). Pure derivation from the pooled raw trades preserved
// by `extractPooledTrades` (api/backtest.ts); no backend series needed.
//
// Semantics (benchmark report §4): this is *realised* cumulative net P&L over
// closed trades (exit-ordered), NOT mark-to-market equity and NOT a percent
// return on capital — there is no capital concept in a run. Drawdown % uses
// the running peak of cumulative P&L as its denominator (peak starts at 0,
// mirroring backtest/stats.py max_drawdown), so it can exceed 100% early in a
// run and must be read as "% of peak P&L", never "% of capital".
import { createMemo, Show } from "solid-js";
import { Box, Text, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { alpha } from "@/ui/alpha";
import { EChartsHost } from "../charts/EChartsHost";
import { sessionDateKey } from "../../utils/chart/time";
import { formatCurrencyCompact } from "../../utils/ui-helpers";
import type { PooledRawTrade } from "../../types/backtest";
import { canonicalNet, parseTradeTimeMs, tradeSortTime } from "./tradePnl";

/** Fixed chart height (px): the host box keeps this size before ECharts lazy-loads, so the panel never shifts layout. */
export const EQUITY_CHART_HEIGHT = 260;

const inrFmt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const fmtInr = (v: number): string => `₹${inrFmt.format(Math.abs(v))}`;
const fmtSignedInr = (v: number): string => `${v < 0 ? "-" : ""}${fmtInr(v)}`;
/** Compact ₹ with the sign before the symbol ("-₹1.2K"), matching the strip header. */
const fmtCompactSignedInr = (v: number): string =>
  `${v < 0 ? "-" : ""}${formatCurrencyCompact(Math.abs(v))}`;

// Tooltip timestamps: the session date alone is ambiguous when several trades
// close on the same day, so intraday points also show their IST clock time.
const istClock = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
function pointTimeLabel(point: EquityCurvePoint): string {
  const date = sessionDateKey(point.time) ?? point.time;
  if (point.timestampMs == null || /^\d{4}-\d{2}-\d{2}$/.test(point.time.trim())) return date;
  return `${date} ${istClock.format(point.timestampMs)}`;
}

/** Loose read of a pooled raw trade: families emit different extra fields. */
export type EquityCurveTradeLike = {
  symbol?: string;
  [key: string]: unknown;
};

export interface EquityCurvePoint {
  /** Index into `points` (start point is 0). */
  index: number;
  /** Trade ordinal in exit order; `-1` for the synthetic zero start point. */
  tradeIndex: number;
  /** Raw exit/entry timestamp string the point was ordered by. */
  time: string;
  /** Parsed instant (IST for naive stamps); `null` when unparseable. */
  timestampMs: number | null;
  /** This trade's canonical net P&L (0 for the start point). */
  netPnl: number;
  /** Cumulative net P&L after this trade (₹). */
  equity: number;
  /** Running peak of cumulative P&L, starting at 0 (stats.py parity). */
  peak: number;
  /** Drawdown magnitude in ₹: `peak - equity` (≥ 0). Plotted negated (underwater). */
  drawdown: number;
  /** `drawdown / peak * 100` where peak > 0, else 0 — "% of peak P&L", not "% of capital". */
  drawdownPct: number;
}

export interface EquityCurveSeries {
  points: EquityCurvePoint[];
  /** Number of real trades charted (excludes the zero start point and skipped rows). */
  tradeCount: number;
  finalEquity: number;
  /** Max drawdown magnitude in ₹ (2dp, backend `max_drawdown.abs_inr` parity). */
  maxDrawdown: number;
  /** Max drawdown as % of the peak at its trough; 0 when that peak is ≤ 0. */
  maxDrawdownPct: number;
  /** Backend `peak_inr`: peak at the max-drawdown trough, or the final peak when there is no drawdown. */
  maxDrawdownPeak: number;
  /** Point index of the (first) max-drawdown trough, or -1 when there is none. */
  maxDrawdownIndex: number;
}

/**
 * Pure derivation: sort trades by exit (fallback entry), then walk the
 * cumulative net curve from 0 tracking the running peak and drawdown series.
 * The first point is the synthetic zero start so the line anchors at 0 before
 * the first exit. Untimed trades keep input order at the tail (stable).
 */
export function deriveEquityCurve(
  trades: readonly EquityCurveTradeLike[] | null | undefined,
  options?: { includeCosts?: boolean },
): EquityCurveSeries {
  const rows: { time: string; ms: number | null; net: number; order: number }[] = [];
  (trades ?? []).forEach((trade, order) => {
    if (!trade || typeof trade !== "object") return;
    const net = canonicalNet(trade, options?.includeCosts);
    if (net === undefined) return;
    const time = tradeSortTime(trade);
    rows.push({ time, ms: parseTradeTimeMs(time), net, order });
  });
  rows.sort((a, b) => {
    const am = a.ms ?? Number.POSITIVE_INFINITY;
    const bm = b.ms ?? Number.POSITIVE_INFINITY;
    return am !== bm ? am - bm : a.order - b.order;
  });

  const points: EquityCurvePoint[] = [];
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  let peakAtMaxDrawdown = 0;
  let maxDrawdownIndex = -1;
  const pushPoint = (tradeIndex: number, time: string, ms: number | null, net: number) => {
    if (equity > peak) peak = equity;
    const drawdown = peak - equity;
    if (drawdown > maxDrawdown) {
      maxDrawdown = drawdown;
      peakAtMaxDrawdown = peak;
      maxDrawdownIndex = points.length;
    }
    points.push({
      index: points.length,
      tradeIndex,
      time,
      timestampMs: ms,
      netPnl: net,
      equity,
      peak,
      drawdown,
      drawdownPct: peak > 0 ? (drawdown / peak) * 100 : 0,
    });
  };

  pushPoint(-1, rows[0]?.time ?? "", rows[0]?.ms ?? null, 0);
  rows.forEach((row, i) => {
    equity += row.net;
    pushPoint(i, row.time, row.ms, row.net);
  });
  if (rows.length === 0) points.length = 0;

  const roundedMaxDrawdown = Math.round(maxDrawdown * 100) / 100;
  return {
    points,
    tradeCount: rows.length,
    finalEquity: equity,
    maxDrawdown: roundedMaxDrawdown,
    maxDrawdownPct:
      maxDrawdown > 0 && peakAtMaxDrawdown > 0
        ? (maxDrawdown / peakAtMaxDrawdown) * 100
        : 0,
    maxDrawdownPeak: maxDrawdown > 0 ? peakAtMaxDrawdown : peak,
    maxDrawdownIndex,
  };
}

const EQUITY_SERIES_NAME = "Cumulative net P&L (₹)";
const DRAWDOWN_SERIES_NAME = "Drawdown (₹)";
// One grid, two ₹ axes: the axis names replace the old pane titles so each
// scale stays attributable without a second plot band.
const EQUITY_AXIS_NAME = "Equity (₹)";
const DRAWDOWN_AXIS_NAME = "Drawdown (₹)";

/**
 * Nice 1/2/5×10ⁿ tick step targeting ~2 intervals across the drawdown range.
 * The right axis shares the equity grid, so ~2 intervals keeps its labels
 * clear of the left axis text at the 12px floor.
 */
export function niceDrawdownInterval(maxDrawdown: number): number {
  if (!(maxDrawdown > 0)) return 1;
  const raw = maxDrawdown / 2;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  const factor = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return factor * pow;
}

/** Max-DD percentage text shared by the footer, tooltip and chart annotation.
 *  A drawdown with no positive peak has no meaningful denominator (the derived
 *  pct is 0 by construction), so it reads "— of peak P&L" like the summary
 *  instead of claiming a measured "0.0%". The denominator is named in the
 *  visible text (not only the hover title) because it is the running peak of
 *  cumulative P&L, so the percentage can legitimately exceed 100%. */
export function maxDrawdownPctText(maxDrawdown: number, pct: number): string {
  if (maxDrawdown > 0 && pct === 0) return "— of peak P&L";
  return `${pct.toFixed(1)}% of peak P&L`;
}

/** Compact-strip ₹ scale: the line's real extent, always including the zero
 *  baseline the dashed markLine marks. A flat line gets a 1₹ span so the axis
 *  stays valid (min < max). */
export function compactEquityExtent(
  points: readonly EquityCurvePoint[],
): { min: number; max: number } {
  if (points.length === 0) return { min: 0, max: 1 };
  const min = Math.min(0, ...points.map((p) => p.equity));
  const max = Math.max(0, ...points.map((p) => p.equity));
  return min === max ? { min, max: min + 1 } : { min, max };
}

/**
 * Single-grid ECharts option: equity is the line, drawdown the shaded area
 * beneath it (one x axis, two ₹ y axes). Compact mode keeps the in-page
 * sparkline strip's ₹ scale and start/end dates but drops the axis names,
 * header and the drawdown labels; the tooltip stays either way.
 */
export function buildEquityCurveOption(
  series: EquityCurveSeries,
  options?: { compact?: boolean },
) {
  const compact = options?.compact ?? false;
  const points = series.points;
  const labels = points.map((p) => sessionDateKey(p.time) ?? p.time);
  const equityColor = series.finalEquity >= 0 ? palette.POSITIVE : palette.NEGATIVE;
  const splitLine = { lineStyle: { color: alpha(palette.TEXT_MUTED, 0.12) } };
  const axisLabel = { fontSize: typeSize("micro"), color: palette.TEXT_MUTED };
  const axisName = {
    color: palette.TEXT_MUTED,
    fontSize: typeSize("micro"),
    fontWeight: "normal" as const,
  };
  // Trades sharing a session date repeat the same category label; blank every
  // adjacent repeat so the axis reads one tick per date instead of
  // "2025-01-31 2025-01-31 2025-02-25 …".
  const dedupeTick = (value: string, index: number) =>
    index > 0 && labels[index - 1] === value ? "" : value;
  // Drawdown is a magnitude on the right axis (0 at the floor), so its area
  // grows upward from the baseline as the run gives back peak P&L.
  const drawdownStep = niceDrawdownInterval(series.maxDrawdown);
  const drawdownMax =
    series.maxDrawdown > 0 ? Math.ceil(series.maxDrawdown / drawdownStep) * drawdownStep : 1;
  // Compact strip keeps no gutters for a title, but it does keep a tiny ₹ scale
  // (left) and a start/end date axis (bottom), so the shape is decodable
  // without hovering. The extent is the line's real range, not a nice rounding.
  const compactExtent = compactEquityExtent(points);
  const compactSpan = compactExtent.max - compactExtent.min;

  return {
    animation: false,
    tooltip: {
      trigger: "axis" as const,
      axisPointer: { type: "line" as const },
      confine: true,
      formatter: (params: unknown) => {
        const list = (Array.isArray(params) ? params : [params]) as { dataIndex?: number }[];
        const idx = list[0]?.dataIndex ?? 0;
        const p = points[idx] ?? points[points.length - 1];
        if (!p) return "";
        const lines = [
          pointTimeLabel(p),
          `${EQUITY_SERIES_NAME}: ${fmtSignedInr(p.equity)}`,
        ];
        lines.push(
          p.drawdown > 0
            ? `${DRAWDOWN_SERIES_NAME}: ${fmtSignedInr(-p.drawdown)} (${maxDrawdownPctText(p.drawdown, p.drawdownPct)})`
            : `${DRAWDOWN_SERIES_NAME}: ${fmtInr(0)}`,
        );
        if (p.tradeIndex >= 0) lines.push(`Trade #${p.tradeIndex + 1}: ${fmtSignedInr(p.netPnl)}`);
        return lines.join("<br/>");
      },
    },
    grid: [
      // One plot band: no legend row, no pane-title rows. Compact keeps almost
      // the full host height as plot: only the tiny left ₹ labels and the
      // bottom date axis get a gutter.
      compact
        ? { left: 48, right: 6, top: 8, bottom: 14, containLabel: false }
        : { left: 56, right: 56, top: 18, bottom: 24, containLabel: true },
    ],
    xAxis: [
      {
        type: "category" as const,
        data: labels,
        axisLine: { show: !compact },
        axisLabel: compact
          ? {
              ...axisLabel,
              margin: 2,
              hideOverlap: false,
              // Keep the two ends only: the first and last session dates read
              // as an inline start→end axis; the middle would collide at 12px.
              alignMinLabel: "left" as const,
              alignMaxLabel: "right" as const,
              interval: (index: number) => index === 0 || index === labels.length - 1,
            }
          : { ...axisLabel, hideOverlap: true, formatter: dedupeTick },
        axisTick: { show: false },
        splitLine: { show: false },
      },
    ],
    yAxis: [
      {
        type: "value" as const,
        name: compact ? undefined : EQUITY_AXIS_NAME,
        nameLocation: "end" as const,
        nameGap: 6,
        nameTextStyle: { ...axisName, align: "left" as const },
        // Real min only: ECharts' nice-tick rounding pushed a positive-only
        // equity curve below ₹0, implying a loss that never happened.
        ...(compact
          ? { min: compactExtent.min, max: compactExtent.max, interval: compactSpan, splitNumber: 1 }
          : Math.min(0, ...points.map((p) => p.equity)) === 0
            ? { min: 0 }
            : {}),
        splitLine: compact ? { show: false } : splitLine,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: compact
          ? {
              ...axisLabel,
              margin: 2,
              // Exactly two ticks (min/max), pinned inside the strip instead of
              // centred on its edge so the 12px text is never clipped.
              verticalAlignMinLabel: "bottom" as const,
              verticalAlignMaxLabel: "top" as const,
              formatter: (v: number) => fmtCompactSignedInr(v),
            }
          : { ...axisLabel, formatter: (v: number) => formatCurrencyCompact(v) },
      },
      {
        type: "value" as const,
        name: compact ? undefined : DRAWDOWN_AXIS_NAME,
        nameLocation: "end" as const,
        nameGap: 6,
        nameTextStyle: { ...axisName, align: "right" as const },
        // Magnitude axis: 0 on the floor, a nice ceiling above max drawdown so
        // the shaded area reads as depth from the baseline.
        min: 0,
        max: drawdownMax,
        interval: drawdownStep,
        splitLine: { show: false },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: compact
          ? { show: false }
          : {
              ...axisLabel,
              formatter: (v: number) => (v === 0 ? fmtInr(0) : `-${formatCurrencyCompact(v)}`),
            },
      },
    ],
    series: [
      {
        // Area first so the equity line stays readable on top of the wash.
        name: DRAWDOWN_SERIES_NAME,
        type: "line" as const,
        xAxisIndex: 0,
        yAxisIndex: 1,
        data: points.map((p) => p.drawdown),
        showSymbol: false,
        // Area only: the drawdown is context, not a second line to trace.
        lineStyle: { width: 0 },
        areaStyle: { origin: "start" as const, color: alpha(palette.NEGATIVE, 0.16) },
        ...(series.maxDrawdown > 0 && series.maxDrawdownIndex >= 0
          ? {
              markPoint: {
                silent: true,
                symbol: "circle",
                symbolSize: 7,
                itemStyle: { color: palette.NEGATIVE },
                data: [
                  {
                    coord: [series.maxDrawdownIndex, series.maxDrawdown],
                    value: fmtInr(series.maxDrawdown),
                    // The dot marks the trough; the header/tooltip carry the
                    // amount and the "% of peak P&L" reading.
                    label: { show: false },
                  },
                ],
              },
            }
          : {}),
      },
      {
        name: EQUITY_SERIES_NAME,
        type: "line" as const,
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: points.map((p) => p.equity),
        showSymbol: false,
        lineStyle: { color: equityColor, width: 2 },
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: alpha(palette.TEXT_MUTED, 0.4), type: "dashed" as const, width: 1 },
          data: [{ yAxis: 0 }],
          label: { show: false },
        },
      },
    ],
  };
}

export interface BacktestEquityCurveProps {
  /** Pooled raw trades across symbols (unwrapped markers, one per real trade). */
  trades: readonly PooledRawTrade[];
  title?: string;
  /** Run's include-costs flag; when known, nets are recomputed canonically from gross/costs. */
  includeCosts?: boolean;
  /**
   * Sparkline mode for the in-page strip: no header/stats rows, no axes, and
   * the same height for empty, loading and loaded states.
   */
  compact?: boolean;
  /** Host height in px. Defaults to EQUITY_CHART_HEIGHT. */
  height?: number;
}

export function BacktestEquityCurve(props: BacktestEquityCurveProps) {
  const series = createMemo(() =>
    deriveEquityCurve(props.trades ?? [], { includeCosts: props.includeCosts }),
  );
  const height = () => props.height ?? EQUITY_CHART_HEIGHT;
  const option = createMemo(() => buildEquityCurveOption(series(), { compact: props.compact }));

  return (
    <Box
      data-testid="backtest-equity-curve"
      className={props.compact ? "w-full" : "flex w-full flex-col gap-2"}
    >
      <Show when={!props.compact}>
        <Box className="flex items-baseline gap-2">
          <Text size="xs" fw={700}>{props.title ?? "Equity curve"}</Text>
          <Text size="xs" c="dimmed">Closed trades, pooled across symbols</Text>
        </Box>
      </Show>
      <Show
        when={series().tradeCount > 0}
        fallback={
          <Box
            data-testid="backtest-equity-empty"
            className="flex w-full flex-col items-center justify-center gap-1"
            style={{ height: `${height()}px` }}
          >
            <Text size="xs" c="dimmed">No trades to chart</Text>
            <Text size="xs" c="dimmed">Run a backtest or check that trades have a net P&L.</Text>
          </Box>
        }
      >
        <Show when={!props.compact}>
          <Box className="flex items-baseline gap-2">
            <Text size="xs" c="dimmed">
              Final{" "}
              <Text span fw={700} c={series().finalEquity >= 0 ? "success" : "error"} className="font-mono tabular-nums">
                {fmtSignedInr(series().finalEquity)}
              </Text>
            </Text>
            <Text
              size="xs"
              c="dimmed"
              title="Drawdown % denominator is the running peak of cumulative P&L (starting at 0) — there is no capital base, so this is % of peak P&L, not % of capital, and it can exceed 100%"
              data-testid="backtest-equity-maxdd"
              className="font-mono tabular-nums"
            >
              Max DD {fmtInr(series().maxDrawdown)} ({maxDrawdownPctText(series().maxDrawdown, series().maxDrawdownPct)})
            </Text>
            <Text size="xs" c="dimmed" data-testid="backtest-equity-trades">
              {series().tradeCount} {series().tradeCount === 1 ? "trade" : "trades"}
            </Text>
          </Box>
        </Show>
        {/* Fixed-height host box: EChartsHost lazy-loads via loadEcharts and
            inits when the option lands; the box holds the target height
            throughout, so the panel never shifts layout while loading. */}
        <EChartsHost
          option={option}
          class="w-full"
          style={{ height: `${height()}px`, width: "100%" }}
          data-testid="backtest-equity-chart"
          label="Backtest equity curve: cumulative net P&L and drawdown over closed trades"
        />
      </Show>
    </Box>
  );
}

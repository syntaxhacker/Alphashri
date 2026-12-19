// BacktestEquityCurve — pooled closed-trade equity + drawdown chart (U15 /
// benchmark P1-1+P1-2). Pure derivation from the pooled raw trades preserved
// by `extractPooledTrades` (api/backtest.ts); no backend series needed.
//
// Semantics (benchmark report §4): this is *realised* cumulative net P&L over
// closed trades (exit-ordered), NOT mark-to-market equity and NOT a percent
// return on capital — there is no capital concept in a run. Drawdown % uses
// the running peak of cumulative P&L as its denominator (peak starts at 0,
// mirroring backtest/stats.py max_drawdown), so it can exceed 100% early in a
// run and must be read as "% of peak", never "% of capital".
import { createMemo, Show } from "solid-js";
import { Box, Text, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { alpha } from "@/ui/alpha";
import { EChartsHost } from "../charts/EChartsHost";
import { sessionDateKey } from "../../utils/chart/time";
import { formatCurrencyCompact } from "../../utils/ui-helpers";
import type { PooledRawTrade } from "../../types/backtest";

/** Fixed chart height (px): the host box keeps this size before ECharts lazy-loads, so the panel never shifts layout. */
export const EQUITY_CHART_HEIGHT = 260;

const inrFmt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const fmtInr = (v: number): string => `₹${inrFmt.format(Math.abs(v))}`;
const fmtSignedInr = (v: number): string => `${v < 0 ? "-" : ""}${fmtInr(v)}`;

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
  /** `drawdown / peak * 100` where peak > 0, else 0 — "% of peak", not "% of capital". */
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

function numField(trade: EquityCurveTradeLike, key: string): number | undefined {
  const v = trade[key];
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function strField(trade: EquityCurveTradeLike, key: string): string | undefined {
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
function canonicalNet(
  trade: EquityCurveTradeLike,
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
function sortTimeOf(trade: EquityCurveTradeLike): string {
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
function parseTimeMs(raw: string): number | null {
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
    const time = sortTimeOf(trade);
    rows.push({ time, ms: parseTimeMs(time), net, order });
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

function areaGradient(color: string, from: number, to: number) {
  return {
    type: "linear" as const,
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: alpha(color, from) },
      { offset: 1, color: alpha(color, to) },
    ],
  };
}

/**
 * Nice 1/2/5×10ⁿ tick step targeting ~2 intervals across the drawdown range.
 * Iteration 1 (~3 intervals, ~17px pitch in the 68px pane) still crowded in
 * practice; ~2 intervals gives ≥ ~34px pitch — readable at the 12px floor.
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
 *  pct is 0 by construction), so it reads "— of peak" like the summary instead
 *  of claiming a measured "0.0%". */
export function maxDrawdownPctText(maxDrawdown: number, pct: number): string {
  if (maxDrawdown > 0 && pct === 0) return "— of peak";
  return `${pct.toFixed(1)}% of peak`;
}

/** Dual-grid ECharts option: equity pane on top, underwater drawdown pane below, shared category axis. */
export function buildEquityCurveOption(series: EquityCurveSeries) {
  const points = series.points;
  const labels = points.map((p) => sessionDateKey(p.time) ?? p.time);
  const equityColor = series.finalEquity >= 0 ? palette.POSITIVE : palette.NEGATIVE;
  const splitLine = { lineStyle: { color: alpha(palette.TEXT_MUTED, 0.12) } };
  const axisLabel = { fontSize: typeSize("micro"), color: palette.TEXT_MUTED };
  // Trades sharing a session date repeat the same category label; blank every
  // adjacent repeat so the axis reads one tick per date instead of
  // "2025-01-31 2025-01-31 2025-02-25 …".
  const dedupeTick = (value: string, index: number) =>
    index > 0 && labels[index - 1] === value ? "" : value;
  const fmtPct = (drawdown: number, pct: number) => maxDrawdownPctText(drawdown, pct);

  return {
    animation: false,
    legend: {
      data: [EQUITY_SERIES_NAME, DRAWDOWN_SERIES_NAME],
      top: 0,
      left: 0,
      icon: "roundRect",
      itemWidth: 14,
      itemHeight: 4,
      textStyle: { color: palette.TEXT_MUTED, fontSize: typeSize("micro") },
    },
    axisPointer: { link: [{ xAxisIndex: "all" }] },
    tooltip: {
      trigger: "axis" as const,
      axisPointer: { type: "line" as const },
      formatter: (params: unknown) => {
        const list = (Array.isArray(params) ? params : [params]) as { dataIndex?: number }[];
        const idx = list[0]?.dataIndex ?? 0;
        const p = points[idx] ?? points[points.length - 1];
        if (!p) return "";
        const dateLabel = sessionDateKey(p.time) ?? p.time;
        const lines = [
          dateLabel,
          `${EQUITY_SERIES_NAME}: ${fmtSignedInr(p.equity)}`,
          `${DRAWDOWN_SERIES_NAME}: ${fmtSignedInr(-p.drawdown)} (${fmtPct(p.drawdown, p.drawdownPct)})`,
        ];
        if (p.tradeIndex >= 0) lines.push(`Trade #${p.tradeIndex + 1}: ${fmtSignedInr(p.netPnl)}`);
        return lines.join("<br/>");
      },
    },
    grid: [
      { left: 56, right: 16, top: 30, height: 104, containLabel: true },
      { left: 56, right: 16, top: 156, height: 68, containLabel: true },
    ],
    xAxis: [
      {
        type: "category" as const,
        gridIndex: 0,
        data: labels,
        axisLabel: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
      },
      {
        type: "category" as const,
        gridIndex: 1,
        data: labels,
        axisLabel: { ...axisLabel, hideOverlap: true, formatter: dedupeTick },
        axisTick: { show: false },
        splitLine: { show: false },
      },
    ],
    yAxis: [
      {
        type: "value" as const,
        gridIndex: 0,
        splitLine,
        axisLabel: { ...axisLabel, formatter: (v: number) => formatCurrencyCompact(v) },
      },
      {
        type: "value" as const,
        gridIndex: 1,
        // Drawdown is ≤ 0 by construction: pin the top at ₹0 and step ticks
        // explicitly so ≤4 labels fit the 68px pane without colliding.
        max: 0,
        interval: niceDrawdownInterval(series.maxDrawdown),
        splitLine,
        axisLabel: { ...axisLabel, formatter: (v: number) => formatCurrencyCompact(v) },
      },
    ],
    series: [
      {
        name: EQUITY_SERIES_NAME,
        type: "line" as const,
        gridIndex: 0,
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: points.map((p) => p.equity),
        showSymbol: false,
        lineStyle: { color: equityColor, width: 2 },
        areaStyle: { color: areaGradient(equityColor, 0.28, 0.02) },
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: alpha(palette.TEXT_MUTED, 0.4), type: "dashed" as const, width: 1 },
          data: [{ yAxis: 0 }],
          label: { show: false },
        },
      },
      {
        name: DRAWDOWN_SERIES_NAME,
        type: "line" as const,
        gridIndex: 1,
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: points.map((p) => (p.drawdown > 0 ? -p.drawdown : 0)),
        showSymbol: false,
        lineStyle: { color: palette.NEGATIVE, width: 2 },
        areaStyle: { color: areaGradient(palette.NEGATIVE, 0.28, 0.02) },
        ...(series.maxDrawdown > 0 && series.maxDrawdownIndex >= 0
          ? {
              markPoint: {
                silent: true,
                symbol: "circle",
                symbolSize: 7,
                itemStyle: { color: palette.NEGATIVE },
                data: [
                  {
                    coord: [series.maxDrawdownIndex, -series.maxDrawdown],
                    value: fmtInr(series.maxDrawdown),
                    // The trough sits on the pane floor; any label there lands
                    // on the x-axis text. The dot marks the spot and the footer
                    // above the chart carries the amount and percentage.
                    label: { show: false },
                  },
                ],
              },
            }
          : {}),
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
}

export function BacktestEquityCurve(props: BacktestEquityCurveProps) {
  const series = createMemo(() =>
    deriveEquityCurve(props.trades ?? [], { includeCosts: props.includeCosts }),
  );
  const option = createMemo(() => buildEquityCurveOption(series()));

  return (
    <Box data-testid="backtest-equity-curve" className="flex w-full flex-col gap-2">
      <Box className="flex items-baseline gap-2">
        <Text size="xs" fw={700}>{props.title ?? "Equity curve"}</Text>
        <Text size="xs" c="dimmed">Cumulative net P&amp;L (closed trades), pooled across symbols</Text>
      </Box>
      <Show
        when={series().tradeCount > 0}
        fallback={
          <Box
            data-testid="backtest-equity-empty"
            className="flex w-full items-center justify-center"
            style={{ height: `${EQUITY_CHART_HEIGHT}px` }}
          >
            <Text size="xs" c="dimmed">No trades to chart</Text>
          </Box>
        }
      >
        <Box className="flex items-baseline gap-2">
          <Text size="xs" c="dimmed">
            Final <span style={{ color: series().finalEquity >= 0 ? palette.POSITIVE : palette.NEGATIVE }}>
              {fmtSignedInr(series().finalEquity)}
            </span>
          </Text>
          <Text
            size="xs"
            c="dimmed"
            title="Drawdown % denominator is the running peak of cumulative P&L (starting at 0) — there is no capital base, so this is % of peak, not % of capital"
            data-testid="backtest-equity-maxdd"
          >
            Max DD {fmtInr(series().maxDrawdown)} ({maxDrawdownPctText(series().maxDrawdown, series().maxDrawdownPct)})
          </Text>
        </Box>
        {/* Fixed-height host box: EChartsHost lazy-loads via loadEcharts and
            inits when the option lands; the box holds EQUITY_CHART_HEIGHT
            throughout, so the panel never shifts layout while loading. */}
        <EChartsHost
          option={option}
          class="w-full"
          style={{ height: `${EQUITY_CHART_HEIGHT}px`, width: "100%" }}
          data-testid="backtest-equity-chart"
          label="Backtest equity curve: cumulative net P&L and drawdown over closed trades"
        />
      </Show>
    </Box>
  );
}

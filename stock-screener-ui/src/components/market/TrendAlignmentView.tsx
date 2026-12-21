/**
 * Market → Vis "Trend alignment".
 *
 * Default form: a scatter (D3 gallery "Scatterplot", via ECharts) — x is the
 * % distance of close vs SMA200, y is the 1D change, colour is the alignment
 * count (0/3 red → 3/3 green) and area is √market cap, with the RSI×ADX
 * logo-overlay tiers over the largest caps. The Table form below it is the
 * D3 gallery "Dot matrix" / "Heatmap": one row per stock, three MA-status
 * dots, a rank count and a signed day change.
 * Reference: https://observablehq.com/@d3/gallery (Scatterplot, Dot matrix
 * plot and Heatmap). Data inks come from VIZ_*; none of the app's amber
 * chrome is reused here.
 */
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Box, SegmentedControl, Text, ToolbarRow, typeSize } from "@/ui";
import {
  alpha,
  VIZ_BG,
  VIZ_DOWN,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_SCALE_PNL,
  VIZ_TEXT,
  VIZ_UP,
} from "@/ui/palette";
import { contrastRatio } from "@/utils/contrast";
import { loadEchartsMini } from "@/utils/loadEcharts";
import { displaySymbol } from "@/config/tvSymbols";
import { hasLogo, logoUrl, symbolLogoUrl } from "@/config/logos";
import { SymbolAvatar } from "../screener/SymbolAvatar";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import { VIS_EMPTY_CLASS, VIS_EMPTY_FILL_CLASS } from "./vis/VisFrame";
import { formatSignedPct, isFiniteNumber, robustScaleMax } from "./vis/visScale";

export { formatSignedPct as formatTrendChange } from "./vis/visScale";

export type MaState = "above" | "below" | "null";
export type TrendFilter = "all" | "3/3" | "2+" | "below200";

export const MA_PERIODS = [20, 50, 200] as const;
export const TREND_ROW_LIMIT = 150;
/** Hard ceiling for the incremental reveal — beyond this the matrix stops growing. */
export const TREND_ROW_MAX = 600;

export const TREND_FILTERS: ReadonlyArray<{ value: TrendFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "3/3", label: "3/3" },
  { value: "2+", label: "2+" },
  { value: "below200", label: "below 200" },
];

export interface TrendAlignmentRow {
  symbol: string;
  /** Company name when the row carries one, else the bare display symbol. */
  name: string;
  /** TradingView logoid (slug) for the stored logo; null when absent. */
  logoid: string | null;
  /** Finite day change in percent; null when the source has no quote. */
  change: number | null;
  /** MA states in MA_PERIODS order: 20-day, 50-day, 200-day. */
  states: MaState[];
  /** How many MAs the close sits above; a missing MA counts as neither. */
  count: number;
  label: string;
  /** False when all three MAs are missing — there is nothing to align. */
  hasData: boolean;
  close: number | null;
  sma200: number | null;
  /** ((close − sma200) / sma200) × 100; null when either leg is unusable. */
  dist200: number | null;
  /** Effective cap for chart size/logo rank (₹ Cr; USD rows converted). */
  cap: number | null;
}

export type TrendViewMode = "chart" | "table";
/** Local-storage key for the Chart/Table choice; absent/invalid reads as chart. */
export const TREND_VIEW_STORAGE_KEY = "trend-alignment-view";
export const TREND_VIEW_OPTIONS: ReadonlyArray<{ value: TrendViewMode; label: string }> = [
  { value: "chart", label: "Chart" },
  { value: "table", label: "Table" },
];

export function normalizeTrendView(raw: unknown): TrendViewMode {
  return raw === "table" ? "table" : "chart";
}

export function readTrendViewPreference(): TrendViewMode {
  try {
    return normalizeTrendView(
      typeof localStorage !== "undefined" ? localStorage.getItem(TREND_VIEW_STORAGE_KEY) : null,
    );
  } catch {
    // Storage can throw in private modes; the chart default still applies.
    return "chart";
  }
}

export function writeTrendViewPreference(view: TrendViewMode): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(TREND_VIEW_STORAGE_KEY, view);
  } catch {
    // A failed write only loses persistence for this session.
  }
}

const EMPTY: MarketRow[] = [];

const finite = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function maState(close: number | null | undefined, ma: number | null | undefined): MaState {
  const price = finite(close);
  const average = finite(ma);
  if (price === null || average === null) return "null";
  return price > average ? "above" : "below";
}

/** % distance of close vs SMA200; null when either leg is missing/non-finite or SMA200 ≤ 0. */
export function trendDist200Pct(
  close: number | null | undefined,
  sma200: number | null | undefined,
): number | null {
  const price = finite(close);
  const average = finite(sma200);
  if (price === null || average === null || average <= 0) return null;
  const dist = ((price - average) / average) * 100;
  return Number.isFinite(dist) ? dist : null;
}

/**
 * Cap used for chart area and logo rank. This is the marketCapCr field the
 * RSI×ADX/Swing scatters already size by; USD rows carry marketCapUsdB with
 * marketCapCr null (see MarketRow), so those convert at ~₹8,300 Cr per $1B —
 * only relative ranking within one universe matters, and a USD-only set
 * scales uniformly under that factor.
 */
const USD_B_TO_CR = 8300;
export function trendCapOf(row: MarketRow): number | null {
  const cr = finite(row?.marketCapCr);
  if (cr !== null && cr > 0) return cr;
  const usdB = finite(row?.marketCapUsdB);
  if (usdB !== null && usdB > 0) return usdB * USD_B_TO_CR;
  return null;
}

export function toAlignmentRow(row: MarketRow): TrendAlignmentRow {
  const states = MA_PERIODS.map((period) =>
    maState(row?.close, row?.[`sma${period}` as "sma20" | "sma50" | "sma200"]),
  );
  const count = states.filter((state) => state === "above").length;
  const symbol = typeof row?.symbol === "string" ? row.symbol : "";
  const close = finite(row?.close);
  const sma200 = finite(row?.sma200);
  return {
    symbol,
    name:
      typeof row?.name === "string" && row.name.trim() !== "" ? row.name : displaySymbol(symbol),
    logoid: typeof row?.logoid === "string" ? row.logoid : null,
    change: finite(row?.change),
    states,
    count,
    label: `${count}/${MA_PERIODS.length}`,
    hasData: states.some((state) => state !== "null"),
    close,
    sma200,
    dist200: trendDist200Pct(close, sma200),
    cap: trendCapOf(row),
  };
}

/** Count desc, then 1D change desc; symbol breaks ties so the order is stable. */
export function sortTrendRows(rows: TrendAlignmentRow[]): TrendAlignmentRow[] {
  const changeOf = (value: number | null) => (value === null ? Number.NEGATIVE_INFINITY : value);
  return [...(rows ?? [])].sort(
    (a, b) =>
      b.count - a.count ||
      changeOf(b.change) - changeOf(a.change) ||
      String(a.symbol ?? "").localeCompare(String(b.symbol ?? "")),
  );
}

export function filterTrendRows(rows: TrendAlignmentRow[], filter: TrendFilter): TrendAlignmentRow[] {
  const safe = rows ?? [];
  switch (filter) {
    case "3/3":
      return safe.filter((row) => row.count === MA_PERIODS.length);
    case "2+":
      return safe.filter((row) => row.count >= 2);
    // "below 200" is the bearish leg: close at or under the 200-day average.
    case "below200":
      return safe.filter((row) => row.states[MA_PERIODS.length - 1] === "below");
    default:
      return safe;
  }
}

export function trendDotColor(state: MaState): string {
  if (state === "above") return VIZ_UP;
  if (state === "below") return VIZ_DOWN;
  return VIZ_MUTED;
}

/** Tier ink for breadth bars/headers: majority-above tiers read bullish. */
export function tierColor(count: number): string {
  return count >= 2 ? VIZ_UP : VIZ_DOWN;
}

export function tierOpacity(count: number): number {
  return count === 3 || count === 0 ? 1 : 0.55;
}

const stateLabel = (state: MaState) => (state === "null" ? "n/a" : state);

function changeColor(value: number | null): string {
  if (value === null) return VIZ_MUTED;
  return value > 0 ? VIZ_UP : value < 0 ? VIZ_DOWN : VIZ_TEXT;
}

/** Alignment-count ink: 0/3 red → 3/3 green over the shared P&L ramp stops. */
export function trendCountColor(count: number): string {
  if (count >= 3) return VIZ_UP;
  if (count === 2) return VIZ_SCALE_PNL[6]!;
  if (count === 1) return VIZ_SCALE_PNL[2]!;
  return VIZ_DOWN;
}

export const TREND_CHART_FIXED_SIZE = 10;
export const TREND_POINT_MIN_SIZE = 7;
export const TREND_POINT_MAX_SIZE = 26;
/** Circles sit under the opaque logo overlay; a slight fade keeps both readable. */
export const TREND_CIRCLE_OPACITY = 0.85;
/**
 * Logo overlay rule, mirroring RSI×ADX: the TREND_LOGO_LIMIT largest caps with
 * a valid logoid draw over their circles, density managed only by rank tiers
 * (1–40: 18px, 41–150: 14px, 151+: 11px; narrower under 480px). Unlike RSI×ADX
 * the circle set is every eligible filtered row — the filter chips already
 * bound it — so the cap gates logos only, never plotted points.
 */
export const TREND_LOGO_LIMIT = 300;
export const TREND_LOGO_LARGE_LIMIT = 40;
export const TREND_LOGO_MID_LIMIT = 150;
export const TREND_LOGO_SIZE_LARGE = 18;
export const TREND_LOGO_SIZE_SMALL = 14;
export const TREND_LOGO_SIZE_MIN = 11;
export const TREND_LOGO_SIZE_LARGE_NARROW = 14;
export const TREND_LOGO_SIZE_SMALL_NARROW = 10;
export const TREND_LOGO_SIZE_MIN_NARROW = 8;
export const TREND_NARROW_WIDTH = 480;

const clampNum = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

/** Area ∝ √cap, mirroring the RSI×ADX/Swing √cap sizing; unusable cap gets the fixed marker. */
export function trendPointSize(cap: number | null | undefined, maxCap: number): number {
  if (!isFiniteNumber(cap) || cap <= 0) return TREND_CHART_FIXED_SIZE;
  const peak = isFiniteNumber(maxCap) && maxCap > 0 ? maxCap : cap;
  return (
    TREND_POINT_MIN_SIZE +
    (TREND_POINT_MAX_SIZE - TREND_POINT_MIN_SIZE) * Math.sqrt(clampNum(cap / peak, 0, 1))
  );
}

/** A throwing logos helper must never take the chart down: degrade to no logo. */
function safeLogoid(logoid: unknown): string | null {
  try {
    return hasLogo(logoid) ? logoid.trim() : null;
  } catch {
    return null;
  }
}

export interface TrendScatterPoint {
  name: string;
  sym: string;
  /** Series-1 symbol is always "circle"; logos ride the overlay series. */
  symbol: string;
  symbolSize: number;
  cap: number | null;
  logoid: string | null;
  company: string;
  value: [number, number];
  dist200: number;
  change: number;
  count: number;
  label: string;
  states: MaState[];
  itemStyle: { color: string };
}

/**
 * Chart-eligible rows (finite dist200 and day change) become points; the rest
 * are counted so the footer can disclose them. Input order (the table sort:
 * count desc, then change desc) is preserved in the plotted series.
 */
export function buildTrendScatterPoints(rows: TrendAlignmentRow[]): {
  points: TrendScatterPoint[];
  excludedCount: number;
  total: number;
  /** Bubble-radius peak actually used (robustly capped). */
  sizePeak: number;
  sizeCapped: boolean;
} {
  const all = rows ?? [];
  const eligible = all.filter(
    (row) =>
      row &&
      typeof row.symbol === "string" &&
      row.symbol.trim() !== "" &&
      isFiniteNumber(row.dist200) &&
      isFiniteNumber(row.change),
  );
  const capValues = eligible.map((row) => row.cap ?? 0);
  const maxCap = Math.max(0, ...capValues);
  // √cap is compressive, but one mega-cap still pins every other bubble to the
  // minimum; a robust ceiling keeps the rest distinguishable. The true cap
  // stays on the point (tooltip/table), only the drawn radius is clamped.
  const sizePeak = Math.max(0, robustScaleMax(capValues) ?? 0);
  const points: TrendScatterPoint[] = eligible.map((row) => ({
    name: row.symbol,
    sym: row.symbol,
    symbol: "circle",
    symbolSize: trendPointSize(row.cap, sizePeak),
    cap: row.cap,
    logoid: safeLogoid(row.logoid),
    company: row.name || displaySymbol(row.symbol),
    value: [row.dist200!, row.change!],
    dist200: row.dist200!,
    change: row.change!,
    count: row.count,
    label: row.label,
    states: row.states,
    itemStyle: { color: trendCountColor(row.count) },
  }));
  return {
    points,
    excludedCount: all.length - eligible.length,
    total: all.length,
    sizePeak,
    sizeCapped: sizePeak < maxCap,
  };
}

const escapeHtml = (value: string): string =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => {
    const escaped: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return escaped[ch] ?? ch;
  });

const logoHrefCache = new Map<string, string>();
const resolveLogoHref = (logoid: string): string => {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const key = `${origin}|${logoid}`;
  const cached = logoHrefCache.get(key);
  if (cached !== undefined) return cached;
  const href = origin ? new URL(logoUrl(logoid), origin).href : logoUrl(logoid);
  logoHrefCache.set(key, href);
  return href;
};

/** Axis extent snapped outward to `step`, always spanning 0 so the crosshair is visible. */
function trendAxisExtent(values: number[], step: number): [number, number] {
  const finiteValues = values.filter(isFiniteNumber);
  if (finiteValues.length === 0) return [-step, step];
  const lo = Math.min(0, ...finiteValues);
  const hi = Math.max(0, ...finiteValues);
  const snappedLo = Math.floor(lo / step) * step;
  const snappedHi = Math.ceil(hi / step) * step;
  if (snappedLo === snappedHi) return [snappedLo - step, snappedHi + step];
  return [snappedLo, snappedHi];
}

/** X-axis tick step (%) the full extent and the initial window both snap to. */
export const TREND_X_AXIS_STEP = 5;
/** Below this many plotted points p2/p98 are just min/max — show the full extent. */
export const TREND_X_WINDOW_MIN_POINTS = 20;
/** The initial window always spans at least ±this many percent (when the extent does). */
export const TREND_X_WINDOW_FLOOR = 5;

// Linear-interpolation percentile over an ascending array — same convention as
// percentileOfSorted in MarketMapView (not imported: that module imports this one).
function trendPercentileOfSorted(sorted: number[], p: number): number {
  const rank = p * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (rank - lo);
}

/**
 * Initial X zoom window: p2–p98 of the plotted dist200 values snapped outward
 * to TREND_X_AXIS_STEP, expanded to span 0 with a ±TREND_X_WINDOW_FLOOR guard,
 * then clamped inside the full extent. A +40% outlier therefore stays in the
 * data (and reachable via slider/zoom) without stretching the opening view.
 * Small/empty inputs fall back to the full extent.
 */
export function trendInitialXWindow(
  values: readonly number[],
  fullExtent: readonly [number, number],
): [number, number] {
  const [fullLo, fullHi] = fullExtent;
  const sorted = values.filter(isFiniteNumber).slice().sort((a, b) => a - b);
  if (sorted.length < TREND_X_WINDOW_MIN_POINTS) return [fullLo, fullHi];
  const snappedLo =
    Math.floor(trendPercentileOfSorted(sorted, 0.02) / TREND_X_AXIS_STEP) * TREND_X_AXIS_STEP;
  const snappedHi =
    Math.ceil(trendPercentileOfSorted(sorted, 0.98) / TREND_X_AXIS_STEP) * TREND_X_AXIS_STEP;
  const lo = Math.max(fullLo, Math.min(0, snappedLo, -TREND_X_WINDOW_FLOOR));
  const hi = Math.min(fullHi, Math.max(0, snappedHi, TREND_X_WINDOW_FLOOR));
  return lo < hi ? [lo, hi] : [fullLo, fullHi];
}

/**
 * ECharts re-reads dataZoom start/endValue from settledOption on every merge,
 * so carrying the initial window in poll updates would snap a user's zoom shut
 * (RSI×ADX preserves its window by merge — see RsiAdxCanvas). Strip the window
 * after the first setOption: the opening window (and toolbox/footer restore,
 * which recreates from the first option) keeps the clamped values, while later
 * merges leave the current window untouched.
 */
export function withoutTrendInitialXWindow(
  option: ReturnType<typeof buildTrendOption>,
): ReturnType<typeof buildTrendOption> {
  return {
    ...option,
    dataZoom: option.dataZoom.map((zoom) => {
      if ((zoom as { xAxisIndex?: number }).xAxisIndex !== 0) return zoom;
      const next: Record<string, unknown> = { ...(zoom as Record<string, unknown>) };
      delete next.startValue;
      delete next.endValue;
      return next;
    }),
  } as ReturnType<typeof buildTrendOption>;
}

export const TREND_MARK_LABEL_COLOR =
  contrastRatio(VIZ_MUTED, VIZ_PANEL) >= 4.5 ? VIZ_MUTED : VIZ_TEXT;

/**
 * Pure ECharts option builder. Series 1 is every eligible filtered row as a
 * √cap circle coloured by alignment count; series 2 is the logo overlay for
 * the TREND_LOGO_LIMIT largest caps with a valid logoid (RSI×ADX tiers).
 */
export function buildTrendOption(points: TrendScatterPoint[], narrow = false) {
  const data = points ?? [];
  const logoSizeForRank = (rankIndex: number): number => {
    if (narrow) {
      if (rankIndex < TREND_LOGO_LARGE_LIMIT) return TREND_LOGO_SIZE_LARGE_NARROW;
      if (rankIndex < TREND_LOGO_MID_LIMIT) return TREND_LOGO_SIZE_SMALL_NARROW;
      return TREND_LOGO_SIZE_MIN_NARROW;
    }
    if (rankIndex < TREND_LOGO_LARGE_LIMIT) return TREND_LOGO_SIZE_LARGE;
    if (rankIndex < TREND_LOGO_MID_LIMIT) return TREND_LOGO_SIZE_SMALL;
    return TREND_LOGO_SIZE_MIN;
  };
  const rankedByCap = [...data].sort(
    (a, b) =>
      (b.cap ?? 0) - (a.cap ?? 0) ||
      Math.abs(b.change) - Math.abs(a.change) ||
      a.sym.localeCompare(b.sym),
  );
  const logoData: TrendScatterPoint[] = rankedByCap.flatMap((point, rankIndex) => {
    if (rankIndex >= TREND_LOGO_LIMIT || !point.logoid) return [];
    let href: string;
    try {
      href = resolveLogoHref(point.logoid);
    } catch {
      return [];
    }
    if (!href) return [];
    return [{ ...point, symbol: "image://" + href, symbolSize: logoSizeForRank(rankIndex) }];
  });
  const [xMin, xMax] = trendAxisExtent(
    data.map((point) => point.dist200),
    TREND_X_AXIS_STEP,
  );
  // Opening view is clamped to the bulk (p2–p98); the axis/slider keep the
  // full extent so outliers stay reachable. Y is unchanged/full.
  const [xWindowLo, xWindowHi] = trendInitialXWindow(
    data.map((point) => point.dist200),
    [xMin, xMax],
  );
  const [yMin, yMax] = trendAxisExtent(
    data.map((point) => point.change),
    1,
  );
  const axisLabel = { color: VIZ_MUTED, fontSize: typeSize("micro") };
  const splitLine = { show: true, lineStyle: { color: VIZ_GRID, type: "dashed" as const } };
  const markLabel = {
    show: true,
    color: TREND_MARK_LABEL_COLOR,
    fontSize: typeSize("micro"),
    backgroundColor: VIZ_PANEL,
    padding: [2, 4] as [number, number],
    borderRadius: 4,
  };
  return {
    backgroundColor: VIZ_BG,
    animation: false,
    grid: { left: 16, right: 12, top: 24, bottom: 48, containLabel: true },
    dataZoom: [
      {
        type: "inside",
        xAxisIndex: 0,
        // Seed only: the axis keeps its full extent, so the slider/wheel can
        // still reveal outliers beyond this percentile window.
        startValue: xWindowLo,
        endValue: xWindowHi,
        zoomOnMouseWheel: true,
        moveOnMouseMove: true,
        moveOnMouseWheel: false,
        preventDefaultMouseMove: true,
      },
      {
        type: "inside",
        yAxisIndex: 0,
        zoomOnMouseWheel: true,
        moveOnMouseMove: true,
        moveOnMouseWheel: false,
        preventDefaultMouseMove: true,
      },
      {
        type: "slider",
        xAxisIndex: 0,
        startValue: xWindowLo,
        endValue: xWindowHi,
        height: 18,
        bottom: 6,
        showDetail: false,
        brushSelect: false,
        borderColor: VIZ_GRID,
        fillerColor: alpha(VIZ_MUTED, 0.15),
        handleStyle: { color: VIZ_MUTED, borderColor: VIZ_GRID },
        textStyle: { color: VIZ_MUTED, fontSize: typeSize("micro") },
      },
    ],
    toolbox: {
      right: 8,
      top: 2,
      itemSize: 14,
      itemGap: 6,
      feature: {
        restore: {
          title: "Reset view",
          iconStyle: { borderColor: VIZ_MUTED },
        },
      },
    },
    tooltip: {
      trigger: "item",
      backgroundColor: VIZ_PANEL,
      borderColor: VIZ_GRID,
      textStyle: { color: VIZ_TEXT, fontSize: typeSize("micro") },
      formatter: (params: { data?: TrendScatterPoint }) => {
        const point = params?.data;
        if (!point) return "";
        const maText = MA_PERIODS.map(
          (period, index) => `${period}D ${stateLabel(point.states[index] ?? "null")}`,
        ).join(" · ");
        return (
          `<b>${escapeHtml(displaySymbol(point.sym))}</b> · ${escapeHtml(point.company)}` +
          `<br/>${escapeHtml(point.label)} above · ${escapeHtml(maText)}` +
          `<br/>vs SMA200 ${formatSignedPct(point.dist200)} · 1D ${formatSignedPct(point.change)}`
        );
      },
    },
    xAxis: {
      type: "value",
      min: xMin,
      max: xMax,
      name: "Close vs SMA200 %",
      nameLocation: "middle",
      nameGap: 22,
      nameTextStyle: axisLabel,
      axisLabel: { ...axisLabel, formatter: "{value}%" },
      axisLine: { lineStyle: { color: VIZ_GRID } },
      splitLine,
    },
    yAxis: {
      type: "value",
      min: yMin,
      max: yMax,
      name: "1D change %",
      nameLocation: "middle",
      nameGap: 18,
      nameTextStyle: axisLabel,
      axisLabel: { ...axisLabel, margin: 28 },
      axisLine: { lineStyle: { color: VIZ_GRID } },
      splitLine,
    },
    series: [
      {
        id: "trend-chart-points",
        type: "scatter",
        data,
        itemStyle: { opacity: TREND_CIRCLE_OPACITY },
        emphasis: { scale: 1.35, itemStyle: { opacity: 1 } },
        label: { show: false },
        clip: false,
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: VIZ_GRID, type: "dashed" as const, width: 1 },
          label: markLabel,
          data: [
            {
              xAxis: 0,
              label: {
                formatter: "at SMA200",
                position: "insideEndTop" as const,
                rotate: 0,
                align: "left" as const,
              },
            },
            { yAxis: 0, label: { show: false } },
          ],
        },
      },
      {
        id: "trend-chart-logos",
        type: "scatter",
        data: logoData,
        z: 10,
        clip: false,
        label: { show: false },
        emphasis: { scale: 1.25 },
      },
    ],
  };
}

type TrendClickParams = { data?: TrendScatterPoint };

/** Owns the ECharts instance; the option builder stays pure for tests. */
function TrendScatterCanvas(props: {
  option: ReturnType<typeof buildTrendOption>;
  onSymbolClick?: (symbol: string) => void;
  onWidthChange?: (width: number) => void;
  onChartReady?: (chart: any) => void;
}) {
  let chartEl: HTMLDivElement | undefined;
  let chart: any = null;
  // True once the mount setOption (carrying the initial X window) has run:
  // later merges strip start/endValue so poll ticks preserve the live window,
  // matching the RSI×ADX merge precedent (RsiAdxCanvas).
  let initialWindowApplied = false;
  let disposed = false;
  let resizeFrame = 0;
  let observer: ResizeObserver | null = null;

  const handleClick = (params: TrendClickParams) => {
    const symbol = params?.data?.sym ?? params?.data?.name;
    if (typeof symbol === "string" && symbol !== "circle") {
      props.onSymbolClick?.(symbol);
    }
  };

  onMount(() => {
    if (chartEl && chartEl.clientWidth > 0) {
      props.onWidthChange?.(chartEl.clientWidth);
    }
    void loadEchartsMini().then((lib) => {
      if (disposed || !lib || !chartEl) return;
      chart = lib.init(chartEl, undefined, { renderer: "canvas" });
      chart.setOption(props.option);
      initialWindowApplied = true;
      props.onChartReady?.(chart);
      if (props.onSymbolClick) chart.on("click", handleClick);
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver((entries) => {
          const rect = entries[entries.length - 1]?.contentRect;
          if (!rect || rect.width <= 0 || rect.height <= 0) return;
          props.onWidthChange?.(rect.width);
          if (resizeFrame) return;
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = 0;
            chart?.resize();
          });
        });
        observer.observe(chartEl);
      }
    });
  });

  createEffect(() => {
    const next = props.option;
    chart?.setOption(initialWindowApplied ? withoutTrendInitialXWindow(next) : next);
  });

  onCleanup(() => {
    disposed = true;
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    observer?.disconnect();
    observer = null;
    props.onChartReady?.(null);
    chart?.dispose();
    chart = null;
  });

  return (
    <Box className="relative flex-1 min-w-0 min-h-0 flex p-2" style={{ "min-height": "320px" }}>
      <div
        ref={(el) => (chartEl = el)}
        data-testid="trend-chart-canvas"
        style={{ height: "100%", width: "100%" }}
      />
    </Box>
  );
}

/**
 * A row is a native button so Enter/Space open the chart and a screen reader
 * announces the symbol; the dots carry text alternatives, not colour alone.
 */
export function TrendAlignmentView(props: VisRenderProps) {
  const [filter, setFilter] = createSignal<TrendFilter>("all");
  const [limit, setLimit] = createSignal(TREND_ROW_LIMIT);
  // Chart is the default form; the Table choice persists across reloads.
  // (Sibling Market→Vis controls such as the heatmap group/logo toggles are
  // session-only signals in MarketMapView — no localStorage precedent there;
  // the brief's fallback key is used so a Table pick survives a reload.)
  const [view, setView] = createSignal<TrendViewMode>(readTrendViewPreference());
  const selectView = (value: string) => {
    const next = normalizeTrendView(value);
    setView(next);
    writeTrendViewPreference(next);
  };
  const isChart = createMemo(() => view() === "chart");
  const [narrow, setNarrow] = createSignal(false);
  const [chartInstance, setChartInstance] = createSignal<any>(null);
  const resetChartView = () => {
    chartInstance()?.dispatchAction?.({ type: "restore" });
  };

  const aligned = createMemo(() =>
    sortTrendRows(
      (props.rows ?? EMPTY)
        .map(toAlignmentRow)
        .filter((row) => row.hasData && row.symbol.trim() !== ""),
    ),
  );
  const filtered = createMemo(() => filterTrendRows(aligned(), filter()));
  const shown = createMemo(() => filtered().slice(0, limit()));
  const chartBuilt = createMemo(() => buildTrendScatterPoints(filtered()));
  // Poll ticks arrive as fresh arrays; cache the option by a value signature
  // (as RSI×ADX/Swing do) so identical polls do not re-run setOption.
  let optionCache: { signature: string; option: ReturnType<typeof buildTrendOption> } | null =
    null;
  const chartOption = createMemo(() => {
    const points = chartBuilt().points;
    const isNarrow = narrow();
    const signature =
      points
        .map(
          (point) =>
            `${point.sym}|${point.company}|${point.logoid ?? ""}|${point.dist200}|${point.change}|${point.count}|${point.cap ?? ""}`,
        )
        .join("\n") + `|${isNarrow ? "narrow" : "wide"}`;
    if (optionCache && optionCache.signature === signature) return optionCache.option;
    const built = buildTrendOption(points, isNarrow);
    optionCache = { signature, option: built };
    return built;
  });
  const handleChartReady = (instance: any) => {
    setChartInstance(instance ?? null);
  };
  const filterCounts = createMemo(() => {
    const all = aligned();
    return {
      all: all.length,
      "3/3": all.filter((row) => row.count === MA_PERIODS.length).length,
      "2+": all.filter((row) => row.count >= 2).length,
      below200: all.filter((row) => row.states[MA_PERIODS.length - 1] === "below").length,
    } as Record<TrendFilter, number>;
  });
  const breadth = createMemo(() => {
    const all = aligned();
    const byCount = [0, 0, 0, 0];
    const aboveMa = [0, 0, 0];
    for (const row of all) {
      byCount[row.count] = (byCount[row.count] ?? 0) + 1;
      row.states.forEach((state, index) => {
        if (state === "above") aboveMa[index] = (aboveMa[index] ?? 0) + 1;
      });
    }
    return { total: all.length, byCount, aboveMa };
  });
  const groups = createMemo(() => {
    const totals = new Map<number, number>();
    for (const row of filtered()) totals.set(row.count, (totals.get(row.count) ?? 0) + 1);
    const out: Array<{ count: number; total: number; rows: TrendAlignmentRow[] }> = [];
    for (const row of shown()) {
      const last = out[out.length - 1];
      if (last && last.count === row.count) last.rows.push(row);
      else out.push({ count: row.count, total: totals.get(row.count) ?? 0, rows: [row] });
    }
    return out;
  });
  const hasMore = () => limit() < Math.min(filtered().length, TREND_ROW_MAX);
  const atCeiling = () => limit() >= TREND_ROW_MAX;
  const countTitle = () =>
    `Showing ${shown().length} of ${filtered().length} · visible cap ${limit()} (max ${TREND_ROW_MAX}). ` +
    (hasMore()
      ? `Use Load more to reveal the next ${TREND_ROW_LIMIT} matches.`
      : atCeiling()
        ? `The ${TREND_ROW_MAX}-row ceiling is reached; narrow the filter to see a different slice.`
        : "All matches are shown.");
  const selectFilter = (value: TrendFilter) => {
    setFilter(value);
    setLimit(TREND_ROW_LIMIT);
  };

  return (
    <Box
      className="w-full flex-1 min-w-0 min-h-0 flex flex-col"
      data-testid="trend-alignment-view"
      style={{ "background-color": VIZ_BG, color: VIZ_TEXT }}
    >
      <ToolbarRow
        gap={8}
        wrap
        className="px-2 min-h-10 py-1 flex-shrink-0"
        style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
        data-testid="trend-toolbar"
      >
        {/* Four nowrap chips cannot be clipped: at 390 the track scrolls inside
            its own bounded cell so no filter (or the count below) disappears. */}
        <Box
          className="flex items-center gap-2 min-w-0 flex-1 overflow-x-auto"
          data-testid="trend-filters"
        >
          <For each={TREND_FILTERS}>
            {(chip) => (
              <button
                type="button"
                data-testid={`trend-filter-${chip.value}`}
                aria-pressed={filter() === chip.value}
                className={`h-6 shrink-0 rounded px-2 text-ui-micro font-semibold whitespace-nowrap ${
                  filter() === chip.value
                    ? "border border-fin-primary bg-fin-primary/12 text-fin-primary"
                    : "border border-fin-border text-fin-text-muted hover:text-fin-text"
                }`}
                onClick={() => selectFilter(chip.value)}
              >
                {chip.label} · {filterCounts()[chip.value]}
              </button>
            )}
          </For>
        </Box>
        <SegmentedControl
          size="xs"
          value={view()}
          data={TREND_VIEW_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
          onChange={selectView}
          aria-label="Trend alignment view"
          data-testid="trend-view-toggle"
          className="shrink-0"
        />
      </ToolbarRow>

      <Box
        className={
          breadth().total > 0
            ? "grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px]"
            : "grid min-h-0 flex-1 grid-cols-1"
        }
      >
        <Box className="flex min-h-0 min-w-0 flex-col">
          <Show when={!isChart()}>
          <Box
            className="w-full flex-shrink-0"
            style={{ "border-bottom": `1px solid ${VIZ_GRID}` }}
            data-testid="trend-head"
          >
            <Box className="flex w-full min-w-0 items-center gap-2 px-2 h-8">
              <Text size="xs" c="dimmed" className="flex-1 min-w-0">
                Symbol
              </Text>
              <Box className="flex w-[120px] shrink-0 items-center" aria-hidden="true">
                <For each={MA_PERIODS}>
                  {(period) => (
                    <Text size="xs" c="dimmed" span className="w-10 text-center font-mono">
                      {period}
                    </Text>
                  )}
                </For>
              </Box>
              <Text size="xs" c="dimmed" className="w-[76px] shrink-0 text-center">
                Align
              </Text>
              <Text size="xs" c="dimmed" className="w-16 shrink-0 text-right">
                1D
              </Text>
            </Box>
          </Box>
          </Show>

      <Show when={isChart()} fallback={
        <>
      <Show
        when={aligned().length > 0}
        fallback={
          <Box className={VIS_EMPTY_CLASS} data-testid="trend-empty">
            <Text size="sm" c="dimmed">
              No moving-average data.
            </Text>
          </Box>
        }
      >
        <Show
          when={shown().length > 0}
          fallback={
            <Box className={VIS_EMPTY_CLASS} data-testid="trend-empty-filter">
              <Text size="sm" c="dimmed">
                No stocks match this filter.
              </Text>
            </Box>
          }
        >
          <Box
            className="w-full flex-1 min-w-0 min-h-0 overflow-y-auto overflow-x-auto"
            data-testid="trend-scroll"
          >
            <For each={groups()}>
              {(group) => (
                <Box>
                  <Box
                    className="sticky top-0 z-10 flex items-center gap-2 px-2 py-1.5"
                    style={{
                      "border-bottom": `1px solid ${VIZ_GRID}`,
                      "background-color": VIZ_PANEL,
                    }}
                    data-testid={`trend-group-${group.count}`}
                  >
                    <Text
                      size="xs"
                      span
                      className="font-mono font-semibold"
                      style={{ color: group.count >= 2 ? VIZ_UP : VIZ_DOWN }}
                    >
                      {group.count}/3
                    </Text>
                    <Text size="xs" c="dimmed" span>
                      {group.count === 3
                        ? "full alignment"
                        : group.count === 2
                          ? "majority above"
                          : group.count === 1
                            ? "mostly below"
                            : "none above"}
                    </Text>
                    <Box className="flex-1" />
                    <Text size="xs" c="dimmed" span className="font-mono tabular-nums">
                      {group.total}
                    </Text>
                  </Box>
                  <For each={group.rows}>
              {(item) => (
                <Box
                  component="button"
                  type="button"
                  data-testid="trend-row"
                  data-symbol={item.symbol}
                  className="w-full min-w-0 flex items-center gap-2 px-2 py-1 text-left hover:bg-fin-surface-alt focus-visible:outline-none focus-visible:ring-1"
                  style={{ "border-bottom": `1px solid ${VIZ_GRID}`, color: VIZ_TEXT, cursor: "pointer" }}
                  onClick={() => props.onSymbolClick?.(item.symbol)}
                >
                  <SymbolAvatar
                    symbol={item.symbol}
                    name={displaySymbol(item.symbol)}
                    logo={hasLogo(item.logoid) ? undefined : symbolLogoUrl(displaySymbol(item.symbol))}
                    logoid={item.logoid ?? undefined}
                    size={18}
                  />
                  <Text
                    size="xs"
                    span
                    className="min-w-0 flex-1 truncate font-mono"
                    data-testid="trend-symbol"
                    title={displaySymbol(item.symbol)}
                  >
                    {displaySymbol(item.symbol)}
                  </Text>
                  <Box className="flex shrink-0 w-[120px]">
                    <For each={MA_PERIODS}>
                      {(period, index) => {
                        const state = () => item.states[index()];
                        return (
                          <Box className="flex w-10 justify-center">
                            <Box
                              component="span"
                              role="img"
                              data-testid="trend-dot"
                              data-ma={period}
                              data-state={state()}
                              aria-label={`${period}-day ${stateLabel(state())}`}
                              title={`${period}-day ${stateLabel(state())}`}
                              className="flex h-6 w-8 shrink-0 items-center justify-center rounded-md"
                              style={{
                                "background-color": trendDotColor(state()),
                                opacity: state() === "null" ? 0.35 : 1,
                                color: VIZ_BG,
                              }}
                            >
                              <span className="text-xs font-bold leading-none">
                                {state() === "above" ? "+" : state() === "below" ? "−" : "·"}
                              </span>
                            </Box>
                          </Box>
                        );
                      }}
                    </For>
                  </Box>
                  <Box className="flex w-[76px] shrink-0 items-center justify-end gap-2">
                    <Box className="flex items-center gap-[3px]" aria-hidden="true">
                      <For each={MA_PERIODS}>
                        {(_, segIndex) => (
                          <Box
                            className="h-1.5 w-2.5 rounded-[2px]"
                            style={{
                              "background-color": segIndex() < item.count ? VIZ_UP : VIZ_GRID,
                            }}
                          />
                        )}
                      </For>
                    </Box>
                    <Text
                      size="xs"
                      span
                      className="w-8 shrink-0 text-right font-mono tabular-nums"
                      data-testid="trend-count"
                    >
                      {item.label}
                    </Text>
                  </Box>
                  <Box className="flex w-16 shrink-0 justify-end">
                    <Text
                      size="xs"
                      span
                      data-testid="trend-change"
                      className="shrink-0 rounded px-1.5 py-0.5 text-right font-mono tabular-nums"
                      style={{
                        color: changeColor(item.change),
                        "background-color":
                          item.change === null || item.change === 0
                            ? "transparent"
                            : item.change > 0
                              ? `${VIZ_UP}1f`
                              : `${VIZ_DOWN}1f`,
                      }}
                    >
                      {formatSignedPct(item.change)}
                    </Text>
                  </Box>
                </Box>
              )}
                  </For>
                </Box>
              )}
            </For>
          </Box>
        </Show>
      </Show>
        </>
      }>
        <Show
          when={aligned().length > 0}
          fallback={
            <Box className={VIS_EMPTY_CLASS} data-testid="trend-empty">
              <Text size="sm" c="dimmed">
                No moving-average data.
              </Text>
            </Box>
          }
        >
          <Show
            when={chartBuilt().points.length > 0}
            fallback={
              <Show
                when={filtered().length === 0}
                fallback={
                  <Box className={VIS_EMPTY_FILL_CLASS} data-testid="trend-chart-empty">
                    <Text size="sm" c="dimmed">
                      No stocks with close, SMA200 and 1D change for this filter.
                    </Text>
                  </Box>
                }
              >
                <Box className={VIS_EMPTY_CLASS} data-testid="trend-empty-filter">
                  <Text size="sm" c="dimmed">
                    No stocks match this filter.
                  </Text>
                </Box>
              </Show>
            }
          >
            <TrendScatterCanvas
              option={chartOption()}
              onSymbolClick={props.onSymbolClick}
              onWidthChange={(width) => setNarrow(width <= TREND_NARROW_WIDTH)}
              onChartReady={handleChartReady}
            />
          </Show>
        </Show>
      </Show>

          <ToolbarRow
            gap={8}
            className="px-2 h-8 flex-shrink-0"
            style={{ "border-top": `1px solid ${VIZ_GRID}` }}
            data-testid="trend-footer"
          >
            <Show
              when={isChart()}
              fallback={
                <>
                  <Text
                    size="xs"
                    c="dimmed"
                    className="min-w-0 truncate"
                    title={countTitle()}
                    data-testid="trend-showing"
                  >
                    showing {shown().length} of {filtered().length}
                  </Text>
                  <Box className="flex-1 min-w-0" />
                  <Show when={hasMore()}>
                    <button
                      type="button"
                      data-testid="trend-load-more"
                      className="h-6 shrink-0 whitespace-nowrap rounded border border-fin-border px-2 text-ui-micro font-semibold text-fin-text hover:text-fin-primary"
                      onClick={() => setLimit((value) => Math.min(value + TREND_ROW_LIMIT, TREND_ROW_MAX))}
                    >
                      Load more
                    </button>
                  </Show>
                </>
              }
            >
              <Text
                size="xs"
                c="dimmed"
                className="min-w-0 truncate"
                title={countTitle()}
                data-testid="trend-showing"
              >
                plotted {chartBuilt().points.length} of {filtered().length} filtered
              </Text>
              <Show when={chartBuilt().excludedCount > 0}>
                <Text
                  size="xs"
                  c="dimmed"
                  className="min-w-0 truncate"
                  data-testid="trend-chart-excluded"
                >
                  excluded {chartBuilt().excludedCount} · missing close/SMA200/1D change
                </Text>
              </Show>
              <Box className="flex-1 min-w-0" />
              <button
                type="button"
                data-testid="trend-chart-zoom-reset"
                aria-label="Reset zoom"
                title="Reset view"
                onClick={resetChartView}
                className="h-6 shrink-0 whitespace-nowrap rounded border border-fin-border px-2 text-ui-micro font-semibold text-fin-text hover:text-fin-primary"
              >
                Reset view
              </button>
            </Show>
          </ToolbarRow>
        </Box>

        <Show when={breadth().total > 0}>
          <Box
            className="max-h-72 min-h-0 overflow-y-auto border-t px-3 py-3 lg:max-h-none lg:border-l lg:border-t-0"
            style={{ "border-color": VIZ_GRID }}
            data-testid="trend-rail"
          >
            <Text size="xs" c="dimmed" span className="font-semibold tracking-wide">
              ALIGNMENT BREADTH
            </Text>
            <Box className="mt-2 flex flex-col gap-1.5">
              <For each={[3, 2, 1, 0]}>
                {(count) => (
                  <Box className="flex items-center gap-2">
                    <Text
                      size="xs"
                      span
                      className="w-8 shrink-0 font-mono font-semibold"
                      style={{ color: tierColor(count) }}
                    >
                      {count}/3
                    </Text>
                    <Box
                      className="h-2 min-w-0 flex-1 overflow-hidden rounded-full"
                      style={{ "background-color": VIZ_GRID }}
                      role="img"
                      aria-label={`${count}/3: ${breadth().byCount[count] ?? 0} stocks`}
                    >
                      <Box
                        className="h-full rounded-full"
                        style={{
                          width: `${breadth().total ? (((breadth().byCount[count] ?? 0) / breadth().total) * 100).toFixed(1) : 0}%`,
                          "background-color": tierColor(count),
                          opacity: tierOpacity(count),
                        }}
                      />
                    </Box>
                    <Text size="xs" c="dimmed" span className="w-16 shrink-0 text-right font-mono tabular-nums">
                      {breadth().byCount[count] ?? 0} ·{" "}
                      {breadth().total
                        ? Math.round(((breadth().byCount[count] ?? 0) / breadth().total) * 100)
                        : 0}
                      %
                    </Text>
                  </Box>
                )}
              </For>
            </Box>

            <Box className="my-3" style={{ "border-top": `1px solid ${VIZ_GRID}` }} />
            <Text size="xs" c="dimmed" span className="font-semibold tracking-wide">
              MA BREADTH — SHARE ABOVE
            </Text>
            <Box className="mt-2 flex flex-col gap-1.5">
              <For each={MA_PERIODS}>
                {(period, index) => (
                  <Box className="flex items-center gap-2">
                    <Text size="xs" span className="w-8 shrink-0 font-mono">
                      {period}D
                    </Text>
                    <Box
                      className="h-2 min-w-0 flex-1 overflow-hidden rounded-full"
                      style={{ "background-color": VIZ_GRID }}
                      role="img"
                      aria-label={`${period}-day above: ${breadth().aboveMa[index()] ?? 0} stocks`}
                    >
                      <Box
                        className="h-full rounded-full"
                        style={{
                          width: `${breadth().total ? (((breadth().aboveMa[index()] ?? 0) / breadth().total) * 100).toFixed(1) : 0}%`,
                          "background-color": VIZ_UP,
                        }}
                      />
                    </Box>
                    <Text size="xs" c="dimmed" span className="w-16 shrink-0 text-right font-mono tabular-nums">
                      {breadth().total
                        ? Math.round(((breadth().aboveMa[index()] ?? 0) / breadth().total) * 100)
                        : 0}
                      %
                    </Text>
                  </Box>
                )}
              </For>
            </Box>

            <Box className="my-3" style={{ "border-top": `1px solid ${VIZ_GRID}` }} />
            <Text size="xs" c="dimmed" span className="font-semibold tracking-wide">
              HOW TO READ
            </Text>
            <Box className="mt-2 flex flex-col gap-1.5">
              <Show
                when={isChart()}
                fallback={
                  <>
                    <Box className="flex items-center gap-2">
                      <Box className="h-4 w-6 shrink-0 rounded" style={{ "background-color": VIZ_UP }} />
                      <Text size="xs" c="dimmed">close above MA</Text>
                    </Box>
                    <Box className="flex items-center gap-2">
                      <Box className="h-4 w-6 shrink-0 rounded" style={{ "background-color": VIZ_DOWN }} />
                      <Text size="xs" c="dimmed">close below MA</Text>
                    </Box>
                    <Box className="flex items-center gap-2">
                      <Box
                        className="h-4 w-6 shrink-0 rounded"
                        style={{ "background-color": VIZ_MUTED, opacity: 0.35 }}
                      />
                      <Text size="xs" c="dimmed">no data (n/a)</Text>
                    </Box>
                  </>
                }
              >
                <For each={[3, 2, 1, 0]}>
                  {(count) => (
                    <Box className="flex items-center gap-2">
                      <Box
                        className="h-4 w-6 shrink-0 rounded"
                        style={{ "background-color": trendCountColor(count) }}
                      />
                      <Text size="xs" c="dimmed">{count}/3 above</Text>
                    </Box>
                  )}
                </For>
              </Show>
            </Box>
            <Show
              when={isChart()}
              fallback={
                <Text size="xs" c="dimmed" className="mt-2 block leading-relaxed">
                  Cells left to right: 20D, 50D, 200D. Sorted by alignment, then 1D change.
                </Text>
              }
            >
              <Text size="xs" c="dimmed" className="mt-2 block leading-relaxed">
                Chart points: x is close vs SMA200 %, y is 1D change %, colour is the alignment
                count (0/3 red → 3/3 green) and area is √market cap.
              </Text>
            </Show>
          </Box>
        </Show>
      </Box>

      <Box
        className="flex flex-wrap items-center gap-2 px-2 min-h-8 py-1 flex-shrink-0"
        style={{ "border-top": `1px solid ${VIZ_GRID}`, "background-color": VIZ_PANEL }}
        data-testid="trend-legend"
      >
        <Show
          when={isChart()}
          fallback={
            <>
        <Text
          size="xs"
          span
          c="dimmed"
          className="hidden sm:block whitespace-nowrap"
          title="sorted by alignment, then 1D"
        >
          sorted by alignment, then 1D
        </Text>
        <For each={["above", "below", "null"] as MaState[]}>
          {(state) => (
            <Box className="flex items-center gap-1">
              <Box
                component="span"
                className="size-2 rounded-full"
                style={{ "background-color": trendDotColor(state) }}
              />
              <Text size="xs" c="dimmed">
                {stateLabel(state)}
              </Text>
            </Box>
          )}
        </For>
        <Box className="flex items-center gap-1" aria-hidden="true">
          <For each={MA_PERIODS}>
            {(_, segIndex) => (
              <Box
                className="h-1.5 w-2.5 rounded-[2px]"
                style={{ "background-color": segIndex() === 0 ? VIZ_UP : VIZ_GRID }}
              />
            )}
          </For>
          <Text size="xs" c="dimmed">
            alignment
          </Text>
        </Box>
            </>
          }
        >
          <For each={[3, 2, 1, 0]}>
            {(count) => (
              <Box className="flex items-center gap-1">
                <Box
                  component="span"
                  className="size-2 rounded-full"
                  style={{ "background-color": trendCountColor(count) }}
                />
                <Text size="xs" c="dimmed" className="whitespace-nowrap">
                  {count}/3
                </Text>
              </Box>
            )}
          </For>
          <Text size="xs" c="dimmed" className="whitespace-nowrap" data-testid="trend-chart-size-note">
            area ∝ √market cap
            {chartBuilt().sizeCapped ? " (scale capped at p90)" : ""}
          </Text>
          <Text size="xs" c="dimmed" className="whitespace-nowrap">
            x: close vs SMA200 % · y: 1D change %
          </Text>
        </Show>
      </Box>
    </Box>
  );
}

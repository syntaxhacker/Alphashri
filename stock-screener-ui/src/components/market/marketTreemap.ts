import type { HeatmapStock } from "@/api/heatmap";
import {
  formatMarketCap,
  getRawMetricValue,
  type MetricConfig,
} from "@/components/heatmap/heatmapUtils";
import { pickTextColor } from "@/utils/contrast";
import { buildStockTreemapOption, type StockTreemapStyle } from "@/components/heatmap/stockTreemap";
import type { MarketRow } from "@/types/marketScreener";
import { currencyFor, type CurrencyCode } from "@/config/currency";
import { descriptorForCurrency, marketCapOf } from "@/config/marketUniverses";
import {
  BORDER,
  CREAM,
  BROWN_DARK,
  VIRIDIS_STOPS,
  VIZ_SCALE_PNL,
  SURFACE_ALT,
  TEXT,
  TEXT_ON_ACCENT,
} from "@/ui/palette";

export interface MarketTreemapRow extends HeatmapStock {
  rsi: number | null;
  adx: number | null;
  relative_volume: number | null;
  pos_52w: number | null;
  perf_w: number | null;
  perf_1m: number | null;
  logoid?: string | null;
  /** Share volume / traded value carried for turnover sizing (see `rowTurnover`). */
  volume: number | null;
  valueTraded: number | null;
  /** Usable traded value: `valueTraded`, else `volume × close`, else null (missing). */
  turnover: number | null;
}

function num(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) ? value : null;
}

// A bare `.map(toTreemapRow)` hands the array index through as the second
// argument; treat anything non-string as the default currency, not a crash.
const quoteCurrency = (currency?: CurrencyCode): string | undefined =>
  typeof currency === "string" ? currency : undefined;

export function toTreemapRow(row: MarketRow, currency?: CurrencyCode): MarketTreemapRow {
  const safeRow = row ?? ({} as MarketRow);
  const spec = currencyFor(quoteCurrency(currency));
  const cap = marketCapOf(safeRow, descriptorForCurrency(quoteCurrency(currency)));
  return {
    symbol: typeof safeRow.symbol === "string" ? safeRow.symbol : "",
    name: typeof safeRow.name === "string" ? safeRow.name : "",
    sector: typeof safeRow.sector === "string" ? safeRow.sector : "—",
    market_cap: cap != null && cap > 0 ? cap * spec.mcapScale : 0,
    pe_ratio: num(safeRow.peRatio) ?? Number.NaN,
    pb_ratio: num(safeRow.pbRatio),
    dividend_yield: num(safeRow.dividendYield),
    // The market snapshot has no 1-year return. It used to put perf1m here,
    // so a "1Y Return" read was silently a 1-month number.
    perf_1y: null,
    roe: num(safeRow.roe),
    high_52w: num(safeRow.high52w),
    low_52w: num(safeRow.low52w),
    price: num(safeRow.close) ?? Number.NaN,
    change_pct: num(safeRow.change) ?? Number.NaN,
    rsi: num(safeRow.rsi),
    adx: num(safeRow.adx),
    relative_volume: num(safeRow.relativeVolume),
    pos_52w: num(safeRow.pos52w),
    perf_w: num(safeRow.perfW),
    perf_1m: num(safeRow.perf1m),
    logoid: safeRow.logoid,
    volume: num(safeRow.volume),
    valueTraded: num(safeRow.valueTraded),
    turnover: rowTurnover(safeRow),
  };
}

/**
 * Usable traded value for one snapshot row, mirroring the money-flow
 * semantics in `MarketFlowView.sectorFlowFromRows` (backend `_sector_flow`):
 * finite `valueTraded` wins, else finite `volume × close`, else missing.
 * A non-positive product is missing for sizing too — it would size to the
 * same epsilon a missing row gets, so only the tooltip wording differs.
 */
export function rowTurnover(row: {
  valueTraded?: number | null;
  volume?: number | null;
  close?: number | null;
}): number | null {
  const traded = num(row?.valueTraded);
  if (traded != null && traded > 0) return traded;
  const volume = num(row?.volume);
  const close = num(row?.close);
  if (volume != null && close != null && volume > 0 && close > 0) return volume * close;
  return null;
}

/**
 * Every formatter is total: a missing fundamental (TV has no P/E for ~20% of
 * NSE names) must render "—", never throw. `Number.isFinite` is the guard, not
 * `!= null`, because a stale cached snapshot can carry undefined fields.
 */
const dash = "—";

function show(value: unknown, render: (n: number) => string): string {
  return typeof value === "number" && Number.isFinite(value) ? render(value) : dash;
}

const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;

/** The cap tile's unit travels with the currency it was scaled with. */
function marketCapFormatter(currency?: CurrencyCode): (v: number) => string {
  const spec = currencyFor(currency);
  // Keep the shared India formatter for the default path — its compact bands
  // are load-bearing and already agreed with the table's cap column.
  if (spec.code === "INR") return (v) => show(v, formatMarketCap);
  return (v) => show(v, (n) => `${spec.symbol}${spec.compact(n)}`);
}

/**
 * Grouping is a market-map-only concern. `MetricConfig` is shared with
 * HeatmapTreemap/SectorHeatmapView; widen it locally instead so those surfaces
 * keep their byte-identical option shapes.
 */
interface GroupedMetricConfig extends MetricConfig {
  group?: string;
}

/** India stays the default; a US map asks for its own descriptor-backed unit. */
export function marketTreemapMetrics(currency?: CurrencyCode): GroupedMetricConfig[] {
  return [
    { value: "change_pct", label: "Day Change", group: "Momentum", fmt: (v) => show(v, pct) },
    { value: "relative_volume", label: "Rel Volume", group: "Momentum", fmt: (v) => show(v, (n) => `${n.toFixed(1)}x`) },
    { value: "rsi", label: "RSI", group: "Momentum", fmt: (v) => show(v, (n) => n.toFixed(1)) },

    { value: "adx", label: "ADX", group: "Trend", fmt: (v) => show(v, (n) => n.toFixed(1)) },
    // The backend already shapes this as a 0–100 percentage
    // (`snapshot.py`: `(close - low) / (high - low) * 100`), the same unit the
    // table's 52W bar uses. Clamp to that range so a stale/derivative row can
    // never print 150% — and never multiply by 100 here, which would turn a
    // real 81 into 8100%. Only out-of-range rows differ from the raw value.
    {
      value: "pos_52w",
      label: "52W Position",
      group: "Trend",
      fmt: (v) => show(v, (n) => `${Math.max(0, Math.min(100, n)).toFixed(0)}%`),
    },

    { value: "perf_w", label: "1W Return", group: "Performance", fmt: (v) => show(v, pct) },
    { value: "perf_1m", label: "1M Return", group: "Performance", fmt: (v) => show(v, pct) },

    { value: "market_cap", label: "Market Cap", group: "Size", fmt: marketCapFormatter(currency) },

    { value: "pe_ratio", label: "P/E", group: "Valuation", fmt: (v) => show(v, (n) => n.toFixed(1)) },
    { value: "pb_ratio", label: "P/B", group: "Valuation", fmt: (v) => show(v, (n) => n.toFixed(2)) },
    { value: "roe", label: "ROE", group: "Valuation", fmt: (v) => show(v, (n) => `${n.toFixed(1)}%`) },
    { value: "dividend_yield", label: "Div Yield", group: "Valuation", fmt: (v) => show(v, (n) => `${n.toFixed(2)}%`) },
  ];
}

export const MARKET_METRICS: MetricConfig[] = marketTreemapMetrics();

export interface MarketMetricOption {
  value: string;
  label: string;
  group?: string;
  disabled?: boolean;
}

/**
 * The map's Select data: same order and value strings as the metric list. Every
 * grouped metric is a real, selectable size field — none is display-only.
 */
export function marketMetricOptions(currency?: CurrencyCode): MarketMetricOption[] {
  return marketTreemapMetrics(currency).map(({ value, label, group }) => ({
    value,
    label,
    group,
  }));
}

/**
 * Tile area is |value|, so a negative metric is still drawable. A field with no
 * finite non-zero value anywhere in the snapshot cannot produce a tile: mark
 * it disabled in Size by (the option stays so a controlled select keeps its
 * value across refreshes). It stays selectable for Colour by, where a flat or
 * missing distribution still gets an honest viridis fill.
 */
export function usableSizeMetrics(
  stocks: HeatmapStock[],
  options: MarketMetricOption[],
): MarketMetricOption[] {
  const usableStocks = (stocks ?? []).filter((stock) => !!stock);
  if (!usableStocks.length) return options;
  return options.map((option) => {
    const usable = usableStocks.some((stock) => {
      const value = getRawMetricValue(stock, option.value);
      return value !== null && Math.abs(value) > 0;
    });
    return usable ? option : { ...option, disabled: true };
  });
}

/**
 * The selectable metric vocabulary shared by Size by and Colour by. Every
 * value here is a real `MarketRow` field carried through `toTreemapRow`; tile
 * area is |value| when a metric sizes the map. Day change is the default for
 * direct map renders, market cap for the window panel's size control.
 * This is the persisted `colorBy` wire set. The original five keep their order
 * for backwards compatibility; the seven fundamental/trend fields were added
 * so every visible dropdown option is selectable and restorable.
 */
export const MARKET_SIZE_METRIC_VALUES = [
  "change_pct",
  "relative_volume",
  "rsi",
  "pos_52w",
  "market_cap",
  "adx",
  "perf_w",
  "perf_1m",
  "pe_ratio",
  "pb_ratio",
  "roe",
  "dividend_yield",
] as const;
export type MarketSizeMetric = (typeof MARKET_SIZE_METRIC_VALUES)[number];
export const DEFAULT_MARKET_SIZE_METRIC: MarketSizeMetric = "change_pct";
/** The window panel splits the encodings: a true magnitude for area, momentum for hue. */
export const DEFAULT_HEATMAP_SIZE_METRIC: MarketSizeMetric = "market_cap";
export const DEFAULT_HEATMAP_COLOR_METRIC: MarketSizeMetric = "change_pct";

const SIZE_METRICS = new Set<string>(MARKET_SIZE_METRIC_VALUES);

export function isMarketSizeMetric(value: unknown): value is MarketSizeMetric {
  return typeof value === "string" && SIZE_METRICS.has(value);
}

export function marketSizeMetrics(currency?: CurrencyCode): MetricConfig[] {
  const all = marketTreemapMetrics(currency);
  return MARKET_SIZE_METRIC_VALUES.map((value) => all.find((m) => m.value === value)!);
}

export const MARKET_SIZE_METRICS: MetricConfig[] = marketSizeMetrics();

/**
 * Signed metrics diverge at zero; every other market metric is a plain
 * magnitude. Cividis is sequential, so BOTH are mapped by their position in
 * [min,max] onto the same low → high ramp — there is no green/red pole and no
 * neutral colour at zero. The legend says "low → high" so a cool fill is read
 * as a low value, not as a loss.
 */
export const MARKET_SIGNED_METRICS: ReadonlySet<string> = new Set([
  "change_pct",
  "perf_w",
  "perf_1m",
]);

export function isMarketSignedMetric(metric: string): boolean {
  return MARKET_SIGNED_METRICS.has(metric);
}

/**
 * Colour domains come from the backend over the pre-gate universe
 * (`snapshot.aggregates.color_domains[metric]`), so the ramp keeps one meaning
 * under any client filter. The client never re-derives a robust window from
 * the visible rows. When aggregates are absent (old cache, or a caller not
 * yet threaded) the disclosed fallback is the visible rows' own min/max —
 * a temporary display stand-in, never a recomputed statistic.
 *
 * Legacy surfaces only (flat heatmap + window desk): the unified treemap
 * uses the fixed domains below instead, so its scale cannot move with a
 * snapshot. This helper stays for those callers.
 */
export interface MarketColorDomainBoundInput {
  min?: number | null;
  max?: number | null;
  low?: number | null;
  high?: number | null;
}

/** `{min,max}` / `{low,high}` object or `[min,max]` tuple, as shipped. */
export type MarketColorDomainBound =
  | MarketColorDomainBoundInput
  | readonly [number | null | undefined, number | null | undefined];

export type MarketColorDomains =
  | Readonly<Record<string, MarketColorDomainBound | null | undefined>>
  | null
  | undefined;

/** One `aggregates.sector_flow` row (universe-level, pre-gate). */
export interface SectorFlowAggregateRow {
  sector?: string | null;
  turnover?: number | null;
  signed_turnover?: number | null;
  median_change?: number | null;
  advances?: number | null;
  declines?: number | null;
  /** Members with no usable turnover. */
  missing?: number | null;
  missing_turnover?: number | null;
  members?: number | null;
  stock_count?: number | null;
}

/** Typed passthrough carried by the snapshot reader (F10a); all optional. */
export interface MarketSnapshotAggregates {
  color_domains?: MarketColorDomains;
  sector_flow?: readonly SectorFlowAggregateRow[] | null;
  sector_period?: unknown;
  sector_52w?: unknown;
  breadth?: unknown;
}

export interface MarketColorDomain {
  min: number;
  max: number;
  /** The domain sits inside the visible raw range (legend must say so). */
  clampedLow: boolean;
  clampedHigh: boolean;
}

function parseAggregateBound(
  bound: MarketColorDomainBound | null | undefined,
): { min: number; max: number } | null {
  if (!bound || typeof bound !== "object") return null;
  const pair = Array.isArray(bound)
    ? [bound[0], bound[1]]
    : [
        (bound as MarketColorDomainBoundInput).min ?? (bound as MarketColorDomainBoundInput).low,
        (bound as MarketColorDomainBoundInput).max ?? (bound as MarketColorDomainBoundInput).high,
      ];
  const [lo, hi] = pair;
  if (typeof lo !== "number" || !Number.isFinite(lo)) return null;
  if (typeof hi !== "number" || !Number.isFinite(hi)) return null;
  return lo <= hi ? { min: lo, max: hi } : { min: hi, max: lo };
}

/**
 * The one domain used by BOTH market treemaps and both legends. Primary
 * source is `aggregates.color_domains[metric]`; the visible rows are read
 * only for the clamp flags (and the disclosed min/max fallback when no
 * aggregate bound is present). Rows with no finite value are excluded,
 * never zero-filled, and the underlying data is never rewritten.
 */
export function marketColorDomain(
  stocks: HeatmapStock[],
  metric: string,
  colorDomains?: MarketColorDomains,
): MarketColorDomain {
  const values = (stocks ?? [])
    .filter((stock) => !!stock)
    .map((stock) => getRawMetricValue(stock, metric))
    .filter((value): value is number => value !== null && Number.isFinite(value));
  const rawMin = values.length ? Math.min(...values) : null;
  const rawMax = values.length ? Math.max(...values) : null;

  const bound = parseAggregateBound(colorDomains?.[metric]);
  if (bound) {
    let { min, max } = bound;
    // Degenerate bound: ECharts divides by (max-min) — widen symmetrically
    // (same 5%/0.01 floor convention as the fallback below).
    if (min === max) {
      const pad = Math.max(Math.abs(min) * 0.05, 0.01);
      min -= pad;
      max += pad;
    }
    return {
      min,
      max,
      clampedLow: rawMin !== null && min > rawMin,
      clampedHigh: rawMax !== null && max < rawMax,
    };
  }

  // Fallback (aggregates absent): visible min/max ONLY, disclosed in the
  // module comment above. `clamped*` stay false — nothing was clamped.
  if (!values.length) return { min: 0, max: 1, clampedLow: false, clampedHigh: false };
  let min = rawMin!;
  let max = rawMax!;
  if (min === max) {
    const pad = Math.max(Math.abs(min) * 0.05, 0.01);
    min -= pad;
    max += pad;
  }
  return { min, max, clampedLow: false, clampedHigh: false };
}

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  const h = hex.replace("#", "");
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

/**
 * Market-local stops. The shared RAMP_* stops are byte-pinned by the NSE and
 * sector builder snapshots, so the market map owns its own ramp. Viridis is
 * monotone in luminance across all 17 stops: low → deep purple, high → yellow.
 */
const VIRIDIS_RGB: Rgb[] = VIRIDIS_STOPS.map(hexToRgb);
const VIRIDIS_LAST = VIRIDIS_RGB.length - 1;

/** t is the 0..100 position on the ramp; NaN degrades to the mid stop. */
export function marketLerpRgb(t: number): string {
  if (!Number.isFinite(t)) return `rgb(${VIRIDIS_RGB[8]!.join(",")})`;
  const scaled = (Math.min(Math.max(t, 0), 100) / 100) * VIRIDIS_LAST;
  const index = Math.min(Math.floor(scaled), VIRIDIS_LAST - 1);
  const p = scaled - index;
  const a = VIRIDIS_RGB[index]!;
  const b = VIRIDIS_RGB[index + 1]!;
  const r = Math.round(a[0] + p * (b[0] - a[0]));
  const g = Math.round(a[1] + p * (b[1] - a[1]));
  const blue = Math.round(a[2] + p * (b[2] - a[2]));
  return `rgb(${r},${g},${blue})`;
}

/**
 * Linear position in [min,max] → the SAME viridis ramp for every metric.
 * `getMetricColor`'s shared `norm()` is a log scale that divides by zero below
 * 1 and is left alone; the market ramp computes its position locally. Zero is
 * not a neutral anchor — a value's position is all that decides its fill.
 */
function marketPositionColor(value: number, min: number, max: number): string {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    return marketLerpRgb(50);
  }
  const position = Math.min(Math.max((value - min) / (max - min), 0), 1);
  return marketLerpRgb(position * 100);
}

/** Kept for callers/tests; signed metrics now share the sequential mapping. */
export function marketSignedMetricColor(value: number, min: number, max: number): string {
  return marketPositionColor(value, min, max);
}

/** Legacy three-argument calls keep colouring by day change. */
function colorArgs(
  metricOrValue: string | number,
  valueOrMin: number,
  minOrMax: number,
  max?: number,
): { metric: string; value: number; min: number; max: number } {
  if (typeof metricOrValue === "string") {
    return {
      metric: metricOrValue,
      value: valueOrMin,
      min: minOrMax,
      max: typeof max === "number" ? max : minOrMax,
    };
  }
  return {
    metric: DEFAULT_MARKET_SIZE_METRIC,
    value: metricOrValue,
    min: valueOrMin,
    max: minOrMax,
  };
}

export function marketTileColor(
  metricOrValue: string | number,
  valueOrMin: number,
  minOrMax: number,
  max?: number,
): string {
  const { value, min, max: upper } = colorArgs(metricOrValue, valueOrMin, minOrMax, max);
  const safeUpper = Number.isFinite(upper) ? upper : min;
  return marketPositionColor(value, min, safeUpper);
}

export function marketTileTextColor(
  metricOrValue: string | number,
  valueOrMin: number,
  minOrMax: number,
  max?: number,
): string {
  // Every viridis stop clears 4.5:1 with the better ink, so the label never
  // lands on an unreadable mid-tone.
  return pickTextColor(marketTileColor(metricOrValue, valueOrMin, minOrMax, max), TEXT_ON_ACCENT);
}

/** The exact red→green ramp used by the tiles, for the legend swatch. */
export function marketColorRampCss(): string {
  return `linear-gradient(to right, ${VIRIDIS_STOPS.join(", ")})`;
}

/**
 * The stops are RED_GREEN_HEATMAP_STOPS (aliased as VIRIDIS_STOPS for the
 * shared ramp consumers) — red → neutral → green, not sequential viridis.
 * Both legends print the one string below so they cannot drift apart; the
 * rendered note is a position caption, not a claim about gain/loss semantics.
 */
export const MARKET_COLOR_SCALE_NOTE = "low → high · position in range, not gain/loss";

/**
 * Unified treemap vocabulary (Direction A redesign). Size and colour are
 * decoupled: area comes from one of three magnitudes, hue from one of three
 * signed percents. These are component-local selections — deliberately NOT
 * folded into the persisted `MarketSizeMetric` vocabulary, whose backend
 * Literal (`api/user_configs.py: MarketColorBy`) cannot express Equal or
 * Turnover and would reject the save.
 */
export const MARKET_TREEMAP_SIZE_MODES = ["market_cap", "equal", "turnover"] as const;
export type MarketTreemapSizeMode = (typeof MARKET_TREEMAP_SIZE_MODES)[number];
export const DEFAULT_TREEMAP_SIZE_MODE: MarketTreemapSizeMode = "market_cap";

export const MARKET_TREEMAP_COLOR_METRICS = ["change_pct", "perf_w", "perf_1m"] as const;
export type MarketTreemapColorMetric = (typeof MARKET_TREEMAP_COLOR_METRICS)[number];
export const DEFAULT_TREEMAP_COLOR_METRIC: MarketTreemapColorMetric = "change_pct";

export type MarketTreemapGroupBy = "sector" | "none";

export const MARKET_TREEMAP_SIZE_OPTIONS: Array<{ value: MarketTreemapSizeMode; label: string }> = [
  { value: "market_cap", label: "Market cap" },
  { value: "equal", label: "Equal" },
  { value: "turnover", label: "Turnover" },
];

export const MARKET_TREEMAP_COLOR_OPTIONS: Array<{ value: MarketTreemapColorMetric; label: string }> = [
  { value: "change_pct", label: "1D %" },
  { value: "perf_w", label: "1W %" },
  { value: "perf_1m", label: "1M %" },
];

export const MARKET_TREEMAP_GROUP_OPTIONS: Array<{ value: MarketTreemapGroupBy; label: string }> = [
  { value: "sector", label: "Sector" },
  { value: "none", label: "None" },
];

const TREEMAP_SIZE_MODES = new Set<string>(MARKET_TREEMAP_SIZE_MODES);
const TREEMAP_COLOR_METRICS = new Set<string>(MARKET_TREEMAP_COLOR_METRICS);

export function isMarketTreemapSizeMode(value: unknown): value is MarketTreemapSizeMode {
  return typeof value === "string" && TREEMAP_SIZE_MODES.has(value);
}

export function isMarketTreemapColorMetric(value: unknown): value is MarketTreemapColorMetric {
  return typeof value === "string" && TREEMAP_COLOR_METRICS.has(value);
}

export function isMarketTreemapGroupBy(value: unknown): value is MarketTreemapGroupBy {
  return value === "sector" || value === "none";
}

/**
 * Raw (pre-epsilon) tile size for the unified modes, or `null` when the row
 * has no usable magnitude. Equal is always 1. Market cap reads the row's
 * scaled `market_cap`. Turnover prefers the `turnover` field carried by
 * `toTreemapRow` and falls back to `valueTraded` / `volume × price` for rows
 * built by older callers. Missing magnitudes are the caller's epsilon case:
 * the tile stays, sized at the smallest positive tile's 1% (the shared
 * builder's zero-area rule), and the tooltip says the size value is missing.
 */
export function treemapTileSize(
  row: Pick<MarketTreemapRow, "market_cap" | "turnover" | "valueTraded" | "volume" | "price">,
  mode: MarketTreemapSizeMode,
): number | null {
  if (mode === "equal") return 1;
  if (mode === "market_cap") {
    const cap = row?.market_cap;
    return typeof cap === "number" && Number.isFinite(cap) && cap > 0 ? cap : null;
  }
  const carried = row?.turnover;
  if (typeof carried === "number" && Number.isFinite(carried) && carried > 0) return carried;
  return rowTurnover({ valueTraded: row?.valueTraded, volume: row?.volume, close: row?.price });
}

/**
 * Fixed diverging domains for the unified colour metrics. One scale per
 * horizon, stable across polls, filters and universes — a tile's hue means
 * the same percent tomorrow as today, which a per-snapshot min/max (or the
 * backend robust window, whose bounds move with the visible frame) cannot
 * promise. Magnitudes saturate beyond the ends. The extents cover the bulk
 * of a normal session's distribution (the backend robust domains in
 * `snapshot.py` are median ± 4·MAD-σ windows, typically single-digit for
 * 1D) while leaving genuine stress moves visibly pinned at the ends:
 * 1D ±3%, 1W ±6%, 1M ±10%.
 */
export const MARKET_FIXED_COLOR_DOMAINS: Record<
  MarketTreemapColorMetric,
  { min: number; max: number }
> = {
  change_pct: { min: -3, max: 3 },
  perf_w: { min: -6, max: 6 },
  perf_1m: { min: -10, max: 10 },
};

export function fixedColorDomain(metric: string): { min: number; max: number } {
  const domain = (MARKET_FIXED_COLOR_DOMAINS as Record<string, { min: number; max: number }>)[
    metric
  ];
  return domain ?? MARKET_FIXED_COLOR_DOMAINS[DEFAULT_TREEMAP_COLOR_METRIC];
}

const fixedPctTick = (v: number): string =>
  v === 0 ? "0.0%" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;

/** The five legend ticks for a fixed domain: -max / -mid / 0 / +mid / +max. */
export function fixedColorTicks(metric: string): Array<{ value: number; label: string }> {
  const { max } = fixedColorDomain(metric);
  const mid = max / 2;
  return [-max, -mid, 0, mid, max].map((value) => ({ value, label: fixedPctTick(value) }));
}

/** VIZ_SCALE_PNL stops as RGB rows for the unified ramp interpolator. */
const VIZ_PNL_RGB: Rgb[] = VIZ_SCALE_PNL.map(hexToRgb);
const VIZ_PNL_LAST = VIZ_PNL_RGB.length - 1;

/** t is the 0..100 position on the VIZ_SCALE_PNL ramp; NaN degrades to neutral. */
export function marketFixedLerpRgb(t: number): string {
  if (!Number.isFinite(t)) return `rgb(${VIZ_PNL_RGB[Math.floor(VIZ_PNL_LAST / 2)]!.join(",")})`;
  const scaled = (Math.min(Math.max(t, 0), 100) / 100) * VIZ_PNL_LAST;
  const index = Math.min(Math.floor(scaled), VIZ_PNL_LAST - 1);
  const p = scaled - index;
  const a = VIZ_PNL_RGB[index]!;
  const b = VIZ_PNL_RGB[index + 1]!;
  const r = Math.round(a[0] + p * (b[0] - a[0]));
  const g = Math.round(a[1] + p * (b[1] - a[1]));
  const blue = Math.round(a[2] + p * (b[2] - a[2]));
  return `rgb(${r},${g},${blue})`;
}

/**
 * Unified tile fill: the colour metric's value positioned in its FIXED
 * domain on the VIZ_SCALE_PNL ramp, clamped (saturated) past the ends. A
 * missing/non-finite value paints the neutral midpoint, never a fabricated
 * zero position — a real 0% and a missing quote must not read alike beyond
 * the ramp's centre stop itself.
 */
export function marketFixedTileColor(colorMetric: string, value: number): string {
  const { min, max } = fixedColorDomain(colorMetric);
  if (!Number.isFinite(value)) return marketFixedLerpRgb(50);
  const position = Math.min(Math.max((value - min) / (max - min), 0), 1);
  return marketFixedLerpRgb(position * 100);
}

export function marketFixedTileTextColor(colorMetric: string, value: number): string {
  return pickTextColor(marketFixedTileColor(colorMetric, value), TEXT_ON_ACCENT);
}

/** The exact VIZ_SCALE_PNL ramp used by unified tiles, for the legend bar. */
export function marketFixedRampCss(): string {
  return `linear-gradient(to right, ${VIZ_SCALE_PNL.join(", ")})`;
}

/**
 * Legibility guard for the nested map. A full snapshot has thousands of
 * names; drawing every stock inside its sector destroys the map. Keep the
 * largest N stocks per sector and roll the remainder into ONE "Other" tile
 * per sector whose area sums the whole tail — every name stays represented
 * (drill into Other to reach the tail leaves) and the sector block still
 * equals the sum of all of its stocks. One Other per sector, never chunks:
 * chunk badges repeated per tile and read as several black voids louder
 * than the stocks they folded.
 *
 * Measured on the live US snapshot (2,348 rows, sector mcap): at cap 12 the
 * tail folded into Other was 28.6% of total US mcap, and Finance (500
 * stocks) alone put 54% of its sector — 8.3% of the whole market — into one
 * Other tile. Cap 20 cuts the US tail share to 20.4% (Finance 45%).
 */
export const MAX_STOCKS_PER_SECTOR = 20;
/** Wide-container cap alias: at most this many named stock tiles per sector. */
export const MAX_STOCKS_PER_SECTOR_WIDE = MAX_STOCKS_PER_SECTOR;

/**
 * On a phone the chart is only ~390px wide. Twenty stock tiles inside each of
 * ~30 sectors leaves each tile a few pixels, which ECharts ellipsises to a bare
 * "S…" — the low tile count, not the formatter, is the real defect. Cap at 4
 * below the narrow threshold so a sector's tiles are wide enough to read, and
 * fold the rest into the existing "+n" aggregate.
 */
export const MAX_STOCKS_PER_SECTOR_NARROW = 4;

/** Chart-container width below which the nested map switches to its narrow form. */
export const NARROW_TREEMAP_MAX_WIDTH = 600;

/** Max characters the narrow leaf formatter prints — no ellipsis of our own. */
export const NARROW_SYMBOL_MAX_CHARS = 6;

export function isNarrowTreemap(width?: number): boolean {
  return width !== undefined && width < NARROW_TREEMAP_MAX_WIDTH;
}

export function maxStocksPerSector(width?: number): number {
  return isNarrowTreemap(width) ? MAX_STOCKS_PER_SECTOR_NARROW : MAX_STOCKS_PER_SECTOR;
}

/**
 * Narrow tiles cannot fit the two-line "SYMBOL\nmetric" leaf label. Emit a
 * single short symbol instead. It never contains an ellipsis and the full
 * symbol stays on `name` for the tooltip, so a tile can no longer read as a
 * bare "S…" that identifies no stock.
 */
export function shortTreemapSymbol(symbol: string): string {
  return (typeof symbol === "string" ? symbol.trim() : "").slice(0, NARROW_SYMBOL_MAX_CHARS);
}

/** Rows with no usable sector land here, never in a phantom sector named "—". */
export const UNCLASSIFIED_SECTOR = "Unclassified";

export interface SectorTreemapTile {
  name: string;
  value: number;
  sector?: string;
  change?: number;
  /** True on the sector's single "Other" rollup — no symbol, so a click must not open the dock. */
  isOther?: boolean;
  /**
   * Unified tiles only: true when the size magnitude was missing and the
   * tile was floored to epsilon (turnover/market-cap modes). The tooltip
   * names the missing size instead of printing the epsilon as a value.
   */
  sizeMissing?: boolean;
  /** Unified tiles only: raw colour-metric value, or null when missing. */
  colorNumeric?: number | null;
  /** True on a sector parent — the canvas recolours only stock children. */
  sectorParent?: boolean;
  children?: SectorTreemapTile[];
  [key: string]: unknown;
}

export interface SectorTreemapOption {
  tooltip: unknown;
  series: Array<Record<string, unknown> & { data: SectorTreemapTile[] }>;
  [key: string]: unknown;
}

export interface SectorTreemapBuild {
  option: SectorTreemapOption;
  /** Real stock tiles represented (excludes the "Other" rollups). */
  stockCount: number;
  sectorCount: number;
  /** "Other" rollup tiles (one per sector with a tail). */
  otherBlockCount: number;
}

export interface SectorTreemapBuildOptions {
  /** Chart container width in px. Affects label visibility only — never ordering. */
  width?: number;
  /** Chart container height in px. Used with width by the tile-width proxy. */
  height?: number;
  /**
   * Unified sizing mode. Present (with `colorMetric` and/or `groupBy`) it
   * switches the builder off the legacy single-metric path: area comes from
   * the mode, the label/tooltip colour line from `colorMetric`.
   */
  sizeMode?: MarketTreemapSizeMode;
  /** Unified colour metric; defaults to 1D when unified sizing is requested. */
  colorMetric?: MarketTreemapColorMetric;
  /** "sector" nests under sector parents; "none" is one hidden root group. */
  groupBy?: MarketTreemapGroupBy;
}

/** Below this width a sector header overlaps its tiles, so it is hidden instead. */
export const SECTOR_LABEL_MIN_WIDTH = 480;

/**
 * Minimum estimated pixel width for a stock tile to carry its two-line
 * "SYMBOL\nvalue" label. Below it ECharts ellipsises the symbol to a bare
 * "S…" that identifies nothing, so the whole label block is hidden.
 *
 * Derived from the 10px bold symbol font of the nested map
 * (`NESTED_TREEMAP_STYLE.label.fontSize`): at ~0.6em average advance that is
 * ~6px per glyph, so a 6-character symbol is ~36px and the value line
 * ("-5.0%", 5 chars) ~30px. The wider line sets the floor: 36 + 2px slack.
 */
export const MIN_LABEL_WIDTH_PX = 38;

/**
 * Vertical room a two-line label needs. The same 10px bold font on a ~11px
 * line × 2 lines plus padding. Width alone was never enough: a 40×12 tile
 * passes the 38px width gate but cannot fit two lines, so ECharts clipped the
 * value to `+0.|` — a fragment that reads as data and is not.
 */
export const MIN_LABEL_HEIGHT_PX = 26;
/** One line only fits once the tile is at least this tall. */
export const MIN_LABEL_LINE_HEIGHT_PX = 14;

/** Chart box used by the width proxy before the canvas reports its real size. */
const FALLBACK_TREEMAP_WIDTH_PX = 1200;
const FALLBACK_TREEMAP_HEIGHT_PX = 700;

/**
 * ECharts does not expose a leaf's pixel geometry to its label formatter, so
 * width is derived from the treemap area contract:
 *
 *   area_i = (value_i / Σ value_leaves) × W × H
 *
 * Nesting does not change this: a sector's area is its share of the grand
 * total and a child's area is its share of the sector, so the product is the
 * same share. A squarified treemap keeps leaves near-square, hence
 * width ≈ √area_i. The denominator includes the folded "+n" tail so a badge
 * is never measured against a total that omits its own area.
 */
export function estimatedTileWidthPx(
  value: number,
  totalValue: number,
  widthPx?: number,
  heightPx?: number,
): number {
  return estimatedTileHeightPx(value, totalValue, widthPx, heightPx);
}

/**
 * A squarified treemap keeps leaves near-square, so one side length describes
 * both dimensions. It is named for the axis it is used to gate, and the height
 * gate reuses the same proxy.
 */
export function estimatedTileHeightPx(
  value: number,
  totalValue: number,
  widthPx?: number,
  heightPx?: number,
): number {
  const w = widthPx && widthPx > 0 ? widthPx : FALLBACK_TREEMAP_WIDTH_PX;
  const h = heightPx && heightPx > 0 ? heightPx : FALLBACK_TREEMAP_HEIGHT_PX;
  if (!Number.isFinite(value) || !Number.isFinite(totalValue) || value <= 0 || totalValue <= 0) {
    return 0;
  }
  return Math.sqrt((value / totalValue) * w * h);
}

/** The single gate for the whole label block — symbol and value lines together. */
export function stockTileLabelVisible(
  value: number,
  totalValue: number,
  widthPx?: number,
  heightPx?: number,
): boolean {
  const side = estimatedTileHeightPx(value, totalValue, widthPx, heightPx);
  // Both dimensions must clear their floor. Width was the only check, so a
  // short tile rendered a clipped second line instead of nothing.
  return side >= MIN_LABEL_WIDTH_PX && side >= MIN_LABEL_HEIGHT_PX;
}

/**
 * The label text for a tile, or `null` when it must paint nothing.
 *
 * Precedence is deliberate: a ticker without its percentage is still
 * identifiable, while a percentage fragment (`+0.|`) identifies nothing and
 * reads as a real value. So when only one line fits, keep the symbol.
 */
export function marketTileLabelText(
  side: number,
  symbol: string,
  value: string,
): string | null {
  if (!Number.isFinite(side) || side <= 0) return null;
  if (side >= MIN_LABEL_HEIGHT_PX) {
    return `{sym|${symbol}}\n{val|${value}}`;
  }
  if (side >= MIN_LABEL_LINE_HEIGHT_PX) {
    return `{sym|${symbol}}`;
  }
  return null;
}

/**
 * Flat-map typography is the 12px `micro` floor with a 14px line box: two
 * lines need ~30px of height and the longer line needs ~44px of width. The
 * nested map's 38×26 proxy is not enough here — ECharts squarifies into strips,
 * so a leaf whose √(area) is 46px can really be 60×34 and its two lines are
 * pixel-clipped to `SO…` / `+20…`.
 */
export const FLAT_LABEL_MIN_WIDTH_PX = 44;
export const FLAT_LABEL_MIN_HEIGHT_PX = 30;
/** Worst squarify aspect the area proxy must survive before a label is allowed. */
export const FLAT_LABEL_ASPECT_SAFETY = 1.4;
/**
 * Average advance of the 12px bold flat label, per glyph. The old gate used a
 * fixed 44px width floor, so a 10-character symbol passed on tiles ECharts then
 * ellipsised; the width floor is now the symbol's own rendered width.
 */
export const FLAT_LABEL_SYMBOL_CHAR_PX = 7.5;
/**
 * Past this many leaves the √area proxy needs strip protection (see
 * `suppressTinyFlatLabels`); at or below it the nested-map gate is enough and
 * the option stays byte-identical to before the flat gate existed.
 */
export const FLAT_DENSE_TILE_THRESHOLD = 24;
/**
 * A full snapshot has thousands of tiles competing for a few readable areas.
 * Past this many, paint only the largest labels; every other name stays fully
 * reachable on hover through the datum's tooltip fields. 512 (was 24) so a
 * NIFTY50 map labels every tile and a full-canvas 4K map is not capped below
 * the number of tiles that physically fit two lines.
 */
export const MAX_FLAT_LABELS = 512;
/** Label decisions kept on the legacy narrow-pane path (`isNarrowTreemap`). */
const LEGACY_MAX_FLAT_LABELS = 24;

export interface TileLabelRect {
  width: number;
  height: number;
}

/** 0 = paint nothing, 1 = ticker only (one line), 2 = ticker + metric value. */
export type TileLabelLines = 0 | 1 | 2;

export interface TileLabelPolicy {
  show: boolean;
  lines: TileLabelLines;
  symbol: string;
  change: string;
}

/**
 * One decision for the label block, against a concrete rect: two lines need
 * both typography floors, one line (ticker only) needs a single line box.
 * The symbol is always whole — there is no short or ellipsised branch, because
 * a stub identifies no company; `symbol` and `change` stay complete for the
 * tooltip either way. Callers holding only the √area proxy must pass the
 * worst-case strip rect (see `suppressTinyFlatLabels`), not a square.
 */
export function labelPolicy(
  row: { symbol?: string; name?: string; change?: number | null; metricValue?: string },
  rect: TileLabelRect,
): TileLabelPolicy {
  const raw = typeof row.symbol === "string" ? row.symbol : row.name;
  const symbol = typeof raw === "string" ? raw.trim() : "";
  const change =
    typeof row.change === "number" && Number.isFinite(row.change)
      ? pct(row.change)
      : typeof row.metricValue === "string" && row.metricValue !== ""
        ? row.metricValue
        : dash;
  const symbolWidthPx = symbol.length * FLAT_LABEL_SYMBOL_CHAR_PX;
  const width = rect?.width ?? Number.NaN;
  const height = rect?.height ?? Number.NaN;
  let lines: TileLabelLines = 0;
  if (symbol.length > 0 && Number.isFinite(width) && Number.isFinite(height)) {
    if (
      width >= Math.max(FLAT_LABEL_MIN_WIDTH_PX, symbolWidthPx) &&
      height >= FLAT_LABEL_MIN_HEIGHT_PX
    ) {
      lines = 2;
    } else if (width >= symbolWidthPx && height >= MIN_LABEL_LINE_HEIGHT_PX) {
      lines = 1;
    }
  }
  return { show: lines > 0, lines, symbol, change };
}

interface FlatLabelTile {
  value: number;
  name?: string;
  symbol?: string;
  change?: number | null;
  metricValue?: string;
  label?: Record<string, unknown>;
}

type FlatLabelKind = "none" | "full" | "ticker";

/**
 * Decides the flat map's labels once for the whole option: gate each tile by a
 * worst-case strip rect derived from its √area side, then keep the largest
 * readable ones (two-line labels before ticker-only ones) up to the cap. The
 * datum's name, fill, tooltip and click target are untouched. A two-line tile
 * keeps the inherited full formatter; a ticker-only tile gets a per-tile
 * formatter returning the whole symbol — never a stub.
 *
 * Narrow panes (`isNarrowTreemap(widthPx)`) keep the pre-existing square-proxy
 * gate and 24-label cap exactly, so mobile behaviour is unchanged; an
 * unreported width takes the modern path, matching the 1200px fallback box
 * `estimatedTileHeightPx` already assumes.
 */
export function suppressTinyFlatLabels<T extends FlatLabelTile>(
  tiles: T[],
  widthPx?: number,
  heightPx?: number,
): T[] {
  const total = tiles.reduce((sum, tile) => sum + tile.value, 0);
  const sides = tiles.map((tile) =>
    estimatedTileHeightPx(tile.value, total, widthPx, heightPx),
  );
  // A handful of leaves get near-square cells from ECharts, so the established
  // nested-map gate is enough and a small map's option stays byte-identical.
  // With thousands of leaves squarify produces strips, where the √area proxy
  // overstates the short edge and ECharts clips a two-line label into `SO…`.
  const dense = tiles.length > FLAT_DENSE_TILE_THRESHOLD;
  const modern = dense && !isNarrowTreemap(widthPx);
  const aspectRoot = Math.sqrt(FLAT_LABEL_ASPECT_SAFETY);
  const kinds: FlatLabelKind[] = sides.map((side, index) => {
    if (!dense) {
      return stockTileLabelVisible(tiles[index]!.value, total, widthPx, heightPx)
        ? "full"
        : "none";
    }
    if (!modern) {
      // Legacy narrow-pane gate, kept byte-for-byte: square proxy, both
      // floors scaled by the aspect safety, two lines or nothing.
      const tile = tiles[index]!;
      const raw = typeof tile.symbol === "string" ? tile.symbol : tile.name;
      const symbol = typeof raw === "string" ? raw.trim() : "";
      const show =
        symbol.length > 0 &&
        Number.isFinite(side) &&
        side >= FLAT_LABEL_MIN_WIDTH_PX * FLAT_LABEL_ASPECT_SAFETY &&
        side >= FLAT_LABEL_MIN_HEIGHT_PX * FLAT_LABEL_ASPECT_SAFETY;
      return show ? "full" : "none";
    }
    // Worst-case strip for this √area side at the tolerated aspect: the long
    // edge carries the symbol width, the short edge carries the line box.
    const policy = labelPolicy(tiles[index]!, {
      width: side * aspectRoot,
      height: side / aspectRoot,
    });
    return policy.lines === 2 ? "full" : policy.lines === 1 ? "ticker" : "none";
  });

  const cap = modern ? MAX_FLAT_LABELS : LEGACY_MAX_FLAT_LABELS;
  const keep = new Set<number>();
  sides
    .map((side, index) => ({ side, index, kind: kinds[index]! }))
    .filter(({ kind }) => kind !== "none")
    .sort(
      (a, b) =>
        (b.kind === "full" ? 1 : 0) - (a.kind === "full" ? 1 : 0) ||
        b.side - a.side ||
        a.index - b.index,
    )
    .slice(0, cap)
    .forEach(({ index }) => keep.add(index));
  const desiredKind = (index: number): FlatLabelKind =>
    keep.has(index) ? kinds[index]! : "none";

  // Re-suppressing already-decorated tiles (a resize that moves no label across
  // a threshold) must not allocate a new array and a new label for every tile.
  // Comparing against the real inputs keeps this free of stale caches. Kind is
  // part of the comparison: a stale ticker-only formatter on a tile that has
  // grown to two lines (or shrunk below one) is always a change.
  let needsChange = false;
  for (let index = 0; index < tiles.length; index++) {
    const label = tiles[index]!.label ?? {};
    const currentKind: FlatLabelKind | "undecorated" =
      label.show === true
        ? "formatter" in label
          ? "ticker"
          : "full"
        : label.show === false
          ? "none"
          : "undecorated";
    if (currentKind !== desiredKind(index)) {
      needsChange = true;
      break;
    }
  }
  if (!needsChange) return tiles;

  return tiles.map((tile, index) => {
    const kind = desiredKind(index);
    const { formatter: _previous, ...label } = tile.label ?? {};
    if (kind === "ticker") {
      return {
        ...tile,
        label: {
          ...label,
          show: true,
          formatter: (params: { name?: unknown }) =>
            String(params?.name ?? tile.name ?? tile.symbol ?? ""),
        },
      };
    }
    // Full/none tiles carry no formatter: full inherits the series two-line
    // formatter, none paints nothing.
    return { ...tile, label: { ...label, show: kind === "full" } };
  });
}

/** `toTreemapRow` stores a null sector as "—"; normalise that and blank strings. */
export function sectorOf(value: unknown): string {
  if (typeof value !== "string") return UNCLASSIFIED_SECTOR;
  const trimmed = value.trim();
  return trimmed === "" || trimmed === "—" ? UNCLASSIFIED_SECTOR : trimmed;
}

/** Smallest-positive share a missing/zero unified size is floored to (mirrors stockTreemap). */
const UNIFIED_ZERO_TILE_AREA_RATIO = 0.01;

/**
 * Builds the nested treemap from the shared builder's flat tiles. The shared
 * function is called unchanged (with its sort flag off — sorting is done here
 * per sector), so the NSE and sector heatmaps keep their exact output.
 *
 * Two modes: with none of `sizeMode`/`colorMetric`/`groupBy` in options the
 * legacy single-metric path runs byte-identically (area = |metric|, colour
 * and label from the same metric, shared tooltip). With any unified option
 * present, area comes from `sizeMode`, the label's second line and the
 * tooltip colour from `colorMetric`, and Group=None emits one hidden root
 * group holding every tile (no cap, no Other — the flat Finviz shape).
 */
export function buildSectorTreemapOption(
  stocks: MarketTreemapRow[],
  metric: MarketSizeMetric,
  metrics: MetricConfig[],
  isDark: boolean,
  style: StockTreemapStyle,
  options?: SectorTreemapBuildOptions,
): SectorTreemapBuild {
  const validRows = (stocks ?? []).filter((row) => !!row);
  const unified =
    options?.sizeMode !== undefined || options?.colorMetric !== undefined || options?.groupBy !== undefined;
  const colorMetric: MarketTreemapColorMetric =
    options?.colorMetric ?? (isMarketTreemapColorMetric(metric) ? metric : DEFAULT_TREEMAP_COLOR_METRIC);
  const sizeMode: MarketTreemapSizeMode = options?.sizeMode ?? DEFAULT_TREEMAP_SIZE_MODE;
  const groupBy: MarketTreemapGroupBy = options?.groupBy ?? "sector";
  const activeMetricKey = unified ? colorMetric : metric;

  const flat = buildStockTreemapOption(
    validRows as HeatmapStock[],
    activeMetricKey,
    metrics,
    isDark,
    { ...style, sortTilesByValueDesc: false },
    unified ? "uniform" : "metric",
  );

  const tiles = (flat.series[0].data ?? []) as SectorTreemapTile[];

  if (unified) {
    // Uniform sizing keeps one tile per row in input order, so the zip is
    // index-exact (never a symbol lookup that duplicate symbols could skew).
    const rawSizes = validRows.map((row) => treemapTileSize(row, sizeMode));
    const positives = rawSizes.filter((v): v is number => v != null && v > 0);
    const smallest = positives.length ? Math.min(...positives) : 0;
    const epsilon = smallest > 0 ? smallest * UNIFIED_ZERO_TILE_AREA_RATIO : 1;
    tiles.forEach((tile, index) => {
      const row = validRows[index]!;
      const raw = rawSizes[index] ?? null;
      const colourRaw = getRawMetricValue(row as HeatmapStock, colorMetric);
      tile.value = raw != null && raw > 0 ? raw : epsilon;
      tile.sizeMissing = raw == null;
      tile.colorNumeric = colourRaw;
      tile.metricNumeric =
        colourRaw != null && Number.isFinite(colourRaw) ? colourRaw : Number.NaN;
    });
  }

  const sizeModeLabel =
    MARKET_TREEMAP_SIZE_OPTIONS.find((o) => o.value === sizeMode)?.label ?? sizeMode;
  const capFmt =
    metrics.find((m) => m.value === "market_cap")?.fmt ?? ((v: number) => String(v));
  const formatUnifiedSize = (value: number): string => {
    if (!Number.isFinite(value)) return dash;
    if (sizeMode === "equal") return `${Math.round(value)}`;
    try {
      return capFmt(value);
    } catch {
      return dash;
    }
  };
  const groups = new Map<string, SectorTreemapTile[]>();
  for (const tile of tiles) {
    const sector = sectorOf(tile.sector);
    const members = groups.get(sector) ?? [];
    members.push({ ...tile, sector });
    groups.set(sector, members);
  }

  const parentFill = isDark ? SURFACE_ALT : CREAM;
  const parentLabelColor = isDark ? TEXT : BROWN_DARK;
  const boundary = isDark ? BORDER : CREAM;
  const showSectorLabels = options?.width === undefined || options.width >= SECTOR_LABEL_MIN_WIDTH;
  const narrow = isNarrowTreemap(options?.width);
  const stockCap = maxStocksPerSector(options?.width);
  // The folded "+n" tail still owns its area: measure every leaf, not just the
  // capped children that get a painted label.
  const totalLeafValue = tiles.reduce((sum, tile) => sum + tile.value, 0);
  let otherBlockCount = 0;

  // Array order is the on-screen order (the shared builder sets `sort: false`).
  // Tie-break on name so a tie cannot fall back to input order — which is what
  // made the block order look different at 1600 and 390.
  const bySizeThenName = (a: SectorTreemapTile, b: SectorTreemapTile) =>
    b.value - a.value || String(a.name ?? "").localeCompare(String(b.name ?? ""));

  // One label gate for shown and tail tiles. Tail tiles only paint when
  // the Other node is drilled into, where Other fills the canvas — so
  // their gate measures against Other's own total, not the grand total.
  const chartedTile = (child: SectorTreemapTile, total: number): SectorTreemapTile => ({
    ...child,
    label: {
      ...(child.label as Record<string, unknown> | undefined),
      // One gate for both lines: the symbol and value share this single
      // ECharts label object, so hiding it removes the whole block. The
      // tile's fill, tooltip datum and click target are untouched.
      show: stockTileLabelVisible(child.value, total, options?.width, options?.height),
      ...(narrow
        ? {
            // A short single-line symbol fits a narrow tile; the "name" datum
            // still carries the full symbol to the tooltip. The canvas spread
            // preserves both this formatter and `show` when it recolours.
            // No {logo|} token here: the nested option defines no rich.logo
            // style, and tile badges come from the overlay series instead.
            formatter: () => shortTreemapSymbol(child.name),
          }
        : {}),
    },
  });

  // Group=None: every tile under one hidden root group — no sector parents,
  // no cap, no Other. The flat label suppressor (strip-safe) decides labels,
  // since thousands of leaves would otherwise clip into stubs.
  const parents: SectorTreemapTile[] =
    unified && groupBy === "none"
      ? tiles.length
        ? [
            {
              name: "",
              value: totalLeafValue,
              sectorParent: true,
              stockCount: tiles.length,
              children: suppressTinyFlatLabels(
                [...tiles].sort(bySizeThenName) as Array<SectorTreemapTile & { label?: Record<string, unknown> }>,
                options?.width,
                options?.height,
              ) as SectorTreemapTile[],
              label: { show: false, color: parentLabelColor },
              itemStyle: { color: parentFill },
            },
          ]
        : []
      : Array.from(groups, ([name, members]) => {
    const sorted = [...members].sort(bySizeThenName);
    const shown = sorted.slice(0, stockCap);
    const tail = sorted.slice(stockCap);
    const children: SectorTreemapTile[] = shown.map((child) => chartedTile(child, totalLeafValue));

    if (tail.length) {
      // ONE Other tile per sector carries the whole tail (its children are
      // the tail leaves for drilldown; its value sums them, so the sector
      // block still equals the sum of every stock). The painted badge is
      // the tail count; the count also lives on the datum name/metricValue
      // and in `children.length` for the tooltip — no separate total field.
      otherBlockCount += 1;
      const tailSum = tail.reduce((sum, child) => sum + child.value, 0);
      const badge = otherCompactLabel(tail.length);
      children.push({
        // Full identity stays on the datum for the tooltip; the painted
        // label is the short badge below, which survives a 4px tile.
        name: otherLabel(tail.length),
        value: tailSum,
        isOther: true,
        // Native drilldown reveals the tail stocks under the rollup.
        children: tail.map((child) => chartedTile(child, tailSum)),
        metricLabel: "Aggregate",
        metricValue: `${tail.length} stocks`,
        label: {
          show: true,
          // ECharts ellipsises by pixel width, which a formatter cannot read.
          // "+n" is short enough never to truncate into a bare "S…"; italic
          // text and a dashed neutral hairline mark it as an aggregate, not a
          // stock. The rollup name remains in the tooltip.
          formatter: () => badge,
          fontStyle: "italic",
          color: parentLabelColor,
        },
        itemStyle: {
          color: parentFill,
          borderColor: boundary,
          borderWidth: 1,
          borderType: "dashed",
        },
      });
    }

    return {
      name,
      value: sorted.reduce((sum, child) => sum + child.value, 0),
      sectorParent: true,
      stockCount: sorted.length,
      children,
      // Sectors are labelled by upperLabel on level 1; the inherited leaf
      // formatter would otherwise print "Energy\n" with no metric value.
      label: { show: false, color: parentLabelColor },
      itemStyle: { color: parentFill },
    };
  }).sort(bySizeThenName);

  const flatLevels = flat.series[0].levels;
  const levels: unknown[] = Array.isArray(flatLevels) ? flatLevels : [];
  const flatGrouping = unified && groupBy === "none";
  // Unified tooltip: exact size + colour + change. The legacy single-metric
  // tooltip (shared builder) is kept untouched on the legacy path.
  const unifiedTooltip = unified
    ? {
        ...(flat.tooltip as Record<string, unknown>),
        formatter: (params: { data?: Record<string, unknown> }) => {
          const d = params.data;
          if (!d || typeof d.name !== "string" || !d.name) return "";
          const lines = [`<div style="font-weight:bold">${d.name}</div>`];
          if (d.sectorParent && !d.isOther) {
            lines.push(`<div>${Number(d.stockCount ?? 0)} stocks</div>`);
            lines.push(
              `<div>${sizeModeLabel}: <b>${formatUnifiedSize(Number(d.value))}</b></div>`,
            );
            return lines.join("\n");
          }
          if (d.isOther) {
            const count = Array.isArray(d.children) ? d.children.length : 0;
            lines.push(`<div>${count} stocks</div>`);
            lines.push(
              `<div>${sizeModeLabel}: <b>${formatUnifiedSize(Number(d.value))}</b></div>`,
            );
            return lines.join("\n");
          }
          if (typeof d.nameFull === "string" && d.nameFull.trim()) {
            lines.push(`<div>${d.nameFull}</div>`);
          }
          lines.push(
            d.sizeMissing
              ? `<div>${sizeModeLabel}: <b>— (missing)</b></div>`
              : `<div>${sizeModeLabel}: <b>${formatUnifiedSize(Number(d.value))}</b></div>`,
          );
          lines.push(`<div>${String(d.metricLabel ?? "")}: <b>${String(d.metricValue ?? "—")}</b></div>`);
          if (typeof d.change === "number" && Number.isFinite(d.change)) {
            lines.push(`<div>Change: <b>${pct(d.change)}</b></div>`);
          }
          if (typeof d.sector === "string" && d.sector) {
            lines.push(`<div>Sector: ${d.sector}</div>`);
          }
          return lines.join("\n");
        },
      }
    : flat.tooltip;
  const option: SectorTreemapOption = {
    ...flat,
    tooltip: unifiedTooltip,
    series: [{
      ...flat.series[0],
      data: parents,
      // ECharts 6 treemap drilldown: leafDepth 2 makes depth-2 nodes (stocks
      // and the Other rollup) leaf roots, so clicking Other re-roots into
      // its tail stocks; the breadcrumb is the way back. "link" (not the
      // "zoomToNode" default) because ECharts checks isLeafRoot before the
      // zoom/link branch: Other still drills, but leaf clicks keep their
      // symbol-open behaviour without a zoom left behind the dock. The
      // flat builder's nodeClick:false/breadcrumb-off are overridden here.
      nodeClick: "link",
      // Poll setOption + drill-root restore must snap in the same task; with
      // animation on, tiles morph to the root then zoom back every poll.
      animation: false,
      leafDepth: 2,
      breadcrumb: {
        // Flat grouping has no drill path (no Other, no sector root to
        // re-root into), so the breadcrumb would only ever name the hidden
        // root group — hide it there.
        show: !flatGrouping,
        height: 18,
        bottom: 2,
        itemStyle: { color: parentFill, textStyle: { color: parentLabelColor } },
        emphasis: { itemStyle: { color: parentFill } },
      },
      // level 0 = hidden root, level 1 = sector parents, level 2 = stock
      // leaves and Other rollups, level 3 = tail stocks under Other.
      levels: [
        levels[0] ?? { itemStyle: { borderWidth: 0, gapWidth: 0 } },
        {
          itemStyle: { borderColor: boundary, borderWidth: 1, gapWidth: 1 },
          upperLabel: {
            // At narrow widths a header overlaps its children — hide it rather
            // than draw unreadable text over the tiles (level 2 still labels).
            // Flat grouping reserves no header band at all.
            show: flatGrouping ? false : showSectorLabels,
            height: flatGrouping ? 0 : 18,
            color: parentLabelColor,
            fontWeight: "bold",
            formatter: "{b}",
          },
        },
        levels[1] ?? { itemStyle: { borderColor: boundary, borderWidth: 1, gapWidth: 0 } },
        // Depth-3 tail stocks share the depth-2 stock level style.
        levels[1] ?? { itemStyle: { borderColor: boundary, borderWidth: 1, gapWidth: 0 } },
      ],
    }],
  };

  return {
    option,
    stockCount: tiles.length,
    // Distinct sectors represented; in flat grouping `parents` is the one
    // hidden root group, so the group count is the truthful sector count.
    sectorCount: groups.size,
    otherBlockCount,
  };
}

/** Named label used by the nested map's "Other (n)" rollup. */
export function otherLabel(count: number): string {
  return `Other (${count})`;
}

/**
 * Painted label for the Other rollup. ECharts truncates by available pixels, so
 * a formatter cannot ask for more room: the badge must be short enough to read
 * inside a tiny tile. `+n` means "n more names in the tail".
 */
export function otherCompactLabel(count: number): string {
  return `+${count}`;
}

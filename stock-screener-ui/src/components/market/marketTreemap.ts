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
  MARKET_HEATMAP_STOPS as PALETTE_MARKET_HEATMAP_STOPS,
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
    // A missing cap stays missing instead of becoming a real 0: the colour
    // domain (getRawMetricValue) must exclude it, and the shared builder
    // already floors only the tile area. HeatmapStock types the field as
    // number, so the runtime null is asserted through that shared contract.
    market_cap: (cap != null && cap > 0 ? cap * spec.mcapScale : null) as number,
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
  };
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
  /** Advancers' traded value (change > 0); magnitude, ≥ 0 when present. */
  positive_turnover?: number | null;
  /** Decliners' traded value (change < 0); magnitude, ≥ 0 when present. */
  negative_turnover?: number | null;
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
 * Market-local stops, re-exported from the palette (the single colour source;
 * the guard forbids hex literals outside it). The shared RAMP_* stops are
 * byte-pinned by the NSE and sector builder snapshots, so the market map uses
 * its own vivid diverging ramp: red -> raised-surface neutral -> emerald.
 */
export const MARKET_HEATMAP_STOPS = PALETTE_MARKET_HEATMAP_STOPS;
const VIRIDIS_RGB: Rgb[] = MARKET_HEATMAP_STOPS.map(hexToRgb);
const VIRIDIS_LAST = VIRIDIS_RGB.length - 1;

/** t is the 0..100 position on the ramp; NaN degrades to the mid stop. */
export function marketLerpRgb(t: number): string {
  // A non-finite position has no side: land on the neutral midpoint (50),
  // never on the last (strong green) stop.
  const position = Number.isFinite(t) ? t : 50;
  const scaled = (Math.min(Math.max(position, 0), 100) / 100) * VIRIDIS_LAST;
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
  return `linear-gradient(to right, ${MARKET_HEATMAP_STOPS.join(", ")})`;
}

/**
 * The stops are RED_GREEN_HEATMAP_STOPS (aliased as VIRIDIS_STOPS for the
 * shared ramp consumers) — red → neutral → green, not sequential viridis.
 * Both legends print the one string below so they cannot drift apart; the
 * rendered note is a position caption, not a claim about gain/loss semantics.
 */
export const MARKET_COLOR_SCALE_NOTE = "low → high · position in range, not gain/loss";

/**
 * Legibility guard for the nested map. A full snapshot has thousands of
 * names; drawing every stock inside its sector destroys the map. Keep the
 * largest N stocks per sector and roll the remainder into "Other" chunk
 * children whose areas sum to the tail — every name stays represented and
 * the sector block still equals the sum of all of its stocks.
 *
 * Measured on the live US snapshot (2,348 rows, sector mcap): at cap 12 the
 * tail folded into Other was 28.6% of total US mcap, and Finance (500
 * stocks) alone put 54% of its sector — 8.3% of the whole market — into one
 * Other tile. Cap 20 cuts the US tail share to 20.4% (Finance 45%), and the
 * chunking below stops any single chunk exceeding the largest shown tile.
 */
export const MAX_STOCKS_PER_SECTOR = 20;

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
  /** True on an "Other" rollup chunk — no symbol, so a click must not open the dock. */
  isOther?: boolean;
  /**
   * Total tail stocks in the sector across ALL its Other chunks — kept for
   * tooltip/drilldown and total checks. The painted badge is per-chunk (its
   * own `children.length`); chunk badges sum to this total.
   */
  otherTotalCount?: number;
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
  /** "Other" chunk tiles (one per chunk; a split tail contributes more than one). */
  otherBlockCount: number;
}

export interface SectorTreemapBuildOptions {
  /** Chart container width in px. Affects label visibility only — never ordering. */
  width?: number;
  /** Chart container height in px. Used with width by the tile-width proxy. */
  height?: number;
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
  const symbol = tileSymbol(row);
  const change =
    typeof row.change === "number" && Number.isFinite(row.change)
      ? pct(row.change)
      : typeof row.metricValue === "string" && row.metricValue !== ""
        ? row.metricValue
        : dash;
  const lines = labelLines(symbol, rect);
  return { show: lines > 0, lines, symbol, change };
}

/** The whole symbol a tile paints, trimmed; never an ellipsised stub. */
function tileSymbol(row: { symbol?: string; name?: string }): string {
  const raw = typeof row.symbol === "string" ? row.symbol : row.name;
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * The line count for one symbol against a concrete rect. Split out of
 * `labelPolicy` so the whole-map gate can ask the same question without
 * allocating a policy object (symbol + formatted change) per tile per tick.
 */
function labelLines(symbol: string, rect: TileLabelRect): TileLabelLines {
  const symbolWidthPx = symbol.length * FLAT_LABEL_SYMBOL_CHAR_PX;
  const width = rect?.width ?? Number.NaN;
  const height = rect?.height ?? Number.NaN;
  if (symbol.length === 0 || !Number.isFinite(width) || !Number.isFinite(height)) return 0;
  if (width >= Math.max(FLAT_LABEL_MIN_WIDTH_PX, symbolWidthPx) && height >= FLAT_LABEL_MIN_HEIGHT_PX) {
    return 2;
  }
  if (width >= symbolWidthPx && height >= MIN_LABEL_LINE_HEIGHT_PX) return 1;
  return 0;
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
  const count = tiles.length;
  const total = tiles.reduce((sum, tile) => sum + tile.value, 0);
  const sides: number[] = [];
  for (let index = 0; index < count; index++) {
    sides.push(estimatedTileHeightPx(tiles[index]!.value, total, widthPx, heightPx));
  }
  // A handful of leaves get near-square cells from ECharts, so the established
  // nested-map gate is enough and a small map's option stays byte-identical.
  // With thousands of leaves squarify produces strips, where the √area proxy
  // overstates the short edge and ECharts clips a two-line label into `SO…`.
  const dense = count > FLAT_DENSE_TILE_THRESHOLD;
  const modern = dense && !isNarrowTreemap(widthPx);
  const aspectRoot = Math.sqrt(FLAT_LABEL_ASPECT_SAFETY);
  const kinds: FlatLabelKind[] = [];
  for (let index = 0; index < count; index++) {
    const side = sides[index]!;
    if (!dense) {
      // Same floors as stockTileLabelVisible, against the side already computed.
      kinds.push(side >= MIN_LABEL_WIDTH_PX && side >= MIN_LABEL_HEIGHT_PX ? "full" : "none");
      continue;
    }
    if (!modern) {
      // Legacy narrow-pane gate, kept byte-for-byte: square proxy, both
      // floors scaled by the aspect safety, two lines or nothing.
      const symbol = tileSymbol(tiles[index]!);
      const show =
        symbol.length > 0 &&
        Number.isFinite(side) &&
        side >= FLAT_LABEL_MIN_WIDTH_PX * FLAT_LABEL_ASPECT_SAFETY &&
        side >= FLAT_LABEL_MIN_HEIGHT_PX * FLAT_LABEL_ASPECT_SAFETY;
      kinds.push(show ? "full" : "none");
      continue;
    }
    // Worst-case strip for this √area side at the tolerated aspect: the long
    // edge carries the symbol width, the short edge carries the line box.
    const lines = labelLines(tileSymbol(tiles[index]!), {
      width: side * aspectRoot,
      height: side / aspectRoot,
    });
    kinds.push(lines === 2 ? "full" : lines === 1 ? "ticker" : "none");
  }

  const cap = modern ? MAX_FLAT_LABELS : LEGACY_MAX_FLAT_LABELS;
  // Rank indices instead of allocating one {side,index,kind} object per tile.
  const ranked: number[] = [];
  for (let index = 0; index < count; index++) {
    if (kinds[index] !== "none") ranked.push(index);
  }
  ranked.sort(
    (a, b) =>
      (kinds[b] === "full" ? 1 : 0) - (kinds[a] === "full" ? 1 : 0) ||
      sides[b]! - sides[a]! ||
      a - b,
  );
  const keep = new Uint8Array(count);
  for (let rank = 0; rank < ranked.length && rank < cap; rank++) keep[ranked[rank]!] = 1;
  const desiredKind = (index: number): FlatLabelKind =>
    keep[index] ? kinds[index]! : "none";

  // Re-suppressing already-decorated tiles (a resize that moves no label across
  // a threshold) must not allocate a new array and a new label for every tile.
  // Comparing against the real inputs keeps this free of stale caches. Kind is
  // part of the comparison: a stale ticker-only formatter on a tile that has
  // grown to two lines (or shrunk below one) is always a change.
  const currentKind = (tile: FlatLabelTile): FlatLabelKind | "undecorated" => {
    const label = tile.label ?? {};
    if (label.show === true) return "formatter" in label ? "ticker" : "full";
    return label.show === false ? "none" : "undecorated";
  };
  let needsChange = false;
  for (let index = 0; index < count; index++) {
    if (currentKind(tiles[index]!) !== desiredKind(index)) {
      needsChange = true;
      break;
    }
  }
  if (!needsChange) return tiles;

  // Only the cells whose decision actually moved are rebuilt; every unchanged
  // tile keeps its previous object identity, so a tick that flips one label
  // allocates one cell, not the whole universe.
  const next = tiles.slice();
  for (let index = 0; index < count; index++) {
    const tile = tiles[index]!;
    const kind = desiredKind(index);
    if (kind === currentKind(tile)) continue;
    const { formatter: _previous, ...label } = tile.label ?? {};
    if (kind === "ticker") {
      next[index] = {
        ...tile,
        label: {
          ...label,
          show: true,
          formatter: (params: { name?: unknown }) =>
            String(params?.name ?? tile.name ?? tile.symbol ?? ""),
        },
      } as T;
    } else {
      // Full/none tiles carry no formatter: full inherits the series two-line
      // formatter, none paints nothing.
      next[index] = { ...tile, label: { ...label, show: kind === "full" } } as T;
    }
  }
  return next;
}

/** `toTreemapRow` stores a null sector as "—"; normalise that and blank strings. */
export function sectorOf(value: unknown): string {
  if (typeof value !== "string") return UNCLASSIFIED_SECTOR;
  const trimmed = value.trim();
  return trimmed === "" || trimmed === "—" ? UNCLASSIFIED_SECTOR : trimmed;
}

/**
 * Ceiling on one tile's share of the market map. A single mega-cap row (or a
 * sector block in the grouped view) otherwise swallows the treemap and every
 * other tile becomes a sliver. Applied by both market builders; the NSE and
 * sector heatmaps call the shared builder without it and stay identical.
 */
export const MARKET_TILE_MAX_SHARE = 1 / 3;

/**
 * Builds the nested treemap from the shared builder's flat tiles. The shared
 * function is called unchanged (with its sort flag off — sorting is done here
 * per sector), so the NSE and sector heatmaps keep their exact output. Tile
 * areas, missing-value dropping and metric labels all come from that one source.
 */
export function buildSectorTreemapOption(
  stocks: MarketTreemapRow[],
  metric: MarketSizeMetric,
  metrics: MetricConfig[],
  isDark: boolean,
  style: StockTreemapStyle,
  options?: SectorTreemapBuildOptions,
): SectorTreemapBuild {
  const flat = buildStockTreemapOption(
    stocks as HeatmapStock[],
    metric,
    metrics,
    isDark,
    { ...style, sortTilesByValueDesc: false },
    "metric",
    MARKET_TILE_MAX_SHARE,
  );

  const tiles = (flat.series[0].data ?? []) as SectorTreemapTile[];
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

  const parents: SectorTreemapTile[] = Array.from(groups, ([name, members]) => {
    const sorted = [...members].sort(bySizeThenName);
    const shown = sorted.slice(0, stockCap);
    const tail = sorted.slice(stockCap);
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
    const children: SectorTreemapTile[] = shown.map((child) => chartedTile(child, totalLeafValue));

    if (tail.length) {
      // Partition the desc-sorted tail greedily into consecutive chunks no
      // larger (by summed value) than the largest SHOWN stock tile, so no
      // aggregate tile dwarfs every named tile beside it. A tail stock never
      // exceeds that bound alone (shown tiles are the sector's largest), and
      // a tail whose sum fits the bound stays a single chunk — today's
      // behaviour and name. Chunk names stay sibling-unique for ECharts and
      // drilldown paths.
      const largestShown = shown[0]?.value ?? 0;
      const chunks: SectorTreemapTile[][] = [];
      let chunk: SectorTreemapTile[] = [];
      let chunkValue = 0;
      for (const child of tail) {
        if (chunk.length > 0 && chunkValue + child.value > largestShown) {
          chunks.push(chunk);
          chunk = [];
          chunkValue = 0;
        }
        chunk.push(child);
        chunkValue += child.value;
      }
      if (chunk.length) chunks.push(chunk);

      otherBlockCount += chunks.length;
      chunks.forEach((chunkStocks, index) => {
        const chunkSum = chunkStocks.reduce((sum, child) => sum + child.value, 0);
        // Painted badge is THIS chunk's own count (chunkStocks.length, the
        // same count as `children`/`metricValue` below) — repeating the whole
        // tail total on every chunk read as duplication in the live USA
        // Finance map ("+479" on five tiles). Chunk badges sum to
        // otherTotalCount; a single chunk's badge is unchanged (+tail count).
        const badge = otherCompactLabel(chunkStocks.length);
        const chunkName = otherChunkName(index, chunks.length);
        children.push({
          // Full identity stays on the datum for the tooltip; the painted
          // label is the short badge below, which survives a 4px tile.
          // `name` is the STABLE ordinal-only key ECharts identifies the node
          // by: the member count lives in `nameFull`, so a re-chunked tail
          // morphs instead of being deleted and re-entered every poll.
          name: chunkName,
          nameFull: chunks.length === 1 ? otherLabel(chunkStocks.length) : `Other ${index + 1} (${chunkStocks.length})`,
          value: chunkSum,
          isOther: true,
          otherTotalCount: tail.length,
          // Native drilldown reveals this chunk's tail stocks under the rollup.
          children: chunkStocks.map((child) => chartedTile(child, chunkSum)),
          metricLabel: "Aggregate",
          metricValue: `${chunkStocks.length} stocks`,
          label: {
            show: true,
            // ECharts ellipsises by pixel width, which a formatter cannot read.
            // "+n" is short enough never to truncate into a bare "S…"; italic
            // text and a dashed neutral hairline mark it as an aggregate, not a
            // stock. The chunk name remains in the tooltip.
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
  const option: SectorTreemapOption = {
    ...flat,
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
      // Merge polls tween tile area/colour (see the effect's setOption branch).
      // A non-zero update duration is required: with 0 the treemap update
      // animation divides by a zero maxTime and poisons shapes to NaN. The
      // drill-root restore path re-sets with notMerge and snaps, so a drilled
      // view never morphs to the root and zooms back.
      //
      // TreemapView reads `animationEasing` for updates (not
      // `animationEasingUpdate`), so both are set. 500ms, not 240ms: a full
      // market map paints one animated frame in tens of ms, so a 240ms tween
      // was over after ~2 frames and read as a snap; 500ms keeps the same
      // paint budget but spreads it over ~8-12 visible steps.
      animation: true,
      animationDurationUpdate: 500,
      animationEasing: "quadInOut",
      animationEasingUpdate: "quadInOut",
      leafDepth: 2,
      breadcrumb: {
        show: true,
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
            show: showSectorLabels,
            height: 18,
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

  return { option, stockCount: tiles.length, sectorCount: parents.length, otherBlockCount };
}

/** Named label used by the nested map's "Other (n)" rollup. */
export function otherLabel(count: number): string {
  return `Other (${count})`;
}

/**
 * Stable ECharts node name for an Other chunk: ordinal only, never the member
 * count. Treemap nodes are identified by name, so the old count-bearing name
 * ("Other 1 (3)" → "Other 1 (4)") was a remove + add between polls: the tile
 * vanished and a new one animated in from the centre instead of morphing. The
 * count stays on the datum's `nameFull` (tooltip) and the painted +n badge.
 */
export function otherChunkName(index: number, chunkCount: number): string {
  return chunkCount === 1 ? "Other" : `Other ${index + 1}`;
}

/**
 * Painted label for an Other chunk. ECharts truncates by available pixels, so
 * a formatter cannot ask for more room: the badge must be short enough to read
 * inside a tiny tile. `+n` means "n more names in this chunk".
 */
export function otherCompactLabel(count: number): string {
  return `+${count}`;
}

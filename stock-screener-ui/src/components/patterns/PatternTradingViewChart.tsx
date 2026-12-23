import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import {
  CandlestickSeries,
  ColorType,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type LineWidth,
  type TickMarkType,
  type Time,
} from "lightweight-charts";
import { typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { withAlpha } from "@/utils/color";
import type {
  ChartCandle,
  ChartIndicators,
  PatternHitDTO,
  PatternKeyPoint,
  SRZone,
} from "@/types/chartPatterns";
import {
  buildPatternTVData,
  srZoneLabel,
  type BuildPatternTVDataResult,
  type TVLevel,
  type TVLine,
  type TVMarker,
  type TVRect,
  type TVSiblingOverlay,
} from "./patternTVData";
import { ZONE_BORDER_ALPHA, ZoneBandPrimitive } from "./ZoneBandPrimitive";
import { CROSSES_LEGEND_NAME } from "./patternIndicatorData";
import { chartPriceLocale, formatChartPrice } from "./chartFormat";
import { formatIstDateStamp } from "./datetime";
import { KEY_POINTS_LEGEND_NAME, PIVOT_LEGEND_NAME } from "@/config/patterns";
import { MARKET_TIME_ZONE, toEpochSeconds, type ChartMarket } from "@/utils/chart/time";
import { tvDateBadgeLabel, tvTickMarkFormatter, tvTimeFormatter } from "@/utils/tvTimeFormat";
import type { ImpliedMove } from "@/hooks/useImpliedMove";
import { displayStatusForHit, type DisplayTone } from "./patternDisplayStatus";
import { harmonicKeyPointLabels } from "./harmonicLabels";

export interface PatternTradingViewChartProps {
  hit: PatternHitDTO | null;
  candles: ChartCandle[];
  overlays?: TVSiblingOverlay[];
  historyHits?: PatternHitDTO[];
  hiddenNames?: ReadonlySet<string>;
  /**
   * Pre-built overlay data (host builds once per payload). When omitted the
   * chart builds from `candles`/`hit`/`indicators`/`srZones` itself.
   */
  data?: BuildPatternTVDataResult;
  indicators?: ChartIndicators | null;
  srZones?: SRZone[];
  /** Chart timeframe; also rejects an indicator bundle built for another TF. */
  timeframe?: string;
  /** Symbol identity for the fit-once guard when no `hit` is supplied. */
  symbol?: string;
  /** Fixed pixel height, or `"100%"` (default) to fill the flex parent. */
  height?: number | string;
  timeZone?: string;
  market?: ChartMarket;
  /** Implied move data for ATM straddle band and cone. */
  impliedMove?: ImpliedMove | null;
}

function clampWidth(w?: number): LineWidth {
  const n = Math.round(w ?? 1);
  return (n < 1 ? 1 : n > 4 ? 4 : n) as LineWidth;
}

/** Stable empty set so the visibility effect never sees a new reference. */
const EMPTY_HIDDEN: ReadonlySet<string> = new Set<string>();

/**
 * Legend names for the optional implied-move and open-interest layers. The
 * band/cone and every OI line are opt-in: a host hides them by putting these
 * names in `hiddenNames`, and the pattern legend toggles them like any other
 * overlay.
 */
export const IMPLIED_MOVE_LEGEND_NAME = "IM";
export const OI_LEVELS_LEGEND_NAME = "OI";

/** True when both sets hold exactly the same names (order is irrelevant). */
function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
}

/**
 * Dev-only live-instance counter used by the chart perf audit to catch leaks.
 * Production builds compile the body away (`import.meta.env.DEV` is false).
 */
function trackChartInstance(delta: 1 | -1): void {
  if (!import.meta.env.DEV || typeof window === "undefined") return;
  const host = window as Window & { __patternChartInstances?: number };
  host.__patternChartInstances = Math.max(0, (host.__patternChartInstances ?? 0) + delta);
}

const CANDLE_UP = palette.MARKER_BORDER;
const CANDLE_DOWN = palette.SCALE_BLUE[6] ?? palette.NEGATIVE;
const PARTIAL_OPACITY = 0.9;

/** Crosses are noise past a dozen; keep the most recent visible ones. */
export const MAX_VISIBLE_CROSSES = 12;

/**
 * Minimum horizontal px per bar. At the old ~1.7px spacing a 250-400 bar
 * window painted 1-2px candle bodies that read as noise; 5px keeps the body
 * itself at 3px or more.
 */
export const MIN_BAR_SPACING_PX = 5;
/** The fitted pattern window never paints narrower than this. */
export const PATTERN_FIT_MIN_WIDTH_PX = 120;

/** A horizontal guide drawn for the selected hit (breakout/trigger/neckline). */
export interface PatternGuide {
  name: string;
  price: number;
  color: string;
  lineStyle: "solid" | "dashed";
}

function validPrice(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Structural guides for the selected hit: the breakout price and, when the
 * pattern carries them, a distinct neckline/trigger. Target and Stop are
 * deliberately not drawn (the user asked for them hidden entirely). The
 * stored hit DTO is the only source: `/results` strips these fields,
 * `GET /hit/{id}` keeps them. Duplicate prices collapse to the first guide.
 */
export function patternGuidesFor(hit: PatternHitDTO | null | undefined): PatternGuide[] {
  if (!hit) return [];
  const guides: PatternGuide[] = [];
  const seen = new Set<string>();
  const add = (
    name: string,
    price: number | null | undefined,
    color: string,
    lineStyle: PatternGuide["lineStyle"],
  ) => {
    if (!validPrice(price)) return;
    const key = price.toFixed(2);
    if (seen.has(key)) return;
    seen.add(key);
    guides.push({ name, price, color, lineStyle });
  };
  const breakout = validPrice(hit.breakout_level)
    ? hit.breakout_level
    : validPrice(hit.trigger_upper)
      ? hit.trigger_upper
      : hit.trigger_lower;
  add("Breakout", breakout, palette.MARKER_BORDER, "solid");
  add(
    "Neckline",
    validPrice(hit.trigger_lower) && hit.trigger_lower !== breakout ? hit.trigger_lower : null,
    palette.SCALE_BLUE[3] ?? palette.INFO,
    "dashed",
  );
  add(
    "Trigger",
    validPrice(hit.trigger_upper) &&
      hit.trigger_upper !== breakout &&
      hit.trigger_upper !== hit.trigger_lower
      ? hit.trigger_upper
      : null,
    palette.SCALE_BLUE[2] ?? palette.INFO,
    "dashed",
  );
  return guides;
}

export interface PatternFitRangeInput {
  /** First candle index of the pattern geometry. */
  startIndex: number;
  /** Last candle index of the pattern geometry. */
  endIndex: number;
  barCount: number;
  /** Plot width in px (the price axis excluded). */
  paneWidth: number;
  /** Right whitespace kept by the time scale. */
  rightOffset?: number;
}

export interface PatternFitRange {
  from: number;
  to: number;
  /** Width the pattern geometry itself receives at this range. */
  patternWidthPx: number;
}

/**
 * Logical range that frames one pattern: a small pad of context, a floor of
 * `PATTERN_FIT_MIN_WIDTH_PX` for the geometry, and a ceiling of one bar per
 * `MIN_BAR_SPACING_PX` so candles stay readable. Falls back to the whole
 * pattern when it is longer than the bar budget.
 */
export function patternFitLogicalRange(input: PatternFitRangeInput): PatternFitRange | null {
  const { barCount, paneWidth } = input;
  if (
    !Number.isFinite(barCount) ||
    barCount <= 0 ||
    !Number.isFinite(paneWidth) ||
    paneWidth <= 0 ||
    !Number.isFinite(input.startIndex) ||
    !Number.isFinite(input.endIndex)
  ) {
    return null;
  }
  const start = Math.max(0, Math.min(barCount - 1, Math.min(input.startIndex, input.endIndex)));
  const end = Math.max(0, Math.min(barCount - 1, Math.max(input.startIndex, input.endIndex)));
  // A one-bar pattern still needs a width to measure against.
  const span = Math.max(1, end - start);
  const rightOffset =
    Number.isFinite(input.rightOffset) && (input.rightOffset ?? 0) > 0 ? input.rightOffset! : 0;
  const comfortBars = Math.max(span + 2, Math.ceil(span * 2.2));
  const widthCeiling = Math.max(
    span + 2,
    Math.floor((span * paneWidth) / PATTERN_FIT_MIN_WIDTH_PX),
  );
  const barCap = Math.max(6, Math.floor(paneWidth / MIN_BAR_SPACING_PX));
  let total = Math.min(comfortBars, widthCeiling, barCap);
  total = Math.max(total, Math.min(span + 2, barCap));
  const center = (start + end) / 2;
  let from = Math.round(center - total / 2);
  const minFrom = -2;
  const maxFrom = Math.max(minFrom, barCount - 1 + rightOffset - total);
  from = Math.max(minFrom, Math.min(from, maxFrom));
  const to = from + total;
  return { from, to, patternWidthPx: (span / total) * paneWidth };
}

/**
 * Bars kept by the generic (no pattern) fit. Compact panes derive the budget
 * from their width so bar spacing never drops below `MIN_BAR_SPACING_PX`;
 * wide panes keep the historical `COMPACT_INITIAL_BAR_CAP`.
 */
export function initialBarBudget(paneWidth: number, chartWidth?: number): number {
  if (!isCompactChartWidth(chartWidth)) return COMPACT_INITIAL_BAR_CAP;
  const spacing =
    Number.isFinite(paneWidth) && paneWidth > 0
      ? Math.floor(paneWidth / MIN_BAR_SPACING_PX)
      : COMPACT_INITIAL_BAR_CAP;
  return Math.max(30, Math.min(COMPACT_INITIAL_BAR_CAP, spacing));
}

/** Nearest candle index for an epoch; candles are ascending by time. */
function nearestCandleIndex(
  candles: readonly { time: number }[],
  epoch: number,
): number | null {
  if (!Number.isFinite(epoch) || candles.length === 0) return null;
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candles[mid]!.time < epoch) lo = mid + 1;
    else hi = mid;
  }
  if (lo <= 0) return 0;
  if (lo >= candles.length) return candles.length - 1;
  const before = candles[lo - 1]!;
  const after = candles[lo]!;
  return epoch - before.time <= after.time - epoch ? lo - 1 : lo;
}

/** Epoch bounds of a hit's drawn geometry (trendlines, key points, pivots). */
function patternTimeBounds(
  hit: PatternHitDTO,
  timeZone: string,
): { from: number; to: number } | null {
  const times: number[] = [];
  const push = (value: string | null | undefined) => {
    if (!value) return;
    const epoch = toEpochSeconds(value, timeZone);
    if (Number.isFinite(epoch)) times.push(epoch);
  };
  for (const line of hit.trendlines ?? []) {
    for (const point of line) push(point.t);
  }
  for (const point of hit.key_points ?? []) push(point.t);
  for (const pivot of hit.pivots ?? []) push(pivot.t);
  if (times.length === 0) {
    push(hit.start_date);
    push(hit.end_date);
  }
  if (times.length === 0) return null;
  return { from: Math.min(...times), to: Math.max(...times) };
}

/** `B/XA 0.618`-style ratios the harmonic detector writes into `notes`. */
export function parseHarmonicRatios(notes: string | null | undefined): string[] {
  if (!notes) return [];
  const ratios: string[] = [];
  const seen = new Set<string>();
  const re = /(?:^|[\s;,()])([A-Z]{1,2}\/[A-Z]{1,2})\s+(\d*\.?\d+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(notes)) !== null) {
    const text = `${match[1]} ${match[2]}`;
    if (seen.has(text)) continue;
    seen.add(text);
    ratios.push(text);
  }
  return ratios;
}

/**
 * X/A/B/C/D for harmonic key points. The letter map is shared with the
 * ECharts fullscreen legend (`harmonicLabels.ts`).
 */
export { harmonicKeyPointLabels };

/** Chart label for one key point: harmonic pivots use X/A/B/C/D. */
export function keyPointDisplayLabel(
  hit: Pick<PatternHitDTO, "family">,
  point: PatternKeyPoint,
  index: number,
  count: number,
): string {
  if (hit.family === "harmonic") {
    const labels = harmonicKeyPointLabels(count);
    const label = labels[index];
    if (label) return label;
  }
  return point.label;
}

/** On-canvas indicator tag order; lower wins a slot when space is tight. */
const INDICATOR_LABEL_PRIORITY: readonly string[] = [
  "sma20",
  "sma50",
  "sma200",
  "bbMiddle",
  "vwap",
];

interface LabelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One compact right-edge tag drawn by the overlay label column. */
interface EdgeLabelEntry {
  name: string;
  price: number;
  color: string;
}

interface CrossMarkerEntry {
  marker: TVMarker;
  /** Candle index, used to clip crosses to the visible logical range. */
  index: number;
}

interface MarkerCache {
  data: BuildPatternTVDataResult;
  hidden: ReadonlySet<string>;
  /** Visible non-cross markers, pre-sorted by time. */
  others: TVMarker[];
  /** Visible, non-partial crosses in candle order. */
  crosses: CrossMarkerEntry[];
}

/** A price line kept across rebuilds, keyed by title + duplicate occurrence. */
interface PriceLineEntry {
  key: string;
  name: string;
  line: IPriceLine;
}

interface CachedLineLabel {
  series: { priceToCoordinate?: (price: number) => number | null };
  time: TVLine["points"][number]["time"];
  value: number;
  text: string;
  color: string;
  width: number;
  height: number;
}

interface CachedZoneLabel {
  zone: TVRect;
  fullText: string;
  compactText: string;
  fallbackTexts: string[];
  /** Alpha-composited paint strings, rebuilt only when the zone data changes. */
  fillStyle: string;
  strokeStyle: string;
  textStyle: string;
}

interface OffscreenLevel extends TVLevel {
  side: "above" | "below";
  distance: number;
}

interface CachedIndicatorLabel {
  id: string;
  label: string;
  color: string;
  series: { priceToCoordinate?: (price: number) => number | null };
  value: number;
}

interface OverlayLabelCache {
  data: BuildPatternTVDataResult;
  hidden: ReadonlySet<string>;
  locale: string;
  lines: CachedLineLabel[];
  zones: CachedZoneLabel[];
  indicators: CachedIndicatorLabel[];
  lastCandleTime: number | null;
  /** Text width cache; labels are measured once per data/locale change. */
  measure: (text: string) => number;
}

/** `Intl.NumberFormat` construction is expensive; reuse one set per locale. */
const PRICE_FORMATS = new Map<
  string,
  { full: Intl.NumberFormat; compact: Intl.NumberFormat; short: Intl.NumberFormat }
>();

function priceFormatsFor(locale: string) {
  let formats = PRICE_FORMATS.get(locale);
  if (!formats) {
    formats = {
      full: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }),
      compact: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }),
      short: new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }),
    };
    PRICE_FORMATS.set(locale, formats);
  }
  return formats;
}

/** Minimum band height (px) that earns an S/R label pill. */
export const ZONE_LABEL_MIN_BAND_HEIGHT = 12;
/** A zone pill may never cover more than this share of the plot width. */
export const ZONE_LABEL_MAX_WIDTH_RATIO = 0.45;
/**
 * Keep zone pills clear of the price-line tags lightweight-charts pins to the
 * right edge (`PDH 2037.40`, `52W High 2079.00`). Without this the label's last
 * characters sit under the tag and become unreadable.
 */
export const ZONE_LABEL_RIGHT_GUTTER = 88;
/** Height of the zone pill, including its border. */
export const ZONE_LABEL_HEIGHT = 14;
/** Backdrop of every overlay pill (zones, chips, tags). */
const ZONE_LABEL_FILL = "rgba(8,8,8,0.92)";
/** Charts narrower than this use every compact-mode reduction (labels, fit). */
export const COMPACT_CHART_WIDTH = 640;
/** Charts narrower than this use the compact (touch-count-free) label. */
export const ZONE_LABEL_COMPACT_WIDTH = COMPACT_CHART_WIDTH;
/** Price-scale margins as a fraction of the pane height. */
export const PRICE_SCALE_TOP_MARGIN = 0.08;
export const PRICE_SCALE_TOP_MARGIN_COMPACT = 0.14;
export const PRICE_SCALE_BOTTOM_MARGIN = 0.08;
/** Axis font at the 12px type floor; half of it is the smallest safe tick inset. */
export const PRICE_AXIS_FONT_HEIGHT_PX = 12;
/** Time-axis padding (px) at each edge so first/last tick labels stay whole. */
export const TIME_AXIS_EDGE_PADDING_PX = 18;
/** Bars reserved after the newest bar (kept in sync with createChart). */
const TIME_SCALE_RIGHT_OFFSET = 12;
/** Compact charts fit at most this many recent bars so bars stay ~1 px wide. */
export const COMPACT_INITIAL_BAR_CAP = 300;
/** A 3h/4h window longer than this is treated as a multi-month view. */
const MULTI_MONTH_SPAN_SECONDS = 60 * 24 * 60 * 60;
/** Badge gains a year once the visible window spans more than this. */
const DATE_BADGE_YEAR_SPAN_SECONDS = 330 * 24 * 60 * 60;

/** True only for a measured width below the compact breakpoint. */
export function isCompactChartWidth(width: number | null | undefined): boolean {
  return (
    typeof width === "number" && Number.isFinite(width) && width > 0 && width < COMPACT_CHART_WIDTH
  );
}

/** Compact charts need extra headroom so the top price tick clears the header. */
export function priceScaleTopMargin(width: number | null | undefined): number {
  return isCompactChartWidth(width) ? PRICE_SCALE_TOP_MARGIN_COMPACT : PRICE_SCALE_TOP_MARGIN;
}

/**
 * Expand a price range so every reference level is inside it, with a small
 * pad. A missing/invalid current range falls back to the levels themselves.
 */
export function priceRangeIncludingLevels(
  current: { from: number; to: number } | null,
  prices: readonly number[],
): { from: number; to: number } | null {
  const valid = prices.filter((price) => Number.isFinite(price) && price > 0);
  if (valid.length === 0) return current;
  const levelMin = Math.min(...valid);
  const levelMax = Math.max(...valid);
  const from = current && Number.isFinite(current.from) ? Math.min(current.from, levelMin) : levelMin;
  const to = current && Number.isFinite(current.to) ? Math.max(current.to, levelMax) : levelMax;
  if (!(to > from)) return { from: levelMin, to: levelMax };
  const pad = Math.max((to - from) * 0.04, 0.01);
  return { from: from - pad, to: to + pad };
}

/** Lowest tick centre lightweight-charts may draw without clipping its label. */
export function topmostVisiblePriceTickY(
  height: number,
  entireTextOnly: boolean,
  fontHeight: number = PRICE_AXIS_FONT_HEIGHT_PX,
): number {
  if (!Number.isFinite(height) || height <= 0) return Number.NaN;
  return entireTextOnly ? fontHeight / 2 : 0;
}

/** True when a tick at `y` is drawn wholly inside a `height`-px price pane. */
export function isPriceTickInsideViewport(
  y: number,
  height: number,
  fontHeight: number = PRICE_AXIS_FONT_HEIGHT_PX,
): boolean {
  if (!Number.isFinite(y) || !Number.isFinite(height) || height <= 0) return false;
  const inset = fontHeight / 2;
  return y >= inset && y <= height - 1 - inset;
}

export interface ZoneLabelCandidate {
  /** Wide label, e.g. `S 264.27 ×12`. */
  fullText: string;
  /** Narrow label without the touch count, e.g. `S 264.3`. */
  compactText: string;
  /** Progressively shorter fallbacks when even the compact label is too wide. */
  fallbackTexts?: readonly string[];
  /** Band's left edge in plot coordinates. */
  xStart: number;
  topY: number;
  bottomY: number;
}

export interface ZoneLabelPlacement extends LabelRect {
  text: string;
  compact: boolean;
}

/**
 * Choose and place one zone label. Bands shorter than
 * `ZONE_LABEL_MIN_BAND_HEIGHT` are skipped unless the caller lowers the gate
 * (the chart does, so tiny 1W/1M bands still get a readable tag).
 * Width is capped at `ZONE_LABEL_MAX_WIDTH_RATIO` of the plot; when the chosen
 * label does not fit, shorter variants are used instead of dropping the label.
 */
export function layoutZoneLabel(
  candidate: ZoneLabelCandidate,
  geometry: {
    chartWidth: number;
    paneWidth: number;
    paneHeight: number;
    measure: (text: string) => number;
    minBandHeight?: number;
  },
): ZoneLabelPlacement | null {
  const bandHeight = Math.abs(candidate.bottomY - candidate.topY);
  const minBandHeight = geometry.minBandHeight ?? ZONE_LABEL_MIN_BAND_HEIGHT;
  if (!(bandHeight >= minBandHeight)) return null;

  const compact = geometry.chartWidth < ZONE_LABEL_COMPACT_WIDTH;
  const maxWidth = Math.max(0, geometry.paneWidth * ZONE_LABEL_MAX_WIDTH_RATIO);
  const preferred = compact
    ? [candidate.compactText, ...(candidate.fallbackTexts ?? [])]
    : [candidate.fullText, candidate.compactText, ...(candidate.fallbackTexts ?? [])];
  const variants = [...new Set(preferred.filter((text) => text.length > 0))];
  if (variants.length === 0) return null;

  const text =
    variants.find((value) => geometry.measure(value) <= maxWidth) ?? variants[variants.length - 1]!;
  const h = ZONE_LABEL_HEIGHT;
  const w = geometry.measure(text);
  const x = Math.max(
    0,
    Math.min(
      candidate.xStart + 4,
      Math.max(0, geometry.paneWidth - w - ZONE_LABEL_RIGHT_GUTTER),
    ),
  );
  const y = Math.max(
    0,
    Math.min(
      (candidate.topY + candidate.bottomY) / 2 - h / 2,
      Math.max(0, geometry.paneHeight - h),
    ),
  );
  return { text, compact, x, y, w, h };
}

/**
 * Options for the initial logical range. Below `COMPACT_CHART_WIDTH` the data
 * window is capped to the most recent `maxBars` bars so 500-bar intraday
 * series are not squeezed into sub-pixel candles.
 */
export interface InitialVisibleRangeOptions {
  /** Container width; compact only when measured and below 640. */
  chartWidth?: number;
  /** Data bars kept by the compact window (default 300). */
  maxBars?: number;
}

/**
 * Logical range with leading/trailing whitespace so the first/last time tick
 * is not centred on the plot edge. `rightOffset` bars are kept and extra
 * padding is added on both sides in pixels.
 */
export function initialVisibleLogicalRange(
  barCount: number,
  rightOffset: number,
  paneWidth: number,
  edgePaddingPx: number = TIME_AXIS_EDGE_PADDING_PX,
  options: InitialVisibleRangeOptions = {},
): { from: number; to: number } | null {
  if (!Number.isFinite(barCount) || barCount <= 0) return null;
  if (!Number.isFinite(paneWidth) || paneWidth <= edgePaddingPx * 2) return null;
  const offset = Number.isFinite(rightOffset) && rightOffset > 0 ? rightOffset : 0;
  const requestedBars = options.maxBars;
  const maxBars =
    typeof requestedBars === "number" && Number.isFinite(requestedBars) && requestedBars >= 1
      ? Math.floor(requestedBars)
      : COMPACT_INITIAL_BAR_CAP;
  const compact = isCompactChartWidth(options.chartWidth);
  const fullSlots = Math.max(1, barCount - 1 + offset);
  // The compact budget includes rightOffset and both padding gutters, so the
  // visible span (and therefore the bar count on screen) never exceeds ~300.
  // Short series (fewer bars than the budget) keep the normal full fit.
  const capped = compact && fullSlots > maxBars;
  const slots = capped ? maxBars : fullSlots;
  const padBars = Math.ceil((edgePaddingPx * slots) / Math.max(1, paneWidth - edgePaddingPx * 2));
  const visibleBars = capped
    ? Math.max(1, Math.min(barCount, slots - offset - 2 * padBars))
    : barCount;
  const firstVisible = barCount - visibleBars;
  return { from: firstVisible - padBars, to: barCount - 1 + offset + padBars };
}

/** Row height of the label-occupancy buckets; a 14-16 px label spans 2-3 rows. */
const OCCUPANCY_ROW_PX = 8;

interface OccupiedSpan {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/**
 * Row-bucketed occupancy index for label placement. The old slot search
 * rescanned every placed rect for each of its 25 guard offsets (O(k^2) once a
 * frame holds k labels); bucketing rects by the rows they touch keeps a probe
 * to the two or three rows a label spans. The exact rect test is kept, so
 * edge-touching labels still count as free just like the linear scan.
 */
class LabelOccupancy {
  private readonly rows: OccupiedSpan[][];
  private readonly rowHeight: number;

  constructor(
    placed: readonly LabelRect[] = [],
    paneHeight = 0,
    rowHeight = OCCUPANCY_ROW_PX,
  ) {
    this.rowHeight = Math.max(1, rowHeight);
    const rowCount = Math.max(1, Math.ceil(Math.max(0, paneHeight) / this.rowHeight));
    this.rows = Array.from({ length: rowCount }, () => []);
    for (const rect of placed) this.add(rect);
  }

  add(rect: LabelRect): void {
    if (!(rect.w > 0) || !(rect.h > 0)) return;
    const first = Math.max(0, Math.floor(rect.y / this.rowHeight));
    const last = Math.min(
      this.rows.length - 1,
      Math.max(first, Math.ceil((rect.y + rect.h) / this.rowHeight) - 1),
    );
    const span: OccupiedSpan = {
      x0: rect.x,
      x1: rect.x + rect.w,
      y0: rect.y,
      y1: rect.y + rect.h,
    };
    for (let row = first; row <= last; row++) this.rows[row]!.push(span);
  }

  private collides(bx: number, by: number, w: number, h: number): boolean {
    const first = Math.max(0, Math.floor(by / this.rowHeight));
    const last = Math.min(
      this.rows.length - 1,
      Math.max(first, Math.ceil((by + h) / this.rowHeight) - 1),
    );
    for (let row = first; row <= last; row++) {
      for (const span of this.rows[row]!) {
        if (bx < span.x1 && bx + w > span.x0 && by < span.y1 && by + h > span.y0) {
          return true;
        }
      }
    }
    return false;
  }

  /** Nearest free vertical slot, or null when every slot collides. */
  findSlot(bx: number, w: number, desiredY: number, h: number, paneHeight: number): number | null {
    const maxY = Math.max(0, paneHeight - h);
    const start = Math.min(Math.max(desiredY, 0), maxY);
    const step = h + 2;
    for (let guard = 0; guard <= 24; guard++) {
      const candidates = guard === 0 ? [start] : [start + guard * step, start - guard * step];
      for (const by of candidates) {
        if (by < 0 || by > maxY) continue;
        if (!this.collides(bx, by, w, h)) return by;
      }
    }
    return null;
  }
}

export interface IndicatorTagCandidate {
  id: string;
  label: string;
  color: string;
  /** Anchor price coordinate; the tag stacks around this row. */
  y: number;
}

export interface ChartTagRect extends LabelRect {
  id: string;
  label: string;
  color: string;
}

const MA_TAG_IDS = new Set(["sma20", "sma50", "sma200"]);

function tagPriority(id: string): number {
  const index = INDICATOR_LABEL_PRIORITY.indexOf(id);
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

/**
 * Lay out indicator tags in the blank gutter after the last bar. Individual
 * tags are used when they fit; a crowded narrow chart collapses to at most
 * two aggregate rows (MAs / BB / VWAP) so data is never covered.
 */
export function layoutIndicatorTags(
  candidates: readonly IndicatorTagCandidate[],
  geometry: {
    paneWidth: number;
    paneHeight: number;
    /** First x after the newest candle; tags must not start left of this. */
    gutterLeft: number;
    placed?: readonly LabelRect[];
    measure: (text: string) => number;
    maxCompactRows?: number;
  },
): { tags: ChartTagRect[]; compact: boolean } {
  const h = 16;
  const sorted = [...candidates].sort((a, b) => tagPriority(a.id) - tagPriority(b.id));
  const available = geometry.paneWidth - geometry.gutterLeft - 4;
  if (available < 8 || sorted.length === 0) return { tags: [], compact: false };

  const measured = sorted.map((candidate) => ({
    ...candidate,
    w: geometry.measure(candidate.label),
  }));
  const anyOverflow = measured.some((candidate) => candidate.w > available);
  const verticalOverflow = measured.length * (h + 2) > geometry.paneHeight - 8;
  const compact = (anyOverflow && measured.length >= 3) || (measured.length >= 4 && verticalOverflow);

  let rows: Array<{ id: string; label: string; color: string; y: number }>;
  if (compact) {
    const mas = sorted.filter((candidate) => MA_TAG_IDS.has(candidate.id));
    const bb = sorted.find((candidate) => candidate.id === "bbMiddle");
    const vwap = sorted.find((candidate) => candidate.id === "vwap");
    rows = [
      ...(mas.length > 0
        ? [{ id: "mas", label: "MAs", color: mas[0]!.color, y: mas[0]!.y }]
        : []),
      ...(bb ? [{ id: bb.id, label: "BB", color: bb.color, y: bb.y }] : []),
      ...(vwap ? [{ id: vwap.id, label: "VWAP", color: vwap.color, y: vwap.y }] : []),
    ].slice(0, geometry.maxCompactRows ?? 2);
  } else {
    rows = measured.map((candidate) => ({
      id: candidate.id,
      label: candidate.label,
      color: candidate.color,
      y: candidate.y,
    }));
  }

  const placed: LabelRect[] = [...(geometry.placed ?? [])];
  const occupancy = new LabelOccupancy(placed, geometry.paneHeight);
  const tags: ChartTagRect[] = [];
  for (const row of rows) {
    const w = geometry.measure(row.label);
    if (w > available) continue;
    const x = geometry.paneWidth - w - 4;
    if (x < geometry.gutterLeft) continue;
    const y = occupancy.findSlot(x, w, row.y - h / 2, h, geometry.paneHeight);
    if (y == null) continue;
    const rect: ChartTagRect = { ...row, x, y, w, h };
    placed.push(rect);
    occupancy.add(rect);
    tags.push(rect);
  }
  return { tags, compact };
}

function markerLegendName(marker: TVMarker): string {
  if (marker.legendName) return marker.legendName;
  if (marker.group === "crosses") return CROSSES_LEGEND_NAME;
  return marker.group === "keypoints" ? KEY_POINTS_LEGEND_NAME : PIVOT_LEGEND_NAME;
}

/**
 * Compact charts render the colored cross shapes without their `GC`/`DC`
 * text; the Crosses legend still explains the colours and the marker's
 * low/high position is unchanged, so hover and crosshair behaviour is intact.
 */
export function suppressCrossMarkerText(markers: readonly TVMarker[]): TVMarker[] {
  let changed = false;
  const result = markers.map((marker) => {
    if (marker.group !== "crosses" || marker.text === "") return marker;
    changed = true;
    return { ...marker, text: "" };
  });
  return changed ? result : (markers as TVMarker[]);
}

/** First cross whose candle index is >= `value`. */
function lowerBoundCross(entries: readonly CrossMarkerEntry[], value: number): number {
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (entries[mid]!.index < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First cross whose candle index is > `value`. */
function upperBoundCross(entries: readonly CrossMarkerEntry[], value: number): number {
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (entries[mid]!.index <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Merge two time-sorted marker lists into one time-sorted list. */
function mergeSortedMarkers(a: readonly TVMarker[], b: readonly TVMarker[]): TVMarker[] {
  if (b.length === 0) return a as TVMarker[];
  if (a.length === 0) return b as TVMarker[];
  const merged: TVMarker[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    merged.push(a[i]!.time <= b[j]!.time ? a[i++]! : b[j++]!);
  }
  while (i < a.length) merged.push(a[i++]!);
  while (j < b.length) merged.push(b[j++]!);
  return merged;
}

/** Merge sorted non-cross markers with a sorted cross slice, no re-sort. */
function mergeVisibleMarkers(
  others: readonly TVMarker[],
  crosses: readonly CrossMarkerEntry[],
  start: number,
  count: number,
): TVMarker[] {
  const merged = Array.from({ length: others.length + count }) as TVMarker[];
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < others.length && j < count) {
    const other = others[i]!;
    const cross = crosses[start + j]!.marker;
    if (other.time <= cross.time) {
      merged[k++] = other;
      i++;
    } else {
      merged[k++] = cross;
      j++;
    }
  }
  while (i < others.length) merged[k++] = others[i++]!;
  while (j < count) merged[k++] = crosses[start + j++]!.marker;
  return merged;
}

/**
 * One straight edge per pattern boundary. The backend can emit a boundary as a
 * multi-point polyline (a channel carries start/mid/end); painting every point
 * as one polyline turns two boundaries into a self-crossing fan. Keeping the
 * first and last point preserves the boundary's direction and extent.
 */
export function straightenBoundaryLine(points: TVLine["points"]): TVLine["points"] {
  if (points.length <= 2) return points;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (first.time === last.time) return [first];
  return [first, last];
}

function lineStyleOf(line: TVLine): LineStyle {
  if (line.lineStyle === "dashed") return LineStyle.Dashed;
  if (line.lineStyle === "dotted") return LineStyle.Dotted;
  return line.dashed ? LineStyle.Dashed : LineStyle.Solid;
}

export interface LogicalRangeLike {
  from: number;
  to: number;
}

/** Ranges within one bar are the same viewport (programmatic echoes included). */
export function logicalRangesEqual(
  a: LogicalRangeLike | null | undefined,
  b: LogicalRangeLike | null | undefined,
): boolean {
  if (!a || !b) return false;
  return Math.abs(a.from - b.from) <= 1 && Math.abs(a.to - b.to) <= 1;
}

/**
 * Epoch window covered by the visible logical range, with one bar of slack on
 * each side so a band whose edge is just off-screen still paints its sliver.
 * `null` means "no range information" (draw everything); an inverted window
 * (`from > to`) means the viewport sits entirely past the data, so nothing can
 * be visible. Callers use this to reject off-screen zones *before* paying for
 * coordinate conversions.
 */
function visibleEpochBounds(
  candles: readonly { time: number }[],
  range: LogicalRangeLike | null,
): { from: number; to: number } | null {
  if (!range || candles.length === 0) return null;
  const first = Math.max(0, Math.floor(range.from) - 1);
  const last = Math.min(candles.length - 1, Math.ceil(range.to) + 1);
  if (first > last) return { from: Number.POSITIVE_INFINITY, to: Number.NEGATIVE_INFINITY };
  return { from: candles[first]!.time, to: candles[last]!.time };
}

interface ContentHasher {
  int(n: number): void;
  num(n: number): void;
  str(s: string | null | undefined): void;
  digest(): number;
}

/** FNV-1a rolling hash, allocation-free per call. */
function contentHasher(): ContentHasher {
  let h = 2166136261 >>> 0;
  const int = (n: number) => {
    const v = Math.round(Number.isFinite(n) ? n : 0);
    h = Math.imul(h ^ (v | 0), 16777619) >>> 0;
    h = Math.imul(h ^ Math.floor(v / 4294967296), 16777619) >>> 0;
  };
  const num = (n: number) => int((Number.isFinite(n) ? n : 0) * 100);
  const str = (s: string | null | undefined) => {
    const text = s ?? "";
    for (let i = 0; i < text.length; i++) {
      h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
    }
    h = Math.imul(h ^ 0x2c, 16777619) >>> 0;
  };
  return { int, num, str, digest: () => h };
}

function mixCandle(h: ContentHasher, candle: BuildPatternTVDataResult["candles"][number]): void {
  h.int(candle.time);
  h.num(candle.open);
  h.num(candle.high);
  h.num(candle.low);
  h.num(candle.close);
  h.int(candle.isPartial ? 1 : 0);
}

function mixVolume(h: ContentHasher, volume: BuildPatternTVDataResult["volume"][number]): void {
  h.int(volume.time);
  h.num(volume.value);
  h.str(volume.color);
}

function mixLevel(h: ContentHasher, level: TVLevel): void {
  h.str(level.title);
  h.num(level.price);
  h.str(level.color);
  h.int(level.width);
  h.str(level.lineStyle);
}

function mixLine(h: ContentHasher, line: TVLine): void {
  h.str(line.id);
  h.str(line.legendName);
  h.str(line.name);
  h.str(line.color);
  h.int(line.width);
  h.str(line.lineStyle ?? (line.dashed ? "dashed" : "solid"));
  h.str(line.label);
  h.int(line.labelEligible ? 1 : 0);
  h.str(line.labelAt);
  h.int(line.points.length);
  for (const point of line.points) {
    h.int(point.time);
    h.num(point.value);
  }
}

function mixMarker(h: ContentHasher, marker: TVMarker): void {
  h.int(marker.time);
  h.str(marker.text);
  h.str(marker.group);
  h.str(marker.legendName);
  h.str(marker.position);
  h.str(marker.shape);
  h.num(marker.price ?? Number.NaN);
  h.str(marker.color);
  h.num(marker.size ?? Number.NaN);
}

function mixZone(h: ContentHasher, zone: TVRect): void {
  h.str(zone.kind);
  h.num(zone.top);
  h.num(zone.bottom);
  h.int(zone.start);
  h.int(zone.end);
  h.num(zone.touches ?? Number.NaN);
  h.num(zone.score ?? Number.NaN);
  h.num(zone.bars_since_touch ?? Number.NaN);
  h.str(zone.legendName);
  h.str(zone.color);
}

/** Signature of one layer: a kind tag, its length and every painted field. */
function layerSignature(
  kind: string,
  length: number,
  mix: (h: ContentHasher) => void,
): string {
  const h = contentHasher();
  h.str(kind);
  h.int(length);
  mix(h);
  return `${length}|${h.digest()}`;
}

/**
 * Full content signature of one built chart payload. Revalidation rebuilds
 * this object on every arrival (phase/LevelBook/IM/live quote), often with
 * identical content; the signature lets a consumer reuse the previous object
 * or skip a repaint in that case. Every candle, point, level, marker and zone
 * is hashed, so a middle-bar correction can never be mistaken for a no-op.
 */
export function patternChartDataSignature(
  d: BuildPatternTVDataResult,
  identity = "",
): string {
  const h = contentHasher();
  h.str(identity);
  h.int(d.candles.length);
  for (const candle of d.candles) mixCandle(h, candle);
  h.int(d.volume.length);
  for (const volume of d.volume) mixVolume(h, volume);
  h.int(d.levels.length);
  for (const level of d.levels) mixLevel(h, level);
  h.int(d.lines.length);
  for (const line of d.lines) mixLine(h, line);
  h.int(d.indicatorLines.length);
  for (const line of d.indicatorLines) mixLine(h, line);
  h.int(d.markers.length);
  for (const marker of d.markers) mixMarker(h, marker);
  h.int(d.zones.length);
  for (const zone of d.zones) mixZone(h, zone);
  return `${d.candles.length}|${h.digest()}`;
}

/** Per-layer signatures: one changed layer repaints only that layer. */
function candleLayerSignature(d: BuildPatternTVDataResult, partial: number | null): string {
  return layerSignature("candles", d.candles.length, (h) => {
    for (const candle of d.candles) mixCandle(h, candle);
    h.int(d.volume.length);
    for (const volume of d.volume) mixVolume(h, volume);
    h.int(partial ?? -1);
  });
}

/** Shallow equality for the flat bar objects lightweight-charts accepts. */
function sameBar(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if ((a as Record<string, unknown>)[key] !== (b as Record<string, unknown>)[key]) {
      return false;
    }
  }
  return true;
}

/**
 * True when `next` is `prev` with only the last bar changed, or one bar
 * appended - the live-tick shape. `series.update(last)` then produces exactly
 * what `setData(next)` would, at O(1) chart work instead of O(bars). Anything
 * else (history replaced, reordered, shrunk) keeps the full `setData`.
 */
function tailUpdateOnly(prev: readonly unknown[] | null, next: readonly unknown[]): boolean {
  if (!prev || next.length < prev.length || next.length > prev.length + 1) return false;
  if (prev.length === 0) return false;
  const lastIndex = next.length - 1;
  for (let i = 0; i < lastIndex; i++) {
    if (!sameBar(prev[i], next[i])) return false;
  }
  const prevLast = prev[prev.length - 1] as { time?: number };
  const nextLast = next[lastIndex] as { time?: number } | undefined;
  if (!nextLast) return false;
  // Replacing the last bar needs the same time; appending needs a newer one.
  if (next.length === prev.length) return nextLast.time === prevLast.time;
  return (nextLast.time ?? Number.NaN) > (prevLast.time ?? Number.NaN);
}

function levelsLayerSignature(d: BuildPatternTVDataResult): string {
  return layerSignature("levels", d.levels.length, (h) => {
    for (const level of d.levels) mixLevel(h, level);
  });
}

function linesLayerSignature(d: BuildPatternTVDataResult): string {
  return layerSignature("lines", d.lines.length, (h) => {
    for (const line of d.lines) mixLine(h, line);
  });
}

function markersLayerSignature(
  d: BuildPatternTVDataResult,
  partial: number | null,
): string {
  return layerSignature("markers", d.markers.length, (h) => {
    for (const marker of d.markers) mixMarker(h, marker);
    // The partial bar's crosses are suppressed, so partial-ness is part of
    // what the marker layer paints even when the marker list itself is equal.
    h.int(partial ?? -1);
  });
}

function zonesLayerSignature(d: BuildPatternTVDataResult): string {
  return layerSignature("zones", d.zones.length, (h) => {
    for (const zone of d.zones) mixZone(h, zone);
  });
}

/** Points-only signature: a style change must not trigger `setData`. */
function pointsSignature(points: readonly { time: number; value: number }[]): string {
  return layerSignature("points", points.length, (h) => {
    for (const point of points) {
      h.int(point.time);
      h.num(point.value);
    }
  });
}

/** Style/visibility signature for an indicator series (never its points). */
function indicatorStyleSignature(line: TVLine, hidden: ReadonlySet<string>): string {
  const h = contentHasher();
  h.str(line.id);
  h.str(line.legendName);
  h.str(line.name);
  h.str(line.color);
  h.int(line.width);
  h.str(line.lineStyle ?? (line.dashed ? "dashed" : "solid"));
  h.int(hidden.has(line.legendName ?? line.name) ? 1 : 0);
  return h.digest().toString(36);
}

/** Session breaks are `{ time }` points; end labels must anchor on real values. */
function lastValuedPoint(points: TVLine["points"]): TVLine["points"][number] | undefined {
  for (let i = points.length - 1; i >= 0; i--) {
    const point = points[i]!;
    if (Number.isFinite(point.value)) return point;
  }
  return undefined;
}

export function PatternTradingViewChart(props: PatternTradingViewChartProps) {
  let containerEl: HTMLDivElement | undefined;
  let overlayEl: HTMLCanvasElement | undefined;
  let chart: IChartApi | null = null;
  let candleSeries: ISeriesApi<"Candlestick"> | null = null;
  let volumeSeries: ISeriesApi<"Histogram"> | null = null;
  /** Pattern boundary series keyed by `name|occurrence`, aligned to `d.lines`. */
  let lineSeriesByKey = new Map<string, ISeriesApi<"Line">>();
  let lineSeries: ISeriesApi<"Line">[] = [];
  const linePointSignatures = new Map<string, string>();
  let indicatorLineSeries = new Map<string, ISeriesApi<"Line">>();
  const indicatorPointSignatures = new Map<string, string>();
  const indicatorStyleSignatures = new Map<string, string>();
  let zonesPrimitive: ZoneBandPrimitive | null = null;
  let markers: ISeriesMarkersPluginApi<Time> | null = null;
  let priceLines: PriceLineEntry[] = [];
  let guidePriceLines: PriceLineEntry[] = [];
  let imLabelEntries: EdgeLabelEntry[] = [];
  let impliedMovePriceLines: Array<{ name: string; line: IPriceLine }> = [];
  let impliedMoveConeSeries: ISeriesApi<"Line">[] = [];
  let oiLevelPriceLines: Array<{ name: string; line: IPriceLine }> = [];
  // Set first in cleanup so queued RO/range/effect callbacks that fire after
  // disposal never reach the (already removed) chart APIs.
  let disposed = false;
  // Every animation frame this chart schedules is tracked so the disposal
  // cleanup can cancel all of them. An untracked frame that fires after
  // chart.remove() touches a disposed chart and keeps the instance alive.
  const pendingFrames = new Set<number>();
  function requestFrame(callback: FrameRequestCallback): number {
    const id = requestAnimationFrame((time) => {
      pendingFrames.delete(id);
      callback(time);
    });
    pendingFrames.add(id);
    return id;
  }
  function cancelFrame(id: number): void {
    if (!pendingFrames.delete(id)) return;
    cancelAnimationFrame(id);
  }
  function cancelAllFrames(): void {
    for (const id of pendingFrames) cancelAnimationFrame(id);
    pendingFrames.clear();
  }
  let hiddenRef: ReadonlySet<string> = props.hiddenNames ?? EMPTY_HIDDEN;
  let fittedKey: string | null = null;
  /** Last fit ran at a tiny pane width; the ResizeObserver re-runs it at real size. */
  let tinyFitPending = false;
  /** A tiny-fit retry frame chain is already scheduled (one at a time). */
  let tinyRetryScheduled = false;
  // One signature per painted layer: a level-only change must not repaint the
  // candles, and an unchanged indicator must not receive `setData` again.
  let lastCandleSignature: string | null = null;
  // Last arrays actually painted on the candle/volume series, so a live tick
  // can be applied with `update(last)` instead of a full `setData`.
  let paintedCandles: readonly unknown[] | null = null;
  let paintedVolume: readonly unknown[] | null = null;
  let lastLevelsSignature: string | null = null;
  let lastLinesSignature: string | null = null;
  let lastMarkersSignature: string | null = null;
  let lastZonesSignature: string | null = null;
  // Viewport ownership: once the user pans/zooms after the identity fit,
  // programmatic range moves (the implied-move extension) must not shift it.
  let userViewportInteracted = false;
  /** A wheel/pointer/touch gesture happened (not a programmatic range echo). */
  let userGestureInteracted = false;
  let programmaticLogicalRange: LogicalRangeLike | null = null;
  let pendingProgrammaticLogicalRange: LogicalRangeLike | null = null;
  function noteProgrammaticRange(range: LogicalRangeLike | null) {
    programmaticLogicalRange = range ? { from: range.from, to: range.to } : null;
    pendingProgrammaticLogicalRange = programmaticLogicalRange;
  }
  const [visibleCrossCount, setVisibleCrossCount] = createSignal(0);
  const [offscreenLevels, setOffscreenLevels] = createSignal<OffscreenLevel[]>([]);
  /** Bumped when the hidden set changes so the IM/OI paint rebuilds. */
  const [impliedRevision, setImpliedRevision] = createSignal(0);
  /** Painted width of the fitted pattern window (null before a fit). */
  const [patternFitPx, setPatternFitPx] = createSignal<number | null>(null);

  // Pan/zoom fires the visible-range callback on every frame. Marker selection
  // and overlay label metadata are data/hidden dependent, so cache them and
  // only recompute the range-dependent slice per frame.
  let markerCache: MarkerCache | null = null;
  let markerGeneration = 0;
  let markerRangeKey = "";
  let overlayCache: OverlayLabelCache | null = null;
  let overlayFrame = 0;
  let overlayGeometryDirty = true;
  let overlaySize: { width: number; height: number } | null = null;
  let overlayDpr = 0;
  // Double-buffered label rects: clear only regions painted last frame.
  let overlayDrawnRects: LabelRect[] = [];
  let overlayScratchRects: LabelRect[] = [];

  const timeZoneOf = () => props.timeZone ?? MARKET_TIME_ZONE.india;
  // The chart is created once; the callbacks read this ref so a zone change
  // repaints the axis without rebuilding the series (and losing pan/zoom).
  let timeZoneRef = timeZoneOf();
  let localeRef = chartPriceLocale(props.market);
  const tickFormatter = (time: Time, kind: TickMarkType) => {
    const timeframe = props.timeframe ?? props.hit?.timeframe;
    const range = visibleLogicalRange();
    const candles = data().candles;
    let multiMonth = false;
    if (range && candles.length > 1) {
      const from = Math.max(0, Math.floor(range.from));
      const to = Math.min(candles.length - 1, Math.ceil(range.to));
      if (to > from) {
        multiMonth = candles[to]!.time - candles[from]!.time > MULTI_MONTH_SPAN_SECONDS;
      }
    }
    // Resolve the tick's pane coordinate so the formatter can skip labels that
    // would be clipped after a user zoom/pan removes the initial edge padding.
    let x: number | null = null;
    let paneWidth: number | null = null;
    const ts = chart?.timeScale();
    if (ts && typeof ts.timeToCoordinate === "function" && typeof ts.width === "function") {
      try {
        x = ts.timeToCoordinate(time as never);
        paneWidth = ts.width();
      } catch {
        x = null;
        paneWidth = null;
      }
    }
    return tvTickMarkFormatter(time, kind, timeZoneRef, { timeframe, multiMonth, x, paneWidth });
  };
  const crosshairFormatter = (time: Time) => tvTimeFormatter(time, timeZoneRef);

  const data = createMemo<BuildPatternTVDataResult>(() => {
    const prebuilt = props.data;
    if (prebuilt) return prebuilt;
    return buildPatternTVData({
      candles: props.candles,
      hit: props.hit,
      overlays: props.overlays,
      historyHits: props.historyHits,
      indicators: props.indicators,
      srZones: props.srZones,
      timeframe: props.timeframe,
      timeZone: timeZoneOf(),
    });
  });
  const partialTime = createMemo(() => data().candles.find((c) => c.isPartial)?.time ?? null);
  /** Breakout/Trigger/Neckline guides for the selected hit. */
  const guideSpecs = createMemo(() => patternGuidesFor(props.hit));
  // The overlay pill must speak the same status word as the dock panel beside
  // the chart: a hard-coded "Forming" for any partial last bar contradicted a
  // FAILED panel on the same hit. Canonical label comes from the R1 registry;
  // the partial bar itself stays faded, testid'd, and explained in the title.
  const overlayStatus = createMemo(() => (props.hit ? displayStatusForHit(props.hit) : null));
  const overlayToneColor = (tone: DisplayTone): string =>
    tone === "success"
      ? palette.POSITIVE
      : tone === "error"
        ? palette.NEGATIVE
        : tone === "warning"
          ? palette.WARNING
          : tone === "info"
            ? palette.PRIMARY
            : palette.TEXT_MUTED;
  const hidden = () => props.hiddenNames ?? EMPTY_HIDDEN;
  const activeIndicatorCount = createMemo(
    () =>
      data().indicatorLines.filter((line) => !hidden().has(line.legendName ?? line.name)).length,
  );
  const visibleZoneCount = createMemo(
    () => data().zones.filter((zone) => !hidden().has(zone.legendName)).length,
  );
  const indicatorIds = createMemo(() =>
    data()
      .indicatorLines.flatMap((line) => (line.id ? [line.id] : []))
      .join(","),
  );
  const labelEligibleIndicatorIds = createMemo(() =>
    data()
      .indicatorLines.filter((line) => line.labelEligible)
      .flatMap((line) => (line.id ? [line.id] : []))
      .join(","),
  );

  // Accessible name/description for the canvas (role="img"), mirroring
  // PatternMiniChart: the label identifies instrument, timeframe, pattern and
  // window; the sr-only summary carries the values a sighted user reads off
  // the chart. Target/Stop are deliberately absent (not drawn).
  const a11ySummaryId = `patterns-tv-summary-${createUniqueId()}`;
  const formatHitDate = (value: string | null | undefined): string | null => {
    if (!value) return null;
    try {
      return formatIstDateStamp(value);
    } catch {
      return value;
    }
  };
  const chartRangeLabel = createMemo(() => {
    const hit = props.hit;
    if (hit) {
      const start = formatHitDate(hit.start_date);
      const end = formatHitDate(hit.end_date);
      if (start && end) return `${start} to ${end}`;
      if (start) return `from ${start}`;
      if (end) return `to ${end}`;
    }
    const count = data().candles.length;
    return count > 0 ? `${count} bars` : "";
  });
  const chartA11yLabel = createMemo(() => {
    const hit = props.hit;
    const symbol = hit?.symbol ?? props.symbol ?? "Symbol";
    const timeframe = props.timeframe ?? hit?.timeframe ?? "";
    const range = chartRangeLabel();
    const head = hit
      ? `${symbol} ${timeframe} ${hit.pattern_name} chart`
      : `${symbol} ${timeframe} price chart`;
    return `${head}${range ? `, ${range}` : ""}`.replace(/\s+/g, " ").trim();
  });
  const chartA11ySummary = createMemo(() => {
    const hit = props.hit;
    const parts: string[] = [];
    if (hit) {
      parts.push(`${hit.pattern_name} on ${hit.symbol}, ${hit.timeframe}`);
      const range = chartRangeLabel();
      if (range) parts.push(range);
      parts.push(`${hit.direction}, ${hit.status}`);
      if (hit.start_price != null && hit.end_price != null) {
        parts.push(
          `price ${formatChartPrice(hit.start_price, props.market)} to ${formatChartPrice(hit.end_price, props.market)}`,
        );
      }
      if (hit.breakout_level != null) {
        parts.push(`breakout ${formatChartPrice(hit.breakout_level, props.market)}`);
      }
      const keyPoints = hit.key_points ?? [];
      if (keyPoints.length > 0) {
        parts.push(
          `key points ${keyPoints
            .map(
              (point, index) =>
                `${keyPointDisplayLabel(hit, point, index, keyPoints.length)} ${formatChartPrice(point.price, props.market)}`,
            )
            .join(", ")}`,
        );
      }
    } else {
      parts.push(chartA11yLabel());
    }
    const levels = data()
      .levels.filter((level) => !hidden().has(level.title))
      .slice(0, 4)
      .map((level) => `${level.title} ${formatChartPrice(level.price, props.market)}`);
    if (levels.length > 0) parts.push(`levels ${levels.join(", ")}`);
    const candleCount = data().candles.length;
    if (candleCount > 0) parts.push(`${candleCount} candles`);
    return `${parts.join(". ")}.`;
  });
  const identityKey = (d: BuildPatternTVDataResult): string => {
    const first = d.candles[0]?.time ?? 0;
    const last = d.candles[d.candles.length - 1]?.time ?? 0;
    const symbol = props.symbol ?? props.hit?.symbol ?? "";
    const timeframe = props.timeframe ?? props.hit?.timeframe ?? "";
    // The inspected pattern is part of the identity: stepping to another hit
    // on the same symbol/frame must re-frame the view on that geometry.
    const hit = props.hit ? `${props.hit.id}|${props.hit.start_date ?? ""}|${props.hit.end_date ?? ""}` : "";
    return `${symbol}|${timeframe}|${first}|${last}|${hit}`;
  };

  /**
   * Price lines outside the current autoscale window are clipped by the
   * library. Surface them as compact edge badges so a 52W extreme or a wide
   * S/R level never silently disappears when the candles occupy a narrower
   * range.
   *
   * The range callback fires on every pan frame, so the scan is coalesced into
   * the overlay's animation frame. The applied list is compared by identity
   * key first, and a level that survives keeps its previous object: Solid's
   * `For` is keyed by reference, so its badge DOM is never recreated.
   */
  let offscreenDirty = false;
  let offscreenApplied: OffscreenLevel[] = [];
  const offscreenKey = (level: OffscreenLevel) =>
    `${level.title}|${level.price}|${level.side}|${level.color}`;
  const offscreenListKey = (levels: readonly OffscreenLevel[]) =>
    levels.map(offscreenKey).join("\n");

  const applyOffscreenLevels = () => {
    offscreenDirty = false;
    const candle = candleSeries;
    const clear = () => {
      if (offscreenApplied.length === 0) return;
      offscreenApplied = [];
      setOffscreenLevels([]);
    };
    if (!candle || typeof candle.priceScale !== "function") {
      clear();
      return;
    }
    let range: { from: number; to: number } | null = null;
    try {
      range = candle.priceScale().getVisibleRange();
    } catch {
      range = null;
    }
    if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) {
      clear();
      return;
    }
    const previous = new Map<string, OffscreenLevel>();
    for (const level of offscreenApplied) previous.set(offscreenKey(level), level);
    const seen = new Set<string>();
    const candidates: OffscreenLevel[] = [];
    for (const level of data().levels) {
      if (hiddenRef.has(level.title)) continue;
      const id = `${level.title}|${level.price}`;
      if (seen.has(id)) continue;
      seen.add(id);
      if (level.price > range.to) {
        candidates.push({ ...level, side: "above", distance: level.price - range.to });
      } else if (level.price < range.from) {
        candidates.push({ ...level, side: "below", distance: range.from - level.price });
      }
    }
    candidates.sort((a, b) => a.distance - b.distance);
    const next = candidates.map((candidate) => {
      const key = offscreenKey(candidate);
      const existing = previous.get(key);
      if (!existing) return candidate;
      previous.delete(key);
      return existing;
    });
    if (offscreenListKey(next) === offscreenListKey(offscreenApplied)) return;
    offscreenApplied = next;
    setOffscreenLevels(next);
  };

  /** Mark the badge list stale; the next overlay frame recomputes it once. */
  const syncOffscreenLevels = () => {
    offscreenDirty = true;
    scheduleOverlayDraw();
  };

  const levelsAbove = createMemo(() => offscreenLevels().filter((l) => l.side === "above"));
  const levelsBelow = createMemo(() => offscreenLevels().filter((l) => l.side === "below"));

  /** Expand the price scale until every visible reference level is in range. */
  const fitLevelsToRange = () => {
    const candle = candleSeries;
    if (!candle || typeof candle.priceScale !== "function") return;
    const scale = candle.priceScale();
    let current: { from: number; to: number } | null = null;
    try {
      const range = scale.getVisibleRange();
      current = range ? { from: range.from, to: range.to } : null;
    } catch {
      current = null;
    }
    const prices = [
      ...data()
        .levels.filter((level) => !hiddenRef.has(level.title))
        .map((level) => level.price),
      ...guideSpecs()
        .filter((guide) => !hiddenRef.has(guide.name))
        .map((guide) => guide.price),
    ];
    const next = priceRangeIncludingLevels(current, prices);
    if (!next) return;
    scale.setVisibleRange(next);
    if (typeof scale.setAutoScale === "function") scale.setAutoScale(false);
    syncOffscreenLevels();
  };

  onMount(() => {
    if (!containerEl) return;
    const initialHeight = containerEl.clientHeight || 360;
    const created = createChart(containerEl, {
      layout: { background: { type: ColorType.Solid, color: palette.CHART_TV_BG }, textColor: palette.TEXT },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      width: containerEl.clientWidth,
      height: initialHeight,
      timeScale: {
        borderColor: palette.BORDER,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: TIME_SCALE_RIGHT_OFFSET,
        barSpacing: 5,
        tickMarkFormatter: tickFormatter,
      },
      localization: { locale: localeRef, timeFormatter: crosshairFormatter },
      rightPriceScale: {
        borderColor: palette.BORDER,
        // Compact charts get extra headroom so the top tick clears the header;
        // any corner tick that still cannot fit is dropped, never clipped.
        scaleMargins: {
          top: priceScaleTopMargin(containerEl.clientWidth),
          bottom: PRICE_SCALE_BOTTOM_MARGIN,
        },
        entireTextOnly: true,
      },
      crosshair: { mode: 1 },
      handleScroll: true,
      handleScale: true,
    });
    chart = created;
    trackChartInstance(1);

    const bull = CANDLE_UP;
    const bear = CANDLE_DOWN;
    const candles = created.addSeries(CandlestickSeries, {
      upColor: bull,
      downColor: bear,
      borderUpColor: bull,
      borderDownColor: bear,
      wickUpColor: bull,
      wickDownColor: bear,
      borderVisible: true,
      wickVisible: true,
    });
    candleSeries = candles;

    const volume = created.addSeries(HistogramSeries, {
      color: withAlpha(palette.TEXT_MUTED, 0.3),
      priceScaleId: "",
      priceFormat: { type: "volume" },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volumeSeries = volume;
    volume.priceScale().applyOptions({
      scaleMargins: { top: 0.85, bottom: 0 },
    });

    markers = createSeriesMarkers(candles, []);

    const zonePrimitive = new ZoneBandPrimitive();
    if (typeof candles.attachPrimitive === "function") {
      candles.attachPrimitive(zonePrimitive);
      zonesPrimitive = zonePrimitive;
    }

    let appliedTopMargin = priceScaleTopMargin(containerEl.clientWidth);
    const ro = new ResizeObserver(() => {
      if (disposed) return;
      if (containerEl && chart) {
        const width = containerEl.clientWidth;
        chart.applyOptions({
          width,
          height: containerEl.clientHeight || initialHeight,
        });
        // A fit computed at a tiny pane width (host not laid out yet at
        // mount, e.g. a Storybook host measured 0×0) locks in minimum bar
        // spacing that this resize keeps — every candle compresses into a
        // right-edge sliver. Re-run the identity fit once the engine holds
        // a real pane width, unless the user has taken over the viewport.
        // The engine's own auto-size resize lands after this callback, so
        // the check runs on animation frames, not synchronously here.
        if (tinyFitPending && !userViewportInteracted && fittedKey != null) {
          scheduleTinyFitRetry();
        }
        const top = priceScaleTopMargin(width);
        if (top !== appliedTopMargin) {
          appliedTopMargin = top;
          chart.applyOptions({
            rightPriceScale: {
              scaleMargins: { top, bottom: PRICE_SCALE_BOTTOM_MARGIN },
            },
          });
        }
      }
      overlayGeometryDirty = true;
      updateMarkers();
      syncOffscreenLevels();
      scheduleOverlayDraw();
    });
    ro.observe(containerEl);

    const ts = created.timeScale();
    if (typeof ts.subscribeVisibleLogicalRangeChange === "function") {
      // Pan/zoom only changes the visible slice and the overlay coordinates;
      // both are cheap once the per-data caches are warm. A range that
      // differs from the last programmatic range is a user pan/zoom; the
      // echo of our own fit/extension matches the pending range and is not.
      const onRangeChange = (rangeArg?: LogicalRangeLike | null) => {
        if (disposed) return;
        const range = rangeArg ?? visibleLogicalRange();
        if (range && Number.isFinite(range.from) && Number.isFinite(range.to)) {
          if (
            pendingProgrammaticLogicalRange &&
            logicalRangesEqual(range, pendingProgrammaticLogicalRange)
          ) {
            pendingProgrammaticLogicalRange = null;
          } else if (
            programmaticLogicalRange &&
            !logicalRangesEqual(range, programmaticLogicalRange)
          ) {
            userViewportInteracted = true;
            pendingProgrammaticLogicalRange = null;
          }
        }
        updateMarkers();
        syncOffscreenLevels();
        scheduleOverlayDraw();
      };
      ts.subscribeVisibleLogicalRangeChange(onRangeChange);
      onCleanup(() => {
        ts.unsubscribeVisibleLogicalRangeChange?.(onRangeChange);
        if (overlayFrame) {
          cancelFrame(overlayFrame);
          overlayFrame = 0;
        }
      });
    }

    // Direct gestures mark user viewport ownership even when a range event
    // is coalesced with a programmatic echo; ignored before the first fit.
    const onUserGesture = () => {
      userGestureInteracted = true;
      if (!disposed && fittedKey) userViewportInteracted = true;
    };
    containerEl.addEventListener("wheel", onUserGesture, { passive: true });
    containerEl.addEventListener("pointerdown", onUserGesture);
    containerEl.addEventListener("touchstart", onUserGesture, { passive: true });
    onCleanup(() => {
      containerEl?.removeEventListener("wheel", onUserGesture);
      containerEl?.removeEventListener("pointerdown", onUserGesture);
      containerEl?.removeEventListener("touchstart", onUserGesture);
    });

    onCleanup(() => {
      disposed = true;
      // Cancel every queued frame (overlay paint, fit re-assert, tiny-fit
      // retry chain) before the chart APIs go away.
      cancelAllFrames();
      // Clear implied overlays before disposing chart. Forced: `disposed` is
      // already true, but the price lines/series still belong to a live chart.
      clearImpliedOverlays(true);
      ro.disconnect();
      if (zonesPrimitive && typeof candles.detachPrimitive === "function") {
        try {
          candles.detachPrimitive(zonesPrimitive);
        } catch {
          /* noop */
        }
        zonesPrimitive = null;
      }
      try {
        created.remove();
      } catch {
        /* Chart already disposed (e.g. portal/outlet teardown ran this
           cleanup twice); lightweight-charts remove() is not idempotent. */
      }
      trackChartInstance(-1);
      chart = null;
      candleSeries = null;
      volumeSeries = null;
      lineSeries = [];
      lineSeriesByKey.clear();
      linePointSignatures.clear();
      indicatorLineSeries.clear();
      indicatorPointSignatures.clear();
      indicatorStyleSignatures.clear();
      markers = null;
      priceLines = [];
      impliedMovePriceLines = [];
      impliedMoveConeSeries = [];
      oiLevelPriceLines = [];
      lastCandleSignature = null;
      paintedCandles = null;
      paintedVolume = null;
      lastLevelsSignature = null;
      lastLinesSignature = null;
      lastMarkersSignature = null;
      lastZonesSignature = null;
      offscreenDirty = false;
      offscreenApplied = [];
      tinyFitPending = false;
      tinyRetryScheduled = false;
      userViewportInteracted = false;
      userGestureInteracted = false;
      programmaticLogicalRange = null;
      pendingProgrammaticLogicalRange = null;
      markerCache = null;
      overlayCache = null;
      overlaySize = null;
      overlayDrawnRects = [];
      overlayScratchRects = [];
    });
  });

  // Rebind the axis/crosshair formatters when the session zone changes (fresh
  // callbacks repaint the time scale) and the number locale when the market does.
  createEffect(() => {
    const nextZone = timeZoneOf();
    const nextLocale = chartPriceLocale(props.market);
    const zoneChanged = nextZone !== timeZoneRef;
    const localeChanged = nextLocale !== localeRef;
    if (!zoneChanged && !localeChanged) return;
    timeZoneRef = nextZone;
    localeRef = nextLocale;
    if (disposed) return;
    chart?.applyOptions({
      ...(zoneChanged ? { timeScale: { tickMarkFormatter: tickFormatter } } : {}),
      localization: {
        ...(zoneChanged ? { timeFormatter: crosshairFormatter } : {}),
        locale: nextLocale,
      },
    });
  });

  // Explicit numeric height updates without recreate; `"100%"` is driven by the
  // ResizeObserver above (which measures the flex parent).
  createEffect(() => {
    const h = props.height;
    if (typeof h === "number" && !disposed) chart?.applyOptions({ height: h });
  });

  const visibleLogicalRange = () => {
    const ts = chart?.timeScale();
    if (!ts || typeof ts.getVisibleLogicalRange !== "function") return null;
    try {
      return ts.getVisibleLogicalRange();
    } catch {
      return null;
    }
  };

  /** Container width, falling back to the pane width in test/zero-layout hosts. */
  const chartWidthPx = (): number => {
    const measured = containerEl?.clientWidth ?? 0;
    if (Number.isFinite(measured) && measured > 0) return measured;
    const ts = chart?.timeScale();
    const pane = ts && typeof ts.width === "function" ? ts.width() : 0;
    return Number.isFinite(pane) && pane > 0 ? pane : 0;
  };

  /**
   * Fit once, then frame the selected pattern (a small pad of context, the
   * geometry at >= 120px and bars at >= 3px bodies) or, without a pattern,
   * fall back to the padded content fit with a width-derived bar cap.
   * Panning left reveals the older bars; pan/zoom are untouched after this.
   */
  const fitContentWithTimePadding = () => {
    const ts = chart?.timeScale();
    if (!ts) return;
    userGestureInteracted = false;
    let range: { from: number; to: number } | null = null;
    let fitWidth: number | null = null;
    let paneWidth = 0;
    if (typeof ts.width === "function") {
      paneWidth = ts.width();
      const timeScaleOptions = typeof ts.options === "function" ? ts.options() : null;
      // A pattern frame owns the whole pane: the 12-bar right offset would
      // otherwise eat half of a ~14-bar window and push the geometry back
      // into a sliver at the left edge. Restore it for the generic fit.
      const rightOffset = props.hit ? 0 : TIME_SCALE_RIGHT_OFFSET;
      if (timeScaleOptions && timeScaleOptions.rightOffset !== rightOffset) {
        chart?.applyOptions({ timeScale: { rightOffset } });
      }
      const hit = props.hit;
      if (paneWidth > 120 && hit) {
        const bounds = patternTimeBounds(hit, timeZoneOf());
        if (bounds) {
          const candles = data().candles;
          const startIndex = nearestCandleIndex(candles, bounds.from);
          const endIndex = nearestCandleIndex(candles, bounds.to);
          if (startIndex != null && endIndex != null) {
            const fit = patternFitLogicalRange({
              startIndex,
              endIndex,
              barCount: candles.length,
              paneWidth,
              rightOffset,
            });
            if (fit) {
              range = { from: fit.from, to: fit.to };
              fitWidth = fit.patternWidthPx;
            }
          }
        }
      }
      if (!range) {
        range = initialVisibleLogicalRange(
          data().candles.length,
          rightOffset,
          paneWidth,
          TIME_AXIS_EDGE_PADDING_PX,
          {
            chartWidth: chartWidthPx(),
            maxBars: initialBarBudget(paneWidth, chartWidthPx()),
          },
        );
      }
    }
    setPatternFitPx(fitWidth);
    // At a tiny pane width the range above is null (or padded by hundreds
    // of bars), so the fit below cannot fill a real pane. Flag it; the
    // ResizeObserver re-runs this fit at the first real size.
    tinyFitPending = !(paneWidth > 120);
    // Record the final padded range before applying it so its range-change
    // echo is recognised as programmatic, not as a user pan/zoom.
    if (range) noteProgrammaticRange(range);
    else pendingProgrammaticLogicalRange = null;
    ts.fitContent();
    if (range && typeof ts.setVisibleLogicalRange === "function") {
      ts.setVisibleLogicalRange(range);
      // The engine may clamp the requested range synchronously and deliver
      // the applied range in a later event. Record what it actually applied
      // so that echo is not mistaken for a user pan/zoom.
      try {
        const applied =
          typeof ts.getVisibleLogicalRange === "function" ? ts.getVisibleLogicalRange() : null;
        if (applied) noteProgrammaticRange(applied);
      } catch {
        /* noop */
      }
      // The engine settles fitContent asynchronously: a logical range set in
      // the same tick is clamped to the old bar spacing (observed live: a
      // 12-bar request resolved to a 119-bar window). Re-assert next frame
      // once the settle finished; a user gesture in between wins.
      if (fitWidth != null && typeof ts.applyOptions === "function") {
        const fitted = range;
        const barSpacing = paneWidth / (fitted.to - fitted.from + 1);
        requestFrame(() => {
          if (disposed || userGestureInteracted) return;
          try {
            ts.applyOptions({ barSpacing, rightOffset: 0 });
            noteProgrammaticRange(fitted);
            ts.setVisibleLogicalRange?.(fitted);
          } catch {
            /* noop */
          }
        });
      }
      // A pattern frame owns the price scale too: geometry + risk guides get a
      // padded range so Breakout/Trigger/Neckline are on screen, not clipped.
      if (fitWidth != null && candleSeries && typeof candleSeries.priceScale === "function") {
        const scale = candleSeries.priceScale();
        if (scale && typeof scale.setVisibleRange === "function") {
          const prices: number[] = guideSpecs().map((guide) => guide.price);
          const candles = data().candles;
          const first = Math.max(0, Math.floor(range.from));
          const last = Math.min(candles.length - 1, Math.ceil(range.to));
          for (let index = first; index <= last; index++) {
            const bar = candles[index];
            if (bar) prices.push(bar.high, bar.low);
          }
          if (prices.length > 0) {
            const low = Math.min(...prices);
            const high = Math.max(...prices);
            const pad = Math.max((high - low) * 0.06, 0.01);
            scale.setVisibleRange({ from: low - pad, to: high + pad });
            if (typeof scale.setAutoScale === "function") scale.setAutoScale(false);
          }
        }
      }
    } else if (!range) {
      try {
        const actual =
          typeof ts.getVisibleLogicalRange === "function" ? ts.getVisibleLogicalRange() : null;
        if (actual) noteProgrammaticRange(actual);
      } catch {
        /* noop */
      }
    }
    // A fresh identity fit returns viewport ownership to the program:
    // range events fired synchronously by fitContent above may have set
    // the user flag, and they must not stick to the new window.
    userViewportInteracted = false;
  };

  /**
   * Re-run a tiny-width identity fit once the engine pane is real. The
   * chart is created at the host's mount size (0×0 when the host has not
   * laid out yet), and the engine's auto-size resize lands a frame or two
   * after our own ResizeObserver callback — so poll on animation frames,
   * bounded, and give up quietly if the pane never becomes real (the
   * observer reschedules if the host later gains a real size).
   */
  function scheduleTinyFitRetry(attempt = 0) {
    if (tinyRetryScheduled || disposed) return;
    tinyRetryScheduled = true;
    requestFrame(() => {
      tinyRetryScheduled = false;
      if (disposed || !tinyFitPending || userViewportInteracted || fittedKey == null || !chart) return;
      const ts = chart.timeScale();
      const paneWidth = typeof ts.width === "function" ? ts.width() : 0;
      if (paneWidth > 120) {
        tinyFitPending = false;
        fitContentWithTimePadding();
        return;
      }
      if (attempt < 60) scheduleTinyFitRetry(attempt + 1);
    });
  }

  /** Data/hidden-dependent marker index; rebuilt only when either changes. */
  const buildMarkerCache = (
    d: BuildPatternTVDataResult,
    hiddenSet: ReadonlySet<string>,
  ): MarkerCache => {
    const partial = partialTime();
    const indexByTime = new Map<number, number>();
    d.candles.forEach((c, i) => indexByTime.set(c.time, i));
    const others: TVMarker[] = [];
    const crosses: CrossMarkerEntry[] = [];
    for (const marker of d.markers) {
      if (hiddenSet.has(markerLegendName(marker))) continue;
      if (marker.group !== "crosses") {
        others.push(marker);
        continue;
      }
      if (partial != null && marker.time === partial) continue;
      const index = indexByTime.get(marker.time);
      if (index == null) continue;
      crosses.push({ marker, index });
    }
    others.sort((a, b) => a.time - b.time);
    crosses.sort((a, b) => a.index - b.index);
    markerGeneration += 1;
    return { data: d, hidden: hiddenSet, others, crosses };
  };

  /**
   * Labelled circles at every backend key point (L1/H1/L2, T1/N1/T2, …).
   * Harmonic pivots read X/A/B/C/D so the zigzag is self-explanatory.
   */
  const keyPointMarkers = (): TVMarker[] => {
    const hit = props.hit;
    if (!hit || hiddenRef.has(KEY_POINTS_LEGEND_NAME)) return [];
    const points = hit.key_points ?? [];
    if (points.length === 0) return [];
    const zone = timeZoneOf();
    const out: TVMarker[] = [];
    points.forEach((point, index) => {
      const time = toEpochSeconds(point.t, zone);
      if (!Number.isFinite(time)) return;
      out.push({
        time,
        position: point.kind === "high" ? "aboveBar" : "belowBar",
        shape: "circle",
        color:
          point.tone === "bull"
            ? palette.POSITIVE
            : point.tone === "bear"
              ? palette.NEGATIVE
              : palette.WARNING,
        text: keyPointDisplayLabel(hit, point, index, points.length),
        group: "keypoints",
        legendName: KEY_POINTS_LEGEND_NAME,
        price: point.price,
        size: 1,
      });
    });
    out.sort((a, b) => a.time - b.time);
    return out;
  };

  const updateMarkers = () => {
    const plugin = markers;
    if (!plugin || disposed) return;
    const d = data();
    if (!markerCache || markerCache.data !== d || markerCache.hidden !== hiddenRef) {
      markerCache = buildMarkerCache(d, hiddenRef);
      markerRangeKey = "";
    }
    const cache = markerCache;

    // Binary-search the visible candle range instead of walking all markers.
    const range = visibleLogicalRange();
    let start = 0;
    let end = cache.crosses.length;
    if (range) {
      start = lowerBoundCross(cache.crosses, range.from - 0.5);
      end = upperBoundCross(cache.crosses, range.to + 0.5);
    }
    let count = end - start;
    if (count > MAX_VISIBLE_CROSSES) {
      start = end - MAX_VISIBLE_CROSSES;
      count = MAX_VISIBLE_CROSSES;
    }
    if (count < 0) count = 0;

    // Crosses only enter/leave at range boundaries; skip the chart API when
    // the visible marker set (and compact label mode) is unchanged.
    const compactLabels = isCompactChartWidth(chartWidthPx());
    const keyPoints = keyPointMarkers();
    const keyPointKey = keyPoints.map((marker) => `${marker.time}:${marker.text}:${marker.color}`).join(",");
    const key = `${markerGeneration}:${start}:${count}:${compactLabels ? "c" : "w"}:${keyPointKey}`;
    if (key === markerRangeKey) return;
    markerRangeKey = key;

    let shown: TVMarker[];
    if (count === 0) {
      shown = cache.others;
    } else if (cache.others.length === 0) {
      shown = Array.from({ length: count }) as TVMarker[];
      for (let i = 0; i < count; i++) shown[i] = cache.crosses[start + i]!.marker;
    } else {
      shown = mergeVisibleMarkers(cache.others, cache.crosses, start, count);
    }
    shown = mergeSortedMarkers(shown, keyPoints);
    if (compactLabels) shown = suppressCrossMarkerText(shown);
    try {
      plugin.setMarkers(shown as never);
    } catch {
      /* noop */
    }
    setVisibleCrossCount(count);
  };

  // Indicator series are reconciled by stable id: toggles only flip `visible`,
  // and an unchanged point list never reaches `setData` again.
  const syncIndicatorLines = (lines: TVLine[]) => {
    const instance = chart;
    if (!instance || disposed) return;
    const keep = new Set<string>();
    for (const line of lines) {
      if (!line.id) continue;
      keep.add(line.id);
      let series = indicatorLineSeries.get(line.id);
      if (!series) {
        series = instance.addSeries(LineSeries, {
          title: "",
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
        indicatorLineSeries.set(line.id, series);
      }
      // Reassert the quiet axis options: the series id must never reach the
      // price scale as a tag, and only the overlay canvas labels indicators.
      const style = indicatorStyleSignature(line, hiddenRef);
      if (indicatorStyleSignatures.get(line.id) !== style) {
        indicatorStyleSignatures.set(line.id, style);
        series.applyOptions({
          color: line.color,
          lineWidth: clampWidth(line.width),
          lineStyle: lineStyleOf(line),
          title: "",
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          visible: !hiddenRef.has(line.legendName ?? line.name),
        });
      }
      const points = pointsSignature(line.points);
      if (indicatorPointSignatures.get(line.id) !== points) {
        indicatorPointSignatures.set(line.id, points);
        series.setData(line.points as never);
      }
    }
    for (const [id, series] of indicatorLineSeries) {
      if (keep.has(id)) continue;
      try {
        instance.removeSeries(series);
      } catch {
        /* noop */
      }
      indicatorLineSeries.delete(id);
      indicatorPointSignatures.delete(id);
      indicatorStyleSignatures.delete(id);
    }
  };

  let lastAppliedZonesSignature: string | null = null;
  const syncZones = () => {
    const zones = data().zones.filter((zone) => !hiddenRef.has(zone.legendName));
    const signature = layerSignature("applied-zones", zones.length, (h) => {
      for (const zone of zones) mixZone(h, zone);
    });
    if (signature === lastAppliedZonesSignature) return;
    lastAppliedZonesSignature = signature;
    zonesPrimitive?.setZones(zones);
  };

  const priceLineOptions = (level: TVLevel, hidden: boolean) => ({
    price: level.price,
    color: level.color,
    lineWidth: clampWidth(level.width),
    lineStyle: level.lineStyle === "dashed" ? LineStyle.Dashed : LineStyle.Solid,
    // The overlay's right-edge label column names every line; leaving LWC's
    // axis tags on stacks seven tags into a few pixels at the pattern edge.
    axisLabelVisible: false,
    title: level.title,
    lineVisible: !hidden,
  });

  const guideLineOptions = (guide: PatternGuide, hidden: boolean) => ({
    price: guide.price,
    color: guide.color,
    lineWidth: 1 as LineWidth,
    lineStyle: guide.lineStyle === "dashed" ? LineStyle.Dashed : LineStyle.Solid,
    axisLabelVisible: false,
    title: guide.name,
    lineVisible: !hidden,
  });

  interface PriceLineSpec {
    name: string;
    options: Record<string, unknown>;
  }

  /** Update one keyed price-line set in place; only entries that vanished are removed. */
  const reconcilePriceLineSet = (
    candle: ISeriesApi<"Candlestick">,
    previousEntries: PriceLineEntry[],
    specs: readonly PriceLineSpec[],
  ): PriceLineEntry[] => {
    const previous = new Map<string, PriceLineEntry[]>();
    for (const entry of previousEntries) {
      const bucket = previous.get(entry.key);
      if (bucket) bucket.push(entry);
      else previous.set(entry.key, [entry]);
    }
    const occurrences = new Map<string, number>();
    const next: PriceLineEntry[] = [];
    for (const spec of specs) {
      const occurrence = occurrences.get(spec.name) ?? 0;
      occurrences.set(spec.name, occurrence + 1);
      const key = `${spec.name}\u0000${occurrence}`;
      const reused = previous.get(key)?.shift();
      if (reused) {
        reused.line.applyOptions(spec.options as never);
        next.push(reused);
      } else {
        next.push({
          key,
          name: spec.name,
          line: candle.createPriceLine(spec.options as never),
        });
      }
    }
    for (const bucket of previous.values()) {
      for (const entry of bucket) {
        try {
          candle.removePriceLine(entry.line);
        } catch {
          /* noop */
        }
      }
    }
    return next;
  };

  const reconcilePriceLines = (
    candle: ISeriesApi<"Candlestick">,
    levels: readonly TVLevel[],
  ) => {
    priceLines = reconcilePriceLineSet(
      candle,
      priceLines,
      levels.map((level) => ({
        name: level.title,
        options: priceLineOptions(level, hiddenRef.has(level.title)),
      })),
    );
  };

  const reconcileGuides = (candle: ISeriesApi<"Candlestick">, guides: readonly PatternGuide[]) => {
    guidePriceLines = reconcilePriceLineSet(
      candle,
      guidePriceLines,
      guides.map((guide) => ({
        name: guide.name,
        options: guideLineOptions(guide, hiddenRef.has(guide.name)),
      })),
    );
  };

  /** Update pattern series in place; only lines that vanished are removed. */
  const reconcileLineSeries = (lines: readonly TVLine[]) => {
    const instance = chart;
    if (!instance) return;
    const occurrences = new Map<string, number>();
    const keys = lines.map((line) => {
      const occurrence = occurrences.get(line.name) ?? 0;
      occurrences.set(line.name, occurrence + 1);
      return `${line.name}\u0000${occurrence}`;
    });
    const nextByKey = new Map<string, ISeriesApi<"Line">>();
    lines.forEach((line, index) => {
      const key = keys[index]!;
      let series = lineSeriesByKey.get(key);
      if (!series) {
        series = instance.addSeries(LineSeries, {
          color: line.color,
          lineWidth: clampWidth(line.width),
          lineStyle: lineStyleOf(line),
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
      } else {
        series.applyOptions({
          color: line.color,
          lineWidth: clampWidth(line.width),
          lineStyle: lineStyleOf(line),
        });
      }
      series.applyOptions({ visible: !hiddenRef.has(line.name) });
      const drawn = straightenBoundaryLine(line.points);
      const points = pointsSignature(drawn);
      if (linePointSignatures.get(key) !== points) {
        linePointSignatures.set(key, points);
        series.setData(drawn as never);
      }
      nextByKey.set(key, series);
    });
    for (const [key, series] of lineSeriesByKey) {
      if (nextByKey.has(key)) continue;
      try {
        instance.removeSeries(series);
      } catch {
        /* noop */
      }
      linePointSignatures.delete(key);
    }
    lineSeriesByKey = nextByKey;
    lineSeries = keys.map((key) => nextByKey.get(key)!);
  };

  // Paint each layer against its own signature: a level-only change touches
  // price lines only, and an indicator whose points did not move is skipped.
  createEffect(() => {
    const d = data();
    const candle = candleSeries;
    const volume = volumeSeries;
    if (!chart || !candle || !volume || disposed) return;

    const nextKey = identityKey(d);

    // Candles + volume (the partial-bar fade included).
    const candleSignature = candleLayerSignature(d, partialTime());
    let candlesChanged = false;
    if (candleSignature !== lastCandleSignature) {
      candlesChanged = true;
      lastCandleSignature = candleSignature;
      // lightweight-charts supports per-bar colour overrides: keep the still
      // forming bar only slightly muted (0.9, not the old 0.4 wash) so it stays
      // bright and readable while the badge marks it provisional.
      const partial = partialTime();
      const candleData =
        partial == null
          ? d.candles
          : d.candles.map((c) => {
              if (c.time !== partial) return c;
              const fill = withAlpha(
                c.close >= c.open ? CANDLE_UP : CANDLE_DOWN,
                PARTIAL_OPACITY,
              );
              return { ...c, color: fill, borderColor: fill, wickColor: fill };
            });
      // Volume inherits the candle family (white up / deep blue down, at
      // alpha) instead of an unrelated green/red pair with no key.
      const volumeData = d.volume.map((bar, index) => {
        const source = d.candles[index];
        const up = source ? source.close >= source.open : true;
        return {
          ...bar,
          color: withAlpha(up ? CANDLE_UP : CANDLE_DOWN, up ? 0.35 : 0.55),
        };
      });
      // A live tick only moves/appends the last bar: update it in place.
      if (tailUpdateOnly(paintedCandles, candleData) && tailUpdateOnly(paintedVolume, volumeData)) {
        candle.update(candleData[candleData.length - 1] as never);
        volume.update(volumeData[volumeData.length - 1] as never);
      } else {
        candle.setData(candleData as never);
        volume.setData(volumeData as never);
      }
      paintedCandles = candleData;
      paintedVolume = volumeData;
    }

    const levelsSignature = levelsLayerSignature(d);
    if (levelsSignature !== lastLevelsSignature) {
      lastLevelsSignature = levelsSignature;
      reconcilePriceLines(candle, d.levels);
    }
    // Risk guides are hit-scoped, not payload-scoped: reconcile in place on
    // every paint so a breakout/trigger edit never leaves a stale line behind.
    reconcileGuides(candle, guideSpecs());

    const linesSignature = linesLayerSignature(d);
    if (linesSignature !== lastLinesSignature) {
      lastLinesSignature = linesSignature;
      reconcileLineSeries(d.lines);
    }

    syncIndicatorLines(d.indicatorLines);

    // Cross indices map marker times onto candles, so a candle change also
    // invalidates the marker cache even when the marker list itself is equal.
    const markersSignature = markersLayerSignature(d, partialTime());
    if (candlesChanged || markersSignature !== lastMarkersSignature) {
      lastMarkersSignature = markersSignature;
      updateMarkers();
    }

    const zonesSignature = zonesLayerSignature(d);
    if (zonesSignature !== lastZonesSignature) {
      lastZonesSignature = zonesSignature;
      syncZones();
    }

    // Refit only when the symbol/timeframe/window identity changes, never on a
    // legend toggle or an overlay-only data update.
    if (nextKey !== fittedKey) {
      fittedKey = nextKey;
      // A fitted price range is scoped to one symbol/timeframe window; a new
      // window first returns to automatic price scaling, then the fit may
      // pin a pattern-scoped range (guides included) on top.
      const scale = candleSeries?.priceScale();
      if (scale && typeof scale.setAutoScale === "function") scale.setAutoScale(true);
      fitContentWithTimePadding();
    }
    syncOffscreenLevels();
  });

  // Helper to clear all implied-move overlays. `force` is for the disposal
  // cleanup, which sets `disposed` first but still owns live chart handles.
  function clearImpliedOverlays(force = false) {
    if (disposed && !force) return;
    impliedMovePriceLines.forEach(({ line }) => {
      try {
        candleSeries?.removePriceLine(line);
      } catch {
        /* noop */
      }
    });
    impliedMovePriceLines = [];

    impliedMoveConeSeries.forEach((series) => {
      try {
        chart?.removeSeries(series);
      } catch {
        /* noop */
      }
    });
    impliedMoveConeSeries = [];

    oiLevelPriceLines.forEach(({ line }) => {
      try {
        candleSeries?.removePriceLine(line);
      } catch {
        /* noop */
      }
    });
    oiLevelPriceLines = [];
  }

  // Implied move band (price lines) and cone (projected curves)
  createEffect(() => {
    // Rebuild when the hidden set flips an IM/OI legend entry.
    void impliedRevision();
    const im = props.impliedMove;
    const candle = candleSeries;
    const chartInstance = chart;

    // Always clear previous overlays first (defensive against refresh races)
    clearImpliedOverlays();
    imLabelEntries = [];

    if (!im || !candle || !chartInstance || disposed) {
      return;
    }

    const { upper, lower, spot, pts, dte, oiLevels } = im;
    const candles = data().candles;
    const imHidden = hiddenRef.has(IMPLIED_MOVE_LEGEND_NAME);
    const oiHidden = hiddenRef.has(OI_LEVELS_LEGEND_NAME);

    if (!imHidden) {
      // Band: upper/lower dashed price lines
      const upperLine = candle.createPriceLine({
        price: upper,
        color: palette.WARNING,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
        title: "IM +",
      });
      const lowerLine = candle.createPriceLine({
        price: lower,
        color: palette.WARNING,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
        title: "IM -",
      });
      impliedMovePriceLines = [
        { name: "IM +", line: upperLine },
        { name: "IM -", line: lowerLine },
      ];
      imLabelEntries = [
        { name: "IM +", price: upper, color: palette.WARNING },
        { name: "IM -", price: lower, color: palette.WARNING },
      ];
    }

    // OI Levels: support, resistance, max pain, flip — deduplicate by price
    // If multiple levels share the same price, keep one line with a combined title.
    const oiLevelCandidates: Array<{
      price: number;
      color: string;
      lineStyle: LineStyle;
      title: string;
    }> = [];

    if (oiLevels.support != null) {
      oiLevelCandidates.push({
        price: oiLevels.support,
        color: palette.POSITIVE,
        lineStyle: LineStyle.Dotted,
        title: "OI SUP",
      });
    }

    if (oiLevels.resistance != null) {
      oiLevelCandidates.push({
        price: oiLevels.resistance,
        color: palette.NEGATIVE,
        lineStyle: LineStyle.Dotted,
        title: "OI RES",
      });
    }

    if (oiLevels.maxPain != null) {
      oiLevelCandidates.push({
        price: oiLevels.maxPain,
        color: palette.WARNING,
        lineStyle: LineStyle.Dashed,
        title: "MAX PAIN",
      });
    }

    if (oiLevels.flip != null) {
      oiLevelCandidates.push({
        price: oiLevels.flip,
        color: palette.TEXT_MUTED,
        lineStyle: LineStyle.Dotted,
        title: "GEX FLIP",
      });
    }

    // Deduplicate by price: group candidates with the same price (rounded to 2 decimals), merge titles
    function priceKey(price: number): string {
      return price.toFixed(2);
    }
    const priceToCandidate = new Map<string, typeof oiLevelCandidates[0]>();
    for (const candidate of oiLevelCandidates) {
      const key = priceKey(candidate.price);
      const existing = priceToCandidate.get(key);
      if (existing) {
        // Merge titles: prefer MAX PAIN in title, then OI SUP/OI RES, then GEX FLIP
        const priorityOrder = { "MAX PAIN": 0, "OI SUP": 1, "OI RES": 1, "GEX FLIP": 2 } as const;
        const existingPriority = priorityOrder[existing.title.split("/")[0] as keyof typeof priorityOrder] ?? 99;
        const candidatePriority = priorityOrder[candidate.title as keyof typeof priorityOrder] ?? 99;
        const combinedTitle = [existing.title, candidate.title]
          .sort((a, b) => {
            const order = { "MAX PAIN": 0, "OI SUP": 1, "OI RES": 1, "GEX FLIP": 2 };
            return (order[a as keyof typeof order] ?? 99) - (order[b as keyof typeof order] ?? 99);
          })
          .join("/");
        existing.title = combinedTitle;
        // Use the color/style of the highest-priority title
        if (candidatePriority < existingPriority) {
          existing.color = candidate.color;
          existing.lineStyle = candidate.lineStyle;
        }
      } else {
        priceToCandidate.set(key, { ...candidate });
      }
    }

    if (!oiHidden) {
      const oiLines: Array<{ name: string; line: IPriceLine }> = [];
      for (const [, candidate] of priceToCandidate) {
        const line = candle.createPriceLine({
          price: candidate.price,
          color: candidate.color,
          lineWidth: 1,
          lineStyle: candidate.lineStyle,
          axisLabelVisible: false,
          title: candidate.title,
        });
        oiLines.push({ name: candidate.title, line });
        imLabelEntries.push({
          name: candidate.title,
          price: candidate.price,
          color: candidate.color,
        });
      }
      oiLevelPriceLines = oiLines;
    }

    // Cone: two LineSeries from last candle to expiry. A selected pattern owns
    // the viewport, and future-dated cone points shift the time scale to the
    // right (shiftVisibleRangeOnNewBar), so the cone is only drawn when no
    // pattern is framed and the IM layer is on.
    if (!imHidden && dte > 0 && candles.length > 0 && !props.hit) {
      const lastCandle = candles[candles.length - 1];
      const lastTime = lastCandle.time;

      // Expiry timestamp at IST 15:30
      const [year, month, day] = im.expiry.split("-").map(Number);
      const expiryDate = new Date(Date.UTC(year, month - 1, day, 10, 0, 0)); // 15:30 IST = 10:00 UTC

      // Generate points for each remaining calendar day to expiry
      const upperPoints: { time: Time; value: number }[] = [];
      const lowerPoints: { time: Time; value: number }[] = [];

      // Start at last candle with spot value
      upperPoints.push({ time: lastTime as Time, value: spot });
      lowerPoints.push({ time: lastTime as Time, value: spot });

      // Daily steps inherit the last bar's time-of-day, which can fall after
      // the 15:30 IST expiry instant (a post-close 15:38 IST last 1m bar puts
      // the final daily step past expiry). Appending the expiry point then
      // breaks lightweight-charts' strict ascending-time order, and a step
      // landing exactly on expiry duplicates its time. Stop before expiry;
      // the expiry point (full width, same value as the dropped step) closes
      // the cone.
      const expiryEpoch = expiryDate.getTime() / 1000;
      for (let i = 1; i <= dte; i++) {
        const progress = i / dte;
        const coneWidth = pts * Math.sqrt(progress);
        const time = lastTime + i * 24 * 60 * 60; // Add one day in seconds
        if (time >= expiryEpoch) break;
        upperPoints.push({ time: time as Time, value: spot + coneWidth });
        lowerPoints.push({ time: time as Time, value: spot - coneWidth });
      }

      // Add final expiry point at 15:30 IST (only when it extends the cone).
      if (expiryEpoch > (upperPoints.at(-1)?.time as number)) {
        const finalConeWidth = pts * Math.sqrt(1);
        upperPoints.push({ time: expiryEpoch as Time, value: spot + finalConeWidth });
        lowerPoints.push({ time: expiryEpoch as Time, value: spot - finalConeWidth });
      }

      const upperSeries = chartInstance.addSeries(LineSeries, {
        color: palette.WARNING,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      upperSeries.setData(upperPoints as never);

      const lowerSeries = chartInstance.addSeries(LineSeries, {
        color: palette.INFO,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      lowerSeries.setData(lowerPoints as never);

      impliedMoveConeSeries = [upperSeries, lowerSeries];

      // Extend visible logical range to include future points — unless the
      // user has panned/zoomed since the identity fit or a pattern is framed
      // (the pattern fit owns the viewport then). The cone simply paints into
      // the existing range in those cases.
      const ts = chartInstance.timeScale();
      if (
        !props.hit &&
        !userViewportInteracted &&
        typeof ts.getVisibleLogicalRange === "function" &&
        typeof ts.setVisibleLogicalRange === "function"
      ) {
        const range = ts.getVisibleLogicalRange();
        if (range && Number.isFinite(range.from) && Number.isFinite(range.to)) {
          const futureBars = Math.min(dte, 40) + 2;
          const nextRange = {
            from: range.from,
            to: Math.max(range.to, candles.length + futureBars),
          };
          noteProgrammaticRange(nextRange);
          ts.setVisibleLogicalRange(nextRange);
        }
      }
    }

    // The label column names the IM/OI lines; repaint it once they exist.
    scheduleOverlayDraw();

    // Cleanup function
    return () => {
      clearImpliedOverlays();
    };
  });

  /** Build the data/hidden/locale-scoped label metadata once, then reuse it. */
  const buildOverlayCache = (
    ctx: CanvasRenderingContext2D,
    d: BuildPatternTVDataResult,
    hiddenSet: ReadonlySet<string>,
    locale: string,
  ): OverlayLabelCache => {
    const measured = new Map<string, number>();
    const measure = (text: string): number => {
      let width = measured.get(text);
      if (width == null) {
        width = ctx.measureText(text).width;
        measured.set(text, width);
      }
      return width;
    };
    const formats = priceFormatsFor(locale);

    const lines: CachedLineLabel[] = [];
    d.lines.forEach((line, i) => {
      if (!line.labelEligible || hiddenSet.has(line.name)) return;
      // Keep the runtime guard: test doubles and future library builds may omit
      // the coordinate mapper, and the label pass must not throw without it.
      const series: { priceToCoordinate?: (p: number) => number | null } | undefined = lineSeries[i];
      if (!series || typeof series.priceToCoordinate !== "function") return;
      const anchor = line.labelAt === "start" ? line.points[0] : line.points[line.points.length - 1];
      if (!anchor) return;
      const text = line.label ?? line.name;
      lines.push({
        series,
        time: anchor.time,
        value: anchor.value,
        text,
        color: line.color,
        width: measure(text) + 8,
        height: 16,
      });
    });

    const zones: CachedZoneLabel[] = [];
    d.zones.forEach((zone) => {
      if (hiddenSet.has(zone.legendName)) return;
      zones.push({
        zone,
        fullText: srZoneLabel(zone, formats.full.format(zone.top)),
        compactText: srZoneLabel(zone, formats.compact.format(zone.top), true),
        fallbackTexts: [
          srZoneLabel(zone, formats.short.format(zone.top), true),
          zone.kind === "sr" ? "S/R" : zone.kind === "support" ? "S" : "R",
        ],
        // Paint strings are data-scoped: a pan frame reuses them instead of
        // rebuilding the rgba() text for every band on every draw.
        fillStyle: ZONE_LABEL_FILL,
        strokeStyle: withAlpha(zone.color, ZONE_BORDER_ALPHA),
        textStyle: zone.color,
      });
    });

    const indicators: CachedIndicatorLabel[] = [];
    d.indicatorLines.forEach((line) => {
      if (!line.labelEligible || !line.id) return;
      if (hiddenSet.has(line.legendName ?? line.name)) return;
      const series = indicatorLineSeries.get(line.id);
      if (!series || typeof series.priceToCoordinate !== "function") return;
      const anchor = lastValuedPoint(line.points);
      if (!anchor) return;
      indicators.push({
        id: line.id,
        label: line.label ?? line.name,
        color: line.color,
        series,
        value: anchor.value,
      });
    });

    const candles = d.candles;
    const lastCandle = candles[candles.length - 1];
    return {
      data: d,
      hidden: hiddenSet,
      locale,
      lines,
      zones,
      indicators,
      lastCandleTime: lastCandle ? lastCandle.time : null,
      measure,
    };
  };

  /** Coalesce multiple range/resize events into one overlay paint. */
  const scheduleOverlayDraw = (geometryDirty = false) => {
    if (disposed) return;
    if (geometryDirty) overlayGeometryDirty = true;
    if (overlayFrame) return;
    overlayFrame = requestFrame(() => {
      overlayFrame = 0;
      if (offscreenDirty) applyOffscreenLevels();
      drawEndLabels();
    });
  };

  // End labels: draw each line's name at its last point on a transparent canvas
  // overlay (same technique as TradingViewChart's entry pills). Coordinates
  // come from the chart scale + the line's own series; missing coordinates are
  // skipped. Redrawn on data change, pan/zoom and resize via the effects below.
  const drawEndLabels = () => {
    if (disposed) return;
    const canvas = overlayEl;
    if (!canvas || !chart) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    const parent = canvas.parentElement;
    if (!overlaySize || overlayGeometryDirty) {
      const rect = parent ? parent.getBoundingClientRect() : canvas.getBoundingClientRect();
      overlaySize = { width: rect.width, height: rect.height };
      overlayGeometryDirty = false;
    }
    const width = overlaySize.width;
    const height = overlaySize.height;
    // Retina is the useful ceiling: beyond 2x the extra pixels cost fill time
    // without being readable at label font sizes.
    const dpr = Math.min(
      2,
      (typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1,
    );
    const cw = Math.round(width * dpr);
    const ch = Math.round(height * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      // Assigning width/height clears the canvas; no stale pills to erase.
      overlayDrawnRects = [];
      overlayDpr = dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Clear only the pills painted last frame instead of the whole overlay.
    for (const rect of overlayDrawnRects) {
      ctx.clearRect(rect.x - 2, rect.y - 2, rect.w + 4, rect.h + 4);
    }
    overlayScratchRects.length = 0;
    if (width === 0 || height === 0) {
      overlayDrawnRects = overlayScratchRects;
      overlayScratchRects = [];
      return;
    }
    const ts = chart.timeScale();
    if (typeof ts.timeToCoordinate !== "function") return;
    ctx.font = `600 ${typeSize("micro")}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";

    const d = data();
    if (
      !overlayCache ||
      overlayCache.data !== d ||
      overlayCache.hidden !== hiddenRef ||
      overlayCache.locale !== localeRef ||
      overlayDpr !== dpr
    ) {
      overlayCache = buildOverlayCache(ctx, d, hiddenRef, localeRef);
    }
    const cache = overlayCache;
    const placed = overlayScratchRects;
    const paneWidth = typeof ts.width === "function" ? ts.width() : width;
    const timeAxisHeight = typeof ts.height === "function" ? ts.height() : 0;
    const paneHeight = Math.max(1, height - timeAxisHeight);

    // Compact charts often end on a bare day (`23`) or month (`Nov`) tick. A
    // subdued bottom-right badge names the newest visible bar without adding
    // another axis label (so the edge-clipping suppression stays untouched).
    let dateBadge: { text: string; rect: LabelRect } | null = null;
    if (isCompactChartWidth(width)) {
      const range = visibleLogicalRange();
      const candles = cache.data.candles;
      if (range && candles.length > 0) {
        const lastIndex = Math.max(0, Math.min(candles.length - 1, Math.floor(range.to)));
        const firstIndex = Math.max(0, Math.min(lastIndex, Math.ceil(range.from)));
        const last = candles[lastIndex]!;
        const first = candles[firstIndex]!;
        const includeYear = Math.abs(last.time - first.time) > DATE_BADGE_YEAR_SPAN_SECONDS;
        const text = tvDateBadgeLabel(last.time as Time, timeZoneRef, { includeYear });
        if (text) {
          const w = cache.measure(text) + 10;
          const rect = {
            x: Math.max(0, paneWidth - w - 4),
            y: Math.max(0, paneHeight - 16 - 4),
            w,
            h: 16,
          };
          dateBadge = { text, rect };
          placed.push(rect);
        }
      }
    }

    // Pattern names live as chips in the top margin (above the tallest candle
    // by the price-scale margin), never across candles or trendlines. The
    // header legend keeps the full list; this only mirrors what is visible.
    const chipHeight = 16;
    const chipX = 4;
    let chipY = 4;
    const topMarginBottom = paneHeight * priceScaleTopMargin(chartWidthPx());
    const drawChip = (text: string, color: string) => {
      const w = cache.measure(text) + 10;
      if (w > paneWidth - chipX - 4) return false;
      if (chipY + chipHeight > topMarginBottom) return false;
      placed.push({ x: chipX, y: chipY, w, h: chipHeight });
      ctx.fillStyle = "rgba(8,8,8,0.92)";
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.fillRect(chipX, chipY, w, chipHeight);
      ctx.strokeRect(chipX + 0.5, chipY + 0.5, w - 1, chipHeight - 1);
      ctx.fillStyle = color;
      ctx.fillText(text, chipX + 5, chipY + chipHeight / 2 + 0.5);
      chipY += chipHeight + 2;
      return true;
    };
    for (const label of cache.lines) drawChip(label.text, label.color);
    if (props.hit?.family === "harmonic") {
      const ratios = parseHarmonicRatios(props.hit.notes);
      if (ratios.length > 0) drawChip(ratios.join(" · "), palette.WARNING);
    }

    // Compact right-edge label column: names every price line (LevelBook
    // levels, risk guides, IM/OI) and staggers tags that would collide, so
    // the price axis no longer stacks seven tags into a few pixels at the
    // pattern's right edge.
    const edgeEntries: EdgeLabelEntry[] = [];
    for (const level of cache.data.levels) {
      if (!hiddenRef.has(level.title)) {
        edgeEntries.push({ name: level.title, price: level.price, color: level.color });
      }
    }
    for (const guide of guideSpecs()) {
      if (!hiddenRef.has(guide.name)) {
        edgeEntries.push({ name: guide.name, price: guide.price, color: guide.color });
      }
    }
    edgeEntries.push(...imLabelEntries);
    const edgeSeries = candleSeries;
    if (edgeEntries.length > 0 && edgeSeries && typeof edgeSeries.priceToCoordinate === "function") {
      const seenEdge = new Set<string>();
      const tags: Array<{
        name: string;
        color: string;
        text: string;
        y: number;
        w: number;
        h: number;
      }> = [];
      for (const entry of edgeEntries) {
        const dedupe = `${entry.name}|${entry.price}`;
        if (seenEdge.has(dedupe)) continue;
        seenEdge.add(dedupe);
        const y = edgeSeries.priceToCoordinate(entry.price);
        if (y == null || y < 0 || y > paneHeight) continue;
        const text = `${entry.name} ${formatChartPrice(entry.price, props.market)}`;
        const w = cache.measure(text) + 10;
        if (w > paneWidth - 8) continue;
        tags.push({ name: entry.name, color: entry.color, text, y, w, h: 14 });
      }
      tags.sort((a, b) => a.y - b.y);
      const bottomLimit = paneHeight - 18;
      let cursor = 2;
      for (const tag of tags) {
        tag.y = Math.max(tag.y - tag.h / 2, cursor);
        cursor = tag.y + tag.h + 2;
      }
      if (cursor - 2 > bottomLimit) {
        let limit = bottomLimit;
        for (let index = tags.length - 1; index >= 0; index--) {
          const tag = tags[index]!;
          tag.y = Math.min(tag.y, limit - tag.h);
          limit = tag.y - 2;
        }
      }
      for (const tag of tags) {
        if (tag.y < 0 || tag.y + tag.h > paneHeight) continue;
        const bx = paneWidth - tag.w - 4;
        if (bx < 0) continue;
        placed.push({ x: bx, y: tag.y, w: tag.w, h: tag.h });
        ctx.fillStyle = "rgba(8,8,8,0.9)";
        ctx.strokeStyle = tag.color;
        ctx.lineWidth = 1;
        ctx.fillRect(bx, tag.y, tag.w, tag.h);
        ctx.strokeRect(bx + 0.5, tag.y + 0.5, tag.w - 1, tag.h - 1);
        ctx.fillStyle = tag.color;
        ctx.fillText(tag.text, bx + 5, tag.y + tag.h / 2 + 0.5);
      }
    }

    // Volume uses the candle family; a two-swatch key says so.
    if (paneWidth > 160 && paneHeight > 60) {
      const keyY = paneHeight - 9;
      ctx.fillStyle = withAlpha(CANDLE_UP, 0.35);
      ctx.fillRect(4, keyY - 3, 6, 6);
      ctx.fillStyle = withAlpha(CANDLE_DOWN, 0.55);
      ctx.fillRect(13, keyY - 3, 6, 6);
      ctx.fillStyle = palette.TEXT_MUTED;
      ctx.fillText("VOL", 23, keyY);
    }

    // Indicator tags live only in the blank gutter after the newest bar (never
    // on the data, never from LWC's price scale).
    const lastBarX =
      cache.lastCandleTime != null ? ts.timeToCoordinate?.(cache.lastCandleTime as never) : null;
    if (lastBarX != null && lastBarX >= 0 && lastBarX <= paneWidth) {
      const timeScaleOptions = typeof ts.options === "function" ? ts.options() : null;
      const barSpacing = timeScaleOptions?.barSpacing ?? 6;
      // Half a bar clears the newest candle body; rightOffset guarantees the
      // tags right of this point sit on blank canvas.
      const gutterLeft = Math.min(paneWidth - 4, lastBarX + Math.max(barSpacing / 2, 2));
      const candidates: IndicatorTagCandidate[] = [];
      for (const indicator of cache.indicators) {
        const y = indicator.series.priceToCoordinate!(indicator.value);
        if (y == null || y < 0 || y > height) continue;
        candidates.push({
          id: indicator.id,
          label: indicator.label,
          color: indicator.color,
          y,
        });
      }

      const { tags } = layoutIndicatorTags(candidates, {
        paneWidth,
        paneHeight: height,
        gutterLeft,
        placed,
        measure: (text) => cache.measure(text) + 8,
      });
      for (const tag of tags) {
        placed.push(tag);
        ctx.fillStyle = "rgba(8,8,8,0.92)";
        ctx.strokeStyle = tag.color;
        ctx.lineWidth = 1;
        ctx.fillRect(tag.x, tag.y, tag.w, tag.h);
        ctx.strokeRect(tag.x + 0.5, tag.y + 0.5, tag.w - 1, tag.h - 1);
        ctx.fillStyle = tag.color;
        ctx.fillText(tag.label, tag.x + 4, tag.y + tag.h / 2 + 0.5);
      }
    }

    const zones = cache.zones;
    if (zones.length > 0) {
      // Every visible band gets a tag (the 12 px gate is only the helper's
      // default): 1W/1M bands are often a few pixels tall yet still carry a
      // useful price. Overlapping tags are stacked by the occupancy grid.
      const minBandHeight = 0;
      const zoneSeries = candleSeries;
      if (zoneSeries && typeof zoneSeries.priceToCoordinate === "function") {
        // Viewport bounds first: an off-screen band must cost zero coordinate
        // conversions (and zero paint-string builds) on every pan frame.
        const timeBounds = visibleEpochBounds(cache.data.candles, visibleLogicalRange());
        let priceBounds: { from: number; to: number } | null = null;
        if (typeof zoneSeries.priceScale === "function") {
          try {
            priceBounds = zoneSeries.priceScale().getVisibleRange();
          } catch {
            priceBounds = null;
          }
        }
        const occupancy = new LabelOccupancy(placed, paneHeight);
        for (const {
          zone,
          fullText,
          compactText,
          fallbackTexts,
          fillStyle,
          strokeStyle,
          textStyle,
        } of zones) {
          const zoneStart = Math.min(zone.start, zone.end);
          const zoneEnd = Math.max(zone.start, zone.end);
          if (timeBounds && (zoneEnd < timeBounds.from || zoneStart > timeBounds.to)) continue;
          if (priceBounds) {
            const zoneTop = Math.max(zone.top, zone.bottom);
            const zoneBottom = Math.min(zone.top, zone.bottom);
            if (zoneTop < priceBounds.from || zoneBottom > priceBounds.to) continue;
          }
          const xStart = ts.timeToCoordinate?.(zone.start as never);
          const xEnd = ts.timeToCoordinate?.(zone.end as never);
          const yTop = zoneSeries.priceToCoordinate(zone.top);
          const yBottom = zoneSeries.priceToCoordinate(zone.bottom);
          if (xStart == null || xEnd == null || yTop == null || yBottom == null) continue;
          if (xEnd < 0 || xStart > paneWidth) continue;
          if (Math.max(yTop, yBottom) < 0 || Math.min(yTop, yBottom) > paneHeight) continue;

          const padX = 4;
          const placement = layoutZoneLabel(
            { fullText, compactText, fallbackTexts, xStart, topY: yTop, bottomY: yBottom },
            {
              chartWidth: width,
              paneWidth,
              paneHeight,
              minBandHeight,
              measure: (text) => cache.measure(text) + padX * 2,
            },
          );
          if (!placement) continue;
          // Keep labels readable even when two bands sit on top of each other;
          // the first free slot wins, with the band centre as the fallback.
          const by =
            occupancy.findSlot(
              placement.x,
              placement.w,
              placement.y,
              placement.h,
              paneHeight,
            ) ?? placement.y;
          const { x: bx, w, h } = placement;
          placed.push({ x: bx, y: by, w, h });
          occupancy.add({ x: bx, y: by, w, h });
          ctx.fillStyle = fillStyle;
          ctx.strokeStyle = strokeStyle;
          ctx.lineWidth = 1;
          ctx.fillRect(bx, by, w, h);
          ctx.strokeRect(bx + 0.5, by + 0.5, w - 1, h - 1);
          ctx.fillStyle = textStyle;
          ctx.fillText(placement.text, bx + padX, by + h / 2 + 0.5);
        }
      }
    }

    // Badge reserved above so every other label avoids it; painted last so a
    // crowded zone/label pass can never hide the date.
    if (dateBadge) {
      const { text, rect } = dateBadge;
      ctx.fillStyle = "rgba(8,8,8,0.82)";
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.strokeStyle = withAlpha(palette.BORDER, 0.8);
      ctx.lineWidth = 1;
      ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);
      ctx.fillStyle = palette.TEXT_MUTED;
      ctx.fillText(text, rect.x + 5, rect.y + rect.h / 2 + 0.5);
    }

    // Swap the rect buffers so the next frame erases exactly what was painted.
    const previous = overlayDrawnRects;
    overlayDrawnRects = placed;
    overlayScratchRects = previous;
    overlayScratchRects.length = 0;
  };

  createEffect(() => {
    data();
    // Coalesced: a data change also schedules from syncOffscreenLevels, and
    // the hidden-set effect below can fire in the same flush. Painting here
    // synchronously made one change repaint the whole overlay two or three
    // times; the frame callback paints it once.
    scheduleOverlayDraw();
  });

  // Legend toggles: show/hide a pattern's line series in place (no recreate) and
  // repaint the end-label overlay so hidden lines drop their inline labels too.
  // Only the hidden set is tracked; data is read untracked so a rebuild with an
  // unchanged hidden set does not repeat the data effect's marker/zone/overlay
  // work. The set is compared by content, not identity.
  createEffect(() => {
    const next = props.hiddenNames ?? EMPTY_HIDDEN;
    if (sameStringSet(next, hiddenRef)) return;
    hiddenRef = next;
    // IM/OI price lines and the cone are created imperatively; rebuild them
    // so their legend entries can actually switch them on and off.
    setImpliedRevision((revision) => revision + 1);
    // Everything below reads data/signals; keep it untracked so only the
    // hidden set can re-run this effect.
    untrack(() => {
      if (disposed) return;
      const d = data();
      lineSeries.forEach((series, i) => {
        const line = d.lines[i];
        if (!line) return;
        series.applyOptions({ visible: !next.has(line.name) });
      });
      priceLines.forEach(({ name, line }) => {
        const hidden = next.has(name);
        line.applyOptions({ lineVisible: !hidden, axisLabelVisible: !hidden });
      });
      guidePriceLines.forEach(({ name, line }) => {
        const hidden = next.has(name);
        line.applyOptions({ lineVisible: !hidden, axisLabelVisible: false });
      });
      indicatorLineSeries.forEach((series, id) => {
        const line = d.indicatorLines.find((candidate) => candidate.id === id);
        if (!line) return;
        series.applyOptions({ visible: !next.has(line.legendName ?? line.name) });
      });
      updateMarkers();
      syncZones();
      syncOffscreenLevels();
      scheduleOverlayDraw();
    });
  });

  return (
    <div
      data-testid="patterns-tv-chart"
      data-partial={partialTime() != null ? "true" : undefined}
      data-active-indicators={String(activeIndicatorCount())}
      data-indicator-ids={indicatorIds()}
      data-label-eligible-indicators={labelEligibleIndicatorIds()}
      data-visible-crosses={String(visibleCrossCount())}
      data-visible-zones={String(visibleZoneCount())}
      data-pattern-fit-px={patternFitPx() != null ? String(Math.round(patternFitPx()!)) : undefined}
      className="relative flex min-h-0 w-full flex-col"
      style={{ height: typeof props.height === "number" ? `${props.height}px` : (props.height ?? "100%") }}
    >
      <Show when={partialTime() != null}>
        <span
          data-testid="patterns-tv-partial-badge"
          className="pointer-events-none absolute right-2 top-1 z-[4] rounded-fin border px-1.5 py-0.5 font-mono text-ui-micro font-semibold uppercase tracking-wide"
          style={{
            color: overlayStatus() ? overlayToneColor(overlayStatus()!.tone) : palette.WARNING,
            "border-color": withAlpha(
              overlayStatus() ? overlayToneColor(overlayStatus()!.tone) : palette.WARNING,
              0.5,
            ),
            "background-color": withAlpha(palette.BG, 0.85),
          }}
          title={
            overlayStatus()
              ? `${overlayStatus()!.tooltip} · The last candle is still forming`
              : "The last candle is still forming"
          }
        >
          {overlayStatus()?.label ?? "Forming"}
        </span>
      </Show>
      <div
        ref={(el) => (containerEl = el)}
        role="img"
        aria-label={chartA11yLabel()}
        aria-describedby={a11ySummaryId}
        className="relative min-h-0 w-full flex-1"
      />
      <span
        id={a11ySummaryId}
        data-testid="patterns-tv-chart-summary"
        class="sr-only"
      >
        {chartA11ySummary()}
      </span>
      <canvas
        ref={(el) => (overlayEl = el)}
        aria-hidden="true"
        data-testid="patterns-tv-overlay"
        style={{ position: "absolute", inset: "0", "pointer-events": "none", "z-index": 3 }}
      />
      <Show when={levelsAbove().length > 0}>
        <div
          data-testid="patterns-tv-offscreen-above"
          class="pointer-events-none absolute right-2 top-8 z-[4] flex max-w-[calc(100%-96px)] flex-wrap justify-end gap-1"
        >
          <For each={levelsAbove().slice(0, 3)}>
            {(level) => (
              <button
                type="button"
                data-testid={`patterns-tv-offscreen-above-${level.title}`}
                onClick={fitLevelsToRange}
                class="pointer-events-auto cursor-pointer rounded-fin border px-1.5 py-0.5 font-mono text-ui-micro font-semibold"
                style={{
                  color: level.color,
                  "border-color": withAlpha(level.color, 0.5),
                  "background-color": withAlpha(palette.BG, 0.85),
                }}
                title={`${level.title} ${formatChartPrice(level.price, props.market)} is above the visible range; click to fit all levels`}
              >
                ↑ {level.title} {formatChartPrice(level.price, props.market)}
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={levelsBelow().length > 0}>
        <div
          data-testid="patterns-tv-offscreen-below"
          class="pointer-events-none absolute left-2 z-[4] flex max-w-[calc(100%-80px)] flex-wrap gap-1"
          style={{ bottom: "56px" }}
        >
          <For each={levelsBelow().slice(0, 3)}>
            {(level) => (
              <button
                type="button"
                data-testid={`patterns-tv-offscreen-below-${level.title}`}
                onClick={fitLevelsToRange}
                class="pointer-events-auto cursor-pointer rounded-fin border px-1.5 py-0.5 font-mono text-ui-micro font-semibold"
                style={{
                  color: level.color,
                  "border-color": withAlpha(level.color, 0.5),
                  "background-color": withAlpha(palette.BG, 0.85),
                }}
                title={`${level.title} ${formatChartPrice(level.price, props.market)} is below the visible range; click to fit all levels`}
              >
                ↓ {level.title} {formatChartPrice(level.price, props.market)}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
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
import { KEY_POINTS_LEGEND_NAME, PIVOT_LEGEND_NAME } from "@/config/patterns";
import { MARKET_TIME_ZONE, type ChartMarket } from "@/utils/chart/time";
import { tvDateBadgeLabel, tvTickMarkFormatter, tvTimeFormatter } from "@/utils/tvTimeFormat";
import type { ImpliedMove } from "@/hooks/useImpliedMove";
import { displayStatusForHit, type DisplayTone } from "./patternDisplayStatus";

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

const CANDLE_UP = palette.MARKER_BORDER;
const CANDLE_DOWN = palette.SCALE_BLUE[6] ?? palette.NEGATIVE;
const PARTIAL_OPACITY = 0.4;

/** Crosses are noise past a dozen; keep the most recent visible ones. */
export const MAX_VISIBLE_CROSSES = 12;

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

function overlaps(
  placed: readonly LabelRect[],
  bx: number,
  by: number,
  w: number,
  h: number,
): boolean {
  return placed.some((p) => bx < p.x + p.w && bx + w > p.x && by < p.y + p.h && by + h > p.y);
}

/** Nearest free vertical slot, or null when every slot collides. */
function findVerticalSlot(
  placed: readonly LabelRect[],
  bx: number,
  w: number,
  desiredY: number,
  h: number,
  paneHeight: number,
): number | null {
  const maxY = Math.max(0, paneHeight - h);
  const start = Math.min(Math.max(desiredY, 0), maxY);
  const step = h + 2;
  for (let guard = 0; guard <= 24; guard++) {
    const candidates = guard === 0 ? [start] : [start + guard * step, start - guard * step];
    for (const by of candidates) {
      if (by < 0 || by > maxY) continue;
      if (!overlaps(placed, bx, by, w, h)) return by;
    }
  }
  return null;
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
  const tags: ChartTagRect[] = [];
  for (const row of rows) {
    const w = geometry.measure(row.label);
    if (w > available) continue;
    const x = geometry.paneWidth - w - 4;
    if (x < geometry.gutterLeft) continue;
    const y = findVerticalSlot(placed, x, w, row.y - h / 2, h, geometry.paneHeight);
    if (y == null) continue;
    const rect: ChartTagRect = { ...row, x, y, w, h };
    placed.push(rect);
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
 * Cheap content signature of one built chart payload. Revalidation rebuilds
 * this object on every arrival (phase/LevelBook/IM/live quote), often with
 * identical content; the signature lets the data effect skip `setData` and
 * price/trend-line recreation entirely in that case. Rolling hash over
 * candle count + first/last bar (time/OHLC/partial), volume ends, every
 * level/line/marker/zone key field and indicator ids + end points — O(n)
 * with no allocation, like `candleSignature` in TradingViewChart.
 */
export function patternChartDataSignature(
  d: BuildPatternTVDataResult,
  identity = "",
): string {
  let h = 2166136261 >>> 0;
  const mixInt = (n: number) => {
    const v = Math.round(Number.isFinite(n) ? n : 0);
    h = Math.imul(h ^ (v | 0), 16777619) >>> 0;
    h = Math.imul(h ^ Math.floor(v / 4294967296), 16777619) >>> 0;
  };
  const mixNum = (n: number) => mixInt((Number.isFinite(n) ? n : 0) * 100);
  const mixStr = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    }
    h = Math.imul(h ^ 0x2c, 16777619) >>> 0;
  };
  mixStr(identity);

  const mixCandleEnds = (candles: BuildPatternTVDataResult["candles"]) => {
    mixInt(candles.length);
    const ends = [candles[0], candles[candles.length - 1]];
    for (const c of ends) {
      if (!c) continue;
      mixInt(c.time);
      mixNum(c.open);
      mixNum(c.high);
      mixNum(c.low);
      mixNum(c.close);
      mixInt(c.isPartial ? 1 : 0);
    }
  };
  mixCandleEnds(d.candles);

  mixInt(d.volume.length);
  for (const vol of [d.volume[0], d.volume[d.volume.length - 1]]) {
    if (!vol) continue;
    mixInt(vol.time);
    mixNum(vol.value);
    mixStr(vol.color);
  }

  for (const level of d.levels) {
    mixStr(level.title);
    mixNum(level.price);
    mixStr(level.color);
    mixInt(level.width);
    mixStr(level.lineStyle);
  }

  const mixLine = (line: TVLine) => {
    mixStr(line.id ?? "");
    mixStr(line.legendName ?? "");
    mixStr(line.name);
    mixStr(line.color);
    mixInt(line.width);
    mixStr(line.lineStyle ?? (line.dashed ? "dashed" : "solid"));
    mixStr(line.label ?? "");
    mixInt(line.labelEligible ? 1 : 0);
    mixStr(line.labelAt ?? "");
    mixInt(line.points.length);
    for (const point of [line.points[0], line.points[line.points.length - 1]]) {
      if (!point) continue;
      mixInt(point.time);
      mixNum(point.value);
    }
  };
  for (const line of d.lines) mixLine(line);
  for (const line of d.indicatorLines) mixLine(line);

  mixInt(d.markers.length);
  for (const marker of d.markers) {
    mixInt(marker.time);
    mixStr(marker.text);
    mixStr(marker.group ?? "");
    mixStr(marker.legendName ?? "");
    mixStr(marker.position);
    mixStr(marker.shape);
    mixNum(marker.price ?? Number.NaN);
  }

  mixInt(d.zones.length);
  for (const zone of d.zones) {
    mixStr(zone.kind);
    mixNum(zone.top);
    mixNum(zone.bottom);
    mixInt(zone.start);
    mixInt(zone.end);
    mixNum(zone.touches ?? Number.NaN);
    mixNum(zone.score ?? Number.NaN);
    mixStr(zone.legendName);
    mixStr(zone.color);
  }

  return `${d.candles.length}|${h}`;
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
  let lineSeries: ISeriesApi<"Line">[] = [];
  let indicatorLineSeries = new Map<string, ISeriesApi<"Line">>();
  let zonesPrimitive: ZoneBandPrimitive | null = null;
  let markers: ISeriesMarkersPluginApi<Time> | null = null;
  let priceLines: Array<{ name: string; line: IPriceLine }> = [];
  let impliedMovePriceLines: Array<{ name: string; line: IPriceLine }> = [];
  let impliedMoveConeSeries: ISeriesApi<"Line">[] = [];
  let oiLevelPriceLines: Array<{ name: string; line: IPriceLine }> = [];
  // Set first in cleanup so queued RO/range/effect callbacks that fire after
  // disposal never reach the (already removed) chart APIs.
  let disposed = false;
  let hiddenRef: ReadonlySet<string> = props.hiddenNames ?? EMPTY_HIDDEN;
  let fittedKey: string | null = null;
  /** Last fit ran at a tiny pane width; the ResizeObserver re-runs it at real size. */
  let tinyFitPending = false;
  /** A tiny-fit retry frame chain is already scheduled (one at a time). */
  let tinyRetryScheduled = false;
  let lastAppliedSignature: string | null = null;
  // Viewport ownership: once the user pans/zooms after the identity fit,
  // programmatic range moves (the implied-move extension) must not shift it.
  let userViewportInteracted = false;
  let programmaticLogicalRange: LogicalRangeLike | null = null;
  let pendingProgrammaticLogicalRange: LogicalRangeLike | null = null;
  function noteProgrammaticRange(range: LogicalRangeLike | null) {
    programmaticLogicalRange = range ? { from: range.from, to: range.to } : null;
    pendingProgrammaticLogicalRange = programmaticLogicalRange;
  }
  const [visibleCrossCount, setVisibleCrossCount] = createSignal(0);
  const [offscreenLevels, setOffscreenLevels] = createSignal<OffscreenLevel[]>([]);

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
  const identityKey = (d: BuildPatternTVDataResult): string => {
    const first = d.candles[0]?.time ?? 0;
    const last = d.candles[d.candles.length - 1]?.time ?? 0;
    const symbol = props.symbol ?? props.hit?.symbol ?? "";
    const timeframe = props.timeframe ?? props.hit?.timeframe ?? "";
    return `${symbol}|${timeframe}|${first}|${last}`;
  };

  /**
   * Price lines outside the current autoscale window are clipped by the
   * library. Surface them as compact edge badges so a 52W extreme or a wide
   * S/R level never silently disappears when the candles occupy a narrower
   * range.
   */
  const syncOffscreenLevels = () => {
    const candle = candleSeries;
    if (!candle || typeof candle.priceScale !== "function") {
      setOffscreenLevels([]);
      return;
    }
    let range: { from: number; to: number } | null = null;
    try {
      range = candle.priceScale().getVisibleRange();
    } catch {
      range = null;
    }
    if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) {
      setOffscreenLevels([]);
      return;
    }
    const seen = new Set<string>();
    const next: OffscreenLevel[] = [];
    for (const level of data().levels) {
      if (hiddenRef.has(level.title)) continue;
      const id = `${level.title}|${level.price}`;
      if (seen.has(id)) continue;
      seen.add(id);
      if (level.price > range.to) {
        next.push({ ...level, side: "above", distance: level.price - range.to });
      } else if (level.price < range.from) {
        next.push({ ...level, side: "below", distance: range.from - level.price });
      }
    }
    next.sort((a, b) => a.distance - b.distance);
    setOffscreenLevels(next);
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
    const prices = data()
      .levels.filter((level) => !hiddenRef.has(level.title))
      .map((level) => level.price);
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
      const onResize = () => {
        if (disposed) return;
        overlayGeometryDirty = true;
        updateMarkers();
        syncOffscreenLevels();
        scheduleOverlayDraw();
      };
      ts.subscribeVisibleLogicalRangeChange(onRangeChange);
      window.addEventListener("resize", onResize);
      const parentRo = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
      if (containerEl && parentRo) parentRo.observe(containerEl);
      onCleanup(() => {
        ts.unsubscribeVisibleLogicalRangeChange?.(onRangeChange);
        parentRo?.disconnect();
        window.removeEventListener("resize", onResize);
        if (overlayFrame) {
          cancelAnimationFrame(overlayFrame);
          overlayFrame = 0;
        }
      });
    }

    // Direct gestures mark user viewport ownership even when a range event
    // is coalesced with a programmatic echo; ignored before the first fit.
    const onUserGesture = () => {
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
      // Clear implied overlays before disposing chart
      clearImpliedOverlays();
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
      chart = null;
      candleSeries = null;
      volumeSeries = null;
      lineSeries = [];
      indicatorLineSeries.clear();
      markers = null;
      priceLines = [];
      impliedMovePriceLines = [];
      impliedMoveConeSeries = [];
      oiLevelPriceLines = [];
      lastAppliedSignature = null;
      tinyFitPending = false;
      tinyRetryScheduled = false;
      userViewportInteracted = false;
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
   * Fit once, then add whitespace before/after the bars so the first and last
   * tick labels are not centred on — and clipped by — the plot edges. Compact
   * charts keep only the newest ~300 bars so 1m/5m candles stay readable;
   * panning left reveals the older bars. Pan/zoom are untouched after this.
   */
  const fitContentWithTimePadding = () => {
    const ts = chart?.timeScale();
    if (!ts) return;
    let range: { from: number; to: number } | null = null;
    let paneWidth = 0;
    if (typeof ts.width === "function") {
      paneWidth = ts.width();
      const timeScaleOptions = typeof ts.options === "function" ? ts.options() : null;
      range = initialVisibleLogicalRange(
        data().candles.length,
        timeScaleOptions?.rightOffset ?? TIME_SCALE_RIGHT_OFFSET,
        paneWidth,
        TIME_AXIS_EDGE_PADDING_PX,
        {
          chartWidth: chartWidthPx(),
          maxBars: COMPACT_INITIAL_BAR_CAP,
        },
      );
    }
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
    requestAnimationFrame(() => {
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
    const key = `${markerGeneration}:${start}:${count}:${compactLabels ? "c" : "w"}`;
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
    if (compactLabels) shown = suppressCrossMarkerText(shown);
    try {
      plugin.setMarkers(shown as never);
    } catch {
      /* noop */
    }
    setVisibleCrossCount(count);
  };

  // Indicator series are reconciled by stable id: toggles only flip `visible`.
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
      series.setData(line.points as never);
    }
    for (const [id, series] of indicatorLineSeries) {
      if (keep.has(id)) continue;
      try {
        instance.removeSeries(series);
      } catch {
        /* noop */
      }
      indicatorLineSeries.delete(id);
    }
  };

  const syncZones = () => {
    zonesPrimitive?.setZones(data().zones.filter((zone) => !hiddenRef.has(zone.legendName)));
  };

  // Paint candles, volume, levels, boundary lines, indicators and zones.
  createEffect(() => {
    const d = data();
    const candle = candleSeries;
    const volume = volumeSeries;
    if (!chart || !candle || !volume || disposed) return;

    // Identical revalidation (a rebuilt payload with the same content) is
    // a zero-repaint no-op: no setData, no price/trend-line recreation.
    // Legend toggles still apply in place via their own effect above.
    const nextKey = identityKey(d);
    const signature = patternChartDataSignature(d, nextKey);
    if (signature === lastAppliedSignature) return;

    // lightweight-charts supports per-bar colour overrides: fade the still
    // forming bar so it reads as provisional without disturbing closed candles.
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
    candle.setData(candleData as never);
    volume.setData(d.volume as never);

    priceLines.forEach(({ line }) => {
      try {
        candle.removePriceLine(line);
      } catch {
        /* noop */
      }
    });
    priceLines = [];
    d.levels.forEach((level) => {
      const hidden = hiddenRef.has(level.title);
      const line = candle.createPriceLine({
        price: level.price,
        color: level.color,
        lineWidth: clampWidth(level.width),
        lineStyle: level.lineStyle === "dashed" ? LineStyle.Dashed : LineStyle.Solid,
        axisLabelVisible: !hidden,
        title: level.title,
        ...(hidden ? { lineVisible: false } : {}),
      });
      priceLines.push({ name: level.title, line });
    });

    lineSeries.forEach((s) => {
      try {
        chart!.removeSeries(s);
      } catch {
        /* noop */
      }
    });
    lineSeries = [];
    d.lines.forEach((line) => {
      const series = chart!.addSeries(LineSeries, {
        color: line.color,
        lineWidth: clampWidth(line.width),
        lineStyle: lineStyleOf(line),
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      series.setData(line.points as never);
      if (hiddenRef.has(line.name)) series.applyOptions({ visible: false });
      lineSeries.push(series);
    });

    syncIndicatorLines(d.indicatorLines);
    updateMarkers();
    syncZones();

    // Refit only when the symbol/timeframe/window identity changes, never on a
    // legend toggle or an overlay-only data update.
    if (nextKey !== fittedKey) {
      fittedKey = nextKey;
      fitContentWithTimePadding();
      // A fitted price range is scoped to one symbol/timeframe window; a new
      // window returns to automatic price scaling.
      const scale = candleSeries?.priceScale();
      if (scale && typeof scale.setAutoScale === "function") scale.setAutoScale(true);
    }
    syncOffscreenLevels();
    lastAppliedSignature = signature;
  });

  // Helper to clear all implied-move overlays
  function clearImpliedOverlays() {
    if (disposed) return;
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
    const im = props.impliedMove;
    const candle = candleSeries;
    const chartInstance = chart;

    // Always clear previous overlays first (defensive against refresh races)
    clearImpliedOverlays();

    if (!im || !candle || !chartInstance || disposed) {
      return;
    }

    const { upper, lower, spot, pts, dte, oiLevels } = im;
    const candles = data().candles;

    // Band: upper/lower dashed price lines
    const upperLine = candle.createPriceLine({
      price: upper,
      color: palette.WARNING,
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: !isCompactChartWidth(chartWidthPx()),
      title: "IM +",
    });
    const lowerLine = candle.createPriceLine({
      price: lower,
      color: palette.WARNING,
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: !isCompactChartWidth(chartWidthPx()),
      title: "IM -",
    });
    impliedMovePriceLines = [
      { name: "IM +", line: upperLine },
      { name: "IM -", line: lowerLine },
    ];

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

    const oiLines: Array<{ name: string; line: IPriceLine }> = [];
    for (const [, candidate] of priceToCandidate) {
      const line = candle.createPriceLine({
        price: candidate.price,
        color: candidate.color,
        lineWidth: 1,
        lineStyle: candidate.lineStyle,
        axisLabelVisible: !isCompactChartWidth(chartWidthPx()),
        title: candidate.title,
      });
      oiLines.push({ name: candidate.title, line });
    }

    oiLevelPriceLines = oiLines;

    // Cone: two LineSeries from last candle to expiry
    if (dte > 0 && candles.length > 0) {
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
      // user has panned/zoomed since the identity fit, in which case their
      // viewport wins and the cone simply paints into the existing range.
      const ts = chartInstance.timeScale();
      if (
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
    overlayFrame = requestAnimationFrame(() => {
      overlayFrame = 0;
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
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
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

    for (const label of cache.lines) {
      const x = ts.timeToCoordinate?.(label.time as never);
      const y = label.series.priceToCoordinate!(label.value);
      if (x == null || y == null) continue;
      const { text, color, width: w, height: h } = label;
      const padX = 4;
      // Sit the label left of the line's last point and outside the right-edge
      // price-tag gutter (Breakout/Stop/Target/52W/PDH). Without the gutter a
      // label near the newest bar paints over the tag's price value.
      let bx = Math.max(
        0,
        Math.min(x - w - 6, Math.max(0, paneWidth - w - ZONE_LABEL_RIGHT_GUTTER)),
      );
      let by = Math.min(Math.max(y - h / 2, 0), Math.max(0, height - h));
      for (let guard = 0; guard < 12; guard++) {
        const clash = placed.some(
          (p) => bx < p.x + p.w && bx + w > p.x && by < p.y + p.h && by + h > p.y,
        );
        if (!clash) break;
        if (bx - (w + 4) >= 0) {
          bx -= w + 4;
        } else if (bx + w + 4 + w <= width) {
          bx += w + 4;
        } else {
          by = Math.min(by + h + 2, Math.max(0, height - h));
        }
      }
      placed.push({ x: bx, y: by, w, h });
      ctx.fillStyle = "rgba(8,8,8,0.92)";
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by, w, h);
      ctx.strokeRect(bx + 0.5, by + 0.5, w - 1, h - 1);
      ctx.fillStyle = color;
      ctx.fillText(text, bx + padX, by + h / 2 + 0.5);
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
      // useful price. Overlapping tags are stacked by findVerticalSlot below.
      const minBandHeight = 0;
      const zoneSeries = candleSeries;
      if (zoneSeries && typeof zoneSeries.priceToCoordinate === "function") {
        for (const { zone, fullText, compactText, fallbackTexts } of zones) {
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
            findVerticalSlot(
              placed,
              placement.x,
              placement.w,
              placement.y,
              placement.h,
              paneHeight,
            ) ?? placement.y;
          const { x: bx, w, h } = placement;
          placed.push({ x: bx, y: by, w, h });
          ctx.fillStyle = "rgba(8,8,8,0.92)";
          ctx.strokeStyle = withAlpha(zone.color, ZONE_BORDER_ALPHA);
          ctx.lineWidth = 1;
          ctx.fillRect(bx, by, w, h);
          ctx.strokeRect(bx + 0.5, by + 0.5, w - 1, h - 1);
          ctx.fillStyle = zone.color;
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
    drawEndLabels();
  });

  // Legend toggles: show/hide a pattern's line series in place (no recreate) and
  // repaint the end-label overlay so hidden lines drop their inline labels too.
  createEffect(() => {
    const next = props.hiddenNames ?? EMPTY_HIDDEN;
    hiddenRef = next;
    const d = data();
    if (disposed) return;
    lineSeries.forEach((series, i) => {
      const line = d.lines[i];
      if (!line) return;
      series.applyOptions({ visible: !next.has(line.name) });
    });
    priceLines.forEach(({ name, line }) => {
      const hidden = next.has(name);
      line.applyOptions({ lineVisible: !hidden, axisLabelVisible: !hidden });
    });
    indicatorLineSeries.forEach((series, id) => {
      const line = d.indicatorLines.find((candidate) => candidate.id === id);
      if (!line) return;
      series.applyOptions({ visible: !next.has(line.legendName ?? line.name) });
    });
    updateMarkers();
    syncZones();
    syncOffscreenLevels();
    drawEndLabels();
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
      <div ref={(el) => (containerEl = el)} className="relative min-h-0 w-full flex-1" />
      <canvas
        ref={(el) => (overlayEl = el)}
        aria-hidden="true"
        data-testid="patterns-tv-overlay"
        style={{ position: "absolute", inset: "0", "pointer-events": "none", "z-index": 3 }}
      />
      <Show when={levelsAbove().length > 0}>
        <div
          data-testid="patterns-tv-offscreen-above"
          class="pointer-events-none absolute left-2 top-1 z-[4] flex max-w-[calc(100%-96px)] flex-wrap gap-1"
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

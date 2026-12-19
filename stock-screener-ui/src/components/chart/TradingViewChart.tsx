import { createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import {
  createChart,
  ColorType,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createSeriesMarkers,
  type IChartApi,
  type ISeriesApi,
  type IPriceLine,
  type CandlestickData,
  type HistogramData,
  type LineData,
  type Time,
  type LineWidth,
} from "lightweight-charts";
import { typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { withAlpha } from "@/utils/color";
import type { ReplayCandle, ReplayTrade } from "@/types/replay";
import type { MarkLineData, PriceAreaData, UnifiedLivePosition, VisibleBarsRange } from "@/utils/chart/types";
import {
  AUTOSCALE_LEVEL_PCT,
  AUTOSCALE_MAX_SPAN_FACTOR,
  AUTOSCALE_RANGE_PAD_PCT,
} from "@/utils/chart/types";
import { filterVisibleTrades } from "@/utils/chart/normalizeCommon";
import { tvTickMarkFormatter, tvTimeFormatter } from "@/utils/tvTimeFormat";
import { toEpochSeconds } from "@/utils/chart/time";
import {
  formatTradeEntryLabel,
  formatTradeExitLabel,
  isBuyTradeSide,
} from "@/utils/chart/tradeAnnotations";

export interface TradingViewChartProps {
  candles: ReplayCandle[];
  trades?: ReplayTrade[];
  highlightedTradeId?: number | null;
  /** When a trade is highlighted, only that trade is plotted unless this is true. */
  showAllTrades?: boolean;
  onTradeClick?: (id: number) => void;
  height?: number;
  /** Horizontal levels (ORB high/low, pivots, 52W high/low, highlighted SL/TP) */
  markLines?: MarkLineData[];
  /** Horizontal price zones rendered as shaded rectangles. */
  priceAreas?: PriceAreaData[];
  /** Aligned index-wise line overlays (EMA / pattern boundaries). */
  emaData?: {
    label: string;
    color: string;
    data: (number | null)[];
    /** Optional stroke width (default 1). */
    width?: number;
    /** Optional dashed stroke (default solid). */
    dashed?: boolean;
  }[];
  /** Amber dot markers pinned to a price (e.g. candle closes at max pain).
   *  Rendered as a line-less scatter series so the dot sits on the price. */
  touchMarkers?: {
    time: string;
    value: number;
    shape?: "circle" | "arrowUp" | "arrowDown";
    color?: string;
    position?: "aboveBar" | "belowBar";
    text?: string;
    size?: number;
  }[];
  /** RSI(period) series aligned index-wise to `candles`; rendered in its own pane. */
  rsiData?: { period: number; data: (number | null)[] };
  /** Active position entry / SL / TP levels */
  livePosition?: UnifiedLivePosition;
  /** Colour theme: "nt" = NinjaTrader high-contrast (tick-replay palette). */
  theme?: "default" | "nt";
  /** Price series style: "candles" (default) or a single close-price line. */
  chartType?: "candles" | "line";
  /** Draw larger, higher-contrast ENTRY/EXIT pills over trade markers (opt-in). */
  entryLabels?: boolean;
  /** Per-trade mode: draw detailed execution pills (ENTRY/EXIT + price + side/reason)
   *  with leader lines to the execution candle. Implies entry-label geometry. */
  executionLabels?: boolean;
  /** Overview charts: draw clean arrow/circle trade markers only, no marker text.
   *  Pair with an external legend so many trades do not turn into a label wall. */
  compactMarkers?: boolean;
  /** Hide the engine's last-price horizontal line and axis tag. Per-trade charts
   *  use this so entry/exit markers are the only horizontal price cues. */
  hideLastPriceLine?: boolean;
  /** Notified once the chart is created (and again on recreate) so callers can draw overlays. */
  onChartReady?: (chart: IChartApi, candleSeries: ISeriesApi<"Candlestick">) => void;
  /** Extend the price scale to include `markLines` flagged `includeInScale`
   *  (default false). Opt-in so charts with far-away reference levels
   *  (e.g. 52W high) keep their candles readable; the Nifty report enables it
   *  so a GEX level outside the day's range is not silently clipped off-screen. */
  fitMarkLines?: boolean;
  /** Suppress the engine's white last-value tag on the price axis. The Index
   *  Report already renders the live spot as an HTML chip in its decision
   *  strip, so on a phone the 8-glyph tag only risks covering a neighbouring
   *  round-number tick (e.g. 22364.00 over 22360.00). The horizontal last-price
   *  line stays. Desktop leaves this off and keeps its tag. */
  hideLastValueTag?: boolean;
  /** Extra blank bars after the last candle. The report uses 0 so its explicit
   *  cutoff lane, not a six-bar tail, owns the right gutter. */
  rightOffsetBars?: number;
  /** Blank bars before the first candle after fitContent, so the first time
   *  tick label is not drawn half outside the left edge on narrow panes. */
  leftOffsetBars?: number;
  /** Solid imperative-handle pattern: called with the handle on mount. */
  ref?: (handle: TradingViewChartHandle) => void;
  /** Accessible name for the chart host (A5): role="img" + aria-label. */
  chartLabel?: string;
}

export interface TradingViewChartHandle {
  getChart: () => IChartApi | null;
  getCandleSeries: () => ISeriesApi<"Candlestick"> | null;
  fitContent: () => void;
  /** Zoom to an inclusive index window out of `total` bars (logical range). */
  zoomToIndexRange: (startIdx: number, endIdx: number, total?: number) => void;
  /** Zoom to a time window; falls back to fitContent when times are unparseable. */
  zoomToTimeRange: (fromTime: string, toTime: string) => void;
}

export interface PillPlacementInput {
  x: number;
  y: number;
  width: number;
  above: boolean;
}

/** Clamp a pill's origin so its rect stays inside the overlay canvas (F5). */
export function clampPillOrigin(
  bx: number,
  by: number,
  w: number,
  h: number,
  rectW: number,
  rectH: number,
): { bx: number; by: number } {
  return {
    bx: Math.min(Math.max(bx, 0), Math.max(0, rectW - w)),
    by: Math.min(Math.max(by, 0), Math.max(0, rectH - h)),
  };
}

export interface PillBounds {
  width: number;
  height: number;
  /** X of the plot's left edge in placement coordinates (default 0). The
   *  gutter zone is [plotLeft, plotLeft + PILL_GUTTER_ZONE_W). */
  plotLeft?: number;
  /** Reserved rects pills must not cover (pane-title zones, R06). */
  blocked?: { x1: number; y1: number; x2: number; y2: number }[];
}

/**
 * Lane assignment for entry/exit pills (D05/R06): pills are sorted by x
 * first; a pill whose rect collides with an already-placed pill on the same
 * side — or with a blocked zone (pane titles) — shifts one pill-height
 * (plus gap) further from its anchor. With bounds, the lane cap is the
 * plot height available on that pill's side (dense ≥8-pill clusters get
 * distinct lanes instead of re-overlapping at lane 5); without bounds the
 * legacy cap of 5 applies. Base rect mirrors drawPill below: height 18,
 * 14px from the anchor. Beyond the height-derived cap, drawPill's F5 clamp
 * keeps pills on-canvas (residual overlap only in pathological clusters
 * exceeding the whole plot height).
 */
export const PILL_H = 18;
export const PILL_COMPACT_H = 14;
/** Right price-axis gutter pills must never paint over (R06 residual). */
export const PILL_AXIS_ZONE_W = 64;
/** Left gutter zone width: rects starting left of plotLeft + this are zone rects. */
export const PILL_GUTTER_ZONE_W = 96;
/** Max individual pills per placed side whose rect lands in the gutter zone. */
export const PILL_GUTTER_ZONE_BUDGET = 3;

export interface PillPlacement {
  lane: number;
  above: boolean;
  compact: boolean;
  /** Fan-out + gutter-cascade x offset (0 when undisplaced) — plumbed to
   *  drawPill so the painted rect equals this placement rect. */
  dx: number;
  rect: { x1: number; y1: number; x2: number; y2: number };
  /** Iter3: set on pills replaced by ONE aggregate pill (overflow beyond
   *  capacity after fan-out + flip). All pills sharing an aggregateId share
   *  the aggregate's rect; the draw loop renders it once with this label. */
  aggregate?: { id: number; label: string; count: number };
}

/** Iter3: aggregate pill width estimate for "+N" (12px mono ≈7.2px/char + padding). */
export function aggregatePillWidth(count: number, compact: boolean): number {
  const label = `+${count}`;
  return Math.ceil(label.length * 7.2) + (compact ? 6 : 12);
}

/**
 * Pill placement (D05/R06): pills are sorted by x first; a pill whose rect
 * collides with an already-placed pill — or a blocked zone (pane titles,
 * price-axis gutter) — shifts one pill-height (plus gap) further from its
 * anchor. With bounds, collision tests use the CLAMPED rect drawPill will
 * actually paint (pre-residual-fix, top-anchored pills lane-shifted into
 * negative y, then F5-clamped all onto y=0 and overlapped; neither title
 * nor axis zones were avoided). When no lane fits on the preferred side,
 * placement flips to the opposite side. Dense same-side clusters (>6
 * chain-overlapping pills anchored in the top/bottom plot region) use the
 * compact tier (height 14, narrower padding; font stays at the 12px
 * floor). Without bounds: legacy lane-only behavior, cap 5. Gutter zone:
 * rects starting left of plotLeft+96 carry a per-side budget of 3
 * individuals (cascade +14px × zone index); gutter pills beyond budget
 * aggregate into one "+N" pill per input side instead of escaping the
 * zone individually. Residual: a cluster denser than both sides' plot
 * height falls back to the preferred side's last lane (clamped
 * on-canvas, may overlap).
 */
export function pillPlacements(pills: PillPlacementInput[], bounds?: PillBounds): PillPlacement[] {
  // Iter2: lane step = pillHeight + 4px gap (was +2) — at 2px the stroked
  // pill borders visually merged in dense gutter stacks (frames), even
  // though rects were technically disjoint.
  const GAP = 4;
  const sorted = pills
    .map((p, i) => ({ ...p, i }))
    .sort((a, b) => a.x - b.x || a.y - b.y);

  const compact = Array.from({ length: pills.length }, () => false);
  if (bounds) {
    let group: typeof sorted = [];
    const flush = () => {
      if (group.length > 6) {
        for (const g of group) {
          const inEdgeRegion = g.above ? g.y < bounds.height * 0.35 : g.y > bounds.height * 0.65;
          if (inEdgeRegion) compact[g.i] = true;
        }
      }
      group = [];
    };
    for (const p of sorted) {
      const prev = group[group.length - 1];
      if (prev && prev.above === p.above && p.x - prev.x <= prev.width) {
        group.push(p);
      } else {
        flush();
        group = [p];
      }
    }
    flush();
  }

  const placed: { x1: number; x2: number; y1: number; y2: number; blocked?: boolean }[] = [
    ...(bounds?.blocked ?? []).map((b) => ({ ...b, blocked: true })),
    ...(bounds ? [{ x1: Math.max(0, bounds.width - PILL_AXIS_ZONE_W), y1: 0, x2: bounds.width, y2: bounds.height, blocked: true }] : []),
  ];
  // Overflow aggregates per SIDE (not per chain group — distributed
  // real-world anchors fragment chain groups into singleton "+1" pills).
  const overflowBySide = new Map<boolean, number[]>();
  // Gutter zone [plotLeft, plotLeft+96): budget counts placed INDIVIDUAL
  // rects landing in the zone, per placed side. Real anchors are distributed
  // along the first bars (each its own chain group), so a zone budget — not
  // a cluster cap — is what stops the left-edge pill wall.
  const zoneEnd = (bounds?.plotLeft ?? 0) + PILL_GUTTER_ZONE_W;
  const zonePlaced: Record<"above" | "below", number> = { above: 0, below: 0 };
  const result: PillPlacement[] = Array.from({ length: pills.length }) as PillPlacement[];
  for (const p of sorted) {
    const isCompact = compact[p.i];
    const h = isCompact ? PILL_COMPACT_H : PILL_H;
    const w = isCompact ? Math.max(0, p.width - 6) : p.width;
    const step = h + GAP;
    const maxLaneFor = (above: boolean): number => {
      if (!bounds) return 5;
      const space = above ? p.y - 14 - h : bounds.height - (p.y + 14) - h;
      return Math.max(0, Math.floor(space / step));
    };
    // Gutter cascade: a zone pill is offset rightward by zone-index × 14px
    // (diagonal, not a vertical wall). dxTotal is solved from the desired bx
    // so drawPill (which re-clamps x + dx − w/2) paints exactly this rect —
    // adding the cascade to dx alone lets the left clamp absorb it at
    // x ≈ w/2, painting pills left of their collision-checked rects.
    const rectFor = (above: boolean, lane: number, dx = 0) => {
      const rawBy = above ? p.y - 14 - h - lane * step : p.y + 14 + lane * step;
      if (!bounds) {
        const rawBx = p.x + dx - w / 2;
        return { rect: { x1: rawBx, y1: rawBy, x2: rawBx + w, y2: rawBy + h }, dxTotal: dx };
      }
      // R06 residual: keep rects left of the price-axis gutter (clamp x),
      // then canvas-clamp y (and x for over-wide pills).
      const axisMaxBx = Math.max(0, bounds.width - PILL_AXIS_ZONE_W - w);
      const unclampedBx = p.x + dx - w / 2;
      const baseBx = Math.min(Math.max(unclampedBx, 0), axisMaxBx);
      const cascade = baseBx < zoneEnd ? zonePlaced[above ? "above" : "below"] * 14 : 0;
      const desiredBx = Math.min(Math.max(baseBx + cascade, 0), axisMaxBx);
      const dxTotal = desiredBx - (p.x - w / 2);
      const c = clampPillOrigin(desiredBx, rawBy, w, h, bounds.width, bounds.height);
      return { rect: { x1: c.bx, y1: c.by, x2: c.bx + w, y2: c.by + h }, dxTotal };
    };
    // Blocked zones (titles/axis gutter) collide on strict overlap only:
    // rects clamped flush against a zone edge (x2 == zone x1) are legal.
    // Pill-vs-pill keeps the GAP expansion for visual separation.
    const collides = (r: PillPlacement["rect"]) =>
      placed.some((q) => {
        const e = q.blocked ? 0 : GAP;
        return r.x1 < q.x2 + e && r.x2 > q.x1 - e && r.y1 < q.y2 + e && r.y2 > q.y1 - e;
      });
    // A gutter anchor (natural bx in the zone) may only place individually
    // inside the zone, within its placed side's budget — fan-out/flip
    // escapes to x ≥ zoneEnd would rebuild the wall just right of the zone,
    // so over-budget gutter pills overflow to the per-side aggregate.
    const gutterAnchor =
      bounds != null &&
      Math.min(
        Math.max(p.x - w / 2, 0),
        Math.max(0, bounds.width - PILL_AXIS_ZONE_W - w),
      ) < zoneEnd;
    const trySide = (above: boolean, dx: number): PillPlacement | null => {
      const maxLane = maxLaneFor(above);
      for (let lane = 0; lane <= maxLane; lane += 1) {
        const { rect, dxTotal } = rectFor(above, lane, dx);
        if (bounds && rect.x1 < zoneEnd && zonePlaced[above ? "above" : "below"] >= PILL_GUTTER_ZONE_BUDGET) continue;
        if (bounds && gutterAnchor && rect.x1 >= zoneEnd) continue;
        if (!collides(rect)) {
          return { lane, above, compact: isCompact, dx: dxTotal, rect };
        }
      }
      return null;
    };
    // Iter3 capacity order: preferred side → fan-out on preferred side →
    // flipped side → fan-out flipped. Fan-out preserves labels (8px steps,
    // rightward first) before any aggregation.
    const FANOUT_DX = [8, -8, 16, -16, 24, -24, 32, -32, 40, -40, 48, -48, 56, -56, 64, -64];
    let chosen: PillPlacement | null = null;
    if (bounds) {
      chosen = trySide(p.above, 0);
      if (!chosen) {
        for (const dx of FANOUT_DX) {
          chosen = trySide(p.above, dx);
          if (chosen) break;
        }
      }
      if (!chosen) chosen = trySide(!p.above, 0);
      if (!chosen) {
        for (const dx of FANOUT_DX) {
          chosen = trySide(!p.above, dx);
          if (chosen) break;
        }
      }
    } else {
      chosen = trySide(p.above, 0);
    }
    if (!chosen) {
      if (!bounds) {
        // Legacy no-bounds contract: forced last lane (pillLaneOffsets tests).
        const lane = maxLaneFor(p.above);
        const { rect, dxTotal } = rectFor(p.above, lane);
        chosen = { lane, above: p.above, compact: isCompact, dx: dxTotal, rect };
      } else {
        // True overflow: collected per SIDE for aggregation in pass 2 (never
        // forced onto a colliding lane — the pre-iter3 fallback guaranteed
        // overlap; per-group aggregates fragmented into singleton "+1"s).
        const arr = overflowBySide.get(p.above) ?? [];
        arr.push(p.i);
        overflowBySide.set(p.above, arr);
        continue;
      }
    }
    result[p.i] = chosen;
    placed.push(chosen.rect);
    if (bounds && chosen.rect.x1 < zoneEnd) zonePlaced[chosen.above ? "above" : "below"] += 1;
  }

  // Pass 2: ONE aggregate pill per overflowing SIDE, placed at the next
  // free lane (either side) around the side's median anchor (clamped
  // in-plot by rectForAgg); the draw loop paints it once at this rect with
  // the dominant member color.
  for (const [sideAbove, indices] of overflowBySide) {
    const gid = sideAbove ? 0 : 1;
    const members = indices.map((i) => sorted.find((s) => s.i === i)!).filter(Boolean);
    if (!members.length) continue;
    const count = members.length;
    const label = `+${count}`;
    const ys = members.map((m) => m.y).sort((a, b) => a - b);
    const medianY = ys[Math.floor(ys.length / 2)];
    const xs = members.map((m) => m.x).sort((a, b) => a - b);
    const medianX = xs[Math.floor(xs.length / 2)];
    const preferredAbove = sideAbove;
    const isCompactAgg = members.some((m) => compact[m.i]);
    const h = isCompactAgg ? PILL_COMPACT_H : PILL_H;
    const w = aggregatePillWidth(count, isCompactAgg);
    const step = h + GAP;
    const rectForAgg = (above: boolean, lane: number) => {
      const rawBy = above ? medianY - 14 - h - lane * step : medianY + 14 + lane * step;
      if (!bounds) return { x1: medianX - w / 2, y1: rawBy, x2: medianX + w / 2, y2: rawBy + h };
      const axisSafeBx = Math.min(
        Math.max(medianX - w / 2, 0),
        Math.max(0, bounds.width - PILL_AXIS_ZONE_W - w),
      );
      const c = clampPillOrigin(axisSafeBx, rawBy, w, h, bounds.width, bounds.height);
      return { x1: c.bx, y1: c.by, x2: c.bx + w, y2: c.by + h };
    };
    const collidesAgg = (r: PillPlacement["rect"]) =>
      placed.some((q) => {
        const e = q.blocked ? 0 : GAP;
        return r.x1 < q.x2 + e && r.x2 > q.x1 - e && r.y1 < q.y2 + e && r.y2 > q.y1 - e;
      });
    let aggRect: PillPlacement["rect"] | null = null;
    let aggAbove = preferredAbove;
    let aggLane = 0;
    for (const above of [preferredAbove, !preferredAbove]) {
      const space = bounds
        ? above
          ? medianY - 14 - h
          : bounds.height - (medianY + 14) - h
        : 5 * step;
      const maxLane = bounds ? Math.max(0, Math.floor(space / step)) : 5;
      for (let lane = 0; lane <= maxLane; lane += 1) {
        const rect = rectForAgg(above, lane);
        if (!collidesAgg(rect)) {
          aggRect = rect;
          aggAbove = above;
          aggLane = lane;
          break;
        }
      }
      if (aggRect) break;
    }
    if (!aggRect && bounds) {
      // Iter3: scan the full plot height at the cluster x (then fan-out
      // offsets) for any free slot before giving up — one aggregate pill
      // fits almost anywhere even when anchor lanes are saturated.
      outer: for (const dx of [0, 8, -8, 16, -16, 24, -24, 32, -32, 40, -40, 48, -48, 56, -56, 64, -64, 80, -80, 96, -96]) {
        const bx0 = Math.min(
          Math.max(medianX + dx - w / 2, 0),
          Math.max(0, bounds.width - PILL_AXIS_ZONE_W - w),
        );
        for (let y = 0; y + h <= bounds.height; y += step) {
          const rect = { x1: bx0, y1: y, x2: bx0 + w, y2: y + h };
          if (!collidesAgg(rect)) {
            aggRect = rect;
            aggAbove = preferredAbove;
            aggLane = 0;
            break outer;
          }
        }
      }
    }
    if (!aggRect && bounds) {
      // Iter4: last resort — full-grid scan (any x, any y) so the aggregate
      // pill never lands on a pane title or another pill while any free
      // slot exists anywhere in the plot.
      outerFull: for (let y = 0; y + h <= bounds.height; y += step) {
        for (let x = 0; x + w <= bounds.width - PILL_AXIS_ZONE_W; x += 8) {
          const rect = { x1: x, y1: y, x2: x + w, y2: y + h };
          if (!collidesAgg(rect)) {
            aggRect = rect;
            aggAbove = preferredAbove;
            aggLane = 0;
            break outerFull;
          }
        }
      }
    }
    if (!aggRect) {
      // Plot literally saturated: preferred-side last lane (documented
      // residual, clamped on-canvas).
      aggRect = rectForAgg(preferredAbove, 0);
      aggAbove = preferredAbove;
      aggLane = 0;
    }
    placed.push(aggRect);
    for (const i of indices) {
      result[i] = {
        lane: aggLane,
        above: aggAbove,
        compact: isCompactAgg,
        dx: 0,
        rect: aggRect,
        aggregate: { id: gid, label, count },
      };
    }
  }
  return result;
}

/** Lane-only view of pillPlacements (legacy callers/tests). */
export function pillLaneOffsets(pills: PillPlacementInput[], bounds?: PillBounds): number[] {
  return pillPlacements(pills, bounds).map((p) => p.lane);
}

function toLineStyle(type: string): LineStyle {
  switch (type) {
    case "dashed":
      return LineStyle.Dashed;
    case "dotted":
      return LineStyle.Dotted;
    case "largeDashed":
      return LineStyle.LargeDashed;
    case "sparseDotted":
      return LineStyle.SparseDotted;
    default:
      return LineStyle.Solid;
  }
}

function clampWidth(w?: number): LineWidth {
  const n = Math.round(w ?? 1);
  return (n < 1 ? 1 : n > 4 ? 4 : n) as LineWidth;
}

/**
 * Positive integer chart dimensions from a measured rect. A hidden or not-yet-
 * laid-out flex container reports 0×0; pushing that to the engine blanks the
 * canvas, so it is ignored and the next observation supplies the real size.
 */
export function chartSizeFromRect(
  rect: { width: number; height: number } | undefined | null,
): { width: number; height: number } | null {
  if (!rect) return null;
  const width = Math.round(rect.width);
  const height = Math.round(rect.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    return null;
  }
  return { width, height };
}

/**
 * Last-value tag preference for the price axis.
 *
 * The engine paints the last value as a filled box at the last price's y. On a
 * short phone pane a 4-point gap (22364 vs the 22360 round tick) maps to only a
 * few pixels, so the box sits on top of the tick's label. Compact mode drops
 * the box entirely — the report's HTML spot chip owns the value there — while
 * the horizontal last-price line stays as the in-plot cue. Desktop keeps both.
 */
export interface LastValueTagPreference {
  /** White axis tag at the last price. */
  lastValueVisible: boolean;
  /** Horizontal line at the last price — kept on every viewport. */
  priceLineVisible: boolean;
}

export function lastValueTagPreference(compact: boolean): LastValueTagPreference {
  return {
    lastValueVisible: !compact,
    priceLineVisible: true,
  };
}

/** Height of the engine's last-value tag box on the price axis (px). */
export const LAST_VALUE_TAG_HEIGHT_PX = 16;

/**
 * Vertical overlap (px) between the last-value tag and an axis tick. Zero once
 * the tick sits at least a tag-height away. Pure geometry used by the 390px
 * regression tests; a compact preference never renders the tag, so the overlap
 * cannot appear regardless of scale.
 */
export function lastValueTagTickOverlap(
  last: number,
  tick: number,
  pxPerPoint: number,
  tagHeightPx = LAST_VALUE_TAG_HEIGHT_PX,
): number {
  if (!Number.isFinite(last) || !Number.isFinite(tick) || !(pxPerPoint > 0)) return 0;
  return Math.max(0, tagHeightPx - Math.abs(last - tick) * pxPerPoint);
}

/**
 * Stable identities for the optional props' defaults.
 *
 * A fresh `= []` per render used to re-subscribe the time-scale handler and
 * rebuild the ResizeObserver on every poll. One constant per prop keeps the
 * memo comparators happy.
 */
const EMPTY_TRADES: ReplayTrade[] = [];
const EMPTY_MARK_LINES: MarkLineData[] = [];
const EMPTY_PRICE_AREAS: PriceAreaData[] = [];
const EMPTY_EMA: NonNullable<TradingViewChartProps["emaData"]> = [];
const EMPTY_TOUCH_MARKERS: NonNullable<TradingViewChartProps["touchMarkers"]> = [];
/** Shared "no entry-label geometry" value (see `entryGeometry`). */
const EMPTY_ENTRY_GEOMETRY: { barTimes: number[]; byTime: Map<number, ReplayCandle> } = {
  barTimes: [],
  byTime: new Map(),
};

/**
 * Content signature of the horizontal overlays.
 *
 * The report poll hands us brand-new arrays with identical content every cycle.
 * Rebuilding every price line for that (remove + create per level) churns the
 * series' price-line collection for nothing, so the overlay effect compares this
 * signature and skips the rebuild when nothing actually moved.
 */
export function markOverlaySignature(
  markLines: MarkLineData[] | undefined,
  livePosition?: UnifiedLivePosition,
  extra = "",
): string {
  const levels = (markLines ?? [])
    .map(
      (ml) =>
        `${ml.yAxis}|${ml.lineStyle.color}|${ml.lineStyle.width}|${ml.lineStyle.type}|${ml.label.formatter}|${ml.includeInScale ? 1 : 0}`,
    )
    .join(";");
  const live =
    livePosition != null
      ? `${livePosition.entry_price}|${livePosition.stop_loss ?? ""}|${livePosition.take_profit ?? ""}`
      : "";
  return `${extra}#${levels}#${live}`;
}

/**
 * Content signature of the candle + volume series.
 *
 * The report poll hands us a brand-new array with identical content every
 * tick, and `setData` re-serialises and re-pushes every bar. Rolling hash
 * over every field keeps this O(n) with no allocation; identical inputs
 * always produce the same signature.
 */
function candleSignature(candles: ReplayCandle[]): string {
  if (candles.length === 0) return "0";
  let h = 2166136261 >>> 0;
  const mixNum = (n: number) => {
    h = Math.imul(h ^ Math.round((Number.isFinite(n) ? n : 0) * 100), 16777619) >>> 0;
  };
  for (const c of candles) {
    const t = c.time;
    for (let i = 0; i < t.length; i++) {
      h = Math.imul(h ^ t.charCodeAt(i), 16777619) >>> 0;
    }
    mixNum(c.open);
    mixNum(c.high);
    mixNum(c.low);
    mixNum(c.close);
    mixNum(c.volume ?? 0);
  }
  return `${candles.length}|${h}`;
}

/**
 * Content signature of one EMA series' pushed points.
 *
 * The report poll hands us brand-new EMA arrays every cycle; `setData`
 * re-serialises every point even when nothing moved. Label + colour + the
 * exact (time, value) points that would be pushed keeps this O(n) and
 * lets the effect skip unchanged series.
 */
function emaDataSignature(
  ema: { label: string; color: string },
  points: LineData[],
): string {
  let h = 2166136261 >>> 0;
  const mixNum = (n: number) => {
    h = Math.imul(h ^ Math.round((Number.isFinite(n) ? n : 0) * 100), 16777619) >>> 0;
  };
  for (const p of points) {
    mixNum(p.time as number);
    mixNum(p.value);
  }
  return `${ema.label}|${ema.color}|${points.length}|${h}`;
}

/** Signature of the autoscale closure's inputs: rendered bars range, spot,
 *  included levels and the fit toggle. The provider captures exactly these,
 *  so an unchanged signature means an equivalent closure — skip re-applying. */
function autoscaleSignature(
  fitMarkLines: boolean,
  bars: VisibleBarsRange | null,
  spot: number,
  levels: number[],
): string {
  if (!fitMarkLines) return "off";
  const barsPart = bars ? `${bars.low}|${bars.high}` : "none";
  const spotPart = Number.isFinite(spot) ? String(spot) : "nan";
  return `on|${barsPart}|${spotPart}|${levels.join(",")}`;
}

/** Minimal shape of lightweight-charts' autoscale result used here. */
type AutoscaleRange = { priceRange: { minValue: number; maxValue: number } | null };

/** Min-low / max-high of the rendered candle window. `null` when empty. */
export function visibleBarsRange(
  candles: { low: number; high: number }[],
): VisibleBarsRange | null {
  let low = Infinity;
  let high = -Infinity;
  for (const c of candles) {
    if (Number.isFinite(c.low)) low = Math.min(low, c.low);
    if (Number.isFinite(c.high)) high = Math.max(high, c.high);
  }
  if (!Number.isFinite(low) || !Number.isFinite(high) || !(high > low)) {
    return null;
  }
  return { low, high };
}

function validBarsRange(v: VisibleBarsRange | null | undefined): v is VisibleBarsRange {
  return (
    !!v &&
    Number.isFinite(v.low) &&
    Number.isFinite(v.high) &&
    v.high > v.low
  );
}

/**
 * True when a level may widen the price scale: within ±`levelPct` of spot, or
 * inside the visible bars' range ±`rangePadPct` of the bars' span. Mirrors the
 * panel-side `levelBelongsToScale` rule so the engine-side clamp agrees with
 * the `includeInScale` flags even when they are stale.
 */
export function levelWithinAutoscale(
  level: number,
  spot: number,
  bars: VisibleBarsRange | null,
  levelPct = AUTOSCALE_LEVEL_PCT,
  rangePadPct = AUTOSCALE_RANGE_PAD_PCT,
): boolean {
  if (!Number.isFinite(level) || level <= 0) return false;
  if (
    Number.isFinite(spot) &&
    spot > 0 &&
    Math.abs(level - spot) <= Math.abs(spot) * levelPct
  ) {
    return true;
  }
  if (!validBarsRange(bars)) return false;
  const pad = (bars.high - bars.low) * rangePadPct;
  return level >= bars.low - pad && level <= bars.high + pad;
}

export interface ExtendAutoscaleOptions {
  /** Last price. When supplied (finite), levels outside the ±`levelPct` spot
   *  band and outside the bars' range ±`rangePadPct` pad are dropped instead
   *  of widening the scale. Omit to widen with every positive level. */
  spot?: number;
  /** Rendered-window range: the floor the result must cover, and the span the
   *  `maxFactor` cap is measured against. Defaults to the incoming range. */
  barsRange?: VisibleBarsRange | null;
  levelPct?: number;
  rangePadPct?: number;
  /** Max final span as a multiple of the bars' span (default 1.3). */
  maxFactor?: number;
}

/**
 * Widen an autoscale range so near overlay levels are inside it — anchored on
 * the **visible bars' range**, never on the last price alone.
 *
 * Price lines do not participate in lightweight-charts' autoscale, so a level
 * below the session low would be drawn off-screen and look missing. But the
 * engine can hand us a tight last-price-anchored range, so the rendered
 * window's min-low / max-high is always floored in first. Levels that pass
 * the spot/range filter may then widen the axis up to `maxFactor`× the bars'
 * span; anything beyond that is clamped (proportionally split between the
 * below/above extensions), and far levels are left to the edge badges.
 */
export function extendAutoscaleWithLevels<T extends AutoscaleRange>(
  info: T | null,
  levels: number[],
  opts: ExtendAutoscaleOptions = {},
): T | null {
  const {
    spot,
    levelPct = AUTOSCALE_LEVEL_PCT,
    rangePadPct = AUTOSCALE_RANGE_PAD_PCT,
    maxFactor = AUTOSCALE_MAX_SPAN_FACTOR,
  } = opts;
  const incoming =
    info?.priceRange &&
    Number.isFinite(info.priceRange.minValue) &&
    Number.isFinite(info.priceRange.maxValue)
      ? info.priceRange
      : null;
  const bars = validBarsRange(opts.barsRange)
    ? opts.barsRange
    : incoming && incoming.maxValue > incoming.minValue
      ? { low: incoming.minValue, high: incoming.maxValue }
      : null;
  if (!bars) {
    // No bar base to anchor on: widen the incoming range with every positive
    // level (legacy behaviour), or pass through when there is nothing.
    if (!incoming) return info;
    let { minValue, maxValue } = incoming;
    for (const v of levels) {
      if (!Number.isFinite(v) || v <= 0) continue;
      minValue = Math.min(minValue, v);
      maxValue = Math.max(maxValue, v);
    }
    return { ...info, priceRange: { minValue, maxValue } } as T;
  }
  const filterLevels = spot != null;
  let lo = incoming ? Math.min(incoming.minValue, bars.low) : bars.low;
  let hi = incoming ? Math.max(incoming.maxValue, bars.high) : bars.high;
  for (const v of levels) {
    if (!Number.isFinite(v) || v <= 0) continue;
    if (
      filterLevels &&
      !levelWithinAutoscale(v, spot as number, bars, levelPct, rangePadPct)
    ) {
      continue;
    }
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  // Cap: the final span stays within maxFactor× the bars' span while always
  // covering the bars. The over-budget extension is split proportionally so a
  // one-sided level cannot steal the other side's room.
  const barsSpan = bars.high - bars.low;
  const maxSpan = barsSpan * maxFactor;
  if (hi - lo > maxSpan) {
    const needBelow = Math.max(0, bars.low - lo);
    const needAbove = Math.max(0, hi - bars.high);
    const total = needBelow + needAbove;
    if (total > 0) {
      const budget = Math.max(0, maxSpan - barsSpan);
      lo = bars.low - (needBelow / total) * budget;
      hi = bars.high + (needAbove / total) * budget;
    }
  }
  return { ...info, priceRange: { minValue: lo, maxValue: hi } } as T;
}

export function TradingViewChart(props: TradingViewChartProps) {
  const theme = () => props.theme ?? "default";
  const chartType = () => props.chartType ?? "candles";
  const fitMarkLines = () => props.fitMarkLines ?? false;
  const entryLabels = () => props.entryLabels ?? false;
  const executionLabels = () => props.executionLabels ?? false;
  const compactMarkers = () => props.compactMarkers ?? false;
  const tradePills = () => entryLabels() || executionLabels();
  const hideMarkerText = () => tradePills() || compactMarkers();
  const trades = () => props.trades ?? EMPTY_TRADES;
  const markLines = () => props.markLines ?? EMPTY_MARK_LINES;
  const priceAreas = () => props.priceAreas ?? EMPTY_PRICE_AREAS;
  const emaData = () => props.emaData ?? EMPTY_EMA;
  const touchMarkers = () => props.touchMarkers ?? EMPTY_TOUCH_MARKERS;

  let containerRef: HTMLDivElement | undefined;
  let overlayRef: HTMLCanvasElement | undefined;
  let chart: IChartApi | null = null;
  let candleSeries: ISeriesApi<"Candlestick"> | null = null;
  let volumeSeries: ISeriesApi<"Histogram"> | null = null;
  let markers: { setMarkers: (m: unknown[]) => void } | null = null;
  let priceLines: IPriceLine[] = [];
  let emaSeries: ISeriesApi<"Line">[] = [];
  /** `label|color` signature of the EMA series currently attached. */
  let emaSig = "";
  /** Per-series content signature of the EMA data currently pushed. */
  let emaDataSig: string[] = [];
  /** Signature of the price lines currently attached (see `markOverlaySignature`). */
  let currentMarkSig: string | null = null;
  /** Signature of the candle/volume data currently pushed (see `candleSignature`). */
  let dataSig: string | null = null;
  /** Signature of the applied autoscale closure inputs (see `autoscaleSignature`). */
  let autoscaleSig: string | null = null;
  /** Last compact/tag/last-line preference applied to the candle series. */
  let lastValueSig: string | null = null;
  let rsiSeries: ISeriesApi<"Line"> | null = null;
  let rsiPriceLines: IPriceLine[] = [];
  /** Pending pan/zoom/resize redraw frame — cancelled on cleanup. */
  let rafId: number | null = null;
  /** Last container size pushed to the engine; duplicate observations are inert. */
  let lastFitSize: string | null = null;
  // Set first in the creation cleanup (reset on recreate) so queued observer,
  // resize/range and imperative-handle calls never reach a removed chart.
  let disposed = false;
  let lastFitTime: string | undefined;
  /** Width measured at creation; <100 means the chart was born 1×1 (hidden/tiny host). */
  let createdWidth = 0;
  /** Fit deferred because the chart was created tiny; the size observer runs it at real size. */
  let pendingFit = false;
  const [ready, setReady] = createSignal(false);

  function runFitContent() {
    if (!chart || disposed) return;
    chart.timeScale().fitContent();
    const candles = props.candles;
    const leftOffset = props.leftOffsetBars ?? 0;
    if (leftOffset > 0 && candles.length > 0) {
      chart.timeScale().setVisibleLogicalRange({
        from: -leftOffset,
        to: candles.length - 1 + (props.rightOffsetBars ?? 0),
      });
    }
  }

  // Chart (re)creation: only on theme/chartType. Declared first so every
  // dependent effect runs after the series refs are populated.
  createEffect(() => {
    const nt = theme() === "nt";
    const c = {
      bg: nt ? palette.NT_BG : palette.BG,
      grid: nt ? palette.NT_GRID : palette.BORDER,
      text: nt ? palette.TV_SERIES_TEXT : palette.TEXT,
      bull: palette.POSITIVE_COLOR,
      bear: palette.NEGATIVE_COLOR,
      volMuted: withAlpha(palette.TEXT_MUTED, 0.3),
      volUp: withAlpha(palette.POSITIVE, 0.9),
      volDown: withAlpha(palette.NEGATIVE, 0.9),
    };
    // Height changes go through applyOptions (see below) — never recreate here.
    const fixedHeight = untrack(() => props.height);
    const compact = untrack(() => props.hideLastValueTag ?? false);
    const hideLastLine = untrack(() => props.hideLastPriceLine ?? false);
    const tagPref = lastValueTagPreference(compact);
    const el = containerRef;
    if (!el) return;
    // The engine ignores applyOptions({width,height}) while `autoSize` is on,
    // so a chart created auto-sized can never be corrected after the flex
    // parent settles. Start from the measured size (1×1 when still hidden)
    // and let the observer below own every subsequent fit. A caller passing
    // `height` still gets that fixed height; otherwise the container wins.
    const initialSize = chartSizeFromRect(el.getBoundingClientRect());
    createdWidth = initialSize?.width ?? 0;
    const created = createChart(el, {
      layout: { background: { type: ColorType.Solid, color: c.bg }, textColor: c.text },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      width: initialSize?.width ?? 1,
      height: fixedHeight ?? initialSize?.height ?? 1,
      timeScale: { borderColor: c.grid, timeVisible: true, secondsVisible: false, rightOffset: untrack(() => props.rightOffsetBars ?? 0), barSpacing: 5, tickMarkFormatter: tvTickMarkFormatter },
      localization: { locale: "en-IN", timeFormatter: tvTimeFormatter },
      rightPriceScale: { borderColor: c.grid },
      crosshair: { mode: 1 },
      handleScroll: true,
      handleScale: true,
    });
    chart = created;
    disposed = false;

    const createdCandle = chartType() === "line"
      ? created.addSeries(LineSeries, {
          color: nt ? palette.TV_SERIES_TEXT : palette.PRIMARY,
          lineWidth: 2 as LineWidth,
          priceLineVisible: false,
          lastValueVisible: hideLastLine ? false : tagPref.lastValueVisible,
        })
      : created.addSeries(CandlestickSeries, {
          upColor: c.bull,
          downColor: c.bear,
          borderColor: c.bear,
          borderUpColor: c.bull,
          borderDownColor: c.bear,
          wickUpColor: c.bull,
          wickDownColor: c.bear,
          borderVisible: !nt,
          wickVisible: true,
          priceLineVisible: hideLastLine ? false : tagPref.priceLineVisible,
          lastValueVisible: hideLastLine ? false : tagPref.lastValueVisible,
        });
    candleSeries = createdCandle as unknown as ISeriesApi<"Candlestick">;

    const createdVolume = created.addSeries(HistogramSeries, {
      color: c.volMuted,
      priceScaleId: "",
      priceFormat: { type: "volume" },
      // No last-value tag: its "10.63K" label collided with the price-axis
      // tags at the right edge (D13); the Volume pane title names the strip.
      lastValueVisible: false,
    });
    volumeSeries = createdVolume as any;
    (createdVolume as any).priceScale().applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });

    const createdMarkers = createSeriesMarkers(createdCandle, []);
    markers = createdMarkers as unknown as { setMarkers: (m: unknown[]) => void };
    props.onChartReady?.(created, createdCandle as any);
    setReady(true);

    // One observer owns sizing in both modes. A flex parent (min-h-0) can be
    // 0-sized when this effect runs and grow afterwards — the report's chart
    // view starts hidden, and a monitor switch resizes it without a remount.
    // ResizeObserver delivers at most one callback per frame after layout, so
    // applying synchronously here is frame-coalesced; the signature guard drops
    // duplicate observations without forcing another layout read.
    let fitObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      const applyFit = (observed: { width: number; height: number } | undefined) => {
        const currentChart = chart;
        if (!currentChart || disposed) return;
        const size =
          chartSizeFromRect(observed) ?? chartSizeFromRect(el.getBoundingClientRect());
        if (!size) return;
        const height = untrack(() => props.height) ?? size.height;
        const sig = `${size.width}x${height}`;
        if (lastFitSize === sig) return;
        lastFitSize = sig;
        currentChart.applyOptions({ width: size.width, height });
        // A chart created at 1×1 deferred its fit (fitContent there locks in
        // minimum bar spacing that resize keeps — the right-edge sliver).
        // Run it now that the engine holds a real size, once per window.
        if (pendingFit) {
          pendingFit = false;
          runFitContent();
        }
      };
      fitObserver = new ResizeObserver((entries) => applyFit(entries[0]?.contentRect));
      fitObserver.observe(el);
    }

    onCleanup(() => {
      disposed = true;
      setReady(false);
      fitObserver?.disconnect();
      lastFitSize = null;
      lastFitTime = undefined;
      createdWidth = 0;
      pendingFit = false;
      try {
        created.remove();
      } catch {
        /* Chart already disposed (e.g. portal/outlet teardown ran this
           cleanup twice); lightweight-charts remove() is not idempotent. */
      }
      chart = null;
      candleSeries = null;
      volumeSeries = null;
      // The markers plugin is attached to the (now destroyed) candle series:
      // drop the reference so nothing can push into a dead primitive, and so the
      // marker effect re-applies markers after a recreate (`ready` dep).
      markers = null;
      priceLines = [];
      currentMarkSig = null;
      dataSig = null;
      autoscaleSig = null;
      lastValueSig = null;
      emaSeries = [];
      emaSig = "";
      emaDataSig = [];
      rsiSeries = null;
      rsiPriceLines = [];
    });
  });

  // Height updates without recreate (fixed-height mode only)
  createEffect(() => {
    const h = props.height;
    if (h != null && !disposed) chart?.applyOptions({ height: h });
  });

  // The report flips this from its matchMedia listener without recreating the
  // engine, so apply it reactively. A signature guard keeps a poll tick from
  // re-applying an unchanged option to the series.
  createEffect(() => {
    if (!ready()) return;
    const series = candleSeries;
    if (!series) return;
    const compact = props.hideLastValueTag ?? false;
    const hideLine = props.hideLastPriceLine ?? false;
    const sig = `${compact ? 1 : 0}:${hideLine ? 1 : 0}`;
    if (lastValueSig === sig) return;
    lastValueSig = sig;
    series.applyOptions(
      hideLine
        ? { lastValueVisible: false, priceLineVisible: false }
        : lastValueTagPreference(compact),
    );
  });

  // RSI pane (pane 1, below the candles) — only when rsiData is supplied.
  createEffect(() => {
    if (!ready()) return;
    const currentChart = chart;
    if (!currentChart) return;

    if (rsiSeries) {
      rsiPriceLines.forEach((l) => {
        try { rsiSeries?.removePriceLine(l); } catch { /* noop */ }
      });
      rsiPriceLines = [];
      try { currentChart.removeSeries(rsiSeries); } catch { /* noop */ }
      rsiSeries = null;
    }

    const rsiData = props.rsiData;
    const candles = props.candles;
    const data = rsiData?.data;
    if (!rsiData || !data || data.length === 0 || candles.length === 0) return;

    const nt = theme() === "nt";
    const series = currentChart.addSeries(
      LineSeries,
      {
        color: nt ? palette.TV_SERIES_TEXT : palette.PRIMARY,
        lineWidth: 1 as LineWidth,
        priceLineVisible: false,
        lastValueVisible: true,
        crosshairMarkerVisible: false,
      },
      1,
    );
    rsiSeries = series;

    const points = data
      .map((v, i) => (v == null || !isFinite(v) || !candles[i] ? null : { time: toEpochSeconds(candles[i].time) as Time, value: v }))
      .filter((d): d is LineData => d !== null)
      .sort((a, b) => (a.time as number) - (b.time as number));
    series.setData(points);
    series.priceScale().applyOptions({ scaleMargins: { top: 0.1, bottom: 0.1 } });

    const addGuide = (value: number, color: string) => {
      rsiPriceLines.push(
        series.createPriceLine({
          price: value,
          color,
          lineWidth: 1 as LineWidth,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: String(value),
        }),
      );
    };
    addGuide(70, nt ? palette.RSI_OVERBOUGHT : palette.NEGATIVE);
    addGuide(30, nt ? palette.RSI_OVERSOLD : palette.POSITIVE);

    const panes = currentChart.panes();
    if (panes.length > 1) {
      panes[0].setStretchFactor(3);
      panes[1].setStretchFactor(1);
    }
  });

  const handle: TradingViewChartHandle = {
    getChart: () => (disposed ? null : chart),
    getCandleSeries: () => (disposed ? null : candleSeries),
    fitContent: () => {
      if (!disposed) chart?.timeScale().fitContent();
    },
    zoomToIndexRange: (startIdx: number, endIdx: number, total?: number) => {
      if (!chart || disposed) return;
      const lastIdx = total != null && total > 0 ? total - 1 : endIdx + 1;
      const from = Math.max(0, startIdx) - 0.5;
      const to = Math.min(lastIdx, endIdx) + 0.5;
      chart.timeScale().setVisibleLogicalRange({ from, to });
    },
    zoomToTimeRange: (fromTime: string, toTime: string) => {
      if (!chart || disposed) return;
      const from = toEpochSeconds(fromTime);
      const to = toEpochSeconds(toTime);
      if (!Number.isFinite(from) || !Number.isFinite(to)) {
        chart.timeScale().fitContent();
        return;
      }
      chart.timeScale().setVisibleRange({ from: from as Time, to: to as Time });
    },
  };

  onMount(() => {
    props.ref?.(handle);
  });

  // simple per docs: setData on candles change, fitContent once
  createEffect(() => {
    if (!ready()) return;
    if (!candleSeries || !volumeSeries) return;
    const candles = props.candles;
    const sig = `${theme()}|${chartType()}|${candleSignature(candles)}`;
    if (dataSig === sig) return;
    dataSig = sig;
    if (candles.length === 0) {
      candleSeries.setData([]);
      volumeSeries.setData([]);
      return;
    }
    if (chartType() === "line") {
      const lineData: LineData[] = candles
        .map((c) => ({ time: toEpochSeconds(c.time) as Time, value: c.close }))
        .sort((a, b) => (a.time as number) - (b.time as number));
      candleSeries.setData(lineData as any);
    } else {
      const candleData: CandlestickData[] = candles
        .map((c) => ({
          time: toEpochSeconds(c.time) as Time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        }))
        .sort((a, b) => (a.time as number) - (b.time as number));
      candleSeries.setData(candleData);
    }

    // Index/indicator symbols carry no volume — an all-zero histogram leaves a
    // stray zero baseline + "0" last-value tag, so hide the series instead.
    const hasVolume = candles.some((c) => (c.volume ?? 0) > 0);
    volumeSeries.applyOptions({
      visible: hasVolume,
      lastValueVisible: false,
    });

    const volData: HistogramData[] = candles
      .map((c) => ({
        time: toEpochSeconds(c.time) as Time,
        value: c.volume,
        color: c.close >= c.open
          ? withAlpha(palette.POSITIVE, 0.9)
          : withAlpha(palette.NEGATIVE, 0.9),
      }))
      .sort((a: any, b: any) => (a.time as number) - (b.time as number));
    volumeSeries.setData(volData as any);
  });

  // Horizontal overlay levels: ORB / pivots / 52W / highlighted SL-TP / position.
  //
  // Split in two. The **price lines** only rebuild when their content actually
  // changes — the report poll hands us new arrays with identical content, and
  // remove+create per level on every poll churned the series' price-line
  // collection (and its axis pane views) for no visual change. The
  // **autoscale provider** is refreshed whenever the candles move, because it
  // captures the rendered window's range.
  const markSig = createMemo(() => markOverlaySignature(markLines(), props.livePosition, `${theme()}|${fitMarkLines() ? 1 : 0}`));

  createEffect(() => {
    if (!ready()) return;
    const series = candleSeries;
    if (!series) return;
    const sig = markSig();
    if (currentMarkSig === sig) return;
    currentMarkSig = sig;

    priceLines.forEach((l) => {
      try {
        series.removePriceLine(l);
      } catch {
        /* noop */
      }
    });
    priceLines = [];

    const nt = theme() === "nt";
    const fit = fitMarkLines();
    const add = (price: number | undefined, color: string, width: number | undefined, style: LineStyle, title: string, axisLabelVisible = true) => {
      if (price == null || !isFinite(price) || price <= 0) return;
      const line = series.createPriceLine({
        price,
        color,
        lineWidth: clampWidth(width),
        lineStyle: style,
        axisLabelVisible,
        title,
        // NT: solid bright badge with dark text = maximum contrast on the axis.
        ...(nt ? { axisLabelColor: color, axisLabelTextColor: palette.NT_BG } : {}),
      });
      priceLines.push(line);
    };

    markLines().forEach((ml) => {
      // Far reference levels stay as lines (still discoverable via the left
      // edge badges below) but their gutter label + in-chart title are
      // suppressed: an off-screen line's title pins to the panel edge, so
      // three far lines above the tape (FLIP 23,250 / R1 / R2) stacked
      // unreadably at the top edge instead of merging.
      const near = !fit || ml.includeInScale !== false;
      add(ml.yAxis, ml.lineStyle.color, ml.lineStyle.width, toLineStyle(ml.lineStyle.type), near ? ml.label.formatter : "", near);
    });

    const livePosition = props.livePosition;
    if (livePosition) {
      add(livePosition.entry_price, palette.PRIMARY, 1, LineStyle.Solid, `Entry ${livePosition.entry_price}`);
      if (livePosition.stop_loss && livePosition.stop_loss > 0) {
        add(livePosition.stop_loss, palette.NEGATIVE, 1, LineStyle.Dashed, `SL ${livePosition.stop_loss}`);
      }
      if (livePosition.take_profit && livePosition.take_profit > 0) {
        add(livePosition.take_profit, palette.POSITIVE, 1, LineStyle.Dashed, `TP ${livePosition.take_profit}`);
      }
    }
  });

  // Horizontal levels do not affect lightweight-charts' autoscale, so only
  // near levels (flagged `includeInScale`) are folded into the candle
  // series' range. Far reference levels stay drawn but must not stretch the
  // axis: a 22,500 fuel line under a 22,700 low used to push the whole
  // session into the lower third of the panel.
  //
  // The provider is anchored on the rendered window's min-low / max-high
  // (not the last price): the engine can hand back a tight last-price
  // slice, and without the bars floor the early session bars clip above
  // the panel. Level widening stays capped at 1.3× the bars' span.
  createEffect(() => {
    if (!ready()) return;
    const series = candleSeries;
    if (!series) return;
    const fit = fitMarkLines();
    const candles = props.candles;
    const bars = fit ? visibleBarsRange(candles) : null;
    const spot =
      fit && candles.length > 0 ? candles[candles.length - 1].close : NaN;
    const levels = fit
      ? markLines()
          .filter((ml) => ml.includeInScale)
          .map((ml) => ml.yAxis)
          .filter((v) => Number.isFinite(v) && v > 0)
      : [];
    const sig = autoscaleSignature(fit, bars, spot, levels);
    if (autoscaleSig === sig) return;
    autoscaleSig = sig;
    if (!fit) {
      series.applyOptions({ autoscaleInfoProvider: undefined });
      return;
    }
    series.applyOptions({
      autoscaleInfoProvider:
        !bars && levels.length === 0
          ? undefined
          : (original: any) =>
              extendAutoscaleWithLevels(original(), levels, {
                spot,
                barsRange: bars,
              }),
    });
    // Near levels add at most ±5% around the candles; 5% margins each side
    // keep the visible axis at ~1.2× the session range instead of the
    // default 10% (which left the tape looking cramped).
    series.priceScale().applyOptions({ scaleMargins: { top: 0.05, bottom: 0.05 } });
  });

  // EMA overlays (line series aligned to candles).
  //
  // Reuse the existing series when the EMA *set* (label/colour) is unchanged and
  // only push new data: the poll rebuilt both line series (addSeries +
  // removeSeries) every cycle even though the overlay never changed. Each
  // series' pushed points are signature-checked, so unchanged data skips
  // `setData` too.
  createEffect(() => {
    if (!ready()) return;
    const currentChart = chart;
    if (!currentChart) return;
    const candles = props.candles;
    const wanted = candles.length === 0 ? EMPTY_EMA : emaData();
    const sig = wanted
      .map((ema) => `${ema.label}|${ema.color}|${ema.width ?? 1}|${ema.dashed ? 1 : 0}`)
      .join(",");
    const reusable = emaSeries.length === wanted.length && emaSig === sig;
    if (!reusable) {
      emaSeries.forEach((s) => {
        try {
          currentChart.removeSeries(s);
        } catch {
          /* noop */
        }
      });
      emaSeries = [];
      emaSig = sig;
      emaDataSig = [];
      for (const ema of wanted) {
        emaSeries.push(
          currentChart.addSeries(LineSeries, {
            color: ema.color,
            lineWidth: clampWidth(ema.width ?? 1),
            lineStyle: ema.dashed ? LineStyle.Dashed : LineStyle.Solid,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          }),
        );
      }
    }
    if (wanted.length === 0) return;

    emaSeries.forEach((series, i) => {
      const ema = wanted[i];
      if (!ema) return;
      const data: LineData[] = ema.data
        .map((v, idx) =>
          v == null || !isFinite(v) || !candles[idx] ? null : { time: toEpochSeconds(candles[idx].time) as Time, value: v },
        )
        .filter((d): d is LineData => d !== null)
        .sort((a, b) => (a.time as number) - (b.time as number));
      const dsig = emaDataSignature(ema, data);
      if (emaDataSig[i] === dsig) return;
      emaDataSig[i] = dsig;
      series.setData(data);
    });
  });

  // markers — lightweight-charts v5 uses createSeriesMarkers plugin, not series.setMarkers
  createEffect(() => {
    if (!ready()) return;
    if (!markers) return;
    // Daily bars are stamped at 00:00 while trade fills carry session times
    // (09:15 / 15:30). Snap each marker to the candle bar it belongs to so
    // arrows/circles never drift onto the next bar. Exact intraday times are
    // unchanged (floor search returns the same timestamp).
    const barTimes = (props.candles ?? [])
      .map((c) => toEpochSeconds(c.time))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);
    const snapMarkerTime = (sec: number): number => {
      if (!Number.isFinite(sec) || barTimes.length === 0) return sec;
      let lo = 0;
      let hi = barTimes.length - 1;
      let ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (barTimes[mid] <= sec) {
          ans = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return ans >= 0 ? barTimes[ans] : barTimes[0];
    };
    const visibleTrades = filterVisibleTrades(trades(), props.highlightedTradeId ?? null, props.showAllTrades);
    // Detailed per-trade execution mode draws its own capsule + anchor dot on
    // the overlay canvas; hiding the engine shapes avoids them peeking out
    // from behind the capsules.
    const hideTradeShapes = executionLabels();
    const markerTrades = (hideTradeShapes ? [] : visibleTrades)
      .filter((t) => t.entry_time)
      .map((t) => {
        const isBuy = isBuyTradeSide(t.side);
        const isHighlighted = props.highlightedTradeId === (t as any).id;
        return {
          time: snapMarkerTime(toEpochSeconds(t.entry_time)),
          position: isBuy ? ("belowBar" as const) : ("aboveBar" as const),
          color: isBuy ? palette.TV_ENTRY_BUY : palette.TV_ENTRY_SELL,
          shape: isBuy ? ("arrowUp" as const) : ("arrowDown" as const),
          text: hideMarkerText() ? "" : (isHighlighted ? `★ ${t.side} ${t.entry_price}` : `${t.side}`),
          size: isHighlighted ? 2 : compactMarkers() ? 1.35 : 1,
        };
      });
    const exitMarkers = (hideTradeShapes ? [] : visibleTrades)
      .filter((t) => t.exit_time)
      .map((t) => {
        const isHighlighted = props.highlightedTradeId === (t as any).id;
        const isBuy = isBuyTradeSide(t.side);
        return {
          time: snapMarkerTime(toEpochSeconds(t.exit_time!)),
          position: (isBuy ? "aboveBar" : "belowBar") as "aboveBar" | "belowBar",
          color: t.exit_reason === "TP" ? palette.TV_EXIT_TP : t.exit_reason === "SL" ? palette.TV_EXIT_SL : palette.TV_EXIT_OTHER,
          shape: "circle" as const,
          text: hideMarkerText() ? "" : (isHighlighted ? `✕ ${t.exit_reason} ${t.exit_price}` : `${t.exit_reason}`),
          ...(compactMarkers() ? { size: isHighlighted ? 2 : 1.15 } : {}),
        };
      });
    // Max-pain touch dots ride the candle series' marker plugin (v5 series
    // markers) so the amber circle is anchored to the bar that touched the pin.
    const touchMarkerList = touchMarkers()
      .filter((m) => Number.isFinite(m.value))
      .map((m) => ({
        time: toEpochSeconds(m.time),
        position: (m.position ?? "belowBar") as "aboveBar" | "belowBar",
        color: m.color ?? palette.WARNING,
        shape: (m.shape ?? "circle") as "circle" | "arrowUp" | "arrowDown",
        text: m.text ?? "",
        size: m.size ?? 1,
      }));
    const allMarkers = [...markerTrades, ...exitMarkers, ...touchMarkerList].sort(
      (a, b) => (a.time as number) - (b.time as number),
    );
    try {
      markers.setMarkers(allMarkers as any);
    } catch {
      /* noop */
    }
  });

  // Larger BUY/SELL pills over entry markers (opt-in): lightweight-charts marker
  // text size is fixed, so draw our own canvas labels for readability.
  // Sorted bar times + time→candle index, rebuilt only when the candle set
  // changes — the overlay redraws on every pan/zoom frame and must not re-sort.
  // Skipped entirely when `entryLabels` is off (the common case: the report
  // chart), so a new candle array per poll does not rebuild it either.
  const entryGeometry = createMemo(() => {
    if (!tradePills()) return EMPTY_ENTRY_GEOMETRY;
    const candles = props.candles;
    const barTimes = candles
      .map((c) => toEpochSeconds(c.time) as number)
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);
    const byTime = new Map<number, ReplayCandle>();
    for (const c of candles) {
      const tn = toEpochSeconds(c.time) as number;
      if (Number.isFinite(tn)) byTime.set(tn, c);
    }
    return { barTimes, byTime };
  });

  const drawEntryLabels = () => {
    if (disposed) return;
    const canvas = overlayRef;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const parent = canvas.parentElement;
    const rect = parent ? parent.getBoundingClientRect() : canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(rect.width * dpr);
    const ch = Math.round(rect.height * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    const currentChart = chart;
    const series = candleSeries;
    if (!currentChart || !series || rect.width === 0) return;

    // Draw price zones first so trade labels remain readable above them. The
    // canvas follows the chart's price scale on every pan/zoom redraw.
    for (const area of priceAreas()) {
      if (!Number.isFinite(area.from) || !Number.isFinite(area.to)) continue;
      const fromY = series.priceToCoordinate(area.from);
      const toY = series.priceToCoordinate(area.to);
      if (fromY == null && toY == null) continue;
      const y1 = fromY ?? toY!;
      const y2 = toY ?? fromY!;
      const top = Math.max(0, Math.min(y1, y2));
      const bottom = Math.min(rect.height, Math.max(y1, y2));
      if (bottom <= top) continue;
      ctx.fillStyle = area.color;
      ctx.fillRect(0, top, rect.width, bottom - top);
      if (area.borderColor) {
        ctx.strokeStyle = area.borderColor;
        ctx.lineWidth = 1;
        ctx.strokeRect(0.5, top + 0.5, Math.max(0, rect.width - 1), Math.max(0, bottom - top - 1));
      }
      if (area.label) {
        ctx.font = `700 ${typeSize("micro")}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        ctx.fillStyle = area.borderColor || palette.TV_SERIES_TEXT;
        ctx.fillText(area.label, 6, Math.max(8, top + Math.min(14, (bottom - top) / 2)));
      }
    }

    // In-pane titles (D13): the Volume strip (bottom 15% of pane 0 via its
    // scaleMargins) and the RSI pane had no labels, so a first reader could
    // not name two of the three panes. Drawn on this overlay canvas at each
    // pane's top-left, following the edge-badge precedent below. Their rects
    // are reserved as blocked zones for pill placement (R06) so dense pill
    // walls can never paint over the titles.
    const paneTitleZones: { x1: number; y1: number; x2: number; y2: number }[] = [];
    {
      const hasVol = (props.candles ?? []).some((cv) => (cv.volume ?? 0) > 0);
      const hasRsi = Boolean(props.rsiData?.data?.length);
      if (hasVol || hasRsi) {
        let mainH = rect.height;
        let gotPanes = false;
        try {
          const panesFn = (currentChart as any).panes;
          const panes = typeof panesFn === "function" ? panesFn.call(currentChart) : null;
          if (Array.isArray(panes) && panes.length > 0 && typeof panes[0]?.getHeight === "function") {
            mainH = panes[0].getHeight();
            gotPanes = Number.isFinite(mainH) && mainH > 0;
          }
        } catch {
          /* fall back to the 3:1 stretch factors set for the RSI pane */
        }
        if (!gotPanes) {
          const ts = typeof currentChart.timeScale === "function" ? currentChart.timeScale() : null;
          const tah = ts && typeof (ts as any).height === "function" ? (ts as any).height() : 0;
          const plotH = Math.max(0, rect.height - Math.max(0, tah || 0));
          mainH = hasRsi ? plotH * 0.75 : plotH;
        }
        ctx.font = `600 ${typeSize("micro")}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        const drawPaneTitle = (label: string, y: number) => {
          const tw = ctx.measureText(label).width;
          ctx.fillStyle = "rgba(8,8,8,0.88)";
          ctx.fillRect(6, y - 7, tw + 10, 14);
          ctx.fillStyle = palette.TEXT_MUTED;
          ctx.fillText(label, 11, y + 0.5);
          paneTitleZones.push({ x1: 6, y1: y - 7, x2: 6 + tw + 10, y2: y + 7 });
        };
        if (hasVol) {
          drawPaneTitle("Volume", mainH * 0.85 + 9);
          // Iter4: conservative Volume-title zone (softened measured rect):
          // pills/fan-out/aggregates must never touch the title band at the
          // left edge in either RSI mode (smc frame: title partly covered).
          paneTitleZones.push({ x1: 0, y1: mainH * 0.85 - 2, x2: 96, y2: mainH * 0.85 + 18 });
        }
        if (hasRsi) drawPaneTitle(`RSI (${props.rsiData!.period || 14})`, mainH + 9);
      }
    }

    // Far mark lines are intentionally excluded from the price scale, so
    // their horizontal line sits off-screen. Keep them discoverable as small
    // edge badges (top = above the visible range, bottom = below) instead of
    // silently dropping the level.
    const fit = fitMarkLines();
    if (fit) {
      const lines = markLines();
      const above: MarkLineData[] = [];
      const below: MarkLineData[] = [];
      for (const ml of lines) {
        // Only far reference lines need an edge badge. A near line already has
        // its price-line title/axis label; badgeing it when the coordinate is
        // just outside the pane printed the same level twice on narrow screens.
        if (ml.includeInScale !== false) continue;
        const y = series.priceToCoordinate(ml.yAxis);
        if (y == null || !Number.isFinite(y)) continue;
        if (y < 0) above.push(ml);
        else if (y > rect.height) below.push(ml);
      }
      // Left edge — deliberately away from the right-hand price gutter so an
      // edge badge can never overlap a price-line label/axis value. Bottom
      // badges also stop above the time axis so they never cover its ticks.
      const xLeft = 6;
      const timeScale = typeof currentChart.timeScale === "function" ? currentChart.timeScale() : null;
      const timeAxisH =
        timeScale && typeof (timeScale as any).height === "function"
          ? (timeScale as any).height()
          : 0;
      const bottomEdge = rect.height - Math.max(0, timeAxisH) - 4;
      ctx.font = `600 ${typeSize("micro")}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      const rowH = 14;
      const rowGap = 2;
      const drawEdge = (items: MarkLineData[], atTop: boolean) => {
        const shown = items.slice(0, 4);
        shown.forEach((ml, i) => {
          const label = `${atTop ? "↑" : "↓"} ${ml.label.formatter}`;
          const tw = ctx.measureText(label).width;
          const bw = tw + 10;
          const cy = atTop
            ? 4 + i * (rowH + rowGap) + rowH / 2
            : bottomEdge - (shown.length - i) * (rowH + rowGap) + rowH / 2;
          ctx.fillStyle = "rgba(8,8,8,0.88)";
          ctx.fillRect(xLeft, cy - rowH / 2, bw, rowH);
          ctx.fillStyle = ml.lineStyle.color;
          ctx.fillText(label, xLeft + 5, cy + 0.5);
        });
      };
      drawEdge(above, true);
      drawEdge(below, false);
    }

    if (!tradePills()) return;

    const visible = filterVisibleTrades(trades(), props.highlightedTradeId ?? null, props.showAllTrades);
    ctx.font = `700 ${typeSize("micro")}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";

    const { barTimes, byTime } = entryGeometry();
    // Trades may carry an intraday entry time while bars are daily — snap to the
    // nearest candle time that actually exists on the scale.
    const snapTime = (secs: number): number | null => {
      if (barTimes.length === 0) return null;
      let lo = 0, hi = barTimes.length - 1, ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (barTimes[mid] <= secs) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
      }
      return ans >= 0 ? barTimes[ans] : barTimes[0];
    };

    // Rounded pill with dark fill + colored border/text, drawn above/below a price.
    // `lane` shifts the pill one pill-height further from its anchor when it
    // would collide with a pill already placed nearer the anchor (D05).
    const drawPill = (x: number, y: number, label: string, color: string, above: boolean, lane = 0, compact = false, dx = 0) => {
      const tw = ctx.measureText(label).width;
      // R06 dense tier: shorter/narrower pills (font stays at the 12px floor).
      const padX = compact ? 3 : 6;
      const h = compact ? PILL_COMPACT_H : PILL_H;
      const w = tw + padX * 2;
      // Iter2: painted rect must equal the placement rect — same axis-safe bx
      // clamp as pillPlacements (right-edge pills previously painted over
      // the price-axis labels despite placement avoiding the gutter).
      const axisSafeBx = Math.min(
        Math.max(x + dx - w / 2, 0),
        Math.max(0, rect.width - PILL_AXIS_ZONE_W - w),
      );
      const rawBy = above ? y - 14 - h - lane * (h + 4) : y + 14 + lane * (h + 4);
      // F5: clamp into the overlay so edge/lane-shifted pills stay visible
      // instead of drawing partly or fully off-canvas.
      const { bx, by } = clampPillOrigin(axisSafeBx, rawBy, w, h, rect.width, rect.height);
      drawPillRect(bx, by, w, h, label, color, padX);
    };

    // Iter3: draw a pill at an exact placement rect (aggregate pills) —
    // painted rect == placement rect by construction (paint parity).
    const drawPillRect = (bx: number, by: number, w: number, h: number, label: string, color: string, padX: number) => {
      const r = 4;
      ctx.fillStyle = "rgba(8,8,8,0.92)";
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(bx + r, by);
      ctx.arcTo(bx + w, by, bx + w, by + h, r);
      ctx.arcTo(bx + w, by + h, bx, by + h, r);
      ctx.arcTo(bx, by + h, bx, by, r);
      ctx.arcTo(bx, by, bx + w, by, r);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.fillText(label, bx + padX, by + h / 2 + 0.5);
    };

    const coordFor = (timeStr: string, isBuy: boolean, price: number, isExit: boolean) => {
      const snapped = snapTime(toEpochSeconds(timeStr) as number);
      if (snapped == null) return null;
      const x = currentChart.timeScale().timeToCoordinate(snapped as Time);
      const bar = byTime.get(snapped);
      // entries sit beyond the bar on the entry side; exits on the opposite side
      const anchor = bar
        ? ((isBuy === isExit) ? bar.high : bar.low)
        : price;
      const y = series.priceToCoordinate(anchor);
      if (x == null || y == null) return null;
      return { x, y };
    };

    // Detailed per-trade execution pill: colored action word + bright price/reason
    // on a dark capsule, with the leading accent bar matching the trade marker.
    const drawExecutionPill = (
      bx: number, by: number, w: number, h: number,
      action: string, detail: string, color: string, padX: number,
    ) => {
      const r = 4;
      ctx.fillStyle = "rgba(7,10,14,0.96)";
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(bx + r, by);
      ctx.arcTo(bx + w, by, bx + w, by + h, r);
      ctx.arcTo(bx + w, by + h, bx, by + h, r);
      ctx.arcTo(bx, by + h, bx, by, r);
      ctx.arcTo(bx, by, bx + w, by, r);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.fillRect(bx + 2, by + 3, 2, h - 6);
      ctx.fillStyle = color;
      ctx.fillText(action, bx + padX, by + h / 2 + 0.5);
      const actionW = ctx.measureText(action).width;
      const spaceW = ctx.measureText(" ").width;
      ctx.fillStyle = palette.TV_SERIES_TEXT;
      ctx.fillText(detail, bx + padX + actionW + spaceW, by + h / 2 + 0.5);
    };

    // Collect first, then lane-assign by x (D05): at 1600×1000 neighbouring
    // trades' pills overlapped and an SL pill sat partly under an EOD
    // pill. Colliding pills shift away from their anchor instead of drawing
    // on top of each other; every marker stays readable.
    const pending: {
      x: number;
      y: number;
      label: string;
      color: string;
      above: boolean;
      width: number;
      execution?: { action: string; detail: string };
    }[] = [];
    const queuePill = (
      c: { x: number; y: number },
      label: string,
      color: string,
      above: boolean,
      execution?: { action: string; detail: string },
    ) => {
      pending.push({ x: c.x, y: c.y, label, color, above, width: ctx.measureText(label).width + 12, execution });
    };
    const detailed = executionLabels();
    for (const t of visible) {
      const isBuy = isBuyTradeSide(t.side);

      if (t.entry_time) {
        const c = coordFor(t.entry_time, isBuy, t.entry_price, false);
        if (c) {
          const color = isBuy ? palette.TV_ENTRY_BUY : palette.TV_ENTRY_SELL;
          if (detailed) {
            const label = formatTradeEntryLabel(t);
            const detail = label.slice("ENTRY ".length);
            queuePill(c, label, color, !isBuy, { action: "ENTRY", detail });
          } else {
            queuePill(c, formatTradeEntryLabel(t, { withPrice: false }), color, !isBuy);
          }
        }
      }

      if (t.exit_time) {
        const reason = (t.exit_reason || "").toUpperCase();
        const color = reason.startsWith("TP") ? palette.TV_EXIT_TP : reason.startsWith("SL") ? palette.TV_EXIT_SL : palette.TV_EXIT_OTHER;
        const c = coordFor(t.exit_time, isBuy, t.exit_price ?? t.entry_price, true);
        if (c) {
          if (detailed) {
            const label = formatTradeExitLabel(t);
            const detail = label.slice("EXIT".length).trimStart();
            queuePill(c, label, color, isBuy, { action: "EXIT", detail });
          } else {
            queuePill(c, formatTradeExitLabel(t, { withPrice: false }), color, isBuy);
          }
        }
      }
    }
    const placements = pillPlacements(pending, { width: rect.width, height: rect.height, blocked: paneTitleZones });
    const drawnAggregates = new Set<number>();
    // Leader lines sit behind pills and visually tie each execution label to
    // its candle high/low anchor (only detailed per-trade labels use them).
    if (detailed) {
      pending.forEach((p, i) => {
        const pl = placements[i];
        if (!pl || pl.aggregate) return;
        const cx = (pl.rect.x1 + pl.rect.x2) / 2;
        const sy = pl.above ? pl.rect.y2 : pl.rect.y1;
        ctx.strokeStyle = withAlpha(p.color, 0.7);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx, sy);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        // Small anchor dot on the execution bar (replaces the engine marker).
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
        ctx.fill();
      });
    }
    pending.forEach((p, i) => {
      const pl = placements[i];
      if (!pl) return;
      if (pl.aggregate) {
        // Iter3: overflow pills are replaced by ONE aggregate pill at the
        // shared placement rect; dominant color = mode of member colors.
        if (drawnAggregates.has(pl.aggregate.id)) return;
        drawnAggregates.add(pl.aggregate.id);
        const memberColors = pending
          .filter((_, j) => placements[j]?.aggregate?.id === pl.aggregate!.id)
          .map((m) => m.color);
        const counts = new Map<string, number>();
        for (const c of memberColors) counts.set(c, (counts.get(c) ?? 0) + 1);
        const dominant = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? p.color;
        drawPillRect(
          pl.rect.x1, pl.rect.y1,
          pl.rect.x2 - pl.rect.x1, pl.rect.y2 - pl.rect.y1,
          pl.aggregate.label, dominant, pl.compact ? 3 : 6,
        );
        return;
      }
      if (p.execution) {
        drawExecutionPill(
          pl.rect.x1, pl.rect.y1,
          pl.rect.x2 - pl.rect.x1, pl.rect.y2 - pl.rect.y1,
          p.execution.action, p.execution.detail, p.color, pl.compact ? 3 : 6,
        );
        return;
      }
      drawPill(p.x, p.y, p.label, p.color, pl.above, pl.lane, pl.compact, pl.dx);
    });
  };

  // Redraw the overlay whenever inputs change. Everything drawEntryLabels
  // reads is tracked here, so this fires on trade/area/level/label changes.
  createEffect(() => {
    if (!ready()) return;
    drawEntryLabels();
  });

  // Pan/zoom/resize redraws are coalesced into a single pending frame:
  // without this every event queued its own RAF, each retaining the
  // previous `drawEntryLabels` closure (and its candle arrays) until the
  // frame fired — and a frame pending across cleanup drew on a dead canvas.
  createEffect(() => {
    if (!ready()) return;
    const currentChart = chart;
    if (!currentChart) return;
    const onRedraw = () => {
      if (disposed) return;
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        drawEntryLabels();
      });
    };
    currentChart.timeScale().subscribeVisibleLogicalRangeChange(onRedraw);
    const parent = overlayRef?.parentElement;
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onRedraw) : null;
    if (parent && ro) ro.observe(parent);
    window.addEventListener("resize", onRedraw);
    onCleanup(() => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      // The chart-creation effect's cleanup runs first and has already called
      // `chart.remove()`. Unsubscribing from a removed chart throws, and a
      // throw here would skip the ResizeObserver/ window-listener teardown —
      // leaving both (and this closure's candle arrays) alive forever.
      if (chart === currentChart) {
        try {
          currentChart.timeScale().unsubscribeVisibleLogicalRangeChange(onRedraw);
        } catch {
          /* chart already disposed */
        }
      }
      ro?.disconnect();
      window.removeEventListener("resize", onRedraw);
    });
  });

  // Fit once on mount / symbol change — after `ready`, so the data effect
  // (declared earlier, also ready-gated) has pushed the series first.
  // Fitting an empty series silently no-ops in the engine and the
  // lastFitTime guard then blocks any later fit, leaving the default
  // 5px bar spacing anchored at the right edge (a sliver of candles).
  createEffect(() => {
    if (!ready()) return;
    const candles = props.candles;
    const t = candles.length ? candles[0]?.time : undefined;
    if (t === undefined || t === lastFitTime || disposed) return;
    lastFitTime = t;
    if (createdWidth < 100) {
      // Born 1×1: fitContent at that width locks in minimum spacing.
      // The size observer re-runs the fit at the first real size.
      pendingFit = true;
      return;
    }
    runFitContent();
  });

  return (
    <div
      className="flex flex-col h-full min-w-0 relative"
      style={{ width: "100%", flex: 1, "min-height": "0", position: "relative" }}
    >
      <div ref={(el) => (containerRef = el)} className="w-full flex-1 min-h-0 relative" data-testid="tradingview-chart" role="img" aria-label={props.chartLabel ?? "Price chart"} style={{ width: "100%", flex: 1, "min-height": "0", position: "relative", ...(props.height != null ? { height: `${props.height}px` } : {}) }} />
      <canvas ref={(el) => (overlayRef = el)} aria-hidden="true" data-testid="tradingview-overlay" style={{ position: "absolute", inset: "0", "pointer-events": "none", "z-index": 3 }} />
    </div>
  );
}

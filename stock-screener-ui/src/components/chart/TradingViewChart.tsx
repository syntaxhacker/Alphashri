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
  type MouseEventHandler,
} from "lightweight-charts";
import { typeSize, typeStyle } from "@/ui";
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
import { isTickLabelAtPaneEdge, tvTimeFormatter } from "@/utils/tvTimeFormat";
import { formatISTTick } from "@/utils/istChartTime";
import { toEpochSeconds } from "@/utils/chart/time";
import {
  entrySideColor,
  exitReasonColor,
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
    /** Hover text shown when the crosshair is near this line (pattern details). */
    tooltip?: string;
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
  /** Draw the volume histogram strip and its pane title (default true). Set
   *  false where volume is not part of the story (e.g. the backtest chart). */
  showVolume?: boolean;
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
  /** Accessible name for the chart host: role="img" + aria-label. */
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

/** Clamp a pill's origin so its rect stays inside the overlay canvas. */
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
  /** Reserved rects pills must not cover (pane-title zones). */
  blocked?: { x1: number; y1: number; x2: number; y2: number }[];
}

/** Pill geometry (px) shared by placement and painting. */
export const PILL_H = 18;
export const PILL_COMPACT_H = 14;
/** Right price-axis gutter pills must never paint over. */
export const PILL_AXIS_ZONE_W = 64;
/** Left gutter zone width: rects starting left of plotLeft + this are zone rects. */
export const PILL_GUTTER_ZONE_W = 96;
/** Max individual pills per placed side whose rect lands in the gutter zone. */
export const PILL_GUTTER_ZONE_BUDGET = 3;

/** Vertical hit band (px) around a labelled overlay line for hover details. */
export const PATTERN_TOOLTIP_HIT_PX = 14;

/** Nearest labelled EMA/pattern line under the crosshair, if any. */
export function findHoveredPatternTooltip(
  lines: NonNullable<TradingViewChartProps["emaData"]>,
  series: ISeriesApi<"Line">[],
  seriesData: Map<unknown, unknown>,
  point: { x: number; y: number },
  hitPx = PATTERN_TOOLTIP_HIT_PX,
): { tooltip: string; color: string; x: number; y: number } | null {
  let best: { tooltip: string; color: string; x: number; y: number } | null = null;
  let bestDist = hitPx;
  for (let i = 0; i < series.length; i++) {
    const line = lines[i];
    const s = series[i];
    if (!line?.tooltip || !s) continue;
    const raw = seriesData.get(s as unknown) as { value?: number } | undefined;
    if (raw == null || typeof raw.value !== "number" || !Number.isFinite(raw.value)) continue;
    const y = s.priceToCoordinate(raw.value);
    if (y == null || !Number.isFinite(y)) continue;
    const dist = Math.abs(y - point.y);
    if (dist <= bestDist) {
      bestDist = dist;
      best = { tooltip: line.tooltip, color: line.color, x: point.x, y };
    }
  }
  return best;
}

/** Monospace stack shared by every canvas label. */
const CANVAS_MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
/** Chrome fill behind pane titles, edge badges and pill labels. */
const CANVAS_CHROME_BG = palette.CHART_OVERLAY;

const canvasFont = (weight: number) => `${weight} ${typeSize("micro")}px ${CANVAS_MONO}`;

const PILL_RADIUS = 4;

/** Bar-spacing floor (px). The engine's optimalCandlestickWidth is already
 *  3px for spacing in [2.5, 4], so 3 keeps candle bodies ≥3px at every zoom
 *  level (and caps how many bars fit in view) without touching pan/zoom. */
export const MIN_BAR_SPACING_PX = 3;

/** Down-candle body: the deepest scale blue that clears the 3:1 non-text
 *  floor on CHART_BG (SCALE_BLUE[6] measures 2.95:1; SCALE_BLUE[5] is 3.91:1). */
const CANDLE_DOWN_BODY = palette.SCALE_BLUE[5] ?? palette.NEGATIVE;
/** Down-candle border/wick: one step lighter for edge definition (SCALE_BLUE[4],
 *  5.10:1 on CHART_BG). */
const CANDLE_DOWN_EDGE = palette.SCALE_BLUE[4] ?? palette.NEGATIVE;

/**
 * Non-candle red/green ink policy (after the blue/white candle unification).
 *
 * Candles are white/blue now, but these marks still carry a sign, so red/green
 * stays: RSI 70/30 are overbought/oversold thresholds, SL/TP are risk levels,
 * and TP/SL exit markers are outcomes. They all paint the ONE vivid pair that
 * `palette.RSI_OVERBOUGHT`/`RSI_OVERSOLD` and `palette.TV_EXIT_LOSS`/`TV_EXIT_PROFIT`
 * resolve to (the same red/green anchors in palette.ts), so the chart never
 * shows two different reds for "stop":
 *   - RSI guides      → RSI_OVERBOUGHT / RSI_OVERSOLD (both themes; the NT
 *                       branch used to swap in these same hues while classic
 *                       used NEGATIVE/POSITIVE - two families, one meaning)
 *   - live SL/TP      → TV_EXIT_SL / TV_EXIT_TP
 *   - TP/SL exit mark → TV_EXIT_SL / TV_EXIT_TP
 * Each is text-labelled - RSI pane title, "SL/TP <price>" price-line titles,
 * exit-reason marker text - so colour never carries the meaning alone.
 * Compact markers hide their text on purpose; the external
 * `buildTradeLegend()` in BacktestChartTabs names those.
 */
const RSI_OVERBOUGHT_LEVEL = 70;
const RSI_OVERSOLD_LEVEL = 30;

/** Trace the rounded-rect path shared by every overlay pill. */
function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r = PILL_RADIUS,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export interface PillPlacement {
  lane: number;
  above: boolean;
  compact: boolean;
  /** Fan-out + gutter-cascade x offset (0 when undisplaced) — plumbed to
   *  drawPill so the painted rect equals this placement rect. */
  dx: number;
  rect: { x1: number; y1: number; x2: number; y2: number };
  /** Set on pills replaced by ONE aggregate pill (overflow beyond capacity
   *  after fan-out + flip). All pills sharing an aggregate id share the
   *  aggregate's rect; the draw loop renders it once with this label. */
  aggregate?: { id: number; label: string; count: number };
}

/** Aggregate pill width estimate for "+N" (12px mono ≈7.2px/char + padding). */
export function aggregatePillWidth(count: number, compact: boolean): number {
  const label = `+${count}`;
  return Math.ceil(label.length * 7.2) + (compact ? 6 : 12);
}

/**
 * Pill placement: pills are sorted by x first; a pill whose rect collides with
 * an already-placed pill or a blocked zone (pane titles, price-axis gutter)
 * shifts one pill-height (plus gap) further from its anchor. With bounds,
 * collision tests use the clamped rect that drawPill will actually paint.
 * When no lane fits on the preferred side, placement flips to the opposite
 * side. Dense same-side clusters (>6 chain-overlapping pills anchored in the
 * top/bottom plot region) use the compact tier (height 14, narrower padding;
 * font stays at the 12px floor). Without bounds: lane-only behaviour, cap 5.
 * Gutter zone: rects starting left of plotLeft+96 carry a per-side budget of 3
 * individuals (cascade +14px × zone index); gutter pills beyond budget
 * aggregate into one "+N" pill per input side. Residual: a cluster denser than
 * both sides' plot height falls back to the preferred side's last lane
 * (clamped on-canvas, may overlap).
 */
export function pillPlacements(pills: PillPlacementInput[], bounds?: PillBounds): PillPlacement[] {
  // Lane step = pill height + 4px gap: at 2px the stroked pill borders
  // visually merged in dense gutter stacks even though rects were disjoint.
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
      // Keep rects left of the price-axis gutter (clamp x), then canvas-clamp
      // y (and x for over-wide pills).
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
    // Capacity order: preferred side → fan-out on preferred side → flipped
    // side → fan-out flipped. Fan-out preserves labels (8px steps, rightward
    // first) before any aggregation.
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
        // True overflow: collected per side for aggregation in pass 2 (never
        // forced onto a colliding lane).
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
      // Scan the full plot height at the cluster x (then fan-out offsets) for
      // any free slot before giving up: one aggregate pill fits almost
      // anywhere even when anchor lanes are saturated.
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
      // Last resort: full-grid scan (any x, any y) so the aggregate pill never
      // lands on a pane title or another pill while any free slot exists
      // anywhere in the plot.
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

/** Approximate height of one price-axis tick label (default 12px font). */
export const AXIS_TICK_LABEL_HEIGHT_PX = 12;

/**
 * Whether a tick label and the last-value tag visually touch.
 *
 * `lastValueTagTickOverlap` treats the tag as a full-height box compared to a
 * centre distance (conservative); this one uses both half-heights, which is
 * the actual painted overlap of two centred labels.
 */
export function axisTickOverlapsLastValueTag(
  last: number,
  tick: number,
  pxPerPoint: number,
  tagHeightPx = LAST_VALUE_TAG_HEIGHT_PX,
  tickHeightPx = AXIS_TICK_LABEL_HEIGHT_PX,
): boolean {
  if (!Number.isFinite(last) || !Number.isFinite(tick) || !(pxPerPoint > 0)) return false;
  const halfHeights = (tagHeightPx + tickHeightPx) / 2;
  return halfHeights - Math.abs(last - tick) * pxPerPoint > 0;
}

/**
 * Tick span (price units) the engine draws on a price axis of `heightPx`
 * showing [low, high].
 *
 * Mirrors lightweight-charts' PriceTickMarkBuilder (base 100 for our custom
 * formatter, 12px font, tickMarkDensity 2.5 by default) so collision decisions
 * target the ticks actually painted instead of a guess.
 */
export function priceAxisTickSpan(
  high: number,
  low: number,
  heightPx: number,
  fontSize = 12,
  tickMarkDensity = 2.5,
): number {
  const range = high - low;
  if (!(range > 0) || !(heightPx > 0)) return 0;
  const maxTickSpan = (range * Math.ceil(fontSize * tickMarkDensity)) / heightPx;
  const spans = ([
    [2, 2.5, 2],
    [2, 2, 2.5],
    [2.5, 2, 2],
  ] as const).map((dividers) => tickSpanForDividers(range, maxTickSpan, dividers));
  return Math.min(...spans);
}

/** Port of the engine's PriceTickSpanCalculator for base-100 price formats. */
function tickSpanForDividers(range: number, maxTickSpan: number, dividers: readonly number[]): number {
  const eps = 1e-14;
  const minMovement = 1 / 100; // base 100: minMove 0.01
  let span = Math.pow(10, Math.max(0, Math.ceil(Math.log10(range))));
  let index = 0;
  let divider = dividers[0];
  for (;;) {
    const canDivide =
      span >= minMovement - eps &&
      span > minMovement + eps &&
      span >= maxTickSpan * divider - eps &&
      span >= 1 - eps;
    if (!canDivide) break;
    span /= divider;
    divider = dividers[++index % dividers.length];
  }
  if (span <= minMovement + eps) span = minMovement;
  span = Math.max(1, span);
  if (Math.abs(span - 1) < eps) {
    const fractional = [2, 2.5, 2] as const;
    let i = 0;
    let c: number = fractional[0];
    while (span >= maxTickSpan * c - eps && span > minMovement + eps) {
      span /= c;
      c = fractional[++i % fractional.length];
    }
  }
  return span;
}

/** Price-axis tick values for [low, high] at `span`, descending like the engine. */
export function priceAxisTicks(low: number, high: number, span: number): number[] {
  if (!(span > 0) || !(high > low)) return [];
  const mod = ((high % span) + span) % span;
  const ticks: number[] = [];
  for (let value = high - mod; value > low; value -= span) ticks.push(value);
  return ticks;
}

/** True when `price` sits on the `span` grid the price-axis ticks use. */
export function isAxisTickPrice(price: number, span: number): boolean {
  if (!Number.isFinite(price) || !(span > 0)) return false;
  const steps = price / span;
  const tolerance = Math.max(1e-6, Math.abs(steps) * 1e-9);
  return Math.abs(steps - Math.round(steps)) <= tolerance;
}

/** State the collision-aware price formatter consults per label. */
export interface TickLabelSuppression {
  span: number;
  last: number;
  pxPerPoint: number;
  tagHeight?: number;
}

/**
 * Suppression state for a last-value tag at `last`: null when the nearest
 * axis tick clears it, otherwise the grid/scale needed to blank that tick.
 */
export function tickLabelSuppressionForLastValue(
  last: number,
  low: number,
  high: number,
  heightPx: number,
  fontSize = 12,
  tickMarkDensity = 2.5,
): TickLabelSuppression | null {
  if (!Number.isFinite(last) || !(high > low) || !(heightPx > 0)) return null;
  const span = priceAxisTickSpan(high, low, heightPx, fontSize, tickMarkDensity);
  if (!(span > 0)) return null;
  const pxPerPoint = heightPx / (high - low);
  const nearest = Math.round(last / span) * span;
  // The tag's own grid value is never blanked: its text already equals the tick.
  if (Math.abs(nearest - last) <= Math.max(1e-9, span * 1e-6)) return null;
  if (!axisTickOverlapsLastValueTag(last, nearest, pxPerPoint)) return null;
  return { span, last, pxPerPoint };
}

/** True when the axis label for `price` must yield to the last-value tag. */
export function shouldSuppressTickLabel(
  price: number,
  suppression: TickLabelSuppression | null | undefined,
): boolean {
  if (!suppression) return false;
  if (!isAxisTickPrice(price, suppression.span)) return false;
  if (Math.abs(price - suppression.last) <= Math.max(1e-9, suppression.span * 1e-6)) {
    return false;
  }
  return axisTickOverlapsLastValueTag(
    suppression.last,
    price,
    suppression.pxPerPoint,
    suppression.tagHeight ?? LAST_VALUE_TAG_HEIGHT_PX,
  );
}

/**
 * Price-axis label formatter (₹ = INR).
 *
 * The chart is used by Indian-market views (patterns, paper, backtest), so the
 * axis, crosshair and last-value tag all carry the rupee unit. The value is
 * always numeric here; a string that already starts with the symbol is passed
 * through unchanged so a pre-formatted label can never become `₹₹`.
 */
const INR_PRICE_FORMAT = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatInrPrice(value: number | string): string {
  const text =
    typeof value === "number"
      ? Number.isFinite(value)
        ? INR_PRICE_FORMAT.format(value)
        : ""
      : value.trim();
  if (text === "") return "";
  return text.startsWith("₹") ? text : `₹${text}`;
}

/** Price format shared by both candle styles (axis, crosshair, last value). */
const CHART_PRICE_FORMAT = {
  type: "custom" as const,
  formatter: formatInrPrice,
  minMove: 0.01,
};

/** Compact volume for the crosshair readout (1.2K / 3.4M / 1.1B). */
export function formatCompactVolume(value: number): string {
  if (!Number.isFinite(value)) return "";
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return `${Math.round(value)}`;
}

export interface OhlcReadout {
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

/** Open-to-close move in percent; null when open cannot serve as a base. */
export function ohlcChangePct(open: number, close: number): number | null {
  if (!Number.isFinite(open) || !Number.isFinite(close) || open <= 0) return null;
  return ((close - open) / open) * 100;
}

/** One-line OHLC legend: O/H/L/C, change %, volume when present. */
export function formatOhlcReadout(bar: OhlcReadout): string {
  const parts = [
    `O ${formatInrPrice(bar.open)}`,
    `H ${formatInrPrice(bar.high)}`,
    `L ${formatInrPrice(bar.low)}`,
    `C ${formatInrPrice(bar.close)}`,
  ];
  const pct = ohlcChangePct(bar.open, bar.close);
  if (pct != null) parts.push(`${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`);
  if (bar.volume != null && Number.isFinite(bar.volume)) {
    parts.push(`V ${formatCompactVolume(bar.volume)}`);
  }
  return parts.join("  ");
}

const DAY_SECONDS = 86_400;

/** Median gap (seconds) between consecutive bar timestamps; 0 for < 2 bars. */
export function medianBarIntervalSeconds(times: number[]): number {
  const sorted = times.filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
  if (sorted.length < 2) return 0;
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i] - sorted[i - 1];
    if (gap > 0) gaps.push(gap);
  }
  if (gaps.length === 0) return 0;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

/**
 * The single granularity an axis uses at the current zoom.
 *
 * lightweight-charts weights each tick independently (year/month/day/time), so
 * one axis could show `Dec`, `04` and `11:30` side by side. Picking one family
 * from the visible span (and the bar interval, which tells intraday from daily)
 * and mapping every tick through it keeps an axis internally consistent.
 */
export type TvAxisTickGranularity = "time" | "dayTime" | "day" | "dayYear";

export function axisTickGranularity(
  spanSeconds: number,
  barIntervalSeconds: number,
): TvAxisTickGranularity {
  const intraday = barIntervalSeconds > 0 && barIntervalSeconds < DAY_SECONDS;
  if (intraday) {
    return spanSeconds > 0 && spanSeconds <= DAY_SECONDS * 1.5 ? "time" : "dayTime";
  }
  return spanSeconds > DAY_SECONDS * 330 ? "dayYear" : "day";
}

/** Render a tick in the axis' chosen granularity (IST wall time). */
export function formatAxisTick(time: Time, granularity: TvAxisTickGranularity): string {
  if (typeof time !== "number") return "";
  const day = formatISTTick(time, "day");
  const month = formatISTTick(time, "month");
  switch (granularity) {
    case "time":
      return formatISTTick(time, "time");
    case "dayTime":
      return `${day} ${month} ${formatISTTick(time, "time")}`;
    case "dayYear":
      return `${day} ${month} ${formatISTTick(time, "year")}`;
    case "day":
    default:
      return `${day} ${month}`;
  }
}

/** Sorted epoch-second bar times (invalid timestamps dropped). */
function candleBarTimes(candles: ReplayCandle[]): number[] {
  return candles
    .map((c) => toEpochSeconds(c.time))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
}

/**
 * Floor `sec` to the bar it belongs to, or null when it falls outside the
 * chart window. Daily bars get a one-day right edge: they are stamped at
 * 00:00 while fills carry session times (15:30 is still the last bar), so a
 * strict last-timestamp bound would drop the final day's trades. Intraday
 * bars keep a strict right edge.
 */
function snapBarTime(barTimes: number[], sec: number, barInterval: number): number | null {
  if (!Number.isFinite(sec) || barTimes.length === 0) return null;
  const first = barTimes[0];
  const last = barTimes[barTimes.length - 1];
  const daily = barInterval === 0 || barInterval >= DAY_SECONDS;
  const right = daily ? last + DAY_SECONDS : last;
  if (sec < first || (daily ? sec >= right : sec > last)) return null;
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
  return ans >= 0 ? barTimes[ans] : null;
}

/** Normalise a lightweight-charts time (BusinessDay | UTCTimestamp | string) to epoch seconds. */
function timeToEpochSeconds(time: Time | undefined): number | null {
  if (time == null) return null;
  if (typeof time === "number") return time;
  if (typeof time === "string") {
    const sec = toEpochSeconds(time);
    return Number.isFinite(sec) ? sec : null;
  }
  const sec = toEpochSeconds(
    `${time.year}-${String(time.month).padStart(2, "0")}-${String(time.day).padStart(2, "0")}`,
  );
  return Number.isFinite(sec) ? sec : null;
}

/**
 * One marker per coincident spot (same bar, shape and side): duplicates were
 * painted on top of each other, hiding every label but the last. Distinct
 * labels are merged ("TP/SL") instead of dropped.
 */
function dedupeMarkers<T extends { time: number; shape: string; position?: string; text?: string }>(
  list: T[],
): T[] {
  const byKey = new Map<string, T>();
  for (const marker of list) {
    const key = `${marker.time}|${marker.shape}|${marker.position ?? ""}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, marker);
      continue;
    }
    const labels = [...new Set(`${prev.text ?? ""}/${marker.text ?? ""}`.split("/").filter(Boolean))];
    byKey.set(key, { ...prev, text: labels.join("/") });
  }
  return [...byKey.values()];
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
  const showVolume = () => props.showVolume ?? true;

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
  /** OHLC crosshair legend host + its directly-updated text slot. */
  let legendRef: HTMLDivElement | undefined;
  let legendReadoutRef: HTMLSpanElement | undefined;
  /** Pattern-line hover tooltip host (direct textContent updates on crosshair). */
  let patternTooltipRef: HTMLDivElement | undefined;
  /** Axis tick currently yielding to the last-value tag (null = none). */
  let tickSuppression: TickLabelSuppression | null = null;
  /** Signature of the applied suppression; identical state is inert. */
  let tickSuppressionSig: string | null = null;
  // Set first in the creation cleanup (reset on recreate) so queued observer,
  // resize/range and imperative-handle calls never reach a removed chart.
  let disposed = false;
  let lastFitTime: string | undefined;
  /** Width measured at creation; <100 means the chart was born 1×1 (hidden/tiny host). */
  let createdWidth = 0;
  /** Fit deferred because the chart was created tiny; the size observer runs it at real size. */
  let pendingFit = false;
  const [ready, setReady] = createSignal(false);

  /** Price formatter that blanks an axis tick hidden under the last-value tag.
   *  Reads mutable state so the engine's cached labels can be refreshed with a
   *  single applyOptions when the colliding tick changes. */
  const tickAwarePriceFormatter = (price: number) =>
    shouldSuppressTickLabel(price, tickSuppression) ? "" : formatInrPrice(price);
  const tickAwarePriceFormat = {
    ...CHART_PRICE_FORMAT,
    formatter: tickAwarePriceFormatter,
  };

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

  /** Median bar spacing of the current data set: intraday vs daily axis. */
  const barIntervalSeconds = createMemo(() =>
    medianBarIntervalSeconds(props.candles.map((c) => toEpochSeconds(c.time))),
  );

  // Chart (re)creation: only on theme/chartType/showVolume. Declared first so
  // every dependent effect runs after the series refs are populated.
  createEffect(() => {
    const nt = theme() === "nt";
    const withVolume = showVolume();
    const c = {
      bg: nt ? palette.NT_BG : palette.BG,
      grid: nt ? palette.NT_GRID : palette.BORDER,
      text: nt ? palette.TV_SERIES_TEXT : palette.TEXT,
      bull: palette.MARKER_BORDER,
      bear: CANDLE_DOWN_BODY,
      bearEdge: CANDLE_DOWN_EDGE,
      volMuted: withAlpha(palette.TEXT_MUTED, 0.3),
      // Volume follows the candle family: white up, steel blue down.
      volUp: withAlpha(palette.MARKER_BORDER, 0.9),
      volDown: withAlpha(CANDLE_DOWN_BODY, 0.9),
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
    // One granularity for the whole axis: the family is derived from the
    // visible span + bar interval, then every tick type maps through it (no
    // more `Dec` / `04` / `11:30` mixed on one axis). `chart` is assigned
    // right after createChart, before the first tick render.
    const tickFormatter = (time: Time): string => {
      let span = 0;
      const ts = chart?.timeScale();
      if (ts && typeof (ts as any).getVisibleRange === "function") {
        try {
          const range = (ts as any).getVisibleRange();
          if (typeof range?.from === "number" && typeof range?.to === "number") {
            span = range.to - range.from;
          }
        } catch {
          span = 0;
        }
      }
      const label = formatAxisTick(time, axisTickGranularity(span, barIntervalSeconds()));
      if (
        label &&
        ts &&
        typeof (ts as any).timeToCoordinate === "function" &&
        typeof (ts as any).width === "function"
      ) {
        try {
          const x = (ts as any).timeToCoordinate(time);
          if (isTickLabelAtPaneEdge(label, { x, paneWidth: (ts as any).width() })) return "";
        } catch {
          /* keep the label when the engine cannot resolve coordinates */
        }
      }
      return label;
    };
    const created = createChart(el, {
      layout: { background: { type: ColorType.Solid, color: c.bg }, textColor: c.text },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      width: initialSize?.width ?? 1,
      height: fixedHeight ?? initialSize?.height ?? 1,
      timeScale: { borderColor: c.grid, timeVisible: true, secondsVisible: false, rightOffset: untrack(() => props.rightOffsetBars ?? 0), barSpacing: 5, minBarSpacing: MIN_BAR_SPACING_PX, tickMarkFormatter: tickFormatter },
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
          priceFormat: tickAwarePriceFormat,
        })
      : created.addSeries(CandlestickSeries, {
          upColor: c.bull,
          downColor: c.bear,
          borderColor: c.bearEdge,
          borderUpColor: c.bull,
          borderDownColor: c.bearEdge,
          wickUpColor: c.bull,
          wickDownColor: c.bearEdge,
          borderVisible: !nt,
          wickVisible: true,
          priceLineVisible: hideLastLine ? false : tagPref.priceLineVisible,
          lastValueVisible: hideLastLine ? false : tagPref.lastValueVisible,
          priceFormat: tickAwarePriceFormat,
        });
    candleSeries = createdCandle as unknown as ISeriesApi<"Candlestick">;

    const createdVolume = withVolume
      ? created.addSeries(HistogramSeries, {
          color: c.volMuted,
          priceScaleId: "",
          priceFormat: { type: "volume" },
          // No last-value tag: its "10.63K" label collided with the price-axis
          // tags at the right edge; the Volume pane title names the strip.
          lastValueVisible: false,
        })
      : null;
    volumeSeries = createdVolume as any;
    if (createdVolume) {
      (createdVolume as any).priceScale().applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
    }

    const createdMarkers = createSeriesMarkers(createdCandle, []);
    markers = createdMarkers as unknown as { setMarkers: (m: unknown[]) => void };

    // Markers are engine-painted, not DOM nodes, so clicks are resolved by
    // bar: clicking a bar that carries a trade's entry/exit calls back with
    // that trade's stable id.
    const handleTradeClick = (param: { time?: Time }) => {
      const onClick = props.onTradeClick;
      if (!onClick) return;
      const clicked = timeToEpochSeconds(param?.time);
      if (clicked == null) return;
      const barTimes = candleBarTimes(props.candles);
      const barInterval = medianBarIntervalSeconds(barTimes);
      const bar = snapBarTime(barTimes, clicked, barInterval);
      if (bar == null) return;
      const visible = filterVisibleTrades(
        props.trades ?? EMPTY_TRADES,
        props.highlightedTradeId ?? null,
        props.showAllTrades,
      );
      const hit = visible.find((t) => {
        const entry = t.entry_time ? snapBarTime(barTimes, toEpochSeconds(t.entry_time), barInterval) : null;
        const exit = t.exit_time ? snapBarTime(barTimes, toEpochSeconds(t.exit_time), barInterval) : null;
        return entry === bar || exit === bar;
      });
      if (hit) onClick(hit.id);
    };
    created.subscribeClick(handleTradeClick);

    // Crosshair OHLC legend: direct textContent updates (no Solid re-render)
    // on every move, hidden as soon as the crosshair leaves the data.
    const handleCrosshairMove: MouseEventHandler<Time> = (param) => {
      const tooltipEl = patternTooltipRef;
      const point = param.point;
      if (tooltipEl) {
        const hit =
          tooltipEl && point && param.time != null
            ? findHoveredPatternTooltip(
                emaData(),
                emaSeries,
                param.seriesData as Map<unknown, unknown>,
                point,
              )
            : null;
        if (hit) {
          tooltipEl.textContent = hit.tooltip;
          const maxLeft = Math.max(4, (containerRef?.clientWidth ?? 800) - 260);
          tooltipEl.style.left = `${Math.max(4, Math.min(hit.x + 12, maxLeft))}px`;
          tooltipEl.style.top = `${Math.max(4, hit.y - 26)}px`;
          tooltipEl.style.borderColor = hit.color;
          tooltipEl.hidden = false;
        } else {
          tooltipEl.hidden = true;
        }
      }
      const legend = legendRef;
      const readout = legendReadoutRef;
      if (!legend || !readout) return;
      const series = candleSeries;
      const raw = series ? param.seriesData.get(series as any) : undefined;
      const bar = raw as
        | { open?: number; high?: number; low?: number; close?: number; value?: number }
        | undefined;
      const hasOhlc =
        bar != null &&
        typeof bar.open === "number" &&
        typeof bar.high === "number" &&
        typeof bar.low === "number" &&
        typeof bar.close === "number";
      if (param.time == null || bar == null || (!hasOhlc && typeof bar.value !== "number")) {
        legend.hidden = true;
        readout.textContent = "";
        return;
      }
      if (hasOhlc) {
        const volRaw = volumeSeries ? param.seriesData.get(volumeSeries as any) : undefined;
        const volume =
          volRaw && typeof (volRaw as unknown as { value?: number }).value === "number"
            ? (volRaw as unknown as { value: number }).value
            : undefined;
        readout.textContent = formatOhlcReadout({
          open: bar.open as number,
          high: bar.high as number,
          low: bar.low as number,
          close: bar.close as number,
          volume,
        });
      } else {
        readout.textContent = `C ${formatInrPrice(bar.value as number)}`;
      }
      legend.hidden = false;
    };
    if (typeof (created as any).subscribeCrosshairMove === "function") {
      created.subscribeCrosshairMove(handleCrosshairMove);
    }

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
        created.unsubscribeClick(handleTradeClick);
      } catch {
        /* chart already disposed */
      }
      try {
        created.unsubscribeCrosshairMove(handleCrosshairMove);
      } catch {
        /* chart already disposed */
      }
      if (legendRef) {
        legendRef.hidden = true;
        if (legendReadoutRef) legendReadoutRef.textContent = "";
      }
      if (patternTooltipRef) {
        patternTooltipRef.hidden = true;
        patternTooltipRef.textContent = "";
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
        }),
      );
    };
    // Same RSI pair in both themes (see the red/green ink policy above).
    addGuide(RSI_OVERBOUGHT_LEVEL, palette.RSI_OVERBOUGHT);
    addGuide(RSI_OVERSOLD_LEVEL, palette.RSI_OVERSOLD);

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
    if (!candleSeries) return;
    const candles = props.candles;
    const sig = `${theme()}|${chartType()}|${candleSignature(candles)}`;
    if (dataSig === sig) return;
    dataSig = sig;
    if (candles.length === 0) {
      candleSeries.setData([]);
      volumeSeries?.setData([]);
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
    // No volume series at all when showVolume=false (nothing to feed).
    if (volumeSeries) {
      const hasVolume = candles.some((c) => (c.volume ?? 0) > 0);
      volumeSeries.applyOptions({
        visible: hasVolume,
        lastValueVisible: false,
      });

      const volData: HistogramData[] = candles
        .map((c) => ({
          time: toEpochSeconds(c.time) as Time,
          value: c.volume,
          // Same blue/white family as the candles, kept translucent so the
          // histogram stays subordinate to the price pane.
          color: c.close >= c.open
            ? withAlpha(palette.MARKER_BORDER, 0.9)
            : withAlpha(CANDLE_DOWN_BODY, 0.9),
        }))
        .sort((a: any, b: any) => (a.time as number) - (b.time as number));
      volumeSeries.setData(volData as any);
    }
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
      // Keep the in-chart title, never the price-axis badge: the badge is
      // painted at the level's y and covers the round-number ticks there
      // (OR-H 4,588 over 4600.00). Callers put the level name and usually its
      // price in the title; far lines already relied on the left edge badge.
      add(ml.yAxis, ml.lineStyle.color, ml.lineStyle.width, toLineStyle(ml.lineStyle.type), near ? ml.label.formatter : "", false);
    });

    const livePosition = props.livePosition;
    if (livePosition) {
      add(livePosition.entry_price, palette.PRIMARY, 1, LineStyle.Solid, `Entry ${livePosition.entry_price}`);
      if (livePosition.stop_loss && livePosition.stop_loss > 0) {
        add(livePosition.stop_loss, palette.TV_EXIT_LOSS, 1, LineStyle.Dashed, `SL ${livePosition.stop_loss}`);
      }
      if (livePosition.take_profit && livePosition.take_profit > 0) {
        add(livePosition.take_profit, palette.TV_EXIT_PROFIT, 1, LineStyle.Dashed, `TP ${livePosition.take_profit}`);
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
            crosshairMarkerVisible: Boolean(ema.tooltip),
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
    // unchanged (floor search returns the same timestamp); fills outside the
    // window are skipped instead of pinned to the first/last bar.
    const barTimes = candleBarTimes(props.candles);
    const barInterval = medianBarIntervalSeconds(barTimes);
    const visibleTrades = filterVisibleTrades(trades(), props.highlightedTradeId ?? null, props.showAllTrades);
    // Detailed per-trade execution mode draws its own capsule + anchor dot on
    // the overlay canvas; hiding the engine shapes avoids them peeking out
    // from behind the capsules.
    const hideTradeShapes = executionLabels();
    const markerTrades = (hideTradeShapes ? [] : visibleTrades)
      .filter((t) => t.entry_time)
      .flatMap((t) => {
        const time = snapBarTime(barTimes, toEpochSeconds(t.entry_time), barInterval);
        if (time == null) return [];
        const isBuy = isBuyTradeSide(t.side);
        const isHighlighted = props.highlightedTradeId === t.id;
        return [{
          time,
          position: isBuy ? ("belowBar" as const) : ("aboveBar" as const),
          color: entrySideColor(t.side),
          shape: isBuy ? ("arrowUp" as const) : ("arrowDown" as const),
          text: hideMarkerText() ? "" : (isHighlighted ? `★ ${t.side} ${t.entry_price}` : `${t.side}`),
          size: isHighlighted ? 2 : compactMarkers() ? 1.35 : 1,
        }];
      });
    const exitMarkers = (hideTradeShapes ? [] : visibleTrades)
      .filter((t) => t.exit_time)
      .flatMap((t) => {
        const time = snapBarTime(barTimes, toEpochSeconds(t.exit_time!), barInterval);
        if (time == null) return [];
        const isHighlighted = props.highlightedTradeId === t.id;
        const isBuy = isBuyTradeSide(t.side);
        return [{
          time,
          position: (isBuy ? "aboveBar" : "belowBar") as "aboveBar" | "belowBar",
          color: exitReasonColor(t.exit_reason),
          shape: "circle" as const,
          text: hideMarkerText() ? "" : (isHighlighted ? `✕ ${t.exit_reason} ${t.exit_price}` : `${t.exit_reason}`),
          ...(compactMarkers() ? { size: isHighlighted ? 2 : 1.15 } : {}),
        }];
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
    const allMarkers = dedupeMarkers(
      [...markerTrades, ...exitMarkers, ...touchMarkerList].sort(
        (a, b) => (a.time as number) - (b.time as number),
      ),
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

  /**
   * Keep the price-axis tick under the last-value tag from peeking out.
   *
   * The engine paints ticks before the tag, so a near tick shows as a
   * half-covered label. We cannot hide an individual engine tick, but the
   * series' custom price formatter can return "" for exactly the grid label
   * the tag covers. Runs on every overlay redraw (data/pan/zoom/resize) and
   * re-applies the formatter only when the colliding tick changes.
   */
  const syncLastValueTickSuppression = (axisHeight: number) => {
    const series = candleSeries;
    const currentChart = chart;
    if (!series || !currentChart || disposed) return;
    // Multi-pane charts (RSI) share the overlay: the candle pane's own height,
    // not the whole stack, is what maps the price scale to pixels.
    let paneHeight = axisHeight;
    try {
      const panes = (currentChart as any).panes?.();
      const h = Array.isArray(panes) && panes[0]?.getHeight ? panes[0].getHeight() : NaN;
      if (Number.isFinite(h) && h > 0) paneHeight = h;
    } catch {
      /* keep the rect-derived height */
    }
    const candles = props.candles;
    const last = candles.length > 0 ? candles[candles.length - 1].close : NaN;
    const range = series.priceScale().getVisibleRange?.();
    const low = range ? Math.min(range.from, range.to) : NaN;
    const high = range ? Math.max(range.from, range.to) : NaN;
    const fontSize = (currentChart as any).options?.()?.layout?.fontSize ?? 12;
    const density = (series.priceScale() as any).options?.()?.tickMarkDensity ?? 2.5;
    const next = tickLabelSuppressionForLastValue(last, low, high, paneHeight, fontSize, density);
    const sig = next ? `${next.span}|${next.last}|${next.pxPerPoint.toFixed(4)}` : "none";
    if (sig === tickSuppressionSig) return;
    tickSuppressionSig = sig;
    tickSuppression = next;
    series.applyOptions({ priceFormat: tickAwarePriceFormat });
  };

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

    const tagTimeScale =
      typeof currentChart.timeScale === "function" ? currentChart.timeScale() : null;
    const tagTimeAxisHeight =
      tagTimeScale && typeof (tagTimeScale as any).height === "function"
        ? (tagTimeScale as any).height()
        : 0;
    syncLastValueTickSuppression(
      Math.max(0, rect.height - Math.max(0, tagTimeAxisHeight)),
    );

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
        ctx.font = canvasFont(700);
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        ctx.fillStyle = area.borderColor || palette.TV_SERIES_TEXT;
        ctx.fillText(area.label, 6, Math.max(8, top + Math.min(14, (bottom - top) / 2)));
      }
    }

    // In-pane titles: the Volume strip (bottom 15% of pane 0 via its
    // scaleMargins) and the RSI pane had no labels, so a first reader could
    // not name two of the three panes. Drawn on this overlay canvas at each
    // pane's top-left, following the edge-badge precedent below. Their rects
    // are reserved as blocked zones for pill placement so dense pill walls
    // can never paint over the titles.
    const paneTitleZones: { x1: number; y1: number; x2: number; y2: number }[] = [];
    {
      const hasVol = showVolume() && props.candles.some((cv) => (cv.volume ?? 0) > 0);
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
        ctx.font = canvasFont(600);
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        const drawPaneTitle = (label: string, y: number) => {
          const tw = ctx.measureText(label).width;
          ctx.fillStyle = CANVAS_CHROME_BG;
          ctx.fillRect(6, y - 7, tw + 10, 14);
          ctx.fillStyle = palette.TEXT_MUTED;
          ctx.fillText(label, 11, y + 0.5);
          paneTitleZones.push({ x1: 6, y1: y - 7, x2: 6 + tw + 10, y2: y + 7 });
        };
        if (hasVol) {
          drawPaneTitle("Volume", mainH * 0.85 + 9);
          // Conservative Volume-title zone (softened measured rect):
          // pills/fan-out/aggregates must never touch the title band at the
          // left edge in either RSI mode.
          paneTitleZones.push({ x1: 0, y1: mainH * 0.85 - 2, x2: 96, y2: mainH * 0.85 + 18 });
        }
        // Name both guide levels in the pane title: the axis labels carry the
        // numbers, the title carries what red 70 / green 30 mean.
        if (hasRsi) {
          drawPaneTitle(
            `RSI (${props.rsiData!.period}) · OB ${RSI_OVERBOUGHT_LEVEL} · OS ${RSI_OVERSOLD_LEVEL}`,
            mainH + 9,
          );
        }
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
      ctx.font = canvasFont(600);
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
          ctx.fillStyle = CANVAS_CHROME_BG;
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
    ctx.font = canvasFont(700);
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

    // Rounded pill with dark fill + colored border/text, drawn above/below a
    // price. `lane` shifts the pill one pill-height further from its anchor
    // when it would collide with a pill already placed nearer the anchor.
    const drawPill = (x: number, y: number, label: string, color: string, above: boolean, lane = 0, compact = false, dx = 0) => {
      const tw = ctx.measureText(label).width;
      // Compact tier: shorter/narrower pills (font stays at the 12px floor).
      const padX = compact ? 3 : 6;
      const h = compact ? PILL_COMPACT_H : PILL_H;
      const w = tw + padX * 2;
      // The painted rect must equal the placement rect: use the same
      // axis-safe x clamp as pillPlacements, or right-edge pills paint over
      // the price-axis labels despite placement avoiding the gutter.
      const axisSafeBx = Math.min(
        Math.max(x + dx - w / 2, 0),
        Math.max(0, rect.width - PILL_AXIS_ZONE_W - w),
      );
      const rawBy = above ? y - 14 - h - lane * (h + 4) : y + 14 + lane * (h + 4);
      // Clamp into the overlay so edge/lane-shifted pills stay visible instead
      // of drawing partly or fully off-canvas.
      const { bx, by } = clampPillOrigin(axisSafeBx, rawBy, w, h, rect.width, rect.height);
      drawPillRect(bx, by, w, h, label, color, padX);
    };

    // Draw a pill at an exact placement rect (aggregate pills): painted rect
    // equals placement rect by construction.
    const drawPillRect = (bx: number, by: number, w: number, h: number, label: string, color: string, padX: number) => {
      ctx.fillStyle = CANVAS_CHROME_BG;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      traceRoundedRect(ctx, bx, by, w, h);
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
      ctx.fillStyle = CANVAS_CHROME_BG;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      traceRoundedRect(ctx, bx, by, w, h);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.fillRect(bx + 2, by + 3, 2, h - 6);
      ctx.fillText(action, bx + padX, by + h / 2 + 0.5);
      const actionW = ctx.measureText(action).width;
      const spaceW = ctx.measureText(" ").width;
      ctx.fillStyle = palette.TV_SERIES_TEXT;
      ctx.fillText(detail, bx + padX + actionW + spaceW, by + h / 2 + 0.5);
    };

    // Collect first, then lane-assign by x: at 1600×1000 neighbouring trades'
    // pills overlapped and an SL pill sat partly under an EOD pill. Colliding
    // pills shift away from their anchor instead of drawing on top of each
    // other; every marker stays readable.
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
          const color = entrySideColor(t.side);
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
        const color = exitReasonColor(t.exit_reason);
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
        // Overflow pills are replaced by ONE aggregate pill at the shared
        // placement rect; dominant color = mode of member colors.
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
    // Key on the whole window, not just its first bar: a right-edge-only
    // change (more bars, same start) must still refit once.
    const t = candles.length
      ? `${candles[0]?.time}|${candles[candles.length - 1]?.time}`
      : undefined;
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
    <div className="flex flex-col h-full min-w-0 relative w-full flex-1 min-h-0">
      <div
        ref={(el) => (containerRef = el)}
        className="w-full flex-1 min-h-0 relative"
        data-testid="tradingview-chart"
        role="img"
        aria-label={props.chartLabel ?? "Price chart"}
        style={props.height != null ? { height: `${props.height}px` } : undefined}
      />
      <canvas
        ref={(el) => (overlayRef = el)}
        aria-hidden="true"
        data-testid="tradingview-overlay"
        className="absolute inset-0 pointer-events-none z-[3]"
      />
      <div
        ref={(el) => (legendRef = el)}
        data-testid="tradingview-ohlc-legend"
        aria-hidden="true"
        hidden
        className="absolute left-2 top-2 z-[4] pointer-events-none select-none whitespace-nowrap rounded-sm px-1.5 py-0.5 font-mono"
        style={{
          background: palette.CHART_OVERLAY,
          border: `1px solid ${palette.BORDER}`,
          color: palette.TEXT_MUTED,
          ...typeStyle("micro"),
        }}
      >
        <span data-testid="tradingview-direction-key">
          <span style={{ color: palette.MARKER_BORDER }}>▲ Up</span>
          <span style={{ color: palette.TEXT_MUTED }}> · </span>
          <span style={{ color: palette.SCALE_BLUE[4] ?? palette.TEXT }}>▼ Down</span>
        </span>
        <span
          ref={(el) => (legendReadoutRef = el)}
          data-testid="tradingview-ohlc-readout"
          className="ml-2"
          style={{ color: palette.TEXT }}
        />
      </div>
      <div
        ref={(el) => (patternTooltipRef = el)}
        data-testid="tradingview-pattern-tooltip"
        aria-hidden="true"
        hidden
        className="absolute z-[5] pointer-events-none select-none whitespace-nowrap rounded-sm px-1.5 py-0.5 font-mono"
        style={{
          background: palette.TOOLTIP_BG,
          border: `1px solid ${palette.BORDER_CONTROL}`,
          color: palette.TOOLTIP_TEXT,
          ...typeStyle("micro"),
        }}
      />
    </div>
  );
}

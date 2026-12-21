import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { Box, Text, ToolbarRow, typeSize } from "@/ui";
import {
  alpha,
  VIZ_BG,
  VIZ_DOWN,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_TEXT,
  VIZ_UP,
} from "@/ui/palette";
import { contrastRatio, pickTextColor } from "@/utils/contrast";
import { loadEcharts } from "@/utils/loadEcharts";
import { displaySymbol } from "@/config/tvSymbols";
import { hasLogo, logoUrl } from "@/config/logos";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import { VisEmpty, VisFrame, VisToolbar } from "./vis/VisFrame";
import { formatSignedPct, isFiniteNumber, robustScaleMax } from "./vis/visScale";

/**
 * Swing Desk "Extension × Strength": how far a name sits from its SMA20 (x, %)
 * against where its 1-month return ranks in the current rows (y, percentile).
 * Right-and-high is strong but extended (chase risk); right-and-low is strong
 * names pulled back toward trend support. Hue is trend alignment: above
 * SMA50 in VIZ_UP, below in VIZ_DOWN, unknown in VIZ_MUTED. Circles are sized
 * by √market cap and company logos ride an overlay series over them, exactly
 * as in RSI×ADX. Pure builders are exported so the maths is testable without
 * ECharts.
 */

export const SWING_EXTENSION_LIMIT = 15;
export const SWING_LABEL_LIMIT = 12;
export const SWING_LABEL_EXT_THRESHOLD = 10;
export const SWING_LABEL_PCT_HIGH = 90;
export const SWING_LABEL_PCT_LOW = 10;
export const SWING_FIXED_SIZE = 9;
export const SWING_POINT_MIN_SIZE = 7;
export const SWING_POINT_MAX_SIZE = 26;
/** Circles sit under the opaque logo overlay; a slight fade keeps both readable. */
export const SWING_CIRCLE_OPACITY = 0.85;
/**
 * Logo overlay rule, mirroring RSI×ADX: a second series draws a company logo
 * over the circle for every point among the SWING_LOGO_LIMIT largest caps
 * that has a valid logoid — density managed only by rank-tiered sizes
 * (1–40: 18px, 41–150: 14px, 151+: 11px; narrower tiers under 480px). Unlike
 * RSI×ADX the circle set is the full eligible universe (percentiles must span
 * it), so the cap gates logos only, never plotted points.
 */
export const SWING_LOGO_LIMIT = 300;
export const SWING_LOGO_LARGE_LIMIT = 40;
export const SWING_LOGO_MID_LIMIT = 150;
export const SWING_LOGO_SIZE_LARGE = 18;
export const SWING_LOGO_SIZE_SMALL = 14;
export const SWING_LOGO_SIZE_MIN = 11;
export const SWING_LOGO_SIZE_LARGE_NARROW = 14;
export const SWING_LOGO_SIZE_SMALL_NARROW = 10;
export const SWING_LOGO_SIZE_MIN_NARROW = 8;
export const SWING_NARROW_WIDTH = 480;
/** Back-compat alias for the pre-overlay #686 logo size: the top overlay tier. */
export const SWING_LOGO_SIZE = SWING_LOGO_SIZE_LARGE;
/** |x| at/inside this (plot %) counts as the edge band for label placement. */
export const SWING_LABEL_EDGE_X = 12;
export const SWING_LABEL_EDGE_Y_HIGH = 95;
export const SWING_LABEL_EDGE_Y_LOW = 5;
export const SWING_LABEL_DISTANCE = 6;
/** Max labelled points per corner region (wall × rail) — see selection below. */
export const SWING_LABEL_CORNER_CAP = 3;
/** Same-wall points within this percentile gap chain into one jitter/spread cluster. */
export const SWING_JITTER_PCT_WINDOW = 2;
/** Display-only jitter bounds (data units): x inward ≤0.8 pct, y ±1 pct. */
export const SWING_JITTER_X_MAX = 0.8;
export const SWING_JITTER_Y_MAX = 1;
/** Vertical px step between spread labels sharing a wall cluster. */
export const SWING_LABEL_SPREAD_STEP_PX = 20;
/** Label chip height: micro text plus its vertical padding — the box slots must clear. */
export const SWING_LABEL_CHIP_HEIGHT_PX = typeSize("micro") + 4;
/**
 * Minimum centre-to-centre separation for labels in one pile: chip height + 2px
 * air (the historical 20px spread step), which also clears the largest logo
 * tile (20 ≥ chip-half 8 + tile-half 9 + 3px air) so a slotted label never
 * sits on a neighbouring point's tile centre.
 */
export const SWING_LABEL_MIN_GAP_PX = SWING_LABEL_SPREAD_STEP_PX;
/** Conservative per-character label width (12px font) for edge-clamp estimates. */
export const SWING_LABEL_CHAR_W_PX = 8;
/**
 * Extra grid inset (px) beyond the base left/right margins. ECharts scatter
 * clips symbols to the grid rect by default, so wall tiles centred on the
 * ±15 grid edge lose half their artwork; the series below sets clip:false
 * and this pad gives the overflowing tile/label half room on-canvas.
 */
export const SWING_GRID_EDGE_PAD_PX = 14;
export const SWING_GRID_LEFT_PX = 16 + SWING_GRID_EDGE_PAD_PX;
export const SWING_GRID_RIGHT_PX = 12 + SWING_GRID_EDGE_PAD_PX;

/** Reference plot geometry the builder converts display percentiles into px slots with. */
export interface SwingLabelRefGeometry {
  plotWidthPx: number;
  plotHeightPx: number;
}
export const SWING_LABEL_REF_WIDE: SwingLabelRefGeometry = { plotWidthPx: 1100, plotHeightPx: 520 };
export const SWING_LABEL_REF_NARROW: SwingLabelRefGeometry = { plotWidthPx: 260, plotHeightPx: 220 };
export function swingLabelRefGeometry(narrow: boolean): SwingLabelRefGeometry {
  return narrow ? SWING_LABEL_REF_NARROW : SWING_LABEL_REF_WIDE;
}
/** Estimated chip width for a label text: glyphs plus horizontal padding/border. */
export function swingLabelWidthPx(text: string): number {
  return text.length * SWING_LABEL_CHAR_W_PX + 10;
}

/** Guide chips sit over the scatter, so their ink is checked on the chip fill. */
export const SWING_MARK_LABEL_COLOR =
  contrastRatio(VIZ_MUTED, VIZ_PANEL) >= 4.5 ? VIZ_MUTED : VIZ_TEXT;

/** Caption ink picked for the panel chip fill behind the quadrant captions. */
export const SWING_CAPTION_COLOR = pickTextColor(VIZ_PANEL, VIZ_TEXT, VIZ_BG);

/** Quadrant captions rendered as DOM chips at the canvas mid-edges (never the corners). */
export const SWING_QUADRANT_CAPTIONS = {
  topRight: "Strong · extended · chase risk",
  bottomRight: "Strong · at trend support · pullback zone",
  topLeft: "Weak · extended",
  bottomLeft: "Weak · below trend",
} as const;

/**
 * Caption placement: mid-edge bands at quarter height, inset past the axis
 * labels — deliberately NOT the corners, where clamped extremes pile up and
 * their labels sit. Each chip stays inside its quadrant of the x=0 / y=50
 * crosshair, so position keeps the meaning clear of the corner label piles.
 */
export const SWING_QUADRANT_PLACEMENTS = {
  topRight: "absolute right-16 top-[25%] -translate-y-1/2",
  bottomRight: "absolute right-16 bottom-[25%] translate-y-1/2",
  topLeft: "absolute left-16 top-[25%] -translate-y-1/2",
  bottomLeft: "absolute left-16 bottom-[25%] translate-y-1/2",
} as const;

export type SwingQuadrantKey = keyof typeof SWING_QUADRANT_CAPTIONS;

export interface SwingQuadrantCaption {
  text: string;
  className: string;
}

/**
 * Caption text + chip class per quadrant for the current width signal
 * (builder-testable). Narrow canvases hide the captions entirely (null
 * layout): at <480px the corner label piles sit exactly where the chips
 * landed and covered them. Checked against the option below — the axes
 * carry tick values and the names "Extension vs SMA20 %" / "1M return
 * percentile", and the footer legend states the axis mapping, so no data
 * or axis information is lost; the captions are interpretive gloss only
 * ("chase risk", "pullback zone"), which is not worth hiding labels for
 * at small widths. Wide canvases keep the mid-edge placements.
 */
export function swingQuadrantCaptionLayout(
  narrow: boolean,
): Record<SwingQuadrantKey, SwingQuadrantCaption> | null {
  if (narrow) return null;
  const keys = Object.keys(SWING_QUADRANT_CAPTIONS) as SwingQuadrantKey[];
  return Object.fromEntries(
    keys.map((key) => [
      key,
      { text: SWING_QUADRANT_CAPTIONS[key], className: SWING_QUADRANT_PLACEMENTS[key] },
    ]),
  ) as Record<SwingQuadrantKey, SwingQuadrantCaption>;
}

/**
 * Inward label placement for a point at clamped x / percentile y. Edge points
 * (the clamped ±15% walls and the y≈0/100 rails where extremes pile up) get
 * labels growing toward the plot interior; horizontal edges win at corners so
 * a corner chip never spills off-canvas. Interior points keep the default top.
 */
export function swingLabelPlacement(
  clampedX: number,
  percentile: number,
): { position: "top" | "bottom" | "left" | "right"; align: "left" | "center" | "right"; distance: number } {
  if (clampedX >= SWING_LABEL_EDGE_X) {
    return { position: "left", align: "right", distance: SWING_LABEL_DISTANCE };
  }
  if (clampedX <= -SWING_LABEL_EDGE_X) {
    return { position: "right", align: "left", distance: SWING_LABEL_DISTANCE };
  }
  if (percentile >= SWING_LABEL_EDGE_Y_HIGH) {
    return { position: "bottom", align: "center", distance: SWING_LABEL_DISTANCE };
  }
  return { position: "top", align: "center", distance: SWING_LABEL_DISTANCE };
}

/**
 * DOM overlay chip box (micro text + padding/border) and the host-edge margin
 * the projection clamp keeps. The builder's reference-geometry clamps decide
 * separation/order; this projection clamp only keeps chips inside the live
 * host, so the two can double-clamp at the edges on a smaller host without
 * re-slotting (see projectSwingLabels).
 */
export const SWING_LABEL_OVERLAY_CHIP_HEIGHT_PX = 20;
export const SWING_LABEL_OVERLAY_MARGIN_PX = 2;

/** Minimal labelled-datum shape the DOM projection consumes (builder points satisfy it). */
export interface SwingLabelProjectInput {
  sym: string;
  labelled: boolean;
  value: [number, number];
  displayX?: number;
  displayY?: number;
  labelDx: number;
  labelDy: number;
  labelText?: string | null;
  labelColor?: string;
}

export interface SwingLabelChipPosition {
  symbol: string;
  text: string;
  x: number;
  y: number;
  colour: string;
  width: number;
  height: number;
}

export type SwingLabelToPixel = (value: [number, number]) => readonly [number, number];

/** Per-side rect expansion used to detect chip-on-chip overlap (px). */
export const SWING_LABEL_OVERLAP_EXPAND_PX = 2;
/** Extra centre separation beyond expanded-rect contact, applied per shift (px). */
export const SWING_LABEL_OVERLAP_GAP_PX = 2;

/** Minimal centre-based chip shape the overlap resolver consumes/produces. */
export interface SwingLabelOverlapChip {
  symbol: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Cross-lane chip de-overlap (round-5). Builder slots separate chips within
 * a lane in reference geometry, but live-host clamping/scaling can land
 * chips from different lanes on top of each other. One deterministic
 * priority pass: chips are placed in input order (earlier chips anchor —
 * in the live projection that is the datum order `projectSwingLabels`
 * emits), each first clamped inside the host with the 2px overlay margin.
 * Then, while the chip's rect expanded by SWING_LABEL_OVERLAP_EXPAND_PX on
 * every side overlaps an already-placed chip, it shifts vertically away
 * from that chip's centre by expandedOverlapHeight + GAP (direction
 * sign(chipY − otherY); an exact tie pushes up at/above the host midline
 * and down below it), clamped inside the host after each shift. If a
 * shift revisits a centre (oscillation between two placed chips) it
 * escapes to the far side of the overlapping cluster instead; if the
 * clamp or the bounded vertical loop (≤8 shifts) still leaves an overlap,
 * it shifts horizontally away from the overlapping chip similarly
 * (≤8 shifts, tie by host midline), then a final clamp. Exhausting the
 * bounds accepts the last position — bounded, never an infinite loop.
 * Only x/y change: symbols, order and every other field are preserved
 * and inputs are never mutated. Chips with non-finite geometry pass
 * through unchanged and never anchor others. A ≥20px builder slot pile
 * (22px-tall real chips) overlaps under this expanded rule and spreads
 * to the expanded separation, preserving (never reducing) slot order.
 */
export function resolveSwingLabelOverlaps<T extends SwingLabelOverlapChip>(
  chips: readonly T[],
  hostSize: { width: number; height: number },
): T[] {
  const input = (chips ?? []).map((chip) => ({ ...chip }));
  if (
    !hostSize ||
    !Number.isFinite(hostSize.width) ||
    !Number.isFinite(hostSize.height) ||
    hostSize.width <= 0 ||
    hostSize.height <= 0
  ) {
    return input;
  }
  const round3 = (value: number): number => Math.round(value * 1000) / 1000;
  const finiteSize = (value: number): number =>
    Number.isFinite(value) && value > 0 ? value : 0;
  const requiredSepX = (a: SwingLabelOverlapChip, b: SwingLabelOverlapChip): number =>
    (finiteSize(a.width) + finiteSize(b.width)) / 2 + 2 * SWING_LABEL_OVERLAP_EXPAND_PX;
  const requiredSepY = (a: SwingLabelOverlapChip, b: SwingLabelOverlapChip): number =>
    (finiteSize(a.height) + finiteSize(b.height)) / 2 + 2 * SWING_LABEL_OVERLAP_EXPAND_PX;
  const overlapsExpanded = (a: SwingLabelOverlapChip, b: SwingLabelOverlapChip): boolean =>
    requiredSepX(a, b) - Math.abs(a.x - b.x) > 0 &&
    requiredSepY(a, b) - Math.abs(a.y - b.y) > 0;
  const clampAxis = (value: number, low: number, high: number, mid: number): number =>
    low > high ? mid : clamp(value, low, high);
  const anchors: Array<T & { x: number; y: number }> = [];
  const placed: T[] = [];
  for (const original of input) {
    if (
      !original ||
      !Number.isFinite(original.x) ||
      !Number.isFinite(original.y) ||
      !Number.isFinite(original.width) ||
      !Number.isFinite(original.height)
    ) {
      placed.push(original);
      continue;
    }
    const cur: T = { ...original };
    const loX = SWING_LABEL_OVERLAY_MARGIN_PX + finiteSize(cur.width) / 2;
    const hiX = hostSize.width - SWING_LABEL_OVERLAY_MARGIN_PX - finiteSize(cur.width) / 2;
    const loY = SWING_LABEL_OVERLAY_MARGIN_PX + finiteSize(cur.height) / 2;
    const hiY = hostSize.height - SWING_LABEL_OVERLAY_MARGIN_PX - finiteSize(cur.height) / 2;
    const clampCur = () => {
      cur.x = clampAxis(cur.x, loX, hiX, hostSize.width / 2);
      cur.y = clampAxis(cur.y, loY, hiY, hostSize.height / 2);
    };
    clampCur();
    const seenY = new Set<number>([round3(cur.y)]);
    for (let iter = 0; iter < 8; iter += 1) {
      const other = anchors.find((anchor) => overlapsExpanded(cur, anchor));
      if (!other) break;
      const dy = cur.y - other.y;
      const dir = dy > 0 ? 1 : dy < 0 ? -1 : cur.y <= hostSize.height / 2 ? -1 : 1;
      const overlapH = requiredSepY(cur, other) - Math.abs(dy);
      let nextY = clampAxis(
        cur.y + dir * (overlapH + SWING_LABEL_OVERLAP_GAP_PX),
        loY,
        hiY,
        hostSize.height / 2,
      );
      if (seenY.has(round3(nextY))) {
        const overlapping = anchors.filter((anchor) => overlapsExpanded(cur, anchor));
        const escapeY =
          dir > 0
            ? Math.max(...overlapping.map((anchor) => anchor.y + requiredSepY(cur, anchor) + SWING_LABEL_OVERLAP_GAP_PX))
            : Math.min(...overlapping.map((anchor) => anchor.y - requiredSepY(cur, anchor) - SWING_LABEL_OVERLAP_GAP_PX));
        nextY = clampAxis(escapeY, loY, hiY, hostSize.height / 2);
        if (seenY.has(round3(nextY)) || round3(nextY) === round3(cur.y)) break;
      }
      if (round3(nextY) === round3(cur.y)) break;
      cur.y = nextY;
      seenY.add(round3(cur.y));
    }
    if (anchors.some((anchor) => overlapsExpanded(cur, anchor))) {
      const seenX = new Set<number>([round3(cur.x)]);
      for (let iter = 0; iter < 8; iter += 1) {
        const other = anchors.find((anchor) => overlapsExpanded(cur, anchor));
        if (!other) break;
        const dx = cur.x - other.x;
        const dir = dx > 0 ? 1 : dx < 0 ? -1 : cur.x <= hostSize.width / 2 ? -1 : 1;
        const overlapW = requiredSepX(cur, other) - Math.abs(dx);
        const nextX = clampAxis(
          cur.x + dir * (overlapW + SWING_LABEL_OVERLAP_GAP_PX),
          loX,
          hiX,
          hostSize.width / 2,
        );
        if (seenX.has(round3(nextX)) || round3(nextX) === round3(cur.x)) break;
        cur.x = nextX;
        seenX.add(round3(cur.x));
      }
    }
    clampCur();
    cur.x = round3(cur.x);
    cur.y = round3(cur.y);
    placed.push(cur);
    anchors.push(cur);
  }
  return placed;
}

/**
 * Project labelled datums to DOM chip centres: `toPixel(display)` plus the
 * builder centre offset (labelDx/labelDy), then clamp the centre so the chip
 * (estimated width, overlay height) stays inside the host with a 2px margin.
 * Builder slots (reference geometry) remain authoritative for within-lane
 * separation; `resolveSwingLabelOverlaps` then repairs cross-lane overlaps
 * the live-host clamp can create, anchoring earlier chips. Chips that do
 * not overlap an already-placed chip's expanded rect are untouched, so
 * builder slot separation is preserved. Non-finite/non-labelled datums
 * and datums whose pixel conversion fails are skipped, never plotted at 0.
 */
export function projectSwingLabels(
  data: readonly SwingLabelProjectInput[],
  hostSize: { width: number; height: number },
  toPixel: SwingLabelToPixel,
): SwingLabelChipPosition[] {
  if (
    !hostSize ||
    !Number.isFinite(hostSize.width) ||
    !Number.isFinite(hostSize.height) ||
    hostSize.width <= 0 ||
    hostSize.height <= 0
  ) {
    return [];
  }
  const chips: SwingLabelChipPosition[] = [];
  const round3 = (value: number): number => Math.round(value * 1000) / 1000;
  for (const datum of data ?? []) {
    if (!datum?.labelled || typeof datum.sym !== "string" || datum.sym.trim() === "") continue;
    const dispX = datum.displayX ?? datum.value?.[0];
    const dispY = datum.displayY ?? datum.value?.[1];
    if (!Number.isFinite(dispX) || !Number.isFinite(dispY)) continue;
    let pixel: readonly [number, number];
    try {
      pixel = toPixel([dispX as number, dispY as number]);
    } catch {
      continue;
    }
    if (!pixel || !Number.isFinite(pixel[0]) || !Number.isFinite(pixel[1])) continue;
    const text = datum.labelText ?? displaySymbol(datum.sym);
    const width = swingLabelWidthPx(text);
    const height = SWING_LABEL_OVERLAY_CHIP_HEIGHT_PX;
    const cx = pixel[0] + (Number.isFinite(datum.labelDx) ? datum.labelDx : 0);
    const cy = pixel[1] + (Number.isFinite(datum.labelDy) ? datum.labelDy : 0);
    const loX = SWING_LABEL_OVERLAY_MARGIN_PX + width / 2;
    const hiX = hostSize.width - SWING_LABEL_OVERLAY_MARGIN_PX - width / 2;
    const loY = SWING_LABEL_OVERLAY_MARGIN_PX + height / 2;
    const hiY = hostSize.height - SWING_LABEL_OVERLAY_MARGIN_PX - height / 2;
    chips.push({
      symbol: datum.sym,
      text,
      x: round3(loX > hiX ? hostSize.width / 2 : clamp(cx, loX, hiX)),
      y: round3(loY > hiY ? hostSize.height / 2 : clamp(cy, loY, hiY)),
      colour: datum.labelColor ?? SWING_MARK_LABEL_COLOR,
      width,
      height,
    });
  }
  return resolveSwingLabelOverlaps(chips, hostSize);
}

/**
 * Corner region of a point: wall (x beyond ±12) × rail (y beyond 95/5), e.g.
 * "top-right", or null outside every corner. Real-data extremes pile into a
 * single corner pixel (x clamped to ±15, y≈98–100), so labelled selection
 * caps each corner instead of spending the whole label budget there.
 */
export function swingCornerKey(clampedX: number, percentile: number): string | null {
  const xSide =
    clampedX >= SWING_LABEL_EDGE_X ? "right" : clampedX <= -SWING_LABEL_EDGE_X ? "left" : null;
  const ySide =
    percentile >= SWING_LABEL_EDGE_Y_HIGH
      ? "top"
      : percentile <= SWING_LABEL_EDGE_Y_LOW
        ? "bottom"
        : null;
  return xSide && ySide ? `${ySide}-${xSide}` : null;
}

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

/** Extension vs SMA20 in percent; null when close/a positive SMA20 is missing or the ratio overflows. */
export function swingExtension(
  close: number | null | undefined,
  sma20: number | null | undefined,
): number | null {
  if (!isFiniteNumber(close) || !isFiniteNumber(sma20) || sma20 <= 0) return null;
  const extension = ((close - sma20) / sma20) * 100;
  return Number.isFinite(extension) ? extension : null;
}

/** Plot position for an extension reading: clamped to the axis range. */
export function clampSwingExtension(extension: number): number {
  if (extension === Number.POSITIVE_INFINITY) return SWING_EXTENSION_LIMIT;
  if (extension === Number.NEGATIVE_INFINITY) return -SWING_EXTENSION_LIMIT;
  return isFiniteNumber(extension) ? clamp(extension, -SWING_EXTENSION_LIMIT, SWING_EXTENSION_LIMIT) : 0;
}

/**
 * Percentile ranks (0–100) aligned to the input order. Tied values share the
 * average of the ranks they span, so ties and distinct values both land on a
 * 0–100 scale with the minimum at 0 and the maximum at 100. A single finite
 * value ranks 50 (neither weak nor strong); non-finite entries rank NaN.
 */
export function percentileRanks(values: readonly number[]): number[] {
  const ranks: number[] = values.map(() => Number.NaN);
  const finiteIdx = values
    .map((value, index) => ({ value, index }))
    .filter((entry) => Number.isFinite(entry.value))
    .sort((a, b) => a.value - b.value);
  const n = finiteIdx.length;
  if (n === 0) return ranks;
  if (n === 1) {
    ranks[finiteIdx[0]!.index] = 50;
    return ranks;
  }
  let start = 0;
  while (start < n) {
    let end = start;
    while (end + 1 < n && finiteIdx[end + 1]!.value === finiteIdx[start]!.value) end += 1;
    const pct = (((start + end) / 2) / (n - 1)) * 100;
    for (let i = start; i <= end; i += 1) ranks[finiteIdx[i]!.index] = pct;
    start = end + 1;
  }
  return ranks;
}

/** Backend flag wins; otherwise compare close with SMA50 (at-or-above counts as above). */
export function swingAboveSma50(row: MarketRow): boolean | null {
  if (typeof row?.aboveSma50 === "boolean") return row.aboveSma50;
  if (isFiniteNumber(row?.close) && isFiniteNumber(row?.sma50) && row.sma50 > 0) {
    return row.close >= row.sma50;
  }
  return null;
}

/** Two semantic hues for the SMA50 split, muted when the comparison is unknown. */
export function swingPointColor(aboveSma50: boolean | null): string {
  if (aboveSma50 === true) return VIZ_UP;
  if (aboveSma50 === false) return VIZ_DOWN;
  return VIZ_MUTED;
}

/**
 * Circle diameter ∝ √market cap, mirroring RSI×ADX (`rsiAdxSize`); a
 * null/unusable cap gets the fixed marker instead of NaN.
 */
export function swingPointSize(cap: number | null | undefined, maxCap: number): number {
  if (!isFiniteNumber(cap) || cap <= 0) return SWING_FIXED_SIZE;
  const peak = isFiniteNumber(maxCap) && maxCap > 0 ? maxCap : cap;
  return (
    SWING_POINT_MIN_SIZE +
    (SWING_POINT_MAX_SIZE - SWING_POINT_MIN_SIZE) * Math.sqrt(clamp(cap / peak, 0, 1))
  );
}

/** One-decimal × reading for relative volume; a negative/absent reading is n/a. */
export function formatSwingRelVol(value: number | null | undefined): string {
  return isFiniteNumber(value) && value >= 0 ? `${value.toFixed(1)}×` : "n/a";
}

export interface SwingScatterPoint {
  name: string;
  /** Stable ECharts datum identity: the symbol keeps its mark across merges. */
  id: string;
  sym: string;
  /** Series-1 symbol is always "circle"; logos ride the overlay series. */
  symbol: string;
  /** Circle diameter from √cap (see swingPointSize). */
  symbolSize: number;
  /** Market cap in ₹ Cr when usable, else null (drives size + logo rank). */
  cap: number | null;
  /** Trimmed valid logo slug, or null when the row has no usable logoid. */
  logoid: string | null;
  company: string;
  /**
   * Display position fed to ECharts: true clamped coords plus deterministic
   * jitter for coincident wall points (see buildSwingPoints). Tooltip/labels
   * always read the true `extension`/`percentile` fields, never this pair.
   */
  value: [number, number];
  /** Raw extension vs SMA20 % (unclamped, true). */
  extension: number;
  /** 1M-return percentile rank within the eligible rows, 0–100. */
  percentile: number;
  ret1m: number;
  rsi: number | null;
  relativeVolume: number | null;
  pos52w: number | null;
  aboveSma50: boolean | null;
  labelled: boolean;
  /** Corner region ("top-right" etc.) from TRUE clamped coords, or null. */
  corner: string | null;
  /** Jittered display x (same value as `value[0]`); the DOM projection converts this. */
  displayX: number;
  /** Jittered display y (same value as `value[1]`); the DOM projection converts this. */
  displayY: number;
  /**
   * Total chip-centre offset in px from the display point: placement base
   * (inward growth past the point) + slot enforcement + reference edge clamp.
   * The DOM projection adds this to the converted display pixel verbatim.
   */
  labelDy: number;
  /** Total chip-centre x offset in px (see labelDy). */
  labelDx: number;
  /** DOM chip text for labelled points (bare display symbol); null when unlabelled. */
  labelText: string | null;
  /** Panel-chip ink for the DOM overlay (contrast-checked against VIZ_PANEL). */
  labelColor: string;
  itemStyle: { color: string };
}

/** A throwing logos helper must never take the chart down: degrade to no logo. */
function safeLogoid(logoid: unknown): string | null {
  try {
    return hasLogo(logoid) ? logoid.trim() : null;
  } catch {
    return null;
  }
}

const hasSwingInputs = (row: MarketRow): boolean =>
  typeof row?.symbol === "string" &&
  row.symbol.trim() !== "" &&
  swingExtension(row.close, row.sma20) !== null &&
  isFiniteNumber(row?.perf1m);

const swingCapOf = (row: MarketRow): number =>
  isFiniteNumber(row?.marketCapCr) && row.marketCapCr > 0 ? row.marketCapCr : 0;

/**
 * Robust bubble-radius peak for the plotted rows: one mega-cap must not pin
 * every other circle to the minimum. No domination keeps the exact maximum,
 * so normal data is unchanged; the true cap stays on the point.
 */
export function swingSizePeak(rows: MarketRow[]): { peak: number; capped: boolean } {
  const caps = (rows ?? []).filter(hasSwingInputs).map(swingCapOf);
  const max = Math.max(0, ...caps);
  const peak = Math.max(0, robustScaleMax(caps) ?? 0);
  return { peak, capped: peak < max };
}

/**
 * Eligible rows (close, a positive SMA20 and a 1M return) become points;
 * everything else is excluded and counted so the footer can disclose it.
 * Percentiles rank the 1M return within the eligible rows only.
 */
export function buildSwingPoints(rows: MarketRow[], narrow = false): {
  points: SwingScatterPoint[];
  excludedCount: number;
  total: number;
} {
  const all = rows ?? [];
  const eligible = all.filter(hasSwingInputs);
  const pcts = percentileRanks(eligible.map((row) => row.perf1m as number));
  const sizePeak = swingSizePeak(eligible).peak;
  const points: SwingScatterPoint[] = eligible.map((row, i) => {
    const extension = swingExtension(row.close, row.sma20) as number;
    const above = swingAboveSma50(row);
    const fill = swingPointColor(above);
    const labelled = false;
    const cap = swingCapOf(row) > 0 ? row.marketCapCr : null;
    return {
      name: row.symbol,
      id: row.symbol,
      sym: row.symbol,
      symbol: "circle",
      symbolSize: swingPointSize(cap, sizePeak),
      cap,
      logoid: safeLogoid(row.logoid),
      company:
        typeof row.name === "string" && row.name ? row.name : displaySymbol(row.symbol),
      value: [clampSwingExtension(extension), pcts[i]!],
      extension,
      percentile: pcts[i]!,
      ret1m: row.perf1m as number,
      rsi: isFiniteNumber(row.rsi) ? clamp(row.rsi, 0, 100) : null,
      relativeVolume:
        isFiniteNumber(row.relativeVolume) && row.relativeVolume >= 0
          ? row.relativeVolume
          : null,
      pos52w: isFiniteNumber(row.pos52w) ? clamp(row.pos52w, 0, 100) : null,
      aboveSma50: above,
      labelled,
      corner: swingCornerKey(clampSwingExtension(extension), pcts[i]!),
      displayX: clampSwingExtension(extension),
      displayY: pcts[i]!,
      labelDy: 0,
      labelDx: 0,
      labelText: null,
      labelColor: SWING_MARK_LABEL_COLOR,
      itemStyle: { color: fill },
    };
  });
  // Extremes only: far from SMA20 or at a percentile tail. Selection rule:
  // candidates in extremity-score order, at most SWING_LABEL_LIMIT labelled,
  // and at most SWING_LABEL_CORNER_CAP per corner region — real-data winners
  // pile 8-deep into one clamped corner pixel, so a corner may take only 3
  // slots and the rest fill from the next-most-extreme points elsewhere.
  const trueX = points.map((point) => clampSwingExtension(point.extension));
  const score = (point: SwingScatterPoint): number =>
    Math.max(
      Math.abs(point.extension) / SWING_EXTENSION_LIMIT,
      Math.abs(point.percentile - 50) / 50,
    );
  const candidates = points
    .map((point, index) => ({ point, index }))
    .filter(
      ({ point }) =>
        Math.abs(point.extension) >= SWING_LABEL_EXT_THRESHOLD ||
        point.percentile >= SWING_LABEL_PCT_HIGH ||
        point.percentile <= SWING_LABEL_PCT_LOW,
    )
    .sort(
      (a, b) =>
        score(b.point) - score(a.point) ||
        Math.abs(b.point.extension) - Math.abs(a.point.extension) ||
        a.point.sym.localeCompare(b.point.sym),
    );
  const labelledIdx = new Set<number>();
  const cornerCounts = new Map<string, number>();
  for (const { point, index } of candidates) {
    if (labelledIdx.size >= SWING_LABEL_LIMIT) break;
    if (point.corner) {
      const taken = cornerCounts.get(point.corner) ?? 0;
      if (taken >= SWING_LABEL_CORNER_CAP) continue;
      cornerCounts.set(point.corner, taken + 1);
    }
    labelledIdx.add(index);
  }
  // Display jitter: wall points (true x clamped to ±15) whose percentiles
  // chain within SWING_JITTER_PCT_WINDOW of each other would render on the
  // same pixel. Nudge display coords deterministically by rank in the chain
  // (x inward by ≤0.8 pct, y by ≤±1 pct); true fields stay untouched, so
  // tooltip and labels keep reporting the real values.
  const wallClusters = (indices: number[]): number[][] => {
    const clusters: number[][] = [];
    for (const wall of [SWING_EXTENSION_LIMIT, -SWING_EXTENSION_LIMIT]) {
      const onWall = indices
        .filter((index) => trueX[index] === wall)
        .sort(
          (a, b) =>
            points[a]!.percentile - points[b]!.percentile ||
            points[a]!.sym.localeCompare(points[b]!.sym),
        );
      let current: number[] = [];
      for (const index of onWall) {
        const prev = current[current.length - 1];
        if (prev !== undefined && points[index]!.percentile - points[prev]!.percentile > SWING_JITTER_PCT_WINDOW) {
          if (current.length > 1) clusters.push(current);
          current = [];
        }
        current.push(index);
      }
      if (current.length > 1) clusters.push(current);
    }
    return clusters;
  };
  for (const cluster of wallClusters(points.map((_, index) => index))) {
    const sign = trueX[cluster[0]!]! > 0 ? 1 : -1;
    cluster.forEach((index, rank) => {
      const point = points[index]!;
      const yOff = ((rank / (cluster.length - 1)) - 0.5) * 2 * SWING_JITTER_Y_MAX;
      const xInward = SWING_JITTER_X_MAX * ((rank % 3) / 2);
      point.value = [
        trueX[index]! - sign * xInward,
        clamp(point.percentile + yOff, 0, 100),
      ];
    });
  }
  // Display mirrors the jittered `value` pair so the DOM projection (and
  // tests) can read the plotted coords without unpacking the tuple.
  for (const point of points) {
    point.displayX = point.value[0];
    point.displayY = point.value[1];
  }
  for (const [index, point] of points.entries()) {
    if (!labelledIdx.has(index)) continue;
    point.labelled = true;
    // DOM overlay text/ink: bare symbol on the panel chip scheme (VIZ_PANEL
    // fill, contrast-checked SWING_MARK_LABEL_COLOR ink) — never point fills.
    // Inward placement is folded into the centre offsets during slotting.
    point.labelText = displaySymbol(point.sym);
    point.labelColor = SWING_MARK_LABEL_COLOR;
  }
  // Label slotting (round-4): the old ±15-wall-only dy steps missed piles
  // whose members sit at x=±13/±14 or on a y=0/100 rail, kept no order, and
  // were then hidden by ECharts hideOverlap — only ~7/12 chips survived.
  // Now every labelled point joins a lane (same corner / same wall side /
  // same rail with overlapping chip widths / any two close in both axes),
  // lanes split into blocks whose display-y gaps fall below the minimum
  // label separation, and each block is pushed apart to ≥ that separation
  // in screen order (no crossings), anchored on the block centroid and
  // clamped inside the reference plot. labelDy/labelDx are the resulting
  // total chip-centre offsets (placement base + slot + clamp) the DOM
  // projection applies verbatim to the converted display pixel.
  const ref = swingLabelRefGeometry(narrow);
  const pxPerPctY = ref.plotHeightPx / 100;
  const pxPerUnitX = ref.plotWidthPx / (2 * SWING_EXTENSION_LIMIT);
  const round3 = (value: number): number => Math.round(value * 1000) / 1000;
  const labelledList = points.flatMap((point, index) => (point.labelled ? [index] : []));
  const dispX = (index: number): number => points[index]!.value[0];
  const dispY = (index: number): number => points[index]!.value[1];
  const wallSideOf = (index: number): string | null =>
    dispX(index) >= SWING_LABEL_EDGE_X ? "right" : dispX(index) <= -SWING_LABEL_EDGE_X ? "left" : null;
  const railSideOf = (index: number): string | null =>
    dispY(index) >= SWING_LABEL_EDGE_Y_HIGH
      ? "top"
      : dispY(index) <= SWING_LABEL_EDGE_Y_LOW
        ? "bottom"
        : null;
  const widthOf = (index: number): number =>
    swingLabelWidthPx(points[index]!.labelText ?? displaySymbol(points[index]!.sym));
  // Placement base centre offsets: inward growth past the point (chip edge
  // SWING_LABEL_DISTANCE from the point), so a centred DOM chip clears its
  // own point/tile the way the old edge-anchored canvas label did.
  const placementOf = (index: number) =>
    swingLabelPlacement(trueX[index]!, points[index]!.percentile);
  const baseDxOf = (index: number): number => {
    const placement = placementOf(index);
    if (placement.position === "left") return -(widthOf(index) / 2 + placement.distance);
    if (placement.position === "right") return widthOf(index) / 2 + placement.distance;
    return 0;
  };
  const baseDyOf = (index: number): number => {
    const placement = placementOf(index);
    if (placement.position === "top") return -(SWING_LABEL_CHIP_HEIGHT_PX / 2 + placement.distance);
    if (placement.position === "bottom") return SWING_LABEL_CHIP_HEIGHT_PX / 2 + placement.distance;
    return 0;
  };
  const parent = new Map<number, number>(labelledList.map((index) => [index, index]));
  const findRoot = (index: number): number => {
    let root = index;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let current = index;
    while (parent.get(current) !== root) {
      const next = parent.get(current)!;
      parent.set(current, root);
      current = next;
    }
    return root;
  };
  for (let a = 0; a < labelledList.length; a += 1) {
    for (let b = a + 1; b < labelledList.length; b += 1) {
      const i = labelledList[a]!;
      const j = labelledList[b]!;
      const dyPx = Math.abs(dispY(i) - dispY(j)) * pxPerPctY;
      const dxPx = Math.abs(dispX(i) - dispX(j)) * pxPerUnitX;
      const horizPx = (widthOf(i) + widthOf(j)) / 2 + 2 * SWING_LABEL_DISTANCE;
      const sameCorner =
        points[i]!.corner !== null && points[i]!.corner === points[j]!.corner;
      const sameWall = wallSideOf(i) !== null && wallSideOf(i) === wallSideOf(j);
      const sameRail = railSideOf(i) !== null && railSideOf(i) === railSideOf(j);
      if (
        ((sameCorner || sameWall) && dyPx <= 2 * SWING_LABEL_MIN_GAP_PX) ||
        (sameRail && dyPx <= 2 * SWING_LABEL_MIN_GAP_PX && dxPx <= horizPx) ||
        (dyPx < SWING_LABEL_MIN_GAP_PX && dxPx <= horizPx)
      ) {
        const ri = findRoot(i);
        const rj = findRoot(j);
        if (ri !== rj) parent.set(ri, rj);
      }
    }
  }
  const lanes = new Map<number, number[]>();
  for (const index of labelledList) {
    const root = findRoot(index);
    const lane = lanes.get(root);
    if (lane) lane.push(index);
    else lanes.set(root, [index]);
  }
  // Isolated labelled points keep just the placement base as their centre
  // offset; slotted points overwrite it with base + slot shift below.
  for (const index of labelledList) {
    points[index]!.labelDy = round3(baseDyOf(index));
  }
  const halfChip = SWING_LABEL_CHIP_HEIGHT_PX / 2;
  const centreLo = halfChip;
  const centreHi = ref.plotHeightPx - halfChip;
  const meanOf = (values: number[]): number =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  for (const lane of lanes.values()) {
    // Screen order: highest display percentile first (top of the plot).
    const sorted = [...lane].sort(
      (a, b) =>
        dispY(b) - dispY(a) ||
        dispX(a) - dispX(b) ||
        points[a]!.sym.localeCompare(points[b]!.sym) ||
        a - b,
    );
    // Natural chip centres (point centre + placement base), so slot gaps
    // separate the rendered CENTRES by ≥ the minimum gap, not just points.
    const screenYs = sorted.map(
      (index) => (100 - dispY(index)) * pxPerPctY + baseDyOf(index),
    );
    // Blocks: chains whose consecutive screen gaps fall below the minimum gap.
    const blocks: Array<{ start: number; end: number }> = [];
    let blockStart = 0;
    for (let k = 1; k <= sorted.length; k += 1) {
      if (k === sorted.length || screenYs[k]! - screenYs[k - 1]! >= SWING_LABEL_MIN_GAP_PX) {
        blocks.push({ start: blockStart, end: k });
        blockStart = k;
      }
    }
    for (const block of blocks) {
      const positions = sorted.slice(block.start, block.end);
      if (positions.length < 2) continue;
      const ys = screenYs.slice(block.start, block.end);
      const slots = [...ys];
      for (let k = 1; k < slots.length; k += 1) {
        slots[k] = Math.max(slots[k]!, slots[k - 1]! + SWING_LABEL_MIN_GAP_PX);
      }
      for (let k = slots.length - 2; k >= 0; k -= 1) {
        slots[k] = Math.min(slots[k]!, slots[k + 1]! - SWING_LABEL_MIN_GAP_PX);
      }
      const centroidShift = meanOf(ys) - meanOf(slots);
      for (let k = 0; k < slots.length; k += 1) slots[k] = slots[k]! + centroidShift;
      // Keep every slot centre inside the plot; a span taller than the plot
      // (only possible for a dozen chained labels at narrow) is squeezed
      // from the edges so bounds hold and order is preserved.
      for (let guard = 0; guard < 10; guard += 1) {
        const loSpan = Math.min(...slots);
        const hiSpan = Math.max(...slots);
        if (loSpan >= centreLo && hiSpan <= centreHi) break;
        if (hiSpan - loSpan <= centreHi - centreLo) {
          const shift = hiSpan > centreHi ? centreHi - hiSpan : centreLo - loSpan;
          for (let k = 0; k < slots.length; k += 1) slots[k] = slots[k]! + shift;
        } else {
          slots[0] = centreLo;
          for (let k = 1; k < slots.length; k += 1) {
            slots[k] = Math.max(slots[k]!, slots[k - 1]! + SWING_LABEL_MIN_GAP_PX);
          }
          if (slots[slots.length - 1]! > centreHi) {
            slots[slots.length - 1] = centreHi;
            for (let k = slots.length - 2; k >= 0; k -= 1) {
              slots[k] = Math.min(slots[k]!, slots[k + 1]! - SWING_LABEL_MIN_GAP_PX);
            }
          }
        }
      }
      positions.forEach((index, rank) => {
        // Total centre offset: slot centre minus the point centre (ys is the
        // natural centre, so this folds the placement base back in).
        points[index]!.labelDy = round3(slots[rank]! - ys[rank]! + baseDyOf(index));
      });
    }
  }
  // Vertical plot clamp for every labelled centre (isolated rail points too),
  // then the horizontal edge clamp: a chip whose natural centre (point centre
  // + placement base) would cross the reference plot edge is shifted back
  // inside by its estimated width. labelDx is the TOTAL centre offset from
  // the point centre, matching labelDy — the live host clamp in
  // projectSwingLabels is the second, host-only clamp on top of this.
  for (const index of labelledList) {
    const point = points[index]!;
    const centreY = (100 - dispY(index)) * pxPerPctY + point.labelDy;
    const clampedY = clamp(centreY, centreLo, centreHi);
    point.labelDy = round3(point.labelDy + (clampedY - centreY));
    const chipW = widthOf(index);
    const centreX =
      ((dispX(index) + SWING_EXTENSION_LIMIT) / (2 * SWING_EXTENSION_LIMIT)) * ref.plotWidthPx;
    const naturalCx = centreX + baseDxOf(index);
    const loX = chipW / 2 + 2;
    const hiX = ref.plotWidthPx - chipW / 2 - 2;
    const clampedCx = loX > hiX ? ref.plotWidthPx / 2 : clamp(naturalCx, loX, hiX);
    point.labelDx = round3(clampedCx - centreX);
  }
  return {
    points,
    excludedCount: all.length - eligible.length,
    total: all.length,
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

/**
 * Absolute logo hrefs, resolved once per (origin, logoid) — ported from
 * RSI×ADX so poll rebuilds don't re-parse the same ~300 slugs every tick.
 */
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

/**
 * Pure ECharts option builder so axes, guides and tooltip identity are testable.
 * Below SWING_NARROW_WIDTH the logo tiers shrink (counts never change), as in
 * RSI×ADX. Series 1 is every eligible row as a cap-sized circle; series 2 is
 * the logo overlay for the SWING_LOGO_LIMIT largest caps with a valid logoid.
 */
export function buildSwingOption(rows: MarketRow[], narrow = false) {
  const { points } = buildSwingPoints(rows, narrow);
  const logoSizeForRank = (rankIndex: number): number => {
    if (narrow) {
      if (rankIndex < SWING_LOGO_LARGE_LIMIT) return SWING_LOGO_SIZE_LARGE_NARROW;
      if (rankIndex < SWING_LOGO_MID_LIMIT) return SWING_LOGO_SIZE_SMALL_NARROW;
      return SWING_LOGO_SIZE_MIN_NARROW;
    }
    if (rankIndex < SWING_LOGO_LARGE_LIMIT) return SWING_LOGO_SIZE_LARGE;
    if (rankIndex < SWING_LOGO_MID_LIMIT) return SWING_LOGO_SIZE_SMALL;
    return SWING_LOGO_SIZE_MIN;
  };
  const rankedByCap = [...points].sort(
    (a, b) => (b.cap ?? 0) - (a.cap ?? 0) || a.sym.localeCompare(b.sym),
  );
  const logoData: SwingScatterPoint[] = rankedByCap.flatMap((point, rankIndex) => {
    if (rankIndex >= SWING_LOGO_LIMIT || !point.logoid) return [];
    let href: string;
    try {
      href = resolveLogoHref(point.logoid);
    } catch {
      // A broken logos helper loses only this overlay logo, never the chart.
      return [];
    }
    if (!href) return [];
    return [
      {
        ...point,
        symbol: "image://" + href,
        symbolSize: logoSizeForRank(rankIndex),
      },
    ];
  });
  const axisLabel = { color: VIZ_MUTED, fontSize: typeSize("micro") };
  const splitLine = { show: true, lineStyle: { color: VIZ_GRID, type: "dashed" as const } };
  const markLabel = {
    show: true,
    color: SWING_MARK_LABEL_COLOR,
    fontSize: typeSize("micro"),
    backgroundColor: VIZ_PANEL,
    padding: [2, 4] as [number, number],
    borderRadius: 4,
  };
  return {
    backgroundColor: VIZ_BG,
    animation: false,
    // Edge pad keeps wall tiles whole once clip:false (below) lets them
    // overflow the grid rect into the gutter instead of being cut at ±15.
    grid: { left: SWING_GRID_LEFT_PX, right: SWING_GRID_RIGHT_PX, top: 24, bottom: 48, containLabel: true },
    dataZoom: [
      {
        type: "inside",
        xAxisIndex: 0,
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
      formatter: (params: { data?: SwingScatterPoint }) => {
        const point = params?.data;
        if (!point) return "";
        return (
          `<b>${escapeHtml(displaySymbol(point.sym))}</b> · ${escapeHtml(point.company)}` +
          `<br/>Ext ${formatSignedPct(point.extension)} vs SMA20 · 1M ${formatSignedPct(point.ret1m)} (pct ${point.percentile.toFixed(1)})` +
          `<br/>RSI ${point.rsi === null ? "n/a" : point.rsi.toFixed(1)} · Rel vol ${formatSwingRelVol(point.relativeVolume)} · pos52 ${point.pos52w === null ? "n/a" : point.pos52w.toFixed(1)}`
        );
      },
    },
    xAxis: {
      type: "value",
      min: -SWING_EXTENSION_LIMIT,
      max: SWING_EXTENSION_LIMIT,
      name: "Extension vs SMA20 %",
      nameLocation: "middle",
      nameGap: 22,
      nameTextStyle: axisLabel,
      axisLabel: { ...axisLabel, formatter: "{value}%" },
      axisLine: { lineStyle: { color: VIZ_GRID } },
      splitLine,
    },
    yAxis: {
      type: "value",
      min: 0,
      max: 100,
      name: "1M return percentile",
      nameLocation: "middle",
      nameGap: 18,
      nameTextStyle: axisLabel,
      axisLabel: { ...axisLabel, margin: 28 },
      axisLine: { lineStyle: { color: VIZ_GRID } },
      splitLine,
    },
    series: [
      {
        id: "swing-scatter-points",
        type: "scatter",
        data: points,
        itemStyle: { opacity: SWING_CIRCLE_OPACITY },
        emphasis: { scale: 1.35, itemStyle: { opacity: 1 } },
        // Series labels stay OFF on the canvas: labelled datums render as
        // DOM overlay chips projected by projectSwingLabels (above canvas,
        // so logo tiles can never cover them). The option carries the
        // labelled datums (displayX/Y + centre offsets) for that projection.
        label: { show: false },
        // Scatter clips symbols to the grid rect by default (clip:true);
        // wall tiles centred on the ±15 edge would lose half their artwork.
        // clip:false plus the grid edge pad lets them overflow into the
        // gutter; the canvas itself still bounds them.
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
                formatter: "at SMA20",
                position: "insideEndTop" as const,
                rotate: 0,
                align: "left" as const,
              },
            },
            {
              yAxis: 50,
              label: { show: false },
            },
          ],
        },
      },
      {
        // Logo overlay drawn above the circles (z): hovering a logo resolves
        // to this series' datum, which carries the same true fields, so the
        // shared tooltip/click fires once from whichever series is on top.
        id: "swing-scatter-logos",
        type: "scatter",
        data: logoData,
        z: 10,
        // Same grid-edge artwork clipping as the circles series.
        clip: false,
        label: { show: false },
        emphasis: { scale: 1.25 },
      },
    ],
  };
}

/**
 * Content signature of every row field buildSwingPoints reads. Poll ticks
 * hand back fresh arrays/objects carrying identical values; comparing this
 * string lets the view reuse the previous point set (and skip its sorts and
 * label slotting) instead of rebuilding it.
 */
function swingPointsSignature(rows: readonly MarketRow[]): string {
  return (rows ?? [])
    .map((row) =>
      row
        ? `${row.symbol}\u0001${row.name ?? ""}\u0001${row.logoid ?? ""}\u0001${row.close}\u0001${row.sma20}\u0001${row.sma50}\u0001${row.perf1m}\u0001${row.marketCapCr}\u0001${row.rsi}\u0001${row.relativeVolume}\u0001${row.pos52w}`
        : "\u0000",
    )
    .join("\u0002");
}

type ClickParams = { data?: SwingScatterPoint };

/**
 * Owns the ECharts instance; the option builder stays pure for tests.
 * Additive optional props: `labelChips` renders the DOM label overlay inside
 * this host (absolute inset-2 = the padded content box the canvas fills, so
 * projected px align with the canvas), and `onSizeChange` reports the host
 * size alongside the existing width signal. Existing callers omit both.
 */
function SwingScatterCanvas(props: {
  option: ReturnType<typeof buildSwingOption>;
  onSymbolClick?: (symbol: string) => void;
  onWidthChange?: (width: number) => void;
  onSizeChange?: (size: { width: number; height: number }) => void;
  onChartReady?: (chart: any) => void;
  labelChips?: SwingLabelChipPosition[];
}) {
  let chartEl: HTMLDivElement | undefined;
  let chart: any = null;
  let disposed = false;
  let resizeFrame = 0;
  let observer: ResizeObserver | null = null;

  const handleClick = (params: ClickParams) => {
    const symbol = params?.data?.sym ?? params?.data?.name;
    if (typeof symbol === "string" && symbol !== "circle") {
      props.onSymbolClick?.(symbol);
    }
  };

  onMount(() => {
    if (chartEl && chartEl.clientWidth > 0) {
      props.onWidthChange?.(chartEl.clientWidth);
      if (chartEl.clientHeight > 0) {
        props.onSizeChange?.({ width: chartEl.clientWidth, height: chartEl.clientHeight });
      }
    }
    void loadEcharts().then((lib) => {
      if (disposed || !lib || !chartEl) return;
      chart = lib.init(chartEl, undefined, { renderer: "canvas" });
      chart.setOption(props.option);
      props.onChartReady?.(chart);
      if (props.onSymbolClick) chart.on("click", handleClick);
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver((entries) => {
          const rect = entries[entries.length - 1]?.contentRect;
          if (!rect || rect.width <= 0 || rect.height <= 0) return;
          props.onWidthChange?.(rect.width);
          props.onSizeChange?.({ width: rect.width, height: rect.height });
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
    // Merge (not notMerge): the stable series id lets ECharts diff it, and the
    // user's dataZoom window survives poll ticks.
    chart?.setOption(next);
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
        data-testid="swing-scatter-canvas"
        style={{ height: "100%", width: "100%" }}
      />
      {/* DOM label overlay: inset-2 aligns to the padded content box chartEl
          fills, so projected canvas px map 1:1. Chips are visual duplicates
          of point identity (tooltip/click carry the accessible name), hence
          aria-hidden + pointer-events-none (canvas clicks pass through). */}
      <Show when={(props.labelChips?.length ?? 0) > 0}>
        <div
          className="pointer-events-none absolute inset-2"
          data-testid="swing-scatter-labels"
          aria-hidden="true"
        >
          <For each={props.labelChips ?? []}>
            {(chip) => (
              <div
                data-testid="swing-scatter-label"
                data-symbol={chip.symbol}
                className="absolute whitespace-nowrap rounded-fin border px-1 py-0.5"
                style={{
                  left: `${chip.x}px`,
                  top: `${chip.y}px`,
                  transform: "translate(-50%,-50%)",
                  "background-color": VIZ_PANEL,
                  color: chip.colour,
                  "border-color": VIZ_GRID,
                }}
              >
                <Text span size="xs" fw={600} c={chip.colour}>
                  {chip.text}
                </Text>
              </div>
            )}
          </For>
        </div>
      </Show>
    </Box>
  );
}

const captionStyle = {
  "background-color": alpha(VIZ_PANEL, 0.72),
  color: SWING_CAPTION_COLOR,
  "border-color": VIZ_GRID,
} as const;

export function SwingScatterView(props: VisRenderProps & { embedded?: boolean; toolbarLeading?: JSX.Element }) {
  const [narrow, setNarrow] = createSignal(false);
  // Live chart instance handed up by SwingScatterCanvas; null before init / after dispose.
  const [chartInstance, setChartInstance] = createSignal<any>(null);
  const [hostSize, setHostSize] = createSignal<{ width: number; height: number } | null>(null);
  const [labelPositions, setLabelPositions] = createSignal<SwingLabelChipPosition[]>([]);
  let registeredChart: any = null;
  const resetView = () => {
    chartInstance()?.dispatchAction?.({ type: "restore" });
  };
  // Poll ticks deliver fresh arrays/objects even when nothing changed. Keep
  // the previous point set when the plotted content is identical so the
  // O(n log n) percentile/label passes (and everything downstream) skip.
  let pointsCache: { signature: string; value: ReturnType<typeof buildSwingPoints> } | undefined;
  const built = createMemo(() => {
    const rows = props.rows ?? [];
    const signature = swingPointsSignature(rows);
    if (pointsCache && pointsCache.signature === signature) return pointsCache.value;
    const value = buildSwingPoints(rows);
    pointsCache = { signature, value };
    return value;
  });
  // Poll ticks arrive as fresh arrays/objects even when nothing changed.
  // Rebuild the option only when a plotted value actually differs; identical
  // polls return the cached option reference, so setOption does not re-run.
  let optionCache: { signature: string; option: ReturnType<typeof buildSwingOption> } | null =
    null;
  const option = createMemo(() => {
    const rows = props.rows ?? [];
    const isNarrow = narrow();
    const signature =
      rows
        .map(
          (row) =>
            `${row.symbol}|${row.name ?? ""}|${row.logoid ?? ""}|${row.close}|${row.sma20}|${row.sma50}|${row.aboveSma50}|${row.perf1m}|${row.rsi}|${row.relativeVolume}|${row.pos52w}|${row.marketCapCr}`,
        )
        .join("\n") + `|${isNarrow ? "narrow" : "wide"}`;
    if (optionCache && optionCache.signature === signature) return optionCache.option;
    const next = buildSwingOption(rows, isNarrow);
    optionCache = { signature, option: next };
    return next;
  });
  const captionLayout = createMemo(() => swingQuadrantCaptionLayout(narrow()));
  // DOM overlay projection: convert each labelled datum's DISPLAY coords via
  // the live instance (convertToPixel respects the current dataZoom window),
  // add the builder centre offsets, clamp to the host. Recomputed when the
  // instance/host/option changes and on every ECharts 'finished' (zoom,
  // resize render, poll merge). No instance/converter (tests, mocks,
  // storybook) → no chips, never a crash.
  const recomputeLabelPositions = () => {
    const instance = chartInstance();
    const host = hostSize();
    if (!instance || !host || typeof instance.convertToPixel !== "function") {
      setLabelPositions([]);
      return;
    }
    try {
      setLabelPositions(
        projectSwingLabels(option().series[0].data, host, (value) =>
          instance.convertToPixel({ seriesIndex: 0 }, value),
        ),
      );
    } catch {
      setLabelPositions([]);
    }
  };
  const handleChartFinished = () => recomputeLabelPositions();
  createEffect(() => {
    chartInstance();
    hostSize();
    option();
    recomputeLabelPositions();
  });
  onCleanup(() => {
    try {
      registeredChart?.off?.("finished", handleChartFinished);
    } catch {
      // Instance already disposed by the canvas; nothing to unregister.
    }
    registeredChart = null;
  });
  const handleChartReady = (instance: any) => {
    if (registeredChart && registeredChart !== instance) {
      try {
        registeredChart.off?.("finished", handleChartFinished);
      } catch {
        // Previous instance already gone; registration hygiene only.
      }
    }
    registeredChart = instance ?? null;
    setChartInstance(instance ?? null);
    if (instance && typeof instance.on === "function") {
      try {
        instance.on("finished", handleChartFinished);
      } catch {
        // A mock/partial instance may refuse listeners; the effect above
        // still projects the initial positions.
      }
    }
    if (!instance) setLabelPositions([]);
  };
  const hasUnknown = createMemo(() => built().points.some((p) => p.aboveSma50 === null));
  const total = () => built().total;
  const countTitle = () =>
    `${built().points.length} of ${total().toLocaleString()} eligible rows plotted (missing close/SMA20/1M return excluded)`;

  const body = (
    <>
      <VisToolbar testId="swing-scatter-toolbar">
        <Show when={props.embedded && props.toolbarLeading}>{props.toolbarLeading}</Show>
        <Show when={!props.embedded}>
          <Text span size="xs" fw={600} c={VIZ_TEXT}>
            Extension × Strength
          </Text>
        </Show>
        <Box className="flex-1 min-w-0" />
        <button
          type="button"
          data-testid="swing-scatter-zoom-reset"
          aria-label="Reset zoom"
          title="Reset view"
          onClick={resetView}
          className="flex-shrink-0 whitespace-nowrap rounded-fin px-1 py-0.5 text-ui-micro cursor-pointer hover:bg-fin-surface-alt/60 focus-visible:outline-none focus-visible:ring-1"
          style={{ color: VIZ_MUTED }}
        >
          Reset view
        </button>
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          class="whitespace-nowrap"
          title={countTitle()}
          data-testid="swing-scatter-count"
        >
          {built().points.length} / {total()}
        </Text>
      </VisToolbar>

      <Show
        when={built().points.length > 0}
        fallback={
          <VisEmpty
            fill
            message="No SMA20 / 1M return data in the current filter."
            testId="swing-scatter-empty"
          />
        }
      >
        <Box className="relative flex flex-1 min-w-0 min-h-0 flex-col">
          <SwingScatterCanvas
            option={option()}
            labelChips={labelPositions()}
            onSymbolClick={props.onSymbolClick}
            onWidthChange={(width) => setNarrow(width <= SWING_NARROW_WIDTH)}
            onSizeChange={(size) => setHostSize(size)}
            onChartReady={handleChartReady}
          />
          {/* Null layout at narrow width: captions hidden so corner label
              piles are never covered by DOM chips (see the helper). Chip
              reads use optional chaining because effects may re-read the
              layout one tick before Show disposes them on the flip. */}
          <Show when={captionLayout()}>
            {(layout) => (
              <Box className="pointer-events-none absolute inset-0" data-testid="swing-scatter-quadrants">
                <Box
                  className={`${layout().topRight?.className ?? ""} rounded-fin border px-1.5 py-0.5`}
                  style={captionStyle}
                  data-testid="swing-scatter-quadrant-top-right"
                >
                  <Text span size="xs" fw={600} c={SWING_CAPTION_COLOR}>
                    {layout().topRight?.text}
                  </Text>
                </Box>
                <Box
                  className={`${layout().topLeft?.className ?? ""} rounded-fin border px-1.5 py-0.5`}
                  style={captionStyle}
                  data-testid="swing-scatter-quadrant-top-left"
                >
                  <Text span size="xs" fw={600} c={SWING_CAPTION_COLOR}>
                    {layout().topLeft?.text}
                  </Text>
                </Box>
                <Box
                  className={`${layout().bottomRight?.className ?? ""} rounded-fin border px-1.5 py-0.5`}
                  style={captionStyle}
                  data-testid="swing-scatter-quadrant-bottom-right"
                >
                  <Text span size="xs" fw={600} c={SWING_CAPTION_COLOR}>
                    {layout().bottomRight?.text}
                  </Text>
                </Box>
                <Box
                  className={`${layout().bottomLeft?.className ?? ""} rounded-fin border px-1.5 py-0.5`}
                  style={captionStyle}
                  data-testid="swing-scatter-quadrant-bottom-left"
                >
                  <Text span size="xs" fw={600} c={SWING_CAPTION_COLOR}>
                    {layout().bottomLeft?.text}
                  </Text>
                </Box>
              </Box>
            )}
          </Show>
        </Box>
      </Show>

      <ToolbarRow
        gap={8}
        wrap
        className="min-h-8 flex-shrink-0 border-t px-2 py-1"
        style={{ "border-color": VIZ_GRID }}
        data-testid="swing-scatter-legend"
      >
        <Box
          className="h-2 w-2 flex-shrink-0 rounded-full"
          style={{ background: VIZ_UP }}
          data-testid="swing-scatter-swatch-above"
        />
        <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap">
          above SMA50
        </Text>
        <Box
          className="h-2 w-2 flex-shrink-0 rounded-full"
          style={{ background: VIZ_DOWN }}
          data-testid="swing-scatter-swatch-below"
        />
        <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap">
          below SMA50
        </Text>
        <Show when={hasUnknown()}>
          <Box
            className="h-2 w-2 flex-shrink-0 rounded-full"
            style={{ background: VIZ_MUTED }}
            data-testid="swing-scatter-swatch-unknown"
          />
          <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap">
            SMA50 n/a
          </Text>
        </Show>
        <Text span size="xs" c={VIZ_MUTED} data-testid="swing-scatter-axis-note">
          x: extension vs SMA20 % (clamped ±15%) · y: 1M percentile · labels: extremes, ≤3 per corner
        </Text>
        <Text span size="xs" c={VIZ_MUTED} data-testid="swing-scatter-size-note">
          area ∝ √market cap{swingSizePeak(props.rows ?? []).capped ? " (scale capped at p90)" : ""}
        </Text>
        <Text span size="xs" c={VIZ_MUTED} data-testid="swing-scatter-excluded">
          excluded {built().excludedCount} · missing close/SMA20/1M return
        </Text>
      </ToolbarRow>
    </>
  );

  return props.embedded ? (
    <Box className="flex min-h-0 flex-1 flex-col" data-testid="swing-scatter-view">{body}</Box>
  ) : (
    <VisFrame testId="swing-scatter-view">{body}</VisFrame>
  );
}

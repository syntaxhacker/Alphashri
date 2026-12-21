/**
 * Market → Vis "52W proximity".
 *
 * Scatter (D3 gallery "Scatterplot", via ECharts): x is the signed gap of
 * close vs the stored 52W high, y is the 1D change, area is √market cap and
 * colour is the proximity band (at/above the high green → within 1% teal →
 * within 3% amber → far grey). The largest caps carry the RSI×ADX/Trend logo
 * overlay tiers; there are deliberately no text labels (Trend precedent —
 * the tooltip names the row on hover).
 *
 * Sign contract (verified in api/market_screen/snapshot.py):
 * `to_52w_high_pct` ships `signed_gap_pct_to_52w_high(high, close)` =
 * (close − high) / high × 100 — NEGATIVE below the high, 0 at the high,
 * positive above it. The brief's "gap" (percent below the high, positive)
 * is its negation, so plot x = −gapBelow = the shipped signed value itself:
 * the axis reads −20% … 0 with 0 (at the high) at the right edge and no
 * axis inversion of the shipped field. (The raw bulk
 * `distance_to_high_pct` carries the opposite, positive-below sign; this
 * view reads MarketRow fields only, never the bulk payload.)
 *
 * Exception — 20-day path on: mains for symbols whose candles were fetched
 * are recomputed on the ghosts' basis (latest candle close vs the 252-session
 * high strictly before it), so a trajectory's endpoint and its ghosts share
 * one basis instead of mixing the snapshot's incl-today TV high with candle
 * prior-252 gaps. Mains without fetched candles keep the snapshot gap; the
 * footer says so. TV's own 52-week window is not pinned in code, which is why
 * the candle basis — not a residue of it — is the aligned one.
 * Reference: https://observablehq.com/@d3/gallery (Scatterplot).
 */
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { Box, Text, ToolbarRow, typeSize } from "@/ui";
import {
  alpha,
  VIZ_BG,
  VIZ_CATEGORICAL,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_TEXT,
  VIZ_UP,
  WARNING,
} from "@/ui/palette";
import { contrastRatio } from "@/utils/contrast";
import { loadEchartsMini } from "@/utils/loadEcharts";
import { displaySymbol } from "@/config/tvSymbols";
import { hasLogo, logoUrl } from "@/config/logos";
import { fetchSymbolChart } from "@/api/chartPatterns";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import { VisEmpty, VisFrame, VisToolbar } from "./vis/VisFrame";
import { formatSignedPct, isFiniteNumber, robustScaleMax } from "./vis/visScale";

const EMPTY: MarketRow[] = [];

const finite = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** % below the 52W high (positive below, negative above) from the shipped signed gap. */
export function proximity52GapBelow(signedGap: number): number {
  // Normalize −0 at the high to +0 so points/tooltips never carry a negative zero.
  return signedGap === 0 ? 0 : -signedGap;
}

/** Plot x for a shipped signed gap: −gapBelow, so 0 (at high) sits at the right edge. */
export function proximity52X(signedGap: number): number {
  return signedGap;
}

export type Proximity52Band = "atHigh" | "within1" | "within3" | "far";

/** Band by distance below the high: at/above high, ≤1%, ≤3%, else far. */
export function proximity52Band(signedGap: number): Proximity52Band {
  const below = proximity52GapBelow(signedGap);
  if (below <= 0) return "atHigh";
  if (below <= 1) return "within1";
  if (below <= 3) return "within3";
  return "far";
}

/** Semantic proximity heat: green at the high, teal near, muted amber close, grey far. */
export function proximity52BandColor(signedGap: number): string {
  switch (proximity52Band(signedGap)) {
    case "atHigh":
      return VIZ_UP;
    case "within1":
      return VIZ_CATEGORICAL[3]!;
    case "within3":
      return WARNING;
    default:
      return VIZ_MUTED;
  }
}

export const PROXIMITY52_BANDS: ReadonlyArray<{ id: Proximity52Band; label: string; color: string }> =
  [
    { id: "atHigh", label: "at/above high", color: VIZ_UP },
    { id: "within1", label: "≤1% below", color: VIZ_CATEGORICAL[3]! },
    { id: "within3", label: "≤3% below", color: WARNING },
    { id: "far", label: ">3% below", color: VIZ_MUTED },
  ];

/**
 * Cap used for chart area and logo rank (₹ Cr). USD rows carry
 * marketCapUsdB with marketCapCr null (see MarketRow), so those convert at
 * ~₹8,300 Cr per $1B — Trend's factor; only relative ranking within one
 * universe matters. Local copy of Trend's trendCapOf (not refactored now).
 */
const USD_B_TO_CR = 8300;
export function proximity52CapOf(row: MarketRow): number | null {
  const cr = finite(row?.marketCapCr);
  if (cr !== null && cr > 0) return cr;
  const usdB = finite(row?.marketCapUsdB);
  if (usdB !== null && usdB > 0) return usdB * USD_B_TO_CR;
  return null;
}

/**
 * Robust bubble-radius peak: one mega-cap must not pin every other circle to
 * the minimum. No domination keeps the exact maximum, so normal data is
 * unchanged; the true cap stays on the point.
 */
export function proximity52SizePeak(rows: MarketRow[]): { peak: number; capped: boolean } {
  const eligible = (rows ?? []).filter(
    (row) =>
      row &&
      typeof row.symbol === "string" &&
      row.symbol.trim() !== "" &&
      row.etf !== true &&
      isFiniteNumber(row.to52wHighPct) &&
      isFiniteNumber(row.change),
  );
  const caps = eligible.map((row) => proximity52CapOf(row) ?? 0);
  const max = Math.max(0, ...caps);
  const peak = Math.max(0, robustScaleMax(caps) ?? 0);
  return { peak, capped: peak < max };
}

/**
 * Optional 20-day path (default off): ghosts at −5/−10/−20 sessions for the
 * nearest names. 300 daily bars leave ≥252 bars before the −20 session, so
 * each ghost's trailing high is a true 252-session high; shorter series fall
 * back to the available window and say so (see `shortHistory`).
 */
export const PROXIMITY52_PATH_LOOKBACK_BARS = 300;
export const PROXIMITY52_PATH_LIMIT = 120;
export const PROXIMITY52_PATH_MAX_GAP_BELOW = 10;
export const PROXIMITY52_PATH_WINDOW = 252;
export const PROXIMITY52_PATH_AGES = [5, 10, 20] as const;
export type Proximity52PathAge = (typeof PROXIMITY52_PATH_AGES)[number];
export const PROXIMITY52_GHOST_SIZE = 6;
export const PROXIMITY52_GHOST_ALPHA: Record<Proximity52PathAge, number> = {
  5: 0.5,
  10: 0.35,
  20: 0.2,
};

export function proximity52GhostAlpha(age: number): number {
  return PROXIMITY52_GHOST_ALPHA[age as Proximity52PathAge] ?? 0.2;
}

export interface Proximity52CandleLike {
  h: number;
  c: number;
}

export interface Proximity52GapAt {
  signedGap: number;
  gapBelow: number;
  change: number | null;
  close: number;
  trailingHigh: number;
  historyBars: number;
  shortHistory: boolean;
}

/** Max high over the `window` bars strictly before `index` (available window if fewer). */
export function proximity52TrailingHighBefore(
  candles: readonly Proximity52CandleLike[],
  index: number,
  window = PROXIMITY52_PATH_WINDOW,
): number | null {
  if (!Number.isFinite(index) || index <= 0) return null;
  const from = Math.max(0, Math.floor(index) - window);
  let max: number | null = null;
  for (let i = from; i < Math.min(index, candles.length); i += 1) {
    const high = candles[i]?.h;
    if (isFiniteNumber(high) && high > 0) max = max === null ? high : Math.max(max, high);
  }
  return max;
}

/** Gap vs the trailing high before session `index`, plus that session's close-to-close %. */
export function proximity52GapAt(
  candles: readonly Proximity52CandleLike[],
  index: number,
): Proximity52GapAt | null {
  const candle = candles[index];
  if (!candle || !isFiniteNumber(candle.c) || candle.c <= 0) return null;
  const trailingHigh = proximity52TrailingHighBefore(candles, index);
  if (trailingHigh === null || trailingHigh <= 0) return null;
  const prevClose = index > 0 ? candles[index - 1]?.c : null;
  const gapBelow = ((trailingHigh - candle.c) / trailingHigh) * 100;
  const historyBars = Math.max(0, Math.min(index, PROXIMITY52_PATH_WINDOW));
  return {
    signedGap: gapBelow === 0 ? 0 : -gapBelow,
    gapBelow,
    change:
      isFiniteNumber(prevClose) && prevClose > 0
        ? ((candle.c - prevClose!) / prevClose!) * 100
        : null,
    close: candle.c,
    trailingHigh,
    historyBars,
    shortHistory: historyBars < PROXIMITY52_PATH_WINDOW,
  };
}

export interface Proximity52GhostPoint {
  name: string;
  sym: string;
  symbol: string;
  symbolSize: number;
  value: [number, number];
  signedGap: number;
  gapBelow: number;
  change: number;
  age: Proximity52PathAge;
  historyBars: number;
  shortHistory: boolean;
  itemStyle: { color: string; opacity: number };
}

export interface Proximity52PathEntry {
  sym: string;
  ghosts: Proximity52GhostPoint[];
  /** Latest-candle gap on the ghost basis (prior-252 before the last candle). */
  currentGap: Proximity52GapAt | null;
  /** % below the trailing high 5 sessions ago (tooltip arrow), when computable. */
  gap5Below: number | null;
  shortHistory: boolean;
}

/** Ghosts + 5d-ago gap for one symbol from its daily candles (chronological). */
export function buildProximity52PathEntry(
  sym: string,
  candles: readonly Proximity52CandleLike[] | null | undefined,
): Proximity52PathEntry | null {
  const clean = (candles ?? []).filter(
    (candle) => candle && isFiniteNumber(candle.h) && candle.h > 0 && isFiniteNumber(candle.c) && candle.c > 0,
  );
  if (clean.length < 2) return null;
  const ghostFor = (age: Proximity52PathAge): Proximity52GhostPoint | null => {
    const gap = proximity52GapAt(clean, clean.length - 1 - age);
    if (!gap || gap.change === null) return null;
    return {
      name: sym,
      sym,
      symbol: "circle",
      symbolSize: PROXIMITY52_GHOST_SIZE,
      value: [gap.signedGap, gap.change],
      signedGap: gap.signedGap,
      gapBelow: gap.gapBelow,
      change: gap.change,
      age,
      historyBars: gap.historyBars,
      shortHistory: gap.shortHistory,
      itemStyle: { color: proximity52BandColor(gap.signedGap), opacity: proximity52GhostAlpha(age) },
    };
  };
  const ghosts = PROXIMITY52_PATH_AGES.flatMap((age) => {
    const ghost = ghostFor(age);
    return ghost ? [ghost] : [];
  });
  const gap5 = proximity52GapAt(clean, clean.length - 1 - 5);
  const currentGap = proximity52GapAt(clean, clean.length - 1);
  if (ghosts.length === 0 && !gap5 && !currentGap) return null;
  return {
    sym,
    ghosts,
    currentGap,
    gap5Below: gap5?.gapBelow ?? null,
    shortHistory:
      ghosts.some((ghost) => ghost.shortHistory) ||
      (gap5?.shortHistory ?? false) ||
      (currentGap?.shortHistory ?? false),
  };
}

/**
 * Recompute fetched mains on the ghost basis. The whole tuple (close, high,
 * gap) comes from the candle series so the endpoint shares one adjustment
 * regime with its ghosts; y stays the snapshot 1D change. Points without a
 * path entry keep their snapshot (TV-basis) gap untouched.
 */
export function applyProximity52PathBasis(
  points: readonly Proximity52Point[],
  pathBySym: ReadonlyMap<string, Proximity52PathEntry> | null | undefined,
): Proximity52Point[] {
  return points.map((point) => {
    const current = pathBySym?.get(point.sym)?.currentGap;
    if (!current || !isFiniteNumber(current.signedGap) || !(current.trailingHigh > 0)) {
      return point;
    }
    return {
      ...point,
      value: [current.signedGap, point.change] as [number, number],
      signedGap: current.signedGap,
      gapBelow: current.gapBelow,
      band: proximity52Band(current.signedGap),
      close: current.close,
      high52w: current.trailingHigh,
      itemStyle: { color: proximity52BandColor(current.signedGap) },
    };
  });
}

/** Nearest names by gap-below (at/above-high first), capped for the candle fetch fan-out. */
export function selectProximity52PathPoints(
  points: readonly Proximity52Point[],
  limit = PROXIMITY52_PATH_LIMIT,
  maxGapBelow = PROXIMITY52_PATH_MAX_GAP_BELOW,
): Proximity52Point[] {
  return [...points]
    .filter((point) => isFiniteNumber(point?.gapBelow) && point.gapBelow <= maxGapBelow)
    .sort(
      (a, b) =>
        a.gapBelow - b.gapBelow ||
        Math.abs(b.change) - Math.abs(a.change) ||
        a.sym.localeCompare(b.sym),
    )
    .slice(0, Math.max(0, limit));
}

export const PROXIMITY52_FIXED_SIZE = 10;
export const PROXIMITY52_POINT_MIN_SIZE = 7;
export const PROXIMITY52_POINT_MAX_SIZE = 26;
export const PROXIMITY52_CIRCLE_OPACITY = 0.85;
/** Logo overlay tiers mirror RSI×ADX/Trend: top 300 by cap, tiered sizes. */
export const PROXIMITY52_LOGO_LIMIT = 300;
export const PROXIMITY52_LOGO_LARGE_LIMIT = 40;
export const PROXIMITY52_LOGO_MID_LIMIT = 150;
export const PROXIMITY52_LOGO_SIZE_LARGE = 18;
export const PROXIMITY52_LOGO_SIZE_SMALL = 14;
export const PROXIMITY52_LOGO_SIZE_MIN = 11;
export const PROXIMITY52_LOGO_SIZE_LARGE_NARROW = 14;
export const PROXIMITY52_LOGO_SIZE_SMALL_NARROW = 10;
export const PROXIMITY52_LOGO_SIZE_MIN_NARROW = 8;
export const PROXIMITY52_NARROW_WIDTH = 480;

const clampNum = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

export function proximity52PointSize(cap: number | null | undefined, maxCap: number): number {
  if (!isFiniteNumber(cap) || cap <= 0) return PROXIMITY52_FIXED_SIZE;
  const peak = isFiniteNumber(maxCap) && maxCap > 0 ? maxCap : cap;
  return (
    PROXIMITY52_POINT_MIN_SIZE +
    (PROXIMITY52_POINT_MAX_SIZE - PROXIMITY52_POINT_MIN_SIZE) *
      Math.sqrt(clampNum(cap / peak, 0, 1))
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

export interface Proximity52Point {
  name: string;
  sym: string;
  symbol: string;
  symbolSize: number;
  cap: number | null;
  logoid: string | null;
  company: string;
  value: [number, number];
  /** Shipped signed gap: negative below the high, 0 at it, positive above. */
  signedGap: number;
  /** Percent below the high (positive below, negative above). */
  gapBelow: number;
  change: number;
  band: Proximity52Band;
  close: number | null;
  high52w: number | null;
  itemStyle: { color: string };
}

/**
 * Eligible rows become points; ETFs and rows without a finite gap or day
 * change are excluded and counted for the footer. Close/52W-high are
 * tooltip-only, so a missing leg degrades the tooltip text, never the plot.
 */
export function buildProximity52Points(rows: MarketRow[]): {
  points: Proximity52Point[];
  excludedCount: number;
  total: number;
} {
  const all = rows ?? EMPTY;
  const eligible = all.filter(
    (row) =>
      row &&
      typeof row.symbol === "string" &&
      row.symbol.trim() !== "" &&
      row.etf !== true &&
      isFiniteNumber(row.to52wHighPct) &&
      isFiniteNumber(row.change),
  );
  const sizePeak = proximity52SizePeak(eligible).peak;
  const points: Proximity52Point[] = eligible.map((row) => {
    const signedGap = row.to52wHighPct!;
    const cap = proximity52CapOf(row);
    return {
      name: row.symbol,
      sym: row.symbol,
      symbol: "circle",
      symbolSize: proximity52PointSize(cap, sizePeak),
      cap,
      logoid: safeLogoid(row.logoid),
      company:
        typeof row.name === "string" && row.name.trim() !== ""
          ? row.name
          : displaySymbol(row.symbol),
      value: [proximity52X(signedGap), row.change!],
      signedGap,
      gapBelow: proximity52GapBelow(signedGap),
      change: row.change!,
      band: proximity52Band(signedGap),
      close: finite(row.close),
      high52w: finite(row.high52w),
      itemStyle: { color: proximity52BandColor(signedGap) },
    };
  });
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

/** Axis extent snapped outward to `step`, always spanning 0 so the high line is visible. */
function proximity52AxisExtent(values: number[], step: number): [number, number] {
  const finiteValues = values.filter(isFiniteNumber);
  if (finiteValues.length === 0) return [-step, step];
  const lo = Math.min(0, ...finiteValues);
  const hi = Math.max(0, ...finiteValues);
  const snappedLo = Math.floor(lo / step) * step;
  const snappedHi = Math.ceil(hi / step) * step;
  if (snappedLo === snappedHi) return [snappedLo - step, snappedHi + step];
  return [snappedLo, snappedHi];
}

export const PROXIMITY52_X_AXIS_STEP = 5;
export const PROXIMITY52_X_WINDOW_MIN_POINTS = 20;
export const PROXIMITY52_X_WINDOW_FLOOR = 5;

// Linear-interpolation percentile over an ascending array — same convention
// as Trend's trendPercentileOfSorted (local copy; Trend is not refactored now).
function proximity52PercentileOfSorted(sorted: number[], p: number): number {
  const rank = p * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (rank - lo);
}

/**
 * Initial X zoom window: p2–p98 of the plotted signed gaps snapped outward
 * to the axis step, expanded to span 0 with a ±floor guard, then clamped
 * inside the full extent. Local copy of Trend's trendInitialXWindow pattern
 * on the signed-gap values (duplication accepted; Trend untouched now).
 */
export function proximity52InitialXWindow(
  values: readonly number[],
  fullExtent: readonly [number, number],
): [number, number] {
  const [fullLo, fullHi] = fullExtent;
  const sorted = values.filter(isFiniteNumber).slice().sort((a, b) => a - b);
  if (sorted.length < PROXIMITY52_X_WINDOW_MIN_POINTS) return [fullLo, fullHi];
  const snappedLo =
    Math.floor(proximity52PercentileOfSorted(sorted, 0.02) / PROXIMITY52_X_AXIS_STEP) *
    PROXIMITY52_X_AXIS_STEP;
  const snappedHi =
    Math.ceil(proximity52PercentileOfSorted(sorted, 0.98) / PROXIMITY52_X_AXIS_STEP) *
    PROXIMITY52_X_AXIS_STEP;
  const lo = Math.max(fullLo, Math.min(0, snappedLo, -PROXIMITY52_X_WINDOW_FLOOR));
  const hi = Math.min(fullHi, Math.max(0, snappedHi, PROXIMITY52_X_WINDOW_FLOOR));
  return lo < hi ? [lo, hi] : [fullLo, fullHi];
}

/**
 * Strip the seeded X window after the first setOption so poll merges keep
 * the user's live zoom (Trend/RSI×ADX precedent); Reset restores from the
 * first option, which keeps the clamped seed.
 */
export function withoutProximity52InitialXWindow(
  option: ReturnType<typeof buildProximity52Option>,
): ReturnType<typeof buildProximity52Option> {
  return {
    ...option,
    dataZoom: option.dataZoom.map((zoom) => {
      if ((zoom as { xAxisIndex?: number }).xAxisIndex !== 0) return zoom;
      const next: Record<string, unknown> = { ...(zoom as Record<string, unknown>) };
      delete next.startValue;
      delete next.endValue;
      return next;
    }),
  } as ReturnType<typeof buildProximity52Option>;
}

export const PROXIMITY52_MARK_LABEL_COLOR =
  contrastRatio(VIZ_MUTED, VIZ_PANEL) >= 4.5 ? VIZ_MUTED : VIZ_TEXT;

const formatPrice = (value: number | null): string =>
  value === null ? "n/a" : value.toLocaleString(undefined, { maximumFractionDigits: 2 });

/**
 * Pure ECharts option builder. Series 1 is every eligible row as a √cap
 * circle coloured by proximity band; series 2 is the logo overlay for the
 * PROXIMITY52_LOGO_LIMIT largest caps with a valid logoid (RSI×ADX tiers).
 */
export function buildProximity52Option(
  points: Proximity52Point[],
  narrow = false,
  path?: {
    ghosts?: readonly Proximity52GhostPoint[];
    pathBySym?: ReadonlyMap<string, Proximity52PathEntry>;
  },
) {
  const ghosts = path?.ghosts ?? [];
  const pathBySym = path?.pathBySym;
  // With a path map supplied, fetched mains are aligned to the ghost basis
  // before ranking/axes/tooltips read them; without one, points are verbatim.
  const data = pathBySym ? applyProximity52PathBasis(points ?? [], pathBySym) : (points ?? []);
  const logoSizeForRank = (rankIndex: number): number => {
    if (narrow) {
      if (rankIndex < PROXIMITY52_LOGO_LARGE_LIMIT) return PROXIMITY52_LOGO_SIZE_LARGE_NARROW;
      if (rankIndex < PROXIMITY52_LOGO_MID_LIMIT) return PROXIMITY52_LOGO_SIZE_SMALL_NARROW;
      return PROXIMITY52_LOGO_SIZE_MIN_NARROW;
    }
    if (rankIndex < PROXIMITY52_LOGO_LARGE_LIMIT) return PROXIMITY52_LOGO_SIZE_LARGE;
    if (rankIndex < PROXIMITY52_LOGO_MID_LIMIT) return PROXIMITY52_LOGO_SIZE_SMALL;
    return PROXIMITY52_LOGO_SIZE_MIN;
  };
  const rankedByCap = [...data].sort(
    (a, b) =>
      (b.cap ?? 0) - (a.cap ?? 0) ||
      Math.abs(b.change) - Math.abs(a.change) ||
      a.sym.localeCompare(b.sym),
  );
  const logoData: Proximity52Point[] = rankedByCap.flatMap((point, rankIndex) => {
    if (rankIndex >= PROXIMITY52_LOGO_LIMIT || !point.logoid) return [];
    let href: string;
    try {
      href = resolveLogoHref(point.logoid);
    } catch {
      return [];
    }
    if (!href) return [];
    return [{ ...point, symbol: "image://" + href, symbolSize: logoSizeForRank(rankIndex) }];
  });
  const plotGaps = [...data.map((point) => point.signedGap), ...ghosts.map((ghost) => ghost.signedGap)];
  const [xMin, xMax] = proximity52AxisExtent(plotGaps, PROXIMITY52_X_AXIS_STEP);
  const [xWindowLo, xWindowHi] = proximity52InitialXWindow(plotGaps, [xMin, xMax]);
  const [yMin, yMax] = proximity52AxisExtent(
    [...data.map((point) => point.change), ...ghosts.map((ghost) => ghost.change)],
    1,
  );
  const axisLabel = { color: VIZ_MUTED, fontSize: typeSize("micro") };
  const splitLine = { show: true, lineStyle: { color: VIZ_GRID, type: "dashed" as const } };
  const markLabel = {
    show: true,
    color: PROXIMITY52_MARK_LABEL_COLOR,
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
      formatter: (params: { data?: Proximity52Point }) => {
        const point = params?.data;
        if (!point || typeof point.signedGap !== "number") return "";
        let text =
          `<b>${escapeHtml(displaySymbol(point.sym))}</b> · ${escapeHtml(point.company)}` +
          `<br/>52W high gap ${formatSignedPct(point.signedGap)} · 1D ${formatSignedPct(point.change)}` +
          `<br/>Close ${formatPrice(point.close)} · 52W high ${formatPrice(point.high52w)}`;
        const path = pathBySym?.get(point.sym);
        if (path && isFiniteNumber(path.gap5Below)) {
          text +=
            `<br/>5d ago gap ${formatSignedPct(path.gap5Below!)} → now ${formatSignedPct(point.gapBelow)}` +
            ` (% below)`;
          text += path.shortHistory
            ? `<br/>Ghost and main gaps vs trailing available high (<252 bars before that session)`
            : `<br/>Ghost and main gaps vs trailing 252d high before that session`;
        }
        return text;
      },
    },
    xAxis: {
      type: "value",
      min: xMin,
      max: xMax,
      name: "Gap to 52W high % (0 = at high)",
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
        id: "proximity52-points",
        type: "scatter",
        data,
        itemStyle: { opacity: PROXIMITY52_CIRCLE_OPACITY },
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
                formatter: "52W high",
                position: "insideEndTop" as const,
                rotate: 0,
                align: "right" as const,
              },
            },
            { yAxis: 0, label: { show: false } },
          ],
        },
      },
      {
        id: "proximity52-logos",
        type: "scatter",
        data: logoData,
        z: 10,
        clip: false,
        label: { show: false },
        emphasis: { scale: 1.25 },
      },
      // Ghosts only when the path is on and fetches landed; omitting the
      // series keeps the OFF option identical to the pre-path chart.
      ...(ghosts.length > 0
        ? [
            {
              id: "proximity52-ghosts",
              type: "scatter",
              data: [...ghosts],
              silent: true,
              symbolSize: PROXIMITY52_GHOST_SIZE,
              z: 1,
              clip: false,
              label: { show: false },
              emphasis: { disabled: true },
            },
          ]
        : []),
    ],
  };
}

type Proximity52ClickParams = { data?: Proximity52Point };

/** Owns the ECharts instance; the option builder stays pure for tests. */
function Proximity52Canvas(props: {
  option: ReturnType<typeof buildProximity52Option>;
  onSymbolClick?: (symbol: string) => void;
  onWidthChange?: (width: number) => void;
  onChartReady?: (chart: any) => void;
}) {
  let chartEl: HTMLDivElement | undefined;
  let chart: any = null;
  let initialWindowApplied = false;
  let disposed = false;
  let resizeFrame = 0;
  let observer: ResizeObserver | null = null;

  const handleClick = (params: Proximity52ClickParams) => {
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
    chart?.setOption(initialWindowApplied ? withoutProximity52InitialXWindow(next) : next);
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
        data-testid="proximity52-chart-canvas"
        style={{ height: "100%", width: "100%" }}
      />
    </Box>
  );
}

export function Proximity52View(props: VisRenderProps & { embedded?: boolean; toolbarLeading?: JSX.Element }) {
  const [narrow, setNarrow] = createSignal(false);
  let chartInstance: any = null;
  const resetChartView = () => {
    chartInstance?.dispatchAction?.({ type: "restore" });
  };

  const built = createMemo(() => buildProximity52Points(props.rows ?? EMPTY));

  // 20-day path: default off; candles are fetched only while it is on and
  // cached per symbol+lookback so re-toggling never refetches.
  const [pathOn, setPathOn] = createSignal(false);
  const [pathLoading, setPathLoading] = createSignal(false);
  const [pathBySym, setPathBySym] = createSignal<ReadonlyMap<string, Proximity52PathEntry>>(
    new Map(),
  );
  const pathSelection = createMemo(() => selectProximity52PathPoints(built().points));
  const pathCache = new Map<string, Promise<Proximity52PathEntry | null>>();
  let pathFetchSeq = 0;
  onCleanup(() => {
    pathFetchSeq += 1;
  });

  const loadPathEntry = (
    point: Proximity52Point,
    market: "usa" | undefined,
  ): Promise<Proximity52PathEntry | null> => {
    const cacheKey = `${point.sym}|${PROXIMITY52_PATH_LOOKBACK_BARS}|${market ?? "india"}`;
    const cached = pathCache.get(cacheKey);
    if (cached) return cached;
    const pending = (async (): Promise<Proximity52PathEntry | null> => {
      try {
        const payload = await fetchSymbolChart(point.sym, "1D", {
          lookbackBars: PROXIMITY52_PATH_LOOKBACK_BARS,
          ...(market ? { market } : {}),
        });
        return buildProximity52PathEntry(point.sym, payload?.candles ?? []);
      } catch {
        return null;
      }
    })();
    pathCache.set(cacheKey, pending);
    return pending;
  };

  createEffect(() => {
    if (!pathOn()) return;
    const selected = pathSelection();
    const market = props.currency === "USD" ? ("usa" as const) : undefined;
    const seq = (pathFetchSeq += 1);
    setPathLoading(true);
    void Promise.allSettled(selected.map((point) => loadPathEntry(point, market))).then(
      (results) => {
        if (seq !== pathFetchSeq || !pathOn()) return;
        const next = new Map<string, Proximity52PathEntry>();
        for (const result of results) {
          if (result.status === "fulfilled" && result.value) {
            next.set(result.value.sym, result.value);
          }
        }
        setPathBySym(next);
        setPathLoading(false);
      },
    );
  });

  // Poll ticks arrive as fresh arrays; cache the option by a value signature
  // (Trend/RSI×ADX precedent) so identical polls do not re-run setOption.
  let optionCache: { signature: string; option: ReturnType<typeof buildProximity52Option> } | null =
    null;
  const chartOption = createMemo(() => {
    const points = built().points;
    const isNarrow = narrow();
    const on = pathOn();
    const entries = on ? [...pathBySym().values()] : [];
    const ghosts = entries.flatMap((entry) => entry.ghosts);
    const signature =
      points
        .map(
          (point) =>
            `${point.sym}|${point.company}|${point.logoid ?? ""}|${point.signedGap}|${point.change}|${point.cap ?? ""}|${point.close ?? ""}|${point.high52w ?? ""}`,
        )
        .join("\n") +
      `|${isNarrow ? "narrow" : "wide"}|${on ? "path" : "nopath"}` +
      ghosts
        .map((ghost) => `|${ghost.sym}|${ghost.age}|${ghost.value[0]}|${ghost.value[1]}`)
        .join("") +
      entries
        .map(
          (entry) =>
            `|5d:${entry.sym}:${entry.gap5Below ?? ""}:${entry.currentGap?.signedGap ?? ""}:${entry.shortHistory}`,
        )
        .join("");
    if (optionCache && optionCache.signature === signature) return optionCache.option;
    const option = buildProximity52Option(points, isNarrow, {
      ghosts: on ? ghosts : [],
      pathBySym: on ? pathBySym() : undefined,
    });
    optionCache = { signature, option };
    return option;
  });
  const countTitle = () =>
    `Plotted ${built().points.length} of ${built().total} rows; excluded ${built().excludedCount} ` +
    `(ETF, or missing 52W-high gap / 1D change).`;

  const body = (
    <>
      <VisToolbar testId="proximity52-toolbar">
        <Show when={props.embedded && props.toolbarLeading}>{props.toolbarLeading}</Show>
        <Show when={!props.embedded}>
          <Text span size="xs" fw={600} c={VIZ_TEXT}>
            52W proximity
          </Text>
        </Show>
        <Text span size="xs" c={VIZ_MUTED} className="hidden sm:inline whitespace-nowrap">
          0 = at 52W high · right edge
        </Text>
        <Box className="flex-1 min-w-0" />
        <button
          type="button"
          data-testid="proximity52-path-toggle"
          aria-pressed={pathOn()}
          title="Ghosts: where the nearest names sat 5, 10 and 20 sessions ago"
          onClick={() => setPathOn((on) => !on)}
          className="inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-fin border px-2 text-ui-micro font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-text"
          style={{
            "border-color": pathOn() ? VIZ_UP : VIZ_GRID,
            "background-color": pathOn() ? alpha(VIZ_UP, 0.18) : VIZ_PANEL,
            color: pathOn() ? VIZ_TEXT : VIZ_MUTED,
          }}
        >
          20-day path
        </button>
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          className="whitespace-nowrap"
          title={countTitle()}
          data-testid="proximity52-count"
        >
          {built().points.length} / {built().total}
        </Text>
      </VisToolbar>

      <Show
        when={built().points.length > 0}
        fallback={
          <VisEmpty
            fill
            message="No stocks with a 52W-high gap and 1D change in the current filter."
            testId="proximity52-empty"
          />
        }
      >
        <Proximity52Canvas
          option={chartOption()}
          onSymbolClick={props.onSymbolClick}
          onWidthChange={(width) => setNarrow(width <= PROXIMITY52_NARROW_WIDTH)}
          onChartReady={(instance) => {
            chartInstance = instance;
          }}
        />
      </Show>

      <ToolbarRow
        gap={8}
        wrap
        className="px-2 min-h-8 py-1 flex-shrink-0"
        style={{ "border-top": `1px solid ${VIZ_GRID}` }}
        data-testid="proximity52-footer"
      >
        <Text
          size="xs"
          c="dimmed"
          className="min-w-0 truncate"
          title={countTitle()}
          data-testid="proximity52-showing"
        >
          plotted {built().points.length} of {built().total}
        </Text>
        <Show when={built().excludedCount > 0}>
          <Text
            size="xs"
            c="dimmed"
            className="min-w-0 truncate"
            data-testid="proximity52-excluded"
          >
            excluded {built().excludedCount} · ETF or missing gap/1D change
          </Text>
        </Show>
        <Show when={pathOn()}>
          <Text
            size="xs"
            c="dimmed"
            className="min-w-0 truncate"
            data-testid="proximity52-path-note"
          >
            {pathLoading()
              ? `Ghosts: position 5/10/20 sessions ago · fetching ${pathSelection().length} nearest names…`
              : `Ghosts: position 5/10/20 sessions ago · fetched for ${pathBySym().size} nearest names · fetched mains+ghosts vs 252d-prior high (avail. if <252); others snapshot`}
          </Text>
        </Show>
        <Box className="flex-1 min-w-0" />
        <For each={PROXIMITY52_BANDS}>
          {(band) => (
            <Box className="flex items-center gap-1 shrink-0">
              <Box
                component="span"
                className="size-2 rounded-full"
                style={{ "background-color": band.color }}
              />
              <Text size="xs" c="dimmed" className="whitespace-nowrap">
                {band.label}
              </Text>
            </Box>
          )}
        </For>
        <Text size="xs" c="dimmed" className="whitespace-nowrap" data-testid="proximity52-size-note">
          area ∝ √market cap{proximity52SizePeak(props.rows ?? EMPTY).capped ? " (scale capped at p90)" : ""}
        </Text>
        <button
          type="button"
          data-testid="proximity52-zoom-reset"
          aria-label="Reset zoom"
          title="Reset view"
          onClick={resetChartView}
          className="h-6 shrink-0 whitespace-nowrap rounded border border-fin-border px-2 text-ui-micro font-semibold text-fin-text hover:text-fin-primary"
        >
          Reset view
        </button>
      </ToolbarRow>
    </>
  );

  return props.embedded ? (
    <Box className="flex min-h-0 flex-1 flex-col" data-testid="proximity52-view">{body}</Box>
  ) : (
    <VisFrame testId="proximity52-view">{body}</VisFrame>
  );
}

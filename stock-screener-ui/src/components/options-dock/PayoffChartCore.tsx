import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, untrack } from "solid-js";
import { Box, Text, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { loadEcharts } from "@/utils/loadEcharts";
import { formatNumber, formatNumberIN } from "@/utils/ui-helpers";
import { payoffCurve, probabilityOfProfit } from "@/utils/optionsMath";
import type { DockLeg } from "@/state/optionsDock";
import {
  AXIS_LINE,
  AXIS_TICK_OFF,
  CHART_BASE,
  CHART_LABEL_FONT_SIZE,
  TOOLTIP_BASE,
  axisLabelInk,
  boxSizingAvailable,
  disposeCanvasChart,
  hasChartArea,
  initCanvasChart,
  onWindowResize,
  setChartOption,
  useChartInk,
  type ChartSize,
} from "./charts/chartDefaults";
import { ivDecimalOrNaN, toOptionLegs } from "./charts/payoffMath";
import { splitPayoffSeries } from "./charts/payoffSeries";

/**
 * The shared payoff canvas: ECharts surface, guides and the four-cell footer.
 *
 * Owned here rather than in either host so the options dock and the F&O row
 * detail read the same curve, colours and numbers. `buildPayoff` stays pure and
 * exported so hosts/tests can assert the model without mounting a chart.
 *
 * Recompute gate: legs change, IV or DTE changes, or spot moves ≥ 0.05 %. A
 * 10 s frame patch that nudges spot by ₹2 on 24 000 must not re-run 241 points
 * × N legs — but an ATM-IV tick or an expiry switch must refresh POP/E[P&L]/±1σ.
 */
const SPOT_MOVE_EPSILON = 0.0005;
/** Half-width of the sampled spot window, in percent (10 = ±10 % of spot). */
const DEFAULT_WIDTH_PCT = 10;
/** Horizontal pixel budget for the y axis labels. */
const GRID_LEFT = 46;
/**
 * Six default y ticks at 12px stacked into an unreadable glyph column in the
 * payoff band. Four intervals leave ≥20px between labels at the shortest plot.
 */
export const PAYOFF_Y_SPLIT_NUMBER = 3;
/**
 * The 390 plot has room for roughly half that many rows: two intervals keep
 * adjacent 12px rupee labels apart instead of stacking them into one glyph run.
 * `axisLabel.hideOverlap` drops any stray tick that still collides.
 */
export const PAYOFF_Y_NARROW_SPLIT_NUMBER = 2;
/** Room above the plot for the 12px BE / guide captions painted on mark lines. */
export const PAYOFF_GRID_TOP = 26;
/**
 * The strike caption and the ±1σ caption can share an x when the guide sits at
 * the band edge. Give them separate rows instead of fighting over the same one.
 * 40 (not the 26 grid top) puts ±1σ below the top:2 (flat-vol) and top:16
 * (density) legend rows — at 26 its glyphs shared a row with them and stacked
 * under the DOM Prob title with ~6px leading. V286 measured ink: 6 blank
 * rows between density and σ (anchor offsets alone are not glyph gaps).
 */
export const SIGMA_LABEL_OFFSET_Y = 40;
/** Tick-label band under the plot. */
export const PAYOFF_GRID_BOTTOM = 20;
/**
 * Below this chart width the rotated strike captions share pixel rows and the
 * longer BE caption overprints the strike tick, so they yield to the footer.
 */
const NARROW_CHART_WIDTH = 900;

function isNarrowChart(el: HTMLElement | undefined): boolean {
  // Measured from the canvas when it has a box; happy-dom and pre-layout short
  // circuits fall back to the viewport, which is what drives E2E captures.
  const width = el?.clientWidth || window.innerWidth;
  return width > 0 && width < NARROW_CHART_WIDTH;
}

/** Only used when a host has no expiry to quote; that host hides the ±1σ cell. */
const FALLBACK_DTE_YEARS = 7 / 365;

export interface PayoffSnapshot {
  points: { spot: number; pnl: number }[];
  breakevens: number[];
  maxProfit: number | null;
  maxLoss: number | null;
  netPremium: number;
  pop: number;
  expectedPnl: number;
  sigma: number;
}

/** A vertical strike annotation supplied by a host (leg strikes, max pain). */
export interface PayoffGuide {
  x: number;
  color: string;
  dash: "dotted" | "dashed" | "solid";
  label: string;
}

/**
 * The labelled strike guides are shared by the payoff and probability hosts:
 * both pictures must name the same strikes, or the same basket reads differently
 * depending on the tab. Duplicate strikes collapse to one line.
 */
export function legGuides(legs: readonly DockLeg[]): PayoffGuide[] {
  const out: PayoffGuide[] = [];
  const seen = new Set<string>();
  for (const leg of legs) {
    const key = `${leg.type}|${leg.strike}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      x: leg.strike,
      color: leg.type === "CE" ? palette.INFO : palette.WARNING,
      dash: "dotted",
      label: `${leg.type} ${formatNumberIN(leg.strike)}`,
    });
  }
  return out;
}

function legSignature(legs: DockLeg[]): string {
  return legs.map((leg) => `${leg.key}|${leg.side}|${leg.lots}|${leg.lotSize}|${leg.premium}`).join(";");
}

/** Pure: the panel, the row detail and their tests all call this. */
export function buildPayoff(
  legs: DockLeg[],
  spot: number,
  iv: number,
  dteYears: number,
  opts: { widthPct?: number } = {},
): PayoffSnapshot | null {
  if (legs.length === 0 || !(spot > 0)) return null;
  const pure = toOptionLegs(legs);
  // The public `widthPct` is a percentage (10 = ±10 %); payoffCurve wants a
  // fraction. Omitting it keeps the model's own default, so every existing host
  // samples exactly the same window as before.
  const curve = payoffCurve(
    pure,
    spot,
    opts.widthPct != null ? { widthPct: opts.widthPct / 100 } : undefined,
  );
  const probability = probabilityOfProfit(pure, spot, iv, dteYears);
  return {
    points: curve.points,
    breakevens: curve.breakevens,
    maxProfit: curve.maxProfit,
    maxLoss: curve.maxLoss,
    netPremium: curve.netPremium,
    pop: probability.pop,
    expectedPnl: probability.expectedPnl,
    sigma: probability.sigma,
  };
}

export function formatPop(value: number): string {
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : "—";
}

/** Breathing room past each plotted extreme, as a share of that extreme. */
export const PAYOFF_Y_PAD_FRACTION = 0.08;

/**
 * Padded rupee domain for the payoff axis, derived ONLY from the plotted
 * points (the same array the series render). An unbounded basket (long
 * call) ends at the sampled window's maximum, so ECharts' auto domain put
 * the line endpoint on the plot's top edge — the curve read as clipped;
 * padding keeps it inside. Two inputs used to inflate the top gridline and
 * are gone: the scaled density peak (a theoretical-maxProfit datum the
 * sampled window may never reach) and a symmetric pad of 8% of the full
 * range (a deep-debit structure pushed the top a range's worth above its
 * curve max). Each side now pads by 8% of its own extreme's magnitude from
 * zero — breakeven is the natural origin for a payoff — falling back to 8%
 * of range on a side that never crosses zero, so the domain always extends
 * past the curve extremes and a zero crossing (breakeven dots at y=0) stays
 * inside the plot. Never clamped to include zero as an extreme either,
 * which stretched an all-profit plateau across the bottom. A flat curve
 * pads by 8% of its level (minimum ₹1), keeping a flat zero curve on ±₹1.
 */
export function payoffYDomain(values: readonly number[]): { min: number; max: number } {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return { min: -1, max: 1 };
  const rawMin = Math.min(...finite);
  const rawMax = Math.max(...finite);
  const range = rawMax - rawMin;
  if (range === 0) {
    const pad = Math.max(1, Math.abs(rawMax) * PAYOFF_Y_PAD_FRACTION);
    return { min: Math.floor(rawMin - pad), max: Math.ceil(rawMax + pad) };
  }
  const padHigh = rawMax > 0 ? rawMax * PAYOFF_Y_PAD_FRACTION : range * PAYOFF_Y_PAD_FRACTION;
  const padLow = rawMin < 0 ? Math.abs(rawMin) * PAYOFF_Y_PAD_FRACTION : range * PAYOFF_Y_PAD_FRACTION;
  return { min: Math.floor(rawMin - padLow), max: Math.ceil(rawMax + padHigh) };
}

function signedCompact(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "∞";
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${sign}${formatNumber(Math.abs(value))}`;
}

function emptySnapshot(): PayoffSnapshot {
  return {
    points: [],
    breakevens: [],
    maxProfit: null,
    maxLoss: null,
    netPremium: 0,
    pop: Number.NaN,
    expectedPnl: Number.NaN,
    sigma: Number.NaN,
  };
}

/** Optional, additive visuals for hosts that want a richer probability canvas. */
export interface PayoffVisuals {
  /** Wash the plot green above zero and red below it (on top of the split series). */
  shadeProfitLoss?: boolean;
  /** Labelled breakeven lines. Omit to keep the unlabelled payoff-canvas lines. */
  breakevens?: number[];
  /** Shaded expected-move window with a `±1σ` caption. */
  sigmaBand?: [number, number] | null;
}

function buildOption(
  snapshot: PayoffSnapshot,
  spot: number,
  iv: number,
  density: { spot: number; prob: number }[],
  mutedInk: string,
  guides: PayoffGuide[] = [],
  visuals: PayoffVisuals = {},
  narrow = false,
) {
  const split = splitPayoffSeries(snapshot.points, visuals.breakevens ?? snapshot.breakevens);
  // The axis domain is computed here, from the plotted points only, because
  // the density bell below shares this axis and must be scaled inside it.
  const yDomain = payoffYDomain(snapshot.points.map((point) => point.pnl));
  const maxProb = density.reduce((max, cell) => Math.max(max, cell.prob), 0);
  // An unbounded basket has no maxProfit: falling back to ₹1 collapsed the
  // density to a flat zero line while its label still rendered. Scale from
  // the plotted payoff high instead so the bell keeps a visible height.
  // The scale is then capped inside the domain: the theoretical maxProfit
  // can exceed the sampled window max, and an uncapped bell clipped flat
  // against the plot top. The domain itself never stretches for the bell.
  const plottedHigh = snapshot.points.reduce((max, point) => Math.max(max, point.pnl), 0);
  const scaleBase = snapshot.maxProfit ?? (plottedHigh > 0 ? plottedHigh : (snapshot.maxLoss ?? -1));
  const densityCap = yDomain.max > 0 ? yDomain.max * 0.98 : Number.POSITIVE_INFINITY;
  const scale = Math.min(Math.max(0.15, Math.abs(scaleBase)), densityCap);
  const densityAt = (x: number): number => {
    if (density.length === 0) return 0;
    let best = density[0];
    for (let i = 1; i < density.length; i += 1) {
      if (Math.abs(density[i].spot - x) < Math.abs(best.spot - x)) best = density[i];
    }
    return maxProb > 0 ? (best.prob / maxProb) * scale : 0;
  };
  // One value per category: the split axis has an extra breakeven column, so a
  // raw density array would shift every point after the crossing by one column.
  const densityValues = split.xs.map(densityAt);
  const densityPeak = densityValues.reduce((max, value) => Math.max(max, value), 0);
  // The density caption must not float over a series that renders flat: no
  // density rows, no probability mass, or a peak that rounds away to zero.
  const showDensity = maxProb > 0 && density.length > 0 && densityPeak >= 1;
  const spotLabel = Math.round(spot).toString();
  // Two series over one grid: both meet at the exact breakeven inserted by
  // `splitPayoffSeries`, so the crossing is continuous instead of a one-sample
  // hole that read as "profit starts at zero on the strike".
  const profit = split.profit;
  const loss = split.loss;

  // The ±1σ markArea caption yields at narrow widths (its footer cell carries
  // the value); the horizontal BE/spot/strike captions below stay, staggered.
  const showCaptions = !narrow;
  // The breakeven is a single horizontal caption, so it stays legible at 390.
  // Caption distance tiers by role (leg > BE > spot > max-pain), 18px pitch
  // over the 10px glyphs so same-x captions never share a baseline.
  const GUIDE_LABEL_ROWS = [2, 20, 38, 56];
    const labelledBe = visuals.breakevens != null;
  const beSource = visuals.breakevens ?? snapshot.breakevens;
  // Approximate the pixel gap from the sampled x domain: two BE captions
  // closer than 24px overprint each other, so the later one yields.
  const xFirst = Number(split.xs[0] ?? 0);
  const xLast = Number(split.xs[split.xs.length - 1] ?? 0);
  const xSpan = xLast - xFirst || 1;
  const assumedPlotWidth = narrow ? 300 : 520;
  let lastLabelPx = Number.NEGATIVE_INFINITY;
  const beLines = beSource.map((be) => {
    const px = ((be - xFirst) / xSpan) * assumedPlotWidth;
    const showLabel = labelledBe && px - lastLabelPx >= 24;
    if (showLabel) lastLabelPx = px;
    // A BE caption near the right edge would spill past the plot reading
    // left-to-right; flip it to read left from the guide so it stays inside.
    const nearRight = px > assumedPlotWidth - 96;
    return {
      xAxis: Math.round(be).toString(),
      lineStyle: { color: palette.WARNING, width: 1, type: "dotted" },
      ...(showLabel
        ? {
            label: {
              show: true,
              formatter: `BE ₹${Math.round(be).toLocaleString("en-IN")}`,
              color: mutedInk,
              fontSize: CHART_LABEL_FONT_SIZE,
              fontFamily: palette.MONO,
              // Inside the plot: `end` painted the caption above the canvas when
              // the guide sat near the top of a short payoff band. Horizontal:
              // ECharts rotates an x-markLine caption 90°, which printed it over
              // the guide line and made the digits hard to read.
              position: "insideEndTop" as const,
              rotate: 0,
              // Start at the guide and read right: centring printed the line
              // through the middle of the value. Second row clears the P(S) label.
              align: (nearRight ? "right" : "left") as "left" | "right",
              // Halo: the density bell curves through this row and struck
              // through unbacked glyphs at 1600.
              backgroundColor: palette.SURFACE,
              padding: [1, 3],
              borderRadius: 2,
              // Tier 1 (BE's own row): leg captions take tier 0, spot tier 2,
              // max-pain tier 3 — distinct baselines even at a shared strike.
              offset: [nearRight ? -6 : 6, GUIDE_LABEL_ROWS[1]],
            },
          }
        : labelledBe
          ? { label: { show: false } }
          : {}),
    };
  });

  // Spot/strike captions are pinned flat (rotate: 0, like the BE labels above)
  // instead of ECharts' default rotated markLine text, which clipped at the
  // plot top. They are staggered over fixed rows and flipped to read left
  // from the guide near the right edge (mirroring the BE flip), so a spot and
  // strike ~15px apart never share a row and a caption cannot spill off the
  // plot at narrow widths. A caption with no free row is suppressed; its
  // line and the chips/footer identities remain.
  const placedLabels: { row: number; start: number; end: number }[] = [];
  const labelWidth = (text: string) => text.length * 7 + 8;
  if (labelledBe) {
    for (const be of beSource) {
      const px = ((be - xFirst) / xSpan) * assumedPlotWidth;
      const width = labelWidth(`BE ₹${Math.round(be).toLocaleString("en-IN")}`);
      const start = px > assumedPlotWidth - 96 ? px - 6 - width : px + 6;
      placedLabels.push({ row: 1, start, end: start + width });
    }
  }
  const placedGuideLabels = new Map<string, { offsetY: number; align: "left" | "right" }>();
  // Allocate in role order (leg > BE > spot > max-pain; BE pre-registered
  // at tier 1 above) so a spot strike shared by leg/BE/spot/MP captions
  // lands on four distinct baselines. Each candidate prefers its role
  // tier, then falls back to any free row at that x.
  type GuideRole = "leg" | "spot" | "mp";
  const roleRank: Record<GuideRole, number> = { leg: 0, spot: 1, mp: 2 };
  const preferredRowOf = (role: GuideRole): number => (role === "leg" ? 0 : role === "spot" ? 2 : 3);
  const guideCandidates: { key: string; text: string; value: number; role: GuideRole }[] = [
    { key: "spot", text: "Spot", value: spot, role: "spot" as GuideRole },
    ...guides.map((guide, index) => {
      const text = guide.label || "Strike";
      return {
        key: `guide:${index}`,
        text,
        value: guide.x,
        // The max-pain guide is the only "MP"-labelled guide (ProbPanel).
        role: (text === "MP" ? "mp" : "leg") as GuideRole,
      };
    }),
  ].sort((a, b) => roleRank[a.role] - roleRank[b.role] || a.value - b.value);
  for (const candidate of guideCandidates) {
    if (!Number.isFinite(candidate.value) || !candidate.text) continue;
    const px = ((candidate.value - xFirst) / xSpan) * assumedPlotWidth;
    if (!Number.isFinite(px) || px < 0 || px > assumedPlotWidth) continue;
    const width = labelWidth(candidate.text);
    const alignRight = px + 6 + width > assumedPlotWidth;
    const start = alignRight ? px - 6 - width : px + 6;
    const end = start + width;
    if (start < 0) continue;
    let row = -1;
    const rowOrder = [preferredRowOf(candidate.role), 0, 1, 2, 3].filter(
      (value, index, all) => all.indexOf(value) === index,
    );
    for (const rowIndex of rowOrder) {
      const taken = placedLabels.some(
        (placed) => placed.row === rowIndex && start < placed.end + 4 && end + 4 > placed.start,
      );
      if (!taken) {
        row = rowIndex;
        break;
      }
    }
    if (row < 0) continue;
    placedLabels.push({ row, start, end });
    placedGuideLabels.set(candidate.key, {
      offsetY: GUIDE_LABEL_ROWS[row],
      align: alignRight ? "right" : "left",
    });
  }
  const verticalGuideLabel = (key: string, text: string, color: string) => {
    const placed = placedGuideLabels.get(key);
    if (!placed) return { show: false };
    return {
      show: true,
      formatter: text,
      color,
      fontSize: CHART_LABEL_FONT_SIZE,
      fontFamily: palette.MONO,
      position: "insideEndTop" as const,
      rotate: 0,
      align: placed.align,
      offset: [placed.align === "right" ? -6 : 6, placed.offsetY],
      // Same halo as the BE captions: guide text must not sit under the bell.
      backgroundColor: palette.SURFACE,
      padding: [1, 3],
      borderRadius: 2,
    };
  };

  const markLineData: any[] = [
    { yAxis: 0, lineStyle: { color: palette.TEXT_MUTED, width: 1, type: "dashed" } },
    ...beLines,
    {
      xAxis: spotLabel,
      lineStyle: { color: palette.INFO, width: 1, type: "solid" },
      label: verticalGuideLabel("spot", "Spot", palette.INFO),
    },
    ...guides.map((guide, index) => ({
      xAxis: Math.round(guide.x).toString(),
      lineStyle: { color: guide.color, width: 1, type: guide.dash },
      label: verticalGuideLabel(`guide:${index}`, guide.label || "Strike", guide.color),
    })),
  ];
  const markLine = {
    silent: true,
    symbol: "none",
    label: { show: false },
    data: markLineData,
  };

  const markAreaData: any[] = [];
  if (visuals.shadeProfitLoss) {
    const pnls = snapshot.points.map((point) => point.pnl);
    const high = Math.max(0, ...pnls) || 1;
    const low = Math.min(0, ...pnls) || -1;
    markAreaData.push([
      { yAxis: 0, itemStyle: { color: palette.alpha(palette.POSITIVE, 0.08) } },
      { yAxis: high },
    ]);
    markAreaData.push([
      { yAxis: low, itemStyle: { color: palette.alpha(palette.NEGATIVE, 0.08) } },
      { yAxis: 0 },
    ]);
  }
  const band = visuals.sigmaBand;
  if (band && Number.isFinite(band[0]) && Number.isFinite(band[1]) && band[1] > band[0]) {
    markAreaData.push([
      {
        xAxis: Math.round(band[0]).toString(),
        itemStyle: { color: palette.alpha(palette.INFO, 0.08) },
        label: {
          // Keep the band and its boundaries everywhere; below 900px the
          // caption shares the short plot with the tick labels and the guide
          // numbers, and the footer cell already carries the ±1σ value.
          show: showCaptions,
          formatter: "±1σ",
          color: mutedInk,
          fontSize: CHART_LABEL_FONT_SIZE,
          fontFamily: palette.MONO,
          // A markArea with only x bounds spans the canvas including the grid
          // margin, so anchor below the top margin instead of at y=0 where the
          // caption was half-clipped at 1600.
          position: "insideTopLeft",
          offset: [4, SIGMA_LABEL_OFFSET_Y],
        },
      },
      { xAxis: Math.round(band[1]).toString() },
    ]);
  }

  // (yDomain was computed above from the plotted points, before the
  // density bell was scaled inside it.)

  return {
    ...CHART_BASE,
    // 20px of bottom room: the tick labels sit under the plot and the footer
    // band starts on the next pixel, so they must not be painted on top of it.
    // `containLabel` keeps the 10px ticks inside the grid box instead of letting
    // them overflow the 46px left gutter and get clipped by the band edge.
    grid: {
      left: GRID_LEFT,
      right: 8,
      top: PAYOFF_GRID_TOP,
      bottom: PAYOFF_GRID_BOTTOM,
      containLabel: true,
    },
    tooltip: { ...TOOLTIP_BASE, trigger: "axis" },
    xAxis: {
      type: "category",
      data: split.xs.map((value) => String(value)),
      axisLine: AXIS_LINE,
      axisTick: AXIS_TICK_OFF,
      axisLabel: {
        ...axisLabelInk(mutedInk),
        margin: 4,
        // The first strike tick shares the corner with the lowest ₹ tick.
        showMinLabel: false,
        interval: Math.max(0, Math.floor(split.xs.length / 6)),
      },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      min: yDomain.min,
      max: yDomain.max,
      axisLine: { show: false },
      axisTick: AXIS_TICK_OFF,
      // A payoff axis without a unit reads as an abstract number; the tick
      // formatter carries ₹ while staying compact enough for the left gutter.
      axisLabel: {
        ...axisLabelInk(mutedInk),
        // The lowest ₹ tick lands in the same bottom-left corner as the first
        // strike tick; the zero line carries the meaning there.
        showMinLabel: false,
        formatter: (value: number) => `₹${formatNumber(value)}`,
        ...(narrow ? { hideOverlap: true } : {}),
      },
      splitNumber: narrow ? PAYOFF_Y_NARROW_SPLIT_NUMBER : PAYOFF_Y_SPLIT_NUMBER,
      splitLine: { lineStyle: { type: "dotted", color: palette.AXIS_SPLIT } },
    },
    series: [
      {
        name: "P&L at expiry",
        type: "line",
        data: profit,
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 1.5, color: palette.POSITIVE },
        itemStyle: { color: palette.POSITIVE },
        areaStyle: { color: palette.alpha(palette.POSITIVE, 0.22), origin: 0 },
        z: 3,
      },
      {
        name: "P&L at expiry",
        type: "line",
        data: loss,
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 1.5, color: palette.NEGATIVE },
        itemStyle: { color: palette.NEGATIVE },
        areaStyle: { color: palette.alpha(palette.NEGATIVE, 0.22), origin: 0 },
        z: 3,
      },
      {
        // Guides ride their own empty series: attached to either half they would
        // vanish on a basket that is entirely profit or entirely loss.
        name: "guides",
        type: "line",
        data: [],
        showSymbol: false,
        silent: true,
        markLine,
        z: 3,
      },
      // Additive wash/band series: absent by default so the payoff canvas keeps
      // its exact series shape, present only when a host opts into the visuals.
      ...(markAreaData.length
        ? [
            {
              name: "prob-bands",
              type: "line",
              data: [],
              showSymbol: false,
              silent: true,
              markArea: { silent: true, data: markAreaData },
              z: 0,
            },
          ]
        : []),
      {
        name: "P(S)",
        type: "line",
        data: densityValues.map((value) => Math.round(value)),
        showSymbol: false,
        // A 1px outline traces the bell over the translucent payoff fills;
        // the area-only wash (width 0) was indistinguishable from them.
        lineStyle: { width: 1, color: palette.INFO },
        areaStyle: { color: palette.alpha(palette.INFO, 0.1) },
        silent: true,
        z: 1,
      },
    ],
    // `flat vol` is a disclosure, not a decoration: POP below is computed at the
    // supplied IV, so the canvas says which σ the number came from. Top-right,
    // in the empty corner — the bottom band belongs to the x-axis tick labels.
    graphic: [
      // No IV quote: the disclosure is omitted entirely, never printed as a
      // placeholder (`flat vol —%`).
      ...(Number.isFinite(iv) && iv > 0
        ? [
            {
              type: "text",
              right: 8,
              top: 2,
              style: {
                text: `flat vol ${(iv * 100).toFixed(1)}%`,
                fill: mutedInk,
                fontSize: CHART_LABEL_FONT_SIZE,
                fontFamily: palette.MONO,
              },
            },
          ]
        : []),
      ...(showDensity
        ? [
            {
              type: "text",
              // Top-right inside the plot, under the flat-vol disclosure:
              // containLabel expands the LEFT tick gutter for widest ticks
              // (₹1.8L-class), so any left-anchored caption (48, then 72)
              // still grazes the top tick glyphs. The right edge has no
              // axis labels, so right-anchored placement clears widest
              // ticks by construction at any scale.
              right: 8,
              top: 16,
              style: {
                // A probability density shares the rupee axis, so it must be
                // named as scaled rather than read as a second P&L series.
                text: "P(S) density · scaled",
                fill: palette.INFO,
                fontSize: CHART_LABEL_FONT_SIZE,
                fontFamily: palette.MONO,
              },
            },
          ]
        : []),
    ],
  };
}

export function PayoffChartCore(props: {
  legs: DockLeg[];
  spot: number;
  /** ATM IV as a decimal fraction (0.138 = 13.8 %), not vol points. */
  iv?: number;
  /**
   * Years to expiry. Omit when the host has no expiry: the model uses a
   * 7/365 fallback and the ±1σ footer cell is hidden rather than fabricated.
   */
  dteYears?: number;
  /** Fixed canvas height (the row detail uses 180); otherwise fill the flex parent. */
  height?: number;
  /** Half-width of the sampled spot window, in percent (default 10 = ±10 %). */
  widthPct?: number;
  footer?: boolean;
  "data-testid"?: string;
  /** Lets a host surface the computed POP in its own header without a second recompute. */
  onSnapshot?: (snapshot: PayoffSnapshot | null) => void;
  /** Extra vertical strike lines (leg strikes, max pain) drawn above the curve. */
  guides?: PayoffGuide[];
  /** Additive probability visuals; omitted on the PAYOFF tab, so its canvas is unchanged. */
  shadeProfitLoss?: boolean;
  breakevens?: number[];
  sigmaBand?: [number, number] | null;
  /**
   * Backend ±1σ range in points for the loaded chain (from
   * `OptionDockChain.expectedMove`). Wins over the local snapshot σ
   * (lane-10 backend-wins precedence); the snapshot σ is the fallback only
   * when this is absent/NaN/non-positive.
   */
  expectedMove?: number | null;
}) {
  let chartEl: HTMLDivElement | undefined;
  let chart: any = null;
  let lib: any = null;
  let disposed = false;
  let resizeObserver: ResizeObserver | undefined;
  /** Last positive content-box size delivered by the observer. */
  let lastSize: ChartSize | undefined;
  /**
   * Real browsers deliver ResizeObserver entries, so init waits for a positive
   * measurement. Measurement-less DOM shims (happy-dom) never deliver one, so
   * they must not block on a size that cannot be observed.
   */
  let requiresMeasuredSize = false;

  /** Reading the scheme here repaints the canvas labels when the theme flips. */
  const chartMuted = useChartInk();

  let lastSignature = "";
  let lastSpot = 0;
  const [snapshot, setSnapshot] = createSignal<PayoffSnapshot | null>(null);
  const [density, setDensity] = createSignal<{ spot: number; prob: number }[]>([]);

  const ivDecimal = () => ivDecimalOrNaN(props.iv);
  const dteYears = () => props.dteYears ?? FALLBACK_DTE_YEARS;

  const recompute = (force: boolean) => {
    const legs = props.legs;
    const spot = props.spot;
    const iv = ivDecimal();
    const dte = dteYears();
    const widthPct = props.widthPct ?? DEFAULT_WIDTH_PCT;
    // IV and DTE are not subject to the spot epsilon: an ATM-IV tick or an
    // expiry switch must refresh POP/E[P&L]/±1σ even when spot has not moved.
    // The range is part of the signature so a slider change re-samples the curve.
    const signature = `${legSignature(legs)}|${iv}|${dte}|${widthPct}`;
    const moved = Math.abs(spot - lastSpot) / Math.max(spot, 1);
    if (!force && signature === lastSignature && moved < SPOT_MOVE_EPSILON) return;
    lastSignature = signature;
    lastSpot = spot;

    if (legs.length === 0 || !(spot > 0)) {
      setSnapshot(null);
      setDensity([]);
      props.onSnapshot?.(null);
      return;
    }
    const next = buildPayoff(legs, spot, iv, dte, { widthPct });
    setSnapshot(next);
    setDensity(next ? probabilityOfProfit(toOptionLegs(legs), spot, iv, dte).density : []);
    props.onSnapshot?.(next);
  };

  createEffect(() => {
    // Read every input explicitly so the effect re-runs on a real change and the
    // gate above decides whether the arithmetic actually happens.
    void props.legs;
    void props.spot;
    void props.iv;
    void props.dteYears;
    void props.widthPct;
    recompute(false);
  });

  const paint = () => {
    const current = snapshot();
    const guides = props.guides ?? [];
    // Read the additive visual props so a change to them repaints the canvas.
    const shadeProfitLoss = props.shadeProfitLoss;
    const breakevens = props.breakevens;
    const sigmaBand = props.sigmaBand;
    // The theme ink is a real dependency so a scheme flip repaints the labels.
    const ink = chartMuted();
    if (!chart || !current) return;
    // Spot/IV are read untracked: a sub-epsilon tick leaves `snapshot` alone, so
    // the canvas must not repaint just because a raw frame field moved. A real
    // move (or an IV/DTE change) always publishes a new snapshot first.
    untrack(() => {
      setChartOption(
        chart,
        buildOption(current, props.spot, ivDecimal(), density(), ink, guides, {
          shadeProfitLoss,
          breakevens,
          sigmaBand,
        }, isNarrowChart(chartEl)),
      );
    });
  };

  onMount(() => {
    const el = chartEl;
    if (!el) return;

    requiresMeasuredSize = typeof ResizeObserver !== "undefined" && boxSizingAvailable();

    /** First paint after init: merge mode keeps the axis annotations. */
    const initialPaint = () => {
      if (!chart) return;
      setChartOption(
        chart,
        buildOption(
          snapshot() ?? emptySnapshot(),
          props.spot,
          ivDecimal(),
          density(),
          chartMuted(),
          props.guides ?? [],
          {
            shadeProfitLoss: props.shadeProfitLoss,
            breakevens: props.breakevens,
            sigmaBand: props.sigmaBand,
          },
          isNarrowChart(el),
        ),
      );
    };

    const tryInit = () => {
      if (disposed || chart || !lib || !chartEl) return;
      // A hidden/zero-size tab mount has no measurable box yet. Wait for the
      // ResizeObserver's positive entry (delivered after layout) instead of
      // initing on 0×0, which ECharts warns about and caches as a dead canvas.
      if (requiresMeasuredSize && !hasChartArea(lastSize)) return;
      chart = initCanvasChart(lib, chartEl, () => disposed || !chartEl);
      if (chart) initialPaint();
    };

    /** Fallback for browsers without ResizeObserver: measure the live box. */
    const measureFromElement = () => {
      const width = el.clientWidth;
      const height = el.clientHeight;
      lastSize = width > 0 && height > 0 ? { width, height } : undefined;
    };

    // A viewport change flips the narrow caption layout too, so repaint the
    // option after the canvas has been resized into its new box.
    const onResize = () => {
      if (typeof ResizeObserver === "undefined") measureFromElement();
      tryInit();
      chart?.resize();
      paint();
    };
    onWindowResize(onResize);

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver((entries) => {
        const rect = entries[entries.length - 1]?.contentRect;
        if (!rect || rect.width <= 0 || rect.height <= 0) {
          // A collapsed/hidden box clears the measured size so init is deferred
          // again; never resize a chart into a zero-size box.
          lastSize = undefined;
          return;
        }
        lastSize = { width: rect.width, height: rect.height };
        // Retry an init deferred at mount, then follow the measured box.
        tryInit();
        if (chart) {
          chart.resize();
          paint();
        }
      });
      resizeObserver.observe(el);
    } else {
      measureFromElement();
    }

    void loadEcharts().then((loaded) => {
      lib = loaded;
      tryInit();
    });
  });

  createEffect(paint);

  onCleanup(() => {
    disposed = true;
    resizeObserver?.disconnect();
    resizeObserver = undefined;
    chart = disposeCanvasChart(chart);
  });

  const beText = createMemo(() => {
    const current = snapshot();
    if (!current || current.breakevens.length === 0) return "—";
    return current.breakevens.map((be) => Math.round(be).toLocaleString("en-IN")).join(" · ");
  });

  const expectedPnl = createMemo(() => {
    const current = snapshot();
    return current && Number.isFinite(current.expectedPnl) ? current.expectedPnl : null;
  });

  /** An unbounded side prints `∞` — colour it by which tail has no strike. */
  const maxPnlTone = createMemo(() => {
    const current = snapshot();
    if (!current) return undefined;
    const unbounded = (value: number | null) => value == null || !Number.isFinite(value);
    if (unbounded(current.maxLoss)) return palette.NEGATIVE;
    if (unbounded(current.maxProfit)) return palette.POSITIVE;
    return undefined;
  });

  const showSigma = () => props.dteYears != null && Number.isFinite(props.dteYears);

  /** Backend expectedMove first (backend-wins precedence); local snapshot σ only when backend absent/NaN. */
  const footerSigma = (): number => {
    const backend = props.expectedMove;
    if (backend != null && Number.isFinite(backend) && backend > 0) return backend;
    const snap = snapshot();
    return snap && Number.isFinite(snap.sigma) ? snap.sigma : Number.NaN;
  };

  return (
    <>
      <Box
        className={props.height != null ? "relative shrink-0" : "relative min-h-0 flex-1"}
        style={props.height != null ? { height: `${props.height}px` } : { "min-height": "96px" }}
      >
        {/*
         * Absolute inset fills the `relative` flex parent outright. Percentage
         * height resolves to 0 against a flex item whose height comes from
         * flex-1, which handed ECharts a 0-height box and the init warning.
         */}
        <div
          ref={(node) => (chartEl = node)}
          data-testid={props["data-testid"] ?? "options-payoff-chart"}
          data-points={snapshot()?.points.length ?? 0}
          style={{ position: "absolute", inset: 0 }}
        />
        <Show when={!snapshot()}>
          <Box
            className="absolute inset-0 flex items-center justify-center"
            data-testid="options-payoff-empty"
          >
            <Text size="xs" c="dimmed">
              Add a leg to see the payoff
            </Text>
          </Box>
        </Show>
      </Box>
      <Show when={props.footer ?? true}>
        {/* pb-1: glyphs clip at the viewport edge in the maximised dock, where this footer sits flush at the bottom (V416 inner-diagnostics). */}
        <Box
          className="flex min-h-[28px] items-stretch border-t border-fin-border pb-1"
          data-testid="options-payoff-footer"
        >
          <PayoffMetric label="BE" testId="options-breakevens" value={beText()} />
          <PayoffMetric
            label="MAX P/L"
            testId="options-max-pnl"
            bordered
            value={`${signedCompact(snapshot()?.maxProfit ?? null)} / ${signedCompact(snapshot()?.maxLoss ?? null)}`}
            tone={maxPnlTone()}
          />
          <PayoffMetric
            label="MODEL E[P&L]"
            testId="options-expected-pnl"
            bordered
            value={expectedPnl() != null ? signedCompact(expectedPnl()) : "—"}
            tone={
              expectedPnl() == null
                ? undefined
                : expectedPnl()! > 0
                  ? palette.POSITIVE
                  : expectedPnl()! < 0
                    ? palette.NEGATIVE
                    : undefined
            }
          />
          <Show when={showSigma()}>
            <PayoffMetric
              label="±1σ"
              testId="options-expected-move"
              bordered
              value={
                Number.isFinite(footerSigma())
                  ? Math.round(footerSigma()).toLocaleString("en-IN")
                  : "—"
              }
            />
          </Show>
        </Box>
      </Show>
    </>
  );
}

/**
 * One footer cell: a 9px label over a 10px number, divided by a hairline. Four
 * cells at 480px are too narrow for `LABEL value` on one line, so the value
 * sits under its label and each cell keeps its own column.
 */
function PayoffMetric(props: {
  label: string;
  value: string;
  testId: string;
  tone?: string;
  /** Cells after the first carry the left divider; the row's own border is the top. */
  bordered?: boolean;
}) {
  return (
    <Box
      className={`flex min-w-0 flex-1 flex-col justify-center px-1.5${
        props.bordered ? " border-l border-fin-border" : ""
      }`}
      data-testid={props.testId}
    >
      <Text
        size="xs"
        c="dimmed"
        className="truncate uppercase"
        style={{ "font-size": `${typeSize("micro")}px`, "letter-spacing": "0.06em", "line-height": "1.1" }}
      >
        {props.label}
      </Text>
      <Text
        size="xs"
        fw={700}
        className="truncate font-mono tabular-nums"
        title={props.value}
        style={{ "font-size": `${typeSize("micro")}px`, "line-height": "1.2", color: props.tone }}
        data-testid={`${props.testId}-value`}
      >
        {props.value}
      </Text>
    </Box>
  );
}

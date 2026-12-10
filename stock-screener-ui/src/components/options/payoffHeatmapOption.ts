/**
 * Pure ECharts option builder for the strike × expiry payoff heatmap.
 *
 * No store, no network, no DOM: the component hands over the matrix built by
 * `src/utils/payoffMatrix` and gets back a plain option object, so axes, labels,
 * colours and tooltips can be asserted without mounting a canvas.
 *
 * The matrix type is declared structurally here so this module does not depend
 * on the builder's full contract. Pricing is decided by a cell's explicit
 * `priced`/`basis` flags plus a finite P&L — never by a null `timeValue`: a
 * missing IV quote still leaves a real intrinsic P&L that belongs on the ramp.
 */

import { typeSize } from "@/ui/typography";
import * as palette from "@/ui/palette";
import { compositeOver, parseColor, pickTextColor } from "@/utils/contrast";
import { aggregateGreeks, type OptionLeg } from "@/utils/optionsMath";
import { hasTimeValue } from "@/utils/payoffMatrix";

export interface PayoffLeg {
  action: "BUY" | "SELL";
  opt: "CE" | "PE";
  strike: number;
  premium: number;
  qty: number;
  /** Optional per-leg greeks; missing values null the net aggregate. */
  delta?: number | null;
  gamma?: number | null;
  theta?: number | null;
  vega?: number | null;
}

export type PayoffCellBasis = "intrinsic+time" | "intrinsic-only";

export interface PayoffCell {
  pnl: number | null;
  intrinsic: number | null;
  timeValue: number | null;
  spotPct: number | null;
  /** false ⇒ the cell cannot be priced at all and must be hatched. Optional for legacy matrices. */
  priced?: boolean;
  /** Whether the P&L carries a time-value model or is intrinsic-only. Optional for legacy matrices. */
  basis?: PayoffCellBasis | null;
}

export interface PayoffKpisShape {
  netDebit?: number;
  maxProfit?: number | null;
  maxLoss?: number | null;
  breakevens?: number[];
  pop?: number | null;
}

export interface PayoffMatrixShape {
  strikes: number[];
  expiries: string[];
  cells: PayoffCell[][];
  kpis?: PayoffKpisShape | null;
  spotRowIndex: number | null;
}

export interface PayoffGreeks {
  delta?: number | null;
  gamma?: number | null;
  theta?: number | null;
  vega?: number | null;
  partial?: boolean;
}

/** Symmetric, finite colour bounds. Kept stable while a slider is dragged. */
export interface PnlDomain {
  min: number;
  max: number;
}

export interface PayoffOptionInput {
  matrix: PayoffMatrixShape;
  legs: readonly PayoffLeg[];
  spot: number;
  iv?: number | null;
  rangePct?: number;
  asOf?: string;
  /** Net greeks, normally from `payoffNetGreeks` (optionsMath aggregateGreeks). */
  greeks?: PayoffGreeks | null;
  /** Category label of the expiry the host currently highlights. */
  selectedExpiry?: string;
  /**
   * Frozen domain from the host. When supplied, the scale never follows an IV,
   * range or spot slider — only a change of legs is allowed to re-anchor it.
   */
  domain?: PnlDomain | null;
  /**
   * Narrow host: guide captions move off the canvas (the host renders them as
   * a legend line) because at ~113px columns the chip covered cell values.
   */
  narrow?: boolean;
}

/** Axis ticks, cell labels, legend and disclosure text all share this floor. */
export const PAYOFF_LABEL_FONT_SIZE = typeSize("micro");
/** Note printed on a genuinely unpriceable (hatched) cell — its P&L is not real. */
export const NO_IV_NOTE = "No valid IV quote — intrinsic only";
/** Priced cell tooltip note: the P&L is real but no IV model produced it. */
export const INTRINSIC_ONLY_NOTE = "intrinsic only — no IV";
/** One prominent header badge when any priced cell is intrinsic-only. */
export const INTRINSIC_ONLY_BADGE = "INTRINSIC ONLY — no IV quote";
/** Never label more than this many expiry columns across a narrow dock. */
export const MAX_EXPIRY_LABELS = 7;
/** Robust upper clip for an unbounded tail (same 96th percentile as replay3d). */
export const PNL_CLIP_PERCENTILE = 0.96;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isBasis(value: unknown): value is PayoffCellBasis {
  return value === "intrinsic+time" || value === "intrinsic-only";
}

/**
 * A cell is unpriceable only when the builder says so or its P&L is unusable.
 * A null `timeValue` alone is a missing IV quote, not missing prices — the cell
 * still carries a real intrinsic P&L and must stay on the colour ramp.
 */
export function isUnpricedCell(cell: PayoffCell | null | undefined): boolean {
  return !cell || cell.priced === false || !isNum(cell.pnl);
}

/** Resolve the cell's basis, falling back to time-value presence for legacy matrices. */
export function cellBasis(cell: PayoffCell | null | undefined): PayoffCellBasis {
  if (isBasis(cell?.basis)) return cell.basis;
  return hasTimeValue(cell) ? "intrinsic+time" : "intrinsic-only";
}

/** Unicode minus keeps negative values unambiguous at 10px. */
function signed(value: number): string {
  return value > 0 ? "+" : value < 0 ? "−" : "";
}

/** Signed ₹ compact label, e.g. `+1.2k`, `−485`, `0`. Never `NaN`/`undefined`. */
export function formatSignedCompactPnl(value: unknown): string {
  if (!isNum(value)) return "—";
  const abs = Math.abs(value);
  let magnitude: string;
  if (abs >= 10_000_000) magnitude = `${(abs / 10_000_000).toFixed(1)}Cr`;
  else if (abs >= 100_000) magnitude = `${(abs / 100_000).toFixed(1)}L`;
  else if (abs >= 1_000) magnitude = `${(abs / 1_000).toFixed(1)}k`;
  else magnitude = String(Math.round(abs));
  return `${signed(value)}${magnitude}`;
}

/** Locale-independent ₹ grouping; ICU may be trimmed in small test runtimes. */
export function formatRupees(value: unknown): string {
  if (!isNum(value)) return "—";
  const grouped = String(Math.round(Math.abs(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  // Unicode minus only; a positive intrinsic/time value needs no leading plus.
  return `₹${value < 0 ? "−" : ""}${grouped}`;
}

export function formatSpotPct(value: unknown): string {
  if (!isNum(value)) return "—";
  return `${signed(value)}${Math.abs(value).toFixed(1)}%`;
}

/** Axis label for a rupee strike — `24k`, `24.5k`, `500`, never a long integer. */
export function formatStrikeAxis(strike: unknown): string {
  if (!isNum(strike)) return "—";
  if (Math.abs(strike) < 1000) return String(Math.round(strike));
  return `${Number((strike / 1000).toFixed(1))}k`;
}

/** `2026-11-23` → `23 Nov`, with a day count when `asOf` is a parseable date. */
export function formatExpiryLabel(expiry: string, asOf?: string): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiry);
  if (!parts) return expiry || "—";
  const [, year, month, day] = parts;
  const label = `${Number(day)} ${MONTHS[Number(month) - 1] ?? month}`;
  if (!asOf) return label;
  const anchor = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOf);
  if (!anchor) return label;
  const dte = Math.max(
    0,
    Math.round((Date.UTC(Number(year), Number(month) - 1, Number(day)) - Date.UTC(Number(anchor[1]), Number(anchor[2]) - 1, Number(anchor[3]))) / 86_400_000),
  );
  return `${label} · ${dte}d`;
}

/**
 * Explicit category-axis interval: show one label every `interval + 1` columns.
 * Computed from the column count alone, so the same option is legible at 390 and
 * 1600px without a width-dependent ECharts guess.
 */
export function categoryAxisInterval(count: number, maxLabels = MAX_EXPIRY_LABELS): number {
  if (count <= 1 || count <= maxLabels) return 0;
  return Math.ceil(count / maxLabels) - 1;
}

/**
 * Robust, symmetric P&L domain. Defined risk (the leg-imposed max profit / max
 * loss) is the anchor because it never moves with the IV or range slider. Only
 * when a tail is unbounded (a null KPI) do we fall back to the 96th percentile
 * of the observed magnitudes, which clips a single far-OTM outlier without
 * flattening the rest of the lattice.
 */
export function robustPnlDomain(
  pnls: readonly number[],
  risk?: { maxProfit?: number | null; maxLoss?: number | null } | null,
  percentile = PNL_CLIP_PERCENTILE,
): PnlDomain {
  const magnitudes = pnls.filter(isNum).map((value) => Math.abs(value)).sort((a, b) => a - b);
  const q = isNum(percentile) ? Math.min(0.999, Math.max(0.5, percentile)) : PNL_CLIP_PERCENTILE;
  const clipped = magnitudes.length
    ? magnitudes[Math.min(magnitudes.length - 1, Math.floor(magnitudes.length * q))]
    : 0;
  const defined = [risk?.maxProfit, risk?.maxLoss].filter(isNum).map(Math.abs);
  const definedMag = defined.length ? Math.max(...defined) : 0;
  const mag = definedMag > 0 ? definedMag : clipped > 0 ? clipped : 1;
  return { min: -mag, max: mag };
}

/**
 * Cells are `[strikeRow][expiryColumn]` per the builder contract. A matrix with
 * the opposite layout is detected by its outer length, so a late shape change
 * cannot silently paint every cell in the wrong column.
 */
export function cellAt(matrix: PayoffMatrixShape, strikeIndex: number, expiryIndex: number): PayoffCell | null {
  const rowsAreStrikes =
    matrix.cells.length === matrix.strikes.length ||
    matrix.cells.length !== matrix.expiries.length;
  const row = matrix.cells[rowsAreStrikes ? strikeIndex : expiryIndex];
  const cell = row?.[rowsAreStrikes ? expiryIndex : strikeIndex];
  return cell ?? null;
}

/**
 * Net greeks from the same `optionsMath.aggregateGreeks` the dock uses. Legs
 * that carry no greek null that component's aggregate instead of zero-filling,
 * so a missing input can never fake a delta-neutral book.
 */
export function payoffNetGreeks(
  legs: readonly PayoffLeg[],
  byLeg?: (leg: PayoffLeg) => PayoffGreeks,
): PayoffGreeks {
  const pure: OptionLeg[] = [];
  const source = new Map<OptionLeg, PayoffLeg>();
  for (const leg of legs) {
    const converted: OptionLeg = {
      side: leg.action === "BUY" ? "buy" : "sell",
      type: leg.opt,
      strike: leg.strike,
      premium: leg.premium,
      lots: isNum(leg.qty) ? Math.max(0, leg.qty) : 0,
      lotSize: 1,
    };
    pure.push(converted);
    source.set(converted, leg);
  }
  return aggregateGreeks(pure, (leg) => {
    const origin = source.get(leg);
    const greek = byLeg?.(origin ?? (leg as unknown as PayoffLeg)) ?? origin ?? {};
    return {
      delta: greek.delta,
      gamma: greek.gamma,
      theta: greek.theta,
      vega: greek.vega,
    };
  });
}

function greekText(value: unknown, decimals: number): string {
  if (!isNum(value)) return "—";
  return `${signed(value)}${Math.abs(value).toFixed(decimals)}`;
}

/** Rich, stable tooltip. Every field has a fallback: no `undefined` or `NaN`. */
export function payoffTooltipHtml(
  cell: PayoffCell | null,
  args: {
    strike: number;
    expiry: string;
    /** Formatted category label, when the caller has one. */
    expiryLabel?: string;
    spotPct?: number | null;
    greeks?: PayoffGreeks | null;
    /** Overrides the note — the hatched exclusion series passes NO_IV_NOTE. */
    note?: string;
    /** Pricing basis of a priced cell; intrinsic-only adds INTRINSIC_ONLY_NOTE. */
    basis?: PayoffCellBasis | null;
  },
): string {
  const { strike, expiry, expiryLabel, greeks } = args;
  const pnl = cell?.pnl ?? null;
  const intrinsic = cell?.intrinsic ?? null;
  const timeValue = cell?.timeValue ?? null;
  const spotPct = cell?.spotPct ?? args.spotPct ?? null;
  const lines = [
    `<div><b>₹${escapeHtml(formatStrikeAxis(strike))}</b> · ${escapeHtml(expiryLabel || expiry)}</div>`,
    `<div>Spot ${escapeHtml(formatSpotPct(spotPct))}</div>`,
    `<div>P&amp;L <b>${escapeHtml(formatSignedCompactPnl(pnl))}</b></div>`,
    `<div>Intrinsic ${escapeHtml(formatRupees(intrinsic))}</div>`,
    `<div>Time value ${escapeHtml(formatRupees(timeValue))}</div>`,
  ];
  if (greeks && (isNum(greeks.delta) || isNum(greeks.theta))) {
    lines.push(`<div>Δ ${escapeHtml(greekText(greeks.delta, 2))} · θ ${escapeHtml(greekText(greeks.theta, 2))}</div>`);
  }
  if (args.note || timeValue == null || args.basis === "intrinsic-only") {
    const note = args.note ?? INTRINSIC_ONLY_NOTE;
    lines.push(`<div style="color:${palette.WARNING}">${escapeHtml(note)}</div>`);
  }
  return lines.join("");
}

/**
 * Ramp cap, mirroring the workspace heatmap precedent (PayoffPanel
 * HEATMAP_FILL_ALPHA_MAX): at 0.55 the most saturated fill composited over
 * SURFACE still clears 4.5:1 with the light ink (≈5.7:1 POSITIVE, ≈6.1:1
 * NEGATIVE), so no intensity lands in the crossover band where neither ink
 * reaches 4.5:1 — the old 0.92 ends dipped to ≈4.14:1 near max intensity.
 */
export const HEATMAP_FILL_ALPHA_MAX = 0.55;

/**
 * Fill used for the per-cell label ink decision; visualMap owns the paint.
 * The ink must follow the mapped fill, not the sign alone: interpolate the
 * same five stops the visualMap paints, at the cell's domain position, and
 * composite over SURFACE — the panel token the transparent-background chart
 * sits on (ReplayPanel `bg-fin-surface`), not BG. (At the capped 0.55 ends
 * the light ink wins everywhere; the develop-era dark-anchor-at-extremes
 * rule applied only to the uncapped 0.92 ramp, where light ink was ≈3.1:1.)
 * `labelInk` returns a static string baked into each datum at build time
 * (see `buildPayoffOption`), so the ECharts 6 string-only label-colour
 * constraint (a callback colour is copied verbatim into the ZRender fill)
 * does not apply here; no series-level callback is used.
 */
const INK_STOPS: ReadonlyArray<{ at: number; tone: string; alpha: number }> = [
  { at: 0, tone: palette.NEGATIVE, alpha: HEATMAP_FILL_ALPHA_MAX },
  { at: 0.25, tone: palette.NEGATIVE, alpha: 0.38 },
  { at: 0.5, tone: palette.NEUTRAL, alpha: 0.16 },
  { at: 0.75, tone: palette.POSITIVE, alpha: 0.38 },
  { at: 1, tone: palette.POSITIVE, alpha: HEATMAP_FILL_ALPHA_MAX },
];

function labelInk(pnl: unknown, domain: PnlDomain): string {
  const span = domain.max - domain.min;
  const at =
    isNum(pnl) && Number.isFinite(span) && span > 0
      ? Math.min(1, Math.max(0, (pnl - domain.min) / span))
      : 0.5;
  let lo = INK_STOPS[0];
  let hi = INK_STOPS[INK_STOPS.length - 1];
  for (let i = 0; i < INK_STOPS.length - 1; i++) {
    if (at >= INK_STOPS[i].at && at <= INK_STOPS[i + 1].at) {
      lo = INK_STOPS[i];
      hi = INK_STOPS[i + 1];
      break;
    }
  }
  const t = hi.at === lo.at ? 0 : (at - lo.at) / (hi.at - lo.at);
  const rgbLo = parseColor(lo.tone);
  const rgbHi = parseColor(hi.tone);
  const mix = (a: number, b: number) => Math.round(a + (b - a) * t);
  const tone = `#${[mix(rgbLo.r, rgbHi.r), mix(rgbLo.g, rgbHi.g), mix(rgbLo.b, rgbHi.b)]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("")}`;
  return pickTextColor(compositeOver(tone, palette.SURFACE, lo.alpha + (hi.alpha - lo.alpha) * t));
}

export interface PayoffCellDatum {
  /** [expiry index, strike-row index, value]. See `placeholder`. */
  value: [number, number, number];
  x: number;
  y: number;
  strike: number;
  expiry: string;
  pnl: number | null;
  intrinsic: number | null;
  timeValue: number | null;
  spotPct: number | null;
  basis: PayoffCellBasis;
  priced: boolean;
  /** The third value is a geometry placeholder, never a quoted P&L. */
  placeholder: boolean;
}

export interface PayoffCellGroups {
  priced: PayoffCellDatum[];
  /** Genuinely unpriceable cells: excluded from the colour ramp, hatched explicitly. */
  unpriced: PayoffCellDatum[];
}

/**
 * Split the full strike × expiry lattice into real quotes and excluded cells.
 * Every intersection is present exactly once. A null `timeValue` is a missing
 * IV quote, NOT missing prices — such a cell keeps its real intrinsic P&L on the
 * colour ramp. Only `priced === false` or a non-finite P&L earns a placeholder
 * value that lives in a series `visualMap` never touches.
 */
export function payoffCellGroups(matrix: PayoffMatrixShape): PayoffCellGroups {
  const strikes = [...(matrix.strikes ?? [])].filter(isNum).sort((a, b) => b - a);
  const expiries = [...(matrix.expiries ?? [])];
  const priced: PayoffCellDatum[] = [];
  const unpriced: PayoffCellDatum[] = [];

  strikes.forEach((strike, y) => {
    const sourceRow = (matrix.strikes ?? []).indexOf(strike);
    expiries.forEach((expiry, x) => {
      const cell = cellAt(matrix, sourceRow < 0 ? y : sourceRow, x);
      const pnl = isNum(cell?.pnl) ? cell.pnl : null;
      const basis = cellBasis(cell);
      const unpriceable = isUnpricedCell(cell);
      const datum: PayoffCellDatum = {
        value: [x, y, pnl ?? 0],
        x,
        y,
        strike,
        expiry,
        pnl,
        intrinsic: isNum(cell?.intrinsic) ? cell.intrinsic : null,
        timeValue: isNum(cell?.timeValue) ? cell.timeValue : null,
        spotPct: isNum(cell?.spotPct) ? cell.spotPct : null,
        basis,
        priced: !unpriceable,
        placeholder: unpriceable,
      };
      if (unpriceable) {
        unpriced.push({ ...datum, value: [x, y, 0], timeValue: null });
      } else {
        priced.push(datum);
      }
    });
  });

  return { priced, unpriced };
}

/** True when at least one priced cell's P&L was computed without a live IV quote. */
export function hasIntrinsicOnlyPricedCell(matrix: PayoffMatrixShape): boolean {
  return payoffCellGroups(matrix).priced.some((datum) => datum.basis === "intrinsic-only");
}

/**
 * The full ECharts option. Strikes are a descending category axis (highest at
 * the top, `inverse` puts index 0 there) and expiries are columns.
 */
export function buildPayoffOption(input: PayoffOptionInput): Record<string, unknown> {
  const { matrix, legs, asOf, greeks, selectedExpiry } = input;
  const { priced, unpriced } = payoffCellGroups(matrix);
  const strikes = [...(matrix.strikes ?? [])].filter(isNum).sort((a, b) => b - a);
  const expiries = [...(matrix.expiries ?? [])];
  const strikeLabels = strikes.map(formatStrikeAxis);
  const expiryLabels = expiries.map((expiry) => formatExpiryLabel(expiry, asOf));
  const samples = [...priced, ...unpriced].map((datum) => datum.pnl).filter(isNum);
  const domain = input.domain ?? robustPnlDomain(samples, matrix.kpis);

  const nearestStrikeIndex = (target: number): number => {
    if (strikes.length === 0) return -1;
    let best = 0;
    for (let i = 1; i < strikes.length; i += 1) {
      if (Math.abs(strikes[i] - target) < Math.abs(strikes[best] - target)) best = i;
    }
    return best;
  };

  // One guide per strike row: SPOT and a leg on the same strike used to paint
  // stacked captions (and lines) exactly on top of each other. Merged captions
  // keep a solid surface chip behind the text, and guide-row cell values are
  // lifted (see the series labels) so the line never crosses glyphs.
  const guideGroups = new Map<
    number,
    { labels: string[]; color: string; dash: "solid" | "dashed" | "dotted" }
  >();
  const addGuide = (
    label: string,
    strikeIndex: number,
    color: string,
    dash: "solid" | "dashed" | "dotted",
  ) => {
    if (strikeIndex < 0) return;
    const group = guideGroups.get(strikeIndex) ?? { labels: [], color, dash };
    if (!group.labels.includes(label)) group.labels.push(label);
    guideGroups.set(strikeIndex, group);
  };
  addGuide("SPOT", nearestStrikeIndex(input.spot), palette.INFO, "solid");
  for (const leg of legs) {
    addGuide(
      `${leg.action} ${formatStrikeAxis(leg.strike)} ${leg.opt}`,
      nearestStrikeIndex(leg.strike),
      palette.PRIMARY,
      "dotted",
    );
  }
  const markData = [...guideGroups.entries()].map(([strikeIndex, group]) => {
    // Short merged caption: a full join ("SPOT · SELL 25.7k CE · SELL 25.7k PE")
    // is wide enough to cover the last column's cell value behind the chip.
    const legLabels = group.labels.filter((label) => label !== "SPOT");
    const formatter =
      group.labels.includes("SPOT") && legLabels.length > 0
        ? `SPOT · LEGS ${legLabels[0].split(" ")[1]}`
        : group.labels.join(" · ");
    return {
    yAxis: strikeLabels[strikeIndex],
    // Narrow: guides are invisible on canvas (legend line only) so no line or
    // lifted label can touch a cell glyph; entries stay for the legend text.
    lineStyle: { color: group.color, width: 1, type: group.dash, opacity: input.narrow ? 0 : 1 },
    label: {
      show: !input.narrow,
      formatter,
      position: "insideEndTop" as const,
      color: palette.TEXT,
      fontSize: PAYOFF_LABEL_FONT_SIZE,
      fontFamily: palette.MONO,
      backgroundColor: palette.SURFACE,
      padding: [1, 3],
      borderRadius: 2,
    },
    };
  });

  const selectedLabel = selectedExpiry ? formatExpiryLabel(selectedExpiry, asOf) : null;
  const selectedIndex = selectedLabel ? expiryLabels.indexOf(selectedLabel) : -1;

  return {
    animation: false,
    backgroundColor: "transparent",
    grid: { left: 2, right: 8, top: 18, bottom: 2, containLabel: true },
    tooltip: {
      trigger: "item",
      backgroundColor: palette.TOOLTIP_BG,
      borderColor: palette.TOOLTIP_BORDER,
      textStyle: { color: palette.OPTION_PAYOFF_TOOLTIP_TEXT, fontSize: typeSize("micro") },
      formatter: (raw: unknown) => {
        const params = (Array.isArray(raw) ? raw[0] : raw) as { data?: Record<string, unknown> } | undefined;
        const source = params?.data ?? {};
        const x = Number(source.value && Array.isArray(source.value) ? source.value[0] : NaN);
        const y = Number(source.value && Array.isArray(source.value) ? source.value[1] : NaN);
        const strike = isNum(source.strike) ? source.strike : isNum(y) ? strikes[y] : undefined;
        const expiry = typeof source.expiry === "string" ? source.expiry : expiries[x];
        const cell: PayoffCell = {
          pnl: isNum(source.pnl) ? source.pnl : null,
          intrinsic: isNum(source.intrinsic) ? source.intrinsic : null,
          timeValue: isNum(source.timeValue) ? source.timeValue : null,
          spotPct: isNum(source.spotPct) ? source.spotPct : null,
        };
        if (!isNum(strike) || !expiry) return "";
        return payoffTooltipHtml(cell, {
          strike,
          expiry,
          expiryLabel: isNum(x) ? expiryLabels[x] : undefined,
          greeks,
          note: source.placeholder ? NO_IV_NOTE : undefined,
          basis: isBasis(source.basis) ? source.basis : undefined,
        });
      },
    },
    xAxis: {
      type: "category",
      data: expiryLabels,
      axisLine: { lineStyle: { color: palette.AXIS_LINE } },
      axisTick: { show: false },
      axisLabel: {
        color: palette.CHART_MUTED,
        fontSize: PAYOFF_LABEL_FONT_SIZE,
        margin: 4,
        interval: categoryAxisInterval(expiryLabels.length),
        hideOverlap: true,
      },
      splitArea: { show: false },
    },
    yAxis: {
      type: "category",
      data: strikeLabels,
      inverse: true,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: palette.CHART_MUTED,
        fontSize: PAYOFF_LABEL_FONT_SIZE,
        margin: 4,
      },
      splitArea: { show: false },
    },
    visualMap: {
      // Hidden: rendered as a vertical scale inside the plot (±domain labels
      // over cells). Colour mapping still applies; values are printed per cell.
      show: false,
      type: "continuous",
      min: domain.min,
      max: domain.max,
      calculable: false,
      orient: "horizontal",
      left: "center",
      bottom: 0,
      itemWidth: 90,
      itemHeight: 6,
      // Only the priced series is colour-mapped. The hatched exclusion series
      // keeps its explicit low-contrast fill and is never read as a P&L value.
      series: [0],
      text: [formatSignedCompactPnl(domain.max), formatSignedCompactPnl(domain.min)],
      textGap: 6,
      textStyle: { color: palette.CHART_MUTED, fontSize: PAYOFF_LABEL_FONT_SIZE },
      inRange: {
        color: [
          palette.alpha(palette.NEGATIVE, HEATMAP_FILL_ALPHA_MAX),
          palette.alpha(palette.NEGATIVE, 0.38),
          palette.alpha(palette.NEUTRAL, 0.16),
          palette.alpha(palette.POSITIVE, 0.38),
          palette.alpha(palette.POSITIVE, HEATMAP_FILL_ALPHA_MAX),
        ],
      },
    },
    series: [
      {
        name: "P&L",
        type: "heatmap",
        // Guide rows lift their values 5px so the SPOT/LEGS line (drawn at row
        // centre) passes below the glyphs instead of through them.
        data: priced.map((datum) => ({
          ...datum,
          label: {
            color: labelInk(datum.pnl, domain),
            offset: !input.narrow && guideGroups.has(datum.y) ? [0, -5] : [0, 0],
          },
        })),
        label: {
          show: true,
          fontSize: PAYOFF_LABEL_FONT_SIZE,
          fontFamily: palette.MONO,
          formatter: (params: { data?: { pnl?: unknown } }) => formatSignedCompactPnl(params?.data?.pnl),
        },
        itemStyle: { borderColor: palette.BORDER, borderWidth: 0.5 },
        emphasis: { itemStyle: { borderColor: palette.TEXT, borderWidth: 1 } },
      },
      {
        name: "No IV quote",
        type: "heatmap",
        data: unpriced.map((datum) => ({
          ...datum,
          // Readable ink on the raised surface; the hatch is decoration, the
          // number is real intrinsic P&L and must remain legible.
          label: {
            color: pickTextColor(palette.SURFACE_ALT),
            offset: !input.narrow && guideGroups.has(datum.y) ? [0, -5] : [0, 0],
          },
          tooltip: {
            formatter: () => payoffTooltipHtml(
              {
                pnl: datum.pnl,
                intrinsic: datum.intrinsic,
                timeValue: null,
                spotPct: datum.spotPct,
              },
              {
                strike: datum.strike,
                expiry: datum.expiry,
                expiryLabel: expiryLabels[datum.x],
                greeks,
                note: NO_IV_NOTE,
              },
            ),
          },
        })),
        itemStyle: {
          color: palette.SURFACE_ALT,
          borderColor: palette.BORDER,
          borderWidth: 0.5,
          decal: {
            symbol: "rect",
            symbolSize: 1,
            dashArrayX: [1, 5],
            dashArrayY: [1, 0],
            rotation: Math.PI / 4,
            // Muted ink, but still ≥3:1 on SURFACE_ALT so the exclusion reads.
            color: palette.TEXT_MUTED,
          },
        },
        emphasis: { itemStyle: { color: palette.SURFACE_ALT, borderColor: palette.TEXT } },
      },
      {
        name: "guides",
        type: "line",
        data: [],
        silent: true,
        markLine: { silent: true, symbol: "none", data: markData },
        ...(selectedIndex >= 0
          ? {
              markArea: {
                silent: true,
                itemStyle: { color: palette.alpha(palette.INFO, 0.14) },
                data: [[{ xAxis: expiryLabels[selectedIndex] }, { xAxis: expiryLabels[selectedIndex] }]],
              },
            }
          : {}),
      },
    ],
    // The visualMap bar is hidden (it rendered as a vertical scale inside the
    // plot, colliding with cell values); every cell prints its own value, so
    // no legend bar or midpoint tick is needed.
    graphic: [
      {
        type: "text",
        right: 8,
        top: 0,
        style: {
          // Short form when IV is missing: the full NO_IV_NOTE sentence is
          // wider than a 390px plot and clipped at the left edge; the legend
          // badge beside the chart carries the intrinsic-only disclosure.
          text: `spot ${formatRupees(input.spot)} · ${isNum(input.iv) && input.iv > 0 ? `IV ${Number(input.iv.toFixed(1))}%` : "no IV"}`,
          fill: palette.CHART_MUTED,
          fontSize: PAYOFF_LABEL_FONT_SIZE,
          fontFamily: palette.MONO,
        },
      },
    ],
  };
}

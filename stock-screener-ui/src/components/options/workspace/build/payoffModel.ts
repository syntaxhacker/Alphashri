/**
 * Adapter from the canonical /options leg model to the shared payoff math.
 *
 * There are no formulas here on purpose: the curve, breakevens, bounds, POP and
 * Greeks all come from `utils/optionsMath`, and the strike × expiry lattice from
 * `utils/payoffMatrix`. A slider, the dock and the heatmap therefore cannot
 * disagree about the same basket. Missing inputs stay missing (NaN / null) so
 * the panels render "—" instead of a fabricated zero.
 */
import type { OptionLeg as WorkspaceLeg } from "@/types/optionsWorkspace";
import {
  aggregateGreeks,
  expectedMove,
  payoffCurve,
  probabilityOfProfit,
  type OptionLeg as MathLeg,
} from "@/utils/optionsMath";
import {
  buildPayoffMatrix,
  markToModelSeries,
  parseIsoDate,
  type MatrixLeg,
  type PayoffMatrix,
} from "@/utils/payoffMatrix";

export interface LegGreeks {
  delta?: number | null;
  gamma?: number | null;
  theta?: number | null;
  vega?: number | null;
}

export interface PayoffModelInput {
  legs: readonly WorkspaceLeg[];
  spot: number;
  /** Decimal vol (0.15 = 15 %). NaN / <= 0 means no vol model. */
  iv?: number | null;
  /** Years to the hypothetical (what-if) expiry. NaN means no probability model. */
  dteYears?: number;
  /** Half-window of the sampled curve as a fraction (0.1 = ±10 %). */
  widthPct?: number;
  /** Half-window of the strike grid as a fraction. */
  rangePct?: number;
  /** Column dates for the heatmap / table; falls back to the legs' expiries. */
  expiries?: readonly string[];
  asOf?: string;
  greeksByLeg?: (leg: WorkspaceLeg) => LegGreeks | null | undefined;
}

/** Mark-to-model repricings aligned by index to `curve.points[].spot`. */
export interface PayoffModelCurves {
  /** P&L today (T = actual DTE); null when IV/DTE/model inputs are unavailable. */
  today: (number | null)[] | null;
  /** P&L at the what-if DTE clamped to actual DTE; null under the same conditions. */
  target: (number | null)[] | null;
}

export interface PayoffModel {
  curve: ReturnType<typeof payoffCurve>;
  probability: ReturnType<typeof probabilityOfProfit>;
  matrix: PayoffMatrix;
  greeks: ReturnType<typeof aggregateGreeks>;
  /** Today/target repricing series over `curve.points[]`; expiry curve is unchanged. */
  modelCurves: PayoffModelCurves;
  /** Calendar days from asOf to the nearest leg expiry; null when either date is unusable. */
  actualDteDays: number | null;
  /** What-if DTE clamped to actual DTE (display value); null when no target series exists. */
  targetDteDays: number | null;
  /** ±1σ in price points; NaN when vol or DTE is unavailable. */
  sigma: number;
  hasLegs: boolean;
  /** A leg without an entry price has no real premium; the panels disclose it. */
  missingEntryPrice: boolean;
}

type ConvertedLeg = { math: MathLeg; source: WorkspaceLeg };

const finite = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/**
 * Lot size carried on the workspace leg (`multiplier`, set from the dock/backend
 * lot size at add-leg time). A leg reconstructed without one defaults to 1 —
 * already-units — instead of silently vanishing from the payoff, matching the
 * `multiplier || 1` convention elsewhere in the workspace. An explicit
 * non-positive multiplier still drops the leg in `convert`.
 */
const legMultiplier = (leg: WorkspaceLeg): number => finite(leg.multiplier, 1);

const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));

function convert(legs: readonly WorkspaceLeg[]): ConvertedLeg[] {
  const out: ConvertedLeg[] = [];
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i];
    if (!leg) continue;
    const strike = finite(leg.strike, Number.NaN);
    const qty = finite(leg.qty, 0);
    const multiplier = legMultiplier(leg);
    if (!(strike > 0) || !(qty > 0) || !(multiplier > 0)) continue;
    out.push({
      math: {
        side: leg.side === "sell" ? "sell" : "buy",
        type: leg.right === "P" ? "PE" : "CE",
        strike,
        premium: finite(leg.entryPrice, 0),
        lots: qty,
        lotSize: multiplier,
      },
      source: leg,
    });
  }
  return out;
}

/** Canonical legs → the pure `optionsMath` shape (units = qty × multiplier). */
export function toMathLegs(legs: readonly WorkspaceLeg[]): MathLeg[] {
  return convert(legs).map((entry) => entry.math);
}

/** Canonical legs → the `payoffMatrix` shape. Shares the same unit conversion. */
export function toMatrixLegs(legs: readonly WorkspaceLeg[]): MatrixLeg[] {
  return convert(legs).map(({ math, source }) => ({
    action: math.side === "buy" ? "BUY" : "SELL",
    opt: math.type,
    strike: math.strike,
    premium: math.premium,
    qty: finite(source.qty, 0) * legMultiplier(source),
  }));
}

/** Unique, valid, ascending ISO expiries carried by the legs. */
export function legsToExpiries(legs: readonly WorkspaceLeg[]): string[] {
  const out = new Set<string>();
  for (let i = 0; i < legs.length; i++) {
    const date = legs[i]?.expiry;
    if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) out.add(date);
  }
  return [...out].sort();
}

/**
 * The single heatmap/table column derivation: distinct leg expiries ∪ the
 * selected view expiry, valid ISO only, ascending. Never the full listing —
 * that is ~40 weekly+monthly dates to 2030 and overprints every cell label.
 * No legs yields just the selected expiry (one honest column).
 */
export function payoffColumnExpiries(
  legs: readonly WorkspaceLeg[],
  selectedExpiry?: string | null,
): string[] {
  const out = new Set<string>(legsToExpiries(legs));
  if (typeof selectedExpiry === "string" && /^\d{4}-\d{2}-\d{2}$/.test(selectedExpiry)) {
    out.add(selectedExpiry);
  }
  return [...out].sort();
}

function unavailableProbability(): ReturnType<typeof probabilityOfProfit> {
  return {
    pop: Number.NaN,
    expectedPnl: Number.NaN,
    sigma: Number.NaN,
    density: [],
  };
}

function unavailableGreeks(): ReturnType<typeof aggregateGreeks> {
  return { delta: null, gamma: null, theta: null, vega: null, partial: true };
}

/** One recompute per input change; every number is delegated to the shared math. */
export function buildPayoffModel(input: PayoffModelInput): PayoffModel {
  const converted = convert(input.legs ?? []);
  const mathLegs = converted.map((entry) => entry.math);
  const sourceByMath = new Map<MathLeg, WorkspaceLeg>(
    converted.map((entry) => [entry.math, entry.source]),
  );
  const hasLegs = mathLegs.length > 0;

  const spot = finite(input.spot, Number.NaN);
  const iv =
    typeof input.iv === "number" && Number.isFinite(input.iv) && input.iv > 0 ? input.iv : Number.NaN;
  const dteYears = finite(input.dteYears, Number.NaN);
  const width = clamp(finite(input.widthPct, 0.1), 1e-6, 0.9);
  const range = clamp(finite(input.rangePct, 0.1), 1e-4, 1);
  const expiries =
    input.expiries && input.expiries.length > 0 ? [...input.expiries] : legsToExpiries(input.legs ?? []);

  const curve = payoffCurve(mathLegs, spot, { widthPct: width });
  // No legs means no bet: a 0 % POP printed here would be a fabricated number.
  const probability =
    hasLegs && Number.isFinite(dteYears)
      ? probabilityOfProfit(mathLegs, spot, iv, dteYears)
      : unavailableProbability();
  const sigma = hasLegs && Number.isFinite(dteYears) ? expectedMove(spot, iv, dteYears) : Number.NaN;
  const matrixLegs = toMatrixLegs(input.legs ?? []);
  const matrix = buildPayoffMatrix({
    legs: matrixLegs,
    spot,
    expiries,
    iv: Number.isFinite(iv) ? iv : null,
    rangePct: range,
    // The chain frame carries a full IST timestamp; the matrix keys T off the
    // calendar date. Passing the raw timestamp failed its ISO-date guard and
    // silently fell back to "today", which mis-dated every cell's time value.
    asOf: input.asOf?.slice(0, 10),
  });

  // Actual DTE is a raw calendar diff to the nearest leg expiry — unlike
  // `dteYears` (the what-if horizon), it is not floored, so expiry day reads 0.
  const asOfMs = parseIsoDate(input.asOf?.slice(0, 10));
  const nearestExpiryMs = parseIsoDate(legsToExpiries(input.legs ?? [])[0]);
  const actualDteDays =
    asOfMs != null && nearestExpiryMs != null
      ? Math.round((nearestExpiryMs - asOfMs) / 86400000)
      : null;
  const requestedTargetDteDays =
    Number.isFinite(dteYears) && dteYears >= 0 ? dteYears * 365 : null;
  const modelCurves: PayoffModelCurves = { today: null, target: null };
  let targetDteDays: number | null = null;
  if (
    hasLegs &&
    Number.isFinite(iv) &&
    actualDteDays != null &&
    actualDteDays > 0 &&
    curve.points.length > 0
  ) {
    const modelSpots = curve.points.map((point) => point.spot);
    modelCurves.today = markToModelSeries(matrixLegs, modelSpots, actualDteDays / 365, iv);
    if (requestedTargetDteDays != null) {
      const clampedTargetDteDays = Math.min(requestedTargetDteDays, actualDteDays);
      modelCurves.target = markToModelSeries(
        matrixLegs,
        modelSpots,
        clampedTargetDteDays / 365,
        iv,
      );
      if (modelCurves.target != null) {
        targetDteDays = Math.round(clampedTargetDteDays * 1e6) / 1e6;
      }
    }
  }
  const greeks = hasLegs
    ? aggregateGreeks(mathLegs, (leg) => {
        const source = sourceByMath.get(leg);
        return (source && input.greeksByLeg?.(source)) || {};
      })
    : unavailableGreeks();

  return {
    curve,
    probability,
    matrix,
    greeks,
    modelCurves,
    actualDteDays,
    targetDteDays,
    sigma,
    hasLegs,
    missingEntryPrice: (input.legs ?? []).some(
      (leg) => typeof leg?.entryPrice !== "number" || !Number.isFinite(leg.entryPrice),
    ),
  };
}

import { indexAgo, premiumResidual, rollingRead, type OiPoint } from "./niftyFlowRead";


export interface PreMoveTapeRow {
  t: string;
  net_gex?: number | null;
}

export interface PreMoveInput {
  points: OiPoint[];
  rows?: PreMoveTapeRow[];
  pressure?: { lastRatio?: number; last3Ratio?: number } | null;
  regime?: { rv?: number | null; iv?: number | null } | null;
}

export interface PreMoveComponent {
  key: string;
  label: string;
  points: number;
  detail: string;
}

export interface PreMoveScore {
  score: number;
  max: number;
  state: "armed" | "watch" | "quiet";
  components: PreMoveComponent[];
  reasons: string[];
}

import type { PreMovePoint } from "./niftyPreMoveHistory";

export const PREMOVE_ARMED = 6;
export const PREMOVE_WATCH = 3;
export const PREMOVE_MAX = 11;

const STREAK_SAMPLES = 30;
const STREAK_MIN = 8;

function readAt(points: OiPoint[], i: number) {
  return rollingRead(points, i);
}

/** 2m-delta hysteresis band (T4): enter at ≤−500k, exit above −250k. */
const HYST_ENTER_OI = -500_000;
const HYST_EXIT_OI = -250_000;

/** Active state of a 2m-delta component at the last point. The backward scan
 *  returns at the first decisive enter/exit at or before the last point,
 *  matching the forward state machine without carrying state between the
 *  stateless per-call scores. */
function hysteresisActive(
  points: OiPoint[],
  oi: "ce" | "pe",
  prem: "cePrem" | "pePrem",
  premSign: 1 | -1,
): boolean {
  for (let k = points.length - 1; k >= 0; k--) {
    const j = indexAgo(points, k, 120);
    const dOi = points[k][oi] - points[j][oi];
    if (dOi > HYST_EXIT_OI) return false;
    if (dOi <= HYST_ENTER_OI) {
      const premNow = points[k][prem];
      const premPrev = points[j][prem];
      if (premNow != null && premPrev != null) {
        const dPrem = premNow - premPrev;
        if (premSign > 0 ? dPrem >= 1 : dPrem <= -1) return true;
      }
    }
  }
  return false;
}

export function seedPreMoveHistory(points: OiPoint[]): PreMovePoint[] {
  const out: PreMovePoint[] = [];
  if (!points || points.length < 10) return out;
  for (let i = 8; i < points.length; i++) {
    const s = scorePreMove({ points: points.slice(0, i + 1) });
    const t = Date.parse(points[i].t);
    if (!Number.isFinite(t)) continue;
    out.push({
      t,
      score: s.score,
      spot: points[i].spot ?? null,
      comps: s.components.filter((c) => c.points > 0).map((c) => c.key),
    });
  }
  return out;
}

export function scorePreMove(input: PreMoveInput): PreMoveScore {
  const points = (input.points ?? []).filter((p) => p && typeof p.t === "string");
  const components: PreMoveComponent[] = [];
  if (points.length < 8) {
    return { score: 0, max: PREMOVE_MAX, state: "quiet", components, reasons: [] };
  }

  const last = points.length - 1;

  let putSold = 0;
  let samples = 0;
  for (let i = Math.max(0, last - STREAK_SAMPLES + 1); i <= last; i++) {
    samples++;
    const r = readAt(points, i);
    if (r?.reason === "puts sold") putSold++;
  }
  if (samples > 0 && putSold >= STREAK_MIN) {
    components.push({
      key: "put-writing",
      label: "puts sold",
      points: 2,
      detail: `${putSold}/${samples} of the last 5 min`,
    });
  }

  // 2) Call OI builds over 2 minutes.
  const i2m = indexAgo(points, last, 120);
  const dCe = points[last].ce - points[i2m].ce;
  if (dCe >= 500_000) {
    components.push({
      key: "call-build",
      label: "calls bought",
      points: 2,
      detail: `CE OI +${(dCe / 1e6).toFixed(2)}M / 2m`,
    });
  }

  // 2b) Call short-covering: OI falls while premium is bid. This is the
  // squeeze fuel the build-only score missed on 2026-10-28: call writers
  // covered 6.6M of CE OI into the 12:58 move while the wall eroded.
  if (hysteresisActive(points, "ce", "cePrem", 1)) {
    components.push({
      key: "call-cover",
      label: "calls covered",
      points: 2,
      detail: `CE OI ${(dCe / 1e6).toFixed(2)}M / 2m, premium bid`,
    });
  }

  // 2c) Put unwind: PE OI falls while put premium falls. Buyers exiting /
  // writers covering into strength — bullish de-risking, not a squeeze.
  const dPe = points[last].pe - points[i2m].pe;
  if (hysteresisActive(points, "pe", "pePrem", -1)) {
    components.push({
      key: "put-unwind",
      label: "puts unwound",
      points: 2,
      detail: `PE OI ${(dPe / 1e6).toFixed(2)}M / 2m, premium fell`,
    });
  }

  // 3) Call premium bid richer than the delta-implied move.
  const ceResidual = premiumResidual(
    points[last].cePrem,
    points[i2m].cePrem,
    points[last].spot,
    points[i2m].spot,
    "ce",
  );
  if (ceResidual != null && ceResidual > 0.01) {
    components.push({
      key: "call-premium",
      label: "calls bid",
      points: 1,
      detail: `premium ${(ceResidual * 100).toFixed(1)}% over implied`,
    });
  }

  // 4) Dealer gamma: only a fresh negative→positive flip counts. The
  // arming-outcomes backtest (559 events) found a plain rise worse than
  // its absence at 15m (49.4% hit with vs 55.1% without), so the
  // "GEX rising" path is dropped; the flip variant still awards the point.
  const rows = (input.rows ?? []).filter((r) => r && typeof r.net_gex === "number");
  if (rows.length >= 3) {
    const gexLast = Number(rows[rows.length - 1].net_gex);
    const gexPrev = Number(rows[Math.max(0, rows.length - 6)].net_gex);
    const flipped = gexLast > 0 && rows.slice(-6).some((r) => Number(r.net_gex) < 0);
    if (flipped) {
      components.push({
        key: "gex",
        label: "GEX flipped positive",
        points: 1,
        detail: `net GEX ${gexLast.toFixed(1)} (was ${gexPrev.toFixed(1)})`,
      });
    }
  }

  // 5) Participation: volume running above its own baseline.
  const rvol = Math.max(input.pressure?.last3Ratio ?? 0, input.pressure?.lastRatio ?? 0);
  if (rvol >= 1.8) {
    components.push({
      key: "rvol",
      label: "volume expanding",
      points: 1,
      detail: `${rvol.toFixed(1)}× the 20-min median`,
    });
  }

  // Chase-risk badge, excluded from the score: subtracting IV/RV > 1.2 blinded
  // cover-squeeze detection, and the morning RV warm-up makes it near-permanent.
  const iv = input.regime?.iv ?? null;
  const rv = input.regime?.rv ?? null;
  if (iv != null && rv != null && rv > 0 && iv / rv > 1.2) {
    components.push({
      key: "iv-rich",
      label: "IV rich",
      points: -2,
      detail: `IV/RV ${(iv / rv).toFixed(2)}`,
    });
  }

  // Positives only: the iv-rich badge is displayed but never subtracts.
  const score = components.reduce((sum, c) => sum + (c.points > 0 ? c.points : 0), 0);
  const state = score >= PREMOVE_ARMED ? "armed" : score >= PREMOVE_WATCH ? "watch" : "quiet";
  return {
    score,
    max: PREMOVE_MAX,
    state,
    components,
    reasons: components.filter((c) => c.points > 0).map((c) => c.label),
  };
}

/** Downside mirror of `scorePreMove` (fuel only, no penalty component):
 *  put-buying streak, calls sold/unwound, put-premium bid, fresh negative
 *  GEX flip (a plain fall is dropped per the arming-outcomes backtest),
 *  shared volume expansion. Same 0-11 shape and thresholds. */
export function scorePreMoveDown(input: PreMoveInput): PreMoveScore {
  const points = (input.points ?? []).filter((p) => p && typeof p.t === "string");
  const components: PreMoveComponent[] = [];
  if (points.length < 8) {
    return { score: 0, max: PREMOVE_MAX, state: "quiet", components, reasons: [] };
  }

  const last = points.length - 1;

  let putBought = 0;
  let samples = 0;
  for (let i = Math.max(0, last - STREAK_SAMPLES + 1); i <= last; i++) {
    samples++;
    const r = readAt(points, i);
    if (r?.reason === "puts bought") putBought++;
  }
  if (samples > 0 && putBought >= STREAK_MIN) {
    components.push({
      key: "put-buying",
      label: "puts bought",
      points: 2,
      detail: `${putBought}/${samples} of the last 5 min`,
    });
  }

  const i2m = indexAgo(points, last, 120);
  const dCe = points[last].ce - points[i2m].ce;
  const cePremNow = points[last].cePrem;
  const cePremPrev = points[i2m].cePrem;
  if (
    dCe >= 500_000 &&
    cePremNow != null &&
    cePremPrev != null &&
    cePremNow - cePremPrev < 0
  ) {
    components.push({
      key: "calls-sold",
      label: "calls sold",
      points: 2,
      detail: `CE OI +${(dCe / 1e6).toFixed(2)}M / 2m, premium fell`,
    });
  }
  if (hysteresisActive(points, "ce", "cePrem", -1)) {
    components.push({
      key: "calls-unwound",
      label: "calls unwound",
      points: 2,
      detail: `CE OI ${(dCe / 1e6).toFixed(2)}M / 2m, premium fell`,
    });
  }

  const peResidual = premiumResidual(
    points[last].pePrem,
    points[i2m].pePrem,
    points[last].spot,
    points[i2m].spot,
    "pe",
  );
  if (peResidual != null && peResidual > 0.01) {
    components.push({
      key: "puts-bid",
      label: "puts bid",
      points: 1,
      detail: `premium ${(peResidual * 100).toFixed(1)}% over implied`,
    });
  }

  // Fresh pos→neg flip only: the backtest found a plain GEX fall on down
  // events a negative predictor (42.3% 15m hit, −1.51 mean).
  const rows = (input.rows ?? []).filter((r) => r && typeof r.net_gex === "number");
  if (rows.length >= 3) {
    const gexLast = Number(rows[rows.length - 1].net_gex);
    const gexPrev = Number(rows[Math.max(0, rows.length - 6)].net_gex);
    const flipped = gexLast < 0 && rows.slice(-6).some((r) => Number(r.net_gex) > 0);
    if (flipped) {
      components.push({
        key: "gex",
        label: "GEX flipped negative",
        points: 1,
        detail: `net GEX ${gexLast.toFixed(1)} (was ${gexPrev.toFixed(1)})`,
      });
    }
  }

  const rvol = Math.max(input.pressure?.last3Ratio ?? 0, input.pressure?.lastRatio ?? 0);
  if (rvol >= 1.8) {
    components.push({
      key: "rvol",
      label: "volume expanding",
      points: 1,
      detail: `${rvol.toFixed(1)}× the 20-min median`,
    });
  }

  const score = components.reduce((sum, c) => sum + (c.points > 0 ? c.points : 0), 0);
  const state = score >= PREMOVE_ARMED ? "armed" : score >= PREMOVE_WATCH ? "watch" : "quiet";
  return {
    score,
    max: PREMOVE_MAX,
    state,
    components,
    reasons: components.filter((c) => c.points > 0).map((c) => c.label),
  };
}

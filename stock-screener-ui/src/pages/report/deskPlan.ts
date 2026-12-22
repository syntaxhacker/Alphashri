/**
 * Desk plan — a deterministic two-sided read of the live Nifty report.
 *
 * This module is deliberately pure: no network, no LLM, no clock. Every number
 * is derived from the report the caller already has, so the same payload always
 * produces the same plan (and the tests can pin it). The output mirrors the way
 * a desk argues both sides of a level:
 *
 *   Bear: "Don't buy puts into support — spot is 28 pts above 22,700, the PE
 *          already ran, IV/RV is rich. Do: wait for a 1-min close below 22,690,
 *          stop above resistance, target the next support."
 *   Bull: the symmetric version.
 *
 * Missing blocks are normal on old snapshots and partial payloads. Every helper
 * treats absent/non-finite values as `null`, and a reason is omitted when its
 * inputs are missing — this builder never throws.
 *
 * The module is split so each part stays readable:
 *   - `./deskPlanTypes`   — the data contract.
 *   - `./deskPlanLevels`  — the structural levels and the plan's thresholds.
 *   - `./deskPlanReasons` — one numeric sentence per reason bucket.
 *   - this file           — the entries, the "don't do this" list and the
 *                           plan builder that ties it all together.
 */

import type { NiftyReport } from "@/types/niftyReport";
import { gexRegimeAtSpot } from "./niftyGex";
import {
  CHASE_PTS,
  CHASE_PREMIUM_PCT,
  MIN_RR,
  MIN_STOP_PTS,
  PROJECT_R,
  RICH_IV_RV,
  STOP_BUFFER_PCT,
  computeLevels,
  fmtDeskNum,
  positive,
  round2,
  type Levels,
} from "./deskPlanLevels";
import {
  fiveMinMove,
  gammaReason,
  oiReason,
  premiumRun,
  readVol,
  structureReason,
  trendReason,
  volReason,
} from "./deskPlanReasons";
import type {
  DeskBias,
  DeskEntry,
  DeskPlan,
  DeskReason,
  DeskSide,
  DeskSideKey,
} from "./deskPlanTypes";

/** The plan's public surface — re-exported so callers have one import path. */
export { DESK_REASON_TAGS } from "./deskPlanTypes";
export type {
  DeskBias,
  DeskEntry,
  DeskEntryKind,
  DeskPlan,
  DeskReason,
  DeskReasonTag,
  DeskSide,
  DeskSideKey,
} from "./deskPlanTypes";
export { fmtDeskNum } from "./deskPlanLevels";

export function fmtDeskRr(rr: number | null | undefined): string {
  if (rr === null || rr === undefined || !Number.isFinite(rr) || rr <= 0) return "—";
  return rr.toFixed(1);
}

/**
 * The single directional verdict, exactly as specified by the desk.
 *
 * The gamma regime is read **spot-relative** (the sign of the cumulative net
 * gamma up to spot), never the raw payload flag: an older/stored payload can
 * carry `regime: "long"` from the book total while spot sits below the flip —
 * the plan then said BULLISH while the gamma strip said SHORT (the 09:36
 * contradiction). `gexRegimeAtSpot` re-derives it from the strike profile and
 * only falls back to the payload's own value when the profile does not cover
 * spot.
 */
export function deskBias(report: NiftyReport): DeskBias {
  const spot = positive(report.spot);
  const pp = positive(report.pivots?.pp);
  const ema20 = positive(report.strength?.ema20);
  const gex = report.gex;
  const backendRegime =
    gex?.regime && String(gex.regime).trim() ? String(gex.regime).trim() : "flat";
  const regime = gexRegimeAtSpot(gex, spot ?? 0, backendRegime);
  if (spot === null || pp === null || ema20 === null) return "neutral";
  if (spot < pp && spot < ema20 && regime === "short") return "bearish";
  if (spot > pp && spot > ema20 && regime === "long") return "bullish";
  return "neutral";
}

function stopBuffer(level: number): number {
  return Math.max(MIN_STOP_PTS, level * STOP_BUFFER_PCT);
}

function pickTarget(
  trigger: number,
  stop: number,
  candidates: Array<number | null | undefined>,
  direction: "up" | "down",
): number | null {
  const risk = Math.abs(stop - trigger);
  if (risk <= 0) return null;

  const valid: number[] = [];
  for (const raw of candidates) {
    const level = positive(raw);
    if (level === null) continue;
    if (direction === "up" ? level <= trigger : level >= trigger) continue;
    if (valid.includes(level)) continue;
    valid.push(level);
  }
  valid.sort((a, b) => (direction === "up" ? a - b : b - a));

  for (const target of valid) {
    if (Math.abs(target - trigger) / risk >= MIN_RR) return target;
  }

  const projected = direction === "up" ? trigger + PROJECT_R * risk : trigger - PROJECT_R * risk;
  return projected > 0 ? round2(projected) : null;
}

function rewardRisk(
  trigger: number | null,
  stop: number | null,
  target: number | null,
): number | null {
  if (trigger === null || stop === null || target === null) return null;
  const risk = Math.abs(stop - trigger);
  const reward = Math.abs(target - trigger);
  if (risk <= 0 || reward <= 0) return null;
  return Math.round((reward / risk) * 100) / 100;
}

function sideCandidates(report: NiftyReport, levels: Levels, direction: "up" | "down"): number[] {
  const pivots = report.pivots ?? null;
  const gexLevels = report.gex?.levels;
  const raw: Array<number | null | undefined> =
    direction === "down"
      ? [
          pivots?.s1,
          pivots?.s2,
          pivots?.s3,
          gexLevels?.fuelDown?.strike,
          ...levels.putWalls,
          levels.maxPain,
          levels.sessionLow,
        ]
      : [
          pivots?.r1,
          pivots?.r2,
          pivots?.r3,
          gexLevels?.resistance?.strike,
          gexLevels?.fuelUp?.strike,
          ...levels.callWalls,
          levels.maxPain,
        ];
  return raw.filter((level): level is number => typeof level === "number" && Number.isFinite(level));
}

function emptyEntry(trigger: string): DeskEntry {
  return {
    kind: "none",
    trigger,
    triggerLevel: null,
    stop: null,
    target: null,
    rr: null,
  };
}

function breakEntry(report: NiftyReport, levels: Levels, direction: "up" | "down"): DeskEntry {
  const trigger = direction === "down" ? levels.downsideBreak : levels.resistance;
  if (trigger === null) return emptyEntry("wait for pivots/GEX levels to print");

  const stop = round2(trigger + (direction === "down" ? 1 : -1) * stopBuffer(trigger));
  const target = pickTarget(trigger, stop, sideCandidates(report, levels, direction), direction);
  const triggerText =
    direction === "down"
      ? `1-min close below ${fmtDeskNum(trigger)} (${
          trigger === levels.sessionLow ? "below session low" : "below support"
        })`
      : `1-min close above ${fmtDeskNum(trigger)}`;
  return {
    kind: "break",
    trigger: triggerText,
    triggerLevel: trigger,
    stop,
    target,
    rr: rewardRisk(trigger, stop, target),
  };
}

/** Counter-case: rejection at resistance (bear) or a failed breakdown at
 *  support (bull), targeting the opposite structural level when it is closer. */
function counterEntry(report: NiftyReport, levels: Levels, direction: "up" | "down"): DeskEntry | null {
  const trigger = direction === "down" ? levels.resistance : levels.support;
  if (trigger === null) return null;

  const stop = round2(trigger + (direction === "down" ? 1 : -1) * stopBuffer(trigger));
  const opposite = direction === "down" ? levels.support : levels.resistance;
  const oppositePays =
    opposite !== null && (direction === "down" ? opposite < trigger : opposite > trigger);
  const target = oppositePays
    ? opposite
    : pickTarget(trigger, stop, sideCandidates(report, levels, direction), direction);
  const kind: "rejection" | "failed_breakdown" =
    direction === "down" ? "rejection" : "failed_breakdown";
  const triggerText =
    direction === "down"
      ? `reject ${fmtDeskNum(trigger)}`
      : `failed breakdown at ${fmtDeskNum(trigger)}`;
  return {
    kind,
    trigger: triggerText,
    triggerLevel: trigger,
    stop,
    target,
    rr: rewardRisk(trigger, stop, target),
  };
}

function legName(side: DeskSideKey): "puts" | "calls" {
  return side === "bear" ? "puts" : "calls";
}

function buildDoNots(
  side: DeskSideKey,
  report: NiftyReport,
  levels: Levels,
  ratio: number | null,
): string[] {
  const out: string[] = [];
  const leg = legName(side);
  const level = side === "bear" ? levels.support : levels.resistance;
  const levelName = side === "bear" ? "support" : "resistance";
  const breakVerb = side === "bear" ? "below" : "above";

  if (level !== null) {
    if (ratio !== null && ratio > RICH_IV_RV) {
      out.push(
        `Don't buy ${leg} into ${fmtDeskNum(level)} ${levelName} with IV/RV ${ratio.toFixed(2)} (> ${RICH_IV_RV}) — premium is rich; wait for a 1-min close ${breakVerb}.`,
      );
    } else if (ratio !== null) {
      out.push(
        `Don't buy ${leg} into ${fmtDeskNum(level)} ${levelName} at IV/RV ${ratio.toFixed(2)} (< ${RICH_IV_RV}) — no vol edge; require a 1-min close ${breakVerb} first.`,
      );
    } else {
      out.push(
        `Don't buy ${leg} into ${fmtDeskNum(level)} ${levelName} before a 1-min close ${breakVerb}.`,
      );
    }
  }

  const chase: string[] = [];
  const move = fiveMinMove(report.intraday);
  if (move !== null && (side === "bear" ? move <= -CHASE_PTS : move >= CHASE_PTS)) {
    chase.push(`spot ${move > 0 ? "+" : ""}${move.toFixed(0)} pts in 5 min`);
  }
  const premium = premiumRun(report, side === "bear" ? "pe" : "ce");
  if (premium !== null && premium.pct >= CHASE_PREMIUM_PCT) {
    chase.push(
      `${leg === "puts" ? "PE" : "CE"} ${premium.open.toFixed(1)}→${premium.ltp.toFixed(1)} (+${premium.pct.toFixed(1)}%)`,
    );
  }
  if (chase.length > 0) {
    out.push(
      `Don't chase after the move: ${chase.join(" and ")} — wait for the retest.`,
    );
  }

  out.push(
    "Don't stack a third long-premium leg — two legs max, risk ≤ 1% of capital.",
  );
  return out;
}

function buildSide(
  side: DeskSideKey,
  planBias: DeskBias,
  report: NiftyReport,
  levels: Levels,
): DeskSide {
  const isBear = side === "bear";
  const ratioIv = readVol(report).ratio;
  const active = planBias === (isBear ? "bearish" : "bullish");

  const direction = isBear ? "down" : "up";
  const primary = breakEntry(report, levels, direction);
  const alternate = counterEntry(report, levels, direction);

  const reasons = [
    trendReason(report, side, levels.spot),
    gammaReason(report, levels.spot),
    oiReason(report, side),
    volReason(report),
    structureReason(report, side, levels),
  ].filter((reason): reason is DeskReason => reason !== null);

  const directionalAction = isBear
    ? "Sell rallies / buy puts on a failed retest"
    : "Buy dips / buy calls on a reclaim";

  return {
    side,
    bias: active ? planBias : "neutral",
    action: planBias === "neutral" ? "Wait" : directionalAction,
    entryKind: primary.kind,
    entryTrigger: primary.trigger,
    triggerLevel: primary.triggerLevel,
    stop: primary.stop,
    target: primary.target,
    rr: primary.rr,
    alternate,
    doNots: buildDoNots(side, report, levels, ratioIv),
    reasons,
  };
}

/**
 * Last plan per report object, validated by a content key instead of the
 * object identity: the same frame feeds the chart lines, the decision strip
 * and the desk-plan panel, and each of them used to rebuild the plan. A
 * serialised report is ~9x cheaper than the build (0.26 ms vs 2.4 ms on an
 * 80-strike / 375-candle frame) and exact - a mutated field anywhere in the
 * payload changes the key, so an in-place mutation can never serve a stale
 * plan. The WeakMap key keeps the cache bounded (it dies with the report).
 */
const planCache = new WeakMap<NiftyReport, { key: string; plan: DeskPlan }>();

/**
 * Build both sides of the desk plan from the live report. Pure and total:
 * a report missing `gex`, `pivots`, `strikes` (or all of them) still returns a
 * NEUTRAL plan with whatever reasons its remaining blocks can support.
 */
export function buildDeskPlan(report: NiftyReport): DeskPlan {
  let key: string | null = null;
  try {
    key = JSON.stringify(report) ?? null;
  } catch {
    // A non-serialisable payload (cycle, bigint) simply skips the cache.
    key = null;
  }
  if (key !== null) {
    const cached = planCache.get(report);
    if (cached !== undefined && cached.key === key) return cached.plan;
  }
  const plan = computeDeskPlan(report);
  if (key !== null) planCache.set(report, { key, plan });
  return plan;
}

function computeDeskPlan(report: NiftyReport): DeskPlan {
  const levels = computeLevels(report);
  const bias = deskBias(report);
  return {
    bias,
    spot: levels.spot,
    support: levels.support,
    resistance: levels.resistance,
    downsideBreak: levels.downsideBreak,
    waitNote: buildWaitNote(levels),
    bull: buildSide("bull", bias, report, levels),
    bear: buildSide("bear", bias, report, levels),
  };
}

/** One-line neutral instruction: the two levels that would start a trade. */
function buildWaitNote(levels: Levels): string {
  const up = levels.resistance;
  const down = levels.downsideBreak;
  if (up !== null && down !== null) {
    return `Wait for a reclaim of ${fmtDeskNum(up)} or a close below ${fmtDeskNum(down)}.`;
  }
  if (up !== null) return `Wait for a reclaim of ${fmtDeskNum(up)}.`;
  if (down !== null) return `Wait for a close below ${fmtDeskNum(down)}.`;
  return "Wait for pivots/GEX levels to print.";
}

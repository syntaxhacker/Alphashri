/**
 * Shared heatmap domain helpers for the NIFTY OI heatmap and the ΔOI heatmap.
 *
 * Both builders read the same tape rows and must agree on what an empty plot
 * means, which session a tape belongs to, what the coverage summary counts and
 * when a memo may skip a rebuild. One implementation here keeps those rules
 * from drifting apart (the ΔOI builder was originally a port of the NIFTY one).
 */

import { clockLabel as tapeClockLabel } from "./tapeRange";

/** Minimal tape-row surface these helpers read. */
export interface HeatmapRowLike {
  t?: string;
  spot?: number;
  chain?: Record<string, unknown> | null;
}

/**
 * Why the plot has nothing to draw. One empty state for three different facts
 * is what made the pane read as a shrug:
 *   no-data       — the recorder saved the session without a chain snapshot.
 *   market-closed — nothing to record yet (clock, not a fault).
 *   failed        — the tape feed returned nothing during a live session, which
 *                   is a fetched-nothing result, not a quiet market.
 */
export type HeatmapEmptyKind = "no-data" | "market-closed" | "failed";

export const HEATMAP_FEED_GRACE_MINUTES = 9 * 60 + 20;

export interface HeatmapEmptyKindArgs {
  hasTape: boolean;
  hasChain: boolean;
  marketOpen: boolean;
  /** True when the tape belongs to an already-finished session (replay/EOD).
   *  The clock is then irrelevant: a closed market cannot explain a gap in a
   *  session that has already been recorded. */
  pastSession?: boolean;
  /** IST minute-of-day for "now"; omit to skip the grace-window branch. */
  minutes?: number;
}

export function heatmapEmptyKindCore(args: HeatmapEmptyKindArgs): HeatmapEmptyKind {
  // A tape with rows but no chain snapshot is a *source* gap, not a clock gap:
  // the recorder was writing spot but never persisted a chain.
  if (args.hasTape && !args.hasChain) return "no-data";
  if (args.pastSession) return "no-data";
  if (!args.marketOpen) return "market-closed";
  if (args.minutes != null && args.minutes < HEATMAP_FEED_GRACE_MINUTES) return "market-closed";
  return "failed";
}

/** IST calendar date (`YYYY-MM-DD`) of a tape stamp, or null when unusable. */
export function heatmapSessionDate(rows: readonly HeatmapRowLike[]): string | null {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const t = rows[i]?.t;
    if (typeof t === "string" && t.length >= 10) return t.slice(0, 10);
  }
  return null;
}

export interface HeatmapCoverage {
  rows: number;
  chainRows: number;
  strikes: number;
  first: string;
  last: string;
}

export function heatmapCoverage(rows: readonly HeatmapRowLike[]): HeatmapCoverage {
  const strikes = new Set<number>();
  let chainRows = 0;
  for (const row of rows) {
    if (!row || !row.chain || typeof row.chain !== "object") continue;
    const keys = Object.keys(row.chain);
    if (keys.length === 0) continue;
    chainRows += 1;
    for (const key of keys) {
      const strike = Number(key);
      if (Number.isFinite(strike) && strike > 0) strikes.add(strike);
    }
  }
  const stamped = rows.filter((row) => row && typeof row.t === "string" && row.t.length > 0);
  const sorted = [...stamped].sort((a, b) => (a.t! < b.t! ? -1 : a.t! > b.t! ? 1 : 0));
  return {
    rows: rows.length,
    chainRows,
    strikes: strikes.size,
    first: sorted.length > 0 ? tapeClockLabel(sorted[0].t) : "",
    last: sorted.length > 0 ? tapeClockLabel(sorted[sorted.length - 1].t) : "",
  };
}

// Cheap content signature of a tape row array: row count, the last row's
// timestamp and spot, plus its chain's strike keys. Equal content yields the
// same signature, so a model memo keyed on it skips rebuilds when a tape tick
// hands over a fresh-but-equal array.
export function tapeSignature(rows: readonly HeatmapRowLike[]): string {
  if (rows.length === 0) return "0";
  const last = rows[rows.length - 1];
  const keys = last.chain ? Object.keys(last.chain).sort().join(",") : "";
  return `${rows.length}|${last.t}|${last.spot ?? ""}|${keys}`;
}

/** [p50,p75,p90,p95,p99,max] over nonzero |v|, nearest-rank ceil(p·n)−1. */
export function heatPctThresholds(absValues: readonly number[]): number[] {
  const sorted = absValues
    .map((v) => Math.round(Math.abs(v)))
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  if (sorted.length === 0) return [0, 0, 0, 0, 0, 0];
  const q = (p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
  return [q(0.5), q(0.75), q(0.9), q(0.95), q(0.99), sorted[sorted.length - 1]];
}

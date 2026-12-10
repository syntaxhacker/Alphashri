/**
 * ΔOI heatmap model — pure transform, no store, no network.
 *
 * Ports the recorder-replay semantics (`compute_heat_maxes`,
 * `compute_heat_extremes`, `compute_episodes`, `derive_grid` in
 * `scripts/market/recorder_replay_build.py`, drawn by `drawHeat` in
 * `reports/sensex_2026-12-09/recorder-replay.html`) onto the tape rows the
 * report already serves:
 *
 *   - cell value = net ΔOI (ΔCE + ΔPE) per strike, `d5` vs the row
 *     `lagFrames` earlier (frame 0 while i < lag) or `since` vs frame 0;
 *     null unless both legs are present at both endpoints.
 *   - grid = union of chain strikes within ±widthPts of the median row
 *     spot, capped to the `maxStrikes` nearest that median (ties to the
 *     lower strike, mirroring `derive_grid`), sorted ascending.
 *   - percentiles are nearest-rank over nonzero |cell| per mode.
 *   - episodes are the greedy 5-frame tape-total covering/surge rules.
 *
 * Input rows are never mutated: sorting copies the array and every derived
 * array/object below is freshly built.
 */

import { chainLeg, type ChainMap } from "./chainTuple";
import { median, safeNum, safeNumNull } from "@/utils/reportParsers";
import { clockLabel as tapeClockLabel } from "./tapeRange";

/** Minimal tape-row surface the ΔOI builder reads (subset of NiftyTapeRow). */
export interface DoiTapeRow {
  t: string;
  spot: number;
  ce_oi?: number | null;
  pe_oi?: number | null;
  walls?: { call?: number; put?: number } | null;
  chain?: ChainMap | null;
  chain_truncated?: boolean;
  chain_center?: number | null;
  chain_window_pts?: number;
}

export type DoiMode = "d5" | "since";

/** Mode labels for the heatmap toggle (d5 = net ΔOI over the last 5 frames). */
export const DOI_MODE_LABELS: Record<DoiMode, string> = {
  d5: "Δ5f",
  since: "Since open",
};

export interface DoiFrame {
  index: number;
  t: string;
  spot: number | null;
}

export interface DoiExtreme {
  frame: number;
  strike: number;
  value: number;
}

export interface DoiModeExtremes {
  /** First-occurrence maximum cell (mirrors the Python extremes; the value
   *  can be ≤ 0 when no strictly positive cell exists — the painter
   *  sign-checks before marking, exactly like the HTML `◆` rule). */
  write: DoiExtreme | null;
  cover: DoiExtreme | null;
}

export interface DoiColumnExtreme {
  frame: number;
  value: number;
}

export type DoiEpisodeType = "CALL_COVERING" | "PUT_COVERING" | "WRITING_SURGE";
export type DoiEpisodeVerdict = "FELL" | "RALLY" | "FLAT";

export interface DoiEpisodeTopStrike {
  strike: number;
  dce: number;
  dpe: number;
}

export interface DoiEpisode {
  start: number;
  end: number;
  startT: string;
  endT: string;
  type: DoiEpisodeType;
  dce: number;
  dpe: number;
  spotDelta: number;
  after5: number;
  after15: number;
  after30: number;
  /** From after15: ≤ −20 FELL, ≥ +20 RALLY, else FLAT. */
  verdict: DoiEpisodeVerdict;
  /** True when end+30 runs past the last frame (after30 is clamped). */
  clamped: boolean;
  /** Python `top_label` format, e.g. `10000 CE -2.00M · 9900 CE -0.50M`. */
  topLabel: string;
  topStrikes: DoiEpisodeTopStrike[];
}

export interface DoiGap {
  fromIdx: number;
  toIdx: number;
  /** Missing-range text, `HH:MM–HH:MM` over the two neighbouring rows. */
  label: string;
}

export interface DoiHeatmapOptions {
  /** Half-width (pts) around the median spot for the strike union. */
  widthPts?: number;
  /** Cap on displayed strikes, nearest the median. Default 41 (±20 steps). */
  maxStrikes?: number;
  /** Δ5f lag in frames. Default 5. */
  lagFrames?: number;
  /** Covering-episode tape-total threshold. Default 1_500_000. */
  episodeMinOi?: number;
  /**
   * Session anchor kept for call-site parity with the old builder. Cells are
   * frame-indexed (since-open = frame 0), so it never shifts a base row.
   */
  startTime?: string | null;
  /** Market-open fact for `emptyKind`; the pure builder never reads a clock. */
  marketOpen?: boolean;
  /** IST minute-of-day for the empty-kind grace window. */
  minutes?: number;
  pastSession?: boolean;
}

export interface DoiHeatModel {
  strikes: number[];
  frames: DoiFrame[];
  /** Per frame × strike net ΔOI (ΔCE+ΔPE); null unless both legs present. */
  cells: { d5: (number | null)[][]; since: (number | null)[][] };
  /** Largest |cell| per mode (0 when there is no data). */
  rowMax: Record<DoiMode, number>;
  /** [p50,p75,p90,p95,p99,max] over nonzero |cell| per mode. */
  percentiles: Record<DoiMode, number[]>;
  extremes: Record<DoiMode, DoiModeExtremes>;
  /** Δ5f max/min column-summed frames (first occurrence). */
  columnExtremes: { max: DoiColumnExtreme | null; min: DoiColumnExtreme | null };
  /** Max ΔCE / ΔPE single cells in d5 mode (mobile disclosure). */
  sideExtremes: { ce: DoiExtreme | null; pe: DoiExtreme | null };
  episodes: DoiEpisode[];
  gaps: DoiGap[];
  /** Spot at frame+15 (clamped to the last frame) minus spot, per frame. */
  forward15: number[];
  emptyKind: HeatmapEmptyKind;
  coverage: HeatmapCoverage;
  medianSpot: number | null;
  empty: boolean;
}

/* ------------------------------------------------------------------ */
/* Ported helpers (verbatim semantics from niftyOiHeatmap.ts)          */
/* ------------------------------------------------------------------ */

export type HeatmapEmptyKind = "no-data" | "market-closed" | "failed";

export const HEATMAP_FEED_GRACE_MINUTES = 9 * 60 + 20;

export interface HeatmapEmptyKindArgs {
  hasTape: boolean;
  hasChain: boolean;
  marketOpen: boolean;
  pastSession?: boolean;
  minutes?: number;
}

export interface DoiEmptyKindOpts {
  marketOpen?: boolean;
  pastSession?: boolean;
  minutes?: number;
  startedAt?: string | null;
}

function emptyKindCore(args: HeatmapEmptyKindArgs): HeatmapEmptyKind {
  // A tape with rows but no chain snapshot is a *source* gap, not a clock gap:
  // the recorder was writing spot but never persisted a chain.
  if (args.hasTape && !args.hasChain) return "no-data";
  if (args.pastSession) return "no-data";
  if (!args.marketOpen) return "market-closed";
  if (args.minutes != null && args.minutes < HEATMAP_FEED_GRACE_MINUTES) return "market-closed";
  return "failed";
}

function heatmapEmptyKindFromRows(
  rows: readonly DoiTapeRow[],
  opts?: DoiEmptyKindOpts | string | null,
): HeatmapEmptyKind {
  const o: DoiEmptyKindOpts = typeof opts === "string" ? { startedAt: opts } : (opts ?? {});
  let pastSession = o.pastSession ?? false;
  const startedAt = o.startedAt ?? null;
  if (!pastSession && typeof startedAt === "string" && startedAt.length >= 10) {
    const sessionDate = heatmapSessionDate(rows);
    pastSession = sessionDate !== null && sessionDate !== startedAt.slice(0, 10);
  }
  return emptyKindCore({
    hasTape: rows.length > 0,
    hasChain: rows.some(hasChainRow),
    marketOpen: o.marketOpen ?? false,
    pastSession,
    minutes: o.minutes,
  });
}

/**
 * Why the plot has nothing to draw — the args form is the verbatim port; the
 * rows form reads tape/chain off the rows and treats a `startedAt` on a
 * different calendar date than the last row as a past session.
 */
export function heatmapEmptyKind(args: HeatmapEmptyKindArgs): HeatmapEmptyKind;
export function heatmapEmptyKind(
  rows: readonly DoiTapeRow[],
  opts?: DoiEmptyKindOpts | string | null,
): HeatmapEmptyKind;
export function heatmapEmptyKind(
  rowsOrArgs: HeatmapEmptyKindArgs | readonly DoiTapeRow[],
  opts?: DoiEmptyKindOpts | string | null,
): HeatmapEmptyKind {
  // `Array.isArray` alone does not narrow a readonly-array union for TS;
  // the predicate below makes both branches narrow to a single overload.
  if (isTapeRowArray(rowsOrArgs)) return heatmapEmptyKindFromRows(rowsOrArgs, opts);
  return emptyKindCore(rowsOrArgs);
}

function isTapeRowArray(
  value: HeatmapEmptyKindArgs | readonly DoiTapeRow[],
): value is readonly DoiTapeRow[] {
  return Array.isArray(value);
}

/** IST calendar date (`YYYY-MM-DD`) of a tape stamp, or null when unusable. */
export function heatmapSessionDate(rows: readonly DoiTapeRow[]): string | null {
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

export function heatmapCoverage(rows: readonly DoiTapeRow[]): HeatmapCoverage {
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
  const sorted = [...stamped].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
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
export function tapeSignature(rows: readonly DoiTapeRow[]): string {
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

/* ------------------------------------------------------------------ */
/* Builder                                                             */
/* ------------------------------------------------------------------ */

const DEFAULT_WIDTH_PTS = 500;
const DEFAULT_MAX_STRIKES = 41;
const DEFAULT_LAG_FRAMES = 5;
const DEFAULT_EPISODE_MIN_OI = 1_500_000;
const WRITING_SURGE_MIN_OI = 5_000_000;
const WRITING_SURGE_END_FRAME = 15;
const GAP_THRESHOLD_MS = 90_000;

function hasChainRow(row: DoiTapeRow): boolean {
  const c = row.chain;
  return !!c && typeof c === "object" && Object.keys(c).length > 0;
}

function positiveIntOr(value: number | undefined, fallback: number): number {
  return value != null && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

function rowTimeMs(t: string): number | null {
  const parsed = Date.parse(t);
  if (Number.isFinite(parsed)) return parsed;
  // Bare HH:MM stamps have no date to parse; minute-of-day diffs still order
  // a single session correctly.
  const m = /(\d{1,2}):(\d{2})/.exec(t ?? "");
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  return Number.isFinite(hh) && Number.isFinite(mm) ? (hh * 60 + mm) * 60_000 : null;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

/** Python `fmt_signed(v / 1e6, 2)` with the `M` suffix added by the caller. */
function fmtSignedM(v: number): string {
  const m = v / 1e6;
  const [intPart, fracPart] = Math.abs(m).toFixed(2).split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${m < 0 ? "-" : "+"}${grouped}.${fracPart}`;
}

interface EpisodeCandidate {
  type: DoiEpisodeType;
  end: number;
  dce: number;
  dpe: number;
  mag: number;
}

export function buildDoiHeatmap(
  rows: readonly DoiTapeRow[],
  opts: DoiHeatmapOptions = {},
): DoiHeatModel {
  const widthPts = opts.widthPts ?? DEFAULT_WIDTH_PTS;
  const maxStrikes = positiveIntOr(opts.maxStrikes, DEFAULT_MAX_STRIKES);
  const lagFrames = positiveIntOr(opts.lagFrames, DEFAULT_LAG_FRAMES);
  const episodeMinOi =
    opts.episodeMinOi != null && Number.isFinite(opts.episodeMinOi)
      ? opts.episodeMinOi
      : DEFAULT_EPISODE_MIN_OI;

  // Fresh sorted array — the caller's rows are never reordered or mutated.
  const asc = (rows ?? [])
    .filter((r) => r && typeof r.t === "string" && r.t.length > 0)
    .sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));

  const coverage = heatmapCoverage(asc);
  const emptyKind = heatmapEmptyKind({
    hasTape: asc.length > 0,
    hasChain: asc.some(hasChainRow),
    marketOpen: opts.marketOpen ?? false,
    pastSession: opts.pastSession,
    minutes: opts.minutes,
  });

  const frames: DoiFrame[] = asc.map((row, index) => ({
    index,
    t: row.t,
    spot: safeNumNull(row.spot),
  }));
  const spots = frames
    .map((f) => f.spot)
    .filter((s): s is number => s !== null && Number.isFinite(s) && s > 0);
  const medianSpot = spots.length > 0 ? median(spots) : null;

  // Strike grid: union within ±widthPts of the median, capped to the
  // maxStrikes nearest it (ties to the lower strike), ascending.
  let strikes: number[] = [];
  if (medianSpot !== null && Number.isFinite(medianSpot)) {
    const universe = new Set<number>();
    for (const row of asc) {
      if (!hasChainRow(row)) continue;
      for (const key of Object.keys(row.chain as Record<string, unknown>)) {
        const s = Number(key);
        if (Number.isFinite(s) && s > 0 && Math.abs(s - medianSpot) <= widthPts) universe.add(s);
      }
    }
    const uniq = [...universe].sort((a, b) => a - b);
    strikes =
      uniq.length <= maxStrikes
        ? uniq
        : uniq
            .sort((a, b) => Math.abs(a - medianSpot) - Math.abs(b - medianSpot) || a - b)
            .slice(0, maxStrikes)
            .sort((a, b) => a - b);
  }

  // Per-frame leg ladder over the grid (null = leg absent at that strike).
  const n = asc.length;
  const ceLadder: (number | null)[][] = asc.map((row) =>
    strikes.map((s) => chainLeg(row.chain, s).ceOi),
  );
  const peLadder: (number | null)[][] = asc.map((row) =>
    strikes.map((s) => chainLeg(row.chain, s).peOi),
  );

  const netDelta = (
    ladderCe: (number | null)[][],
    ladderPe: (number | null)[][],
    i: number,
    base: number,
    s: number,
  ): number | null => {
    const ceNow = ladderCe[i]?.[s];
    const ceBase = ladderCe[base]?.[s];
    const peNow = ladderPe[i]?.[s];
    const peBase = ladderPe[base]?.[s];
    if (ceNow == null || ceBase == null || peNow == null || peBase == null) return null;
    return ceNow - ceBase + (peNow - peBase);
  };

  const dce5: (number | null)[][] = [];
  const dpe5: (number | null)[][] = [];
  const cellsD5: (number | null)[][] = [];
  const cellsSince: (number | null)[][] = [];
  for (let i = 0; i < n; i++) {
    const base5 = Math.max(0, i - lagFrames);
    const rowDce: (number | null)[] = [];
    const rowDpe: (number | null)[] = [];
    const rowD5: (number | null)[] = [];
    const rowSince: (number | null)[] = [];
    for (let s = 0; s < strikes.length; s++) {
      const ceNow = ceLadder[i][s];
      const ceBase5 = ceLadder[base5][s];
      const peNow = peLadder[i][s];
      const peBase5 = peLadder[base5][s];
      const dce = ceNow != null && ceBase5 != null ? ceNow - ceBase5 : null;
      const dpe = peNow != null && peBase5 != null ? peNow - peBase5 : null;
      rowDce.push(dce);
      rowDpe.push(dpe);
      rowD5.push(dce !== null && dpe !== null ? dce + dpe : null);
      rowSince.push(netDelta(ceLadder, peLadder, i, 0, s));
    }
    dce5.push(rowDce);
    dpe5.push(rowDpe);
    cellsD5.push(rowD5);
    cellsSince.push(rowSince);
  }

  const rowMaxOf = (cells: (number | null)[][]): number => {
    let max = 0;
    for (const row of cells) {
      for (const v of row) {
        if (v !== null && Math.abs(v) > max) max = Math.abs(v);
      }
    }
    return max;
  };
  const rowMax: Record<DoiMode, number> = {
    d5: rowMaxOf(cellsD5),
    since: rowMaxOf(cellsSince),
  };
  const percentiles: Record<DoiMode, number[]> = {
    d5: heatPctThresholds(cellsD5.flatMap((row) => row.filter((v): v is number => v !== null))),
    since: heatPctThresholds(
      cellsSince.flatMap((row) => row.filter((v): v is number => v !== null)),
    ),
  };

  // First-occurrence extremes: strict comparisons keep the earliest frame,
  // then the earliest (lowest) strike on a tie.
  const extremesOf = (cells: (number | null)[][]): DoiModeExtremes => {
    let write: DoiExtreme | null = null;
    let cover: DoiExtreme | null = null;
    for (let i = 0; i < cells.length; i++) {
      for (let s = 0; s < strikes.length; s++) {
        const v = cells[i][s];
        if (v === null) continue;
        if (write === null || v > write.value) write = { frame: i, strike: strikes[s], value: v };
        if (cover === null || v < cover.value) cover = { frame: i, strike: strikes[s], value: v };
      }
    }
    return { write, cover };
  };
  const extremes: Record<DoiMode, DoiModeExtremes> = {
    d5: extremesOf(cellsD5),
    since: extremesOf(cellsSince),
  };

  let columnMax: DoiColumnExtreme | null = null;
  let columnMin: DoiColumnExtreme | null = null;
  for (let i = 0; i < n; i++) {
    let total = 0;
    for (const v of cellsD5[i] ?? []) {
      if (v !== null) total += v;
    }
    if (columnMax === null || total > columnMax.value) columnMax = { frame: i, value: total };
    if (columnMin === null || total < columnMin.value) columnMin = { frame: i, value: total };
  }

  const sideMaxOf = (ladder: (number | null)[][]): DoiExtreme | null => {
    let best: DoiExtreme | null = null;
    for (let i = 0; i < ladder.length; i++) {
      for (let s = 0; s < strikes.length; s++) {
        const v = ladder[i][s];
        if (v === null) continue;
        if (best === null || v > best.value) best = { frame: i, strike: strikes[s], value: v };
      }
    }
    return best;
  };
  const sideExtremes = { ce: sideMaxOf(dce5), pe: sideMaxOf(dpe5) };

  const gaps: DoiGap[] = [];
  for (let i = 1; i < n; i++) {
    const from = rowTimeMs(asc[i - 1].t);
    const to = rowTimeMs(asc[i].t);
    if (from === null || to === null) continue;
    if (to - from > GAP_THRESHOLD_MS) {
      gaps.push({
        fromIdx: i - 1,
        toIdx: i,
        label: `${tapeClockLabel(asc[i - 1].t)}–${tapeClockLabel(asc[i].t)}`,
      });
    }
  }

  const spotAt = (i: number): number => safeNum(asc[i]?.spot);
  const forward15 = asc.map((_, i) => {
    const target = Math.min(n - 1, i + 15);
    return frames[i]?.spot != null && frames[target]?.spot != null
      ? (frames[target].spot as number) - (frames[i].spot as number)
      : 0;
  });

  // Episodes: greedy 5-frame tape-total rules (Python `compute_episodes`).
  const ceTotals = asc.map((row) => safeNum(row.ce_oi));
  const peTotals = asc.map((row) => safeNum(row.pe_oi));
  const candidates: EpisodeCandidate[] = [];
  for (let j = lagFrames; j < n; j++) {
    const dce = ceTotals[j] - ceTotals[j - lagFrames];
    const dpe = peTotals[j] - peTotals[j - lagFrames];
    if (dce <= -episodeMinOi) {
      candidates.push({ type: "CALL_COVERING", end: j, dce, dpe, mag: Math.abs(dce) });
    }
    if (dpe <= -episodeMinOi) {
      candidates.push({ type: "PUT_COVERING", end: j, dce, dpe, mag: Math.abs(dpe) });
    }
  }
  let surge: EpisodeCandidate | null = null;
  for (let j = lagFrames; j < Math.min(WRITING_SURGE_END_FRAME, n); j++) {
    const dce = ceTotals[j] - ceTotals[j - lagFrames];
    const dpe = peTotals[j] - peTotals[j - lagFrames];
    const combined = dce + dpe;
    if (combined >= WRITING_SURGE_MIN_OI && (surge === null || combined > surge.mag)) {
      surge = { type: "WRITING_SURGE", end: j, dce, dpe, mag: combined };
    }
  }
  if (surge !== null) candidates.push(surge);
  candidates.sort(
    (a, b) => b.mag - a.mag || a.end - b.end || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0),
  );
  const picked: EpisodeCandidate[] = [];
  for (const c of candidates) {
    if (picked.some((p) => Math.abs(c.end - p.end) < lagFrames)) continue;
    picked.push(c);
  }
  picked.sort((a, b) => a.end - b.end);

  const episodes: DoiEpisode[] = picked.map((c) => {
    const start = c.end - lagFrames;
    const deltas: DoiEpisodeTopStrike[] = [];
    for (let s = 0; s < strikes.length; s++) {
      const dce = dce5[c.end]?.[s] ?? null;
      const dpe = dpe5[c.end]?.[s] ?? null;
      const hasLeg =
        c.type === "CALL_COVERING" ? dce !== null : c.type === "PUT_COVERING" ? dpe !== null : dce !== null && dpe !== null;
      if (hasLeg) deltas.push({ strike: strikes[s], dce: dce ?? 0, dpe: dpe ?? 0 });
    }
    const ranked = deltas;
    const top =
      c.type === "CALL_COVERING"
        ? [...ranked].sort((a, b) => a.dce - b.dce).slice(0, 3)
        : c.type === "PUT_COVERING"
          ? [...ranked].sort((a, b) => a.dpe - b.dpe).slice(0, 3)
          : [...ranked].sort((a, b) => b.dce + b.dpe - (a.dce + a.dpe)).slice(0, 3);
    const topLabel =
      c.type === "CALL_COVERING"
        ? top.map((d) => `${d.strike} CE ${fmtSignedM(d.dce)}M`).join(" · ")
        : c.type === "PUT_COVERING"
          ? top.map((d) => `${d.strike} PE ${fmtSignedM(d.dpe)}M`).join(" · ")
          : top.map((d) => `${d.strike} CE ${fmtSignedM(d.dce)}M / PE ${fmtSignedM(d.dpe)}M`).join(" · ");

    const endSpot = spotAt(c.end);
    const after = (k: number): number => round2(spotAt(Math.min(n - 1, c.end + k)) - endSpot);
    const after5 = after(5);
    const after15 = after(15);
    const after30 = after(30);
    return {
      start,
      end: c.end,
      startT: tapeClockLabel(asc[start].t),
      endT: tapeClockLabel(asc[c.end].t),
      type: c.type,
      dce: Math.round(c.dce),
      dpe: Math.round(c.dpe),
      spotDelta: round2(endSpot - spotAt(start)),
      after5,
      after15,
      after30,
      verdict: after15 <= -20 ? "FELL" : after15 >= 20 ? "RALLY" : "FLAT",
      clamped: c.end + 30 > n - 1,
      topLabel,
      topStrikes: top,
    };
  });

  return {
    strikes,
    frames,
    cells: { d5: cellsD5, since: cellsSince },
    rowMax,
    percentiles,
    extremes,
    columnExtremes: { max: columnMax, min: columnMin },
    sideExtremes,
    episodes,
    gaps,
    forward15,
    emptyKind,
    coverage,
    medianSpot,
    empty: n === 0 || medianSpot === null || strikes.length === 0,
  };
}

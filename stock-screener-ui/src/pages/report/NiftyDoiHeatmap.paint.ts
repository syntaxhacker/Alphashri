/** ΔOI heatmap canvas paint: ports recorder-replay `drawHeat` (sqrt cells,
 * 4% deadband, ≥60% double-stroke/≥80% glow, stepped walls, spot overlay,
 * ◆/moment/aftermath pills + callouts) onto the Lane-A model. Colours are
 * palette tokens only; `doiGeom` is shared with the facade hover math. */

import { formatNumberIN } from "@/utils/ui-helpers";
import {
  alpha, BG, DOI_ADDED, DOI_ADDED_PILL_TEXT,
  DOI_CLOSED, DOI_CLOSED_PILL_TEXT, DOI_MOMENT_PILL, DOI_PILL_TEXT, LEVEL_CALL_WALL,
  LEVEL_PUT_WALL, MARKER_BORDER, MONO, PRIMARY, TEXT_MUTED,
} from "@/ui/palette";
import {
  FONT_12, clamp, drawAftermathPills, drawCalloutBoxes, drawCalloutLeaders, drawPill, drawPlayheadLine,
  drawPlayheadPill, drawSpotLabel, drawWallLabels, pillWidth, planEpisodeCallouts, planWallLabels, playheadPillPlan,
  type BoxRect, type PillPlan,
} from "./NiftyDoiHeatmap.paintOverlays";
export { fmtSignedPts } from "./NiftyDoiHeatmap.paintOverlays";
import type {
  DoiEpisode,
  DoiFrame,
  DoiHeatModel,
  DoiMode,
} from "./doiHeatmap";
import { clockLabel } from "./tapeRange";

/* Colour + formatting helpers (mirror the replay `heat*` helpers) */

const FONT_AXIS = `12px ${MONO}`;
const FONT_13 = `600 13px ${MONO}`;

/** Replay `heatColorCss`: sqrt intensity from a 0.25 alpha floor. */
export function heatColorCss(sign: number, frac: number): string {
  const f = Math.max(0, Math.min(1, frac));
  const a = 0.25 + 0.75 * Math.sqrt(f);
  return alpha(sign >= 0 ? DOI_ADDED : DOI_CLOSED, a);
}

/** Fraction (-1..1) → gradient/legend position (0..1), sqrt-warped. */
export function heatPosForFrac(frac: number): number {
  const a = Math.min(1, Math.abs(frac));
  return frac < 0 ? 0.5 - 0.5 * Math.sqrt(a) : 0.5 + 0.5 * Math.sqrt(a);
}

/** Legend gradient built from the same sqrt stops the cells use. */
export function doiHeatGradientCss(_max?: number): string {
  const stops: string[] = [];
  for (const f of [1, 9 / 16, 4 / 16, 1 / 16]) {
    stops.push(`${heatColorCss(-1, f)} ${((0.5 - 0.5 * Math.sqrt(f)) * 100).toFixed(1)}%`);
  }
  stops.push(`${BG} 50%`);
  for (const f of [1 / 16, 4 / 16, 9 / 16, 1]) {
    stops.push(`${heatColorCss(1, f)} ${((0.5 + 0.5 * Math.sqrt(f)) * 100).toFixed(1)}%`);
  }
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}

export function fmtCompactHM(v: number): string {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${(a / 1_000_000).toFixed(1)}M`;
  if (a >= 1_000) return `${Math.round(a / 1_000)}k`;
  return `${Math.round(a)}`;
}
/** Signed compact value, e.g. `+727k` / `−632k` (replay `fmtHeatVal`). */
export function fmtHeatVal(v: number): string {
  return `${v < 0 ? "−" : "+"}${fmtCompactHM(Math.abs(v))}`;
}
export function fmtCompactStrike(v: number): string {
  if (Math.abs(v) >= 10_000) {
    const s = (v / 1_000).toFixed(1);
    return s.endsWith(".0") ? s.slice(0, -2) : s;
  }
  return `${Math.round(v)}`;
}
export function fmtBandLabel(s0: number, s1: number): string {
  const suf = Math.abs(s1) >= 10_000 ? "k" : "";
  if (s0 === s1) return `${fmtCompactStrike(s0)}${suf}`;
  return `${fmtCompactStrike(s0)}–${fmtCompactStrike(s1)}${suf}`;
}
/* Display rows: per-strike, or 12 contiguous bands (prepared in the facade) */
export interface DoiRowRange {
  /** First strike index (ascending) covered by this display row. */
  s0: number;
  s1: number;
  strike0: number;
  strike1: number;
  label: string;
}
export interface PreparedDoi {
  useBands: boolean;
  rows: DoiRowRange[];
  labels: string[];
  /** Per frame × display row net ΔOI; band rows sum the present strikes. */
  cells: (number | null)[][];
  rowMax: number;
  /** [p50,p75,p90,p95,p99,max] over the prepared cells. */
  percentiles: number[];
}


/** Display row containing a strike (nearest-edge fallback outside the grid). */
export function rowForStrike(prepared: PreparedDoi, strike: number): number {
  let best = 0;
  let bestDist = Infinity;
  prepared.rows.forEach((r, i) => {
    if (strike >= r.strike0 && strike <= r.strike1) {
      best = i;
      bestDist = -1;
      return;
    }
    const d = Math.min(Math.abs(strike - r.strike0), Math.abs(strike - r.strike1));
    if (bestDist >= 0 && d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return best;
}

export function nearestRowForSpot(prepared: PreparedDoi, spot: number | null): number {
  if (prepared.rows.length === 0) return 0;
  if (spot === null || !Number.isFinite(spot)) return Math.floor(prepared.rows.length / 2);
  let best = 0;
  let bestDist = Infinity;
  prepared.rows.forEach((r, i) => {
    const d = Math.min(Math.abs(spot - r.strike0), Math.abs(spot - r.strike1));
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return best;
}

/* Geometry — the single mapping shared by paint and hover */

export interface DoiGeom {
  left: number; right: number; top: number; bottom: number;
  plotW: number; plotH: number; cellW: number; cellH: number;
  rowCount: number; frameCount: number; useBands: boolean;
}

export const DOI_PAD_T = 6;
export const DOI_PAD_B = 16;

export function doiGeom(width: number, height: number, rowCount: number, frameCount: number, useBands: boolean): DoiGeom {
  const left = useBands ? 76 : 56;
  const right = Math.max(left + 1, width - 10);
  const top = DOI_PAD_T;
  const bottom = Math.max(top + 1, height - DOI_PAD_B);
  return {
    left,
    right,
    top,
    bottom,
    plotW: right - left,
    plotH: bottom - top,
    cellW: frameCount > 0 ? (right - left) / frameCount : 0,
    cellH: rowCount > 0 ? (bottom - top) / rowCount : 0,
    rowCount,
    frameCount,
    useBands,
  };
}

export function xCenterOf(g: DoiGeom, frame: number): number {
  return g.left + (frame + 0.5) * g.cellW;
}
export function yCenterOfRow(g: DoiGeom, rowAsc: number): number {
  return g.top + (g.rowCount - 1 - rowAsc + 0.5) * g.cellH;
}

/** Strike-value → y on the continuous strike scale (clamped to the grid). */
export function yForStrike(g: DoiGeom, strikes: readonly number[], v: number): number {
  if (strikes.length === 0) return g.top + g.plotH / 2;
  const lo = strikes[0];
  const hi = strikes[strikes.length - 1];
  const span = Math.max(1, hi - lo);
  const frac = Math.max(0, Math.min(1, (v - lo) / span));
  return g.bottom - frac * g.plotH;
}

/* Canvas paint */

export interface DoiPaintInput {
  model: DoiHeatModel; mode: DoiMode; prepared: PreparedDoi;
  width: number; height: number; playheadIdx: number;
  callWalls: readonly (number | null)[]; putWalls: readonly (number | null)[];
  hover: { frame: number; row: number } | null;
}

type Ctx = CanvasRenderingContext2D;
type Rect = [number, number, number, number];


function strokeRects(ctx: Ctx, rects: readonly Rect[], color: string, width: number, shadow?: string) {
  if (rects.length === 0) return;
  ctx.save();
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  if (shadow) {
    ctx.shadowColor = shadow;
    ctx.shadowBlur = 6;
  }
  ctx.beginPath();
  for (const rc of rects) ctx.rect(rc[0], rc[1], rc[2], rc[3]);
  ctx.stroke();
  ctx.restore();
}

function drawGapHatch(ctx: Ctx, g: DoiGeom, model: DoiHeatModel) {
  for (const gap of model.gaps) {
    const x0 = xCenterOf(g, Math.max(0, gap.fromIdx));
    const x1 = xCenterOf(g, Math.min(g.frameCount - 1, gap.toIdx));
    if (x1 - x0 < 1) continue;
    ctx.save();
    ctx.fillStyle = alpha(TEXT_MUTED, 0.1);
    ctx.fillRect(x0, g.top, x1 - x0, g.plotH);
    ctx.beginPath();
    ctx.rect(x0, g.top, x1 - x0, g.plotH);
    ctx.clip();
    ctx.strokeStyle = alpha(TEXT_MUTED, 0.35);
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let lx = x0 - g.plotH; lx < x1; lx += 6) {
      ctx.moveTo(lx, g.bottom);
      ctx.lineTo(lx + g.plotH, g.top);
    }
    ctx.stroke();
    ctx.restore();
  }
}

interface ExtCell {
  i: number;
  r: number;
  raw: number;
  pos: boolean;
}

/** Contiguous ≥minRaw cells per row merged into span rects (one stroke each). */
function extremeSpans(g: DoiGeom, cells: readonly ExtCell[], minRaw: number, pos?: boolean): Rect[] {
  const byRow = new Map<number, number[]>();
  for (const c of cells) {
    if (c.raw < minRaw || (pos !== undefined && c.pos !== pos)) continue;
    const a = byRow.get(c.r) ?? [];
    a.push(c.i);
    byRow.set(c.r, a);
  }
  const out: Rect[] = [];
  byRow.forEach((cols, r) => {
    cols.sort((a, b) => a - b);
    const y0 = g.top + (g.rowCount - 1 - r) * g.cellH + 0.75;
    let start = cols[0];
    let prev = cols[0];
    const flush = (end: number) => {
      out.push([
        g.left + start * g.cellW + 0.75,
        y0,
        Math.max(1, (end - start + 1) * g.cellW - 1.5),
        Math.max(1, g.cellH - 1.5),
      ]);
    };
    for (let k = 1; k < cols.length; k++) {
      if (cols[k] === prev + 1) prev = cols[k];
      else {
        flush(prev);
        start = prev = cols[k];
      }
    }
    flush(prev);
  });
  return out;
}

function drawCells(ctx: Ctx, g: DoiGeom, input: DoiPaintInput) {
  const extCells: ExtCell[] = [];
  const { prepared } = input;
  const max = Math.max(1, prepared.rowMax);
  for (let i = 0; i < g.frameCount; i++) {
    const x0 = g.left + i * g.cellW;
    for (let r = 0; r < g.rowCount; r++) {
      const v = prepared.cells[i]?.[r] ?? null;
      if (v === null || v === 0) continue;
      const raw = Math.min(1, Math.abs(v) / max);
      if (raw < 0.04) continue;
      const yRow = g.top + (g.rowCount - 1 - r) * g.cellH;
      ctx.fillStyle = heatColorCss(v > 0 ? 1 : -1, raw);
      ctx.fillRect(x0, yRow, g.cellW + 0.5, g.cellH + 0.5);
      if (raw >= 0.6) extCells.push({ i, r, raw, pos: v > 0 });
    }
  }
  // Span-merge contiguous ≥60% cells per row; stroke each span once (dark
  // keyline + inset white core). Glow only on wide spans at cellW ≥ 8px.
  const spans = extremeSpans(g, extCells, 0.6);
  if (g.cellW >= 8) {
    const glowAdd = extremeSpans(g, extCells, 0.8, true).filter((rc) => rc[2] >= 16);
    const glowClose = extremeSpans(g, extCells, 0.8, false).filter((rc) => rc[2] >= 16);
    strokeRects(ctx, glowAdd, alpha(DOI_ADDED, 0.85), 1.5, alpha(DOI_ADDED, 0.85));
    strokeRects(ctx, glowClose, alpha(DOI_CLOSED, 0.85), 1.5, alpha(DOI_CLOSED, 0.85));
  }
  strokeRects(ctx, spans, alpha(BG, 0.85), 3);
  // White inset only on spans ≥12px wide (dark keyline alone on narrow spans).
  const inner = spans
    .filter((rc) => rc[2] >= 12)
    .map((rc): Rect => [rc[0] + 1.5, rc[1] + 1.5, Math.max(1, rc[2] - 3), Math.max(1, rc[3] - 3)]);
  strokeRects(ctx, inner, MARKER_BORDER, 1.5);
}

function drawSteppedWall(ctx: Ctx, g: DoiGeom, strikes: readonly number[], vals: readonly (number | null)[], color: string) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  let pen = false;
  for (let i = 0; i < g.frameCount; i++) {
    const v = vals[i];
    if (v === null || v === undefined || !Number.isFinite(v)) {
      pen = false;
      continue;
    }
    const xa = g.left + i * g.cellW;
    const xb = g.left + (i + 1) * g.cellW;
    const ya = yForStrike(g, strikes, v);
    if (!pen) {
      ctx.moveTo(xa, ya);
      pen = true;
    }
    ctx.lineTo(xb, ya);
    const next = vals[i + 1];
    if (i + 1 < g.frameCount && next !== null && next !== undefined && Number.isFinite(next)) {
      ctx.lineTo(xb, yForStrike(g, strikes, next));
    }
  }
  ctx.stroke();
  ctx.restore();
}

function pathSpot(ctx: Ctx, g: DoiGeom, strikes: readonly number[], spots: readonly (number | null)[], upto: number) {
  ctx.beginPath();
  let pen = false;
  for (let i = 0; i <= upto && i < g.frameCount; i++) {
    const s = spots[i];
    if (s === null || s === undefined || !Number.isFinite(s)) {
      pen = false;
      continue;
    }
    const x = xCenterOf(g, i);
    const y = yForStrike(g, strikes, s);
    if (!pen) {
      ctx.moveTo(x, y);
      pen = true;
    } else ctx.lineTo(x, y);
  }
}

function drawSpot(ctx: Ctx, g: DoiGeom, input: DoiPaintInput) {
  const spots = input.model.frames.map((f) => f.spot);
  ctx.save();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = alpha(MARKER_BORDER, 0.55);
  pathSpot(ctx, g, input.model.strikes, spots, g.frameCount - 1);
  ctx.stroke();
  ctx.strokeStyle = alpha(MARKER_BORDER, 0.95);
  pathSpot(ctx, g, input.model.strikes, spots, Math.max(0, Math.min(g.frameCount - 1, input.playheadIdx)));
  ctx.stroke();
  ctx.restore();
}

function drawAtmAndHover(ctx: Ctx, g: DoiGeom, input: DoiPaintInput) {
  const p = Math.max(0, Math.min(g.frameCount - 1, input.playheadIdx));
  const spot = input.model.frames[p]?.spot ?? null;
  ctx.save();
  ctx.strokeStyle = MARKER_BORDER;
  ctx.lineWidth = 1;
  const atmRow = nearestRowForSpot(input.prepared, spot);
  ctx.strokeRect(
    g.left + p * g.cellW + 0.5,
    g.top + (g.rowCount - 1 - atmRow) * g.cellH + 0.5,
    Math.max(1, g.cellW - 1),
    Math.max(1, g.cellH - 1),
  );
  ctx.restore();
  if (input.hover) {
    const { frame, row } = input.hover;
    if (frame >= 0 && frame < g.frameCount && row >= 0 && row < g.rowCount) {
      ctx.save();
      ctx.strokeStyle = PRIMARY;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(
        g.left + frame * g.cellW + 0.5,
        g.top + (g.rowCount - 1 - row) * g.cellH + 0.5,
        Math.max(1, g.cellW - 1),
        Math.max(1, g.cellH - 1),
      );
      ctx.setLineDash([]);
      ctx.restore();
    }
  }
}

interface ExtremePlan extends PillPlan {
  side: "write" | "cover"; x: number; y: number; lab: string;
}

function planExtremes(
  ctx: Ctx,
  g: DoiGeom,
  input: DoiPaintInput,
  wallRects: readonly BoxRect[] = [],
): ExtremePlan[] {
  const plans: ExtremePlan[] = [];
  const exMode = input.model.extremes[input.mode];
  (["write", "cover"] as const).forEach((side) => {
    const ex = exMode[side];
    if (!ex) return;
    if (side === "write" && !(ex.value > 0)) return;
    if (side === "cover" && !(ex.value < 0)) return;
    if (input.model.strikes.indexOf(ex.strike) < 0) return;
    const row = rowForStrike(input.prepared, ex.strike);
    const x = xCenterOf(g, ex.frame);
    const y = yCenterOfRow(g, row);
    const lab = fmtHeatVal(ex.value);
    const pw = Math.min(200, pillWidth(ctx, lab, FONT_13));
    const ph = 19;
    const exRight = g.useBands ? g.right - 92 : g.right - 1;
    let cx = x + pw / 2 + 9;
    if (cx + pw / 2 > exRight) cx = x - pw / 2 - 9;
    cx = clamp(cx, g.left + pw / 2 + 1, exRight - pw / 2 - 1);
    let cy = y - 14;
    if (cy - ph / 2 < g.top + 1) cy = y + 14;
    cy = clamp(cy, g.top + ph / 2 + 1, g.bottom - ph / 2 - 1);
    // Tier-shift down past wall-label rects / earlier extreme pills (≥8px gaps).
    let guardE = 0;
    while (guardE++ < 6) {
      const rc: BoxRect = { x0: cx - pw / 2, y0: cy - ph / 2, x1: cx + pw / 2, y1: cy + ph / 2 };
      const hitWall = wallRects.some(
        (p) => !(rc.x1 + 8 <= p.x0 || p.x1 + 8 <= rc.x0) && !(rc.y1 + 8 <= p.y0 || p.y1 + 8 <= rc.y0),
      );
      const hitPlan = plans.some((pl) => pillsOverlap({ cx, cy, w: pw, h: ph }, pl));
      if (!hitWall && !hitPlan) break;
      cy = clamp(cy + ph + 8, g.top + ph / 2 + 1, g.bottom - ph / 2 - 1);
    }
    plans.push({ side, x, y, lab, cx, cy, w: pw, h: ph });
  });
  return plans;
}

function pillsOverlap(a: PillPlan, b: PillPlan): boolean {
  return Math.abs(a.cx - b.cx) < (a.w + b.w) / 2 + 8 && Math.abs(a.cy - b.cy) < (a.h + b.h) / 2 + 8;
}

function drawExtreme(
  plans: readonly ExtremePlan[],
  ctx: Ctx,
  g: DoiGeom,
  wallRects: readonly BoxRect[] = [],
) {
  for (const pl of plans) {
    // ◆ centre inside a wall-label rect: shift the diamond (not the pill) out.
    let dx = pl.x;
    const r = 7;
    for (const w of wallRects) {
      if (dx >= w.x0 && dx <= w.x1 && pl.y >= w.y0 && pl.y <= w.y1) {
        const left = w.x0 - r - 4;
        dx = left >= g.left + r ? left : clamp(w.x1 + r + 4, g.left + r, g.right - r);
      }
    }
    dx = clamp(dx, g.left + r, g.right - r);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(dx, pl.y - r);
    ctx.lineTo(dx + r, pl.y);
    ctx.lineTo(dx, pl.y + r);
    ctx.lineTo(dx - r, pl.y);
    ctx.closePath();
    ctx.fillStyle = MARKER_BORDER;
    ctx.fill();
    ctx.strokeStyle = alpha(BG, 0.85);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
    drawPill(
      ctx,
      pl.lab,
      pl.cx,
      pl.cy,
      pl.side === "write" ? DOI_ADDED : DOI_CLOSED,
      pl.side === "write" ? DOI_ADDED_PILL_TEXT : DOI_CLOSED_PILL_TEXT,
      FONT_13,
    );
  }
}

interface MomentPlan {
  x: number;
  lab: string;
  rect: PillPlan;
}

/** Moment line+pill placement only (no drawing) so callout leaders can be
 *  planned/drawn underneath the moment pills. Mutates extreme plan cy. */
function planMoments(
  ctx: Ctx,
  g: DoiGeom,
  input: DoiPaintInput,
  plans: ExtremePlan[],
  seedAvoid: readonly PillPlan[] = [],
  phRect: PillPlan | null = null,
): MomentPlan[] {
  const placed: PillPlan[] = [...seedAvoid];
  const out: MomentPlan[] = [];
  if (input.mode !== "d5") return out;
  const cols = [input.model.columnExtremes.max, input.model.columnExtremes.min];
  const seen = new Set<number>();
  for (const cm of cols) {
    if (!cm || seen.has(cm.frame)) continue;
    seen.add(cm.frame);
    const x = xCenterOf(g, cm.frame);
    const lab = `Σ5m ${fmtHeatVal(cm.value)}`;
    const pw = pillWidth(ctx, lab, FONT_12);
    const ph = 18;
    const rect: PillPlan = {
      cx: clamp(x, g.left + pw / 2 + 1, g.right - pw / 2 - 1),
      cy: g.top + 9,
      w: pw,
      h: ph,
    };
    for (const pl of plans) {
      if (pillsOverlap(rect, pl)) pl.cy = clamp(pl.y + 14, g.top + pl.h / 2 + 1, g.bottom - pl.h / 2 - 1);
    }
    if (phRect && pillsOverlap(rect, phRect)) {
      let gs = 0;
      while (gs++ < 6 && pillsOverlap(rect, phRect)) {
        rect.cx = Math.max(g.left + rect.w / 2 + 1, rect.cx - 12);
      }
      if (pillsOverlap(rect, phRect)) rect.cy += 26;
    }
    let guard = 0;
    while (guard++ < 3 && placed.some((p) => pillsOverlap(rect, p))) rect.cy += 26;
    rect.cy = Math.min(rect.cy, g.bottom - ph / 2 - 1);
    out.push({ x, lab, rect });
    placed.push(rect);
  }
  return out;
}

function drawMomentPlans(ctx: Ctx, g: DoiGeom, plans: readonly MomentPlan[]) {
  for (const mp of plans) {
    ctx.save();
    ctx.strokeStyle = alpha(MARKER_BORDER, 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(mp.x, g.top);
    ctx.lineTo(mp.x, g.bottom);
    ctx.stroke();
    ctx.restore();
    drawPill(ctx, mp.lab, mp.rect.cx, mp.rect.cy, DOI_MOMENT_PILL, DOI_PILL_TEXT, FONT_12);
  }
}

function hourTicksOf(frames: readonly DoiFrame[]): { i: number; label: string }[] {
  const out: { i: number; label: string }[] = [];
  let prevHour = "";
  frames.forEach((f, i) => {
    const lab = clockLabel(f.t);
    const hour = lab.slice(0, 2);
    if (i === 0) {
      out.push({ i, label: lab });
      prevHour = hour;
    } else if (hour !== prevHour) {
      out.push({ i, label: `${hour}:00` });
      prevHour = hour;
    }
  });
  return out;
}

function drawAxes(ctx: Ctx, g: DoiGeom, input: DoiPaintInput) {
  ctx.save();
  ctx.font = FONT_AXIS;
  ctx.fillStyle = TEXT_MUTED;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  if (input.prepared.useBands) {
    const labelEvery = Math.max(1, Math.ceil(14 / Math.max(1, g.cellH)));
    for (let b = 0; b < g.rowCount; b += labelEvery) {
      ctx.fillText(input.prepared.labels[b] ?? "", g.left - 5, yCenterOfRow(g, b));
    }
  } else {
    const step = Math.max(1, Math.ceil(14 / Math.max(1, g.cellH)));
    for (let s = 0; s < g.rowCount; s += step) {
      ctx.fillText(input.prepared.labels[s] ?? "", g.left - 5, yCenterOfRow(g, s));
    }
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const tk of hourTicksOf(input.model.frames)) {
    ctx.fillText(tk.label, xCenterOf(g, tk.i), g.bottom + 3);
  }
  ctx.restore();
}

/** Reallocates the backing buffer only when the box moved (existing pattern). */
function sizeCanvas(ctx: Ctx, canvas: HTMLCanvasElement, width: number, height: number) {
  const dpr = typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  const bufW = Math.max(1, Math.round(width * dpr));
  const bufH = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== bufW) canvas.width = bufW;
  if (canvas.height !== bufH) canvas.height = bufH;
  const styleW = `${width}px`;
  const styleH = `${height}px`;
  if (canvas.style.width !== styleW) canvas.style.width = styleW;
  if (canvas.style.height !== styleH) canvas.style.height = styleH;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

export function paintDoiHeatmap(canvas: HTMLCanvasElement, input: DoiPaintInput): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width, height } = input;
  if (!(width > 0) || !(height > 0)) return;
  if (input.model.frames.length === 0 || input.prepared.rows.length === 0) return;
  sizeCanvas(ctx, canvas, width, height);
  const g = doiGeom(width, height, input.prepared.rows.length, input.model.frames.length, input.prepared.useBands);
  drawGapHatch(ctx, g, input.model);
  drawCells(ctx, g, input);
  drawSteppedWall(ctx, g, input.model.strikes, input.callWalls, LEVEL_CALL_WALL);
  drawSteppedWall(ctx, g, input.model.strikes, input.putWalls, LEVEL_PUT_WALL);
  drawSpot(ctx, g, input);
  drawPlayheadLine(ctx, g, input);
  const wallPlans = planWallLabels(ctx, g, input);
  const wallRects = wallPlans.map((pl) => pl.rect);
  drawAtmAndHover(ctx, g, input);

  const plans = planExtremes(ctx, g, input, wallRects);
  const phPlan = playheadPillPlan(ctx, g, input);
  const wallSeed: PillPlan[] = wallPlans.map((pl) => ({
    cx: (pl.rect.x0 + pl.rect.x1) / 2,
    cy: (pl.rect.y0 + pl.rect.y1) / 2,
    w: pl.rect.x1 - pl.rect.x0,
    h: pl.rect.y1 - pl.rect.y0,
  }));
  drawWallLabels(ctx, wallPlans);
  const momentPlans = planMoments(ctx, g, input, plans, wallSeed, phPlan);
  const extremeRects: BoxRect[] = plans.map((pl) => ({
    x0: pl.cx - pl.w / 2, y0: pl.cy - pl.h / 2, x1: pl.cx + pl.w / 2, y1: pl.cy + pl.h / 2,
  }));
  const momentRects: BoxRect[] = momentPlans.map((mp) => ({
    x0: mp.rect.cx - mp.rect.w / 2, y0: mp.rect.cy - mp.rect.h / 2,
    x1: mp.rect.cx + mp.rect.w / 2, y1: mp.rect.cy + mp.rect.h / 2,
  }));
  const calloutItems =
    g.plotH >= 180
      ? planEpisodeCallouts(ctx, g, input, [...extremeRects, ...momentRects, ...wallRects])
      : [];
  if (calloutItems.length) drawCalloutLeaders(ctx, calloutItems);
  drawMomentPlans(ctx, g, momentPlans);
  drawExtreme(plans, ctx, g, wallRects);

  if (g.plotH >= 180) {
    drawCalloutBoxes(ctx, calloutItems);
  } else {
    drawAftermathPills(ctx, g, input);
  }
  const calloutRects: BoxRect[] = calloutItems.flatMap((it) => (it.pick ? [it.pick.rect] : []));
  const spotAvoid: BoxRect[] = [...wallRects, ...extremeRects, ...momentRects, ...calloutRects];
  drawSpotLabel(ctx, g, input, spotAvoid);
  drawPlayheadPill(ctx, phPlan);
  drawAxes(ctx, g, input);
}

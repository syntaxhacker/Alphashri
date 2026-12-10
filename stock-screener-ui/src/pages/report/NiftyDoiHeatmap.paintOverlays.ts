/** ΔOI heatmap overlay/label paint, extracted from the main painter:
 *  wall labels, episode callouts + aftermath pills, SPOT label and the
 *  playhead line/time pill. Shared pill helpers live here; the painter
 *  imports them (one-way runtime dependency). */

import { formatNumberIN } from "@/utils/ui-helpers";
import {
  alpha,
  BG,
  DOI_AFTER_FELL,
  DOI_AFTER_FLAT,
  DOI_AFTER_RALLY,
  DOI_PILL_TEXT,
  LEVEL_CALL_WALL,
  LEVEL_PUT_WALL,
  MARKER_BORDER,
  MONO,
  PRIMARY,
  SURFACE,
  TEXT,
} from "@/ui/palette";
import type { DoiEpisode } from "./doiHeatmap";
import { xCenterOf, yForStrike, type DoiGeom, type DoiPaintInput } from "./NiftyDoiHeatmap.paint";

export const FONT_12 = `600 12px ${MONO}`;

type Ctx = CanvasRenderingContext2D;

export interface PillPlan {
  cx: number;
  cy: number;
  w: number;
  h: number;
}
export interface BoxRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(Math.max(lo, hi), v));
}

/** Signed whole points, e.g. `+120` / `−45` (never `-0`). */
export function fmtSignedPts(v: number): string {
  return `${v < 0 ? "−" : "+"}${Math.round(Math.abs(v))}`;
}

export function pillWidth(ctx: Ctx, text: string, font: string): number {
  ctx.save();
  ctx.font = font;
  const w = ctx.measureText(text).width + 12;
  ctx.restore();
  return w;
}

export function drawPill(ctx: Ctx, text: string, cx: number, cy: number, fill: string, fg: string, font: string) {
  const m = /(\d+)px/.exec(font);
  const fs = m ? parseInt(m[1], 10) : 12;
  const pw = pillWidth(ctx, text, font);
  const ph = fs + 6;
  const x = cx - pw / 2;
  const y = cy - ph / 2;
  const r = 4;
  ctx.save();
  ctx.font = font;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + pw, y, x + pw, y + ph, r);
  ctx.arcTo(x + pw, y + ph, x, y + ph, r);
  ctx.arcTo(x, y + ph, x, y, r);
  ctx.arcTo(x, y, x + pw, y, r);
  ctx.closePath();

  ctx.fillStyle = fill;
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, cx, cy);
  ctx.restore();
  return { w: pw, h: ph };
}

export function roundedRectPath(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/* Wall labels: planned first (rects seed pill placement), drawn late. */

export interface WallPlan {
  text: string;
  color: string;
  rect: BoxRect;
  /** Text anchor (right-aligned end point). */
  x: number;
  y: number;
}

/** CW/PW labels planned first (measured backing rects seed pill placement). */
export function planWallLabels(ctx: Ctx, g: DoiGeom, input: DoiPaintInput): WallPlan[] {
  const out: WallPlan[] = [];
  const add = (label: string, value: number | null | undefined, color: string) => {
    if (value === null || value === undefined || !Number.isFinite(value)) return;
    const y = yForStrike(g, input.model.strikes, value);
    if (y < g.top || y > g.bottom) return;
    const text = `${label} ${formatNumberIN(Math.round(value))}`;
    ctx.save();
    ctx.font = FONT_12;
    const tw = ctx.measureText(text).width;
    ctx.restore();
    const rw = tw + 8;
    const rh = 18;
    const x1 = Math.min(g.right, g.right - 3 + 4);
    const x0 = Math.max(g.left, x1 - rw);
    out.push({ text, color, rect: { x0, y0: y - 13, x1, y1: y - 13 + rh }, x: g.right - 3, y: y - 3 });
  };
  const p = input.playheadIdx;
  add("CW", input.callWalls[p], LEVEL_CALL_WALL);
  add("PW", input.putWalls[p], LEVEL_PUT_WALL);
  return out;
}

/** Wall labels drawn after the playhead line: opaque BG backing, then text. */
export function drawWallLabels(ctx: Ctx, plans: readonly WallPlan[]) {
  for (const pl of plans) {
    ctx.save();
    roundedRectPath(ctx, pl.rect.x0, pl.rect.y0, pl.rect.x1 - pl.rect.x0, pl.rect.y1 - pl.rect.y0, 3);
    ctx.fillStyle = BG;
    ctx.fill();
    ctx.font = FONT_12;
    ctx.textAlign = "right";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = pl.color;
    ctx.fillText(pl.text, pl.x, pl.y);
    ctx.restore();
  }
}

/* Episode aftermath glyphs/pills + callouts. */

function afterColorOf(ep: DoiEpisode): string {
  return ep.verdict === "FELL" ? DOI_AFTER_FELL : ep.verdict === "RALLY" ? DOI_AFTER_RALLY : DOI_AFTER_FLAT;
}
function afterGlyphOf(ep: DoiEpisode): string {
  return ep.verdict === "FELL" ? "▼" : ep.verdict === "RALLY" ? "▲" : "◆";
}

function drawAftermathGlyph(ctx: Ctx, x: number, y: number, ep: DoiEpisode) {
  ctx.save();
  ctx.font = `12px ${MONO}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = afterColorOf(ep);
  ctx.fillText(afterGlyphOf(ep), x, y);
  ctx.restore();
}

function isCovering(ep: DoiEpisode): boolean {
  return ep.type === "CALL_COVERING" || ep.type === "PUT_COVERING";
}

function episodeSpotPoint(g: DoiGeom, input: DoiPaintInput, ep: DoiEpisode): { x: number; y: number } | null {
  const spot = input.model.frames[ep.end]?.spot;
  if (spot === null || spot === undefined || !Number.isFinite(spot)) return null;
  return { x: xCenterOf(g, ep.end), y: yForStrike(g, input.model.strikes, spot) };
}

export function drawAftermathPills(ctx: Ctx, g: DoiGeom, input: DoiPaintInput) {
  const placed: { x: number; y: number; w: number }[] = [];
  input.model.episodes.forEach((ep, epi) => {
    if (!isCovering(ep)) return;
    const pt = episodeSpotPoint(g, input, ep);
    if (!pt) return;
    drawAftermathGlyph(ctx, pt.x, pt.y, ep);
    const lab = fmtSignedPts(ep.after15);
    const pw = pillWidth(ctx, lab, FONT_12);
    const ph = 18;
    const dir = ep.verdict === "RALLY" ? -1 : ep.verdict === "FELL" ? 1 : epi % 2 ? 1 : -1;
    const cx = clamp(pt.x, g.left + pw / 2 + 1, g.right - pw / 2 - 1);
    let cy = pt.y + dir * 17;
    for (let pg = 0; pg < 6; pg++) {
      const clash = placed.some((p) => Math.abs(cy - p.y) < 18 && Math.abs(cx - p.x) < (pw + p.w) / 2);
      if (!clash) break;
      cy += dir * 18;
    }
    cy = clamp(cy, g.top + ph / 2 + 1, g.bottom - ph / 2 - 1);
    drawPill(ctx, lab, cx, cy, afterColorOf(ep), DOI_PILL_TEXT, FONT_12);
    placed.push({ x: cx, y: cy, w: pw });
  });
}

interface CalloutPick {
  rect: BoxRect;
  w: number;
  h: number;
  l1: string;
  l2: string;
}

/** Tiered placement vs placed rects; null when no candidate clears them, so
 *  the box is suppressed instead of painted over a seeded pill/wall rect. */
function pickCalloutRect(
  ctx: Ctx,
  g: DoiGeom,
  ep: DoiEpisode,
  epi: number,
  pt: { x: number; y: number },
  placedRects: readonly BoxRect[],
): CalloutPick | null {
  const l1 = `${ep.type} ${ep.endT}`;
  const l2 = `${ep.verdict} ${fmtSignedPts(ep.after15)} pts · +15m`;
  ctx.save();
  ctx.font = FONT_12;
  const coW = Math.min(220, Math.max(ctx.measureText(l1).width, ctx.measureText(l2).width) + 12);
  ctx.restore();
  const coH = 34;
  let dir = ep.verdict === "RALLY" ? -1 : ep.verdict === "FELL" ? 1 : epi % 2 ? 1 : -1;
  const cx0 = clamp(pt.x, g.left + coW / 2 + 1, g.right - coW / 2 - 1);
  const base = coH / 2 + 10;
  const step = coH + 18;
  if (dir < 0 && pt.y - base - coH / 2 < g.top + 1) dir = 1;
  if (dir > 0 && pt.y + base + coH / 2 > g.bottom - 1) dir = -1;
  const cand = (cx: number, dy: number): BoxRect => {
    const cy = clamp(pt.y + dy, g.top + coH / 2 + 1, g.bottom - coH / 2 - 1);
    return { x0: cx - coW / 2, y0: cy - coH / 2, x1: cx + coW / 2, y1: cy + coH / 2 };
  };
  const free = (rc: BoxRect) =>
    !placedRects.some(
      (p) => !(rc.x1 + 8 <= p.x0 || p.x1 + 8 <= rc.x0) && !(rc.y1 + 18 <= p.y0 || p.y1 + 18 <= rc.y0),
    );
  const seen = new Set<string>();
  const tryPick = (cx: number, dy: number): BoxRect | null => {
    const c = cand(cx, dy);
    const key = `${Math.round(c.x0)},${Math.round(c.y0)}`;
    if (seen.has(key)) return null;
    seen.add(key);
    return free(c) ? c : null;
  };
  let pick: BoxRect | null = null;
  for (let t = 0; t < 3 && !pick; t++) pick = tryPick(cx0, dir * (base + t * step));
  for (let s = 1; s <= 6 && !pick; s++) {
    for (const sg of [-1, 1]) {
      const cxS = clamp(cx0 + sg * 12 * s, g.left + coW / 2 + 1, g.right - coW / 2 - 1);
      for (let t = 0; t < 3 && !pick; t++) pick = tryPick(cxS, dir * (base + t * step));
      if (pick) break;
    }
  }
  // Wider net before suppressing: opposite side, half-tier vertical steps and
  // x-slides out to both plot edges (clamped candidates dedupe via `seen`).
  if (!pick) {
    const xs: number[] = [];
    for (let s = 0; s <= 16; s++) {
      xs.push(clamp(cx0 - 12 * s, g.left + coW / 2 + 1, g.right - coW / 2 - 1));
      xs.push(clamp(cx0 + 12 * s, g.left + coW / 2 + 1, g.right - coW / 2 - 1));
    }
    xs.push(g.left + coW / 2 + 1, g.right - coW / 2 - 1);
    for (let k = 0; k <= 10 && !pick; k++) {
      for (const sign of [-dir, dir]) {
        const dy = sign * (base + k * (step / 2));
        for (const cx of xs) {
          pick = tryPick(cx, dy);
          if (pick) break;
        }
        if (pick) break;
      }
    }
  }
  return pick ? { rect: pick, w: coW, h: coH, l1, l2 } : null;
}

function drawCalloutLeader(ctx: Ctx, ep: DoiEpisode, pt: { x: number; y: number }, pick: CalloutPick) {
  const { rect } = pick;
  const ccy = (rect.y0 + rect.y1) / 2;
  ctx.save();
  ctx.strokeStyle = afterColorOf(ep);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(clamp(pt.x, rect.x0, rect.x1), pt.y < ccy ? rect.y0 : rect.y1);
  ctx.lineTo(pt.x, pt.y);
  ctx.stroke();
  ctx.restore();
}

function drawCalloutBox(ctx: Ctx, ep: DoiEpisode, pick: CalloutPick) {
  const { rect, w, h, l1, l2 } = pick;
  const ccx = (rect.x0 + rect.x1) / 2;
  const ccy = (rect.y0 + rect.y1) / 2;
  const col = afterColorOf(ep);
  ctx.save();
  roundedRectPath(ctx, rect.x0, rect.y0, w, h, 6);
  ctx.fillStyle = alpha(SURFACE, 0.92);
  ctx.fill();
  ctx.strokeStyle = col;
  ctx.stroke();
  ctx.font = FONT_12;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = TEXT;
  ctx.fillText(l1, ccx, ccy - 7);
  ctx.fillStyle = col;
  ctx.fillText(l2, ccx, ccy + 7);
  ctx.restore();
}

export interface CalloutItem {
  ep: DoiEpisode;
  pt: { x: number; y: number };
  /** Null when suppressed: glyph still paints, box + leader do not. */
  pick: CalloutPick | null;
}

/** Callout placement only (no drawing) so leaders can paint under pills. */
export function planEpisodeCallouts(
  ctx: Ctx,
  g: DoiGeom,
  input: DoiPaintInput,
  seed: readonly BoxRect[],
): CalloutItem[] {
  const placedRects: BoxRect[] = [...seed];
  const items: CalloutItem[] = [];
  const eps = [...input.model.episodes].sort((a, b) => a.end - b.end);
  eps.forEach((ep, epi) => {
    const pt = episodeSpotPoint(g, input, ep);
    if (!pt) return;
    const pick = pickCalloutRect(ctx, g, ep, epi, pt, placedRects);
    items.push({ ep, pt, pick });
    if (pick) placedRects.push(pick.rect);
  });
  return items;
}

/** Pass 1: glyphs + leader lines (under moment/extreme pills and boxes). */
export function drawCalloutLeaders(ctx: Ctx, items: readonly CalloutItem[]) {
  for (const it of items) {
    drawAftermathGlyph(ctx, it.pt.x, it.pt.y, it.ep);
    if (it.pick) drawCalloutLeader(ctx, it.ep, it.pt, it.pick);
  }
}

/** Pass 2: callout boxes over the leaders. */
export function drawCalloutBoxes(ctx: Ctx, items: readonly CalloutItem[]) {
  for (const it of items) if (it.pick) drawCalloutBox(ctx, it.ep, it.pick);
}

/* Playhead line + HH:MM pill (line early, pill last). */

function playheadTimeLabel(t: string | undefined): string | null {
  if (!t) return null;
  const iso = t.slice(11, 16);
  if (/^\d{2}:\d{2}$/.test(iso)) return iso;
  const m = /(\d{2}):(\d{2})/.exec(t);
  return m ? `${m[1]}:${m[2]}` : null;
}

export interface PlayheadPillPlan extends PillPlan {
  lab: string;
  px: number;
}

/** HH:MM pill plan at the plot top (shared by moment avoidance + final draw). */
export function playheadPillPlan(ctx: Ctx, g: DoiGeom, input: DoiPaintInput): PlayheadPillPlan | null {
  const p = Math.max(0, Math.min(g.frameCount - 1, input.playheadIdx));
  const lab = playheadTimeLabel(input.model.frames[p]?.t);
  if (!lab) return null;
  ctx.save();
  ctx.font = FONT_12;
  const pw = ctx.measureText(lab).width + 10;
  ctx.restore();
  const px = xCenterOf(g, p);
  return { lab, px, cx: clamp(px, g.left + pw / 2, g.right - pw / 2), cy: g.top + 10, w: pw, h: 16 };
}

/** Bold amber playhead line, drawn before wall labels/pills so text stays readable. */
export function drawPlayheadLine(ctx: Ctx, g: DoiGeom, input: DoiPaintInput) {
  const p = Math.max(0, Math.min(g.frameCount - 1, input.playheadIdx));
  const px = xCenterOf(g, p);
  ctx.save();
  ctx.strokeStyle = alpha(PRIMARY, 0.95);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(px, g.top);
  ctx.lineTo(px, g.bottom);
  ctx.stroke();
  ctx.restore();
}

/** HH:MM time pill, drawn last so it stays visible over the line and pills. */
export function drawPlayheadPill(ctx: Ctx, plan: PlayheadPillPlan | null) {
  if (!plan) return;
  ctx.save();
  roundedRectPath(ctx, plan.cx - plan.w / 2, plan.cy - plan.h / 2, plan.w, plan.h, 4);
  ctx.fillStyle = PRIMARY;
  ctx.fill();
  ctx.font = FONT_12;
  ctx.fillStyle = DOI_PILL_TEXT;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(plan.lab, plan.cx, plan.cy);
  ctx.restore();
}

/** `SPOT` halo label at the playhead spot point, clear of wall + pill rects. */
export function drawSpotLabel(ctx: Ctx, g: DoiGeom, input: DoiPaintInput, avoidRects: readonly BoxRect[]) {
  const p = Math.max(0, Math.min(g.frameCount - 1, input.playheadIdx));
  const spot = input.model.frames[p]?.spot;
  if (spot === null || spot === undefined || !Number.isFinite(spot)) return;
  const sx = xCenterOf(g, p);
  const sy = yForStrike(g, input.model.strikes, spot);
  ctx.save();
  ctx.font = FONT_12;
  const lw = ctx.measureText("SPOT").width + 6;
  ctx.restore();
  const lh = 16;
  const offsets: [number, number][] = [
    [-34, -10],
    [-34, 14],
    [34, -10],
    [34, 14],
    [-34, -26],
    [34, -26],
    [-70, -10],
    [-70, 14],
    [-110, -10],
    [-60, 22],
  ];
  let chosen: { cx: number; cy: number } | null = null;
  for (const [dx, dy] of offsets) {
    const cx = clamp(sx + dx, g.left + lw / 2, g.right - lw / 2);
    const cy = clamp(sy + dy, g.top + lh / 2, g.bottom - lh / 2);
    const rc: BoxRect = { x0: cx - lw / 2, y0: cy - lh / 2, x1: cx + lw / 2, y1: cy + lh / 2 };
    const clash = avoidRects.some(
      (w) => !(rc.x1 + 8 <= w.x0 || w.x1 + 8 <= rc.x0) && !(rc.y1 + 8 <= w.y0 || w.y1 + 8 <= rc.y0),
    );
    if (!clash) {
      chosen = { cx, cy };
      break;
    }
  }
  // No clear candidate: skip the label entirely (spot line stays unlabeled).
  if (!chosen) return;
  ctx.save();
  ctx.font = FONT_12;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.strokeStyle = alpha(BG, 0.85);
  ctx.lineWidth = 3;
  ctx.strokeText("SPOT", chosen.cx, chosen.cy);
  ctx.fillStyle = MARKER_BORDER;
  ctx.fillText("SPOT", chosen.cx, chosen.cy);
  ctx.restore();
}

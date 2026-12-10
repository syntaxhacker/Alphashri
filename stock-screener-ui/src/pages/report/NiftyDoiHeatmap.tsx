import {
  alpha,
  BG,
  BORDER,
  PRIMARY,
  TERM_HEADER,
  TEXT,
  TEXT_MUTED,
} from "@/ui/palette";
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { formatNumberIN } from "@/utils/ui-helpers";
import { chainLeg } from "./chainTuple";
import {
  DOI_MODE_LABELS,
  buildDoiHeatmap,
  heatPctThresholds,
  tapeSignature,
  type DoiFrame,
  type DoiHeatModel,
  type DoiMode,
  type DoiTapeRow,
  type HeatmapEmptyKind,
} from "./doiHeatmap";
import {
  DOI_PAD_B,
  DOI_PAD_T,
  doiGeom,
  doiHeatGradientCss,
  fmtBandLabel,
  fmtCompactHM,
  fmtHeatVal,
  fmtSignedPts,
  heatPosForFrac,
  nearestRowForSpot,
  paintDoiHeatmap,
  type DoiRowRange,
  type PreparedDoi,
} from "./NiftyDoiHeatmap.paint";
import { clockLabel } from "./tapeRange";

/**
 * ΔOI heatmap facade (Lane B): props-driven only — no store, no network.
 * The model memo is gated on the tape content signature so a 15s poll that
 * hands over a fresh-but-equal rows array never rebuilds the model. The
 * measured-height branch (`useBands`) is computed once here and shared by
 * the paint and the hover math via `prepareDoiDisplay`/`doiGeom`.
 */

export interface NiftyDoiHeatmapProps {
  rows: readonly DoiTapeRow[];
  mode: DoiMode;
  onModeChange?: (m: DoiMode) => void;
  playheadT?: string | null;
  startTime?: string | null;
  widthPts?: number;
  maxStrikes?: number;
  onExpand?: () => void;
  /** When given, forces the empty surface (Lane C passes its derived kind). */
  emptyKind?: HeatmapEmptyKind;
  onRetry?: () => void;
  hideRetry?: boolean;
}

const EMPTY_COPY: Record<HeatmapEmptyKind, { title: string; description: string; hint: string }> = {
  "no-data": {
    title: "No option-chain tape",
    description: "no tape chain — the recorder saved spot only for this session.",
    hint: "Pick another session",
  },
  "market-closed": {
    title: "Market closed",
    description: "Tape recording starts at the 09:15 IST open.",
    hint: "",
  },
  failed: {
    title: "Heatmap feed failed",
    description: "The chain request returned nothing usable during a live session.",
    hint: "Retry from the page banner",
  },
};

interface HoverCell {
  frame: number;
  row: number;
}

/* Pure display preparation + readout helpers (facade-owned; paint stays
   a pure function of the prepared rows it is handed). */

export function buildBandDefs(strikes: readonly number[], nb = 12): DoiRowRange[] {
  const n = strikes.length;
  if (n === 0) return [];
  const bandCount = Math.min(nb, n);
  const base = Math.floor(n / bandCount);
  const rem = n % bandCount;
  const out: DoiRowRange[] = [];
  let sIdx = 0;
  for (let bi = 0; bi < bandCount; bi++) {
    const cnt = base + (bi < rem ? 1 : 0);
    const s0 = sIdx;
    const s1 = sIdx + cnt - 1;
    out.push({ s0, s1, strike0: strikes[s0], strike1: strikes[s1], label: fmtBandLabel(strikes[s0], strikes[s1]) });
    sIdx += cnt;
  }
  return out;
}

function perStrikeRows(strikes: readonly number[]): DoiRowRange[] {
  return strikes.map((s, i) => ({
    s0: i,
    s1: i,
    strike0: s,
    strike1: s,
    label: formatNumberIN(Math.round(s)),
  }));
}

export function prepareDoiDisplay(model: DoiHeatModel, mode: DoiMode, useBands: boolean): PreparedDoi {
  const bands = useBands && model.strikes.length > 12;
  if (!bands) {
    const rows = perStrikeRows(model.strikes);
    return {
      useBands: false,
      rows,
      labels: rows.map((r) => r.label),
      cells: model.cells[mode],
      rowMax: model.rowMax[mode],
      percentiles: model.percentiles[mode],
    };
  }
  const defs = buildBandDefs(model.strikes, 12);
  const cells = model.cells[mode].map((frameCells) =>
    defs.map((def) => {
      let sum: number | null = null;
      for (let s = def.s0; s <= def.s1; s++) {
        const v = frameCells[s];
        if (v !== null && v !== undefined) sum = (sum ?? 0) + v;
      }
      return sum;
    }),
  );
  let rowMax = 0;
  for (const frameCells of cells) {
    for (const v of frameCells) if (v !== null && Math.abs(v) > rowMax) rowMax = Math.abs(v);
  }
  return {
    useBands: true,
    rows: defs,
    labels: defs.map((r) => r.label),
    cells,
    rowMax,
    percentiles: heatPctThresholds(cells.flatMap((r) => r.filter((v): v is number => v !== null))),
  };
}

/** Hover percentile tag for |value| against [p50,p75,p90,p95,p99,max]. */
export function percentileTagFor(absValue: number, percentiles: readonly number[]): string {
  if (!(absValue > 0)) return "";
  const p75 = percentiles[1] ?? 0;
  const p90 = percentiles[2] ?? 0;
  const p95 = percentiles[3] ?? 0;
  const p99 = percentiles[4] ?? 0;
  const max = percentiles[5] ?? 0;
  if (max > 0 && absValue >= max) return "EXTREME";
  if (p99 > 0 && absValue >= p99) return "top 1%";
  if (p95 > 0 && absValue >= p95) return "top 5%";
  if (p90 > 0 && absValue >= p90) return "≥p90";
  if (p75 > 0 && absValue >= p75) return "≥p75";
  return "";
}

/** Nearest frame with t ≤ playheadT (ISO compare; HH:MM tolerated), else last. */
export function resolvePlayheadIdx(frames: readonly DoiFrame[], playheadT?: string | null): number {
  if (frames.length === 0) return 0;
  if (!playheadT) return frames.length - 1;
  const bare = /^\d{1,2}:\d{2}$/.test(playheadT);
  let idx = -1;
  frames.forEach((f, i) => {
    const t = bare ? clockLabel(f.t) : f.t;
    if (t <= playheadT) idx = i;
  });
  return idx >= 0 ? idx : 0;
}

/** Extremes summary, sign-checked: `▲ +727k @84,700 09:25 · ▼ −632k @85,000 14:42`. */
export function doiExtremeReadText(model: DoiHeatModel, mode: DoiMode): string {
  const ex = model.extremes[mode];
  const parts: string[] = [];
  const push = (arrow: string, e: { frame: number; strike: number; value: number } | null, ok: boolean) => {
    if (!e || !ok) return;
    parts.push(
      `${arrow} ${fmtHeatVal(e.value)} @${formatNumberIN(Math.round(e.strike))} ${clockLabel(model.frames[e.frame]?.t)}`,
    );
  };
  push("▲", ex.write, ex.write !== null && ex.write.value > 0);
  push("▼", ex.cover, ex.cover !== null && ex.cover.value < 0);
  return parts.join(" · ");
}

export interface DoiHoverArgs {
  sortedRows: readonly DoiTapeRow[];
  model: DoiHeatModel;
  prepared: PreparedDoi;
  mode: DoiMode;
  frame: number;
  row: number;
  /** Narrow rail (<520px plot): drop the clock segment for a compact readout. */
  compact?: boolean;
}

/**
 * Leg deltas for one hovered cell, derived from the chain tuples (idx 2/3)
 * at the frame and its base (frame 0 for since-open, frame−5 for Δ5f).
 * Band rows sum only strikes whose whole net cell is present, so
 * ΔCE + ΔPE always reconciles with the displayed net.
 */
export function doiHoverText(a: DoiHoverArgs): string | null {
  const { model, prepared } = a;
  const range = prepared.rows[a.row];
  if (!range || a.frame < 0 || a.frame >= model.frames.length) return null;
  const baseIdx = a.mode === "since" ? 0 : Math.max(0, a.frame - 5);
  let dceSum: number | null = null;
  let dpeSum: number | null = null;
  for (let s = range.s0; s <= range.s1; s++) {
    const strike = model.strikes[s];
    const now = chainLeg(a.sortedRows[a.frame]?.chain, strike);
    const base = chainLeg(a.sortedRows[baseIdx]?.chain, strike);
    const dce = now.ceOi !== null && base.ceOi !== null ? now.ceOi - base.ceOi : null;
    const dpe = now.peOi !== null && base.peOi !== null ? now.peOi - base.peOi : null;
    if (dce !== null && dpe !== null) {
      dceSum = (dceSum ?? 0) + dce;
      dpeSum = (dpeSum ?? 0) + dpe;
    }
  }
  const net = prepared.cells[a.frame]?.[a.row] ?? null;
  const leg = (v: number | null) => (v === null ? "—" : fmtHeatVal(v));
  const parts = [
    ...(a.compact ? [] : [clockLabel(model.frames[a.frame].t)]),
    prepared.labels[a.row] ?? "",
    `ΔCE ${leg(dceSum)}`,
    `ΔPE ${leg(dpeSum)}`,
    net === null ? "net —" : `net ${fmtHeatVal(net)}`,
  ];
  const tag = net === null ? "" : percentileTagFor(Math.abs(net), prepared.percentiles);
  if (tag) parts.push(tag);
  const spot = model.frames[a.frame].spot;
  parts.push(spot === null ? "spot —" : `spot ${formatNumberIN(Math.round(spot))}`);
  parts.push(`+15m ${fmtSignedPts(model.forward15[a.frame] ?? 0)} pts`);
  return parts.join(" · ");
}

export function NiftyDoiHeatmap(props: NiftyDoiHeatmapProps) {
  const [hover, setHover] = createSignal<HoverCell | null>(null);
  const [size, setSize] = createSignal({ w: 0, h: 0 });
  let canvasRef: HTMLCanvasElement | undefined;
  let plotRef: HTMLDivElement | undefined;

  // rowsForSig/rowsSig: the model memo tracks only the signature string, so
  // a fresh-but-equal array never rebuilds (same pattern as NiftyOiHeatmap).
  let rowsForSig = props.rows;
  const rowsSig = createMemo(() => {
    rowsForSig = props.rows;
    return tapeSignature(props.rows);
  });
  const model = createMemo(() => {
    rowsSig();
    return buildDoiHeatmap(rowsForSig, {
      widthPts: props.widthPts ?? 500,
      maxStrikes: props.maxStrikes,
      startTime: props.startTime ?? null,
    });
  });

  // Sorted rows aligned 1:1 with model.frames (the builder sorts a copy the
  // same way) — hover leg deltas and walls read from here by frame index.
  const sortedRows = createMemo(() => {
    const asc = (props.rows ?? [])
      .filter((r) => r && typeof r.t === "string" && r.t.length > 0)
      .sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
    return asc;
  });
  const callWalls = createMemo(() =>
    sortedRows().map((r) => {
      const v = r.walls?.call;
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    }),
  );
  const putWalls = createMemo(() =>
    sortedRows().map((r) => {
      const v = r.walls?.put;
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    }),
  );

  const mode = () => props.mode;
  // Measured-height branch, computed once: bands only on a short plot with
  // enough strikes to be unreadable per-strike. Unmeasured (0) stays
  // per-strike until the observer reports a real box.
  const useBands = createMemo(() => {
    const h = size().h;
    if (!(h > 0)) return false;
    const plotH = h - DOI_PAD_T - DOI_PAD_B;
    return plotH < 180 && model().strikes.length > 12;
  });
  const prepared = createMemo(() => prepareDoiDisplay(model(), mode(), useBands()));
  const playheadIdx = createMemo(() => resolvePlayheadIdx(model().frames, props.playheadT ?? null));

  const showEmpty = createMemo(() => model().empty || props.emptyKind != null);
  const effectiveKind = createMemo<HeatmapEmptyKind>(() => props.emptyKind ?? model().emptyKind);
  const canRetry = () => Boolean(props.onRetry) && !props.hideRetry;

  const readText = createMemo(() => doiExtremeReadText(model(), mode()));
  const activeMax = createMemo(() => prepared().rowMax);
  const scaleMinLabel = createMemo(() => `−${fmtCompactHM(activeMax())}`);
  const scaleMaxLabel = createMemo(() => `+${fmtCompactHM(activeMax())}`);

  // Narrow rail (<520px plot): compact readout at the plot bottom so it never
  // covers the moment/playhead pills along the top edge.
  const narrowHover = createMemo(() => size().w > 0 && size().w < 520);
  const hoverText = createMemo(() => {
    const h = hover();
    if (h === null) return null;
    return doiHoverText({
      sortedRows: sortedRows(),
      model: model(),
      prepared: prepared(),
      mode: mode(),
      frame: h.frame,
      row: h.row,
      compact: narrowHover(),
    });
  });

  const ariaSummary = createMemo(() => {
    const m = model();
    const label = DOI_MODE_LABELS[mode()];
    const ex = readText();
    return `ΔOI heatmap, ${label}, ${m.frames.length} frames${ex ? `, ${ex}` : ", no extreme yet"}`;
  });

  // Single ResizeObserver on the plot container while the plot is mounted.
  createEffect(() => {
    if (showEmpty()) return;
    const el = plotRef;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = (entries?: readonly { contentRect?: { width: number; height: number } }[]) => {
      const rect = entries?.[0]?.contentRect;
      const w = rect ? rect.width : el.clientWidth;
      const h = rect ? rect.height : el.clientHeight;
      if (w > 0 || h > 0) setSize({ w, h });
    };
    const observer = new ResizeObserver((entries) => measure(entries as never));
    observer.observe(el);
    measure();
    onCleanup(() => observer.disconnect());
  });

  // DPR-aware paint on model/mode/size/playhead/hover change; the paint
  // itself only reallocates the backing buffer when the box moved.
  createEffect(() => {
    const snapshot = {
      model: model(),
      mode: mode(),
      prepared: prepared(),
      width: size().w,
      height: size().h,
      playheadIdx: playheadIdx(),
      callWalls: callWalls(),
      putWalls: putWalls(),
      hover: hover(),
    };
    const canvas = canvasRef;
    if (!canvas || showEmpty()) return;
    paintDoiHeatmap(canvas, snapshot);
  });

  const clampHover = (frame: number, row: number): HoverCell => ({
    frame: Math.max(0, Math.min(Math.max(0, model().frames.length - 1), frame)),
    row: Math.max(0, Math.min(Math.max(0, prepared().rows.length - 1), row)),
  });

  const onPlotMove = (event: MouseEvent) => {
    const target = event.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    const prep = prepared();
    if (model().frames.length === 0 || prep.rows.length === 0) return;
    const width = rect.width > 0 ? rect.width : size().w;
    const height = rect.height > 0 ? rect.height : size().h;
    if (!(width > 0) || !(height > 0)) return;
    const g = doiGeom(width, height, prep.rows.length, model().frames.length, prep.useBands);
    if (!(g.cellW > 0) || !(g.cellH > 0)) return;
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const frame = Math.floor((x - g.left) / g.cellW);
    const rowFromTop = Math.floor((y - g.top) / g.cellH);
    setHover(clampHover(frame, prep.rows.length - 1 - rowFromTop));
  };

  const onPlotKey = (event: KeyboardEvent) => {
    const t = event.target as HTMLElement | null;
    const tag = t?.tagName ?? "";
    if (tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || t?.isContentEditable) {
      return;
    }
    const key = event.key;
    if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "ArrowUp" && key !== "ArrowDown") return;
    if (model().frames.length === 0 || prepared().rows.length === 0) return;
    event.preventDefault();
    const cur = hover() ?? {
      frame: playheadIdx(),
      row: nearestRowForSpot(prepared(), model().frames[playheadIdx()]?.spot ?? null),
    };
    const next =
      key === "ArrowLeft"
        ? clampHover(cur.frame - 1, cur.row)
        : key === "ArrowRight"
          ? clampHover(cur.frame + 1, cur.row)
          : key === "ArrowUp"
            ? clampHover(cur.frame, cur.row + 1)
            : clampHover(cur.frame, cur.row - 1);
    setHover(next);
  };

  const emptyCopy = () => EMPTY_COPY[effectiveKind()];

  return (
    <Show
      when={!showEmpty()}
      fallback={
        <div
          data-testid="doi-heatmap-empty"
          class="w-full min-w-0 shrink-0 self-start border border-fin-border rounded-[2px] font-mono overflow-hidden"
          style={{ "background-color": TERM_HEADER }}
        >
          <div
            class="flex items-center gap-2 px-2 py-1 border-b border-fin-border text-ui-micro leading-[16px] text-fin-text-muted"
            style={{ "background-color": alpha(TERM_HEADER, 0.9) }}
          >
            <span data-testid="doi-heatmap-title" class="text-ui-micro tracking-[0.08em] text-fin-text whitespace-nowrap">
              ΔOI heatmap
            </span>
            <span data-testid="doi-heatmap-empty-state" class="text-ui-micro whitespace-nowrap">
              {effectiveKind().replace("-", " ")}
            </span>
            <span class="ml-auto text-ui-micro whitespace-nowrap tabular-nums font-mono" title="What this session recorded">
              {model().coverage.rows} tape rows · {model().coverage.chainRows} with chain
              {model().coverage.strikes > 0 ? ` · ${model().coverage.strikes} strikes` : ""}
              {model().coverage.first ? ` · ${model().coverage.first}–${model().coverage.last}` : ""}
            </span>
          </div>
          <div class="px-2 py-1.5">
            <div data-testid="doi-heatmap-empty-title" class="text-ui-body text-fin-text">
              {emptyCopy().title}
            </div>
            <p data-testid="doi-heatmap-empty-text" class="text-ui-micro text-fin-text-muted whitespace-normal">
              {emptyCopy().description}
            </p>
            <Show when={emptyCopy().hint}>
              <p class="text-ui-micro text-fin-text-muted">{emptyCopy().hint}</p>
            </Show>
            <Show when={canRetry()}>
              <button
                type="button"
                data-testid="doi-heatmap-retry"
                class="mt-1 h-[24px] px-2 rounded-[3px] border border-fin-border text-ui-micro font-mono text-fin-text whitespace-nowrap"
                style={{ "background-color": alpha(TERM_HEADER, 0.9) }}
                onClick={() => props.onRetry?.()}
              >
                Retry
              </button>
            </Show>
          </div>
        </div>
      }
    >
      <div
        data-testid="doi-heatmap"
        data-use-bands={useBands() ? "true" : "false"}
        class="w-full min-w-0 flex flex-col h-full min-h-[120px] relative font-mono"
        style={{ "background-color": BG }}
      >
        <div
          class="flex flex-wrap items-center gap-x-3 gap-y-1 shrink-0 px-3 py-1 border-b border-fin-border text-ui-micro leading-[16px] text-fin-text-muted"
          style={{ "background-color": alpha(TERM_HEADER, 0.55) }}
        >
          <span
            data-testid="doi-heatmap-title"
            class="tracking-[0.08em] text-fin-text whitespace-nowrap shrink-0"
            title="Net ΔOI (ΔCE+ΔPE) per strike over time"
          >
            ΔOI heatmap
          </span>
          <span class="inline-flex items-center gap-1 shrink-0" role="group" aria-label="ΔOI heatmap mode">
            <button
              type="button"
              data-testid="doi-heatmap-mode-d5"
              aria-pressed={mode() === "d5"}
              class="h-[24px] px-2 rounded-[3px] border text-ui-micro font-mono whitespace-nowrap"
              style={{
                "border-color": BORDER,
                "background-color": mode() === "d5" ? alpha(PRIMARY, 0.22) : "transparent",
                color: mode() === "d5" ? TEXT : TEXT_MUTED,
              }}
              onClick={() => props.onModeChange?.("d5")}
            >
              {DOI_MODE_LABELS.d5}
            </button>
            <button
              type="button"
              data-testid="doi-heatmap-mode-since"
              aria-pressed={mode() === "since"}
              class="h-[24px] px-2 rounded-[3px] border text-ui-micro font-mono whitespace-nowrap"
              style={{
                "border-color": BORDER,
                "background-color": mode() === "since" ? alpha(PRIMARY, 0.22) : "transparent",
                color: mode() === "since" ? TEXT : TEXT_MUTED,
              }}
              onClick={() => props.onModeChange?.("since")}
            >
              {DOI_MODE_LABELS.since}
            </button>
          </span>
          <span
            data-testid="doi-heatmap-scale"
            class="flex-1 min-w-0 shrink basis-[92px] flex items-center gap-1 text-ui-micro font-mono tabular-nums"
            title={mode() === "since" ? "net ΔOI since open" : "net ΔOI 5f"}
          >
            <span data-testid="doi-heatmap-scale-min" class="shrink-0 whitespace-nowrap">
              {scaleMinLabel()}
            </span>
            <span class="relative flex-1 min-w-0 h-[6px] rounded-[3px]">
              <span
                aria-hidden="true"
                class="absolute inset-0 rounded-[3px]"
                style={{ background: doiHeatGradientCss() }}
              />
              <span
                aria-hidden="true"
                class="absolute top-[-2px] h-[10px] w-px"
                style={{ left: `${heatPosForFrac(-0.25) * 100}%`, "background-color": TEXT_MUTED }}
              />
              <span
                aria-hidden="true"
                class="absolute top-[-2px] h-[10px] w-px"
                style={{ left: `${heatPosForFrac(0.25) * 100}%`, "background-color": TEXT_MUTED }}
              />
            </span>
            <span class="shrink-0 whitespace-nowrap">0</span>
            <span data-testid="doi-heatmap-scale-max" class="shrink-0 whitespace-nowrap">
              {scaleMaxLabel()}
            </span>
          </span>
          <Show when={props.onExpand}>
            <button
              type="button"
              data-testid="doi-heatmap-expand"
              aria-label="Expand ΔOI heatmap"
              title="Expand ΔOI heatmap"
              class="h-[24px] w-[24px] shrink-0 flex-none rounded-[3px] border border-fin-border text-ui-micro font-mono text-fin-text"
              style={{ "background-color": alpha(TERM_HEADER, 0.9) }}
              onClick={() => props.onExpand?.()}
            >
              ⤢
            </button>
          </Show>
        </div>
        <div
          data-testid="doi-heatmap-read"
          class="px-3 py-1 shrink-0 min-w-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-micro leading-[1.3] font-mono tabular-nums text-fin-text whitespace-normal break-words"
        >
          <Show when={readText()} fallback={<span class="text-fin-text-muted whitespace-nowrap">no ΔOI build yet</span>}>
            <span class="whitespace-normal break-words">{readText()}</span>
          </Show>
        </div>
        <div
          ref={(el) => {
            plotRef = el;
          }}
          data-testid="doi-heatmap-plot"
          tabindex={0}
          role="img"
          aria-label={ariaSummary()}
          class="relative flex-1 min-h-[72px] min-w-0 w-full outline-none"
          style={{ cursor: "crosshair" }}
          onMouseMove={onPlotMove}
          onMouseLeave={() => setHover(null)}
          onKeyDown={onPlotKey}
        >
          <canvas
            ref={(el) => {
              canvasRef = el;
            }}
            data-testid="doi-heatmap-canvas"
            data-cells={model().frames.length * prepared().rows.length}
            aria-hidden="true"
            class="absolute block"
            style={{
              position: "absolute",
              left: "0",
              top: "0",
              width: "100%",
              height: "100%",
              "pointer-events": "none",
            }}
          />
          <Show when={hoverText()}>
            <div
              data-testid="doi-heatmap-hover"
              class={
                narrowHover()
                  ? "absolute left-1 bottom-1 max-w-full px-1 py-[1px] border border-fin-border rounded-[3px] text-ui-micro leading-[1.2] font-mono tabular-nums text-fin-text text-left whitespace-normal break-words pointer-events-none z-[3]"
                  : "absolute right-1 top-1 px-1 py-[1px] border border-fin-border rounded-[3px] text-ui-micro leading-[1.2] font-mono tabular-nums text-fin-text whitespace-nowrap pointer-events-none z-[3]"
              }
              style={{ "background-color": TERM_HEADER, "border-color": BORDER }}
            >
              {hoverText()}
            </div>
          </Show>
        </div>
      </div>
    </Show>
  );
}

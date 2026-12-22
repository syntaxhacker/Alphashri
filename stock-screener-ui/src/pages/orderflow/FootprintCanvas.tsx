import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import * as palette from "@/ui/palette";
import { compositeOver, pickTextColor } from "@/utils/contrast";
import {
  buildFootprint,
  buildLayout,
  columnSpanMs,
  formatPrice,
  formatQty,
  formatSignedQty,
  hitTest,
  parseIstTime,
  priceToY,
  timeToX,
  type FootprintHit,
  type FootprintLayout,
  type FootprintMode,
  type FootprintModel,
  type HeatLevel,
  type HeatSnapshot,
} from "./footprintModel";
import { ORDERFLOW_INKS } from "./orderflowPalette";
import type { OrderFlowPayload } from "@/api/orderflow";

const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";
const FONT_TITLE = `600 11px ${MONO}`;
const FONT_SM = `10px ${MONO}`;

const {
  buy: BUY,
  sell: SELL,
  heatBid: HEAT_BID,
  heatAsk: HEAT_ASK,
  poc: POC_INK,
  unusual: UNUSUAL,
  printBuy: PRINT_BUY,
  printSell: PRINT_SELL,
} = ORDERFLOW_INKS;

export interface FootprintCanvasProps {
  payload: OrderFlowPayload;
  rowSize?: number;
  /** Split (bid×ask), Delta or Total cell rendering. */
  mode?: FootprintMode;
  /** Shared model so the page's big-orders rail and the canvas agree. */
  model?: FootprintModel;
  /** Controlled follow flag (page lane may pass it). */
  follow?: boolean;
  /** Notified when the user pans/zooms/resets. */
  onFollowChange?: (next: boolean) => void;
  /** Id of the DOM help text that describes how to read the canvas. */
  ariaDescribedBy?: string;
}

export function FootprintCanvas(props: FootprintCanvasProps) {
  const [canvasEl, setCanvasEl] = createSignal<HTMLCanvasElement>();
  const [hostEl, setHostEl] = createSignal<HTMLDivElement>();
  const [size, setSize] = createSignal({ w: 0, h: 0 });
  const [hover, setHover] = createSignal<{
    x: number;
    y: number;
    hit: FootprintHit;
    bookAt: HeatSnapshot | null;
  } | null>(null);

  const baseModel = () => props.model ?? buildFootprint(props.payload, props.rowSize);
  const [view, setView] = createSignal<{ t0: number; t1: number } | null>(null);
  const [localFollow, setLocalFollow] = createSignal(true);
  const follow = () => (props.follow !== undefined ? props.follow : localFollow());
  const setFollow = (next: boolean) => {
    if (props.follow === undefined) setLocalFollow(next);
    props.onFollowChange?.(next);
  };
  const [drag, setDrag] = createSignal<{ x: number; y: number; t0: number; t1: number; moved: boolean } | null>(null);

  // Wheel events can arrive several times per frame (trackpads especially),
  // and every applied view re-derives the view model and repaints the whole
  // canvas. Accumulate the zoom factor and apply it once per frame instead.
  let wheelFrame = 0;
  let pendingZoom: { x: number; factor: number } | null = null;
  const cancelPendingZoom = () => {
    if (wheelFrame) cancelAnimationFrame(wheelFrame);
    wheelFrame = 0;
    pendingZoom = null;
  };
  /** Apply a view immediately, dropping any queued wheel zoom that it supersedes. */
  const applyView = (next: { t0: number; t1: number }) => {
    cancelPendingZoom();
    setView(next);
  };
  const flushZoom = () => {
    wheelFrame = 0;
    const pending = pendingZoom;
    pendingZoom = null;
    if (!pending) return;
    const base = baseModel();
    const current = view();
    if (!base || !current) return;
    const l = layout();
    const span = current.t1 - current.t0;
    const full = base.timeEnd - base.timeStart;
    const minSpan = Math.max(colMs() * 2, 120_000);
    const next = Math.min(full, Math.max(minSpan, span * pending.factor));
    const anchor = current.t0 + ((pending.x - l.plotX) / l.plotW) * span;
    let t0 = anchor - (anchor - current.t0) * (next / span);
    let t1 = t0 + next;
    if (t0 < base.timeStart) {
      t0 = base.timeStart;
      t1 = t0 + next;
    }
    if (t1 > base.timeEnd) {
      t1 = base.timeEnd;
      t0 = t1 - next;
    }
    setFollow(false);
    setView({ t0, t1 });
  };

  const model = createMemo(() => {
    const base = baseModel();
    if (!base) return base;
    const v = view();
    return v ? { ...base, timeStart: v.t0, timeEnd: v.t1 } : base;
  });
  const layout = () => buildLayout(model(), size().w, size().h);
  const colMs = () => columnSpanMs(baseModel());

  let lastStart = 0;
  createEffect(() => {
    const base = baseModel();
    if (!base) return;
    untrack(() => {
      if (base.timeStart !== lastStart) {
        // New window / timeframe: return to the recorded range.
        lastStart = base.timeStart;
        setFollow(true);
        applyView({ t0: base.timeStart, t1: base.timeEnd });
      } else if (follow() || !view()) {
        // Live: keep the right edge pinned to the newest bar.
        applyView({ t0: base.timeStart, t1: base.timeEnd });
      }
    });
  });

  function resetView() {
    const base = baseModel();
    if (!base) return;
    setFollow(true);
    applyView({ t0: base.timeStart, t1: base.timeEnd });
  }

  function onKeyDown(event: KeyboardEvent) {
    const base = baseModel();
    const v = view();
    if (!base || !v) return;
    const span = v.t1 - v.t0;
    const step = colMs();
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      let t0 = v.t0 - step;
      let t1 = v.t1 - step;
      if (t0 < base.timeStart) {
        t0 = base.timeStart;
        t1 = t0 + span;
      }
      setFollow(false);
      applyView({ t0, t1 });
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      let t0 = v.t0 + step;
      let t1 = v.t1 + step;
      if (t1 > base.timeEnd) {
        t1 = base.timeEnd;
        t0 = t1 - span;
      }
      setFollow(false);
      applyView({ t0, t1 });
      return;
    }
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      const factor = 0.8;
      const next = Math.max(step * 2, span * factor);
      const anchor = v.t0 + span / 2;
      let t0 = anchor - (anchor - v.t0) * (next / span);
      let t1 = t0 + next;
      if (t0 < base.timeStart) {
        t0 = base.timeStart;
        t1 = t0 + next;
      }
      if (t1 > base.timeEnd) {
        t1 = base.timeEnd;
        t0 = t1 - next;
      }
      setFollow(false);
      applyView({ t0, t1 });
      return;
    }
    if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      const factor = 1.25;
      const next = Math.min(base.timeEnd - base.timeStart, span * factor);
      const anchor = v.t0 + span / 2;
      let t0 = anchor - (anchor - v.t0) * (next / span);
      let t1 = t0 + next;
      if (t0 < base.timeStart) {
        t0 = base.timeStart;
        t1 = t0 + next;
      }
      if (t1 > base.timeEnd) {
        t1 = base.timeEnd;
        t0 = t1 - next;
      }
      setFollow(false);
      applyView({ t0, t1 });
      return;
    }
    if (event.key === "0" || event.key === "Home") {
      event.preventDefault();
      resetView();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setHover(null);
      return;
    }
    // Shift+arrows inspect a cell without panning the view. Plain arrows keep
    // pan/zoom/reset behaviour below.
    if (event.shiftKey) {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        moveSelection(-1, 0);
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        moveSelection(1, 0);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        moveSelection(0, -1);
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        moveSelection(0, 1);
        return;
      }
    }
  }

  /** Centre of the last visible column at the POC row (or mid price). */
  function homePosition(): { x: number; y: number } | null {
    const m = model();
    const l = layout();
    if (!m || !l || m.columns.length === 0) return null;
    const last = m.columns[m.columns.length - 1];
    const x = Math.min(
      l.plotX + l.plotW - 1,
      Math.max(l.plotX, timeToX(l, m, parseIstTime(last.t)) + l.colW / 2),
    );
    const price =
      m.poc != null
        ? m.poc
        : m.prices.length > 0
          ? m.prices[Math.floor(m.prices.length / 2)]
          : m.priceMin;
    // Snap to the row's top edge: priceToY/yToPrice round-trip exactly, so the
    // hit-test buckets back to `price` instead of landing on a row boundary
    // between two buckets.
    const y = Math.min(l.top + l.plotH - 1, Math.max(l.top, priceToY(l, m, price)));
    return { x, y };
  }

  /** Focus: if nothing is hovered, park the cell cursor on the last bar. */
  function onFocus() {
    if (hover()) return;
    const home = homePosition();
    if (home) selectAt(home.x, home.y);
  }

  /** Move the cell cursor by whole columns / rows, clamped to the plot. */
  function moveSelection(dx: number, dy: number) {
    const l = layout();
    if (!l) return;
    const cur = hover();
    let nx: number;
    let ny: number;
    if (cur) {
      nx = Math.max(l.plotX, Math.min(l.plotX + l.plotW - 1, cur.x + dx * l.colW));
      ny = Math.max(l.top, Math.min(l.top + l.plotH - 1, cur.y + dy * l.rowH));
    } else {
      const home = homePosition();
      if (!home) return;
      nx = home.x;
      ny = home.y;
    }
    selectAt(nx, ny);
  }

  /** Reuse the existing hit-test + nearest-book logic to select a cell. */
  function selectAt(x: number, y: number) {
    const l = layout();
    const m = model();
    if (!m || !l) return;
    const hit = hitTest(l, m, x, y);
    if (!hit) return;
    const snaps = m.heat?.snapshots ?? [];
    const bookAt = snaps.length
      ? snaps.reduce((best, snap) =>
          Math.abs(snap.t - hit.t) < Math.abs(best.t - hit.t) ? snap : best,
        )
      : null;
    setHover({ x, y, hit, bookAt });
  }

  function zoomTime(event: WheelEvent) {
    const host = hostEl();
    const v = view();
    if (!host || !v) return;
    const rect = host.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const l = layout();
    if (x < l.plotX || x > l.plotX + l.plotW) return;
    // Keep the browser from scrolling while we own the gesture, then let the
    // frame flush apply the accumulated zoom once.
    event.preventDefault();
    const factor = event.deltaY < 0 ? 0.8 : 1.25;
    pendingZoom = { x, factor: (pendingZoom?.factor ?? 1) * factor };
    if (!wheelFrame) {
      if (typeof requestAnimationFrame !== "function") flushZoom();
      else wheelFrame = requestAnimationFrame(flushZoom);
    }
  }

  function startPan(event: PointerEvent) {
    const l = layout();
    const host = hostEl();
    const v = view();
    if (!host || !v) return;
    const rect = host.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x < l.plotX || x > l.plotX + l.plotW || y < l.top || y > l.top + l.plotH) return;
    setDrag({ x, y, t0: v.t0, t1: v.t1, moved: false });
    try {
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointers (tests) have no active capture target.
    }
  }

  function movePan(event: PointerEvent) {
    const d = drag();
    const l = layout();
    const base = baseModel();
    const host = hostEl();
    if (!d || !base || !host) return;
    const rect = host.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    // A press-and-release (or leave) that never moves is a tap, not a pan.
    if (!d.moved && (Math.abs(x - d.x) > 3 || Math.abs(y - d.y) > 3)) {
      setDrag({ ...d, moved: true });
    }
    const span = d.t1 - d.t0;
    const dt = (-(x - d.x) / l.plotW) * span;
    let t0 = d.t0 + dt;
    let t1 = d.t1 + dt;
    if (t0 < base.timeStart) {
      t0 = base.timeStart;
      t1 = t0 + span;
    }
    if (t1 > base.timeEnd) {
      t1 = base.timeEnd;
      t0 = t1 - span;
    }
    setFollow(false);
    applyView({ t0, t1 });
  }

  function endPan(event: PointerEvent) {
    const d = drag();
    if (d && !d.moved) {
      // Tap without a drag: select the cell under the pointer through the same
      // hit-test / nearest-book / readout path as hover and Shift+arrows.
      const host = hostEl();
      if (host) {
        const rect = host.getBoundingClientRect();
        selectAt(event.clientX - rect.left, event.clientY - rect.top);
      }
    }
    setDrag(null);
  }

  createEffect(() => {
    const current = model();
    const dims = size();
    const target = canvasEl();
    if (!target || dims.w < 20 || dims.h < 20) return;
    drawFootprint(
      target,
      current,
      buildLayout(current, dims.w, dims.h),
      props.mode ?? "split",
    );
  });

  onMount(() => {
    const target = hostEl();
    if (!target) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      // Identical notifications must not repaint the whole canvas.
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    });
    observer.observe(target);
    const rect = target.getBoundingClientRect();
    setSize({ w: Math.round(rect.width), h: Math.round(rect.height) });
    const wheel = (event: WheelEvent) => zoomTime(event);
    target.addEventListener("wheel", wheel, { passive: false });
    onCleanup(() => {
      observer.disconnect();
      target.removeEventListener("wheel", wheel);
      cancelPendingZoom();
    });
  });

  function onMove(event: MouseEvent) {
    const target = hostEl();
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const hit = hitTest(layout(), model(), x, y);
    if (!hit) {
      setHover(null);
      return;
    }
    const snaps = model().heat?.snapshots ?? [];
    const bookAt = snaps.length
      ? snaps.reduce((best, snap) =>
          Math.abs(snap.t - hit.t) < Math.abs(best.t - hit.t) ? snap : best,
        )
      : null;
    setHover({ x, y, hit, bookAt });
  }

  const tooltip = () => {
    const current = hover();
    if (!current) return null;
    const { hit } = current;
    return {
      left: Math.min(Math.max(current.x + 12, 8), Math.max(size().w - 190, 8)),
      top: Math.min(Math.max(current.y - 10, 8), Math.max(size().h - 120, 8)),
      column: hit.column,
      price: hit.price,
      cell: hit.cell,
      bookAt: current.bookAt,
    };
  };

  const bookAt = () => {
    const snap = tooltip()?.bookAt;
    if (!snap) return null;
    const bids = snap.levels.filter((level) => level.side < 0);
    const asks = snap.levels.filter((level) => level.side > 0);
    const bid = bids.reduce<HeatLevel | null>(
      (best, level) => (best == null || level.price > best.price ? level : best),
      null,
    );
    const ask = asks.reduce<HeatLevel | null>(
      (best, level) => (best == null || level.price < best.price ? level : best),
      null,
    );
    const time = new Date(snap.t).toLocaleTimeString("en-GB", {
      hour12: false,
      timeZone: "Asia/Kolkata",
    });
    return { bid, ask, time };
  };

  /** One-line text of the selected cell for the polite live readout. */
  const readout = createMemo(() => {
    const current = hover();
    if (!current) return null;
    const { hit } = current;
    const cell = hit.cell;
    const buy = cell ? formatQty(cell.buy) : "—";
    const sell = cell ? formatQty(cell.sell) : "—";
    const unknown = cell ? formatQty(cell.unknown) : "—";
    const book = bookAt();
    const bookPart = book ? ` · book ${book.time}` : "";
    return `${hit.column.label} · ${formatPrice(hit.price)} · buy ${buy} · sell ${sell} · unknown ${unknown}${bookPart}`;
  });

  return (
    <div
      ref={setHostEl}
      data-testid="orderflow-footprint-canvas"
      role="img"
      aria-roledescription="interactive footprint chart"
      aria-describedby={props.ariaDescribedBy}
      aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown + - 0"
      tabIndex={0}
      aria-label={`${baseModel().symbol} footprint, ${baseModel().columns.length} bars, ${baseModel().rowSize}pt rows, ${baseModel().capabilities.depth_levels}-level book, side inferred`}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      class="relative h-full w-full min-h-0 min-w-0 overflow-hidden outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
      style={{ cursor: drag() ? "grabbing" : "crosshair" }}
      onMouseMove={onMove}
      onMouseLeave={() => setHover(null)}
      onPointerDown={startPan}
      onPointerMove={movePan}
      onPointerUp={endPan}
      onPointerLeave={endPan}
      onDblClick={resetView}
    >
      <canvas ref={setCanvasEl} class="block h-full w-full" />
      <Show when={tooltip()}>
        {(tip) => (
          <div
            class="pointer-events-none absolute z-10 min-w-[170px] rounded-fin border border-fin-border bg-fin-surface-alt px-2 py-1.5 shadow-lg"
            style={{ left: `${tip().left}px`, top: `${tip().top}px` }}
            data-testid="orderflow-tooltip"
          >
            <div class="flex justify-between gap-2 text-ui-micro text-fin-text">
              <span>{tip().column.label}</span>
              <span class="font-mono">{formatPrice(tip().price)}</span>
            </div>
            <Show
              when={tip().cell}
              fallback={<div class="mt-1 text-ui-micro text-fin-text-muted">No attributed volume at this price</div>}
            >
              {(cell) => (
                <div class="mt-1 flex flex-col gap-0.5 text-ui-micro">
                  <Row label="Buy" value={formatQty(cell().buy)} ink={BUY} />
                  <Row label="Sell" value={formatQty(cell().sell)} ink={SELL} />
                  <Show when={cell().unknown > 0}>
                    <Row label="Unknown" value={formatQty(cell().unknown)} ink={palette.VIZ_MUTED} />
                  </Show>
                  <Row label="Total" value={formatQty(cell().total)} />
                  <Row label="Bar Δ" value={formatSignedQty(tip().column.delta)} />
                </div>
              )}
            </Show>
            <Show when={bookAt()}>
              {(book) => (
                <div class="mt-1 border-t border-fin-border pt-1">
                  <div class="flex justify-between gap-2 text-ui-micro text-fin-text-muted">
                    <span>NEAREST BOOK</span>
                    <span class="font-mono">{book().time}</span>
                  </div>
                  <Show when={book().bid}>
                    {(level) => (
                      <div class="flex justify-between gap-3 text-ui-micro">
                        <span style={{ color: ORDERFLOW_INKS.heatBid }}>BID {formatPrice(level().price)}</span>
                        <span class="font-mono" style={{ color: ORDERFLOW_INKS.heatBid }}>{formatQty(level().qty)}</span>
                      </div>
                    )}
                  </Show>
                  <Show when={book().ask}>
                    {(level) => (
                      <div class="flex justify-between gap-3 text-ui-micro">
                        <span style={{ color: ORDERFLOW_INKS.heatAsk }}>ASK {formatPrice(level().price)}</span>
                        <span class="font-mono" style={{ color: ORDERFLOW_INKS.heatAsk }}>{formatQty(level().qty)}</span>
                      </div>
                    )}
                  </Show>
                </div>
              )}
            </Show>
          </div>
        )}
      </Show>
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        class="sr-only"
        data-testid="orderflow-cell-readout"
      >
        {readout() ?? ""}
      </p>
    </div>
  );
}

function Row(props: { label: string; value: string; ink?: string }) {
  return (
    <div class="flex justify-between gap-3">
      <span class="text-fin-text-muted">{props.label}</span>
      <span class="font-mono" style={props.ink ? { color: props.ink } : undefined}>
        {props.value}
      </span>
    </div>
  );
}

export function drawFootprint(
  canvas: HTMLCanvasElement,
  model: FootprintModel,
  layout: FootprintLayout,
  mode: FootprintMode = "split",
): void {
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(layout.width * dpr) || canvas.height !== Math.round(layout.height * dpr)) {
    canvas.width = Math.round(layout.width * dpr);
    canvas.height = Math.round(layout.height * dpr);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, layout.width, layout.height);
  ctx.fillStyle = palette.VIZ_BG;
  ctx.fillRect(0, 0, layout.width, layout.height);

  ctx.fillStyle = palette.VIZ_PANEL;
  ctx.fillRect(layout.plotX, layout.top, layout.plotW, layout.plotH);

  drawHeatmap(ctx, model, layout);
  drawGrid(ctx, model, layout);
  drawCells(ctx, model, layout, mode);
  drawBigOrders(ctx, model, layout);
  drawLevel(ctx, model, layout, model.poc, POC_INK, "POC", "left");
  drawLevel(ctx, model, layout, model.last, palette.VIZ_TEXT, null, "right");
  drawDelta(ctx, model, layout);
  drawAxis(ctx, model, layout);
  drawLadder(ctx, model, layout);
  drawFooter(ctx, model, layout);
}

function drawBigOrders(ctx: CanvasRenderingContext2D, model: FootprintModel, layout: FootprintLayout) {
  const { walls, prints, printCut } = model.bigOrders;
  if (walls.length === 0 && prints.length === 0) return;

  const maxWall = Math.max(1, ...walls.map((wall) => wall.qty));
  const maxPrint = Math.max(1, ...prints.map((print) => print.qty));

  walls.slice(0, 6).forEach((wall, index) => {
    if (wall.price < model.priceMin || wall.price > model.priceMax) return;
    const y = priceToY(layout, model, wall.price) + layout.rowH / 2;
    const color = wall.side < 0 ? HEAT_BID : HEAT_ASK;
    const x1 = timeToX(layout, model, wall.firstT);
    const x2 = timeToX(layout, model, wall.lastT);
    ctx.strokeStyle = palette.alpha(color, 0.28);
    ctx.lineWidth = Math.max(2, layout.rowH * 0.5);
    ctx.beginPath();
    ctx.moveTo(x1, y);
    ctx.lineTo(x2, y);
    ctx.stroke();
    ctx.lineWidth = 1;

    const radius = 3 + 6 * Math.sqrt(wall.qty / maxWall);
    ctx.beginPath();
    ctx.arc(x2, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = palette.alpha(color, 0.65);
    ctx.fill();
    ctx.strokeStyle = palette.alpha(UNUSUAL, 0.85);
    ctx.stroke();

    if (index < 2) {
      const label = `${wall.side < 0 ? "BID" : "ASK"} ${formatQty(wall.qty)} · ${Math.round(wall.ageMin)}m${wall.orders > 0 ? ` · ${wall.orders} ord` : ""}`;
      ctx.font = FONT_SM;
      const textW = ctx.measureText(label).width + 8;
      const lx = Math.min(Math.max(x2 + 7, layout.plotX), layout.plotX + layout.plotW - textW);
      ctx.fillStyle = palette.alpha(color, 0.9);
      ctx.fillRect(lx, y - 7, textW, 13);
      ctx.fillStyle = pickTextColor(color);
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, lx + 4, y);
    }
  });

  prints.slice(0, 24).forEach((print) => {
    if (print.price < model.priceMin || print.price > model.priceMax) return;
    const x = timeToX(layout, model, print.t);
    const y = priceToY(layout, model, print.price) + layout.rowH / 2;
    const size = 3 + 6 * Math.sqrt(print.qty / maxPrint);
    const color = print.side >= 0 ? PRINT_BUY : PRINT_SELL;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = palette.alpha(color, 0.95);
    ctx.fillRect(-size / 2, -size / 2, size, size);
    // White outer ring marks the largest prints; the fill itself is the
    // print colour so executions do not read as footprint volume.
    if (print.qty >= printCut) {
      ctx.strokeStyle = palette.alpha(palette.VIZ_TEXT, 0.95);
      ctx.lineWidth = 1;
      ctx.strokeRect(-size / 2 - 2, -size / 2 - 2, size + 4, size + 4);
    }
    ctx.restore();
  });
}

function drawHeatmap(ctx: CanvasRenderingContext2D, model: FootprintModel, layout: FootprintLayout) {
  const heat = model.heat;
  if (!heat) return;
  const span = model.timeEnd - model.timeStart;
  const colW = span > 0 ? Math.max(1, (layout.plotW * 1000) / span) : 1;
  for (const snapshot of heat.snapshots) {
    const x = timeToX(layout, model, snapshot.t);
    if (x < layout.plotX - 2 || x > layout.plotX + layout.plotW + 2) continue;
    for (const level of snapshot.levels) {
      if (level.price < model.priceMin || level.price > model.priceMax || level.qty <= 0) continue;
      const y = priceToY(layout, model, level.price);
      const unusual = level.qty >= (heat.p99 || Number.POSITIVE_INFINITY);
      const intensity = unusual
        ? 0.28
        : 0.02 + 0.12 * Math.sqrt(level.qty / (heat.p99 || heat.maxQty));
      ctx.fillStyle = palette.alpha(level.side < 0 ? HEAT_BID : HEAT_ASK, intensity);
      ctx.fillRect(x, y, colW + 0.6, Math.max(1, layout.rowH - 0.5));
      if (unusual) {
        // A thin amber cap marks the rare wall; filling the whole cell yellow
        // made every row look the same.
        ctx.fillStyle = palette.alpha(UNUSUAL, 0.95);
        ctx.fillRect(x, y, colW + 0.6, Math.max(1, layout.rowH * 0.28));
      }
    }
  }
}

function drawGrid(ctx: CanvasRenderingContext2D, model: FootprintModel, layout: FootprintLayout) {
  ctx.strokeStyle = palette.alpha(palette.VIZ_GRID, 0.5);
  ctx.lineWidth = 1;
  const rowStride = Math.max(1, Math.ceil(model.prices.length / 10));
  for (let i = 0; i < model.prices.length; i += rowStride) {
    const y = Math.round(priceToY(layout, model, model.prices[i])) + 0.5;
    ctx.beginPath();
    ctx.moveTo(layout.plotX, y);
    ctx.lineTo(layout.plotX + layout.plotW, y);
    ctx.stroke();
  }
  const step = Math.max(1, Math.ceil(model.columns.length / 24));
  for (let i = 0; i < model.columns.length; i += step) {
    const t = parseIstTime(model.columns[i].t);
    if (t < model.timeStart || t > model.timeEnd) continue;
    const x = Math.round(timeToX(layout, model, t)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, layout.top);
    ctx.lineTo(x, layout.top + layout.plotH);
    ctx.stroke();
  }
  ctx.strokeStyle = palette.alpha(palette.VIZ_MUTED, 0.4);
  ctx.strokeRect(layout.plotX + 0.5, layout.top + 0.5, layout.plotW - 1, layout.plotH - 1);
}

function drawCells(
  ctx: CanvasRenderingContext2D,
  model: FootprintModel,
  layout: FootprintLayout,
  mode: FootprintMode,
) {
  const span = model.timeEnd - model.timeStart;
  if (!(span > 0)) return;
  const w = Math.max(1, (layout.plotW * columnSpanMs(model)) / span);
  const h = layout.rowH;
  if (h < 1) return;
  for (let c = 0; c < model.columns.length; c++) {
    const column = model.columns[c];
    const slotX = timeToX(layout, model, parseIstTime(column.t));
    if (slotX + w < layout.plotX || slotX > layout.plotX + layout.plotW) continue;
    // A thin candle at the left of the slot and the cells beside it, as a
    // footprint bar is meant to read. Below 36px there is no room for both.
    const candleW = w >= 36 ? Math.min(22, w * 0.18) : 0;
    const cellX = slotX + candleW;
    const cellW = w - candleW;
    const showNumbers = cellW >= 56 && h >= 9 && layout.width >= 600;

    // Per-bar POC (dot) and 70% value area (bracket) — on the slot's left
    // edge, clear of the candle strip and the cell numbers.
    const markerX = slotX + 2;
    if (candleW > 0 && column.open != null && column.high != null && column.low != null && column.close != null) {
      const cx = slotX + candleW / 2;
      const color = column.close >= column.open ? palette.POSITIVE_COLOR : palette.NEGATIVE_COLOR;
      const yHigh = priceToY(layout, model, Math.min(column.high, model.priceMax));
      const yLow = priceToY(layout, model, Math.max(column.low, model.priceMin));
      ctx.strokeStyle = palette.alpha(color, 0.95);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, yHigh);
      ctx.lineTo(cx, yLow);
      ctx.stroke();
      const yTop = priceToY(layout, model, Math.min(Math.max(column.open, column.close), model.priceMax));
      const yBottom = priceToY(layout, model, Math.max(Math.min(column.open, column.close), model.priceMin));
      const bodyW = Math.max(2, candleW * 0.55);
      ctx.fillStyle = palette.alpha(color, 0.95);
      ctx.fillRect(cx - bodyW / 2, yTop, bodyW, Math.max(1, yBottom - yTop));
    }
    if (column.poc != null && column.poc >= model.priceMin && column.poc <= model.priceMax) {
      const y = priceToY(layout, model, column.poc) + layout.rowH / 2;
      ctx.fillStyle = palette.alpha(POC_INK, 0.95);
      ctx.beginPath();
      ctx.arc(markerX, y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    if (column.vah != null && column.val != null) {
      const topY = priceToY(layout, model, Math.min(column.vah, model.priceMax));
      const botY = priceToY(layout, model, Math.max(column.val, model.priceMin)) + layout.rowH;
      ctx.strokeStyle = palette.alpha(palette.VIZ_MUTED, 0.45);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(markerX, topY);
      ctx.lineTo(markerX, botY);
      ctx.stroke();
      ctx.fillRect(markerX - 2, topY, 3, 1);
      ctx.fillRect(markerX - 2, botY - 1, 3, 1);
    }
    for (const cell of column.cells.values()) {
      if (cell.price < model.priceMin || cell.price > model.priceMax) continue;
      const y = priceToY(layout, model, cell.price);
      const attributed = cell.buy + cell.sell;
      const delta = cell.buy - cell.sell;
      const p90 = model.cellP90 || 1;
      const unusual = attributed >= model.cellP99;
      const elevated = attributed >= p90;
      // Percentile bands, not a linear ramp: ordinary cells stay quiet and
      // only the top decile / 1% earns the bright, outlined treatment.
      // Avoid the mid-luminance dead zone where neither black nor white ink
      // clears 4.5:1: ordinary cells stop at 0.55 (white ink), elevated cells
      // jump to 0.82+ (black ink).
      const intensity = unusual
        ? 0.92
        : elevated
          ? 0.82
          : 0.34 + 0.11 * Math.sqrt(attributed / p90);
      const half = cellW / 2;
      // Fully opaque cell base; a translucent base let the cyan/violet walls
      // bleed through and every row read as the same pale lavender.
      ctx.fillStyle = palette.VIZ_PANEL;
      ctx.fillRect(cellX, y, cellW, h);

      if (mode === "delta") {
        const strength = Math.abs(delta) / model.maxAbsCellDelta;
        const fill = delta === 0 ? palette.VIZ_MUTED : delta > 0 ? BUY : SELL;
        const alpha = unusual || elevated ? 0.85 : 0.35 + 0.12 * Math.sqrt(strength);
        ctx.fillStyle = palette.alpha(fill, alpha);
        ctx.fillRect(cellX, y, cellW, h);
      } else if (mode === "total") {
        // Dark cell + volume rail keeps volume readable without a wall of
        // stripes: the rail carries the magnitude, the cell stays quiet.
        const strength = cell.total / model.maxCell;
        ctx.fillStyle = palette.alpha(palette.VIZ_BG, 0.55);
        ctx.fillRect(cellX, y, cellW, h);
        ctx.fillStyle = palette.alpha(palette.VIZ_CATEGORICAL[0], 0.85);
        ctx.fillRect(cellX, y + h * 0.75, Math.max(1, cellW * Math.sqrt(strength)), Math.max(1, h * 0.25));
      } else {
        if (cell.sell > 0) {
          ctx.fillStyle = palette.alpha(SELL, Math.min(0.95, intensity));
          ctx.fillRect(cellX, y, half, h);
        }
        if (cell.buy > 0) {
          ctx.fillStyle = palette.alpha(BUY, Math.min(0.95, intensity));
          ctx.fillRect(cellX + half, y, half, h);
        }
      }
      if (attributed === 0 && cell.unknown > 0) {
        ctx.fillStyle = palette.alpha(palette.VIZ_MUTED, 0.18);
        ctx.fillRect(cellX, y, cellW, h);
      }
      if (cell.unknown > 0) {
        // A thin rail keeps the unknown share visible without turning the
        // whole cell grey — the coloured halves are the attributed tape.
        const rail = Math.max(2, h * 0.16);
        ctx.fillStyle = palette.alpha(palette.VIZ_MUTED, 0.65);
        ctx.fillRect(cellX, y + h - rail, cellW, rail);
      }
      if (cellW >= 3) {
        ctx.strokeStyle = palette.alpha(palette.VIZ_BG, 0.55);
        ctx.strokeRect(cellX + 0.5, y + 0.5, Math.max(1, cellW - 1), Math.max(1, h - 1));
      }
      if (unusual && cellW >= 4 && h >= 4) {
        ctx.strokeStyle = palette.alpha(UNUSUAL, 0.95);
        ctx.lineWidth = 1.5;
        ctx.strokeRect(cellX + 0.75, y + 0.75, Math.max(1, cellW - 1.5), Math.max(1, h - 1.5));
        ctx.lineWidth = 1;
      }

      if (cellW >= 4 && h >= 4 && (cell.buyImbalance || cell.sellImbalance)) {
        // Single imbalances are quiet (1px, low alpha); stacks (3 in a row)
        // are the meaningful signal and earn a thicker, brighter rail. The
        // threshold stays the standard 2.5× / 4% floor / 3-stack rule.
        const buyFlag = cell.buyImbalance || cell.stackedBuy;
        const sellFlag = cell.sellImbalance || cell.stackedSell;
        const stacked = cell.stackedBuy || cell.stackedSell;
        const rail = stacked ? 3 : 1;
        ctx.fillStyle = palette.alpha(UNUSUAL, stacked ? 0.95 : 0.35);
        if (sellFlag) ctx.fillRect(cellX, y, rail, h);
        if (buyFlag) ctx.fillRect(cellX + cellW - rail, y, rail, h);
      }

      if (showNumbers) {
        const font = Math.max(8, Math.min(11, Math.round(h - 2)));
        ctx.font = `${font}px ${MONO}`;
        ctx.textBaseline = "middle";
        ctx.shadowColor = palette.alpha(palette.BG_COLOR, 0.9);
        ctx.shadowBlur = 2;
        if (mode === "split") {
          // Ink is picked from the actual composite of that half, not forced
          // to white: emerald at 0.8 is a light background where black wins.
          const sellInk = pickTextColor(
            compositeOver(SELL, palette.VIZ_PANEL, Math.min(0.95, intensity)),
          );
          const buyInk = pickTextColor(
            compositeOver(BUY, palette.VIZ_PANEL, Math.min(0.95, intensity)),
          );
          if (cell.sell > 0) {
            ctx.fillStyle = sellInk;
            ctx.textAlign = "left";
            ctx.fillText(formatQty(cell.sell), cellX + 3, y + h / 2);
          }
          if (cell.buy > 0) {
            ctx.fillStyle = buyInk;
            ctx.textAlign = "right";
            ctx.fillText(formatQty(cell.buy), cellX + cellW - 3, y + h / 2);
          }
          if (cell.buy === 0 && cell.sell === 0 && cell.unknown > 0) {
            ctx.fillStyle = palette.alpha(palette.VIZ_TEXT, 0.7);
            ctx.textAlign = "center";
            ctx.fillText(formatQty(cell.unknown), cellX + cellW / 2, y + h / 2);
          }
        } else {
          const fill =
            mode === "delta"
              ? delta === 0
                ? palette.VIZ_MUTED
                : delta > 0
                  ? BUY
                  : SELL
              : palette.VIZ_CATEGORICAL[0];
          const alpha =
            mode === "delta"
              ? unusual || elevated
                ? 0.85
                : 0.35 + 0.12 * Math.sqrt(Math.abs(delta) / model.maxAbsCellDelta)
              : unusual || elevated
                ? 0.85
                : 0.3 + 0.16 * Math.sqrt(cell.total / model.maxCell);
          ctx.fillStyle =
            mode === "delta"
              ? pickTextColor(compositeOver(fill, palette.VIZ_PANEL, alpha))
              : palette.VIZ_TEXT;
          ctx.textAlign = "center";
          const label =
            mode === "delta"
              ? delta === 0 && cell.unknown > 0
                ? formatQty(cell.unknown)
                : formatSignedQty(delta)
              : formatQty(cell.total);
          ctx.fillText(label, cellX + cellW / 2, y + h / 2);
        }
        ctx.shadowBlur = 0;
      }
    }
  }
}

function drawLevel(
  ctx: CanvasRenderingContext2D,
  model: FootprintModel,
  layout: FootprintLayout,
  price: number | null,
  color: string,
  label: string | null,
  side: "left" | "right",
) {
  if (price == null || price < model.priceMin || price > model.priceMax) return;
  const y = priceToY(layout, model, price) + layout.rowH / 2;
  ctx.strokeStyle = palette.alpha(color, label ? 0.8 : 1);
  ctx.setLineDash(label ? [2, 4] : [4, 3]);
  ctx.beginPath();
  ctx.moveTo(layout.plotX, y);
  ctx.lineTo(layout.plotX + layout.plotW, y);
  ctx.stroke();
  ctx.setLineDash([]);

  const text = label ? `${label} ${formatPrice(price)}` : formatPrice(price);
  ctx.font = FONT_SM;
  const textW = ctx.measureText(text).width + 10;
  const x = side === "left" ? layout.plotX : layout.plotX + layout.plotW - textW;
  ctx.fillStyle = color;
  ctx.fillRect(x, y - 7, textW, 14);
  ctx.fillStyle = pickTextColor(color);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 5, y);
}

function drawDelta(ctx: CanvasRenderingContext2D, model: FootprintModel, layout: FootprintLayout) {
  const mid = layout.deltaTop + layout.deltaH / 2;
  ctx.fillStyle = palette.alpha(palette.VIZ_PANEL, 0.98);
  ctx.fillRect(layout.plotX, layout.deltaTop, layout.plotW, layout.deltaH);
  const span = model.timeEnd - model.timeStart;
  const w = span > 0 ? Math.max(1, (layout.plotW * columnSpanMs(model)) / span) : layout.colW;
  for (let i = 0; i < model.columns.length; i++) {
    const column = model.columns[i];
    const height = (Math.abs(column.delta) / model.maxAbsDelta) * (layout.deltaH / 2 - 6);
    const x = timeToX(layout, model, parseIstTime(column.t));
    if (x + w < layout.plotX || x > layout.plotX + layout.plotW) continue;
    ctx.fillStyle = column.delta >= 0
      ? palette.alpha(BUY, 0.95)
      : palette.alpha(SELL, 0.95);
    if (column.delta >= 0) ctx.fillRect(x, mid - height, Math.max(1, w - 0.5), height);
    else ctx.fillRect(x, mid, Math.max(1, w - 0.5), height);
  }
  ctx.strokeStyle = palette.alpha(palette.VIZ_TEXT, 0.55);
  ctx.beginPath();
  ctx.moveTo(layout.plotX, mid + 0.5);
  ctx.lineTo(layout.plotX + layout.plotW, mid + 0.5);
  ctx.stroke();
  ctx.font = FONT_SM;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillStyle = palette.VIZ_MUTED;
  ctx.fillText("DELTA / MIN", layout.plotX + 4, layout.deltaTop + 3);
  ctx.textAlign = "right";
  ctx.fillStyle = palette.VIZ_TEXT;
  ctx.fillText(`±${formatQty(model.maxAbsDelta)}`, layout.plotX + layout.plotW - 4, layout.deltaTop + 3);
}

function drawAxis(ctx: CanvasRenderingContext2D, model: FootprintModel, layout: FootprintLayout) {
  ctx.font = FONT_SM;
  ctx.fillStyle = palette.VIZ_MUTED;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  const rowStride = Math.max(1, Math.ceil(model.prices.length / 10));
  const axisX = layout.plotX + layout.plotW + layout.axisW - 7;
  for (let i = 0; i < model.prices.length; i += rowStride) {
    const y = priceToY(layout, model, model.prices[i]) + layout.rowH / 2;
    if (y < layout.top || y > layout.top + layout.plotH) continue;
    ctx.fillText(formatPrice(model.prices[i], model.rowSize < 1 ? 2 : 0), axisX, y);
  }

  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const labelY = layout.deltaTop + layout.deltaH + 5;
  const span = model.timeEnd - model.timeStart;
  const w = span > 0 ? Math.max(1, (layout.plotW * columnSpanMs(model)) / span) : layout.colW;
  let lastX = -Infinity;
  for (let i = 0; i < model.columns.length; i++) {
    const x = timeToX(layout, model, parseIstTime(model.columns[i].t)) + w / 2;
    if (x < layout.plotX || x > layout.plotX + layout.plotW) continue;
    if (x - lastX < 44) continue;
    ctx.fillText(model.columns[i].label, x, labelY);
    lastX = x;
  }
}

function drawLadder(ctx: CanvasRenderingContext2D, model: FootprintModel, layout: FootprintLayout) {
  if (layout.ladderW < 40) return;
  const book = model.book;
  const x = layout.ladderX;
  ctx.fillStyle = palette.alpha(palette.VIZ_PANEL, 0.96);
  ctx.fillRect(x, layout.top, layout.ladderW, layout.plotH);
  ctx.strokeStyle = palette.alpha(palette.VIZ_GRID, 0.7);
  ctx.strokeRect(x + 0.5, layout.top + 0.5, layout.ladderW - 1, layout.plotH - 1);

  const bestAsk = book?.asks.reduce(
    (best, level) => (best === 0 ? level.price : Math.min(best, level.price)),
    0,
  ) ?? 0;
  const bestBid = book?.bids.reduce((best, level) => Math.max(best, level.price), 0) ?? 0;
  const spread = bestAsk && bestBid ? bestAsk - bestBid : null;
  ctx.font = FONT_TITLE;
  ctx.fillStyle = palette.VIZ_TEXT;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(`BOOK · ${model.capabilities.depth_levels} LEVELS`, x + 8, layout.top + 6);
  ctx.font = FONT_SM;
  ctx.fillStyle = palette.VIZ_MUTED;
  if (spread != null) {
    ctx.fillText(`spread ${formatPrice(spread)}`, x + 8, layout.top + 22);
  }

  if (!book || (book.bids.length === 0 && book.asks.length === 0)) {
    ctx.fillStyle = palette.VIZ_MUTED;
    ctx.fillText("no book yet", x + 8, layout.top + 40);
    return;
  }

  // Five 0.05-ticks levels collapse onto one footprint row. A dense ladder
  // around the mid keeps all five readable; it is a list, not a price-scaled
  // column (the price axis beside it carries the scale).
  const asks = [...book.asks].sort((a, b) => a.price - b.price);
  const bids = [...book.bids].sort((a, b) => b.price - a.price);
  const maxQty = Math.max(1, ...asks.map((l) => l.quantity), ...bids.map((l) => l.quantity));
  const rowH = 18;
  const midY = layout.top + layout.plotH * 0.42;
  asks.forEach((level, index) => {
    drawBookRow(ctx, layout, x, midY - (index + 1) * rowH, rowH, level.price, level.quantity, maxQty, SELL, index === 0);
  });
  bids.forEach((level, index) => {
    drawBookRow(ctx, layout, x, midY + index * rowH, rowH, level.price, level.quantity, maxQty, BUY, index === 0);
  });
  ctx.strokeStyle = palette.alpha(palette.VIZ_TEXT, 0.35);
  ctx.beginPath();
  ctx.moveTo(x + 6, midY);
  ctx.lineTo(x + layout.ladderW - 6, midY);
  ctx.stroke();
}

function drawBookRow(
  ctx: CanvasRenderingContext2D,
  layout: FootprintLayout,
  x: number,
  y: number,
  rowH: number,
  price: number,
  qty: number,
  maxQty: number,
  color: string,
  best: boolean,
) {
  const barW = (qty / maxQty) * (layout.ladderW - 14);
  ctx.fillStyle = palette.alpha(color, best ? 0.55 : 0.32);
  ctx.fillRect(x + layout.ladderW - 7 - barW, y, barW, Math.max(1, rowH - 1));
  ctx.font = FONT_SM;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = palette.VIZ_MUTED;
  ctx.fillText(formatQty(qty), x + 8, y + rowH / 2);
  ctx.textAlign = "right";
  ctx.fillStyle = palette.VIZ_TEXT;
  ctx.fillText(formatPrice(price), x + layout.ladderW - 8, y + rowH / 2);
}

function drawFooter(ctx: CanvasRenderingContext2D, model: FootprintModel, layout: FootprintLayout) {
  ctx.save();
  ctx.globalAlpha = 0.055;
  ctx.fillStyle = palette.VIZ_TEXT;
  ctx.font = `600 28px ${MONO}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(model.contract, layout.plotX + layout.plotW / 2, layout.top + layout.plotH / 2);
  ctx.restore();

  const compactFooter = layout.ladderW < 40 || layout.width < 640;
  ctx.font = FONT_SM;
  ctx.fillStyle = palette.VIZ_MUTED;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.fillText(
    compactFooter
      ? `${model.columns.length} min · ${model.rowSize} pt · ${model.live ? "LIVE" : "REPLAY"}`
      : `${model.columns.length} min · ${model.rowSize} pt rows · side inferred · ${model.live ? "LIVE" : "REPLAY"}`,
    layout.plotX,
    layout.height - 3,
  );
  if (!compactFooter) {
    ctx.textAlign = "right";
    ctx.fillStyle = palette.alpha(UNUSUAL, 0.85);
    ctx.fillText("IMB 2.5× diagonal · 4% floor · stack 3 · POC · VA 70%", layout.plotX + layout.plotW, layout.height - 3);
  }
}

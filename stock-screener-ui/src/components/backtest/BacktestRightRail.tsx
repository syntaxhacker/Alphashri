import { Show, createSignal, onCleanup, onMount } from "solid-js";
import type { JSX } from "solid-js";
// BacktestRightRail - fixed right column of the backtest console
// (Run card / Config / Run index). Width resizes on the DOM node during the
// gesture (rAF) and commits on release; 320 / 360 / 560 are the clamp points.

import * as palette from "@/ui/palette";
import { RAIL_DEFAULT_WIDTH, RAIL_MAX_WIDTH, RAIL_MIN_WIDTH } from "./useBacktestLayout";
import { Box } from "@/ui";
interface BacktestRightRailProps {
  width: number;
  onWidthChange: (width: number) => void;
  children: JSX.Element;
}

const KEYBOARD_RESIZE_STEP = 16;
const KEYBOARD_RESIZE_LARGE_STEP = 64;
/** Hit area: a 12px gutter plus a 12px extension. */
const RESIZER_WIDTH = 24;
/** Reserve the full hit area so the focused fill never covers the first glyph. */
const RESIZER_GUTTER = RESIZER_WIDTH;
const VIEWPORT_SHARE = 0.45;

export function clampRailWidth(width: number, maxWidth: number = RAIL_MAX_WIDTH): number {
  return Math.min(maxWidth, Math.max(RAIL_MIN_WIDTH, width));
}

export function BacktestRightRail(props: BacktestRightRailProps) {
  let railRef: HTMLDivElement | undefined;
  let scrollRef: HTMLDivElement | undefined;
  let railMeasureFrame = 0;
  let railResizeObserver: ResizeObserver | null = null;
  let railMutationObserver: MutationObserver | null = null;
  let pillTimer = 0;
  const [railOverflowing, setRailOverflowing] = createSignal(false);
  const [viewportWidth, setViewportWidth] = createSignal(
    typeof window === "undefined" ? RAIL_MAX_WIDTH : window.innerWidth,
  );
  // The pill and aria-valuenow read this while a drag or keypress previews a
  // width the parent has not committed yet.
  const [liveWidth, setLiveWidth] = createSignal<number | null>(null);
  const [dragging, setDragging] = createSignal(false);

  const maxWidth = () =>
    Math.max(
      RAIL_MIN_WIDTH,
      Math.min(RAIL_MAX_WIDTH, Math.round(viewportWidth() * VIEWPORT_SHARE)),
    );

  const measureRail = () => {
    const el = scrollRef;
    if (!el) {
      setRailOverflowing(false);
      return;
    }
    setRailOverflowing(el.scrollHeight - el.clientHeight > 2);
  };

  const scheduleRailMeasure = () => {
    if (railMeasureFrame !== 0) return;
    if (typeof requestAnimationFrame !== "function") {
      measureRail();
      return;
    }
    railMeasureFrame = requestAnimationFrame(() => {
      railMeasureFrame = 0;
      measureRail();
    });
  };

  const observeScrollport = (el: HTMLDivElement | undefined) => {
    railResizeObserver?.disconnect();
    railResizeObserver = null;
    railMutationObserver?.disconnect();
    railMutationObserver = null;
    scrollRef = el;
    if (el && typeof ResizeObserver !== "undefined") {
      railResizeObserver = new ResizeObserver(scheduleRailMeasure);
      railResizeObserver.observe(el);
      for (const child of Array.from(el.children)) railResizeObserver.observe(child);
    }
    if (el && typeof MutationObserver !== "undefined") {
      railMutationObserver = new MutationObserver(scheduleRailMeasure);
      railMutationObserver.observe(el, { childList: true, subtree: true });
    }
    scheduleRailMeasure();
  };

  onMount(() => {
    const onWindowResize = () => {
      setViewportWidth(window.innerWidth);
      scheduleRailMeasure();
    };
    window.addEventListener("resize", onWindowResize);
    onCleanup(() => {
      window.removeEventListener("resize", onWindowResize);
      railResizeObserver?.disconnect();
      railMutationObserver?.disconnect();
      window.clearTimeout(pillTimer);
      if (railMeasureFrame !== 0 && typeof cancelAnimationFrame === "function")
        cancelAnimationFrame(railMeasureFrame);
    });
  });

  // One width source for the rendered box and the separator's aria values: a
  // stale/unclamped parent value must not make the visual width disagree with
  // what the handle announces. The restored width is capped at 45vw so a wide
  // saved rail cannot eat the chart on a narrow screen.
  const width = () => clampRailWidth(props.width, maxWidth());
  const displayWidth = () => liveWidth() ?? width();

  const widthValueText = () => {
    const w = displayWidth();
    if (w <= RAIL_MIN_WIDTH) return `${w} pixels (minimum)`;
    if (w >= maxWidth()) return `${w} pixels (maximum)`;
    return `${w} pixels`;
  };

  const showWidthPill = (value: number, autoHide = false) => {
    setLiveWidth(value);
    window.clearTimeout(pillTimer);
    if (!autoHide) return;
    pillTimer = window.setTimeout(() => setLiveWidth(null), 900);
  };

  const resetWidth = () => {
    const next = clampRailWidth(RAIL_DEFAULT_WIDTH, maxWidth());
    showWidthPill(next, true);
    if (next !== width()) props.onWidthChange(next);
  };

  // Keyboard operation mirrors the pointer drag: the handle sits on the rail's
  // LEFT edge, so ArrowLeft widens and ArrowRight narrows. Home goes to the
  // widest (leftmost) position and End to the narrowest, per APG.
  const onSeparatorKeyDown = (e: KeyboardEvent) => {
    const current = width();
    const step = e.shiftKey ? KEYBOARD_RESIZE_LARGE_STEP : KEYBOARD_RESIZE_STEP;
    let next: number | undefined;
    switch (e.key) {
      case "ArrowLeft":
        next = current + step;
        break;
      case "ArrowRight":
        next = current - step;
        break;
      case "Home":
        next = maxWidth();
        break;
      case "End":
        next = RAIL_MIN_WIDTH;
        break;
      case "Enter":
        e.preventDefault();
        resetWidth();
        return;
      default:
        return;
    }
    e.preventDefault();
    const clamped = clampRailWidth(next, maxWidth());
    showWidthPill(clamped, true);
    if (clamped !== current) props.onWidthChange(clamped);
  };

  const beginResize = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    // preventDefault suppresses the browser's focus-on-click, so restore it:
    // after a pointer drag the handle can be driven by the keyboard.
    (e.currentTarget as HTMLElement).focus({ preventScroll: true });
    const startX = e.clientX;
    const rectWidth = railRef?.getBoundingClientRect().width ?? 0;
    // happy-dom (and a rail that has not been laid out yet) reports 0.
    const startW = rectWidth > 0 ? rectWidth : width();
    const el = railRef;
    setDragging(true);
    if (el) el.style.willChange = "width";
    let raf = 0;
    let next = startW;
    const apply = () => {
      raf = 0;
      if (el) el.style.width = `${next}px`;
      setLiveWidth(next);
    };
    const move = (ev: PointerEvent) => {
      next = clampRailWidth(startW - (ev.clientX - startX), maxWidth());
      if (!raf) raf = requestAnimationFrame(apply);
    };
    function finish(commit: boolean) {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", onKeyDown);
      setDragging(false);
      if (raf) cancelAnimationFrame(raf);
      if (el) {
        el.style.willChange = "";
        // An interrupted gesture (touch cancel, window blur, Escape) must not
        // leave the rail stuck at a width the parent never committed.
        if (!commit) el.style.width = `${width()}px`;
      }
      if (commit && next !== startW) {
        props.onWidthChange(next);
        showWidthPill(next, true);
      } else {
        setLiveWidth(null);
      }
    }
    function up() {
      finish(true);
    }
    function cancel() {
      finish(false);
    }
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      finish(false);
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", onKeyDown);
  };

  return (
    <Box
      ref={(el: HTMLDivElement) => (railRef = el)}
      id="backtest-rail"
      data-testid="backtest-rail"
      className="flex-shrink-0 h-full min-h-0 flex flex-col overflow-hidden bg-fin-bg"
      style={{
        width: `${width()}px`,
        "min-width": `${RAIL_MIN_WIDTH}px`,
        "max-width": `${RAIL_MAX_WIDTH}px`,
        position: "relative",
        "border-left": `1px solid ${palette.BORDER}`,
      }}
    >
      <h2 className="sr-only">Backtest controls</h2>
      <Box
        ref={observeScrollport}
        role={railOverflowing() ? "region" : undefined}
        aria-label={railOverflowing() ? "Backtest control rail" : undefined}
        data-testid="backtest-rail-scroll"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        style={{
          flex: "1 1 auto",
          overflow: "hidden",
          "padding-left": `${RESIZER_GUTTER}px`,
        }}
      >
        {props.children}
      </Box>
      <Box
        role="separator"
        aria-label="Resize backtest rail"
        aria-orientation="vertical"
        aria-valuemin={RAIL_MIN_WIDTH}
        aria-valuemax={maxWidth()}
        aria-valuenow={displayWidth()}
        aria-valuetext={widthValueText()}
        aria-controls="backtest-rail"
        tabIndex={0}
        title="Drag or use arrow keys to resize. Shift = 64px. Home = widest, End = narrowest. Enter or double-click = reset."
        data-testid="backtest-rail-resizer"
        onKeyDown={onSeparatorKeyDown}
        onPointerDown={beginResize}
        onDblClick={resetWidth}
        className="group absolute left-0 top-0 bottom-0 z-3 touch-none cursor-ew-resize focus-visible:bg-fin-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
        style={{
          width: `${RESIZER_WIDTH}px`,
          "outline-color": palette.BORDER_FOCUS,
        }}
      >
        <span
          aria-hidden="true"
          data-testid="backtest-rail-resizer-grip"
          className={`pointer-events-none absolute left-[5px] top-1/2 h-8 w-0.5 -translate-y-1/2 rounded-full bg-fin-primary transition-opacity motion-reduce:transition-none ${
            dragging()
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
          }`}
        />
        <Show when={liveWidth() !== null}>
          <span
            aria-hidden="true"
            data-testid="backtest-rail-width-pill"
            className="pointer-events-none absolute left-3 top-1/2 z-4 flex h-6 -translate-y-1/2 items-center rounded-full border border-fin-border bg-fin-surface-alt px-2 font-mono text-ui-micro text-fin-text shadow-[var(--elevation-1)]"
          >
            {displayWidth()}px
          </span>
        </Show>
      </Box>
    </Box>
  );
}

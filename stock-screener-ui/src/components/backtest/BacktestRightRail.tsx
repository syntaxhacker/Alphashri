import { Show, createSignal, onCleanup, onMount } from "solid-js";
import type { JSX } from "solid-js";
// BacktestRightRail — fixed right column holding the collapsible panels.
// Width resizes on the DOM node during the gesture (rAF) and commits on release.

import * as palette from "@/ui/palette";
import { RAIL_MAX_WIDTH, RAIL_MIN_WIDTH } from "./useBacktestLayout";
import { Box, Text } from "@/ui";
interface BacktestRightRailProps {
  width: number;
  onWidthChange: (width: number) => void;
  children: JSX.Element;
}

const KEYBOARD_RESIZE_STEP = 16;
/** Resizer strip; the scrollport reserves the same width so headers never sit under it. */
const RESIZER_WIDTH = 12;

export function clampRailWidth(width: number): number {
  return Math.min(RAIL_MAX_WIDTH, Math.max(RAIL_MIN_WIDTH, width));
}

/** Rail-level cue mirrors the panel-body cue: only while there is more to scroll. */
export function railScrollCueVisible(overflowing: boolean, atBottom: boolean): boolean {
  return overflowing && !atBottom;
}

export function BacktestRightRail(props: BacktestRightRailProps) {
  let railRef: HTMLDivElement | undefined;
  let scrollRef: HTMLDivElement | undefined;
  let railMeasureFrame = 0;
  let railResizeObserver: ResizeObserver | null = null;
  let railMutationObserver: MutationObserver | null = null;
  const [railOverflowing, setRailOverflowing] = createSignal(false);
  const [railAtBottom, setRailAtBottom] = createSignal(true);

  const measureRail = () => {
    const el = scrollRef;
    if (!el) {
      setRailOverflowing(false);
      setRailAtBottom(true);
      return;
    }
    setRailOverflowing(el.scrollHeight - el.clientHeight > 2);
    setRailAtBottom(el.scrollHeight - el.clientHeight - el.scrollTop <= 2);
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

  const onRailScroll = () => {
    const el = scrollRef;
    if (el) setRailAtBottom(el.scrollHeight - el.clientHeight - el.scrollTop <= 2);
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
    const onWindowResize = () => scheduleRailMeasure();
    window.addEventListener("resize", onWindowResize);
    onCleanup(() => {
      window.removeEventListener("resize", onWindowResize);
      railResizeObserver?.disconnect();
      railMutationObserver?.disconnect();
      if (railMeasureFrame !== 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(railMeasureFrame);
    });
  });

  // One width source for the rendered box and the separator's aria values: a
  // stale/unclamped parent value must not make the visual width disagree with
  // what the handle announces.
  const width = () => clampRailWidth(props.width);

  // R3: keyboard operation mirrors the pointer drag — the handle sits on
  // the rail's LEFT edge, so ArrowLeft widens and ArrowRight narrows.
  const onSeparatorKeyDown = (e: KeyboardEvent) => {
    const current = width();
    let next: number | undefined;
    switch (e.key) {
      case "ArrowLeft":
        next = current + KEYBOARD_RESIZE_STEP;
        break;
      case "ArrowRight":
        next = current - KEYBOARD_RESIZE_STEP;
        break;
      case "Home":
        next = RAIL_MIN_WIDTH;
        break;
      case "End":
        next = RAIL_MAX_WIDTH;
        break;
      default:
        return;
    }
    e.preventDefault();
    props.onWidthChange(clampRailWidth(next));
  };

  const beginResize = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const rectWidth = railRef?.getBoundingClientRect().width ?? 0;
    // happy-dom (and a rail that has not been laid out yet) reports 0.
    const startW = rectWidth > 0 ? rectWidth : width();
    const el = railRef;
    if (el) el.style.willChange = "width";
    let raf = 0;
    let next = startW;
    const apply = () => { raf = 0; if (el) el.style.width = `${next}px`; };
    const move = (ev: PointerEvent) => {
      next = clampRailWidth(startW - (ev.clientX - startX));
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      if (raf) cancelAnimationFrame(raf);
      if (el) {
        el.style.willChange = "";
        // An interrupted gesture (touch cancel, window blur) must not leave
        // the rail stuck at a width the parent never committed.
        if (!commit) el.style.width = `${width()}px`;
      }
      if (commit) props.onWidthChange(next);
    };
    function up() { finish(true); }
    function cancel() { finish(false); }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
  };

  return (
    <Box
      ref={(el: HTMLDivElement) => (railRef = el)}
      data-testid="backtest-rail"
      className="flex-shrink-0 h-full min-h-0 flex flex-col overflow-hidden"
      style={{
        flex: "0 0 auto",
        width: `${width()}px`,
        "min-width": `${RAIL_MIN_WIDTH}px`,
        "max-width": `${RAIL_MAX_WIDTH}px`,
        height: "100%",
        "min-height": 0,
        position: "relative",
        display: "flex",
        "flex-direction": "column",
        "background-color": palette.NT_BG,
        "border-left": `1px solid ${palette.BORDER}`,
        overflow: "hidden",
      }}
    >
      <Box
        role="separator"
        aria-label="Resize right panel"
        aria-orientation="vertical"
        aria-valuemin={RAIL_MIN_WIDTH}
        aria-valuemax={RAIL_MAX_WIDTH}
        aria-valuenow={width()}
        aria-valuetext={`${width()} pixels`}
        tabIndex={0}
        data-testid="backtest-rail-resizer"
        onKeyDown={onSeparatorKeyDown}
        onPointerDown={beginResize}
        className="absolute left-0 top-0 bottom-0 w-[12px] cursor-ew-resize touch-none z-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:bg-fin-surface-alt"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: `${RESIZER_WIDTH}px`,
          cursor: "ew-resize",
          "touch-action": "none",
          "z-index": 3,
          "outline-color": palette.BORDER_INFO,
        }}
      />
      <Box
        ref={observeScrollport}
        role="region"
        aria-label="Backtest control rail"
        tabIndex={0}
        onScroll={onRailScroll}
        data-testid="backtest-rail-scroll"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
        style={{
          flex: "1 1 auto",
          "min-height": 0,
          "min-width": 0,
          overflow: "hidden auto",
          "scrollbar-gutter": "stable",
          "padding-left": `${RESIZER_WIDTH}px`,
          "outline-color": palette.BORDER_INFO,
        }}
      >
        {props.children}
      </Box>
      <Show when={railScrollCueVisible(railOverflowing(), railAtBottom())}>
        <div
          aria-hidden="true"
          data-testid="backtest-rail-scroll-cue"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-2 flex h-8 items-end justify-center pb-1"
          style={{ background: `linear-gradient(to top, ${palette.NT_BG} 15%, transparent 100%)` }}
        >
          <Text size="xs" c="dimmed">Scroll ↓</Text>
        </div>
      </Show>
    </Box>
  );
}

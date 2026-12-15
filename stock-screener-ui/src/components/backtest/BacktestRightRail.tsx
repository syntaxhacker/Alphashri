import type { JSX } from "solid-js";
// BacktestRightRail — fixed right column holding the collapsible panels.
// Width resizes on the DOM node during the gesture (rAF) and commits on release.

import * as palette from "@/ui/palette";
import { RAIL_MAX_WIDTH, RAIL_MIN_WIDTH } from "./useBacktestLayout";
import { Box } from "@/ui";
interface BacktestRightRailProps {
  width: number;
  onWidthChange: (width: number) => void;
  children: JSX.Element;
}

const KEYBOARD_RESIZE_STEP = 16;

export function clampRailWidth(width: number): number {
  return Math.min(RAIL_MAX_WIDTH, Math.max(RAIL_MIN_WIDTH, width));
}

export function BacktestRightRail(props: BacktestRightRailProps) {
  let railRef: HTMLDivElement | undefined;

  // R3: keyboard operation mirrors the pointer drag — the handle sits on
  // the rail's LEFT edge, so ArrowLeft widens and ArrowRight narrows.
  const onSeparatorKeyDown = (e: KeyboardEvent) => {
    const current = props.width;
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
    const startW = railRef?.getBoundingClientRect().width ?? props.width;
    const el = railRef;
    if (el) el.style.willChange = "width";
    let raf = 0;
    let next = startW;
    const apply = () => { raf = 0; if (el) el.style.width = `${next}px`; };
    const move = (ev: PointerEvent) => {
      next = clampRailWidth(startW - (ev.clientX - startX));
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (raf) cancelAnimationFrame(raf);
      if (el) el.style.willChange = "";
      props.onWidthChange(next);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <Box
      ref={(el: HTMLDivElement) => (railRef = el)}
      data-testid="backtest-rail"
      className="flex-shrink-0 h-full min-h-0 flex flex-col overflow-hidden"
      style={{
        flex: "0 0 auto",
        width: `${props.width}px`,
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
        aria-valuenow={props.width}
        aria-valuetext={`${props.width} pixels`}
        tabIndex={0}
        data-testid="backtest-rail-resizer"
        onKeyDown={onSeparatorKeyDown}
        onPointerDown={beginResize}
        className="absolute left-0 top-0 bottom-0 w-[6px] cursor-ew-resize touch-none z-3"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: "6px",
          cursor: "ew-resize",
          "touch-action": "none",
          "z-index": 3,
        }}
      />
      {props.children}
    </Box>
  );
}

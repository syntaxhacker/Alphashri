import { Box } from "@/ui";
import { createEffect, onCleanup, onMount } from "solid-js";
import { loadEcharts } from "@/utils/loadEcharts";
import type { buildRange52QuadrantOption } from "./range52Metrics";

export const RANGE52_NARROW_WIDTH = 480;

type QuadrantOption = ReturnType<typeof buildRange52QuadrantOption>;
type ClickParams = { data?: { symbol?: unknown; sym?: unknown; name?: unknown } };

/**
 * Owns the ECharts lifecycle; option building stays pure in range52Metrics.
 * The chart div flexes to its panel (the ResizeObserver below resizes the
 * chart) instead of a fixed 260/320px box letterboxed in a taller panel.
 */
export function Range52QuadrantCanvas(props: {
  option: QuadrantOption;
  /** Text alternative for the canvas: axes plus the plotted/beyond/missing counts. */
  label?: string;
  onSymbolClick?: (symbol: string) => void;
  onWidthChange?: (width: number) => void;
}) {
  let chartEl: HTMLDivElement | undefined;
  let chart: any = null;
  let disposed = false;
  let resizeFrame = 0;
  let observer: ResizeObserver | null = null;

  const handleClick = (params: ClickParams) => {
    const symbol = params?.data?.sym ?? params?.data?.name ?? params?.data?.symbol;
    if (typeof symbol === "string" && !symbol.startsWith("image://") && symbol !== "circle") {
      props.onSymbolClick?.(symbol);
    }
  };

  onMount(() => {
    if (chartEl && chartEl.clientWidth > 0) props.onWidthChange?.(chartEl.clientWidth);
    void loadEcharts().then((lib) => {
      if (disposed || !lib || !chartEl) return;
      chart = lib.init(chartEl, undefined, { renderer: "canvas" });
      chart.setOption(props.option);
      if (props.onSymbolClick) chart.on("click", handleClick);
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver((entries) => {
          const rect = entries[entries.length - 1]?.contentRect;
          if (!rect || rect.width <= 0 || rect.height <= 0) return;
          props.onWidthChange?.(rect.width);
          if (resizeFrame) return;
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = 0;
            chart?.resize();
          });
        });
        observer.observe(chartEl);
      }
    });
  });

  createEffect(() => {
    const next = props.option;
    chart?.setOption(next, { notMerge: true });
  });

  onCleanup(() => {
    disposed = true;
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    observer?.disconnect();
    observer = null;
    chart?.dispose();
    chart = null;
  });

  return (
    <Box className="flex-1 min-w-0 min-h-0 flex p-2">
      <div
        ref={(el) => (chartEl = el)}
        className="flex-1 min-w-0 min-h-0"
        data-testid="range52-canvas"
        role={props.label ? "img" : undefined}
        aria-label={props.label}
      />
    </Box>
  );
}

import { createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type * as ECharts from "echarts";
import { NEGATIVE, POSITIVE } from "@/ui/palette";
import type { ChartCandle, PatternHitDTO, Trendline } from "@/types/chartPatterns";
import { MINI_CHART_HEIGHT } from "@/config/patterns";
import { buildPatternChartOption, BOUNDARY_COLORS } from "./patternChartOption";
import { loadEchartsMini } from "@/utils/loadEcharts";

export interface PatternMiniChartProps {
  hit: PatternHitDTO;
}

// Stable empties: the card renders one of these per row, so a fresh `[]`
// fallback would allocate on every hit without candles / trendlines.
const NO_CANDLES: ChartCandle[] = [];
const NO_TRENDLINES: Trendline[] = [];

// Start the chart just before its card scrolls into view so it is ready on paint.
const MINI_CHART_ROOT_MARGIN = "200px";

type MiniChartResizeHandler = (width: number, height: number) => void;

// Shared across all mini-chart cards so a window resize does not fan out into a
// per-card listener; each card registers its element and only resizes its own
// chart when that element's size actually changes.
const miniChartResizeHandlers = new WeakMap<Element, MiniChartResizeHandler>();
let sharedMiniChartResizeObserver: ResizeObserver | undefined;

function getSharedMiniChartResizeObserver(): ResizeObserver | undefined {
  if (typeof ResizeObserver === "undefined") return undefined;
  if (!sharedMiniChartResizeObserver) {
    sharedMiniChartResizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const handler = miniChartResizeHandlers.get(entry.target);
        if (!handler) continue;
        const { width, height } = entry.contentRect;
        if (width <= 0 || height <= 0) continue;
        handler(width, height);
      }
    });
  }
  return sharedMiniChartResizeObserver;
}

export function PatternMiniChart(props: PatternMiniChartProps) {
  let chartEl: HTMLDivElement | undefined;
  let chart: ECharts.ECharts | undefined;
  let observer: IntersectionObserver | undefined;
  let disposed = false;
  // `loadEchartsMini()` is async: without a token a slow first call could land
  // after a newer one and overwrite it with a stale option.
  let applyToken = 0;
  // The results grid mounts far more cards than are on screen at once; defer
  // ECharts work until a card is near the viewport.
  const [visible, setVisible] = createSignal(false);
  let lastWidth = 0;
  let lastHeight = 0;

  // Per-row work stays lazy and is keyed on the hit's data references, so a
  // re-render that carries an equal hit does no filtering or option building.
  const candles = createMemo(() => props.hit.candles ?? NO_CANDLES);
  const trendlines = createMemo(
    () => (props.hit.trendlines ?? NO_TRENDLINES).filter((line) => line.length > 0),
  );

  // Option construction is pure and memoised on the data that shapes it: the
  // hit (which carries the timeframe) and its boundary trendlines. The
  // visibility guard is first so an off-screen card never builds an option at
  // all, and the memo means unrelated parent activity never rebuilds arrays.
  const chartOption = createMemo<Record<string, unknown> | undefined>(() => {
    if (!visible()) return undefined;
    const hit = props.hit;
    const candleWindow = candles();
    const lines = trendlines();

    if (candleWindow.length > 0) {
      return buildPatternChartOption({
        candles: candleWindow,
        trendlines: lines,
        hit,
        compact: true,
      }) as Record<string, unknown>;
    }

    const series =
      lines.length > 0
        ? lines.map((line, i) => ({
            type: "line" as const,
            showSymbol: false,
            smooth: true,
            silent: true,
            data: line.map((p) => p.price),
            lineStyle: { width: 2, color: BOUNDARY_COLORS[i % BOUNDARY_COLORS.length] },
          }))
        : [
            {
              type: "line" as const,
              showSymbol: false,
              smooth: true,
              silent: true,
              data: [hit.start_price, hit.end_price],
              lineStyle: { width: 2, color: hit.direction === "bearish" ? NEGATIVE : POSITIVE },
            },
          ];

    const length = Math.max(...series.map((s) => s.data.length), 2);

    return {
      animation: false,
      grid: { left: 2, right: 2, top: 6, bottom: 2 },
      tooltip: { show: false },
      xAxis: {
        type: "category",
        show: false,
        data: Array.from({ length }, (_, i) => String(i)),
      },
      yAxis: { type: "value", show: false, scale: true },
      series,
    };
  });

  function resizeChartIfNeeded() {
    if (!chart || !chartEl) return;
    const width = chartEl.clientWidth;
    const height = chartEl.clientHeight;
    if (width <= 0 || height <= 0) return;
    if (width === lastWidth && height === lastHeight) return;
    lastWidth = width;
    lastHeight = height;
    chart.resize();
  }

  async function applyOption(next: Record<string, unknown>) {
    const token = ++applyToken;
    const lib = await loadEchartsMini();
    if (disposed || !chartEl || !lib || !visible() || token !== applyToken) return;
    if (!chart) {
      chart = lib.init(chartEl, null) as ECharts.ECharts;
      lastWidth = chartEl.clientWidth;
      lastHeight = chartEl.clientHeight;
    }
    chart.setOption(next, true);
    // Avoid per-update resize fan-out: only resize when the container dimensions
    // actually changed (e.g. first paint after a zero-sized layout).
    resizeChartIfNeeded();
  }

  createEffect(() => {
    const option = chartOption();
    if (option) void applyOption(option);
  });

  onMount(() => {
    const el = chartEl;
    if (el && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          if (disposed || visible()) return;
          if (entries.some((entry) => entry.isIntersecting)) {
            setVisible(true);
            observer?.unobserve(el);
          }
        },
        { rootMargin: MINI_CHART_ROOT_MARGIN },
      );
      observer.observe(el);
    } else {
      // Environments without IntersectionObserver (e.g. JSDOM) render immediately.
      setVisible(true);
    }

    const handleResize: MiniChartResizeHandler = (width, height) => {
      if (!chart) return;
      if (width === lastWidth && height === lastHeight) return;
      lastWidth = width;
      lastHeight = height;
      chart.resize();
    };

    const resizeObserver = getSharedMiniChartResizeObserver();
    if (el && resizeObserver) {
      miniChartResizeHandlers.set(el, handleResize);
      resizeObserver.observe(el);
    }

    onCleanup(() => {
      if (el) {
        miniChartResizeHandlers.delete(el);
        sharedMiniChartResizeObserver?.unobserve(el);
      }
    });
  });

  onCleanup(() => {
    disposed = true;
    observer?.disconnect();
    observer = undefined;
    chart?.dispose();
    chart = undefined;
  });

  return (
    <div
      ref={(el) => (chartEl = el)}
      data-testid={`patterns-mini-chart-${props.hit.symbol}-${props.hit.pattern_id}`}
      className="w-full"
      style={{ height: `${MINI_CHART_HEIGHT}px` }}
    />
  );
}

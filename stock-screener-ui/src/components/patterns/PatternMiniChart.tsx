import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { animate, stagger } from "animejs";
import type * as ECharts from "echarts";
import {
  CHART_PRIMARY,
  CHART_SECONDARY,
  MARKER_BORDER,
  NEGATIVE,
  POSITIVE,
  SCALE_BLUE,
} from "@/ui/palette";
import { tokenVar } from "@/ui/tokens";
import type { ChartCandle, PatternHitDTO, Trendline } from "@/types/chartPatterns";
import { MINI_CHART_HEIGHT } from "@/config/patterns";
import { buildPatternChartOption, BOUNDARY_COLORS } from "./patternChartOption";
import { formatChartPrice } from "./chartFormat";
import { formatConfidence } from "./patternAnatomy";
import { formatIstDateStamp } from "./datetime";
import { loadEchartsMini } from "@/utils/loadEcharts";

export interface PatternMiniChartProps {
  hit: PatternHitDTO;
  /**
   * Entrance animation for the animated candle/MA layer. The grid passes
   * `selected` here: with up to 200 cards mounted, only the one card the user
   * is actually looking at runs an Anime.js timeline.
   */
  animate?: boolean;
}

// Stable empties: the card renders one of these per row, so a fresh `[]`
// fallback would allocate on every hit without candles / trendlines.
const NO_CANDLES: ChartCandle[] = [];
const NO_TRENDLINES: Trendline[] = [];

// ----- Content-stable chart inputs ----------------------------------------
// A results poll re-sends every row as a fresh DTO: JSON parsing makes new
// candle/trendline arrays even when not a price moved. ECharts cannot see
// that: a rebuilt option drops and re-creates the whole chart model. Compare
// by content and keep the previous reference when nothing changed, so the
// option memo downstream hits instead of repainting.

function sameCandle(a: ChartCandle, b: ChartCandle): boolean {
  return (
    a === b ||
    (a.t === b.t &&
      a.o === b.o &&
      a.h === b.h &&
      a.l === b.l &&
      a.c === b.c &&
      a.v === b.v &&
      a.is_partial === b.is_partial)
  );
}

function sameCandles(a: readonly ChartCandle[], b: readonly ChartCandle[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!sameCandle(a[i]!, b[i]!)) return false;
  }
  return true;
}

function sameTrendlines(a: readonly Trendline[], b: readonly Trendline[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const lineA = a[i]!;
    const lineB = b[i]!;
    if (lineA === lineB) continue;
    if (lineA.length !== lineB.length) return false;
    for (let j = 0; j < lineA.length; j += 1) {
      if (lineA[j]!.t !== lineB[j]!.t || lineA[j]!.price !== lineB[j]!.price) return false;
    }
  }
  return true;
}

/**
 * Fields the mini chart's compact option reads from a hit: the pattern
 * builder (symbol, pattern name/id, instance start) and the no-candles
 * fallback sketch (direction, start/end price). Everything else on the DTO
 * (confidence, status, last price, pivots…) paints card text or belongs to
 * the full chart, not this compact one.
 */
function sameChartHit(a: PatternHitDTO, b: PatternHitDTO): boolean {
  return (
    a === b ||
    (a.symbol === b.symbol &&
      a.pattern_id === b.pattern_id &&
      a.pattern_name === b.pattern_name &&
      a.start_date === b.start_date &&
      a.direction === b.direction &&
      a.start_price === b.start_price &&
      a.end_price === b.end_price &&
      a.breakout_level === b.breakout_level &&
      a.target === b.target &&
      a.stop === b.stop)
  );
}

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

// ----- Moving averages over the real mini candles --------------------------

export type MovingAveragePeriod = 20 | 50 | 200;

export const MOVING_AVERAGE_PERIODS: readonly MovingAveragePeriod[] = [20, 50, 200];

export interface MovingAveragePoint {
  /** Candle index in the full series, so warm-up bars are unambiguous. */
  index: number;
  value: number;
}

export interface MovingAverageSeries {
  period: MovingAveragePeriod;
  /** Starts at `period - 1`: the warm-up bars are omitted, not null-filled. */
  points: MovingAveragePoint[];
}

/**
 * Simple rolling mean over candle closes for MA20/MA50/MA200. Warm-up bars
 * (fewer than `period` closes seen) are omitted entirely. The running sum keeps
 * this O(n) per period even for a 5000-bar lookback.
 */
export function computeMovingAverages(
  candles: ReadonlyArray<Pick<ChartCandle, "c">>,
): MovingAverageSeries[] {
  return MOVING_AVERAGE_PERIODS.map((period) => {
    const points: MovingAveragePoint[] = [];
    let sum = 0;
    for (let i = 0; i < candles.length; i += 1) {
      sum += candles[i].c;
      if (i >= period) sum -= candles[i - period].c;
      if (i >= period - 1) points.push({ index: i, value: sum / period });
    }
    return { period, points };
  });
}

/**
 * Three-step distinction inside the blue/white chart family: MA20 solid
 * primary blue, MA50 dashed steel, MA200 dotted pale label ink.
 */
export const MOVING_AVERAGE_STYLE: Record<
  MovingAveragePeriod,
  { color: string; dash?: string }
> = {
  20: { color: CHART_PRIMARY },
  50: { color: CHART_SECONDARY, dash: "5 2" },
  200: { color: `var(${tokenVar("text-muted")})`, dash: "1 2" },
};

// ----- Animated candle geometry -------------------------------------------

const MINI_CHART_VIEW_WIDTH = 300;
const MINI_CHART_PADDING = 2;
const MINI_CHART_LEGEND_HEIGHT = 16;
/** Cap the drawn window: a 5000-bar lookback still paints one readable spark. */
const MINI_CHART_MAX_CANDLES = 60;
const MINI_CHART_MIN_BODY = 1;

// Same ink pair as the ECharts candlestick so the animated layer matches it.
const CANDLE_UP = MARKER_BORDER;
const CANDLE_DOWN = SCALE_BLUE[6];

export interface MiniCandleShape {
  index: number;
  up: boolean;
  bodyX: number;
  bodyY: number;
  bodyWidth: number;
  bodyHeight: number;
  wickX: number;
  wickTop: number;
  wickBottom: number;
}

export interface MiniAverageLine {
  period: MovingAveragePeriod;
  d: string;
  color: string;
  dash?: string;
  points: number;
}

export interface MiniCandleGeometry {
  width: number;
  height: number;
  candles: MiniCandleShape[];
  averages: MiniAverageLine[];
}

/**
 * Normalised SVG geometry for the animated mini chart. The price scale covers
 * both candle wicks and every visible MA value, and the MA paths use the full
 * history (only the drawn window is sliced), so MA200 can appear in a 60-bar
 * window once 200 bars exist.
 */
export function buildMiniCandleGeometry(
  candles: ChartCandle[],
  averages: MovingAverageSeries[],
): MiniCandleGeometry | null {
  if (candles.length === 0) return null;
  const startIndex = Math.max(0, candles.length - MINI_CHART_MAX_CANDLES);
  const window = candles.slice(startIndex);

  const prices: number[] = [];
  for (const candle of window) {
    if (Number.isFinite(candle.h)) prices.push(candle.h);
    if (Number.isFinite(candle.l)) prices.push(candle.l);
  }
  for (const average of averages) {
    for (const point of average.points) {
      if (point.index >= startIndex && Number.isFinite(point.value)) prices.push(point.value);
    }
  }

  let min = prices.length > 0 ? Math.min(...prices) : 0;
  let max = prices.length > 0 ? Math.max(...prices) : 1;
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    min = 0;
    max = 1;
  }
  if (max === min) max = min + 1;

  const plotTop = MINI_CHART_LEGEND_HEIGHT + MINI_CHART_PADDING;
  const plotBottom = MINI_CHART_HEIGHT - MINI_CHART_PADDING;
  const plotHeight = Math.max(1, plotBottom - plotTop);
  const step = (MINI_CHART_VIEW_WIDTH - MINI_CHART_PADDING * 2) / window.length;
  const xFor = (index: number) =>
    MINI_CHART_PADDING + (index - startIndex + 0.5) * step;
  const yFor = (price: number) =>
    plotTop + (1 - (price - min) / (max - min)) * plotHeight;
  const bodyWidth = Math.max(1, Math.min(5, step * 0.55));

  const shapes: MiniCandleShape[] = window.map((candle, offset) => {
    const index = startIndex + offset;
    const center = xFor(index);
    const openY = yFor(candle.o);
    const closeY = yFor(candle.c);
    return {
      index,
      up: candle.c >= candle.o,
      bodyX: center - bodyWidth / 2,
      bodyY: Math.min(openY, closeY),
      bodyWidth,
      bodyHeight: Math.max(MINI_CHART_MIN_BODY, Math.abs(openY - closeY)),
      wickX: center,
      wickTop: yFor(candle.h),
      wickBottom: yFor(candle.l),
    };
  });

  const lines: MiniAverageLine[] = [];
  for (const average of averages) {
    const points = average.points.filter((point) => point.index >= startIndex);
    if (points.length < 2) continue;
    const d = points
      .map((point, i) => {
        const command = i === 0 ? "M" : "L";
        return `${command}${xFor(point.index).toFixed(2)} ${yFor(point.value).toFixed(2)}`;
      })
      .join(" ");
    const style = MOVING_AVERAGE_STYLE[average.period];
    lines.push({
      period: average.period,
      d,
      color: style.color,
      dash: style.dash,
      points: points.length,
    });
  }

  return {
    width: MINI_CHART_VIEW_WIDTH,
    height: MINI_CHART_HEIGHT,
    candles: shapes,
    averages: lines,
  };
}

// ----- Anime.js entrance ---------------------------------------------------

interface MiniAnimation {
  cancel?: () => void;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * One-shot entrance: candle bodies rise with a stagger, wicks fade in, and the
 * MA paths draw via strokeDashoffset. No loop, and the returned handles let the
 * component cancel every tween on unmount/selection change.
 */
function animateMiniChart(svg: SVGSVGElement): MiniAnimation[] {
  const animations: MiniAnimation[] = [];

  const bodies = Array.from(svg.querySelectorAll<SVGRectElement>("[data-candle-body]"));
  if (bodies.length > 0) {
    animations.push(
      animate(bodies, {
        scaleY: [0, 1],
        opacity: [0.35, 1],
        duration: 420,
        delay: stagger(6),
        ease: "outCubic",
        loop: false,
      }),
    );
  }

  const wicks = Array.from(svg.querySelectorAll<SVGLineElement>("[data-candle-wick]"));
  if (wicks.length > 0) {
    animations.push(
      animate(wicks, {
        opacity: [0, 1],
        duration: 260,
        delay: stagger(6),
        ease: "outQuad",
        loop: false,
      }),
    );
  }

  const paths = Array.from(svg.querySelectorAll<SVGPathElement>("[data-ma-line]"));
  if (paths.length > 0) {
    for (const path of paths) {
      const length =
        typeof path.getTotalLength === "function" ? path.getTotalLength() : 240;
      path.style.strokeDasharray = String(length);
      path.style.strokeDashoffset = String(length);
    }
    animations.push(
      animate(paths, {
        strokeDashoffset: 0,
        duration: 640,
        delay: stagger(90),
        ease: "inOutSine",
        loop: false,
        onComplete: () => {
          for (const path of paths) {
            // Drop the draw-in override so each line falls back to its
            // solid/dashed/dotted style attribute.
            path.style.strokeDasharray = "";
            path.style.strokeDashoffset = "";
          }
        },
      }),
    );
  }

  return animations;
}

// ----- Component -----------------------------------------------------------

export function PatternMiniChart(props: PatternMiniChartProps) {
  let chartEl: HTMLDivElement | undefined;
  let svgEl: SVGSVGElement | undefined;
  let chart: ECharts.ECharts | undefined;
  let observer: IntersectionObserver | undefined;
  let disposed = false;
  // `loadEchartsMini()` is async: without a token a slow first call could land
  // after a newer one and overwrite it with a stale option.
  let applyToken = 0;
  // Last option actually handed to ECharts: an equal wrapper is not repainted.
  let lastAppliedOption: Record<string, unknown> | undefined;
  // The results grid mounts far more cards than are on screen at once; defer
  // ECharts work until a card is near the viewport.
  const [visible, setVisible] = createSignal(false);
  let lastWidth = 0;
  let lastHeight = 0;

  // Per-row work stays lazy and is keyed on the hit's data references, so a
  // re-render that carries an equal hit does no filtering or option building.
  // A poll's fresh-but-equal arrays are folded back to the previous references
  // first (see sameCandles/sameTrendlines), otherwise every poll would look
  // like a data change and repaint every card.
  let lastCandles: ChartCandle[] = NO_CANDLES;
  const candles = createMemo(() => {
    const next = props.hit.candles ?? NO_CANDLES;
    if (sameCandles(lastCandles, next)) return lastCandles;
    lastCandles = next;
    return next;
  });
  let lastTrendlines: Trendline[] = NO_TRENDLINES;
  const trendlines = createMemo(() => {
    const next = (props.hit.trendlines ?? NO_TRENDLINES).filter((line) => line.length > 0);
    if (sameTrendlines(lastTrendlines, next)) return lastTrendlines;
    lastTrendlines = next;
    return next;
  });
  // Same treatment for the hit fields the option reads: a confidence/status
  // update keeps the previous hit identity, so the option memo can hit.
  let lastChartHit: PatternHitDTO | undefined;
  const chartHit = createMemo(() => {
    const next = props.hit;
    if (lastChartHit && sameChartHit(lastChartHit, next)) return lastChartHit;
    lastChartHit = next;
    return next;
  });

  // The animated layer only exists for the selected card and only when there
  // are real candles: no candles means no invented candle/MA chart, no anime.
  const animatedMiniChart = createMemo(
    () => props.animate === true && candles().length > 0,
  );
  const movingAverages = createMemo(() =>
    animatedMiniChart() ? computeMovingAverages(candles()) : [],
  );
  const miniGeometry = createMemo(() =>
    animatedMiniChart() ? buildMiniCandleGeometry(candles(), movingAverages()) : null,
  );

  let miniAnimations: MiniAnimation[] = [];
  let animatedFor: string | undefined;

  function cancelMiniAnimations() {
    for (const animation of miniAnimations) animation.cancel?.();
    miniAnimations = [];
  }

  // Accessible name/description for the chart canvas (role="img"): the label
  // identifies the instrument, timeframe, pattern and window, while the
  // sr-only summary carries the values a sighted user reads off the chart.
  const rangeText = createMemo(() => {
    const start = props.hit.start_date;
    const end = props.hit.end_date;
    if (start && end) return `${formatIstDateStamp(start)} to ${formatIstDateStamp(end)}`;
    if (start) return `from ${formatIstDateStamp(start)}`;
    if (end) return `to ${formatIstDateStamp(end)}`;
    return "range unavailable";
  });
  const chartLabel = createMemo(
    () =>
      `${props.hit.symbol} ${props.hit.timeframe} ${props.hit.pattern_name} chart, ${rangeText()}`,
  );
  const chartSummary = createMemo(() => {
    const hit = props.hit;
    const parts = [
      `${hit.pattern_name} on ${hit.symbol}, ${hit.timeframe}, ${rangeText()}`,
      `${hit.direction}, ${hit.status}`,
    ];
    if (hit.start_price != null && hit.end_price != null) {
      parts.push(
        `price ${formatChartPrice(hit.start_price)} to ${formatChartPrice(hit.end_price)}`,
      );
    }
    const levels = [
      hit.breakout_level != null ? `breakout ${formatChartPrice(hit.breakout_level)}` : null,
      hit.target != null ? `target ${formatChartPrice(hit.target)}` : null,
      hit.stop != null ? `stop ${formatChartPrice(hit.stop)}` : null,
    ].filter((level): level is string => level !== null);
    if (levels.length > 0) parts.push(levels.join(", "));
    if (hit.confidence != null) parts.push(`confidence ${formatConfidence(hit.confidence)}`);
    const candleCount = candles().length;
    if (candleCount > 0) parts.push(`${candleCount} candles`);
    return `${parts.join(". ")}.`;
  });
  // ECharts' own aria module reads this and writes role/aria-label onto the
  // chart container; keeping the description here means the canvas and the
  // surrounding summary always name the same data. Memoised so an unrelated
  // hit field update does not hand the option a fresh aria object (which
  // ECharts would treat as a structural change).
  const ariaOption = createMemo(() => ({
    aria: { enabled: true, label: { description: chartLabel() } },
  }));

  // Option construction is pure and memoised on the data that shapes it: the
  // hit (which carries the timeframe) and its boundary trendlines. The
  // visibility guard is first so an off-screen card never builds an option at
  // all, and the memo means unrelated parent activity never rebuilds arrays.
  // The animated candle/MA layer is an overlay, never a replacement: the
  // ECharts pattern (candles, boundaries, guides, pivots) stays painted
  // underneath it, so selecting a card can never lose the pattern view.
  const chartOption = createMemo<Record<string, unknown> | undefined>(() => {
    if (!visible()) return undefined;
    const hit = chartHit();
    const candleWindow = candles();
    const lines = trendlines();

    if (candleWindow.length > 0) {
      return {
        ...(buildPatternChartOption({
          candles: candleWindow,
          trendlines: lines,
          hit,
          compact: true,
        }) as Record<string, unknown>),
        ...ariaOption(),
      };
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
      ...ariaOption(),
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
    if (next === lastAppliedOption) return;
    const token = ++applyToken;
    let lib: any;
    try {
      lib = await loadEchartsMini();
    } catch {
      // Lazy chunk failed: keep the reserved card space and the sr-only
      // summary, and never surface an unhandled rejection from a card.
      return;
    }
    if (disposed || !chartEl || !lib || !visible() || token !== applyToken) return;
    if (!chart) {
      chart = lib.init(chartEl, null) as ECharts.ECharts;
      lastWidth = chartEl.clientWidth;
      lastHeight = chartEl.clientHeight;
    }
    chart.setOption(next, true);
    lastAppliedOption = next;
    // The shared ResizeObserver owns size changes; reading clientWidth here
    // would force a layout per card per update. Keep the read only as the
    // fallback when no observer exists.
    if (typeof ResizeObserver === "undefined") resizeChartIfNeeded();
  }

  createEffect(() => {
    const option = chartOption();
    if (option) void applyOption(option);
  });

  createEffect(() => {
    const geometry = miniGeometry();
    if (!geometry || !svgEl) {
      cancelMiniAnimations();
      animatedFor = undefined;
      return;
    }
    const key = `${props.hit.symbol}|${props.hit.pattern_id}|${props.hit.start_date}|${props.hit.end_date}`;
    if (animatedFor === key) return;
    animatedFor = key;
    cancelMiniAnimations();
    // Reduced motion: the SVG is already in its final state (no dash offset,
    // no hidden candle bodies), so skip Anime.js entirely.
    if (prefersReducedMotion()) return;
    miniAnimations = animateMiniChart(svgEl);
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
    cancelMiniAnimations();
    observer?.disconnect();
    observer = undefined;
    chart?.dispose();
    chart = undefined;
  });

  return (
    <div class="relative min-h-24 w-full flex-1">
      <div
        ref={(el) => (chartEl = el)}
        data-testid={`patterns-mini-chart-${props.hit.symbol}-${props.hit.pattern_id}`}
        class="h-full min-h-24 w-full"
        role="img"
        aria-label={chartLabel()}
      />
      <span
        class="sr-only"
        data-testid={`patterns-mini-chart-summary-${props.hit.symbol}-${props.hit.pattern_id}`}
      >
        {chartSummary()}
      </span>
      <Show when={miniGeometry()}>
        {(geometry) => (
          <svg
            ref={(el) => (svgEl = el)}
            data-testid={`patterns-mini-chart-ma-${props.hit.symbol}-${props.hit.pattern_id}`}
            class="pointer-events-none absolute inset-0 h-full w-full overflow-hidden"
            viewBox={`0 0 ${geometry().width} ${geometry().height}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <For each={geometry().candles}>
              {(candle) => (
                <g>
                  <line
                    data-candle-wick
                    x1={candle.wickX}
                    x2={candle.wickX}
                    y1={candle.wickTop}
                    y2={candle.wickBottom}
                    stroke={candle.up ? CANDLE_UP : CANDLE_DOWN}
                    stroke-width={0.75}
                    vector-effect="non-scaling-stroke"
                  />
                  <rect
                    data-candle-body
                    x={candle.bodyX}
                    y={candle.bodyY}
                    width={candle.bodyWidth}
                    height={candle.bodyHeight}
                    fill={candle.up ? CANDLE_UP : CANDLE_DOWN}
                    style={{
                      "transform-box": "fill-box",
                      "transform-origin": "center bottom",
                    }}
                  />
                </g>
              )}
            </For>
            <For each={geometry().averages}>
              {(line) => (
                <path
                  data-ma-line
                  data-ma-period={line.period}
                  data-testid={`patterns-ma-${line.period}-${props.hit.symbol}-${props.hit.pattern_id}`}
                  d={line.d}
                  fill="none"
                  stroke={line.color}
                  stroke-width={1.25}
                  stroke-linejoin="round"
                  stroke-linecap="round"
                  stroke-dasharray={line.dash}
                  vector-effect="non-scaling-stroke"
                />
              )}
            </For>
          </svg>
        )}
      </Show>
      {/* Legend as HTML, not SVG text: the SVG fills the slot with
          preserveAspectRatio="none" (300x88 viewBox over the 144px slot), so
          SVG text was stretched ~1.64x vertically - a ~20px legend on a card
          whose whole type scale floors at 12px. */}
      <Show when={miniGeometry()}>
        {(geometry) => (
          <div
            data-testid={`patterns-ma-legend-${props.hit.symbol}-${props.hit.pattern_id}`}
            aria-hidden="true"
            className="pointer-events-none absolute left-1.5 top-0.5 flex items-center gap-4 text-ui-micro leading-none"
            style={{ color: `var(${tokenVar("text")})` }}
          >
            <For each={geometry().averages}>
              {(line) => (
                <span className="inline-flex items-center gap-1">
                  <svg width="10" height="4" viewBox="0 0 10 4" aria-hidden="true">
                    <line
                      x1="0"
                      y1="2"
                      x2="10"
                      y2="2"
                      stroke={line.color}
                      stroke-width="1.5"
                      stroke-dasharray={line.dash}
                    />
                  </svg>
                  {`MA${line.period}`}
                </span>
              )}
            </For>
          </div>
        )}
      </Show>
    </div>
  );
}

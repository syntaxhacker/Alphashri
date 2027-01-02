import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  Show,
} from "solid-js";
import {
  CandlestickSeries,
  createChart,
  LineSeries,
  LineStyle,
  TickMarkType,
  type IChartApi,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import * as palette from "@/ui/palette";
import { formatISTCrosshair, formatISTTick } from "@/utils/istChartTime";
import { toEpochSeconds } from "@/utils/chart/time";

interface ShapeGeometry {
  l: number;
  b1: number;
  p: number;
  b2: number;
  r: number;
  l_y: number;
  b1_y: number;
  p_y: number;
  b2_y: number;
  r_y: number;
}

interface Candle {
  t: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

interface ShapePoint {
  key: string;
  time: UTCTimestamp;
  value: number;
  timestamp: string;
}

export interface AdminPatternChartProps {
  candles: Candle[];
  shape?: ShapeGeometry | null;
  levels?: Array<{ label: string; value: number; color?: string }>;
  symbol: string;
  tf: string;
  kind?: string;
  setupLabel?: string;
  decisionTs?: string;
  /** Only an explicit effective cutoff may remove returned context. */
  until?: string;
  onTextAlternativeToggle?: () => void;
}

const LEVEL_GUTTER_WIDTH = 176;
const LEVEL_ROW_HEIGHT = 20;
const LEVEL_DOT_SIZE = 8;
const TIME_AXIS_HEIGHT = 28;
const MIN_MAIN_PLOT_HEIGHT = 180;
const MIN_PLOT_ROW_HEIGHT = MIN_MAIN_PLOT_HEIGHT + TIME_AXIS_HEIGHT;
const CHART_HEADER_HEIGHT = 50;
const MIN_CHART_ROOT_HEIGHT = 280;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

export function adminPlotMetrics(levelCount: number) {
  const plotRowMinHeight = Math.max(
    MIN_PLOT_ROW_HEIGHT,
    Math.max(0, levelCount) * LEVEL_ROW_HEIGHT + TIME_AXIS_HEIGHT,
  );
  return {
    rootMinHeight: Math.max(MIN_CHART_ROOT_HEIGHT, plotRowMinHeight + CHART_HEADER_HEIGHT),
    plotRowMinHeight,
    mainPlotMinHeight: plotRowMinHeight - TIME_AXIS_HEIGHT,
  };
}

export function adminDataRange(count: number, width: number) {
  if (count <= 0) return null;
  const safeWidth = Math.max(1, width);
  return {
    from: 0,
    to: count - 1,
    barSpacing: safeWidth / count,
    maxBarSpacing: safeWidth,
    rightOffset: 0,
    fixLeftEdge: true,
    fixRightEdge: true,
  };
}

function applyAdminDataRange(chart: IChartApi, count: number, width: number) {
  const range = adminDataRange(count, width);
  if (!range) return;
  const timeScale = chart.timeScale();
  timeScale.applyOptions({
    barSpacing: range.barSpacing,
    maxBarSpacing: range.maxBarSpacing,
    rightOffset: range.rightOffset,
    minBarSpacing: 2,
    fixLeftEdge: range.fixLeftEdge,
    fixRightEdge: range.fixRightEdge,
  });
  timeScale.setVisibleLogicalRange({ from: range.from, to: range.to });
}

export function formatAdminIstDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const epoch = toEpochSeconds(value);
  if (!Number.isFinite(epoch)) return "—";
  const day = formatISTTick(epoch, "day");
  const month = formatISTTick(epoch, "month");
  const year = formatISTTick(epoch, "year");
  const time = formatISTTick(epoch, "timeSeconds");
  return `${day} ${month} ${year}, ${time} IST`;
}

/** Canonicalize naive admin cutoffs as UTC without rewriting explicit offsets. */
export function canonicalAdminCutoff(value: string | null | undefined): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) return text;
  const epoch = toEpochSeconds(text, "UTC");
  if (!Number.isFinite(epoch)) return text;
  return new Date(epoch * 1000).toISOString().replace(/\.000Z$/, "Z");
}

/** Lightweight Charts recommends labels of at most eight characters. */
function formatAdminAxisTick(epochSeconds: number, tickMarkType: TickMarkType): string {
  if (!Number.isFinite(epochSeconds)) return "";
  switch (tickMarkType) {
    case TickMarkType.Year:
      return formatISTTick(epochSeconds, "year");
    case TickMarkType.Month:
      return `${formatISTTick(epochSeconds, "month")} ${formatISTTick(epochSeconds, "year")}`;
    case TickMarkType.DayOfMonth:
      return `${formatISTTick(epochSeconds, "day")} ${formatISTTick(epochSeconds, "month")}`;
    case TickMarkType.Time:
    case TickMarkType.TimeWithSeconds:
      return formatISTTick(epochSeconds, "time");
    default:
      return "";
  }
}

function levelColor(token?: string): string {
  const fallback = palette.alpha(palette.SCALE_BLUE[5]!, 1);
  if (!token) return fallback;
  const indexed = /^([A-Z0-9_]+)\[(\d+)\]$/.exec(token);
  const key = indexed ? indexed[1]! : token;
  const value = (palette as Record<string, unknown>)[key];
  if (typeof value === "string") return palette.alpha(value, 1);
  if (indexed && Array.isArray(value)) {
    const stop = value[Number(indexed[2])];
    if (typeof stop === "string") return palette.alpha(stop, 1);
  }
  return fallback;
}

const FULL_SIZE_TARGET_LABELS = new Set(["TGT 1R", "TGT 1R (1:2)"]);

function isFullSizeMarker(label: string): boolean {
  const normalized = label.trim().toUpperCase().replace(/\s+/g, " ");
  if (/(?:0?\.5+|1\.5+)\s*R\b/.test(normalized)) return false;
  return !/(?:TGT|TARGET)\b/.test(normalized) || FULL_SIZE_TARGET_LABELS.has(normalized);
}

function shapeEntries(shape: ShapeGeometry) {
  return shape.l === shape.b1
    ? [
        { key: "B1", index: shape.b1, value: shape.b1_y },
        { key: "P", index: shape.p, value: shape.p_y },
        { key: "B2", index: shape.b2, value: shape.b2_y },
        { key: "R", index: shape.r, value: shape.r_y },
      ]
    : [
        { key: "L", index: shape.l, value: shape.l_y },
        { key: "B1", index: shape.b1, value: shape.b1_y },
        { key: "P", index: shape.p, value: shape.p_y },
        { key: "B2", index: shape.b2, value: shape.b2_y },
        { key: "R", index: shape.r, value: shape.r_y },
      ];
}

export function AdminPatternChart(props: AdminPatternChartProps) {
  // oxlint-disable-next-line no-unassigned-vars -- SolidJS `ref` assigns this during mount
  let container!: HTMLDivElement;
  const descriptionId = `admin-pattern-chart-${createUniqueId()}`;
  const [ready, setReady] = createSignal(false);
  const [chartError, setChartError] = createSignal<string | null>(null);
  const [size, setSize] = createSignal({ width: 0, height: 0 });
  let chart: IChartApi | null = null;
  let candleSeries: ISeriesApi<"Candlestick"> | null = null;

  const chartName = () =>
    `${props.symbol.toUpperCase()} ${props.tf}${props.kind ? ` ${props.kind}` : ""} pattern candlestick chart`;

  const causalCutoff = createMemo(() => canonicalAdminCutoff(props.until));
  const causalUntil = createMemo(() => {
    const cutoff = causalCutoff();
    return cutoff ? toEpochSeconds(cutoff) : Number.POSITIVE_INFINITY;
  });
  const chartDecisionTs = createMemo(() => {
    if (props.decisionTs) return props.decisionTs;
    const shape = props.shape;
    return shape && shape.r >= 0 ? props.candles[shape.r]?.t : undefined;
  });
  const chartDecisionEpoch = createMemo(() => {
    const decision = chartDecisionTs();
    return decision ? toEpochSeconds(decision) : Number.NaN;
  });
  const postCutoffDecision = createMemo(() => {
    const until = causalUntil();
    const decision = chartDecisionEpoch();
    return Number.isFinite(until) && Number.isFinite(decision) && decision > until;
  });
  const showDecisionContext = createMemo(() => {
    if (!causalCutoff() || !chartDecisionTs() || postCutoffDecision()) return false;
    const until = causalUntil();
    const decision = chartDecisionEpoch();
    return Number.isFinite(until) && Number.isFinite(decision) && decision !== until;
  });

  const causalCandles = createMemo(() => {
    const until = causalUntil();
    return props.candles.filter((candle) => {
      const time = toEpochSeconds(candle.t);
      return Number.isFinite(time) && time <= until;
    });
  });

  const visibleLevels = createMemo(() => {
    if (postCutoffDecision()) return [];
    return (props.levels ?? []).filter((level) =>
      isFullSizeMarker(level.label) && Number.isFinite(level.value),
    );
  });

  const plotMetrics = createMemo(() => adminPlotMetrics(visibleLevels().length));

  const shapePoints = createMemo(() => {
    const shape = props.shape;
    if (!shape || postCutoffDecision()) return [];
    const until = causalUntil();
    const points = shapeEntries(shape).flatMap((entry): ShapePoint[] => {
      const candle = props.candles[entry.index];
      if (!candle) return [];
      const epoch = toEpochSeconds(candle.t);
      if (!Number.isFinite(epoch) || !Number.isFinite(entry.value) || epoch > until) return [];
      return [{
        key: entry.key,
        time: epoch as UTCTimestamp,
        value: entry.value,
        timestamp: candle.t,
      }];
    });
    const unique = new Map<number, ShapePoint>();
    for (const point of points) unique.set(point.time, point);
    return [...unique.values()].sort((a, b) => a.time - b.time);
  });

  const levelRows = createMemo(() => {
    ready();
    const height = size().height;
    if (!candleSeries) return [];
    const series = candleSeries;
    const maxTop = Math.max(0, height - LEVEL_ROW_HEIGHT);
    const placed = visibleLevels()
      .map((level) => ({ ...level, y: series.priceToCoordinate(level.value) }))
      .filter((level) => typeof level.y === "number" && Number.isFinite(level.y))
      .sort((a, b) => b.value - a.value);

    let previousTop = -LEVEL_ROW_HEIGHT;
    const rows = placed.map((level) => {
      const exactY = Number(level.y);
      const idealTop = clamp(exactY - LEVEL_ROW_HEIGHT / 2, 0, maxTop);
      const top = clamp(Math.max(idealTop, previousTop + LEVEL_ROW_HEIGHT), 0, maxTop);
      previousTop = top;
      return {
        ...level,
        dotTop: clamp(exactY - LEVEL_DOT_SIZE / 2, 0, Math.max(0, height - LEVEL_DOT_SIZE)),
        labelTop: top,
        dotColor: levelColor(level.color),
      };
    });
    for (let i = rows.length - 2; i >= 0; i--) {
      rows[i]!.labelTop = clamp(
        Math.min(rows[i]!.labelTop, rows[i + 1]!.labelTop - LEVEL_ROW_HEIGHT),
        0,
        maxTop,
      );
    }
    return rows;
  });

  const handleChartKeyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const activeChart = chart;
    if (!activeChart) return;
    const timeScale = activeChart.timeScale();
    const range = timeScale.getVisibleLogicalRange();
    if (!range) return;
    const count = causalCandles().length;
    const span = range.to - range.from;
    if (count <= 0 || !Number.isFinite(span) || span < 0) return;
    event.preventDefault();
    // A fully visible data set cannot pan into empty space. For a zoomed range,
    // preserve its width and clamp both ends to the returned candle indices.
    if (span >= count - 1) return;
    const delta = event.key === "ArrowLeft" ? -1 : 1;
    const maxFrom = Math.max(0, count - 1 - span);
    const nextFrom = clamp(range.from + delta, 0, maxFrom);
    const nextTo = nextFrom + span;
    if (nextFrom === range.from && nextTo === range.to) return;
    timeScale.setVisibleLogicalRange({ from: nextFrom, to: nextTo });
  };

  createEffect(() => {
    const candles = causalCandles();
    const points = shapePoints();
    setChartError(null);
    setReady(false);
    if (!container || !candles.length) return;

    const tickFormatter = (time: Time, tickMarkType: TickMarkType): string =>
      typeof time === "number" ? formatAdminAxisTick(time, tickMarkType) : "";

    let localChart: IChartApi;
    try {
      localChart = createChart(container, {
        autoSize: true,
        width: container.clientWidth,
        height: container.clientHeight,
        layout: {
          attributionLogo: false,
          background: { color: palette.alpha(palette.SURFACE_COLOR, 1) },
          textColor: palette.alpha(palette.TEXT_MUTED, 1),
        },
        grid: {
          vertLines: { color: palette.BORDER },
          horzLines: { color: palette.BORDER },
        },
        rightPriceScale: {
          borderColor: palette.BORDER,
          scaleMargins: { top: 0.08, bottom: 0.08 },
          entireTextOnly: true,
        },
        timeScale: {
          borderColor: palette.BORDER,
          timeVisible: true,
          secondsVisible: false,
          tickMarkFormatter: tickFormatter,
          rightOffset: 0,
          minBarSpacing: 2,
          fixLeftEdge: true,
          fixRightEdge: true,
        },
        localization: {
          locale: "en-IN",
          timeFormatter: (time: Time) => {
            if (typeof time !== "number") return "";
            const label = formatISTCrosshair(time);
            return label ? `${label} IST` : "";
          },
        },
        handleScroll: true,
        handleScale: true,
      });
    } catch (err) {
      console.warn("AdminPatternChart: could not initialize chart", err);
      setChartError("Chart could not be initialized.");
      return;
    }
    chart = localChart;
    // The named region and text alternative expose the data; duplicate canvases stay out of the a11y tree.
    container.querySelectorAll("canvas").forEach((canvas) => {
      canvas.setAttribute("aria-hidden", "true");
      canvas.setAttribute("role", "presentation");
      canvas.setAttribute("tabindex", "-1");
    });

    try {
      const series = localChart.addSeries(CandlestickSeries, {
        priceLineVisible: false,
        lastValueVisible: false,
      });
      series.setData(
        candles.map((candle) => ({
          time: toEpochSeconds(candle.t) as UTCTimestamp,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
        })),
      );
      candleSeries = series;
    } catch (err) {
      console.warn("AdminPatternChart: invalid candle data", err);
      setChartError("Candle data could not be rendered.");
    }

    try {
      if (points.length > 1) {
        const overlay = localChart.addSeries(LineSeries, {
          color: palette.WARNING,
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
        overlay.setData(points.map((point) => ({ time: point.time, value: point.value })));
      }
    } catch (err) {
      console.warn("AdminPatternChart: invalid shape overlay", err);
    }

    let observer: ResizeObserver | null = null;
    const onResize = () => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      setSize({ width, height });
      try {
        if (!observer) localChart.applyOptions({ width, height });
        applyAdminDataRange(localChart, candles.length, width);
      } catch (err) {
        console.warn("AdminPatternChart: resize failed", err);
      }
    };
    observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    if (observer) observer.observe(container);
    else window.addEventListener("resize", onResize);
    onResize();
    setReady(true);

    onCleanup(() => {
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
      localChart.remove();
      if (chart === localChart) {
        chart = null;
        candleSeries = null;
      }
    });
  });

  const firstCandle = () => causalCandles()[0];
  const lastCandle = () => causalCandles().at(-1);

  return (
    <>
    <div
      class="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-fin-surface"
      style={{ "min-height": causalCandles().length ? `${plotMetrics().rootMinHeight}px` : undefined }}
      role="region"
      aria-label={chartName()}
      aria-describedby={descriptionId}
      tabIndex={0}
      onKeyDown={handleChartKeyDown}
      data-testid="admin-params-chart"
    >
      <p id={descriptionId} class="sr-only">
        {chartName()}. Use Left and Right Arrow keys to pan. The text alternative provides OHLC direction, shape points, and price levels without relying on colour.
      </p>
      <div class="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-fin-border/40 px-2 py-1 text-xs">
        <span class="font-bold text-fin-text">{props.symbol.toUpperCase()}</span>
        <span class="text-fin-text-caption">{props.tf}</span>
        <Show when={props.kind}>
          <span class="text-fin-text-caption">• {props.kind}</span>
        </Show>
        <Show when={props.setupLabel}>
          <span class="text-fin-text-caption">{props.setupLabel}</span>
        </Show>
        <span class="ml-auto text-fin-text-caption" data-testid="admin-params-chart-decision">
          {causalCutoff() ? "Cutoff" : "Decision"}: {formatAdminIstDateTime(causalCutoff() ?? props.decisionTs)}
        </span>
      </div>
      <div
        class="flex shrink-0 flex-wrap gap-x-3 gap-y-1 border-b border-fin-border/40 px-2 py-1 text-ui-micro text-fin-text-caption"
        data-testid="admin-params-chart-context"
      >
        <Show when={showDecisionContext()}>
          <span>Shape decision: {formatAdminIstDateTime(chartDecisionTs())}</span>
        </Show>
        <span>
          Candles: {firstCandle() && lastCandle()
            ? `${formatAdminIstDateTime(firstCandle()!.t)} – ${formatAdminIstDateTime(lastCandle()!.t)}`
            : "—"} · {causalCandles().length} samples
        </span>
        <span>Axis: IST</span>
      </div>
      <Show
        when={causalCandles().length}
        fallback={
          <div class="flex flex-1 items-center justify-center text-fin-text-muted">
            No candles available for this pattern.
          </div>
        }
      >
        <Show when={chartError()}>
          <div
            role="alert"
            class="flex flex-1 items-center justify-center p-2 text-fin-text-muted"
            data-testid="admin-params-chart-error"
          >
            {chartError()}
          </div>
        </Show>
        <div
          class="flex min-h-0 w-full flex-1"
          style={{ "min-height": `${plotMetrics().plotRowMinHeight}px` }}
          classList={{ hidden: !!chartError() }}
          data-testid="admin-params-chart-plot-row"
        >
          <div ref={container} class="h-full min-w-0 flex-1" />
          <div
            class="pointer-events-none relative h-full shrink-0 overflow-hidden border-l border-fin-border/40 bg-fin-surface"
            style={{ width: `${LEVEL_GUTTER_WIDTH}px` }}
          >
            <For each={levelRows()}>
              {(level) => (
                <>
                  <div
                    class="absolute right-1 h-2 w-2 rounded-full"
                    style={{
                      top: `${level.dotTop}px`,
                      "background-color": level.dotColor,
                    }}
                  />
                  <div
                    class="absolute right-4 flex items-center rounded-fin bg-fin-surface px-1 text-fin-text-caption"
                    style={{ top: `${level.labelTop}px` }}
                  >
                    <span>
                      {level.label} {level.value.toFixed(2)}
                    </span>
                  </div>
                </>
              )}
            </For>
          </div>
        </div>
      </Show>
    </div>
      <details
        class="shrink-0 border-t border-fin-border/40 px-2 py-1 text-ui-micro"
        data-testid="admin-params-chart-text-alternative"
        onToggle={() => props.onTextAlternativeToggle?.()}
      >
        <summary class="cursor-pointer text-fin-text-caption">Text OHLC / shape / levels</summary>
        <div
          class="max-h-40 overflow-y-auto overscroll-contain"
          role="region"
          aria-label="Chart text data"
          tabIndex={0}
        >
          <Show when={causalCandles().length > 0} fallback={<p>No candle data.</p>}>
            <table class="w-full text-left">
              <caption class="text-left">OHLC direction (IST)</caption>
              <thead>
                <tr>
                  <th>Time (IST)</th>
                  <th>Direction</th>
                  <th class="text-right">O</th>
                  <th class="text-right">H</th>
                  <th class="text-right">L</th>
                  <th class="text-right">C</th>
                </tr>
              </thead>
              <tbody>
                <For each={causalCandles()}>
                  {(candle) => (
                    <tr>
                      <td>{formatAdminIstDateTime(candle.t)}</td>
                      <td>{candle.close >= candle.open ? "up" : "down"}</td>
                      <td class="text-right">{candle.open.toFixed(2)}</td>
                      <td class="text-right">{candle.high.toFixed(2)}</td>
                      <td class="text-right">{candle.low.toFixed(2)}</td>
                      <td class="text-right">{candle.close.toFixed(2)}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </Show>
          <Show when={shapePoints().length > 0}>
            <p class="mt-1 font-semibold">Shape</p>
            <ul>
              <For each={shapePoints()}>
                {(point) => (
                  <li>{point.key}: {formatAdminIstDateTime(point.timestamp)} = {point.value.toFixed(2)}</li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={visibleLevels().length > 0}>
            <p class="mt-1 font-semibold">Levels</p>
            <ul>
              <For each={visibleLevels()}>
                {(level) => <li>{level.label} = {level.value.toFixed(2)}</li>}
              </For>
            </ul>
          </Show>
        </div>
      </details>
    </>
  );
}

import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from "solid-js";
import {
  CandlestickSeries,
  createChart,
  LineSeries,
  LineStyle,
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

export interface AdminPatternChartProps {
  candles: Array<{ t: string; open: number; high: number; low: number; close: number }>;
  shape?: ShapeGeometry | null;
  levels?: Array<{ label: string; value: number; color?: string }>;
  symbol: string;
  tf: string;
  kind?: string;
  setupLabel?: string;
  decisionTs?: string;
}

const LEVEL_GUTTER_WIDTH = 176;
const LEVEL_ROW_HEIGHT = 18;
const LEVEL_DOT_SIZE = 8;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function istDayKey(epochSeconds: number): string {
  return `${formatISTTick(epochSeconds, "year")}-${formatISTTick(epochSeconds, "month")}-${formatISTTick(epochSeconds, "day")}`;
}

/** One IST granularity per axis: time-only within a day, day+time across days. */
function formatAdminAxisTick(
  epochSeconds: number,
  rangeFrom: number,
  rangeTo: number,
): string {
  if (!Number.isFinite(epochSeconds)) return "";
  const time = formatISTTick(epochSeconds, "time");
  if (!time) return "";
  if (istDayKey(rangeFrom) === istDayKey(rangeTo)) return `${time} IST`;
  const day = `${formatISTTick(epochSeconds, "day")} ${formatISTTick(epochSeconds, "month")}`;
  const year = formatISTTick(rangeFrom, "year") !== formatISTTick(rangeTo, "year")
    ? ` ${formatISTTick(epochSeconds, "year")}`
    : "";
  return `${day}${year} ${time} IST`;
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

export function AdminPatternChart(props: AdminPatternChartProps) {
  // oxlint-disable-next-line no-unassigned-vars -- SolidJS `ref` assigns this during mount
  let container!: HTMLDivElement;
  const [ready, setReady] = createSignal(false);
  const [size, setSize] = createSignal({ width: 640, height: 316 });
  let chart: IChartApi | null = null;
  let candleSeries: ISeriesApi<"Candlestick"> | null = null;

  const decisionTime = createMemo(() =>
    props.decisionTs
      ? formatISTTick(toEpochSeconds(props.decisionTs), "timeSeconds")
      : "—",
  );

  const levelRows = createMemo(() => {
    ready();
    const height = size().height;
    if (!candleSeries) return [];
    const series = candleSeries;
    const maxTop = Math.max(0, height - LEVEL_ROW_HEIGHT);
    const placed = (props.levels ?? [])
      .filter((lvl) => Number.isFinite(lvl.value))
      .map((lvl) => ({ ...lvl, y: series.priceToCoordinate(lvl.value) }))
      .filter((lvl) => typeof lvl.y === "number" && Number.isFinite(lvl.y))
      .sort((a, b) => b.value - a.value);

    let previousTop = -LEVEL_ROW_HEIGHT;
    const rows = placed.map((lvl) => {
      const exactY = Number(lvl.y);
      const idealTop = clamp(exactY - LEVEL_ROW_HEIGHT / 2, 0, maxTop);
      const top = clamp(Math.max(idealTop, previousTop + LEVEL_ROW_HEIGHT), 0, maxTop);
      previousTop = top;
      return {
        ...lvl,
        dotTop: clamp(exactY - LEVEL_DOT_SIZE / 2, 0, Math.max(0, height - LEVEL_DOT_SIZE)),
        labelTop: top,
        dotColor: levelColor(lvl.color),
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

  createEffect(() => {
    const candles = props.candles;
    const shape = props.shape;
    setReady(false);
    if (!container || !candles?.length) return;

    const barTimes = candles
      .map((c) => toEpochSeconds(c.t))
      .filter((t) => Number.isFinite(t));
    const fallbackFrom = barTimes[0] ?? 0;
    const fallbackTo = barTimes[barTimes.length - 1] ?? 0;
    let tickChart: IChartApi | null = null;
    const tickFormatter = (time: Time): string => {
      if (typeof time !== "number") return "";
      const range = tickChart?.timeScale().getVisibleRange();
      const from = typeof range?.from === "number" ? range.from : fallbackFrom;
      const to = typeof range?.to === "number" ? range.to : fallbackTo;
      return formatAdminAxisTick(time, from, to);
    };

    let localChart: IChartApi;
    try {
      localChart = createChart(container, {
        width: container.clientWidth || 640,
        height: container.clientHeight || 316,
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
        },
        localization: {
          locale: "en-IN",
          timeFormatter: (time: Time) =>
            typeof time === "number" ? formatISTCrosshair(time) : "",
        },
        handleScroll: true,
        handleScale: true,
      });
    } catch (err) {
      console.warn("AdminPatternChart: could not initialize chart", err);
      return;
    }
    chart = localChart;
    tickChart = localChart;

    try {
      const series = localChart.addSeries(CandlestickSeries, {
        priceLineVisible: false,
        lastValueVisible: false,
      });
      series.setData(
        candles.map((c) => ({
          time: toEpochSeconds(c.t) as UTCTimestamp,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        })),
      );
      candleSeries = series;
    } catch (err) {
      console.warn("AdminPatternChart: invalid candle data", err);
    }

    try {
      if (shape) {
        const compact = shape.l !== shape.b1;
        const indices = compact
          ? [shape.b1, shape.p, shape.b2, shape.r]
          : [shape.l, shape.b1, shape.p, shape.b2, shape.r];
        const prices = compact
          ? [shape.b1_y, shape.p_y, shape.b2_y, shape.r_y]
          : [shape.l_y, shape.b1_y, shape.p_y, shape.b2_y, shape.r_y];
        const points = indices
          .map((idx, i) =>
            idx >= 0 && idx < candles.length
              ? { time: toEpochSeconds(candles[idx].t) as UTCTimestamp, value: prices[i] }
              : null,
          )
          .filter((p): p is { time: UTCTimestamp; value: number } => p !== null)
          .sort((a, b) => a.time - b.time);
        if (points.length > 1) {
          const overlay = localChart.addSeries(LineSeries, {
            color: palette.WARNING,
            lineWidth: 2,
            lineStyle: LineStyle.Solid,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          });
          overlay.setData(points);
        }
      }
    } catch (err) {
      console.warn("AdminPatternChart: invalid shape overlay", err);
    }

    try {
      localChart.timeScale().fitContent();
    } catch (err) {
      console.warn("AdminPatternChart: could not fit time scale", err);
    }

    const onResize = () => {
      const width = container.clientWidth || 640;
      const height = container.clientHeight || 316;
      setSize({ width, height });
      try {
        localChart.applyOptions({ width, height });
      } catch (err) {
        console.warn("AdminPatternChart: resize failed", err);
      }
    };
    window.addEventListener("resize", onResize);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    observer?.observe(container);
    onResize();
    setReady(true);

    onCleanup(() => {
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
      localChart.remove();
      if (chart === localChart) {
        chart = null;
        candleSeries = null;
        tickChart = null;
      }
    });
  });

  return (
    <div
      class="flex flex-col min-h-0 w-full overflow-hidden bg-fin-surface rounded-fin border border-fin-border/40"
      style={{ height: "360px" }}
      data-testid="admin-params-chart"
    >
      <div class="flex items-center gap-2 px-2 py-1 border-b border-fin-border/40 text-xs">
        <span class="font-bold text-fin-text">{props.symbol.toUpperCase()}</span>
        <span class="text-fin-text-caption">{props.tf}</span>
        <Show when={props.kind}>
          <span class="text-fin-text-caption">• {props.kind}</span>
        </Show>
        <Show when={props.setupLabel}>
          <span class="text-fin-text-caption">{props.setupLabel}</span>
        </Show>
        <span class="ml-auto text-fin-text-caption">{decisionTime()} IST</span>
      </div>
      <Show
        when={props.candles?.length}
        fallback={
          <div class="flex flex-1 items-center justify-center text-fin-text-muted">
            No candles available for this pattern.
          </div>
        }
      >
        <div class="flex flex-1 min-h-0 w-full">
          <div ref={container} class="flex-1 min-w-0 h-full" />
          <div
            class="pointer-events-none relative shrink-0 h-full overflow-hidden border-l border-fin-border/40 bg-fin-surface"
            style={{ width: `${LEVEL_GUTTER_WIDTH}px` }}
          >
            <For each={levelRows()}>
              {(lvl) => (
                <>
                  <div
                    class="absolute right-1 w-2 h-2 rounded-full"
                    style={{
                      top: `${lvl.dotTop}px`,
                      "background-color": lvl.dotColor,
                    }}
                  />
                  <div
                    class="absolute right-4 flex items-center text-fin-text-caption bg-fin-surface px-1 rounded-fin"
                    style={{ top: `${lvl.labelTop}px` }}
                  >
                    <span>
                      {lvl.label} {lvl.value.toFixed(2)}
                    </span>
                  </div>
                </>
              )}
            </For>
          </div>
        </div>
      </Show>
    </div>
  );
}

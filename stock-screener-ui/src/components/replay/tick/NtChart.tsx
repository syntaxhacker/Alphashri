// NtChart — base dark lightweight-charts wrapper for tick replay.
// Owns create/dispose/resize/data. Overlays (markers, zones, RR box) compose on top
// via the imperative api or the <OverlayCanvas> + draw helpers in ./overlays.
import { createEffect, onCleanup } from "solid-js";
import {
  createChart, ColorType, CandlestickSeries, HistogramSeries,
  type IChartApi, type ISeriesApi, type Time,
} from "lightweight-charts";
import * as palette from "@/ui/palette";
import type { Bar } from "./types";

// One candle ink family across the blue/white charts: up = white, down = deep steel blue.
const CANDLE_UP = palette.MARKER_BORDER;
const CANDLE_DOWN = palette.SCALE_BLUE[6] ?? palette.NEGATIVE;

export interface NtChartApi {
  getChart: () => IChartApi | null;
  getSeries: () => ISeriesApi<"Candlestick"> | null;
}

interface NtChartProps {
  bars: Bar[];
  height?: number;
  showVolume?: boolean;
  rightOffset?: number;
  testid?: string;
  /** Imperative handle invoked with the live chart api once the chart exists. */
  ref?: (api: NtChartApi) => void;
}

export default function NtChart(props: NtChartProps) {
  let containerRef: HTMLDivElement | undefined;
  let chartRef: IChartApi | null = null;
  let seriesRef: ISeriesApi<"Candlestick"> | null = null;
  let volRef: ISeriesApi<"Histogram"> | null = null;
  // Set first in each chart cleanup (reset on recreate) so queued observer
  // callbacks and the imperative api never reach a removed chart.
  let disposed = false;

  const api: NtChartApi = {
    getChart: () => (disposed ? null : chartRef),
    getSeries: () => (disposed ? null : seriesRef),
  };
  // Callback ref only: props are read-only in Solid, so the old
  // `props.ref = api` branch never reached the parent and is gone.
  props.ref?.(api);

  // chart setup — recreated when the height/volume/offset props change
  createEffect(() => {
    const height = props.height ?? 300;
    const showVolume = props.showVolume;
    const rightOffset = props.rightOffset ?? 4;
    const el = containerRef;
    if (!el) return;

    const chart = createChart(el, {
      layout: { background: { type: ColorType.Solid, color: palette.NT_BG }, textColor: palette.REPLAY_CHART_TEXT },
      grid: { vertLines: { color: palette.NT_GRID }, horzLines: { color: palette.NT_GRID } },
      width: el.clientWidth,
      height,
      timeScale: { borderColor: palette.NT_GRID, timeVisible: true, secondsVisible: false, rightOffset },
      rightPriceScale: { borderColor: palette.NT_GRID },
    });
    chartRef = chart;
    disposed = false;
    let instanceDisposed = false;
    const cs = chart.addSeries(CandlestickSeries, {
      upColor: CANDLE_UP, downColor: CANDLE_DOWN,
      wickUpColor: CANDLE_UP, wickDownColor: CANDLE_DOWN,
      borderVisible: false, wickVisible: true,
    });
    seriesRef = cs;
    if (showVolume) {
      const vs = chart.addSeries(HistogramSeries, {
        priceScaleId: "", priceFormat: { type: "volume" }, color: "rgba(120,120,120,0.3)",
      });
      volRef = vs;
      vs.priceScale().applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
    } else {
      volRef = null;
    }
    const ro = new ResizeObserver(() => {
      if (instanceDisposed || !containerRef || !chartRef) return;
      const r = containerRef.getBoundingClientRect();
      chartRef.applyOptions({ width: r.width });
    });
    ro.observe(el);
    onCleanup(() => {
      instanceDisposed = true;
      disposed = true;
      ro.disconnect();
      try {
        chart.remove();
      } catch {
        /* Chart already disposed (e.g. portal/outlet teardown ran this
           cleanup twice); lightweight-charts remove() is not idempotent. */
      }
      chartRef = null;
      seriesRef = null;
      volRef = null;
    });
  });

  // data update — full setData on every bars identity change
  createEffect(() => {
    const bars = props.bars;
    const cs = seriesRef;
    const vs = volRef;
    const chart = chartRef;
    if (!cs || !chart || disposed) return;
    cs.setData(bars.map((b) => ({
      time: b.time as Time, open: b.open, high: b.high, low: b.low, close: b.close,
    })));
    if (vs) {
      vs.setData(bars.map((b) => ({
        time: b.time as Time, value: b.volume ?? 0,
        color: palette.alpha(b.close >= b.open ? CANDLE_UP : CANDLE_DOWN, 0.45),
      })));
    }
    chart.timeScale().fitContent();
  });

  return (
    <div
      ref={(el) => { containerRef = el; }}
      class="w-full"
      style={{ height: `${props.height ?? 300}px` }}
      data-testid={props.testid ?? "nt-chart"}
    />
  );
}

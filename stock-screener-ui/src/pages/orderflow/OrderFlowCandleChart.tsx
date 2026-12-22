import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import {
  CandlestickSeries,
  ColorType,
  HistogramSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
} from "lightweight-charts";
import { typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { TickMarkType } from "lightweight-charts";
import { formatChartTimeLabel } from "@/utils/chart/time";
import { formatISTCrosshair, formatISTTick } from "@/utils/istChartTime";
import {
  aggregateBars,
  computeAbsorption,
  formatQty,
  parseIstTime,
  sessionValueArea,
  type AbsorptionEvent,
} from "./footprintModel";
import type { OrderFlowPayload } from "@/api/orderflow";

interface Props {
  payload: OrderFlowPayload;
  /** Candle timeframe in minutes (1 / 5 / 15). */
  minutes?: number;
}

/**
 * Candle + absorption view. The chart itself is lightweight-charts (native
 * pan/zoom, price-axis drag); absorption boxes are an HTML overlay positioned
 * with the chart's own time/price coordinate APIs, so they follow pans/zooms.
 */
export function OrderFlowCandleChart(props: Props) {
  const [hostEl, setHostEl] = createSignal<HTMLDivElement>();
  const [overlayEl, setOverlayEl] = createSignal<HTMLDivElement>();
  let chart: IChartApi | null = null;
  let candles: ISeriesApi<"Candlestick"> | null = null;
  let volume: ISeriesApi<"Histogram"> | null = null;
  let markers: { setMarkers: (value: SeriesMarker<Time>[]) => void } | null = null;
  let priceLines: IPriceLine[] = [];
  // Set first in cleanup so queued observer/range/frame callbacks never
  // reach the (already removed) chart APIs.
  let disposed = false;
  let fitted = false;
  let lastMinutes = 0;
  let lastFirstMs = 0;
  let rafId: number | null = null;
  let timeoutId: number | null = null;
  // Resize/range/size callbacks can fire in bursts and each refresh rebuilds
  // every absorption box (DOM nodes + coordinate lookups), so coalesce them
  // into one refresh per frame.
  let overlayFrame: number | null = null;
  const scheduleOverlayRefresh = () => {
    if (disposed || overlayFrame != null) return;
    if (typeof requestAnimationFrame !== "function") {
      refreshOverlays();
      return;
    }
    overlayFrame = requestAnimationFrame(() => {
      overlayFrame = null;
      refreshOverlays();
    });
  };
  let cachedAbsorption: AbsorptionEvent[] = [];

  const toTime = (iso: string): Time =>
    Math.floor(parseIstTime(iso) / 1000) as unknown as Time;
  const bucketTime = (iso: string, minutes: number): Time =>
    (Math.floor(parseIstTime(iso) / (minutes * 60_000)) * minutes * 60) as unknown as Time;

  onMount(() => {
    const el = hostEl();
    if (!el) return;
    chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: palette.VIZ_BG },
        textColor: palette.VIZ_TEXT,
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
        fontSize: typeSize("micro"),
      },
      grid: {
        vertLines: { color: palette.alpha(palette.VIZ_GRID, 0.5) },
        horzLines: { color: palette.alpha(palette.VIZ_GRID, 0.5) },
      },
      rightPriceScale: { borderColor: palette.VIZ_GRID },
      timeScale: {
        borderColor: palette.VIZ_GRID,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 4,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
          if (typeof time !== "number") return "";
          const n = time as number;
          switch (tickMarkType) {
            case TickMarkType.Year:
              return formatISTTick(n, "year");
            case TickMarkType.Month:
              return formatISTTick(n, "month");
            case TickMarkType.DayOfMonth:
              return formatISTTick(n, "day");
            default:
              return formatChartTimeLabel(n, "HM");
          }
        },
      },
      localization: { locale: "en-IN", timeFormatter: (time: Time) => (typeof time === "number" ? formatISTCrosshair(time as number) : "") },
      crosshair: { mode: 1 },
      handleScroll: true,
      handleScale: true,
    });

    candles = chart.addSeries(CandlestickSeries, {
      // Neutral candle inks shared with the page legend, not volume green/red.
      upColor: palette.ORDERFLOW_CANDLE_UP,
      downColor: palette.ORDERFLOW_CANDLE_DOWN,
      borderUpColor: palette.ORDERFLOW_CANDLE_UP,
      borderDownColor: palette.ORDERFLOW_CANDLE_DOWN,
      wickUpColor: palette.ORDERFLOW_CANDLE_UP,
      wickDownColor: palette.ORDERFLOW_CANDLE_DOWN,
      priceLineColor: palette.VIZ_TEXT,
      priceLineStyle: LineStyle.Dashed,
      lastValueVisible: true,
    });

    volume = chart.addSeries(HistogramSeries, {
      priceScaleId: "",
      priceFormat: { type: "volume" },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    markers = createSeriesMarkers(candles, []);

    const refresh = () => scheduleOverlayRefresh();
    const scale = chart.timeScale() as unknown as {
      subscribeVisibleLogicalRangeChange?: (cb: () => void) => void;
      subscribeSizeChange?: (cb: () => void) => void;
    };
    scale.subscribeVisibleLogicalRangeChange?.(refresh);
    scale.subscribeSizeChange?.(refresh);
    const observer = new ResizeObserver(refresh);
    observer.observe(el);

    onCleanup(() => {
      disposed = true;
      if (rafId != null) cancelAnimationFrame(rafId);
      if (timeoutId != null) window.clearTimeout(timeoutId);
      if (overlayFrame != null) cancelAnimationFrame(overlayFrame);
      rafId = null;
      timeoutId = null;
      overlayFrame = null;
      observer.disconnect();
      try {
        chart?.remove();
      } catch {
        /* Chart already disposed (e.g. portal/outlet teardown ran this
           cleanup twice); lightweight-charts remove() is not idempotent. */
      }
      chart = null;
      candles = null;
      volume = null;
      markers = null;
      priceLines = [];
      cachedAbsorption = [];
    });
  });

  createEffect(() => {
    const payload = props.payload;
    const minutes = props.minutes ?? 5;
    if (!chart || !candles || !volume || !markers || disposed) return;
    if (minutes !== lastMinutes) {
      lastMinutes = minutes;
      fitted = false;
    }

    const bars = aggregateBars(payload.bars ?? [], minutes);
    const firstMs = bars.length ? parseIstTime(bars[0].t) : 0;
    // A window change shifts the first bar by hours; a live minute shifts it
    // by one, which must not jump the user's zoom.
    if (firstMs && lastFirstMs && Math.abs(firstMs - lastFirstMs) > 5 * 60_000) {
      fitted = false;
    }
    lastFirstMs = firstMs;
    candles.setData(
      bars
        .filter((bar) => bar.open != null && bar.high != null && bar.low != null && bar.close != null)
        .map((bar) => ({
          time: toTime(bar.t),
          open: bar.open as number,
          high: bar.high as number,
          low: bar.low as number,
          close: bar.close as number,
        })),
    );
    volume.setData(
      bars.map((bar) => ({
        time: toTime(bar.t),
        value: bar.volume,
        color: palette.alpha(
          bar.close != null && bar.open != null && bar.close >= bar.open
            ? palette.POSITIVE_COLOR
            : palette.NEGATIVE_COLOR,
          0.45,
        ),
      })),
    );

    const windowStart = bars.length ? parseIstTime(bars[0].t) : 0;
    const windowEnd = bars.length
      ? parseIstTime(bars[bars.length - 1].t) + minutes * 60_000
      : 0;
    // The payload's big prints are session-wide; markers outside the loaded
    // window were clamped to the left edge and stacked, stretching the time
    // axis back hours while the Window said 15 minutes.
    const printMarkers: SeriesMarker<Time>[] = (payload.big_prints ?? [])
      .filter((print) => {
        const t = parseIstTime(print.t);
        return t >= windowStart && t < windowEnd;
      })
      .slice(0, 24)
      .map((print) => ({
        time: bucketTime(print.t, minutes),
        position: print.side >= 0 ? "belowBar" : "aboveBar",
        color: print.side >= 0 ? palette.ORDERFLOW_PRINT_BUY : palette.ORDERFLOW_PRINT_SELL,
        shape: "circle",
        text: formatQty(print.qty),
      }));
    markers.setMarkers(printMarkers);

    for (const line of priceLines) candles.removePriceLine(line);
    priceLines = [];
    const addLine = (price: number | null | undefined, title: string, color: string) => {
      if (price == null || !(price > 0)) return;
      priceLines.push(
        candles!.createPriceLine({
          price,
          color,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title,
        }),
      );
    };
    const session = payload.session;
    addLine(session?.high, "DAY HIGH", palette.VIZ_MUTED);
    addLine(session?.low, "DAY LOW", palette.VIZ_MUTED);
    const value = sessionValueArea(payload, 0.7);
    if (value) {
      addLine(value.poc, "POC", palette.ORDERFLOW_POC);
      addLine(value.vah, "VAH", palette.ORDERFLOW_BID);
      addLine(value.val, "VAL", palette.ORDERFLOW_ASK);
    }

    if (!fitted && bars.length > 0) {
      chart.timeScale().fitContent();
      fitted = true;
    }
    // Compute once per payload/minutes change; refreshOverlays reuses this on pan/zoom.
    cachedAbsorption = computeAbsorption(payload, 0.05, minutes);
    // The chart needs one layout pass before timeToCoordinate returns values.
    // Cancel any pending refresh from a previous payload/minutes update to avoid
    // redundant redraws piling up.
    if (rafId != null) cancelAnimationFrame(rafId);
    if (timeoutId != null) window.clearTimeout(timeoutId);
    rafId = requestAnimationFrame(() => {
      rafId = null;
      refreshOverlays();
    });
    timeoutId = window.setTimeout(() => {
      timeoutId = null;
      refreshOverlays();
    }, 80);
  });

  function refreshOverlays() {
    if (disposed) return;
    const overlay = overlayEl();
    const currentChart = chart;
    const series = candles;
    if (!overlay || !currentChart || !series) return;
    overlay.replaceChildren();
    const events = cachedAbsorption;
    if (events.length === 0) return;
    const width = overlay.clientWidth;
    const height = overlay.clientHeight;
    const occupied: Array<{ left: number; top: number; right: number; bottom: number }> = [];
    for (const event of events) {
      addAbsorptionBox(overlay, currentChart, series, event, width, height, occupied);
    }
  }

  function addAbsorptionBox(
    overlay: HTMLDivElement,
    currentChart: IChartApi,
    series: ISeriesApi<"Candlestick">,
    event: AbsorptionEvent,
    width: number,
    height: number,
    occupied: Array<{ left: number; top: number; right: number; bottom: number }>,
  ) {
    const x = currentChart.timeScale().timeToCoordinate((event.t / 1000) as Time);
    const y = series.priceToCoordinate(event.price);
    if (x == null || y == null) return;
    const priceScaleWidth = (() => {
      try {
        return currentChart.priceScale("right").width();
      } catch {
        return 0;
      }
    })();
    const plotWidth = Math.max(40, width - priceScaleWidth);
    const padding = 8;
    // Absorption boxes use liquidity inks, not the candle green/red, so the
    // annotation never disappears into the candle body.
    const color = event.side === "buy" ? palette.ORDERFLOW_BID : palette.ORDERFLOW_ASK;
    let boxW = Math.min(320, Math.max(300, width * 0.22));
    boxW = Math.min(boxW, Math.max(120, plotWidth - padding * 2));
    const leftSide = x > plotWidth * 0.55;
    const left = leftSide ? x - boxW - 12 : x + 12;

    const clampedLeft = Math.max(padding, Math.min(left, plotWidth - boxW - padding));
    const marker = document.createElement("div");
    Object.assign(marker.style, {
      position: "absolute",
      left: `${Math.max(padding, Math.min(x, clampedLeft))}px`,
      top: `${y}px`,
      width: `${Math.max(8, Math.abs(x - clampedLeft))}px`,
      height: "1px",
      borderTop: `1px dashed ${color}`,
      pointerEvents: "none",
    });
    overlay.appendChild(marker);
    const boxH = 46;
    let top =
      event.side === "sell"
        ? y - boxH - 8
        : y + 8;
    top = Math.max(4, Math.min(top, height - boxH - 4));
    for (let guard = 0; guard < 8; guard++) {
      const clash = occupied.find(
        (rect) =>
          clampedLeft < rect.right &&
          clampedLeft + boxW > rect.left &&
          top < rect.bottom &&
          top + boxH > rect.top,
      );
      if (!clash) break;
      top = clash.bottom + 4;
      if (top + boxH > height - 4) top = Math.max(4, clash.top - boxH - 4);
    }
    occupied.push({ left: clampedLeft, top, right: clampedLeft + boxW, bottom: top + boxH });

    const box = document.createElement("div");
    Object.assign(box.style, {
      position: "absolute",
      left: `${clampedLeft}px`,
      top: `${top}px`,
      width: `${boxW}px`,
      padding: "4px 6px",
      borderRadius: "4px",
      border: `1px solid ${palette.alpha(color, 0.75)}`,
      background: palette.alpha(palette.VIZ_PANEL, 0.94),
      boxShadow: "0 2px 8px rgba(0,0,0,0.35)",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      fontSize: `${typeSize("micro")}px`,
      lineHeight: "1.35",
      color: palette.VIZ_TEXT,
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
      pointerEvents: "none",
    });
    const title = document.createElement("div");
    title.textContent = event.title;
    Object.assign(title.style, {
      color,
      fontWeight: "600",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
      minWidth: "0",
    });
    const detail = document.createElement("div");
    detail.textContent = event.detail;
    Object.assign(detail.style, {
      color: palette.VIZ_MUTED,
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
      minWidth: "0",
    });
    box.append(title, detail);
    overlay.appendChild(box);
  }

  return (
    <div class="relative h-full w-full" data-testid="orderflow-candle-chart">
      <div ref={setHostEl} class="h-full w-full" />
      <div
        ref={setOverlayEl}
        class="pointer-events-none absolute inset-0 overflow-hidden"
        style={{ "z-index": 3 }}
        data-testid="orderflow-absorption-layer"
      />
    </div>
  );
}

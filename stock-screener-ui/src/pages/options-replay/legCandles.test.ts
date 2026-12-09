import { describe, expect, test } from "vitest";
import {
  clipLegCandlesAtPlayhead,
  isFlatLegSeries,
  legCandleKey,
  legCandleLabel,
  legCandleMarkLines,
  legCandleMarkers,
  legExitCandle,
  legMark,
  PLAYHEAD_DOT_MARKER_SIZE,
  toChartCandles,
} from "./legCandles";
import * as palette from "@/ui/palette";
import type { ReplayLegCandle } from "@/types/optionsPaper";

const candles: ReplayLegCandle[] = [
  { t: "2026-12-04T09:15:00+05:30", o: 120, h: 126, l: 118, c: 124 },
  { t: "2026-12-04T14:55:00+05:30", o: 124, h: 130, l: 122, c: 128 },
  { t: "2026-12-04T15:00:00+05:30", o: 128, h: 131, l: 127, c: 129.5 },
];

describe("leg candles", () => {
  test("keys and labels match the replay marks contract", () => {
    expect(legCandleKey(25700, "CE")).toBe("25700-CE");
    // Backward-compatible default is one lot; explicit lots pluralise.
    expect(legCandleLabel(25700, "CE", "SELL")).toBe("25,700 CE · SELL · 1 lot");
    expect(legCandleLabel(25700, "CE", "SELL", 2)).toBe("25,700 CE · SELL · 2 lots");
    expect(legCandleLabel(82.5, "PE", "BUY", 3)).toBe("82.5 PE · BUY · 3 lots");
  });

  test("maps backend OHLC onto the chart candle shape without inventing volume", () => {
    expect(toChartCandles(candles)).toEqual([
      { time: candles[0].t, open: 120, high: 126, low: 118, close: 124, volume: 0 },
      { time: candles[1].t, open: 124, high: 130, low: 122, close: 128, volume: 0 },
      { time: candles[2].t, open: 128, high: 131, low: 127, close: 129.5, volume: 0 },
    ]);
    expect(toChartCandles(undefined)).toEqual([]);
  });

  test("the mark is the last close at or before the exit clock", () => {
    expect(legMark(candles, "15:00")).toEqual({ clock: "15:00", value: 129.5 });
    expect(legMark(candles, "14:59")).toEqual({ clock: "14:55", value: 128 });
    expect(legMark([], "15:00")).toBeNull();
    expect(legMark(undefined)).toBeNull();
  });

  test("the exit candle keeps its real timestamp, never a claimed 15:00", () => {
    expect(legExitCandle(candles, "14:59")?.t).toBe("2026-12-04T14:55:00+05:30");
    expect(legExitCandle([], "15:00")).toBeNull();
    expect(legExitCandle(undefined)).toBeNull();
  });

  test("no candle at or before the exit clock means no exit candle", () => {
    expect(legExitCandle(candles, "09:14")).toBeNull();
    expect(legMark(candles, "09:14")).toBeNull();
    const markers = legCandleMarkers({ action: "SELL", entryPremium: 10 }, candles, "09:14");
    expect(markers).toHaveLength(1);
    expect(markers[0].text).toBe("SELL");
  });
});

describe("isFlatLegSeries", () => {
  const flat = (t: string, price: number): ReplayLegCandle => ({ t, o: price, h: price, l: price, c: price });

  test("a multi-candle zero-range series is flat", () => {
    expect(
      isFlatLegSeries([
        flat("2026-12-08T13:15:00+05:30", 113.75),
        flat("2026-12-08T17:20:00+05:30", 113.75),
      ]),
    ).toBe(true);
  });

  test("a single zero-range candle is flat", () => {
    expect(isFlatLegSeries([flat("2026-12-08T13:15:00+05:30", 113.75)])).toBe(true);
  });

  test("a moving series is not flat, even when only the wick moves", () => {
    expect(isFlatLegSeries(candles)).toBe(false);
    expect(
      isFlatLegSeries([
        flat("2026-12-08T13:15:00+05:30", 113.75),
        { t: "2026-12-08T17:20:00+05:30", o: 113.75, h: 114, l: 113.75, c: 113.75 },
      ]),
    ).toBe(false);
    expect(
      isFlatLegSeries([
        flat("2026-12-08T13:15:00+05:30", 113.75),
        flat("2026-12-08T17:20:00+05:30", 114),
      ]),
    ).toBe(false);
  });

  test("empty and missing series are not flat", () => {
    expect(isFlatLegSeries([])).toBe(false);
    expect(isFlatLegSeries(undefined)).toBe(false);
  });

  test("a non-finite price is not flat", () => {
    expect(isFlatLegSeries([flat("2026-12-08T13:15:00+05:30", Number.NaN)])).toBe(false);
    expect(
      isFlatLegSeries([
        flat("2026-12-08T13:15:00+05:30", 113.75),
        { t: "2026-12-08T17:20:00+05:30", o: 113.75, h: Number.POSITIVE_INFINITY, l: 113.75, c: 113.75 },
      ]),
    ).toBe(false);
  });
});

describe("leg candle markers", () => {
  test("entry rides the first candle at the entry premium; exit rides the exit candle close", () => {
    // Short marker text only: the engine centers it on the bar, so a price
    // suffix clips at the canvas edges. Prices live in the header legend.
    expect(legCandleMarkers({ action: "SELL", entryPremium: 150.75 }, candles, "15:00")).toEqual([
      {
        time: candles[0].t,
        value: 150.75,
        shape: "arrowDown",
        color: palette.TV_ENTRY_SELL,
        position: "aboveBar",
        text: "SELL",
        size: 1,
      },
      {
        time: candles[2].t,
        value: 129.5,
        shape: "circle",
        color: palette.TV_EXIT_OTHER,
        position: "belowBar",
        text: "₹129.50 at 15:00",
        size: 1,
      },
    ]);
  });

  test("BUY uses the up arrow below the bar, SELL the down arrow above it", () => {
    const [buy] = legCandleMarkers({ action: "BUY", entryPremium: 4.8 }, candles, "15:00");
    expect(buy).toMatchObject({
      shape: "arrowUp",
      color: palette.TV_ENTRY_BUY,
      position: "belowBar",
      text: "BUY",
      value: 4.8,
    });
    const sell = legCandleMarkers({ action: "SELL", entryPremium: 4.8 }, candles, "15:00");
    expect(sell[0]).toMatchObject({ shape: "arrowDown", position: "aboveBar", text: "SELL" });
    expect(sell[1]).toMatchObject({ position: "belowBar", text: "₹129.50 at 15:00" });
  });

  test("the exit marker follows the exit clock and the candle's actual close", () => {
    const markers = legCandleMarkers({ action: "SELL", entryPremium: 10 }, candles, "14:59");
    expect(markers[1]).toMatchObject({ time: candles[1].t, value: 128, text: "₹128.00 at 14:59" });
  });

  test("clipping keeps only candles at or before the playhead", () => {
    expect(clipLegCandlesAtPlayhead(candles, "2026-12-04T14:55:00+05:30")).toEqual(candles.slice(0, 2));
    expect(clipLegCandlesAtPlayhead(candles, "2026-12-04T09:14:00+05:30")).toEqual([]);
    expect(clipLegCandlesAtPlayhead(candles, null)).toEqual(candles);
    expect(clipLegCandlesAtPlayhead(undefined, "2026-12-04T14:55:00+05:30")).toEqual([]);
  });

  test("before the exit candle the EXIT marker is suppressed and a textless playhead dot rides the last clipped close", () => {
    const markers = legCandleMarkers(
      { action: "BUY", entryPremium: 120 },
      candles,
      "15:00",
      "2026-12-04T14:55:00+05:30",
    );
    expect(markers).toHaveLength(2);
    expect(markers[0]).toMatchObject({ text: "BUY", time: candles[0].t });
    expect(markers[1]).toMatchObject({
      time: candles[1].t,
      value: 128,
      shape: "circle",
      color: palette.PRIMARY,
      text: "",
      size: PLAYHEAD_DOT_MARKER_SIZE,
    });
    // The engine floors circle diameter at 8px, and any size ≤0.4 stays at
    // that floor even at its 30px bar-spacing cap — so the dot never again
    // covers the bar it marks. Entry/exit markers keep the full size.
    expect(PLAYHEAD_DOT_MARKER_SIZE).toBeLessThanOrEqual(0.4);
    expect(markers[0].size).toBe(1);
    expect(markers.some((marker) => marker.text?.startsWith("₹"))).toBe(false);
  });

  test("at or after the exit candle the priced exit marker returns", () => {
    const markers = legCandleMarkers(
      { action: "BUY", entryPremium: 120 },
      candles,
      "15:00",
      "2026-12-04T15:00:00+05:30",
    );
    expect(markers).toHaveLength(2);
    expect(markers[1]).toMatchObject({ text: "₹129.50 at 15:00", time: candles[2].t, value: 129.5 });
  });

  test("a playhead before the first candle produces no markers", () => {
    expect(
      legCandleMarkers({ action: "BUY", entryPremium: 120 }, candles, "15:00", "2026-12-04T09:14:00+05:30"),
    ).toEqual([]);
  });

  test("entry and exit coalesce when the exit close matches the entry premium", () => {
    const buy = legCandleMarkers({ action: "BUY", entryPremium: 129.504 }, candles, "15:00");
    expect(buy).toHaveLength(1);
    expect(buy[0]).toMatchObject({ text: "BUY → close ₹129.50 (no change)", time: candles[2].t, value: 129.5 });
    const sell = legCandleMarkers({ action: "SELL", entryPremium: 129.496 }, candles, "15:00");
    expect(sell).toHaveLength(1);
    expect(sell[0].text).toBe("SELL → close ₹129.50 (no change)");
  });

  test("entry and exit coalesce on a shared candle even when prices differ", () => {
    const single = [candles[0]];
    const markers = legCandleMarkers({ action: "SELL", entryPremium: 999 }, single, "15:00");
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ text: "SELL → close ₹124.00 (no change)", time: candles[0].t, value: 124 });
  });

  test("an empty leg produces no markers and no lines", () => {
    expect(legCandleMarkers({ action: "BUY", entryPremium: 4.8 }, [])).toEqual([]);
    expect(legCandleMarkers({ action: "BUY", entryPremium: 4.8 }, undefined)).toEqual([]);
    expect(legCandleMarkLines({ action: "BUY", entryPremium: 4.8 })).toEqual([]);
  });

  test("SL/TP levels render only when a payload carries finite positive values", () => {
    const lines = legCandleMarkLines({ action: "BUY", entryPremium: 4.8, stopLoss: 3.1, takeProfit: 8.2 });
    expect(lines).toEqual([
      {
        yAxis: 3.1,
        lineStyle: { color: palette.NEGATIVE, type: "dashed", width: 1 },
        label: { position: "insideEndTop", formatter: "SL ₹3.10" },
      },
      {
        yAxis: 8.2,
        lineStyle: { color: palette.POSITIVE, type: "dashed", width: 1 },
        label: { position: "insideEndTop", formatter: "TP ₹8.20" },
      },
    ]);
    expect(legCandleMarkLines({ action: "BUY", entryPremium: 4.8, stopLoss: null, takeProfit: Number.NaN })).toEqual([]);
    expect(legCandleMarkLines({ action: "BUY", entryPremium: 4.8, stopLoss: 0, takeProfit: -1 })).toEqual([]);
  });
});

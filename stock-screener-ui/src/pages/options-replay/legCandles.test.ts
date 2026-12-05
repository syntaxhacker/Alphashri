import { describe, expect, test } from "vitest";
import {
  legCandleKey,
  legCandleLabel,
  legCandleMarkLines,
  legCandleMarkers,
  legExitCandle,
  legMark,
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
    expect(legCandleLabel(25700, "CE", "SELL")).toBe("25,700 CE · SELL");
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
        text: "EXIT",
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
    expect(sell[1]).toMatchObject({ position: "belowBar", text: "EXIT" });
  });

  test("the exit marker follows the exit clock and the candle's actual close", () => {
    const markers = legCandleMarkers({ action: "SELL", entryPremium: 10 }, candles, "14:59");
    expect(markers[1]).toMatchObject({ time: candles[1].t, value: 128, text: "EXIT" });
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

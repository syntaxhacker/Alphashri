import { describe, expect, test } from "vitest";
import { legCandleKey, legCandleLabel, legMark, toChartCandles } from "./legCandles";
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
});

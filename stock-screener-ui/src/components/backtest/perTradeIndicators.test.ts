import { describe, expect, test } from "vitest";
import * as palette from "@/ui/palette";
import {
  isEmaStrategy,
  perTradeEmas,
  sessionEmaValues,
  tradeDisplayMetrics,
  type PerTradeBar,
} from "./perTradeIndicators";

function barsOn(day: string, times: string[], closes: number[]): PerTradeBar[] {
  return times.map((t, i) => ({
    time: `${day}T${t}:00`,
    close: closes[i]!,
  }));
}

describe("perTradeEmas", () => {
  test("returns no EMA lines for non-EMA strategies", () => {
    const bars = barsOn(
      "2026-05-07",
      ["09:15", "09:20", "09:25", "09:30"],
      [100, 101, 102, 103],
    );
    expect(perTradeEmas(bars, { ema_fast_period: 3, ema_slow_period: 5 }, "ORB")).toEqual([]);
    expect(perTradeEmas(bars, { ema_fast_period: 3 }, "rsi_thrust")).toEqual([]);
    expect(perTradeEmas(bars, {}, undefined)).toEqual([]);
  });

  test("labels EMA 9 / EMA 21 by default with palette tokens", () => {
    const bars = barsOn("2026-05-07", ["09:15", "09:20"], [100, 101]);
    const lines = perTradeEmas(bars, {}, "ema_cross");
    expect(lines.map((l) => l.label)).toEqual(["EMA 9", "EMA 21"]);
    expect(lines.map((l) => l.color)).toEqual([palette.VIZ_UP, palette.VIZ_DOWN]);
    expect(lines.every((l) => l.data.length === bars.length)).toBe(true);
  });

  test("honours ema_fast_period / ema_slow_period and computes raw unrounded SMA-seeded values", () => {
    const bars = barsOn(
      "2026-05-07",
      ["09:15", "09:25", "09:35", "09:45", "09:55", "10:05", "10:15"],
      [100.123, 101.456, 102.789, 104.321, 105.654, 106.987, 108.32],
    );
    const lines = perTradeEmas(
      bars,
      { ema_fast_period: "3", ema_slow_period: "5" },
      "EMA_CROSS",
    );
    expect(lines.map((l) => l.label)).toEqual(["EMA 3", "EMA 5"]);
    // Fast: seed = mean(first 3) = 101.456, k = 0.5 -> idx3 = (104.321 + 101.456) / 2
    expect(lines[0]!.data.slice(0, 3)).toEqual([null, null, 101.456]);
    expect(lines[0]!.data[3]).toBeCloseTo(102.8885, 10);
    expect(lines[0]!.data[3]).not.toBe(102.89);
    // Slow: seed = mean(first 5), computed only from the eligible prefix.
    const slowSeed = (100.123 + 101.456 + 102.789 + 104.321 + 105.654) / 5;
    expect(lines[1]!.data.slice(0, 4)).toEqual([null, null, null, null]);
    expect(lines[1]!.data[4]).toBeCloseTo(slowSeed, 10);
    expect(lines[1]!.data[5]).toBeCloseTo(106.987 * (2 / 6) + slowSeed * (4 / 6), 10);
  });

  test("supports the canonical EMA strategy family (daily + week42 stack) and data-driven visuals", () => {
    const bars = barsOn("2026-05-07", ["09:15", "09:20", "09:25"], [10, 11, 12]);
    for (const strategy of ["ema_cross", "ema_cross_daily", "ema_stack", "ema_stack_nogate"]) {
      expect(isEmaStrategy(strategy)).toBe(true);
      expect(perTradeEmas(bars, {}, strategy).map((l) => l.label)).toEqual(["EMA 9", "EMA 21"]);
    }
    expect(isEmaStrategy("ORB")).toBe(false);
    expect(isEmaStrategy("orb", { ema_series: [{ label: "EMA 9", color: "#10ac84", data: [10] }] })).toBe(true);
    expect(perTradeEmas(bars, {}, "ORB", {
      emaSeries: [{ label: "EMA 3", color: "#10ac84", data: [null, null, 11] }],
    }).map((l) => l.label)).toEqual(["EMA 3"]);
  });

  test("daily bars use one continuous EMA (no intraday session reset or eligibility filter)", () => {
    const bars: PerTradeBar[] = [
      { time: "2026-05-07T09:15:00", close: 10 },
      { time: "2026-05-08T09:15:00", close: 20 },
      { time: "2026-05-09T09:15:00", close: 30 },
    ];
    const lines = perTradeEmas(bars, { ema_fast_period: 2 }, "ema_cross_daily", { daily: true });
    expect(lines[0]!.data).toEqual([null, 15, 25]);
    expect(lines[1]!.data).toEqual([null, null, null]);
  });

  test("reuses backend ema_series verbatim when aligned by candle count, deriving periods from labels", () => {
    const bars = barsOn("2026-05-07", ["09:15", "09:20", "09:25"], [100, 101, 102]);
    const emaSeries = [
      { label: "EMA 3", color: "#10ac84", data: [null, null, 101] },
      { label: "EMA 5", color: "#ee5253", data: [null, null, null] },
    ];
    const lines = perTradeEmas(bars, { ema_fast_period: 9, ema_slow_period: 21 }, "ema_cross_daily", {
      emaSeries,
      daily: true,
    });
    expect(lines).toEqual([
      { label: "EMA 3", color: "#10ac84", data: [null, null, 101] },
      { label: "EMA 5", color: "#ee5253", data: [null, null, null] },
    ]);
  });
});

describe("sessionEmaValues", () => {
  test("resets EMA history per IST date and skips bars outside 09:15–14:45", () => {
    const bars = [
      ...barsOn(
        "2026-05-07",
        ["09:05", "09:15", "09:20", "09:25", "09:30", "14:40", "14:45", "15:30"],
        [999, 100, 101, 102, 103, 104, 999, 999],
      ),
      ...barsOn("2026-05-08", ["09:15", "09:20", "09:25", "09:30"], [200, 201, 202, 203]),
    ];
    const out = sessionEmaValues(bars, 3);
    // Pre-open / post-EOD bars stay null; 999 never enters the EMA.
    expect(out[0]).toBeNull();
    expect(out[6]).toBeNull();
    expect(out[7]).toBeNull();
    // First session: seed at 09:25 from [100,101,102], then 09:30 and 14:40.
    expect(out[1]).toBeNull();
    expect(out[2]).toBeNull();
    expect(out[3]).toBe(101);
    expect(out[4]).toBe(102);
    expect(out[5]).toBe(103);
    // Next IST date resets warm-up: 09:15/09:20 null, 09:25 seeded from [200,201,202].
    expect(out[8]).toBeNull();
    expect(out[9]).toBeNull();
    expect(out[10]).toBe(201);
    expect(out[11]).toBe(202);
  });

  test("falls back to a continuous EMA for date-only candles", () => {
    const bars: PerTradeBar[] = [
      { time: "2026-05-07", close: 10 },
      { time: "2026-05-08", close: 20 },
      { time: "2026-05-09", close: 30 },
    ];
    expect(sessionEmaValues(bars, 2)).toEqual([null, 15, 25]);
  });

  test("skips non-finite closes without inventing values", () => {
    const bars: PerTradeBar[] = [
      { time: "2026-05-07T09:15:00", close: Number.NaN },
      { time: "2026-05-07T09:20:00", close: 10 },
      { time: "2026-05-07T09:25:00", close: 20 },
      { time: "2026-05-07T09:30:00", close: 30 },
    ];
    expect(sessionEmaValues(bars, 2)).toEqual([null, null, 15, 25]);
    expect(sessionEmaValues([], 9)).toEqual([]);
  });
});

describe("tradeDisplayMetrics", () => {
  test("equities show shares and capital, no points/ticks", () => {
    expect(
      tradeDisplayMetrics(
        { entry_price: 100, exit_price: 102, quantity: 10, capital: 125000 },
        "NETWEB",
      ),
    ).toEqual({
      isIndex: false,
      sizeLabel: "Shares",
      sizeValue: 10,
      capital: 125000,
      points: null,
      ticks: null,
    });
  });

  test("index symbols show lots and derive points/ticks from fills when backend fields are absent", () => {
    expect(
      tradeDisplayMetrics(
        { entry_price: 24500, exit_price: 24512.5, quantity: 2, capital: 150000 },
        "NIFTY",
      ),
    ).toEqual({
      isIndex: true,
      sizeLabel: "Lots",
      sizeValue: 2,
      capital: 150000,
      points: 12.5,
      ticks: 250,
    });
    expect(tradeDisplayMetrics({ entry_price: 100, exit_price: 99 }, "NSE:BANKNIFTY").points).toBe(-1);
    expect(tradeDisplayMetrics({ entry_price: 100, exit_price: 99 }, "SENSEX").isIndex).toBe(true);
    expect(tradeDisplayMetrics({}, "MIDCPNIFTY").isIndex).toBe(true);
    expect(tradeDisplayMetrics({}, "FINNIFTY").isIndex).toBe(true);
  });

  test("instrument_kind marks custom index symbols and backend additive metrics win", () => {
    expect(
      tradeDisplayMetrics(
        {
          entry_price: 100,
          exit_price: 102,
          quantity: 3,
          lots: 3,
          capital: 75000,
          price_points: -8.25,
          ticks: -165,
          instrument_kind: "index",
        },
        "CUSTOM_INDEX",
      ),
    ).toEqual({
      isIndex: true,
      sizeLabel: "Lots",
      sizeValue: 3,
      capital: 75000,
      points: -8.25,
      ticks: -165,
    });
  });

  test("ignores zero/missing capital and missing prices", () => {
    expect(tradeDisplayMetrics({ capital: 0, quantity: 5 }, "NETWEB")).toEqual({
      isIndex: false,
      sizeLabel: "Shares",
      sizeValue: 5,
      capital: null,
      points: null,
      ticks: null,
    });
    expect(tradeDisplayMetrics({}, "NIFTY")).toEqual({
      isIndex: true,
      sizeLabel: "Lots",
      sizeValue: null,
      capital: null,
      points: null,
      ticks: null,
    });
  });
});

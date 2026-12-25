import { describe, expect, test } from "vitest";
import { buildChartData, chartTradesToTrades } from "./chartBuilder";
import { makeChartTrade, makeRawCandle, makeRawTrade } from "./apiTestMocks";
import {
  MARKER_ENTRY,
  MARKER_TP,
  MARKER_SL,
  EXIT_COLORS,
  EXIT_DEFAULT,
} from "../config/colors";

describe("buildChartData", () => {
  function expectSingleCandleTimeNormalized(indexEntry: string): void {
    const candles = makeRawCandle({
      index: [indexEntry],
      open: [100],
      high: [102],
      low: [99],
      close: [101],
      volume: [500],
    });
    const result = buildChartData("TEST", candles, []);

    expect(result.candles[0].time).toBe("2025-10-24T09:15");
  }

  test("builds chart data with correct structure", () => {
    const result = buildChartData("RELIANCE", makeRawCandle(), [makeRawTrade()]);

    expect(result.symbol).toBe("RELIANCE");
    expect(result.candles).toHaveLength(4);
    expect(result.trades).toHaveLength(2); // entry + exit markers
    expect(result.total_candles).toBe(4);
    expect(result.total_trades).toBe(1);
    expect(result.date_range).toEqual({ start: "2025-10-24", end: "2025-10-24" });
  });

  test("date_range spans the first and last candle dates", () => {
    const candles = makeRawCandle({
      index: [
        "2025-10-24T09:15:00",
        "2025-10-27T09:15:00",
        "2025-10-28T15:15:00",
      ],
      open: [100, 101, 102],
      high: [102, 104, 106],
      low: [99, 100, 102],
      close: [101, 103, 105],
      volume: [1000, 2000, 3000],
    });

    const result = buildChartData("TEST", candles, []);

    expect(result.date_range).toEqual({ start: "2025-10-24", end: "2025-10-28" });
  });

  test("formats candle data correctly", () => {
    const result = buildChartData("TATASTEEL", makeRawCandle(), []);
    const firstCandle = result.candles[0];

    expect(firstCandle.time).toBe("2025-10-24T09:15");
    expect(firstCandle.date).toBe("2025-10-24");
    expect(firstCandle.time_str).toBe("09:15");
    expect(firstCandle.open).toBe(100);
    expect(firstCandle.high).toBe(102);
    expect(firstCandle.low).toBe(99);
    expect(firstCandle.close).toBe(101);
    expect(firstCandle.volume).toBe(1000);
  });

  test("handles candles with +00:00 timezone suffix", () => {
    expectSingleCandleTimeNormalized("2025-10-24T09:15:00+00:00");
  });

  test("handles candles with Z timezone suffix", () => {
    expectSingleCandleTimeNormalized("2025-10-24T09:15:00Z");
  });

  test("skips candles with date-only strings (no time component)", () => {
    const candles = makeRawCandle({
      index: ["2026-02-01", "2025-10-24T09:15:00", "2026-03-01"],
      open: [100, 101, 103],
      high: [102, 104, 106],
      low: [99, 100, 102],
      close: [101, 103, 105],
      volume: [1000, 2000, 3000],
    });
    const result = buildChartData("TEST", candles, []);

    expect(result.candles).toHaveLength(1);
    expect(result.candles[0].time).toBe("2025-10-24T09:15");
  });

  test("handles mixed valid and malformed candle timestamps", () => {
    const candles = makeRawCandle({
      index: [
        "2025-10-24T09:15:00",
        "2025-10-24T09:30:00",
        "invalid-timestamp",
        "2025-10-24T10:00:00+00:00",
        "",
        "2025-10-24T10:30:00Z",
      ],
      open: [100, 101, 102, 103, 104, 105],
      high: [102, 104, 106, 108, 110, 112],
      low: [99, 100, 101, 102, 103, 104],
      close: [101, 103, 105, 107, 109, 111],
      volume: [1000, 2000, 3000, 1500, 2500, 3500],
    });
    const result = buildChartData("TEST", candles, []);

    expect(result.candles).toHaveLength(4);
  });

  test("uses backend ORB zones when provided (never recomputed from candles)", () => {
    const backendZones = [
      { date: "2025-10-25", date_raw: "2025-10-25", or_high: 204, or_low: 199, or_end_time: "09:45" },
    ];
    const result = buildChartData("TEST", makeRawCandle(), [makeRawTrade({ date: "2025-10-25" })], backendZones);

    expect(result.orb_zones).toEqual(backendZones);
  });

  test("returns no ORB zones when the backend provides none", () => {
    const result = buildChartData("TEST", makeRawCandle(), [makeRawTrade()]);

    expect(result.orb_zones).toEqual([]);
  });

  test("passes backend sl_price/tp_price through trade markers", () => {
    const result = buildChartData("TEST", makeRawCandle(), [makeRawTrade({ sl_price: 99, tp_price: 105 })]);
    const trade = result.trades[0].trade as unknown as Record<string, unknown>;

    expect(trade.sl_price).toBe(99);
    expect(trade.tp_price).toBe(105);
  });

  test("copies gross_pnl_pct through markers into Trade rows", () => {
    const result = buildChartData("TEST", makeRawCandle(), [
      makeRawTrade({ gross_pnl_pct: 3.88 }),
    ]);

    const markerTrade = result.trades[0].trade as unknown as Record<string, unknown>;
    expect(markerTrade.gross_pnl_pct).toBe(3.88);
    expect(chartTradesToTrades(result.trades)[0].gross_pnl_pct).toBe(3.88);
  });

  test("copies ema_fast/ema_slow through markers into Trade rows", () => {
    const result = buildChartData("TEST", makeRawCandle(), [
      makeRawTrade({ ema_fast: 101.25, ema_slow: 99.5 }),
    ]);

    const markerTrade = result.trades[0].trade as unknown as Record<string, unknown>;
    expect(markerTrade.ema_fast).toBe(101.25);
    expect(markerTrade.ema_slow).toBe(99.5);
    const rows = chartTradesToTrades(result.trades);
    expect(rows[0].ema_fast).toBe(101.25);
    expect(rows[0].ema_slow).toBe(99.5);
  });

  test("extracts pivot levels from trades with pp/r1/s1", () => {
    const result = buildChartData("TEST", makeRawCandle(), [
      makeRawTrade({
        pp: 100,
        r1: 105,
        s1: 95,
        r2: 110,
        s2: 90,
      }),
    ]);

    expect(result.pivot_levels).toHaveLength(1);
    expect(result.pivot_levels[0].pp).toBe(100);
    expect(result.pivot_levels[0].r1).toBe(105);
    expect(result.pivot_levels[0].s1).toBe(95);
    expect(result.pivot_levels[0].r2).toBe(110);
    expect(result.pivot_levels[0].s2).toBe(90);
  });

  test("does not extract pivot levels when pp is missing", () => {
    const result = buildChartData("TEST", makeRawCandle(), [makeRawTrade({ pp: undefined })]);

    expect(result.pivot_levels).toHaveLength(0);
  });

  test("deduplicates pivot levels by date", () => {
    const result = buildChartData("TEST", makeRawCandle(), [
      makeRawTrade({ pp: 100, r1: 105, s1: 95 }),
      makeRawTrade({ pp: 100, r1: 105, s1: 95 }),
    ]);

    expect(result.pivot_levels).toHaveLength(1);
  });

  test("accepts zero pivot levels (truthiness used to reject them)", () => {
    const result = buildChartData("TEST", makeRawCandle(), [
      makeRawTrade({ pp: 0, r1: 0, s1: 0 }),
    ]);

    expect(result.pivot_levels).toHaveLength(1);
    expect(result.pivot_levels[0].pp).toBe(0);
    expect(result.pivot_levels[0].r1).toBe(0);
    expect(result.pivot_levels[0].s1).toBe(0);
  });

  test("merges r2/s2 from later trades on the same date", () => {
    const result = buildChartData("TEST", makeRawCandle(), [
      makeRawTrade({ pp: 100, r1: 105, s1: 95 }),
      makeRawTrade({ pp: 100, r1: 105, s1: 95, r2: 110, s2: 90 }),
    ]);

    expect(result.pivot_levels).toHaveLength(1);
    expect(result.pivot_levels[0].r2).toBe(110);
    expect(result.pivot_levels[0].s2).toBe(90);
  });

  test("extracts 52W levels from 52w_high field", () => {
    const result = buildChartData("TEST", makeRawCandle(), [makeRawTrade({ "52w_high": 500 })]);

    expect(result.week52_levels).toHaveLength(1);
    expect(result.week52_levels[0]["52w_high"]).toBe(500);
  });

  test("prefers 52w_high_entry over 52w_high", () => {
    const result = buildChartData("TEST", makeRawCandle(), [
      makeRawTrade({ "52w_high": 500, "52w_high_entry": 600 }),
    ]);

    expect(result.week52_levels[0]["52w_high"]).toBe(600);
  });

  test("keeps one 52W level per date using the latest trade's value", () => {
    const result = buildChartData("TEST", makeRawCandle(), [
      makeRawTrade({ "52w_high": 500 }),
      makeRawTrade({ "52w_high": 510 }),
    ]);

    expect(result.week52_levels).toHaveLength(1);
    expect(result.week52_levels[0]["52w_high"]).toBe(510);
  });

  test("creates entry and exit trade markers", () => {
    const result = buildChartData("TEST", makeRawCandle(), [makeRawTrade()]);

    expect(result.trades).toHaveLength(2);
    expect(result.trades[0].type).toBe("entry");
    expect(result.trades[0].price).toBe(103);
    expect(result.trades[0].marker.symbol).toBe("triangle");
    expect(result.trades[0].marker.color).toBe(MARKER_ENTRY);

    expect(result.trades[1].type).toBe("exit");
    expect(result.trades[1].price).toBe(107);
    expect(result.trades[1].marker.symbol).toBe("circle");
  });

  test("uses correct exit marker colors", () => {
    const tpResult = buildChartData("TEST", makeRawCandle(), [makeRawTrade({ exit_reason: "TP" })]);
    const slResult = buildChartData("TEST", makeRawCandle(), [makeRawTrade({ exit_reason: "SL" })]);
    const eodResult = buildChartData("TEST", makeRawCandle(), [
      makeRawTrade({ exit_reason: "EOD" }),
    ]);

    expect(tpResult.trades[1].marker.color).toBe(MARKER_TP);
    expect(slResult.trades[1].marker.color).toBe(MARKER_SL);
    expect(eodResult.trades[1].marker.color).toBe(EXIT_COLORS.EOD);
  });

  test("defaults to cream for unknown exit reasons", () => {
    const result = buildChartData("TEST", makeRawCandle(), [
      makeRawTrade({ exit_reason: "UNKNOWN" as any }),
    ]);

    expect(result.trades[1].marker.color).toBe(EXIT_DEFAULT);
  });

  test("handles empty candles and trades", () => {
    const result = buildChartData(
      "EMPTY",
      {
        index: [],
        open: [],
        high: [],
        low: [],
        close: [],
        volume: [],
      },
      [],
    );

    expect(result.symbol).toBe("EMPTY");
    expect(result.candles).toHaveLength(0);
    expect(result.orb_zones).toHaveLength(0);
    expect(result.pivot_levels).toHaveLength(0);
    expect(result.week52_levels).toHaveLength(0);
    expect(result.trades).toHaveLength(0);
    expect(result.date_range).toEqual({ start: null, end: null });
  });

  test("skips a bar with no usable close instead of fabricating a candle at 0", () => {
    const candles = {
      index: ["2025-10-24T09:15:00"],
      open: [],
      high: [],
      low: [],
      close: [],
      volume: [],
    };
    const result = buildChartData("TEST", candles as any, []);

    expect(result.candles).toHaveLength(0);
  });

  test("index longer than open/high/low falls back to a flat candle at close", () => {
    const candles = makeRawCandle({
      index: [
        "2025-10-24T09:15:00",
        "2025-10-24T09:30:00",
        "2025-10-24T10:00:00",
      ],
      open: [100],
      high: [102],
      low: [99],
      close: [101, 103, 105],
      volume: [1000],
    });
    const result = buildChartData("TEST", candles, []);

    expect(result.candles).toHaveLength(3);
    expect(result.candles.map((c) => [c.open, c.high, c.low, c.close])).toEqual([
      [100, 102, 99, 101],
      [103, 103, 103, 103],
      [105, 105, 105, 105],
    ]);
    // No phantom zero-price bar: every candle stays a valid, drawable range.
    for (const candle of result.candles) {
      expect(candle.high).toBeGreaterThanOrEqual(candle.low);
      expect(candle.low).toBeGreaterThan(0);
    }
    expect(result.candles[1].volume).toBe(0);
  });

  test("treats NaN and Infinity prices as missing, never as candle prices", () => {
    const candles = makeRawCandle({
      index: ["2025-10-24T09:15:00", "2025-10-24T09:30:00"],
      open: [Number.NaN, 101],
      high: [Number.POSITIVE_INFINITY, 104],
      low: [99, Number.NEGATIVE_INFINITY],
      close: [101, 103],
      volume: [Number.NaN, 2000],
    });
    const result = buildChartData("TEST", candles, []);

    expect(result.candles).toHaveLength(2);
    expect(result.candles[0]).toMatchObject({ open: 101, high: 101, low: 101, close: 101, volume: 0 });
    // A partially-missing bar is a doji at close, even when open is present.
    expect(result.candles[1]).toMatchObject({ open: 103, high: 103, low: 103, close: 103, volume: 2000 });
  });

  test("assigns incrementing trade_id", () => {
    const result = buildChartData("TEST", makeRawCandle(), [
      makeRawTrade(),
      makeRawTrade({ entry_time: "2025-10-24T09:30:00" }),
    ]);

    expect(result.trades[0].trade_id).toBe(1);
    expect(result.trades[1].trade_id).toBe(1);
    expect(result.trades[2].trade_id).toBe(2);
    expect(result.trades[3].trade_id).toBe(2);
  });
});

describe("chartTradesToTrades", () => {
  test("filters to entry markers only", () => {
    const chartTrades = [
      makeChartTrade({ type: "entry", trade_id: 1 }),
      makeChartTrade({ type: "exit", trade_id: 1 }),
      makeChartTrade({ type: "entry", trade_id: 2 }),
      makeChartTrade({ type: "exit", trade_id: 2 }),
    ];

    const result = chartTradesToTrades(chartTrades);
    expect(result).toHaveLength(2);
  });

  test("maps trade data correctly", () => {
    const ct = makeChartTrade();
    (ct.trade as unknown as Record<string, unknown>).sl_price = 99;
    (ct.trade as unknown as Record<string, unknown>).tp_price = 105;
    (ct.trade as unknown as Record<string, unknown>).pattern_id = "bear_flag";
    (ct.trade as unknown as Record<string, unknown>).pattern_name = "Bear Flag";
    (ct.trade as unknown as Record<string, unknown>).matched_patterns = ["bear_flag"];
    (ct.trade as unknown as Record<string, unknown>).matched_pattern_names = ["Bear Flag"];
    (ct.trade as unknown as Record<string, unknown>).match_mode = "any";
    (ct.trade as unknown as Record<string, unknown>).signal_date = "2025-10-23";
    const result = chartTradesToTrades([ct]);

    expect(result[0].sl_price).toBe(99);
    expect(result[0].tp_price).toBe(105);
    expect(result[0].entry_price).toBe(103);
    expect(result[0].exit_price).toBe(107);
    expect(result[0].quantity).toBe(10);
    expect(result[0].gross_pnl).toBe(40);
    expect(result[0].net_pnl).toBe(35);
    expect(result[0].exit_reason).toBe("TP");
    expect(result[0].hold_duration_minutes).toBe(30);
    expect(result[0].date).toBe("2025-10-24");
    expect(result[0].pattern_name).toBe("Bear Flag");
    expect(result[0].matched_pattern_names).toEqual(["Bear Flag"]);
    expect(result[0].match_mode).toBe("any");
    expect(result[0].signal_date).toBe("2025-10-23");
  });

  test("defaults gross_pnl_pct to 0 when undefined", () => {
    const chartTrade = makeChartTrade();
    delete (chartTrade.trade as any).gross_pnl_pct;
    const result = chartTradesToTrades([chartTrade]);

    expect(result[0].gross_pnl_pct).toBe(0);
  });

  test("returns empty array for no entries", () => {
    const result = chartTradesToTrades([makeChartTrade({ type: "exit", trade_id: 1 })]);

    expect(result).toHaveLength(0);
  });

  test("returns empty array for empty input", () => {
    expect(chartTradesToTrades([])).toHaveLength(0);
  });

  test("merges entry+exit marker prices and canonical trade_list fields", () => {
    const markers = [
      { trade_id: 1, type: "entry", time: "2026-10-28T11:00", date: "2026-10-28", price: 678.8, trade: {} },
      { trade_id: 1, type: "exit", time: "2026-10-28T11:40", date: "2026-10-28", price: 681.05, trade: {} },
    ] as any[];
    const tradeList = [{
      entry_price: 678.8, exit_price: 681.05, entry_time: "2026-10-28T11:00",
      exit_time: "2026-10-28T11:40", quantity: 100, gross_pnl: 225, gross_pnl_pct: 0.33,
      trading_costs: 71.19, net_pnl: 153.81, net_pnl_pct: 0.23, exit_reason: "TRAIL",
      hold_duration_minutes: 40, date: "2026-10-28", side: "SHORT",
      capital: 100000, points: 2.25, sl_points: 6.79, tp_points: 13.58,
    }] as any[];

    const [row] = chartTradesToTrades(markers, tradeList);
    expect(row.entry_price).toBe(678.8);
    expect(row.exit_price).toBe(681.05);
    expect(row.quantity).toBe(100);
    expect(row.net_pnl).toBe(153.81);
    expect(row.side).toBe("SHORT");
    expect(row.exit_reason).toBe("TRAIL");
    expect(row.capital).toBe(100000);
    expect(row.points).toBe(2.25);
    expect(row.sl_points).toBe(6.79);
    expect(row.tp_points).toBe(13.58);
  });

  test("accepts flat raw trade rows without marker envelopes", () => {
    const [row] = chartTradesToTrades([makeRawTrade({ net_pnl: 35, capital: 50000 })] as any[]);
    expect(row.entry_price).toBe(103);
    expect(row.exit_price).toBe(107);
    expect(row.net_pnl).toBe(35);
    expect(row.capital).toBe(50000);
  });
});

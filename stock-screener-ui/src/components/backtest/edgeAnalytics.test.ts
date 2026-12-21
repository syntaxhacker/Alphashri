import { describe, expect, test } from "vitest";
import type { Trade } from "../../types/backtest";
import {
  backendEdgeBuckets,
  bestBucket,
  bestWorstBySymbol,
  bucketBy,
  canonicalExitLabel,
  EDGE_ALIASES,
  exitMixShares,
  exitMixFromStats,
  entryHour,
  entryWeekday,
  exitReasonEdge,
  holdEdge,
  hourEdge,
  sameEdgeBuckets,
  sideEdge,
  weekdayEdge,
  winRate,
  worstBucket,
} from "./edgeAnalytics";

function makeTrade(over: Partial<Trade> = {}): Trade {
  return {
    entry_price: 100,
    exit_price: 102,
    entry_time: "2026-02-16T09:30:00+05:30",
    exit_time: "2026-02-16T10:00:00+05:30",
    quantity: 10,
    gross_pnl: 20,
    gross_pnl_pct: 1,
    trading_costs: 2,
    net_pnl: 18,
    net_pnl_pct: 1.8,
    exit_reason: "TP",
    hold_duration_minutes: 30,
    date: "2026-02-16",
    ...over,
  } as Trade;
}

describe("bucketBy", () => {
  test("aggregates count, wins and net P&L, ordered by `order`", () => {
    const out = bucketBy(
      [makeTrade(), makeTrade({ net_pnl: -5 }), makeTrade({ net_pnl: 10 })],
      () => ({ key: "a", label: "A", order: 0 }),
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ count: 3, wins: 2, netPnl: 23 });
    expect(winRate(out[0])).toBeCloseTo(66.67, 1);
  });

  test("sorts by net P&L when requested", () => {
    const out = bucketBy(
      [makeTrade({ net_pnl: 5 }), makeTrade({ net_pnl: -5 })],
      (t) => ({ key: t.net_pnl >= 0 ? "win" : "loss", label: String(t.net_pnl), order: t.net_pnl }),
      true,
    );
    expect(out.map((b) => b.key)).toEqual(["win", "loss"]);
  });

  test("skips missing/non-finite nets and coerces numeric strings once", () => {
    const out = bucketBy(
      [
        makeTrade({ net_pnl: undefined as never }),
        makeTrade({ net_pnl: Number.NaN }),
        makeTrade({ net_pnl: null as never }),
        makeTrade({ net_pnl: "" as never }),
        makeTrade({ net_pnl: "10" as never }),
        makeTrade({ net_pnl: 5 }),
      ],
      () => ({ key: "a", label: "A", order: 0 }),
    );
    // null/"" are unknown, not breakeven: they add no count and no 0-P&L bucket.
    // NaN/undefined never reach the sum (no ₹NaN), and "10" adds 10, not "10".
    expect(out[0]).toMatchObject({ count: 2, wins: 2, netPnl: 15 });
    expect(out[0].breakeven).toBe(0);
    expect(Number.isFinite(out[0].netPnl)).toBe(true);
  });
});

describe("time parsing (IST)", () => {
  test("entryHour handles +05:30 offset", () => {
    expect(entryHour(makeTrade({ entry_time: "2026-02-16T09:30:00+05:30" }))).toBe(9);
  });

  test("entryHour converts UTC to IST", () => {
    expect(entryHour(makeTrade({ entry_time: "2026-02-16T03:45:00Z" }))).toBe(9);
  });

  test("entryHour handles space-separated IST string", () => {
    expect(entryHour(makeTrade({ entry_time: "2026-02-16 14:05:00" }))).toBe(14);
  });

  test("entryWeekday resolves the IST weekday", () => {
    expect(entryWeekday(makeTrade({ entry_time: "2026-02-16T09:30:00+05:30" }))).toBe("Mon");
  });

  test("date-only stamps parse as IST midnight instead of Invalid Date", () => {
    const t = makeTrade({ entry_time: "2026-02-16" });
    expect(entryHour(t)).toBe(0);
    expect(entryWeekday(t)).toBe("Mon");
    expect(hourEdge([t]).map((b) => b.label)).toEqual(["00–01"]);
  });
});

describe("edge groupings", () => {
  test("hourEdge buckets by IST hour with range labels", () => {
    const out = hourEdge([
      makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 10 }),
      makeTrade({ entry_time: "2026-02-16T09:50:00+05:30", net_pnl: -4 }),
      makeTrade({ entry_time: "2026-02-16T13:10:00+05:30", net_pnl: 7 }),
    ]);
    expect(out.map((b) => b.label)).toEqual(["09–10", "13–14"]);
    expect(out[0]).toMatchObject({ count: 2, netPnl: 6 });
  });

  test("weekdayEdge ordered Mon→Sun", () => {
    const out = weekdayEdge([
      makeTrade({ entry_time: "2026-02-17T09:30:00+05:30" }), // Tue
      makeTrade({ entry_time: "2026-02-16T09:30:00+05:30" }), // Mon
    ]);
    expect(out.map((b) => b.label)).toEqual(["Mon", "Tue"]);
  });

  test("holdEdge buckets durations", () => {
    const out = holdEdge([
      makeTrade({ hold_duration_minutes: 5 }),
      makeTrade({ hold_duration_minutes: 40 }),
      makeTrade({ hold_duration_minutes: 120 }),
      makeTrade({ hold_duration_minutes: 400 }),
    ]);
    expect(out.map((b) => b.label)).toEqual(["<15m", "15–60m", "1–4h", ">4h"]);
    expect(out.map((b) => b.count)).toEqual([1, 1, 1, 1]);
  });

  test("sideEdge defaults to Long when side is absent", () => {
    const out = sideEdge([makeTrade(), makeTrade({ side: "SHORT" } as never)]);
    expect(out.map((b) => b.label)).toEqual(["Long", "Short"]);
  });

  test("sideEdge canonicalises BUY/SELL/LONG/SHORT/absent to Long/Short", () => {
    const out = sideEdge([
      makeTrade({ side: "BUY", net_pnl: 10 }),
      makeTrade({ side: "LONG", net_pnl: -5 }),
      makeTrade({ net_pnl: 0 }),
      makeTrade({ side: "SELL", net_pnl: -3 }),
      makeTrade({ side: "SHORT", net_pnl: 20 }),
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ key: "LONG", label: "Long", count: 3, wins: 1, losses: 1, breakeven: 1, netPnl: 5 });
    expect(out[1]).toMatchObject({ key: "SHORT", label: "Short", count: 2, wins: 1, losses: 1, breakeven: 0, netPnl: 17 });
  });

  test("exitReasonEdge ranks by net P&L", () => {
    const out = exitReasonEdge([
      makeTrade({ exit_reason: "SL", net_pnl: -30 }),
      makeTrade({ exit_reason: "TP", net_pnl: 50 }),
    ]);
    expect(out.map((b) => b.label)).toEqual(["TP", "SL"]);
  });

  test("exitReasonEdge uses the same canonical exit families as the exit mix", () => {
    const out = exitReasonEdge([
      makeTrade({ exit_reason: "TRAILING_STOP", net_pnl: 10 }),
      makeTrade({ exit_reason: "trailing", net_pnl: -5 }),
      makeTrade({ exit_reason: "MAX_HOLD", net_pnl: 3 }),
      makeTrade({ exit_reason: "UNKNOWN", net_pnl: 1 }),
      makeTrade({ exit_reason: undefined as never, net_pnl: 2 }),
    ]);
    expect(out.map((b) => b.label)).toEqual(["Trailing stop", "Max hold", "EOD"]);
    expect(out[0]).toMatchObject({ count: 2, netPnl: 5 });
    expect(out[2]).toMatchObject({ count: 2, netPnl: 3 });
  });
});

describe("sameEdgeBuckets", () => {
  test("treats equal rows as one value and any changed field as a new one", () => {
    const a = [{ key: "09", label: "09–10", count: 2, wins: 1, losses: 1, netPnl: 10 }];
    expect(sameEdgeBuckets(a, [{ ...a[0] }])).toBe(true);
    expect(sameEdgeBuckets(a, a)).toBe(true);
    expect(sameEdgeBuckets(a, [{ ...a[0], netPnl: 11 }])).toBe(false);
    expect(sameEdgeBuckets(a, [{ ...a[0], key: "10" }])).toBe(false);
    expect(sameEdgeBuckets(a, [{ ...a[0], expectancy: 1 }])).toBe(false);
    expect(sameEdgeBuckets(a, [])).toBe(false);
  });
});

describe("breakeven handling", () => {
  test("bucketBy counts losses separately and winRate excludes breakeven", () => {
    const out = bucketBy(
      [makeTrade({ net_pnl: 10 }), makeTrade({ net_pnl: -5 }), makeTrade({ net_pnl: 0 })],
      () => ({ key: "a", label: "A", order: 0 }),
    );
    expect(out[0]).toMatchObject({ count: 3, wins: 1, losses: 1, breakeven: 1, netPnl: 5 });
    expect(winRate(out[0])).toBeCloseTo(50, 1);
  });

  test("winRate of an all-breakeven bucket is unknowable (null)", () => {
    expect(winRate({ key: "a", label: "A", count: 2, wins: 0, losses: 0, netPnl: 0 })).toBeNull();
  });

  test("winRate derives losses from breakeven when losses is absent", () => {
    // wins 2, breakeven 1 of 5 => losses 2 => 2/(2+2), not 2/5.
    expect(winRate({ key: "a", label: "A", count: 5, wins: 2, breakeven: 1, netPnl: 0 })).toBe(50);
  });

  test("winRate is null when the split is unknowable (no breakeven/losses)", () => {
    expect(winRate({ key: "a", label: "A", count: 4, wins: 1, netPnl: 0 })).toBeNull();
  });

  test("winRate prefers the backend win_rate_pct over a wins/count derivation", () => {
    expect(winRate({ key: "a", label: "A", count: 5, wins: 1, winRatePct: 40, netPnl: 0 })).toBe(40);
    expect(winRate({ key: "a", label: "A", winRatePct: 75, netPnl: 0 })).toBe(75);
  });
});

describe("backendEdgeBuckets (stats.edge, optional)", () => {
  test("normalises a dimension map with backend field spellings", () => {
    const stats = {
      edge: {
        byHour: [
          { key: "09", label: "09–10", count: 4, wins: 3, losses: 1, net_pnl: 120 },
          { key: "13", label: "13–14", count: 2, wins: 0, losses: 2, netPnl: -40 },
        ],
      },
    };
    const out = backendEdgeBuckets(stats, EDGE_ALIASES.hour);
    expect(out).toEqual([
      { key: "09", label: "09–10", count: 4, wins: 3, losses: 1, netPnl: 120 },
      { key: "13", label: "13–14", count: 2, wins: 0, losses: 2, netPnl: -40 },
    ]);
    expect(winRate(out![0])).toBe(75);
  });

  test("carries breakeven and losses from canonical backend buckets", () => {
    const stats = {
      edge: {
        bySide: [
          { key: "LONG", label: "Long", count: 5, wins: 2, losses: 2, breakeven: 1, net_pnl: 40 },
        ],
      },
    };
    const out = backendEdgeBuckets(stats, EDGE_ALIASES.side);
    expect(out).toEqual([
      { key: "LONG", label: "Long", count: 5, wins: 2, losses: 2, breakeven: 1, netPnl: 40 },
    ]);
    expect(winRate(out![0])).toBe(50);
  });

  test("preserves backend profit_factor (incl. null = infinite) and expectancy", () => {
    const stats = {
      edge: {
        byHour: [
          { key: "09", label: "09–10", count: 4, wins: 4, losses: 0, breakeven: 0, net_pnl: 120, profit_factor: null, expectancy: 30 },
          { key: "13", label: "13–14", count: 2, wins: 1, losses: 1, breakeven: 0, net_pnl: -40, profit_factor: 0.5, expectancy: -20 },
          { key: "14", label: "14–15", count: 1, wins: 0, losses: 1, breakeven: 0, net_pnl: -10, profit_factor: "bad", expectancy: "bad" },
        ],
      },
    };
    const out = backendEdgeBuckets(stats, EDGE_ALIASES.hour);
    // null PF is a value (infinite), not absence — must survive as an own property.
    expect(out![0]).toHaveProperty("profitFactor", null);
    expect(out![0]).toMatchObject({ expectancy: 30 });
    expect(out![1]).toMatchObject({ profitFactor: 0.5, expectancy: -20 });
    // Garbage values are dropped, not coerced.
    expect(out![2]).not.toHaveProperty("profitFactor");
    expect(out![2]).not.toHaveProperty("expectancy");
  });

  test("derives losses when a backend bucket has breakeven_trades but no losses", () => {
    const stats = {
      edge: {
        bySide: [
          { key: "LONG", label: "Long", count: 5, wins: 2, breakeven_trades: 1, net_pnl: 40 },
        ],
      },
    };
    const out = backendEdgeBuckets(stats, EDGE_ALIASES.side);
    expect(out).toEqual([
      { key: "LONG", label: "Long", count: 5, wins: 2, losses: 2, breakeven: 1, netPnl: 40 },
    ]);
    expect(winRate(out![0])).toBe(50);
  });

  test("preserves win_rate_pct and leaves omitted count/wins absent", () => {
    const stats = {
      edge: {
        bySide: [
          { key: "LONG", label: "Long", count: 4, wins: 1, losses: 3, net_pnl: 10, win_rate_pct: 25 },
          { key: "SHORT", label: "Short", net_pnl: -5, win_rate_pct: 60 },
          { key: "FLAT", label: "Flat", net_pnl: 0 },
        ],
      },
    };
    const out = backendEdgeBuckets(stats, EDGE_ALIASES.side)!;
    expect(out[0]).toMatchObject({ winRatePct: 25 });
    expect(winRate(out[0])).toBe(25);
    // Omitted count/wins stay absent instead of becoming a confident 0%.
    expect(out[1]).not.toHaveProperty("count");
    expect(out[1]).not.toHaveProperty("wins");
    expect(winRate(out[1])).toBe(60);
    expect(out[2]).not.toHaveProperty("count");
    expect(out[2]).not.toHaveProperty("wins");
    expect(winRate(out[2])).toBeNull();
  });

  test("returns null when stats.edge is absent or the dimension is missing", () => {
    expect(backendEdgeBuckets(undefined, EDGE_ALIASES.hour)).toBeNull();
    expect(backendEdgeBuckets({}, EDGE_ALIASES.hour)).toBeNull();
    expect(backendEdgeBuckets({ edge: { bySide: [] } }, EDGE_ALIASES.hour)).toBeNull();
  });

  test("returns [] (not null) when the dimension is present but empty", () => {
    // Authoritative empty: BE present = canonical, so no bucketBy fallback.
    expect(backendEdgeBuckets({ edge: { by_side: [] } }, EDGE_ALIASES.side)).toEqual([]);
    expect(
      backendEdgeBuckets(
        {
          edge: {
            bySide: [],
            byHour: [{ key: "09", label: "09–10", count: 1, wins: 1, losses: 0, net_pnl: 10 }],
          },
        },
        EDGE_ALIASES.side,
      ),
    ).toEqual([]);
    // Camel alias wins over snake even when the camel value is empty.
    expect(
      backendEdgeBuckets(
        {
          edge: {
            bySide: [],
            by_side: [{ key: "LONG", label: "Long", count: 1, wins: 1, losses: 0, net_pnl: 5 }],
          },
        },
        EDGE_ALIASES.side,
      ),
    ).toEqual([]);
  });

  test("still returns null when the dimension is absent from a present stats.edge", () => {
    expect(
      backendEdgeBuckets(
        { edge: { byHour: [{ key: "09", label: "09–10", count: 1, wins: 1, losses: 0, net_pnl: 10 }] } },
        EDGE_ALIASES.side,
      ),
    ).toBeNull();
    expect(backendEdgeBuckets({ edge: {} }, EDGE_ALIASES.side)).toBeNull();
  });
});

describe("best/worst bucket", () => {
  test("picks extremes only when sign matches", () => {
    const buckets = [
      { key: "a", label: "A", count: 1, wins: 1, netPnl: 10 },
      { key: "b", label: "B", count: 1, wins: 0, netPnl: -5 },
    ];
    expect(bestBucket(buckets)?.key).toBe("a");
    expect(worstBucket(buckets)?.key).toBe("b");
    expect(bestBucket([{ key: "n", label: "N", count: 1, wins: 0, netPnl: -1 }])).toBeNull();
    expect(worstBucket([{ key: "p", label: "P", count: 1, wins: 1, netPnl: 1 }])).toBeNull();
  });
});

describe("bestWorstBySymbol (R51)", () => {
  test("aggregates net per symbol and picks extremes", () => {
    const { best, worst } = bestWorstBySymbol([
      { symbol: "NETWEB", net_pnl: 100 },
      { symbol: "NETWEB", net_pnl: 50 },
      { symbol: "SBILIFE", net_pnl: -80 },
      { symbol: "SBILIFE", net_pnl: -20 },
      { symbol: "TCS", net_pnl: 10 },
      { symbol: "", net_pnl: 999 },
      { symbol: "INFY" },
    ]);
    expect(best).toEqual({ symbol: "NETWEB", count: 2, netPnl: 150 });
    expect(worst).toEqual({ symbol: "SBILIFE", count: 2, netPnl: -100 });
  });

  test("empty pooled input yields nulls", () => {
    expect(bestWorstBySymbol([])).toEqual({ best: null, worst: null });
  });

  test("null/empty nets are unknown, never a zero-P&L contributor", () => {
    // Number(null)/Number("") are 0: without the guard NULLONLY would become
    // the "best" symbol and MIXED would count two trades.
    const nullOnly = bestWorstBySymbol([
      { symbol: "NULLONLY", net_pnl: null },
      { symbol: "LOSS", net_pnl: -2 },
    ]);
    expect(nullOnly.best).toEqual({ symbol: "LOSS", count: 1, netPnl: -2 });
    expect(nullOnly.worst).toEqual({ symbol: "LOSS", count: 1, netPnl: -2 });

    const mixed = bestWorstBySymbol([
      { symbol: "MIXED", net_pnl: null },
      { symbol: "MIXED", net_pnl: "" },
      { symbol: "MIXED", net_pnl: -5 },
    ]);
    expect(mixed.worst).toEqual({ symbol: "MIXED", count: 1, netPnl: -5 });
  });
});

describe("canonicalExitLabel", () => {
  test("maps known families, missing and UNKNOWN to one label set", () => {
    expect(canonicalExitLabel("TP_HIT")).toBe("TP");
    expect(canonicalExitLabel("SL")).toBe("SL");
    expect(canonicalExitLabel("trailing_stop")).toBe("Trailing stop");
    expect(canonicalExitLabel("TRAIL")).toBe("Trailing stop");
    expect(canonicalExitLabel("MAX_HOLD")).toBe("Max hold");
    expect(canonicalExitLabel("EOD_15:15")).toBe("EOD");
    expect(canonicalExitLabel(undefined)).toBe("EOD");
    expect(canonicalExitLabel("")).toBe("EOD");
    expect(canonicalExitLabel("UNKNOWN")).toBe("EOD");
    expect(canonicalExitLabel("custom_x")).toBe("CUSTOM_X");
  });
});

describe("exitMixFromStats (R54)", () => {
  test("normalizes cross-family exit keys into canonical order", () => {
    expect(
      exitMixFromStats({
        exits: { TP: 3, SL: 4, EOD: 20, TRAILING_STOP: 1, MAX_HOLD: 2, CUSTOM_X: 5, tp: 1 },
      }),
    ).toEqual([
      { label: "TP", count: 4 },
      { label: "SL", count: 4 },
      { label: "EOD", count: 20 },
      { label: "Trailing stop", count: 1 },
      { label: "Max hold", count: 2 },
      { label: "CUSTOM_X", count: 5 },
    ]);
  });

  test("absent/empty exits yield null (omit surface)", () => {
    expect(exitMixFromStats(null)).toBeNull();
    expect(exitMixFromStats({})).toBeNull();
    expect(exitMixFromStats({ exits: {} })).toBeNull();
    expect(exitMixFromStats({ exits: { TP: 0 } })).toBeNull();
  });
});

describe("exitMixShares", () => {
  test("normalises counts to percentages and empties a zero total", () => {
    expect(
      exitMixShares([
        { label: "TP", count: 3 },
        { label: "SL", count: 1 },
      ]),
    ).toEqual([
      { label: "TP", count: 3, pct: 75 },
      { label: "SL", count: 1, pct: 25 },
    ]);
    expect(exitMixShares(null)).toEqual([]);
    expect(exitMixShares([{ label: "TP", count: 0 }])).toEqual([]);
  });
});

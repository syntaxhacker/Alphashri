import { describe, expect, it } from "vitest";
import {
  canonicalNet,
  numField,
  parseTradeTimeMs,
  tradePnlInExitOrder,
  tradeSortTime,
  type TradeLike,
} from "./tradePnl";

function trade(over: TradeLike = {}): TradeLike {
  return { symbol: "X", ...over };
}

describe("parseTradeTimeMs", () => {
  it("treats naive timestamps as IST wall time", () => {
    const expected = Date.parse("2026-01-05T10:00:00+05:30");
    expect(parseTradeTimeMs("2026-01-05T10:00:00")).toBe(expected);
    expect(parseTradeTimeMs("2026-01-05 10:00:00")).toBe(expected);
  });

  it("treats date-only stamps as IST midnight", () => {
    expect(parseTradeTimeMs("2026-01-05")).toBe(
      Date.parse("2026-01-05T00:00:00+05:30"),
    );
  });

  it("respects an explicit Z or offset", () => {
    expect(parseTradeTimeMs("2026-01-05T04:30:00Z")).toBe(
      Date.parse("2026-01-05T04:30:00Z"),
    );
    expect(parseTradeTimeMs("2026-01-05T10:00:00+05:30")).toBe(
      Date.parse("2026-01-05T04:30:00Z"),
    );
  });

  it("returns null for empty or unparseable stamps", () => {
    expect(parseTradeTimeMs("")).toBeNull();
    expect(parseTradeTimeMs("   ")).toBeNull();
    expect(parseTradeTimeMs("not-a-date")).toBeNull();
    expect(parseTradeTimeMs("2026-13-40")).toBeNull();
  });
});

describe("numField", () => {
  it("reads finite numbers and numeric strings", () => {
    expect(numField(trade({ value: 12.5 }), "value")).toBe(12.5);
    expect(numField(trade({ value: "12.5" }), "value")).toBe(12.5);
    expect(numField(trade({ value: 0 }), "value")).toBe(0);
  });

  it("rejects empty, non-numeric and non-finite values", () => {
    expect(numField(trade({ value: "" }), "value")).toBeUndefined();
    expect(numField(trade({ value: "   " }), "value")).toBeUndefined();
    expect(numField(trade({ value: "abc" }), "value")).toBeUndefined();
    expect(numField(trade({ value: Infinity }), "value")).toBeUndefined();
    expect(numField(trade({ value: Number.NaN }), "value")).toBeUndefined();
    expect(numField(trade({ value: null }), "value")).toBeUndefined();
    expect(numField(trade(), "value")).toBeUndefined();
  });
});

describe("tradeSortTime", () => {
  it("prefers exit -> exit_date -> entry -> entry_date", () => {
    const all = {
      exit_time: "exit-time",
      exit_date: "exit-date",
      entry_time: "entry-time",
      entry_date: "entry-date",
    };
    expect(tradeSortTime(all)).toBe("exit-time");
    expect(tradeSortTime({ ...all, exit_time: "" })).toBe("exit-date");
    expect(tradeSortTime({ ...all, exit_time: undefined, exit_date: " " })).toBe(
      "entry-time",
    );
    expect(tradeSortTime({ entry_date: "entry-date" })).toBe("entry-date");
    expect(tradeSortTime({})).toBe("");
  });
});

describe("tradePnlInExitOrder", () => {
  it("sorts by exit time and keeps untimed trades in input order at the tail", () => {
    expect(
      tradePnlInExitOrder([
        { symbol: "untimed-a", net_pnl: 1 },
        { symbol: "late", exit_time: "2026-01-02T10:00:00", net_pnl: 2 },
        { symbol: "untimed-b", net_pnl: 3 },
        { symbol: "early", exit_time: "2026-01-01T10:00:00", net_pnl: 4 },
      ]),
    ).toEqual([4, 2, 1, 3]);
  });

  it("keeps input order for equal timestamps", () => {
    expect(
      tradePnlInExitOrder([
        { exit_time: "2026-01-01T10:00:00", net_pnl: 10 },
        { exit_time: "2026-01-01T10:00:00", net_pnl: 20 },
      ]),
    ).toEqual([10, 20]);
  });

  it("skips trades with no readable P&L", () => {
    expect(
      tradePnlInExitOrder([
        { net_pnl: Number.NaN },
        {},
        { net_pnl: 5 },
      ]),
    ).toEqual([5]);
  });
});

describe("canonicalNet", () => {
  it("uses gross - costs when costs are included", () => {
    expect(
      canonicalNet({ gross_pnl: 1000, trading_costs: 100, net_pnl: 900 }, true),
    ).toBe(900);
  });

  it("falls back to net when gross is missing", () => {
    expect(canonicalNet({ trading_costs: 100, net_pnl: 900 }, true)).toBe(900);
    expect(canonicalNet({ net_pnl: 900 }, true)).toBe(900);
  });

  it("treats missing costs as zero", () => {
    expect(canonicalNet({ gross_pnl: 1000, net_pnl: 900 }, true)).toBe(1000);
  });

  it("uses gross when costs are excluded", () => {
    expect(
      canonicalNet({ gross_pnl: 1000, trading_costs: 100, net_pnl: 900 }, false),
    ).toBe(1000);
    expect(canonicalNet({ net_pnl: 900 }, false)).toBe(900);
  });

  it("prefers stored net when the cost mode is unknown, else gross - costs", () => {
    expect(
      canonicalNet({ gross_pnl: 1000, trading_costs: 100, net_pnl: 900 }, undefined),
    ).toBe(900);
    expect(canonicalNet({ gross_pnl: 1000, trading_costs: 100 }, undefined)).toBe(
      900,
    );
  });

  it("returns undefined when no P&L field is readable", () => {
    expect(canonicalNet({}, true)).toBeUndefined();
    expect(canonicalNet({ symbol: "X" }, false)).toBeUndefined();
    expect(canonicalNet({ net_pnl: Number.NaN }, undefined)).toBeUndefined();
  });
});

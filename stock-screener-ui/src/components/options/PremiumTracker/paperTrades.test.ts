// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from "vitest";
import { loadPaperTrades, savePaperTrades, newPaperTrade, todaySessionDate, tradePnl, tradePnlPct } from "./paperTrades";

beforeEach(() => {
  localStorage.clear();
});

describe("todaySessionDate", () => {
  it("keys a daily bar at 18:30Z to the next IST session", () => {
    expect(todaySessionDate(Date.parse("2026-11-16T18:30:00Z"))).toBe("2026-11-17");
  });

  it("keeps an intraday IST bar on its own session date", () => {
    expect(todaySessionDate(Date.parse("2026-11-17T09:20:00+05:30"))).toBe("2026-11-17");
  });
});

describe("paperTrades store", () => {
  it("round-trips trades through localStorage", () => {
    const trade = newPaperTrade({
      date: "2026-09-28",
      underlying: "NIFTY",
      side: "CE",
      strike: 23150,
      qty: 65,
      entry: 90,
      note: "morning breakout",
    });
    expect(trade.exit).toBeNull();
    savePaperTrades([trade]);
    expect(loadPaperTrades()).toHaveLength(1);
  });

  it("returns empty array on corrupt storage", () => {
    localStorage.setItem("premium-paper-trades", "not-json{{{");
    expect(loadPaperTrades()).toEqual([]);
  });

  it("computes rupee and percent pnl", () => {
    const trade = { ...newPaperTrade({
      date: "2026-09-28", underlying: "NIFTY" as const, side: "CE" as const,
      strike: 23150, qty: 65, entry: 100, note: "",
    }), exit: 150 };
    expect(tradePnl(trade)).toBe(3250);
    expect(tradePnlPct(trade)).toBe(50);
  });

  it("returns null pnl for open trades", () => {
    const trade = newPaperTrade({
      date: "2026-09-28", underlying: "BANKNIFTY", side: "PE",
      strike: 55600, qty: 15, entry: 250, note: "",
    });
    expect(tradePnl(trade)).toBeNull();
    expect(tradePnlPct(trade)).toBeNull();
  });

  it("computes long PE pnl with buy economics", () => {
    const trade = { ...newPaperTrade({
      date: "2026-09-28", underlying: "BANKNIFTY" as const, side: "PE" as const,
      strike: 55600, qty: 15, entry: 250, note: "",
    }), exit: 200 };
    expect(tradePnl(trade)).toBe(-750);
    expect(tradePnlPct(trade)).toBe(-20);
  });

  it("defaults direction to buy and carries an explicit sell through", () => {
    const long = newPaperTrade({
      date: "2026-09-28", underlying: "NIFTY", side: "CE", strike: 23150, qty: 65, entry: 100, note: "",
    });
    expect(long.direction).toBe("buy");
    const short = newPaperTrade({
      date: "2026-09-28", underlying: "NIFTY", side: "CE", strike: 23150, qty: 65, entry: 100, note: "",
      direction: "sell",
    });
    expect(short.direction).toBe("sell");
  });

  it("flips pnl sign for a sell fill (premium collected decays = profit)", () => {
    const base = newPaperTrade({
      date: "2026-09-28", underlying: "NIFTY", side: "CE", strike: 23150, qty: 65, entry: 100, note: "",
      direction: "sell",
    });
    const win = { ...base, exit: 80 };
    expect(tradePnl(win)).toBe(1300);
    expect(tradePnlPct(win)).toBe(20);
    const loss = { ...base, exit: 150 };
    expect(tradePnl(loss)).toBe(-3250);
    expect(tradePnlPct(loss)).toBe(-50);
  });

  it("treats a legacy record with no direction field as a buy", () => {
    const legacy = {
      id: "legacy-1", date: "2026-09-28", underlying: "NIFTY", side: "CE",
      strike: 23150, qty: 65, entry: 100, exit: 150, note: "",
      conviction: "MEDIUM", plan: "", review: "",
    } as ReturnType<typeof newPaperTrade>;
    expect(legacy.direction).toBeUndefined();
    expect(tradePnl(legacy)).toBe(3250);
    expect(tradePnlPct(legacy)).toBe(50);
  });

  it("backfills direction buy when loading a legacy stored record", () => {
    localStorage.setItem("premium-paper-trades", JSON.stringify([
      {
        id: "legacy-1", date: "2026-09-28", underlying: "NIFTY", side: "PE",
        strike: 23150, qty: 50, entry: 100, exit: null, note: "",
      },
    ]));
    const loaded = loadPaperTrades();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].direction).toBe("buy");
  });

  it("returns null pct (never Infinity) when entry is zero or negative", () => {
    const base = newPaperTrade({
      date: "2026-09-28", underlying: "NIFTY", side: "CE", strike: 23150, qty: 65, entry: 0, note: "",
    });
    const zeroEntry = { ...base, exit: 50 };
    expect(tradePnl(zeroEntry)).toBe(3250);
    expect(tradePnlPct(zeroEntry)).toBeNull();
    const negativeEntry = { ...base, entry: -10, exit: 50 };
    expect(tradePnlPct(negativeEntry)).toBeNull();
  });
});

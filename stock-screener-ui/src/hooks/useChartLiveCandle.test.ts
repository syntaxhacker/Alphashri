// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSignal } from "solid-js";
import { renderSolidHook } from "../test-utils/solidRenderHook";
import {
  applyLiveCandle,
  candleBucketRolled,
  isExchangeOpen,
  liveBucketTimestamp,
  quoteDelayLabel,
  useChartLiveCandle,
} from "./useChartLiveCandle";
import { toEpochMs } from "@/utils/chart/time";
import type { ChartCandle } from "@/types/chartPatterns";

const IST = "Asia/Kolkata";

const hub = vi.hoisted(() => ({
  acquire: vi.fn(),
  release: vi.fn(),
  setRows: null as null | ((rows: unknown[]) => void),
  setMode: null as null | ((mode: string | null) => void),
  setAsOf: null as null | ((asOf: string) => void),
}));

// Fake exchange clock: the hook's session gate reads these, and a test flips
// them to model the market opening/closing while the chart stays mounted.
const clock = vi.hoisted(() => ({ india: true, us: true }));

// Counts symbol normalisation so the row lookup can be proven linear vs O(1)
// by call count instead of wall time. Behaviour is the real implementation.
const tv = vi.hoisted(() => ({ normalizeCalls: 0 }));

vi.mock("@/state/holidays", () => ({ isMarketOpenNow: () => clock.india }));
vi.mock("@/utils/marketClock", () => ({ isUsMarketOpen: () => clock.us }));
vi.mock("@/config/tvSymbols", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/tvSymbols")>();
  return {
    ...actual,
    normalizeSymbol: (symbol: string) => {
      tv.normalizeCalls += 1;
      return actual.normalizeSymbol(symbol);
    },
  };
});

vi.mock("@/components/window/panels/marketSnapshotHub", async () => {
  const { createSignal } = await import("solid-js");
  const [rows, setRows] = createSignal<unknown[]>([]);
  const [mode, setMode] = createSignal<string | null>(null);
  const [asOf, setAsOf] = createSignal("2026-12-21T13:30:00+05:30");
  hub.setRows = setRows as (rows: unknown[]) => void;
  hub.setMode = setMode;
  hub.setAsOf = setAsOf;
  const entry = {
    hook: {
      rows,
      asOf,
      snapshot: () => null,
      updateMode: mode,
    },
    refs: 1,
    dispose: () => {},
  };
  hub.acquire.mockImplementation(() => entry);
  return {
    acquireMarketSnapshot: hub.acquire,
    releaseMarketSnapshot: hub.release,
  };
});

function renderLiveHook(
  overrides: {
    market?: "india" | "usa";
    exchange?: "NSE" | "BSE" | null;
    symbol?: string;
  } = {},
) {
  const [symbol] = createSignal(overrides.symbol ?? "RELIANCE");
  const [replay, setReplay] = createSignal(false);
  const [marketOpen, setMarketOpen] = createSignal(true);
  const view = renderSolidHook(() =>
    useChartLiveCandle({
      symbol,
      market: () => overrides.market ?? "india",
      replay,
      marketOpen,
      exchange: () => overrides.exchange ?? null,
    }),
  );
  return { ...view, setReplay, setMarketOpen };
}

beforeEach(() => {
  vi.clearAllMocks();
  clock.india = true;
  clock.us = true;
  hub.setRows?.([]);
  hub.setMode?.(null);
  hub.setAsOf?.("2026-12-21T13:30:00+05:30");
  tv.normalizeCalls = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useChartLiveCandle", () => {
  it("acquires the shared hub stream-only entry and exposes the symbol's LTP", () => {
    const view = renderLiveHook();
    expect(hub.acquire).toHaveBeenCalledWith("all_equity", { streamOnly: true });
    expect(view.result.current.quote()).toBeNull();

    hub.setRows?.([
      { symbol: "TCS", close: 3500, change: 0.8 },
      { symbol: "RELIANCE", close: 2901.5, change: 1.25 },
    ]);
    expect(view.result.current.quote()).toEqual({
      symbol: "RELIANCE",
      ltp: 2901.5,
      changePct: 1.25,
      asOf: "2026-12-21T13:30:00+05:30",
      delayLabel: "TV delayed",
    });
    expect(view.result.current.active()).toBe(true);
    view.unmount();
    expect(hub.release).toHaveBeenCalledTimes(1);
  });

  it("matches exchange-decorated row symbols to the bare chart ticker", () => {
    const view = renderLiveHook();
    hub.setRows?.([{ symbol: "NSE:RELIANCE", close: 2900, change: 1 }]);
    expect(view.result.current.quote()?.ltp).toBe(2900);
    view.unmount();
  });

  it("uses the us universe for a US chart", () => {
    const view = renderLiveHook({ market: "usa" });
    expect(hub.acquire).toHaveBeenCalledWith("us", { streamOnly: true });
    view.unmount();
  });

  it("picks the exchange clock by market", () => {
    clock.india = true;
    clock.us = false;
    expect(isExchangeOpen("india")).toBe(true);
    expect(isExchangeOpen("usa")).toBe(false);
  });

  it("stays unsubscribed while the market is closed and resumes when it opens", () => {
    const view = renderLiveHook();
    expect(hub.acquire).toHaveBeenCalledTimes(1);

    view.setMarketOpen(false);
    expect(hub.release).toHaveBeenCalledTimes(1);
    expect(view.result.current.active()).toBe(false);
    expect(view.result.current.quote()).toBeNull();

    view.setMarketOpen(true);
    expect(hub.acquire).toHaveBeenCalledTimes(2);
    expect(view.result.current.active()).toBe(true);
    view.unmount();
  });

  it("stays unsubscribed on a replay/as-of frame", () => {
    const view = renderLiveHook();
    view.setReplay(true);
    expect(hub.release).toHaveBeenCalledTimes(1);
    expect(view.result.current.active()).toBe(false);
    expect(view.result.current.quote()).toBeNull();
    view.unmount();
  });

  it("releases the hub while the tab is hidden and re-acquires when visible again", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const view = renderLiveHook();
    expect(hub.acquire).toHaveBeenCalledTimes(1);

    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(hub.release).toHaveBeenCalledTimes(1);
    expect(view.result.current.active()).toBe(false);

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(hub.acquire).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("reports no live feed for a BSE symbol and holds no snapshot stream", () => {
    const view = renderLiveHook({ exchange: "BSE", symbol: "SENSEX" });
    expect(view.result.current.noLiveFeed()).toBe(true);
    expect(view.result.current.active()).toBe(false);
    expect(hub.acquire).not.toHaveBeenCalled();
    expect(view.result.current.quote()).toBeNull();
    view.unmount();
  });

  it("keeps the NSE stream for an NSE or untagged symbol", () => {
    for (const exchange of ["NSE", null] as const) {
      const view = renderLiveHook({ exchange });
      expect(view.result.current.noLiveFeed()).toBe(false);
      expect(view.result.current.active()).toBe(true);
      expect(hub.acquire).toHaveBeenCalled();
      view.unmount();
    }
  });

  it("never labels the quote live, and parses a vendor delay honestly", () => {
    expect(quoteDelayLabel("delayed_streaming_900")).toBe("TV 15m delayed");
    expect(quoteDelayLabel("delayed_streaming_60")).toBe("TV 1m delayed");
    expect(quoteDelayLabel("streaming")).toBe("TV delayed");
    expect(quoteDelayLabel(undefined)).toBe("TV delayed");
    for (const mode of ["delayed_streaming_900", "streaming", undefined]) {
      expect(quoteDelayLabel(mode)).not.toMatch(/live|real-time/i);
    }
  });

  it("finds a quote in a 4,000-row snapshot without re-scanning on unrelated invalidations", () => {
    const rows = Array.from({ length: 4000 }, (_, i) => ({
      symbol: `SYM${i}`,
      close: 100 + i,
      change: 1,
    }));
    const view = renderLiveHook({ symbol: "SYM3999" });
    hub.setRows?.(rows);
    // Worst case for a linear scan: the target is the last row.
    expect(view.result.current.quote()?.ltp).toBe(100 + 3999);

    // An asOf-only update re-runs the quote memo over the SAME rows array.
    // The index is already built, so only the target symbol is normalised.
    tv.normalizeCalls = 0;
    hub.setAsOf?.("2026-12-21T13:31:00+05:30");
    expect(view.result.current.quote()?.ltp).toBe(100 + 3999);
    expect(view.result.current.quote()?.asOf).toBe("2026-12-21T13:31:00+05:30");
    expect(tv.normalizeCalls).toBeLessThanOrEqual(1);
    view.unmount();
  });

  it("shares one row index across chart instances on the same snapshot array", () => {
    const rows = Array.from({ length: 4000 }, (_, i) => ({
      symbol: `SYM${i}`,
      close: 100 + i,
      change: 1,
    }));
    const first = renderLiveHook({ symbol: "SYM3999" });
    hub.setRows?.(rows);
    expect(first.result.current.quote()?.ltp).toBe(100 + 3999);

    tv.normalizeCalls = 0;
    const second = renderLiveHook({ symbol: "SYM3999" });
    // Same hub entry and rows array in this harness: no row re-scan, only the
    // second hook's own target normalisation (active + quote memo).
    expect(second.result.current.quote()?.ltp).toBe(100 + 3999);
    expect(tv.normalizeCalls).toBeLessThanOrEqual(2);
    first.unmount();
    second.unmount();
  });
});

const candles: ChartCandle[] = [
  { t: "2026-12-21T09:15:00+05:30", o: 100, h: 105, l: 99, c: 104, v: 10 },
  { t: "2026-12-21T09:20:00+05:30", o: 104, h: 110, l: 103, c: 108, v: 20 },
];

describe("applyLiveCandle", () => {
  const at = (value: string) => Date.parse(value);

  it("patches the last candle in place and keeps its running high/low", () => {
    const now = at("2026-12-21T09:22:00+05:30");
    const up = applyLiveCandle(candles, 112, "5m", IST, now);
    expect(up).toHaveLength(2);
    expect(up[1]).toEqual({ ...candles[1], c: 112, h: 112, l: 103 });

    const down = applyLiveCandle(up, 101, "5m", IST, now);
    expect(down[1]).toEqual({ ...candles[1], c: 101, h: 112, l: 101 });
  });

  it("returns the same array for an unchanged tick (no chart churn)", () => {
    const now = at("2026-12-21T09:22:00+05:30");
    const patched = applyLiveCandle(candles, 108, "5m", IST, now);
    expect(patched).toBe(candles);
  });

  it("appends a new candle opened at the LTP when the bucket rolled over", () => {
    const now = at("2026-12-21T09:25:00+05:30");
    expect(candleBucketRolled(candles[1]!.t, "5m", IST, now)).toBe(true);
    const next = applyLiveCandle(candles, 111, "5m", IST, now);
    expect(next).toHaveLength(3);
    const appended = next[2]!;
    expect(toEpochMs(appended.t, IST)).toBe(at("2026-12-21T09:25:00+05:30"));
    expect(appended).toMatchObject({ o: 111, h: 111, l: 111, c: 111, v: 0 });
  });

  it("keeps the series' own grid for intraday rollover (09:15-anchored 1h bar)", () => {
    const now = at("2026-12-21T10:20:00+05:30");
    const stamp = liveBucketTimestamp("2026-12-21T09:15:00+05:30", "1h", IST, now);
    expect(toEpochMs(stamp, IST)).toBe(at("2026-12-21T10:15:00+05:30"));
  });

  it("rolls a daily candle on a new session date and keeps the same-date candle", () => {
    const now = at("2026-12-21T10:00:00+05:30");
    expect(candleBucketRolled("2026-12-18", "1D", IST, now)).toBe(true);
    expect(candleBucketRolled("2026-12-21", "1D", IST, now)).toBe(false);

    const daily: ChartCandle[] = [
      { t: "2026-12-18", o: 100, h: 102, l: 99, c: 101, v: 1000 },
    ];
    const next = applyLiveCandle(daily, 105, "1D", IST, now);
    expect(next).toHaveLength(2);
    expect(next[1]!.t).toBe("2026-12-21");
  });

  it("never appends for an unparseable timestamp", () => {
    const odd: ChartCandle[] = [{ t: "not-a-date", o: 1, h: 1, l: 1, c: 1, v: 0 }];
    expect(candleBucketRolled("not-a-date", "5m", IST, Date.now())).toBe(false);
    expect(applyLiveCandle(odd, 2, "5m", IST)).toHaveLength(1);
  });
});

describe("1m live candle", () => {
  const at = (value: string) => Date.parse(value);
  const bar = (t: string, c = 100): ChartCandle => ({
    t,
    o: c,
    h: c + 1,
    l: c - 1,
    c,
    v: 42,
    is_partial: true,
  });

  it("patches the forming 1m candle in place while the minute matches", () => {
    const last = bar("2026-12-22T11:10:00+05:30", 100.5);
    const now = at("2026-12-22T11:10:42+05:30");
    expect(candleBucketRolled(last.t, "1m", IST, now)).toBe(false);

    const out = applyLiveCandle([last], 101.25, "1m", IST, now);
    expect(out).toHaveLength(1);
    // Inside the bar's range only the close moves.
    expect(out[0]).toEqual({ ...last, c: 101.25 });

    // Prints outside the range extend the running high/low.
    expect(applyLiveCandle([last], 102.5, "1m", IST, now)[0]).toEqual({
      ...last,
      c: 102.5,
      h: 102.5,
    });
    expect(applyLiveCandle([last], 98.75, "1m", IST, now)[0]).toEqual({
      ...last,
      c: 98.75,
      l: 98.75,
    });
  });

  it("appends the next 1m candle, opened at the LTP, when the minute rolls", () => {
    const last = bar("2026-12-22T11:10:00+05:30", 100);
    const boundary = at("2026-12-22T11:11:00+05:30");
    // One millisecond before the boundary is still the same bucket.
    expect(candleBucketRolled(last.t, "1m", IST, boundary - 1)).toBe(false);
    expect(applyLiveCandle([last], 101, "1m", IST, boundary - 1)).toHaveLength(1);

    expect(candleBucketRolled(last.t, "1m", IST, boundary)).toBe(true);
    const out = applyLiveCandle([last], 101, "1m", IST, boundary);
    expect(out).toHaveLength(2);
    const appended = out[1]!;
    expect(toEpochMs(appended.t, IST)).toBe(boundary);
    expect(appended).toMatchObject({ o: 101, h: 101, l: 101, c: 101, v: 0 });
  });

  it("keys the 1m bucket on the IST minute grid across midnight", () => {
    const last = "2026-12-22T23:59:00+05:30";
    expect(candleBucketRolled(last, "1m", IST, at("2026-12-22T23:59:59+05:30"))).toBe(false);
    const now = at("2026-12-23T00:00:20+05:30");
    expect(candleBucketRolled(last, "1m", IST, now)).toBe(true);
    expect(toEpochMs(liveBucketTimestamp(last, "1m", IST, now), IST)).toBe(
      at("2026-12-23T00:00:00+05:30"),
    );
  });

  it("rolls the daily candle at the IST midnight boundary, not UTC's", () => {
    const last = "2026-12-22";
    expect(candleBucketRolled(last, "1D", IST, at("2026-12-22T23:59:59+05:30"))).toBe(false);
    const now = at("2026-12-23T00:00:01+05:30");
    // Still 22 Dec in UTC - the roll follows the IST session date.
    expect(new Date(now).toISOString().slice(0, 10)).toBe("2026-12-22");
    expect(candleBucketRolled(last, "1D", IST, now)).toBe(true);
    expect(liveBucketTimestamp(last, "1D", IST, now)).toBe("2026-12-23");
  });

  // Regression: a stringified epoch stamp used to parse to NaN, so the roll
  // never happened again and the 1m bar stayed frozen on its last timestamp.
  it("reads stringified epoch stamps (seconds or milliseconds) instead of freezing", () => {
    const now = at("2026-12-22T11:11:00+05:30");
    for (const stamp of [String((now - 60_000) / 1000), String(now - 60_000)]) {
      expect(candleBucketRolled(stamp, "1m", IST, now)).toBe(true);
      const out = applyLiveCandle(
        [{ t: stamp, o: 1, h: 1, l: 1, c: 1, v: 0 }],
        111,
        "1m",
        IST,
        now,
      );
      expect(out).toHaveLength(2);
      expect(toEpochMs(out[1]!.t, IST)).toBe(at("2026-12-22T11:11:00+05:30"));
    }
  });

  it("never appends before a candle stamped ahead of the clock", () => {
    const last = bar("2026-12-22T11:12:00+05:30", 100);
    const now = at("2026-12-22T11:10:30+05:30");
    expect(candleBucketRolled(last.t, "1m", IST, now)).toBe(false);
    const out = applyLiveCandle([last], 101, "1m", IST, now);
    expect(out).toHaveLength(1);
    expect(out[0]!.t).toBe(last.t);
    // Once the wall clock passes the anchor the series rolls again.
    expect(candleBucketRolled(last.t, "1m", IST, at("2026-12-22T11:13:00+05:30"))).toBe(true);
  });
});

// @vitest-environment happy-dom
import { describe, expect, test, beforeEach, vi } from "vitest";
import { createSignal } from "solid-js";
import { renderSolidHook } from "../test-utils/solidRenderHook";
import { useImpliedMove, __clearImpliedMoveCache, __impliedMoveCacheKeys } from "./useImpliedMove";
import * as optionsDock from "@/api/optionsDock";
import { isMarketOpenNow } from "@/state/holidays";

vi.mock("@/api/optionsDock");
vi.mock("@/state/holidays");

const mockFetchUnderlying = vi.mocked(optionsDock.fetchUnderlying);
const mockFetchChain = vi.mocked(optionsDock.fetchChain);
const mockIsMarketOpenNow = vi.mocked(isMarketOpenNow);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mockUnderlying(
  overrides: Partial<optionsDock.UnderlyingInfo> = {},
): optionsDock.UnderlyingInfo {
  return {
    symbol: "HINDZINC",
    exchange: "NSE",
    fno: true,
    instrumentKey: "NSE_EQ|HINDZINC",
    spot: 546.55,
    expiries: [{ date: "2026-12-29", weekly: false, dteDays: 10, lotSize: 3200, tickSize: 0.05 }],
    defaultExpiry: "2026-12-29",
    marketState: "open",
    ...overrides,
  };
}

function mockChain(overrides: Partial<optionsDock.OptionDockChain> = {}): optionsDock.OptionDockChain {
  return {
    expiry: "2026-12-29",
    spot: 546.55,
    pcr: 1.2,
    atmIv: 25,
    spotChangePct: 0.5,
    rows: [
      {
        strike: 550,
        ce: { ltp: 12.3, oi: 1200, prevOi: 1100, volume: 600, iv: 24, delta: 0.4, gamma: 0.01, theta: -0.4, vega: 0.1, pop: 0.4, bid: 12, ask: 13, instrumentKey: "" },
        pe: { ltp: 13.5, oi: 1000, prevOi: 900, volume: 500, iv: 25, delta: -0.5, gamma: 0.01, theta: -0.5, vega: 0.1, pop: 0.5, bid: 13, ask: 14, instrumentKey: "" },
      },
    ],
    asOf: "2026-12-20T10:00:00Z",
    levels: { spot: 546.55, step: 10, thin: false, callWall: null, putWall: null, callWalls: [], putWalls: [], maxPain: null, gex: { support: null, resistance: null, fuelUp: null, fuelDown: null, flip: null, regime: null, degraded: false } },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsMarketOpenNow.mockReturnValue(true);
  __clearImpliedMoveCache();
});

describe("useImpliedMove", () => {
  test("returns null when disabled (US market)", async () => {
    const { result } = renderSolidHook(() =>
      useImpliedMove(() => "HINDZINC", {
        enabled: () => false,
        refreshKey: () => 0,
      }),
    );

    // Wait for effects to run
    await new Promise((r) => setTimeout(r, 10));

    expect(result.current.data()).toBeNull();
    expect(mockFetchUnderlying).not.toHaveBeenCalled();
  });

  test("returns null for non-F&O symbol", async () => {
    mockFetchUnderlying.mockResolvedValue({
      symbol: "TCS",
      exchange: "NSE",
      fno: false,
      instrumentKey: "",
      spot: 3000,
      expiries: [],
      defaultExpiry: null,
      marketState: "open",
    });

    const { result } = renderSolidHook(() =>
      useImpliedMove(() => "TCS", {
        enabled: () => true,
        refreshKey: () => 0,
      }),
    );

    await new Promise((r) => setTimeout(r, 10));

    expect(result.current.data()).toBeNull();
  });

  test("returns null when underlying fetch throws not_fno", async () => {
    mockFetchUnderlying.mockRejectedValue(new optionsDock.OptionDockError("not_fno", "No listed options", 404));

    const { result } = renderSolidHook(() =>
      useImpliedMove(() => "INVALID", {
        enabled: () => true,
        refreshKey: () => 0,
      }),
    );

    await new Promise((r) => setTimeout(r, 10));

    expect(result.current.data()).toBeNull();
  });

  test("caches a not_fno miss so a second mount does not re-fire the 404", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mockFetchUnderlying.mockRejectedValue(
        Object.assign(new Error("No listed options"), {
          name: "OptionDockError",
          kind: "not_fno",
          status: 404,
        }),
      );

      const first = renderSolidHook(() =>
        useImpliedMove(() => "ROCKPPE1", { enabled: () => true, refreshKey: () => 0 }),
      );
      await new Promise((r) => setTimeout(r, 10));
      expect(first.result.current.data()).toBeNull();
      expect(mockFetchUnderlying).toHaveBeenCalledTimes(1);

      const second = renderSolidHook(() =>
        useImpliedMove(() => "ROCKPPE1", { enabled: () => true, refreshKey: () => 0 }),
      );
      await new Promise((r) => setTimeout(r, 10));
      expect(second.result.current.data()).toBeNull();
      // The stable not_fno absence is cached: no second underlying fetch.
      expect(mockFetchUnderlying).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("does not cache a transient underlying failure", async () => {
    mockFetchUnderlying.mockRejectedValue(
      Object.assign(new Error("Upstream unavailable"), {
        name: "OptionDockError",
        kind: "upstream",
        status: 503,
      }),
    );

    const first = renderSolidHook(() =>
      useImpliedMove(() => "HINDZINC", { enabled: () => true, refreshKey: () => 0 }),
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(first.result.current.data()).toBeNull();

    const second = renderSolidHook(() =>
      useImpliedMove(() => "HINDZINC", { enabled: () => true, refreshKey: () => 0 }),
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(second.result.current.data()).toBeNull();
    // Transient failures are not cached, so the next mount retries the fetch.
    expect(mockFetchUnderlying).toHaveBeenCalledTimes(2);
  });

  test("computes implied move for valid F&O symbol", async () => {
    mockFetchUnderlying.mockResolvedValue({
      symbol: "HINDZINC",
      exchange: "NSE",
      fno: true,
      instrumentKey: "NSE_EQ|HINDZINC",
      spot: 546.55,
      expiries: [{ date: "2026-12-29", weekly: false, dteDays: 10, lotSize: 3200, tickSize: 0.05 }],
      defaultExpiry: "2026-12-29",
      marketState: "open",
    });

    mockFetchChain.mockResolvedValue({
      expiry: "2026-12-29",
      spot: 546.55,
      pcr: 1.2,
      atmIv: 25,
      spotChangePct: 0.5,
      rows: [
        { strike: 540, ce: { ltp: 15.5, oi: 1000, prevOi: 900, volume: 500, iv: 25, delta: 0.5, gamma: 0.01, theta: -0.5, vega: 0.1, pop: 0.5, bid: 15, ask: 16, instrumentKey: "" }, pe: { ltp: 10.2, oi: 800, prevOi: 700, volume: 400, iv: 24, delta: -0.4, gamma: 0.01, theta: -0.4, vega: 0.1, pop: 0.4, bid: 10, ask: 11, instrumentKey: "" } },
        { strike: 550, ce: { ltp: 12.3, oi: 1200, prevOi: 1100, volume: 600, iv: 24, delta: 0.4, gamma: 0.01, theta: -0.4, vega: 0.1, pop: 0.4, bid: 12, ask: 13, instrumentKey: "" }, pe: { ltp: 13.5, oi: 1000, prevOi: 900, volume: 500, iv: 25, delta: -0.5, gamma: 0.01, theta: -0.5, vega: 0.1, pop: 0.5, bid: 13, ask: 14, instrumentKey: "" } },
        { strike: 560, ce: { ltp: 8.1, oi: 800, prevOi: 700, volume: 300, iv: 23, delta: 0.3, gamma: 0.01, theta: -0.3, vega: 0.1, pop: 0.3, bid: 8, ask: 9, instrumentKey: "" }, pe: { ltp: 18.2, oi: 1200, prevOi: 1100, volume: 700, iv: 26, delta: -0.6, gamma: 0.01, theta: -0.6, vega: 0.1, pop: 0.6, bid: 18, ask: 19, instrumentKey: "" } },
      ],
      asOf: "2026-12-20T10:00:00Z",
      levels: { spot: 546.55, step: 10, thin: false, callWall: null, putWall: null, callWalls: [], putWalls: [], maxPain: null, gex: { support: null, resistance: null, fuelUp: null, fuelDown: null, flip: null, regime: null, degraded: false } },
    });

    const { result } = renderSolidHook(() =>
      useImpliedMove(() => "HINDZINC", {
        enabled: () => true,
        refreshKey: () => 0,
      }),
    );

    await new Promise((r) => setTimeout(r, 50));

    const data = result.current.data();
    expect(data).not.toBeNull();
    expect(data?.symbol).toBe("HINDZINC");
    expect(data?.expiry).toBe("2026-12-29");
    expect(data?.dte).toBe(10);
    expect(data?.spot).toBe(546.55);
    expect(data?.atmStrike).toBe(550); // Snapped to step 10
    expect(data?.ceLtp).toBe(12.3);
    expect(data?.peLtp).toBe(13.5);
    expect(data?.straddle).toBe(25.8);
    expect(data?.pct).toBeCloseTo(4.72, 1);
    expect(data?.pts).toBe(25.8);
    expect(data?.upper).toBeCloseTo(572.35, 1);
    expect(data?.lower).toBeCloseTo(520.75, 1);
    expect(data?.asOf).toBe("2026-12-20T10:00:00Z");
    expect(data?.stale).toBe(false);
  });

  test("caches result and reuses on subsequent calls", async () => {
    mockFetchUnderlying.mockResolvedValue({
      symbol: "HINDZINC",
      exchange: "NSE",
      fno: true,
      instrumentKey: "NSE_EQ|HINDZINC",
      spot: 546.55,
      expiries: [{ date: "2026-12-29", weekly: false, dteDays: 10, lotSize: 3200, tickSize: 0.05 }],
      defaultExpiry: "2026-12-29",
      marketState: "open",
    });

    mockFetchChain.mockResolvedValue({
      expiry: "2026-12-29",
      spot: 546.55,
      pcr: 1.2,
      atmIv: 25,
      spotChangePct: 0.5,
      rows: [
        { strike: 550, ce: { ltp: 12.3, oi: 1200, prevOi: 1100, volume: 600, iv: 24, delta: 0.4, gamma: 0.01, theta: -0.4, vega: 0.1, pop: 0.4, bid: 12, ask: 13, instrumentKey: "" }, pe: { ltp: 13.5, oi: 1000, prevOi: 900, volume: 500, iv: 25, delta: -0.5, gamma: 0.01, theta: -0.5, vega: 0.1, pop: 0.5, bid: 13, ask: 14, instrumentKey: "" } },
      ],
      asOf: "2026-12-20T10:00:00Z",
      levels: { spot: 546.55, step: 10, thin: false, callWall: null, putWall: null, callWalls: [], putWalls: [], maxPain: null, gex: { support: null, resistance: null, fuelUp: null, fuelDown: null, flip: null, regime: null, degraded: false } },
    });

    const { result: _result, rerender } = renderSolidHook(
      ({ symbol }) => useImpliedMove(() => symbol, { enabled: () => true, refreshKey: () => 0 }),
      { initialProps: { symbol: "HINDZINC" } },
    );

    await new Promise((r) => setTimeout(r, 50));

    expect(mockFetchUnderlying).toHaveBeenCalledTimes(1);
    expect(mockFetchChain).toHaveBeenCalledTimes(1);

    // Rerender with same symbol - should use cache
    rerender({ symbol: "HINDZINC" });
    await new Promise((r) => setTimeout(r, 10));

    expect(mockFetchUnderlying).toHaveBeenCalledTimes(1);
    expect(mockFetchChain).toHaveBeenCalledTimes(1);
  });

  test("forces refresh when refreshKey changes during market hours", async () => {
    mockFetchUnderlying.mockResolvedValue({
      symbol: "HINDZINC",
      exchange: "NSE",
      fno: true,
      instrumentKey: "NSE_EQ|HINDZINC",
      spot: 546.55,
      expiries: [{ date: "2026-12-29", weekly: false, dteDays: 10, lotSize: 3200, tickSize: 0.05 }],
      defaultExpiry: "2026-12-29",
      marketState: "open",
    });

    let chainCallCount = 0;
    mockFetchChain.mockImplementation(async () => {
      chainCallCount++;
      return {
        expiry: "2026-12-29",
        spot: 546.55,
        pcr: 1.2,
        atmIv: 25,
        spotChangePct: 0.5,
        rows: [
          { strike: 550, ce: { ltp: 12.3, oi: 1200, prevOi: 1100, volume: 600, iv: 24, delta: 0.4, gamma: 0.01, theta: -0.4, vega: 0.1, pop: 0.4, bid: 12, ask: 13, instrumentKey: "" }, pe: { ltp: 13.5, oi: 1000, prevOi: 900, volume: 500, iv: 25, delta: -0.5, gamma: 0.01, theta: -0.5, vega: 0.1, pop: 0.5, bid: 13, ask: 14, instrumentKey: "" } },
        ],
        asOf: `2026-12-20T10:00:00Z`,
        levels: { spot: 546.55, step: 10, thin: false, callWall: null, putWall: null, callWalls: [], putWalls: [], maxPain: null, gex: { support: null, resistance: null, fuelUp: null, fuelDown: null, flip: null, regime: null, degraded: false } },
      };
    });

    let refreshKey = 0;
    const { result: _result, rerender } = renderSolidHook(
      () => useImpliedMove(() => "HINDZINC", { enabled: () => true, refreshKey: () => refreshKey }),
    );

    await new Promise((r) => setTimeout(r, 50));

    expect(chainCallCount).toBe(1);

    // Increment refreshKey - should force refresh
    refreshKey = 1;
    rerender();
    await new Promise((r) => setTimeout(r, 50));

    expect(chainCallCount).toBe(2);
  });

  test("does not force refresh when market is closed", async () => {
    mockIsMarketOpenNow.mockReturnValue(false);

    mockFetchUnderlying.mockResolvedValue({
      symbol: "HINDZINC",
      exchange: "NSE",
      fno: true,
      instrumentKey: "NSE_EQ|HINDZINC",
      spot: 546.55,
      expiries: [{ date: "2026-12-29", weekly: false, dteDays: 10, lotSize: 3200, tickSize: 0.05 }],
      defaultExpiry: "2026-12-29",
      marketState: "closed",
    });

    let chainCallCount = 0;
    mockFetchChain.mockImplementation(async () => {
      chainCallCount++;
      return {
        expiry: "2026-12-29",
        spot: 546.55,
        pcr: 1.2,
        atmIv: 25,
        spotChangePct: 0.5,
        rows: [
          { strike: 550, ce: { ltp: 12.3, oi: 1200, prevOi: 1100, volume: 600, iv: 24, delta: 0.4, gamma: 0.01, theta: -0.4, vega: 0.1, pop: 0.4, bid: 12, ask: 13, instrumentKey: "" }, pe: { ltp: 13.5, oi: 1000, prevOi: 900, volume: 500, iv: 25, delta: -0.5, gamma: 0.01, theta: -0.5, vega: 0.1, pop: 0.5, bid: 13, ask: 14, instrumentKey: "" } },
        ],
        asOf: "2026-12-20T10:00:00Z",
        levels: { spot: 546.55, step: 10, thin: false, callWall: null, putWall: null, callWalls: [], putWalls: [], maxPain: null, gex: { support: null, resistance: null, fuelUp: null, fuelDown: null, flip: null, regime: null, degraded: false } },
      };
    });

    let refreshKey = 0;
    const { result: _result, rerender } = renderSolidHook(
      () => useImpliedMove(() => "HINDZINC", { enabled: () => true, refreshKey: () => refreshKey }),
    );

    await new Promise((r) => setTimeout(r, 50));

    expect(chainCallCount).toBe(1);

    // Increment refreshKey - should NOT force refresh when market closed
    refreshKey = 1;
    rerender();
    await new Promise((r) => setTimeout(r, 50));

    expect(chainCallCount).toBe(1); // Still 1, cache reused
  });

  test("snaps to nearest step and finds both-sided row", async () => {
    mockFetchUnderlying.mockResolvedValue({
      symbol: "HINDZINC",
      exchange: "NSE",
      fno: true,
      instrumentKey: "NSE_EQ|HINDZINC",
      spot: 546.55,
      expiries: [{ date: "2026-12-29", weekly: false, dteDays: 10, lotSize: 3200, tickSize: 0.05 }],
      defaultExpiry: "2026-12-29",
      marketState: "open",
    });

    // Spot 546.55, step 10 -> snapped to 550
    // 550 has both CE and PE LTP > 0
    mockFetchChain.mockResolvedValue({
      expiry: "2026-12-29",
      spot: 546.55,
      pcr: 1.2,
      atmIv: 25,
      spotChangePct: 0.5,
      rows: [
        { strike: 540, ce: { ltp: 0, oi: 1000, prevOi: 900, volume: 500, iv: 25, delta: 0.5, gamma: 0.01, theta: -0.5, vega: 0.1, pop: 0.5, bid: 15, ask: 16, instrumentKey: "" }, pe: { ltp: 10.2, oi: 800, prevOi: 700, volume: 400, iv: 24, delta: -0.4, gamma: 0.01, theta: -0.4, vega: 0.1, pop: 0.4, bid: 10, ask: 11, instrumentKey: "" } },
        { strike: 550, ce: { ltp: 12.3, oi: 1200, prevOi: 1100, volume: 600, iv: 24, delta: 0.4, gamma: 0.01, theta: -0.4, vega: 0.1, pop: 0.4, bid: 12, ask: 13, instrumentKey: "" }, pe: { ltp: 13.5, oi: 1000, prevOi: 900, volume: 500, iv: 25, delta: -0.5, gamma: 0.01, theta: -0.5, vega: 0.1, pop: 0.5, bid: 13, ask: 14, instrumentKey: "" } },
        { strike: 560, ce: { ltp: 8.1, oi: 800, prevOi: 700, volume: 300, iv: 23, delta: 0.3, gamma: 0.01, theta: -0.3, vega: 0.1, pop: 0.3, bid: 8, ask: 9, instrumentKey: "" }, pe: { ltp: 0, oi: 1200, prevOi: 1100, volume: 700, iv: 26, delta: -0.6, gamma: 0.01, theta: -0.6, vega: 0.1, pop: 0.6, bid: 18, ask: 19, instrumentKey: "" } },
      ],
      asOf: "2026-12-20T10:00:00Z",
      levels: { spot: 546.55, step: 10, thin: false, callWall: null, putWall: null, callWalls: [], putWalls: [], maxPain: null, gex: { support: null, resistance: null, fuelUp: null, fuelDown: null, flip: null, regime: null, degraded: false } },
    });

    const { result } = renderSolidHook(() =>
      useImpliedMove(() => "HINDZINC", { enabled: () => true, refreshKey: () => 0 }),
    );

    await new Promise((r) => setTimeout(r, 50));

    const data = result.current.data();
    expect(data?.atmStrike).toBe(550);
    expect(data?.ceLtp).toBe(12.3);
    expect(data?.peLtp).toBe(13.5);
  });

  test("falls back to nearest both-sided row when snapped strike has no both-sided quote", async () => {
    mockFetchUnderlying.mockResolvedValue({
      symbol: "HINDZINC",
      exchange: "NSE",
      fno: true,
      instrumentKey: "NSE_EQ|HINDZINC",
      spot: 546.55,
      expiries: [{ date: "2026-12-29", weekly: false, dteDays: 10, lotSize: 3200, tickSize: 0.05 }],
      defaultExpiry: "2026-12-29",
      marketState: "open",
    });

    // Snapped to 550 but 550 has no PE LTP
    // Should fall back to 540 which has both
    mockFetchChain.mockResolvedValue({
      expiry: "2026-12-29",
      spot: 546.55,
      pcr: 1.2,
      atmIv: 25,
      spotChangePct: 0.5,
      rows: [
        { strike: 540, ce: { ltp: 15.5, oi: 1000, prevOi: 900, volume: 500, iv: 25, delta: 0.5, gamma: 0.01, theta: -0.5, vega: 0.1, pop: 0.5, bid: 15, ask: 16, instrumentKey: "" }, pe: { ltp: 10.2, oi: 800, prevOi: 700, volume: 400, iv: 24, delta: -0.4, gamma: 0.01, theta: -0.4, vega: 0.1, pop: 0.4, bid: 10, ask: 11, instrumentKey: "" } },
        { strike: 550, ce: { ltp: 12.3, oi: 1200, prevOi: 1100, volume: 600, iv: 24, delta: 0.4, gamma: 0.01, theta: -0.4, vega: 0.1, pop: 0.4, bid: 12, ask: 13, instrumentKey: "" }, pe: { ltp: 0, oi: 1000, prevOi: 900, volume: 500, iv: 25, delta: -0.5, gamma: 0.01, theta: -0.5, vega: 0.1, pop: 0.5, bid: 13, ask: 14, instrumentKey: "" } },
      ],
      asOf: "2026-12-20T10:00:00Z",
      levels: { spot: 546.55, step: 10, thin: false, callWall: null, putWall: null, callWalls: [], putWalls: [], maxPain: null, gex: { support: null, resistance: null, fuelUp: null, fuelDown: null, flip: null, regime: null, degraded: false } },
    });

    const { result } = renderSolidHook(() =>
      useImpliedMove(() => "HINDZINC", { enabled: () => true, refreshKey: () => 0 }),
    );

    await new Promise((r) => setTimeout(r, 50));

    const data = result.current.data();
    expect(data?.atmStrike).toBe(540); // Falls back to nearest both-sided
    expect(data?.ceLtp).toBe(15.5);
    expect(data?.peLtp).toBe(10.2);
  });

  test("returns null when no both-sided row exists", async () => {
    mockFetchUnderlying.mockResolvedValue({
      symbol: "HINDZINC",
      exchange: "NSE",
      fno: true,
      instrumentKey: "NSE_EQ|HINDZINC",
      spot: 546.55,
      expiries: [{ date: "2026-12-29", weekly: false, dteDays: 10, lotSize: 3200, tickSize: 0.05 }],
      defaultExpiry: "2026-12-29",
      marketState: "open",
    });

    mockFetchChain.mockResolvedValue({
      expiry: "2026-12-29",
      spot: 546.55,
      pcr: 1.2,
      atmIv: 25,
      spotChangePct: 0.5,
      rows: [
        { strike: 550, ce: { ltp: 12.3, oi: 1200, prevOi: 1100, volume: 600, iv: 24, delta: 0.4, gamma: 0.01, theta: -0.4, vega: 0.1, pop: 0.4, bid: 12, ask: 13, instrumentKey: "" }, pe: { ltp: 0, oi: 1000, prevOi: 900, volume: 500, iv: 25, delta: -0.5, gamma: 0.01, theta: -0.5, vega: 0.1, pop: 0.5, bid: 13, ask: 14, instrumentKey: "" } },
      ],
      asOf: "2026-12-20T10:00:00Z",
      levels: { spot: 546.55, step: 10, thin: false, callWall: null, putWall: null, callWalls: [], putWalls: [], maxPain: null, gex: { support: null, resistance: null, fuelUp: null, fuelDown: null, flip: null, regime: null, degraded: false } },
    });

    const { result } = renderSolidHook(() =>
      useImpliedMove(() => "HINDZINC", { enabled: () => true, refreshKey: () => 0 }),
    );

    await new Promise((r) => setTimeout(r, 50));

    expect(result.current.data()).toBeNull();
  });

  test("a superseded request cannot paint over the newer symbol's result", async () => {
    const firstUnderlying = deferred<optionsDock.UnderlyingInfo | null>();
    const firstChain = deferred<optionsDock.OptionDockChain | null>();
    mockFetchUnderlying.mockImplementation((sym) =>
      sym === "AAA" ? firstUnderlying.promise : Promise.resolve(mockUnderlying({ symbol: "BBB" })),
    );
    mockFetchChain.mockImplementation((sym) =>
      sym === "AAA" ? firstChain.promise : Promise.resolve(mockChain()),
    );

    const [symbol, setSymbol] = createSignal("AAA");
    const { result } = renderSolidHook(() =>
      useImpliedMove(symbol, { enabled: () => true, refreshKey: () => 0 }),
    );

    await new Promise((r) => setTimeout(r, 10));

    // Switch while AAA is still in flight: this aborts AAA and starts BBB.
    setSymbol("BBB");
    await new Promise((r) => setTimeout(r, 10));
    expect(result.current.data()?.symbol).toBe("BBB");

    // The abandoned AAA request completes late; it must not repaint.
    firstUnderlying.resolve(mockUnderlying({ symbol: "AAA", spot: 100 }));
    await new Promise((r) => setTimeout(r, 10));
    firstChain.resolve(mockChain({ spot: 100 }));
    await new Promise((r) => setTimeout(r, 10));

    expect(result.current.data()?.symbol).toBe("BBB");
    expect(result.current.data()?.spot).toBe(546.55);
  });

  test("disabling aborts the in-flight request and re-enabling the same symbol reloads", async () => {
    const firstUnderlying = deferred<optionsDock.UnderlyingInfo | null>();
    const secondUnderlying = deferred<optionsDock.UnderlyingInfo | null>();
    mockFetchUnderlying
      .mockReturnValueOnce(firstUnderlying.promise)
      .mockReturnValueOnce(secondUnderlying.promise);
    mockFetchChain.mockResolvedValue(mockChain());

    const [enabled, setEnabled] = createSignal(true);
    const { result } = renderSolidHook(() =>
      useImpliedMove(() => "HINDZINC", { enabled, refreshKey: () => 0 }),
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(mockFetchUnderlying).toHaveBeenCalledTimes(1);
    const firstSignal = mockFetchUnderlying.mock.calls[0][1];

    setEnabled(false);
    await new Promise((r) => setTimeout(r, 10));

    expect(firstSignal?.aborted).toBe(true);
    expect(result.current.data()).toBeNull();

    setEnabled(true);
    await new Promise((r) => setTimeout(r, 10));

    // currentSymbol was cleared, so the same symbol loads again instead of
    // early-returning on the stale guard.
    expect(mockFetchUnderlying).toHaveBeenCalledTimes(2);

    secondUnderlying.resolve(mockUnderlying());
    await new Promise((r) => setTimeout(r, 10));

    expect(result.current.data()?.symbol).toBe("HINDZINC");
  });

  test("drops an expired entry while its refetch is in flight", async () => {
    let clock = 1_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      mockFetchUnderlying.mockResolvedValue(mockUnderlying());
      mockFetchChain.mockResolvedValue(mockChain());

      const first = renderSolidHook(() =>
        useImpliedMove(() => "HINDZINC", { enabled: () => true, refreshKey: () => 0 }),
      );
      await new Promise((r) => setTimeout(r, 10));
      expect(__impliedMoveCacheKeys()).toEqual(["HINDZINC"]);
      first.unmount();

      // Past the 15s live TTL: the next read must discard, not keep, the entry.
      clock += 16_000;
      const refetch = deferred<optionsDock.UnderlyingInfo | null>();
      mockFetchUnderlying.mockReturnValueOnce(refetch.promise);
      renderSolidHook(() =>
        useImpliedMove(() => "HINDZINC", { enabled: () => true, refreshKey: () => 0 }),
      );
      await new Promise((r) => setTimeout(r, 0));
      expect(__impliedMoveCacheKeys()).toEqual([]);

      refetch.resolve(mockUnderlying());
      await new Promise((r) => setTimeout(r, 10));
      expect(__impliedMoveCacheKeys()).toEqual(["HINDZINC"]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test("caps the cache at 64 symbols, evicting the least-recently-read", async () => {
    mockFetchUnderlying.mockResolvedValue(mockUnderlying());
    mockFetchChain.mockResolvedValue(mockChain());

    for (let i = 0; i < 65; i++) {
      const hook = renderSolidHook(() =>
        useImpliedMove(() => `SYM${i}`, { enabled: () => true, refreshKey: () => 0 }),
      );
      await new Promise((r) => setTimeout(r, 0));
      hook.unmount();
    }

    const keys = __impliedMoveCacheKeys();
    expect(keys).toHaveLength(64);
    expect(keys).not.toContain("SYM0");
    expect(keys).toContain("SYM64");
  });
});
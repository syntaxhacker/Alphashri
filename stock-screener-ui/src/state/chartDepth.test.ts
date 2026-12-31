// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fetchChartDepth, type ChartDepthResponse } from "../api/chartDepth";
import { chartDepthStore, clear, getChartDepthState, refresh, startPolling, stop } from "./chartDepth";
import { isMarketOpenNow } from "./holidays";

vi.mock("../api/chartDepth", () => ({ fetchChartDepth: vi.fn() }));
vi.mock("./holidays", () => ({ isMarketOpenNow: vi.fn(() => true) }));

const mockFetch = vi.mocked(fetchChartDepth);
const mockMarketOpen = vi.mocked(isMarketOpenNow);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function depthFor(symbol: string): ChartDepthResponse {
  return {
    symbol,
    instrument_key: `NSE_EQ|${symbol}`,
    source: "upstox_v3_market_depth",
    as_of: "2026-12-30T14:45:00+05:30",
    latency_seconds: 0.9,
    delayed: false,
    delay_label: "live",
    market_state: "open",
    depth_levels: 5,
    bids: [{ price: 100, quantity: 250, orders: 3 }],
    asks: [{ price: 100.05, quantity: 180, orders: 2 }],
    ltp: 100.02,
    prev_close: 99.5,
    total_buy_quantity: 250,
    total_sell_quantity: 180,
    circuit_status: "none",
    cached: false,
    cache_age_seconds: 0,
  };
}

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
}

beforeEach(() => {
  clear();
  vi.clearAllMocks();
  vi.useRealTimers();
  setVisibility("visible");
  mockMarketOpen.mockReturnValue(true);
});

afterEach(() => {
  clear();
  vi.useRealTimers();
  setVisibility("visible");
});

describe("chartDepthStore", () => {
  test("tracks loading and loaded states and notifies subscribers", async () => {
    const first = deferred<ChartDepthResponse>();
    mockFetch.mockReturnValueOnce(first.promise);
    const notified = vi.fn();
    const unsubscribe = chartDepthStore.subscribe(notified);
    try {
      const pending = chartDepthStore.load(" reliance ");
      expect(getChartDepthState()).toEqual({
        data: null,
        symbol: "RELIANCE",
        loading: true,
        error: null,
        stale: false,
      });
      expect(mockFetch.mock.calls[0][0]).toBe("RELIANCE");
      expect(mockFetch.mock.calls[0][1]).toBeInstanceOf(AbortSignal);

      first.resolve(depthFor("RELIANCE"));
      await pending;
      expect(getChartDepthState()).toEqual({
        data: depthFor("RELIANCE"),
        symbol: "RELIANCE",
        loading: false,
        error: null,
        stale: false,
      });
      expect(notified).toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  test("sets error and stale on failure while retaining the last book", async () => {
    mockFetch.mockRejectedValueOnce(new Error("Depth feed unavailable"));
    await chartDepthStore.load("RELIANCE");
    expect(getChartDepthState()).toEqual({
      data: null,
      symbol: "RELIANCE",
      loading: false,
      error: "Depth feed unavailable",
      stale: true,
    });

    const last = depthFor("RELIANCE");
    mockFetch.mockResolvedValueOnce(last);
    await refresh();
    expect(getChartDepthState()).toEqual({
      data: last,
      symbol: "RELIANCE",
      loading: false,
      error: null,
      stale: false,
    });

    mockFetch.mockRejectedValueOnce(new Error("Upstream 503"));
    await refresh();
    expect(getChartDepthState()).toEqual({
      data: last,
      symbol: "RELIANCE",
      loading: false,
      error: "Upstream 503",
      stale: true,
    });
  });

  test("switching symbol A -> B aborts A and ignores its late response", async () => {
    const a = deferred<ChartDepthResponse>();
    const b = deferred<ChartDepthResponse>();
    mockFetch.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);

    const flightA = chartDepthStore.load("A");
    const signalA = mockFetch.mock.calls[0][1];
    const flightB = chartDepthStore.load("B");
    expect(signalA?.aborted).toBe(true);
    expect(getChartDepthState()).toMatchObject({ symbol: "B", loading: true, error: null });

    b.resolve(depthFor("B"));
    await flightB;
    expect(getChartDepthState()).toMatchObject({
      data: depthFor("B"),
      symbol: "B",
      loading: false,
      stale: false,
    });

    a.resolve(depthFor("A"));
    await flightA;
    expect(getChartDepthState()).toMatchObject({
      data: depthFor("B"),
      symbol: "B",
      loading: false,
      error: null,
      stale: false,
    });
  });

  test("a late error from a superseded symbol does not overwrite current state", async () => {
    const a = deferred<ChartDepthResponse>();
    const b = deferred<ChartDepthResponse>();
    mockFetch.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);

    const flightA = chartDepthStore.load("A");
    const flightB = chartDepthStore.load("B");
    b.resolve(depthFor("B"));
    await flightB;
    a.reject(new Error("A failed late"));
    await flightA;

    expect(getChartDepthState()).toMatchObject({
      data: depthFor("B"),
      symbol: "B",
      loading: false,
      error: null,
      stale: false,
    });
  });

  test("stop aborts in-flight loads and clears the poll timer", async () => {
    vi.useFakeTimers();
    mockFetch.mockResolvedValue(depthFor("RELIANCE"));
    await chartDepthStore.load("RELIANCE");
    expect(vi.getTimerCount()).toBe(0);

    const pending = deferred<ChartDepthResponse>();
    mockFetch.mockReturnValueOnce(pending.promise);
    const inFlight = chartDepthStore.load("RELIANCE");
    const signal = mockFetch.mock.calls[1][1];
    startPolling(5000);
    expect(vi.getTimerCount()).toBe(1);

    stop();
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(getChartDepthState().loading).toBe(false);

    pending.resolve(depthFor("RELIANCE"));
    await inFlight;
    expect(getChartDepthState().loading).toBe(false);
    expect(getChartDepthState().data?.symbol).toBe("RELIANCE");
  });

  test("refresh is a no-op before any symbol, and clear resets all state", async () => {
    vi.useFakeTimers();
    await expect(refresh()).resolves.toBeUndefined();
    expect(mockFetch).not.toHaveBeenCalled();

    mockFetch.mockResolvedValue(depthFor("RELIANCE"));
    await chartDepthStore.load("RELIANCE");
    startPolling(5000);
    expect(vi.getTimerCount()).toBe(1);

    clear();
    expect(getChartDepthState()).toEqual({
      data: null,
      symbol: null,
      loading: false,
      error: null,
      stale: false,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  test("polling is gated by market hours and tab visibility, with no timer leak", async () => {
    vi.useFakeTimers();
    mockMarketOpen.mockReturnValue(false);
    startPolling(5000);
    expect(vi.getTimerCount()).toBe(0);

    mockMarketOpen.mockReturnValue(true);
    setVisibility("hidden");
    startPolling(5000);
    expect(vi.getTimerCount()).toBe(0);

    setVisibility("visible");
    mockFetch.mockResolvedValue(depthFor("RELIANCE"));
    await chartDepthStore.load("RELIANCE");
    startPolling(5000);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    const pending = deferred<ChartDepthResponse>();
    mockFetch.mockReturnValueOnce(pending.promise);
    await vi.advanceTimersByTimeAsync(5000);
    const hiddenSignal = mockFetch.mock.calls[mockFetch.mock.calls.length - 1][1];
    setVisibility("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
    expect(hiddenSignal?.aborted).toBe(true);
    expect(getChartDepthState().loading).toBe(false);
  });
});

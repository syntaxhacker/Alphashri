// @vitest-environment happy-dom
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";
import { prefetchSymbolChart } from "@/pages/patterns/patternsFullscreen";
import { resetChartPatternsState, setUniverse } from "@/state/chartPatterns";
import {
  CHART_PREFETCH_HOVER_DELAY_MS,
  CHART_PREFETCH_MAX_CONCURRENT,
  __resetChartPrefetchForTests,
  __setChartRouteLoaderForTests,
  chartPrefetchUniverse,
  isChartReplayLocation,
  preloadChartRoute,
  useChartPrefetch,
  type UseChartPrefetchOptions,
  type UseChartPrefetchResult,
} from "./useChartPrefetch";

vi.mock("@/pages/patterns/patternsFullscreen", () => ({
  prefetchSymbolChart: vi.fn(async () => undefined),
}));

const transport = vi.mocked(prefetchSymbolChart);

/** Run the hook inside a disposable Solid root and hand back its API. */
function mountHook(
  options: Partial<UseChartPrefetchOptions> & Pick<UseChartPrefetchOptions, "symbol">,
): { api: UseChartPrefetchResult; dispose: () => void } {
  let api!: UseChartPrefetchResult;
  let dispose!: () => void;
  createRoot((stop) => {
    dispose = stop;
    api = useChartPrefetch({ hoverDelayMs: 0, warmModule: false, ...options });
  });
  return { api, dispose };
}

const originalLocation = (): string => `${window.location.pathname}${window.location.search}`;

describe("useChartPrefetch", () => {
  beforeEach(() => {
    vi.useRealTimers();
    __resetChartPrefetchForTests();
    __setChartRouteLoaderForTests(async () => ({}));
    transport.mockClear();
    transport.mockImplementation(async () => undefined);
    resetChartPatternsState();
  });

  afterEach(() => {
    window.history.replaceState({}, "", "/");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("warms the stored-first frame with detection off and the route universe", () => {
    setUniverse("nifty200");
    const { api, dispose } = mountHook({ symbol: () => "RELIANCE" });
    api.prefetch();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith("RELIANCE", {
      timeframe: "1D",
      detectPatterns: false,
      universe: "nifty200",
    });
    dispose();
  });

  it("omits the universe when it is unscoped, and forwards an explicit frame", () => {
    setUniverse("custom");
    const { api, dispose } = mountHook({
      symbol: () => "SBIN",
      timeframe: () => "1h",
      universe: () => null,
    });
    api.prefetch();
    expect(transport).toHaveBeenCalledWith("SBIN", {
      timeframe: "1h",
      detectPatterns: false,
    });
    dispose();
  });

  it("routes US rows to the US provider without an India universe", () => {
    setUniverse("nifty200");
    const { api, dispose } = mountHook({
      symbol: () => "AAPL",
      market: () => "usa",
    });
    api.prefetch();
    expect(transport).toHaveBeenCalledWith("AAPL", {
      timeframe: "1D",
      detectPatterns: false,
      market: "usa",
    });
    dispose();
  });

  it("dedupes a second intent for the same frame while it is in flight", () => {
    const { api, dispose } = mountHook({ symbol: () => "RELIANCE" });
    api.prefetch();
    api.prefetch();
    expect(transport).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("skips while offline", () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const { api, dispose } = mountHook({ symbol: () => "RELIANCE" });
    api.prefetch();
    expect(transport).not.toHaveBeenCalled();
    dispose();
  });

  it("skips while the tab is hidden", () => {
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const { api, dispose } = mountHook({ symbol: () => "RELIANCE" });
    api.prefetch();
    expect(transport).not.toHaveBeenCalled();
    visible.mockRestore();
    dispose();
  });

  it("never prefetches a replay frame", () => {
    window.history.replaceState({}, "", "/screener?asof=2026-01-05");
    expect(isChartReplayLocation()).toBe(true);
    const { api, dispose } = mountHook({ symbol: () => "RELIANCE" });
    api.prefetch();
    expect(transport).not.toHaveBeenCalled();
    dispose();
  });

  it("honours an extra host gate", () => {
    const { api, dispose } = mountHook({
      symbol: () => "RELIANCE",
      enabled: () => false,
    });
    api.prefetch();
    expect(transport).not.toHaveBeenCalled();
    dispose();
  });

  it("waits out the hover dwell and a leave cancels it", () => {
    vi.useFakeTimers();
    const { api, dispose } = mountHook({
      symbol: () => "RELIANCE",
      hoverDelayMs: CHART_PREFETCH_HOVER_DELAY_MS,
    });
    api.prefetch();
    vi.advanceTimersByTime(CHART_PREFETCH_HOVER_DELAY_MS - 1);
    expect(transport).not.toHaveBeenCalled();
    api.cancel();
    vi.advanceTimersByTime(CHART_PREFETCH_HOVER_DELAY_MS + 10);
    expect(transport).not.toHaveBeenCalled();
    dispose();
  });

  it("runs after the hover dwell when the row stays hovered", () => {
    vi.useFakeTimers();
    const { api, dispose } = mountHook({
      symbol: () => "RELIANCE",
      hoverDelayMs: CHART_PREFETCH_HOVER_DELAY_MS,
    });
    api.prefetch();
    vi.advanceTimersByTime(CHART_PREFETCH_HOVER_DELAY_MS);
    expect(transport).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("caps concurrent prefetches and drains the queue as requests settle", async () => {
    const resolvers: Array<() => void> = [];
    transport.mockImplementation(
      () => new Promise<void>((resolve) => { resolvers.push(resolve); }),
    );
    const [symbol, setSymbol] = createSignal("A");
    const { api, dispose } = mountHook({ symbol });
    for (const next of ["A", "B", "C", "D", "E"]) {
      setSymbol(next);
      api.prefetch();
    }
    expect(transport).toHaveBeenCalledTimes(CHART_PREFETCH_MAX_CONCURRENT);
    resolvers[0]?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(transport).toHaveBeenCalledTimes(CHART_PREFETCH_MAX_CONCURRENT + 1);
    for (const resolve of resolvers.slice(1)) resolve();
    dispose();
  });

  it("drops a queued request when the row is left", async () => {
    const resolvers: Array<() => void> = [];
    transport.mockImplementation(
      () => new Promise<void>((resolve) => { resolvers.push(resolve); }),
    );
    const [symbol, setSymbol] = createSignal("A");
    const { api, dispose } = mountHook({ symbol });
    for (const next of ["A", "B", "C", "D"]) {
      setSymbol(next);
      api.prefetch();
    }
    // A/B/C run, D queued; leaving D's row drops it before a slot frees.
    expect(transport).toHaveBeenCalledTimes(CHART_PREFETCH_MAX_CONCURRENT);
    api.cancel();
    resolvers[0]?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(transport).toHaveBeenCalledTimes(CHART_PREFETCH_MAX_CONCURRENT);
    for (const resolve of resolvers.slice(1)) resolve();
    dispose();
  });

  it("warm the chart route module once per session", async () => {
    const loader = vi.fn(async () => ({}));
    __setChartRouteLoaderForTests(loader);
    const first = mountHook({ symbol: () => "RELIANCE", warmModule: true });
    first.api.prefetch();
    await preloadChartRoute();
    const second = mountHook({ symbol: () => "SBIN", warmModule: true });
    second.api.prefetch();
    await preloadChartRoute();
    expect(loader).toHaveBeenCalledTimes(1);
    first.dispose();
    second.dispose();
  });

  it("reads the route universe from the URL before the store scope", () => {
    setUniverse("nifty200");
    expect(chartPrefetchUniverse()).toBe("nifty200");
    window.history.replaceState({}, "", "/screener?universe=nifty50");
    expect(chartPrefetchUniverse()).toBe("nifty50");
    // A custom scope is unscoped, exactly like the chart route.
    window.history.replaceState({}, "", "/screener?universe=custom");
    expect(chartPrefetchUniverse()).toBeNull();
    window.history.replaceState({}, "", originalLocation());
  });
});

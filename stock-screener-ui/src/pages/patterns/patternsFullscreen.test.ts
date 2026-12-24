// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderSolidHook } from "@/test-utils/solidRenderHook";
import { fetchPatternHit, fetchSymbolChart } from "@/api/chartPatterns";
import { fetchQuotes } from "@/api/marketScreener";
import type {
  ChartIndicators,
  ChartPayload,
  PatternHitDTO,
  PatternMatrixHitDTO,
  PatternMatrixRow,
  SRZone,
} from "@/types/chartPatterns";
import { fullscreenHitKey } from "@/components/patterns/FullscreenPatternList";
import {
  __resetFullscreenChartCacheForTests,
  fullscreenChartCacheKey,
  fullscreenHitIdentity,
  getCachedSymbolChart,
  mergeFetchedHit,
  prefetchSymbolChart,
  usePatternFullscreen,
} from "./patternsFullscreen";
import { buildMatrixRows } from "./patternsDerived";

// The session gate must be deterministic — never let the wall clock decide
// whether a quote poll is armed.
const marketClock = vi.hoisted(() => ({
  isMarketOpenNow: vi.fn(() => true),
}));

vi.mock("@/state/holidays", () => ({ isMarketOpenNow: marketClock.isMarketOpenNow }));

vi.mock("@/api/chartPatterns", () => ({
  fetchPatternHit: vi.fn(),
  fetchSymbolChart: vi.fn(),
}));

vi.mock("@/api/marketScreener", () => ({
  fetchQuotes: vi.fn(),
}));

vi.mock("@/components/patterns/FullscreenPatternList", () => ({
  fullscreenHitKey: (hit: PatternHitDTO) =>
    `${hit.id ?? `${hit.symbol}|${hit.timeframe}|${hit.pattern_id}|${hit.start_date}`}`,
  newestHit: (hits: unknown[]) => hits?.[0] ?? null,
  sortHitsNewest: (hits: unknown[]) => [...hits],
}));

let hook: ReturnType<typeof renderSolidHook<ReturnType<typeof usePatternFullscreen>>> | undefined;

beforeEach(() => __resetFullscreenChartCacheForTests());

const chartPayload = (hits: PatternHitDTO[] = []): ChartPayload => ({
  symbol: "KAYNES",
  timeframe: "1D",
  candles: [{ t: "2026-11-13", o: 100, h: 100, l: 100, c: 100, v: 1 }],
  overlays: [],
  hits,
  stale: false,
});

const INDICATORS: ChartIndicators = {
  aligned: "candles",
  timeframe: "1D",
  session: "2026-11-13",
  partial_last: false,
  series: [{ id: "sma20", values: [100] }],
  crosses: [],
};

const SR_ZONES: SRZone[] = [
  {
    kind: "resistance",
    top: 110,
    bottom: 108,
    start_date: "2026-11-01",
    end_date: "2026-11-13",
    touches: 4,
    score: 0.9,
  },
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function candleSeries(count: number, price = 100) {
  return Array.from({ length: count }, (_, i) => ({
    t: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
    o: price,
    h: price,
    l: price,
    c: price,
    v: 1,
  }));
}

function indicatorsFor(count: number, timeframe = "1D"): ChartIndicators {
  return { ...INDICATORS, timeframe, series: [{ id: "sma20", values: Array(count).fill(100) }] };
}

function makeHit(id: number, end_date: string): PatternHitDTO {
  return {
    id,
    symbol: "KAYNES",
    name: null,
    timeframe: "1D",
    pattern_id: `pattern_${id}`,
    pattern_name: `Pattern ${id}`,
    family: "continuation",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80 - id,
    start_date: "2026-11-01",
    end_date,
    start_price: 100,
    end_price: 110,
    breakout_level: 110,
    target: 120,
    stop: 95,
    rr: 2,
    bars_ago: id,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
  };
}

type Api = ReturnType<typeof usePatternFullscreen>;
const settled = (api: Api) =>
  vi.waitFor(() => {
    expect(api.fullscreen()?.loading).toBe(false);
    expect(api.fullscreen()?.patternsLoading).toBe(false);
  });

describe("mergeFetchedHit (stored-hit resolve)", () => {
  const enrichedClick = (): PatternHitDTO => ({
    ...makeHit(11, "2026-11-13"),
    status: "forming",
    last_close: 998,
    day_change_pct: 0.81,
    display_status: "armed",
    pct_to_trigger: -0.2,
    breakout_score: 81.2,
    to_52w_high: -3.4,
    trigger_upper: 1000,
    trigger_lower: 975,
    candles: candleSeries(3, 998),
  });

  test("null/undefined fetched hit keeps the clicked hit untouched", () => {
    const clicked = enrichedClick();
    expect(mergeFetchedHit(clicked, null)).toBe(clicked);
    expect(mergeFetchedHit(clicked, undefined)).toBe(clicked);
  });

  test("fetched nulls do not clobber clicked enriched fields", () => {
    const merged = mergeFetchedHit(enrichedClick(), {
      ...makeHit(11, "2026-11-13"),
      confidence: 55.5,
      last_close: null,
      day_change_pct: null,
      display_status: null,
      pct_to_trigger: null,
      breakout_score: null,
      to_52w_high: null,
      trigger_upper: null,
      trigger_lower: null,
      candles: [],
    });
    // Defined fetched values win...
    expect(merged.confidence).toBe(55.5);
    // ...but the list values the dock must mirror survive the unenriched fetch.
    expect(merged.last_close).toBe(998);
    expect(merged.day_change_pct).toBe(0.81);
    expect(merged.display_status).toBe("armed");
    expect(merged.pct_to_trigger).toBe(-0.2);
    expect(merged.breakout_score).toBe(81.2);
    expect(merged.to_52w_high).toBe(-3.4);
    expect(merged.trigger_upper).toBe(1000);
    expect(merged.candles).toHaveLength(3);
  });

  test("defined falsy fetched values (0/false) still win over clicked", () => {
    const merged = mergeFetchedHit(enrichedClick(), {
      ...makeHit(11, "2026-11-13"),
      breakout_score: 0,
      volume_confirmed: false,
    });
    expect(merged.breakout_score).toBe(0);
    expect(merged.volume_confirmed).toBe(false);
  });
});

describe("usePatternFullscreen (page) stored-hit resolve keeps list enrichment", () => {
  beforeEach(() => {
    vi.mocked(fetchQuotes).mockResolvedValue([]);
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.clearAllMocks();
  });

  test("opening a stored card keeps enriched pill/BO/change when /hit returns nulls", async () => {
    const clicked: PatternHitDTO = {
      ...makeHit(11, "2026-11-13"),
      status: "forming",
      last_close: 998,
      day_change_pct: 0.81,
      display_status: "armed",
      pct_to_trigger: -0.2,
      breakout_score: 81.2,
      to_52w_high: -3.4,
      trigger_upper: 1000,
      trigger_lower: 975,
      candles: candleSeries(3, 998),
    };
    // Older-backend shape: no frame enrichment, derived fields null.
    vi.mocked(fetchPatternHit).mockResolvedValue({
      ...makeHit(11, "2026-11-13"),
      status: "forming",
      confidence: 55.5,
      last_close: null,
      day_change_pct: null,
      display_status: null,
      pct_to_trigger: null,
      breakout_score: null,
      to_52w_high: null,
      trigger_upper: null,
      trigger_lower: null,
      candles: [],
    });
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload());

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromCard(clicked);
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));

    const resolvedHit = api.fullscreen()?.hit;
    expect(resolvedHit?.confidence).toBe(55.5);
    expect(resolvedHit?.display_status).toBe("armed");
    expect(resolvedHit?.pct_to_trigger).toBe(-0.2);
    expect(resolvedHit?.breakout_score).toBe(81.2);
    expect(resolvedHit?.day_change_pct).toBe(0.81);
    expect(resolvedHit?.last_close).toBe(998);
  });
});

describe("usePatternFullscreen (page) hit selection across reloads", () => {
  beforeEach(() => {
    vi.mocked(fetchPatternHit).mockResolvedValue(null as never);
    vi.mocked(fetchQuotes).mockResolvedValue([{ symbol: "KAYNES", close: 2986, change: -12.94 }]);
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.clearAllMocks();
  });

  test("refresh preserves the selected hit instead of resetting to the newest", async () => {
    const newest = makeHit(1, "2026-11-13");
    const oldest = makeHit(3, "2026-11-11");
    vi.mocked(fetchSymbolChart).mockImplementation(async () =>
      chartPayload([newest, makeHit(2, "2026-11-12"), oldest]),
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    expect(api.fullscreen()?.hit?.id).toBe(newest.id);

    api.selectFullscreenHit(oldest);
    api.refreshSymbolChart();
    await settled(api);
    expect(api.fullscreen()?.hit?.id).toBe(oldest.id);
  });

  test("refresh sends refresh=1 on both phases and serves freshly fetched candles", async () => {
    let price = 100;
    vi.mocked(fetchSymbolChart).mockImplementation(async () => ({
      ...chartPayload(),
      candles: [{ t: "2026-11-13", o: price, h: price, l: price, c: price, v: 1 }],
    }));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    expect(api.fullscreen()?.candles[0].c).toBe(100);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);

    price = 200;
    vi.mocked(fetchSymbolChart).mockClear();
    api.refreshSymbolChart();
    await settled(api);

    // Cache was invalidated — the candle came from the wire, not the cached 100.
    expect(api.fullscreen()?.candles[0].c).toBe(200);
    const calls = vi.mocked(fetchSymbolChart).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => {
      const opts = call[2];
      return typeof opts === "object" && opts?.refresh === true;
    })).toBe(true);
    expect(calls[0][2]).toEqual(expect.objectContaining({ detectPatterns: false, refresh: true }));
  });

  test("a normal open does not send refresh=1", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async () => chartPayload());
    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetchSymbolChart).mock.calls.every((call) => {
      const opts = call[2];
      return typeof opts !== "object" || opts?.refresh !== true;
    })).toBe(true);
  });

  test("refresh takes the same-identity hit from the new payload (new close_bar_date wins)", async () => {
    const oldHit = { ...makeHit(1, "2026-11-13"), close_bar_date: null, last_close: 3550, day_change_pct: 3.5 };
    const newest = makeHit(2, "2026-11-13");
    const refreshed = { ...makeHit(1, "2026-11-13"), close_bar_date: "2026-11-16", last_close: 3600, day_change_pct: 2.86 };
    vi.mocked(fetchSymbolChart).mockImplementation(async () =>
      chartPayload([newest, oldHit]),
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    expect(api.fullscreen()?.hit?.id).toBe(newest.id); // fresh open defaults to newest

    api.selectFullscreenHit(oldHit);
    expect(api.fullscreen()?.hit?.id).toBe(oldHit.id);
    expect(api.fullscreen()?.hit?.close_bar_date).toBeNull();

    vi.mocked(fetchSymbolChart).mockImplementation(async () =>
      chartPayload([newest, refreshed]),
    );
    api.refreshSymbolChart();
    await settled(api);
    const hit = api.fullscreen()?.hit;
    expect(hit?.id).toBe(1); // identity preserved
    expect(hit?.close_bar_date).toBe("2026-11-16"); // object taken from the new payload
    expect(hit?.last_close).toBe(3600);
    expect(hit?.day_change_pct).toBe(2.86);
    expect(hit).not.toBe(oldHit); // not the stale old object
  });

  test("refresh preserves a card-opened hit without any explicit list selection", async () => {
    const newest = makeHit(1, "2026-11-13");
    const picked = makeHit(3, "2026-11-11");
    vi.mocked(fetchSymbolChart).mockImplementation(async () =>
      chartPayload([newest, makeHit(2, "2026-11-12"), picked]),
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromCard(picked);
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
    expect(api.fullscreen()?.hit?.id).toBe(picked.id);

    api.refreshSymbolChart();
    await settled(api);
    expect(api.fullscreen()?.hit?.id).toBe(picked.id);
  });

  test("refresh falls back to newest when the selected hit disappears", async () => {
    const newest = makeHit(1, "2026-11-13");
    const oldest = makeHit(3, "2026-11-11");
    let payloadHits = [newest, makeHit(2, "2026-11-12"), oldest];
    vi.mocked(fetchSymbolChart).mockImplementation(async () => chartPayload(payloadHits));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);

    api.selectFullscreenHit(oldest);
    payloadHits = [newest, makeHit(2, "2026-11-12")];
    api.refreshSymbolChart();
    await settled(api);
    expect(api.fullscreen()?.hit?.id).toBe(newest.id);
  });

  test("a fresh open with no prior hit still selects the newest hit", async () => {
    const newest = makeHit(1, "2026-11-13");
    vi.mocked(fetchSymbolChart).mockImplementation(async () =>
      chartPayload([newest, makeHit(2, "2026-11-12")]),
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    expect(api.fullscreen()?.hit?.id).toBe(newest.id);
  });
});

describe("usePatternFullscreen (page) live quote polling (15s, fake timers)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    marketClock.isMarketOpenNow.mockReturnValue(true);
    vi.mocked(fetchPatternHit).mockResolvedValue(null as never);
    vi.mocked(fetchSymbolChart).mockImplementation(async () => chartPayload());
    vi.mocked(fetchQuotes).mockResolvedValue([
      { symbol: "KAYNES", close: 2986, change: -12.94 },
    ]);
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.useRealTimers();
    vi.clearAllMocks();
    marketClock.isMarketOpenNow.mockReturnValue(true);
  });

  test("openFromSymbol fetches immediately, polls every 15s, stops on close", async () => {
    vi.mocked(fetchQuotes)
      .mockResolvedValueOnce([{ symbol: "KAYNES", close: 2986, change: -12.94 }])
      .mockResolvedValue([{ symbol: "KAYNES", close: 3010, change: -11.2 }]);

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");

    await vi.advanceTimersByTimeAsync(0);
    expect(fetchQuotes).toHaveBeenCalledTimes(1);
    expect(fetchQuotes).toHaveBeenCalledWith(["KAYNES"], expect.objectContaining({ signal: expect.anything() }));
    expect(api.fullscreen()?.livePrice).toBe(2986);
    expect(api.fullscreen()?.liveChange).toBe(-12.94);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchQuotes).toHaveBeenCalledTimes(2);
    expect(fetchQuotes).toHaveBeenLastCalledWith(["KAYNES"], expect.objectContaining({ signal: expect.anything() }));
    expect(api.fullscreen()?.livePrice).toBe(3010);
    expect(api.fullscreen()?.liveChange).toBe(-11.2);

    api.closeFullscreen();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchQuotes).toHaveBeenCalledTimes(2);
  });

  test("openFromCard fetches the quote and arms the same 15s poll", async () => {
    const hit = makeHit(7, "2026-11-13");
    vi.mocked(fetchQuotes).mockResolvedValueOnce([
      { symbol: "KAYNES", close: 2986, change: -12.94 },
    ]);

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromCard(hit);

    await vi.advanceTimersByTimeAsync(0);
    expect(fetchQuotes).toHaveBeenCalledTimes(1);
    expect(fetchQuotes).toHaveBeenCalledWith(["KAYNES"], expect.objectContaining({ signal: expect.anything() }));
    expect(api.fullscreen()?.livePrice).toBe(2986);
    expect(api.fullscreen()?.liveChange).toBe(-12.94);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchQuotes).toHaveBeenCalledTimes(2);

    api.closeFullscreen();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchQuotes).toHaveBeenCalledTimes(2);
  });

  test("timeframe change clears live price immediately, repopulates on the next tick", async () => {
    vi.mocked(fetchQuotes)
      .mockResolvedValueOnce([{ symbol: "KAYNES", close: 2986, change: -12.94 }])
      .mockResolvedValueOnce([{ symbol: "KAYNES", close: 3010, change: -11.2 }])
      .mockResolvedValue([{ symbol: "KAYNES", close: 3055, change: -9.1 }]);

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await vi.advanceTimersByTimeAsync(0);
    expect(api.fullscreen()?.livePrice).toBe(2986);

    api.changeFullscreenTimeframe("1h");
    expect(api.fullscreen()?.timeframe).toBe("1h");
    expect(api.fullscreen()?.livePrice).toBeNull();
    expect(api.fullscreen()?.liveChange).toBeNull();

    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchQuotes).toHaveBeenCalledTimes(3);
    expect(api.fullscreen()?.livePrice).toBe(3055);
    expect(api.fullscreen()?.liveChange).toBe(-9.1);
  });

  test("as-of historical clears live price and pauses polling; returning to live refetches", async () => {
    vi.mocked(fetchQuotes).mockResolvedValue([
      { symbol: "KAYNES", close: 2986, change: -12.94 },
    ]);

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await vi.advanceTimersByTimeAsync(0);
    expect(api.fullscreen()?.livePrice).toBe(2986);
    expect(fetchQuotes).toHaveBeenCalledTimes(1);

    api.changeFullscreenAsOf("2026-11-10", null);
    expect(api.fullscreen()?.asOf).toBe("2026-11-10");
    expect(api.fullscreen()?.appliedAsOf).toBeNull();
    expect(api.fullscreen()?.livePrice).toBeNull();
    expect(api.fullscreen()?.liveChange).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.fullscreen()?.appliedAsOf).toBe("2026-11-10");

    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchQuotes).toHaveBeenCalledTimes(1); // no poll while historical

    api.changeFullscreenAsOf(null, null);
    expect(api.fullscreen()?.asOf).toBeNull();
    expect(api.fullscreen()?.appliedAsOf).toBe("2026-11-10");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchQuotes).toHaveBeenCalledTimes(2); // restarted: immediate fetch
    expect(api.fullscreen()?.livePrice).toBe(2986);
    expect(api.fullscreen()?.appliedAsOf).toBeNull();

    api.closeFullscreen();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchQuotes).toHaveBeenCalledTimes(2);
  });

  test("a failed live as-of reset fetches the quote exactly once", async () => {
    vi.mocked(fetchQuotes).mockResolvedValue([
      { symbol: "KAYNES", close: 2986, change: -12.94 },
    ]);

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchQuotes).toHaveBeenCalledTimes(1);

    vi.mocked(fetchSymbolChart).mockRejectedValueOnce(new Error("reset down"));
    api.changeFullscreenAsOf(null, null);
    await vi.advanceTimersByTimeAsync(0);

    // The sync restart arms the poll; the failure catch must not arm it again.
    expect(fetchQuotes).toHaveBeenCalledTimes(2);
    expect(api.fullscreen()?.asOf).toBeNull();
    expect(api.fullscreen()?.chartError).toBe("request_failed");
  });

  test("closed market: no immediate quote fetch and no 15s interval", async () => {
    marketClock.isMarketOpenNow.mockReturnValue(false);
    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");

    await vi.advanceTimersByTimeAsync(0);
    expect(fetchQuotes).not.toHaveBeenCalled();
    expect(api.fullscreen()?.livePrice).toBeNull();
    expect(vi.getTimerCount()).toBe(0); // startLivePoll armed nothing

    // A closed quote cannot change — well past one poll interval is still quiet.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchQuotes).not.toHaveBeenCalled();
  });

  test("closed market: card opens and timeframe changes stay quiet; reopening restores the poll", async () => {
    marketClock.isMarketOpenNow.mockReturnValue(false);
    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;

    api.openFromCard(makeHit(7, "2026-11-13"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchQuotes).not.toHaveBeenCalled();

    api.changeFullscreenTimeframe("1h");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchQuotes).not.toHaveBeenCalled();

    marketClock.isMarketOpenNow.mockReturnValue(true);
    api.openFromSymbol("KAYNES");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchQuotes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchQuotes).toHaveBeenCalledTimes(2);
  });
});

describe("usePatternFullscreen (page) stale marker vs displayed candle date", () => {
  beforeEach(() => {
    vi.mocked(fetchPatternHit).mockResolvedValue(null as never);
    vi.mocked(fetchQuotes).mockResolvedValue([{ symbol: "KAYNES", close: 2986, change: -12.94 }]);
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.clearAllMocks();
  });

  // A stale-first frame: `as_of` stays pinned to the detection frame while the
  // displayed series has had today's tape bar appended.
  const staleChart = (candleDates: string[], asOf?: string | null): ChartPayload => ({
    ...chartPayload(),
    candles: candleDates.map((t, i) => ({
      t,
      o: 100 + i,
      h: 101 + i,
      l: 99 + i,
      c: 100 + i,
      v: 1,
    })),
    stale: true,
    ...(asOf === undefined ? {} : { as_of: asOf }),
  });

  test("a displayed candle newer than as_of clears the stale marker", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      staleChart(["2026-11-12", "2026-11-13", "2026-11-16"], "2026-11-13"),
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(api.fullscreen()?.stale).toBe(false);
    expect(api.fullscreen()?.dataAsOf).toBeNull();
  });

  test("a daily bar stamped 18:30Z belongs to the next IST session", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      staleChart(["2026-11-12T18:30:00Z", "2026-11-13T18:30:00Z"], "2026-11-13"),
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(api.fullscreen()?.stale).toBe(false);
    expect(api.fullscreen()?.dataAsOf).toBeNull();
  });

  test("a series ending on as_of keeps the stale marker and its date", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      staleChart(["2026-11-12", "2026-11-13"], "2026-11-13"),
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(api.fullscreen()?.stale).toBe(true);
    expect(api.fullscreen()?.dataAsOf).toBe("2026-11-13");
  });

  test("no as_of keeps the previous behavior", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(staleChart(["2026-11-12", "2026-11-16"], null));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(api.fullscreen()?.stale).toBe(true);
    expect(api.fullscreen()?.dataAsOf).toBeNull();
  });

  test("a current display keeps detection_as_of for the dock caveat", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue({
      ...staleChart(["2026-11-13", "2026-11-16"], "2026-11-16"),
      stale: false,
      detection_as_of: "2026-11-13",
    });

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(api.fullscreen()?.stale).toBe(false);
    expect(api.fullscreen()?.detectionAsOf).toBe("2026-11-13");
  });

  test("a payload without detection_as_of leaves the field null", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(staleChart(["2026-11-16"], "2026-11-16"));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(api.fullscreen()?.detectionAsOf).toBeNull();
  });

  test("plumbs indicators and sr_zones through candle and pattern phases", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async () => ({
      ...chartPayload([makeHit(1, "2026-11-13")]),
      indicators: INDICATORS,
      sr_zones: SR_ZONES,
    }));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(api.fullscreen()?.indicators).toEqual(INDICATORS);
    expect(api.fullscreen()?.srZones).toEqual(SR_ZONES);

    api.changeFullscreenTimeframe("1h");
    await settled(api);
    expect(api.fullscreen()?.timeframe).toBe("1h");
    expect(api.fullscreen()?.indicators).toEqual(INDICATORS);
    expect(api.fullscreen()?.srZones).toHaveLength(1);

    api.refreshSymbolChart();
    await settled(api);
    expect(api.fullscreen()?.indicators).toEqual(INDICATORS);
    expect(api.fullscreen()?.srZones).toEqual(SR_ZONES);
  });
});

describe("usePatternFullscreen (page) timeframe switch integrity", () => {
  beforeEach(() => {
    vi.mocked(fetchPatternHit).mockResolvedValue(null as never);
    vi.mocked(fetchQuotes).mockResolvedValue([
      { symbol: "KAYNES", close: 2986, change: -12.94 },
    ]);
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.clearAllMocks();
  });

  test("1D -> 5m clears the old hit immediately and never draws it during phase 2", async () => {
    const dailyHit = makeHit(1, "2026-11-13");
    vi.mocked(fetchSymbolChart).mockImplementation(async () => chartPayload([dailyHit]));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    expect(api.fullscreen()?.hit?.id).toBe(dailyHit.id);

    const phase1 = deferred<ChartPayload>();
    const phase2 = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart)
      .mockImplementationOnce(() => phase1.promise)
      .mockImplementationOnce(() => phase2.promise);

    api.changeFullscreenTimeframe("5m");
    expect(api.fullscreen()?.timeframe).toBe("5m");
    expect(api.fullscreen()?.hit).toBeNull();
    expect(api.fullscreen()?.hits).toEqual([]);
    // Honest loading: the old 1D series must not sit under the new 5m label.
    // The hit is dropped for the same reason and the skeleton owns the chart.
    expect(api.fullscreen()?.candles).toEqual([]);
    expect(api.fullscreen()?.loading).toBe(true);

    // Phase 1 echoes the old daily hit: the candles-only patch must not adopt it.
    phase1.resolve({
      ...chartPayload([dailyHit]),
      timeframe: "5m",
      candles: candleSeries(2),
    });
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
    expect(api.fullscreen()?.hit).toBeNull();
    expect(api.fullscreen()?.candles).toHaveLength(2);
    expect(api.fullscreen()?.patternsLoading).toBe(true); // still inside phase 2

    phase2.resolve({ ...chartPayload(), timeframe: "5m", candles: candleSeries(2) });
    await settled(api);
    expect(api.fullscreen()?.hit).toBeNull();
    expect(api.fullscreen()?.hits).toEqual([]);
  });

  test("phase-2 hits carrying the old timeframe are dropped", async () => {
    const dailyHit = makeHit(1, "2026-11-13");
    const fiveMinHit = { ...makeHit(2, "2026-11-20"), timeframe: "5m" };
    vi.mocked(fetchSymbolChart).mockImplementation(async (_symbol, tf) =>
      chartPayload(tf === "5m" ? [dailyHit, fiveMinHit] : [dailyHit]),
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);

    api.changeFullscreenTimeframe("5m");
    await settled(api);
    expect(api.fullscreen()?.hits).toEqual([fiveMinHit]);
    expect(api.fullscreen()?.hit?.id).toBe(fiveMinHit.id);
    expect(api.fullscreen()?.hit?.timeframe).toBe("5m");
  });

  test("a failed switch shows an error and no stale candles/hit, even after restoring the old frame", async () => {
    const dailyHit = makeHit(1, "2026-11-13");
    vi.mocked(fetchSymbolChart).mockImplementation(async () => chartPayload([dailyHit]));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    expect(api.fullscreen()?.candles).toHaveLength(1);

    const failedSwitch = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart).mockImplementationOnce(() => failedSwitch.promise);
    api.changeFullscreenTimeframe("5m");
    failedSwitch.reject(new Error("candles down"));

    await vi.waitFor(() => expect(api.fullscreen()?.chartError).toBe("request_failed"));
    expect(api.fullscreen()?.chartNote).toBe("Could not load candles for KAYNES 5m.");
    expect(api.fullscreen()?.candles).toEqual([]);
    expect(api.fullscreen()?.hit).toBeNull();
    expect(api.fullscreen()?.hits).toEqual([]);
    expect(api.fullscreen()?.loading).toBe(false);

    // Restoring the previous frame reloads from the wire; the failed 5m switch
    // must not have kept a stale daily hit to resurrect.
    const failedRestore = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockImplementationOnce(() => failedRestore.promise);
    // Expire the 1D cache so the restore really hits the failing request.
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60_000);
    api.changeFullscreenTimeframe("1D");
    nowSpy.mockRestore();
    expect(api.fullscreen()?.hit).toBeNull();
    failedRestore.reject(new Error("candles still down"));
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
    expect(api.fullscreen()?.hit).toBeNull();
    expect(api.fullscreen()?.hits).toEqual([]);
    expect(api.fullscreen()?.candles).toEqual([]);
  });

  test("switching timeframe drops the previous frame's candles, indicators and zones", async () => {
    const daily = {
      ...chartPayload([makeHit(1, "2026-11-13")]),
      indicators: INDICATORS,
      sr_zones: SR_ZONES,
    };
    vi.mocked(fetchSymbolChart).mockImplementation(async (_symbol, tf) =>
      tf === "1D" ? daily : chartPayload(),
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    expect(api.fullscreen()?.indicators).not.toBeNull();
    expect(api.fullscreen()?.srZones).toHaveLength(1);

    const phase1 = deferred<ChartPayload>();
    const phase2 = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart)
      .mockImplementationOnce(() => phase1.promise)
      .mockImplementationOnce(() => phase2.promise);

    api.changeFullscreenTimeframe("5m");
    // The old daily series and every 1D indicator payload must drop: neither a
    // stale 1D candle nor a stale SMA may be labelled as the 5m frame.
    expect(api.fullscreen()?.candles).toEqual([]);
    expect(api.fullscreen()?.indicators).toBeNull();
    expect(api.fullscreen()?.srZones).toEqual([]);
    expect(api.fullscreen()?.loading).toBe(true);

    phase1.resolve({ ...chartPayload(), timeframe: "5m", candles: candleSeries(2) });
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
    expect(api.fullscreen()?.indicators).toBeNull();
    expect(api.fullscreen()?.srZones).toEqual([]);

    phase2.resolve({ ...chartPayload(), timeframe: "5m", candles: candleSeries(2) });
    await settled(api);
  });

  test("phase-2 extra candle is applied together with its indicator bundle", async () => {
    const phase1 = {
      ...chartPayload(),
      candles: candleSeries(100),
      indicators: indicatorsFor(100),
    };
    const phase2 = {
      ...chartPayload([makeHit(1, "2026-11-13")]),
      candles: candleSeries(101),
      indicators: indicatorsFor(101),
    };
    vi.mocked(fetchSymbolChart).mockImplementation(async (_symbol, _tf, opts) =>
      typeof opts === "object" && opts?.detectPatterns ? phase2 : phase1,
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(api.fullscreen()?.candles).toHaveLength(101);
    expect(api.fullscreen()?.indicators?.series[0].values).toHaveLength(101);
  });
});

describe("usePatternFullscreen (page) first-paint without a skeleton", () => {
  beforeEach(() => {
    vi.mocked(fetchPatternHit).mockResolvedValue(null as never);
    vi.mocked(fetchQuotes).mockResolvedValue([
      { symbol: "KAYNES", close: 2986, change: -12.94 },
    ]);
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.clearAllMocks();
  });

  const matrixRowFor = (best: PatternMatrixHitDTO): PatternMatrixRow => ({
    symbol: best.symbol,
    name: null,
    ltp: null,
    day_change_pct: null,
    timeframes: {
      [best.timeframe]: {
        direction: "bullish",
        status: "confirmed",
        count: 1,
        confidence: best.confidence,
        patterns: [best.pattern_id],
        best_id: best.id,
      },
    },
    hits: [],
    best,
    hit_count: 1,
  });

  test("card open with populated hit candles paints them on the first tick", async () => {
    const pending = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockImplementation(() => pending.promise);
    const hit = { ...makeHit(1, "2026-11-13"), candles: candleSeries(4) };

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromCard(hit);

    // Synchronous first tick: the card's own candles are already painted.
    expect(api.fullscreen()?.candles).toHaveLength(4);
    expect(api.fullscreen()?.loading).toBe(true);

    pending.resolve(chartPayload());
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
  });

  test("matrix row-body click with enriched results paints candles on the first tick", async () => {
    const slim = makeHit(7, "2026-11-13");
    const enriched = { ...slim, candles: candleSeries(3) };
    const row = matrixRowFor(slim);
    const clicked = buildMatrixRows([row], [enriched], 1)[0].best!;
    // The enriched swap keeps the full runtime object behind the slim row type.
    expect((clicked as PatternHitDTO).candles).toHaveLength(3);

    const pending = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockImplementation(() => pending.promise);

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromCard(clicked);

    expect(api.fullscreen()?.candles).toHaveLength(3);
    expect(api.fullscreen()?.loading).toBe(true);

    pending.resolve(chartPayload());
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
  });

  test("matrix click without a matching enriched hit keeps the slim best and fetches", async () => {
    const slim = makeHit(7, "2026-11-13");
    const other = makeHit(8, "2026-11-12");
    const row = matrixRowFor(slim);
    const clicked = buildMatrixRows([row], [other], 1)[0].best!;
    expect(clicked).toBe(slim);
    expect("candles" in clicked).toBe(false);

    vi.mocked(fetchSymbolChart).mockImplementation(async () => ({
      ...chartPayload([slim]),
      candles: candleSeries(2),
    }));
    // The slim hit carries only identity fields; the dock re-loads the full
    // hit by id on open, so notes/trendlines come from that fetch.
    vi.mocked(fetchPatternHit).mockResolvedValue({
      ...makeHit(7, "2026-11-13"),
      notes: "full hit notes",
    });

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromCard(clicked);

    expect(api.fullscreen()?.candles).toEqual([]);
    expect(api.fullscreen()?.loading).toBe(true);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
    expect(api.fullscreen()?.candles).toHaveLength(2);
    expect(fetchPatternHit).toHaveBeenCalledWith(7);
    expect(api.fullscreen()?.hit?.notes).toBe("full hit notes");
  });

  test("matrix best-hit without candles paints the warm cache on the first tick", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async () => ({
      ...chartPayload([makeHit(1, "2026-11-13")]),
      candles: candleSeries(3),
    }));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    api.closeFullscreen();

    // A matrix row-body click carries a slim hit (no candles); the warm frame
    // must still paint synchronously instead of dropping to the skeleton.
    api.openFromCard(makeHit(1, "2026-11-13"));
    expect(api.fullscreen()?.candles).toHaveLength(3);
    expect(api.fullscreen()?.loading).toBe(true);
  });

  test("matrix best-hit still paints the in-place frame when the cache has expired", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async () => ({
      ...chartPayload([makeHit(1, "2026-11-13")]),
      candles: candleSeries(3),
    }));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.previewFromSymbol("KAYNES");
    await settled(api);
    expect(api.fullscreen()?.candles).toHaveLength(3);

    const pending = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart).mockImplementation(() => pending.promise);
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60_000);
    // A different pattern on the same symbol+frame: not the pinned identity,
    // but the painted candle series is still the right frame to keep.
    api.openFromCard(makeHit(2, "2026-11-12"));
    nowSpy.mockRestore();

    expect(api.fullscreen()?.candles).toHaveLength(3);
    expect(api.fullscreen()?.loading).toBe(true);

    pending.resolve(chartPayload());
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
  });

  test("re-opening the same symbol+timeframe within the TTL paints cached candles on tick one", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async () => ({
      ...chartPayload([makeHit(1, "2026-11-13")]),
      candles: candleSeries(6),
    }));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    expect(api.fullscreen()?.candles).toHaveLength(6);

    api.closeFullscreen();
    const pending = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart).mockImplementation(() => pending.promise);

    // A card re-open of the same frame still bypasses the warm cache today.
    api.openFromCard(makeHit(1, "2026-11-13"));
    expect(api.fullscreen()?.loading).toBe(true);
    expect(api.fullscreen()?.candles).toHaveLength(6);

    pending.resolve(chartPayload());
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
  });

  test("previewed hit pinned by a card click sends no extra chart fetch", async () => {
    const previewed = makeHit(3, "2026-11-11");
    vi.mocked(fetchSymbolChart).mockImplementation(async () =>
      chartPayload([previewed, makeHit(1, "2026-11-13")]),
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.previewFromSymbol("KAYNES");
    await settled(api);
    const resolved = api.fullscreen()?.hit;
    expect(resolved?.id).toBe(previewed.id);
    expect(api.fullscreen()?.pinned).toBe(false);

    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchPatternHit).mockClear();
    api.openFromCard(resolved!);

    expect(api.fullscreen()?.pinned).toBe(true);
    expect(fetchSymbolChart).not.toHaveBeenCalled();
    expect(fetchPatternHit).not.toHaveBeenCalled();
  });

  test("switching to a cached timeframe paints its candles on the first tick", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async (_symbol, tf) => ({
      ...chartPayload([makeHit(1, "2026-11-13")]),
      timeframe: tf,
      candles: tf === "5m" ? candleSeries(2) : candleSeries(5),
    }));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    api.changeFullscreenTimeframe("5m");
    await settled(api);
    expect(api.fullscreen()?.candles).toHaveLength(2);

    api.changeFullscreenTimeframe("1D");
    expect(api.fullscreen()?.timeframe).toBe("1D");
    expect(api.fullscreen()?.candles).toHaveLength(5);
  });

  test("switching to an uncached timeframe clears the previous chart to an honest skeleton", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async () => ({
      ...chartPayload([makeHit(1, "2026-11-13")]),
      candles: candleSeries(5),
    }));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);

    const pending = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart).mockImplementation(() => pending.promise);

    api.changeFullscreenTimeframe("15m");
    expect(api.fullscreen()?.timeframe).toBe("15m");
    expect(api.fullscreen()?.loading).toBe(true);
    // No cached 15m frame exists, so the old frame's hit *and* its candles
    // must clear instead of painting 1D data under the 15m label.
    expect(api.fullscreen()?.hit).toBeNull();
    expect(api.fullscreen()?.candles).toEqual([]);

    pending.reject(new Error("timeout"));
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
    expect(api.fullscreen()?.candles).toEqual([]);
  });
});

describe("usePatternFullscreen (page) preview → click coalescing", () => {
  beforeEach(() => {
    vi.mocked(fetchPatternHit).mockResolvedValue(null as never);
    vi.mocked(fetchQuotes).mockResolvedValue([
      { symbol: "KAYNES", close: 2986, change: -12.94 },
    ]);
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.clearAllMocks();
  });

  test("a click during an in-flight hover preview joins the preview fetch", async () => {
    const phase1 = deferred<ChartPayload>();
    const phase2 = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockImplementation((_symbol, _tf, opts) =>
      (opts as { detectPatterns?: boolean } | undefined)?.detectPatterns
        ? phase2.promise
        : phase1.promise,
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.previewFromSymbol("KAYNES");
    expect(
      vi.mocked(fetchSymbolChart).mock.calls.filter(
        (call) => (call[2] as { detectPatterns?: boolean } | undefined)?.detectPatterns === false,
      ),
    ).toHaveLength(1);

    api.openFromSymbol("KAYNES");
    // The click must attach to the preview's phase-1 promise, not start a
    // second candle fetch for the same cache key.
    expect(
      vi.mocked(fetchSymbolChart).mock.calls.filter(
        (call) => (call[2] as { detectPatterns?: boolean } | undefined)?.detectPatterns === false,
      ),
    ).toHaveLength(1);

    phase1.resolve({ ...chartPayload(), candles: candleSeries(3) });
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
    expect(api.fullscreen()?.candles).toHaveLength(3);
    expect(api.fullscreen()?.pinned).toBe(true);

    phase2.resolve({ ...chartPayload([makeHit(1, "2026-11-13")]), candles: candleSeries(3) });
    await settled(api);
    expect(api.fullscreen()?.hit?.id).toBe(1);
    // One phase-1 candle fetch and one phase-2 detection fetch, total.
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
  });

  test("a click while preview detection is in flight joins that phase-2 fetch", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation((_symbol, _tf, opts) =>
      (opts as { detectPatterns?: boolean } | undefined)?.detectPatterns
        ? new Promise(() => {})
        : Promise.resolve({ ...chartPayload(), candles: candleSeries(3) }),
    );

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.previewFromSymbol("KAYNES");
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
    expect(api.fullscreen()?.patternsLoading).toBe(true);
    const detectionCalls = () =>
      vi.mocked(fetchSymbolChart).mock.calls.filter(
        (call) => (call[2] as { detectPatterns?: boolean } | undefined)?.detectPatterns === true,
      ).length;
    expect(detectionCalls()).toBe(1);

    // Re-open (pin) while detection is still running: the pinned load must not
    // open a second detection request for the same key.
    api.openFromSymbol("KAYNES");
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
    expect(detectionCalls()).toBe(1);
  });
});

describe("usePatternFullscreen (page) failure surfacing", () => {
  beforeEach(() => {
    vi.mocked(fetchPatternHit).mockResolvedValue(null as never);
    vi.mocked(fetchQuotes).mockResolvedValue([
      { symbol: "KAYNES", close: 2986, change: -12.94 },
    ]);
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.clearAllMocks();
  });

  test("a failed as-of fetch restores the previous live frame and surfaces the error", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async (_symbol, _tf, opts) => {
      const options = opts as { asOf?: string } | undefined;
      if (options?.asOf) throw new Error("replay down");
      return chartPayload([makeHit(1, "2026-11-13")]);
    });

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    const previousFrame = api.fullscreen();
    expect(previousFrame?.asOf).toBeNull();
    expect(previousFrame?.candles).toHaveLength(1);

    api.changeFullscreenAsOf("2026-11-10", null);
    expect(api.fullscreen()?.asOf).toBe("2026-11-10");

    await vi.waitFor(() => expect(api.fullscreen()?.chartError).toBe("request_failed"));

    // The failed replay must not claim the historical frame or drop the live
    // chart that is still on screen.
    expect(api.fullscreen()?.asOf).toBeNull();
    expect(api.fullscreen()?.appliedAsOf).toBeNull();
    expect(api.fullscreen()?.fromDate).toBeNull();
    expect(api.fullscreen()?.candles).toEqual(previousFrame?.candles);
    expect(api.fullscreen()?.hit?.id).toBe(previousFrame?.hit?.id);
    expect(api.fullscreen()?.loading).toBe(false);
  });

  test("a failed refresh with painted candles surfaces chartError and keeps the frame", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async (_symbol, _tf, opts) => {
      const options = opts as { refresh?: boolean } | undefined;
      if (options?.refresh) throw new Error("refresh down");
      return chartPayload([makeHit(1, "2026-11-13")]);
    });

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    expect(api.fullscreen()?.candles).toHaveLength(1);

    api.refreshSymbolChart();

    await vi.waitFor(() => expect(api.fullscreen()?.chartError).toBe("request_failed"));
    expect(api.fullscreen()?.chartNote).toContain("Could not load candles");
    expect(api.fullscreen()?.candles).toHaveLength(1);
    expect(api.fullscreen()?.loading).toBe(false);
  });

  test("a failed card open surfaces chartError instead of silently stopping", async () => {
    vi.mocked(fetchSymbolChart).mockRejectedValue(new Error("chart down"));

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromCard(makeHit(1, "2026-11-13"));

    await vi.waitFor(() => expect(api.fullscreen()?.chartError).toBe("request_failed"));
    expect(api.fullscreen()?.chartNote).toContain("Could not load chart");
    expect(api.fullscreen()?.loading).toBe(false);
  });
});

describe("usePatternFullscreen (page) chart prefetch", () => {
  beforeEach(() => {
    vi.mocked(fetchPatternHit).mockResolvedValue(null as never);
    vi.mocked(fetchQuotes).mockResolvedValue([
      { symbol: "KAYNES", close: 100, change: 1 },
    ]);
    vi.mocked(fetchSymbolChart).mockImplementation(async (symbol, tf, opts) => ({
      ...chartPayload(typeof opts === "object" && opts?.detectPatterns ? [makeHit(1, "2026-11-13")] : []),
      symbol,
      timeframe: tf,
    }));
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.clearAllMocks();
  });

  test("prefetch fills the cache but leaves fullscreen untouched", async () => {
    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;

    await api.prefetchSymbolChart("KAYNES");

    // Page defaults detect live: candles + patterns phases, both cached.
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
    expect(api.fullscreen()).toBeNull();
  });

  test("opening after a prefetch paints without a second fetchSymbolChart call", async () => {
    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    await api.prefetchSymbolChart("KAYNES");
    vi.mocked(fetchSymbolChart).mockClear();

    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(fetchSymbolChart).not.toHaveBeenCalled();
    expect(api.fullscreen()?.symbol).toBe("KAYNES");
    expect(api.fullscreen()?.candles).toHaveLength(1);
    expect(api.fullscreen()?.hit?.id).toBe(1);
  });

  test("prefetching during an open chart does not disturb it", async () => {
    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    const before = api.fullscreen();

    await api.prefetchSymbolChart("OTHER");

    expect(api.fullscreen()?.symbol).toBe("KAYNES");
    expect(api.fullscreen()?.loading).toBe(false);
    expect(api.fullscreen()?.candles).toBe(before?.candles);

    // The prefetch must not bump the request token: a refresh still supersedes.
    vi.mocked(fetchSymbolChart).mockClear();
    api.refreshSymbolChart();
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
    expect(fetchSymbolChart).toHaveBeenCalled();
  });

  test("the module export accepts the host frame defaults", async () => {
    await prefetchSymbolChart("KAYNES", { timeframe: "1h", lookbackBars: 250, detectPatterns: false });

    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetchSymbolChart)).toHaveBeenCalledWith(
      "KAYNES",
      "1h",
      expect.objectContaining({ detectPatterns: false, lookbackBars: 250 }),
    );
  });
});

describe("fullscreen hit identity", () => {
  const hit = (overrides: Record<string, unknown>) =>
    ({
      id: 7,
      symbol: "AAA",
      timeframe: "1D",
      pattern_id: "double_bottom",
      start_date: "2026-01-01",
      ...overrides,
    }) as unknown as PatternHitDTO;

  test("the page identity and the list key agree", () => {
    for (const candidate of [hit({}), hit({ id: null })]) {
      expect(fullscreenHitIdentity(candidate)).toBe(fullscreenHitKey(candidate));
    }
  });

  test("stored hits key on their id; live hits key on their identity fields", () => {
    expect(fullscreenHitIdentity(hit({}))).toBe("7");
    expect(fullscreenHitIdentity(hit({ id: null }))).toBe("AAA|1D|double_bottom|2026-01-01");
  });
});

describe("usePatternFullscreen market threading (dock US fetch)", () => {
  beforeEach(() => {
    vi.mocked(fetchPatternHit).mockResolvedValue(null as never);
    vi.mocked(fetchQuotes).mockResolvedValue([{ symbol: "AAPL", close: 200, change: 1 }]);
    vi.mocked(fetchSymbolChart).mockImplementation(async () => chartPayload());
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.clearAllMocks();
  });

  const fetchOpts = () =>
    vi.mocked(fetchSymbolChart).mock.calls.map(([, , opts]) => opts) as Record<string, unknown>[];

  test("openFromSymbol with market=usa stores it on state and sends it on every fetch phase", async () => {
    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;

    api.openFromSymbol("AAPL", undefined, undefined, "usa");
    await settled(api);

    expect(api.fullscreen()?.market).toBe("usa");
    expect(fetchOpts().length).toBeGreaterThan(0);
    for (const opts of fetchOpts()) expect(opts).toMatchObject({ market: "usa" });
  });

  test("openFromSymbol without a market preserves the undefined India default (no market opt sent)", async () => {
    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;

    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(api.fullscreen()?.market).toBeUndefined();
    expect(fetchOpts().length).toBeGreaterThan(0);
    for (const opts of fetchOpts()) expect(opts).not.toHaveProperty("market");
  });

  test("a universe-scoped hook sends universe on every symbol-chart fetch phase", async () => {
    hook = renderSolidHook(() =>
      usePatternFullscreen({ timeframe: "1D", universe: () => "nifty50" }),
    );
    const api = hook.result.current;

    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(fetchOpts().length).toBeGreaterThan(0);
    for (const opts of fetchOpts()) expect(opts).toMatchObject({ universe: "nifty50" });
  });

  test("an unscoped hook sends no universe opt (newest-row default unchanged)", async () => {
    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;

    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(fetchOpts().length).toBeGreaterThan(0);
    for (const opts of fetchOpts()) expect(opts).not.toHaveProperty("universe");
  });

  // F2: the list maps `custom` to an unscoped query (chartPatterns baseQuery /
  // loadSymbolDetail), so the dock must not filter stored hits to `custom` jobs.
  test("a custom-scoped hook sends no universe opt (matches the unscoped list)", async () => {
    hook = renderSolidHook(() =>
      usePatternFullscreen({ timeframe: "1D", universe: () => "custom" }),
    );
    const api = hook.result.current;

    api.openFromSymbol("KAYNES");
    await settled(api);

    expect(fetchOpts().length).toBeGreaterThan(0);
    for (const opts of fetchOpts()) expect(opts).not.toHaveProperty("universe");
  });

  test("refresh and timeframe change keep the usa market on state and fetch", async () => {
    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;

    api.openFromSymbol("AAPL", undefined, undefined, "usa");
    await settled(api);

    vi.mocked(fetchSymbolChart).mockClear();
    api.refreshSymbolChart();
    await settled(api);
    expect(api.fullscreen()?.market).toBe("usa");
    for (const opts of fetchOpts()) expect(opts).toMatchObject({ market: "usa" });

    vi.mocked(fetchSymbolChart).mockClear();
    api.changeFullscreenTimeframe("5m");
    await settled(api);
    expect(api.fullscreen()?.market).toBe("usa");
    expect(api.fullscreen()?.timeframe).toBe("5m");
    for (const opts of fetchOpts()) expect(opts).toMatchObject({ market: "usa" });
  });

  test("as-of reload keeps the usa market on the fetch", async () => {
    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;

    api.openFromSymbol("AAPL", undefined, undefined, "usa");
    await settled(api);

    vi.mocked(fetchSymbolChart).mockClear();
    api.changeFullscreenAsOf("2026-12-01", null);
    await settled(api);

    expect(api.fullscreen()?.market).toBe("usa");
    for (const opts of fetchOpts()) expect(opts).toMatchObject({ market: "usa" });
  });

  test("a usa frame does not arm the India live-quote poll", async () => {
    marketClock.isMarketOpenNow.mockReturnValue(true);
    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;

    api.openFromSymbol("AAPL", undefined, undefined, "usa");
    await settled(api);

    expect(vi.mocked(fetchQuotes)).not.toHaveBeenCalled();
  });

  test("prefetchSymbolChart forwards market=usa to the fetch", async () => {
    await prefetchSymbolChart("AAPL", { market: "usa" });

    expect(fetchOpts().length).toBeGreaterThan(0);
    for (const opts of fetchOpts()) expect(opts).toMatchObject({ market: "usa" });
  });

  test("cache keys keep the legacy India format and namespace usa separately", () => {
    expect(fullscreenChartCacheKey("AAPL", "1D", "l", {})).toBe("AAPL|1D|l|d||");
    expect(fullscreenChartCacheKey("AAPL", "1D", "l", { market: "usa" })).toBe("AAPL|1D|l|d|||usa");
    expect(fullscreenChartCacheKey("AAPL", "1D", "l", { market: "usa" })).not.toBe(
      fullscreenChartCacheKey("AAPL", "1D", "l", {}),
    );
  });

  test("openFromSymbol derives market=usa from the active US index universe", async () => {
    hook = renderSolidHook(() =>
      usePatternFullscreen({ timeframe: "1D", universe: () => "us_dow" }),
    );
    const api = hook.result.current;

    api.openFromSymbol("AAPL");
    await settled(api);

    expect(api.fullscreen()?.market).toBe("usa");
    expect(fetchOpts().length).toBeGreaterThan(0);
    for (const opts of fetchOpts()) expect(opts).toMatchObject({ market: "usa" });
    expect(vi.mocked(fetchQuotes)).not.toHaveBeenCalled();
  });

  test("openFromCard from a US index universe opens the US feed without an India universe scope", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload([makeHit(1, "2026-11-13")]));
    hook = renderSolidHook(() =>
      usePatternFullscreen({ timeframe: "1D", universe: () => "us_sp500" }),
    );
    const api = hook.result.current;

    api.openFromCard(makeHit(1, "2026-11-13"));
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));

    expect(api.fullscreen()?.market).toBe("usa");
    expect(fetchOpts().length).toBeGreaterThan(0);
    for (const opts of fetchOpts()) {
      expect(opts).toMatchObject({ market: "usa" });
      expect(opts).not.toHaveProperty("universe");
    }
    expect(vi.mocked(fetchQuotes)).not.toHaveBeenCalled();
  });

  test("a US frame dates candles and detection in ET, not IST", async () => {
    // 02:00Z on Nov 14 is 21:00 ET on Nov 13 but 07:30 IST on Nov 14: the ET
    // session key must not look newer than as_of=2026-11-13.
    vi.mocked(fetchSymbolChart).mockResolvedValue({
      ...chartPayload(),
      candles: [{ t: "2026-11-14T02:00:00Z", o: 100, h: 101, l: 99, c: 100, v: 1 }],
      stale: true,
      as_of: "2026-11-13",
      detection_as_of: "2026-11-14T02:00:00Z",
    });
    hook = renderSolidHook(() =>
      usePatternFullscreen({ timeframe: "1D", universe: () => "us_sp500" }),
    );
    const api = hook.result.current;

    api.openFromCard(makeHit(1, "2026-11-13"));
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));

    expect(api.fullscreen()?.market).toBe("usa");
    expect(api.fullscreen()?.stale).toBe(true);
    expect(api.fullscreen()?.dataAsOf).toBe("2026-11-13");
    expect(api.fullscreen()?.detectionAsOf).toBe("2026-11-13");
  });
});

describe("usePatternFullscreen (page) rapid reselection and phase-2 failure", () => {
  beforeEach(() => {
    marketClock.isMarketOpenNow.mockReturnValue(true);
    vi.mocked(fetchPatternHit).mockResolvedValue(null as never);
    vi.mocked(fetchQuotes).mockResolvedValue([{ symbol: "KAYNES", close: 100, change: 1 }]);
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.clearAllMocks();
  });

  test("rapid A→B→C selection is latest-wins when resolutions land out of order", async () => {
    const pending = new Map<string, ReturnType<typeof deferred<ChartPayload>>>();
    const forSymbol = (symbol: string) => {
      let entry = pending.get(symbol);
      if (!entry) {
        entry = deferred<ChartPayload>();
        pending.set(symbol, entry);
      }
      return entry;
    };
    vi.mocked(fetchSymbolChart).mockImplementation((symbol) => forSymbol(symbol).promise);

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("AAA");
    api.openFromSymbol("BBB");
    api.openFromSymbol("CCC");
    expect(api.fullscreen()?.symbol).toBe("CCC");
    expect(api.fullscreen()?.loading).toBe(true);

    const hitC = { ...makeHit(33, "2026-11-13"), symbol: "CCC" };
    forSymbol("CCC").resolve({
      ...chartPayload([hitC]),
      symbol: "CCC",
      candles: candleSeries(3),
    });
    await settled(api);
    expect(api.fullscreen()?.symbol).toBe("CCC");
    expect(api.fullscreen()?.hit?.id).toBe(33);
    expect(api.fullscreen()?.candles).toHaveLength(3);

    // The superseded selections resolve last, carrying more candles and other
    // hits: neither may overwrite the latest selection or relight the spinner.
    forSymbol("AAA").resolve({
      ...chartPayload([{ ...makeHit(11, "2026-11-13"), symbol: "AAA" }]),
      symbol: "AAA",
      candles: candleSeries(9),
    });
    forSymbol("BBB").resolve({
      ...chartPayload([{ ...makeHit(22, "2026-11-13"), symbol: "BBB" }]),
      symbol: "BBB",
      candles: candleSeries(7),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(api.fullscreen()?.symbol).toBe("CCC");
    expect(api.fullscreen()?.hit?.id).toBe(33);
    expect(api.fullscreen()?.candles).toHaveLength(3);
    expect(api.fullscreen()?.loading).toBe(false);
  });

  test("a phase-2 detection failure keeps the painted candles and clears the spinner", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async (_symbol, _tf, opts) => {
      if (typeof opts === "object" && opts?.detectPatterns) throw new Error("detect down");
      return { ...chartPayload([]), candles: candleSeries(2) };
    });

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);

    // Candles painted in phase 1 are the chart: a detection failure must not
    // blank them, surface a chart error over them, or leave patternsLoading lit.
    expect(api.fullscreen()?.candles).toHaveLength(2);
    expect(api.fullscreen()?.loading).toBe(false);
    expect(api.fullscreen()?.patternsLoading).toBe(false);
    expect(api.fullscreen()?.chartError ?? null).toBeNull();
    expect(api.fullscreen()?.hit).toBeNull();
  });
});

describe("usePatternFullscreen (page) dock timeframe UX", () => {
  beforeEach(() => {
    marketClock.isMarketOpenNow.mockReturnValue(true);
    vi.mocked(fetchPatternHit).mockResolvedValue(null as never);
    vi.mocked(fetchQuotes).mockResolvedValue([{ symbol: "KAYNES", close: 100, change: 1 }]);
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.clearAllMocks();
  });

  const tfPayload = (tf: string, price: number, hits: PatternHitDTO[] = []): ChartPayload => ({
    ...chartPayload(hits),
    timeframe: tf,
    candles: candleSeries(2, price),
  });

  const oneDHit = (): PatternHitDTO => ({ ...makeHit(1, "2026-11-13"), timeframe: "1D" });

  test("fast tab switching keeps the frame label and chart consistent (no stale candles)", async () => {
    const slow1m = deferred<ChartPayload>();
    const slow5m = deferred<ChartPayload>();
    const hit1m = { ...makeHit(4, "2026-11-21"), timeframe: "1m" };
    const hit5m = { ...makeHit(5, "2026-11-20"), timeframe: "5m" };
    vi.mocked(fetchSymbolChart).mockImplementation((_symbol, tf) => {
      if (tf === "1D") return Promise.resolve(tfPayload("1D", 111, [oneDHit()]));
      if (tf === "1m") return slow1m.promise;
      return slow5m.promise;
    });

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromCard(oneDHit());
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
    expect(api.fullscreen()?.candles[0].c).toBe(111);

    api.changeFullscreenTimeframe("1m");
    expect(api.fullscreen()?.timeframe).toBe("1m");
    expect(api.fullscreen()?.loading).toBe(true);
    // The new label must never sit over the old 1D series.
    expect(api.fullscreen()?.candles).toEqual([]);
    expect(api.fullscreen()?.hit).toBeNull();

    api.changeFullscreenTimeframe("5m");
    expect(api.fullscreen()?.timeframe).toBe("5m");
    expect(api.fullscreen()?.loading).toBe(true);
    expect(api.fullscreen()?.candles).toEqual([]);

    slow5m.resolve(tfPayload("5m", 555, [hit5m]));
    await settled(api);
    expect(api.fullscreen()?.timeframe).toBe("5m");
    expect(api.fullscreen()?.loading).toBe(false);
    expect(api.fullscreen()?.candles[0].c).toBe(555);
    expect(api.fullscreen()?.hit?.id).toBe(hit5m.id);

    // The superseded 1m response lands last and must stay dropped.
    slow1m.resolve(tfPayload("1m", 222, [hit1m]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.fullscreen()?.timeframe).toBe("5m");
    expect(api.fullscreen()?.loading).toBe(false);
    expect(api.fullscreen()?.candles[0].c).toBe(555);
    expect(api.fullscreen()?.hit?.id).toBe(hit5m.id);
  });

  test("a slower response for a superseded tab cannot overwrite the newer selection", async () => {
    const slow1m = deferred<ChartPayload>();
    const fast5m = deferred<ChartPayload>();
    const hit1m = { ...makeHit(4, "2026-11-21"), timeframe: "1m" };
    const hit5m = { ...makeHit(5, "2026-11-20"), timeframe: "5m" };
    vi.mocked(fetchSymbolChart).mockImplementation((_symbol, tf) => {
      if (tf === "1D") return Promise.resolve(tfPayload("1D", 111, [oneDHit()]));
      if (tf === "1m") return slow1m.promise;
      return fast5m.promise;
    });

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromCard(oneDHit());
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));

    api.changeFullscreenTimeframe("1m");
    const oneMinSignal = (
      vi.mocked(fetchSymbolChart).mock.calls.at(-1)?.[2] as { signal?: AbortSignal } | undefined
    )?.signal;
    api.changeFullscreenTimeframe("5m");
    expect(oneMinSignal?.aborted).toBe(true);

    fast5m.resolve(tfPayload("5m", 555, [hit5m]));
    await settled(api);
    expect(api.fullscreen()?.timeframe).toBe("5m");
    expect(api.fullscreen()?.candles[0].c).toBe(555);
    expect(api.fullscreen()?.hit?.id).toBe(hit5m.id);

    slow1m.resolve(tfPayload("1m", 222, [hit1m]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.fullscreen()?.timeframe).toBe("5m");
    expect(api.fullscreen()?.candles[0].c).toBe(555);
    expect(api.fullscreen()?.hit?.id).toBe(hit5m.id);
    expect(api.fullscreen()?.loading).toBe(false);

    const fast5mSignal = (
      vi.mocked(fetchSymbolChart).mock.calls.at(-1)?.[2] as { signal?: AbortSignal } | undefined
    )?.signal;
    expect(fast5mSignal?.aborted).toBe(false);
  });

  test("revisiting a cached tab paints instantly and does not refetch", async () => {
    const hit1m = { ...makeHit(4, "2026-11-21"), timeframe: "1m" };
    vi.mocked(fetchSymbolChart).mockImplementation(async (_symbol, tf) => {
      if (tf === "1m") return tfPayload("1m", 222, [hit1m]);
      return tfPayload("1D", 111, [oneDHit()]);
    });

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromCard(oneDHit());
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));

    api.changeFullscreenTimeframe("1m");
    await settled(api);
    expect(api.fullscreen()?.timeframe).toBe("1m");
    expect(api.fullscreen()?.candles[0].c).toBe(222);
    expect(api.fullscreen()?.hit?.id).toBe(hit1m.id);
    const callsAfterWarm = vi.mocked(fetchSymbolChart).mock.calls.length;

    // Revisit 1D (card-opened, candle phase cached only) — instant, no fetch.
    api.changeFullscreenTimeframe("1D");
    expect(api.fullscreen()?.timeframe).toBe("1D");
    expect(api.fullscreen()?.loading).toBe(false);
    expect(api.fullscreen()?.candles[0].c).toBe(111);
    expect(api.fullscreen()?.hit?.id).toBe(oneDHit().id);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(callsAfterWarm);

    // Revisit 1m (both phases cached) — also instant, no fetch.
    api.changeFullscreenTimeframe("1m");
    expect(api.fullscreen()?.timeframe).toBe("1m");
    expect(api.fullscreen()?.loading).toBe(false);
    expect(api.fullscreen()?.candles[0].c).toBe(222);
    expect(api.fullscreen()?.hit?.id).toBe(hit1m.id);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(callsAfterWarm);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchSymbolChart).toHaveBeenCalledTimes(callsAfterWarm);
  });

  test("a failed tab switch surfaces a retryable error and refresh recovers", async () => {
    let fail5m = true;
    const hit5m = { ...makeHit(5, "2026-11-20"), timeframe: "5m" };
    vi.mocked(fetchSymbolChart).mockImplementation(async (_symbol, tf) => {
      if (tf === "5m" && fail5m) throw new Error("candles down");
      if (tf === "5m") return tfPayload("5m", 555, [hit5m]);
      return tfPayload("1D", 111, [oneDHit()]);
    });

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromCard(oneDHit());
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));

    api.changeFullscreenTimeframe("5m");
    await vi.waitFor(() => expect(api.fullscreen()?.chartError).toBe("request_failed"));
    expect(api.fullscreen()?.chartNote).toBe("Could not load candles for KAYNES 5m.");
    expect(api.fullscreen()?.candles).toEqual([]);
    expect(api.fullscreen()?.hit).toBeNull();
    expect(api.fullscreen()?.loading).toBe(false);

    fail5m = false;
    api.refreshSymbolChart();
    await settled(api);
    expect(api.fullscreen()?.timeframe).toBe("5m");
    expect(api.fullscreen()?.chartError ?? null).toBeNull();
    expect(api.fullscreen()?.candles[0].c).toBe(555);
    expect(api.fullscreen()?.hit?.id).toBe(hit5m.id);
  });

  test("closing while a tab fetch is loading aborts it and a late response cannot paint", async () => {
    const pending5m = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockImplementation((_symbol, tf) => {
      if (tf === "1D") return Promise.resolve(tfPayload("1D", 111, [oneDHit()]));
      return pending5m.promise;
    });

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.openFromCard(oneDHit());
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));

    api.changeFullscreenTimeframe("5m");
    const signal = (
      vi.mocked(fetchSymbolChart).mock.calls.at(-1)?.[2] as { signal?: AbortSignal } | undefined
    )?.signal;
    expect(signal?.aborted).toBe(false);

    api.closeFullscreen();
    expect(api.fullscreen()).toBeNull();
    expect(signal?.aborted).toBe(true);

    pending5m.resolve(tfPayload("5m", 555, [{ ...makeHit(5, "2026-11-20"), timeframe: "5m" }]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.fullscreen()).toBeNull();
    expect(getCachedSymbolChart("KAYNES", { timeframe: "5m" })).toBeNull();
  });
});

describe("cached-first seed paint (stale SWR) and abort", () => {
  beforeEach(() => {
    marketClock.isMarketOpenNow.mockReturnValue(true);
    vi.mocked(fetchPatternHit).mockResolvedValue(null as never);
    vi.mocked(fetchQuotes).mockResolvedValue([{ symbol: "KAYNES", close: 100, change: 1 }]);
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.clearAllMocks();
  });

  const dockHook = () =>
    renderSolidHook(() =>
      usePatternFullscreen({ timeframe: "1D", storedFirst: true, detectPatternsByDefault: false }),
    );

  test("a stale payload paints candles+indicators+srZones+hits on reopen before revalidation resolves", async () => {
    const seededHit = makeHit(11, "2026-11-13");
    vi.mocked(fetchSymbolChart).mockImplementation(async () => ({
      ...chartPayload([seededHit]),
      candles: candleSeries(3, 111),
      indicators: indicatorsFor(3),
      sr_zones: SR_ZONES,
      stale: true,
      data_source: "cache",
    }));

    hook = dockHook();
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    api.closeFullscreen();

    const pending = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart).mockImplementation(() => pending.promise);

    api.openFromSymbol("KAYNES");
    // Synchronous seed tick: stale entries are seed-usable (never fresh).
    expect(api.fullscreen()?.candles).toHaveLength(3);
    expect(api.fullscreen()?.candles[0].c).toBe(111);
    expect(api.fullscreen()?.hit?.id).toBe(seededHit.id);
    expect(api.fullscreen()?.hits.map((h) => h.id)).toEqual([seededHit.id]);
    expect(api.fullscreen()?.indicators?.series[0].values).toHaveLength(3);
    expect(api.fullscreen()?.srZones).toHaveLength(1);
    expect(api.fullscreen()?.stale).toBe(true);
    // The seed paint clears the spinner (phase-1 semantics); revalidation is
    // in flight behind it, which the fetch count pins below.
    expect(api.fullscreen()?.loading).toBe(false);
    // Revalidation always fires for a seeded-stale entry.
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);

    const freshHit = makeHit(12, "2026-11-13");
    pending.resolve({
      ...chartPayload([freshHit]),
      candles: candleSeries(2, 222),
      indicators: indicatorsFor(2),
      sr_zones: [],
      stale: false,
    });
    await settled(api);
    expect(api.fullscreen()?.candles[0].c).toBe(222);
    expect(api.fullscreen()?.hit?.id).toBe(freshHit.id);
    expect(api.fullscreen()?.stale).toBe(false);
  });

  test("an appended cache+tail payload seeds hits (no identity skeleton) and still revalidates", async () => {
    const seededHit = makeHit(21, "2026-11-13");
    vi.mocked(fetchSymbolChart).mockImplementation(async () => ({
      ...chartPayload([seededHit]),
      candles: candleSeries(3, 111),
      data_source: "cache+tail",
      appended: 2,
    }));

    hook = dockHook();
    const api = hook.result.current;
    api.previewFromSymbol("KAYNES");
    await settled(api);
    api.closeFullscreen();

    const pending = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart).mockImplementation(() => pending.promise);

    api.previewFromSymbol("KAYNES");
    expect(api.fullscreen()?.hit?.id).toBe(seededHit.id);
    expect(api.fullscreen()?.hits.map((h) => h.id)).toEqual([seededHit.id]);
    expect(api.fullscreen()?.candles).toHaveLength(3);
    expect(fetchSymbolChart).toHaveBeenCalled();

    pending.resolve({ ...chartPayload(), candles: candleSeries(1, 222) });
    await settled(api);
  });

  test("cache+tail-failed with zero candles never seeds garbage", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async () => ({
      ...chartPayload([makeHit(31, "2026-11-13")]),
      candles: [],
      stale: true,
      data_source: "cache+tail-failed",
      error: "fetch_timeout",
      note: "tail down",
    }));

    hook = dockHook();
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    api.closeFullscreen();

    const pending = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart).mockImplementation(() => pending.promise);

    api.openFromSymbol("KAYNES");
    expect(api.fullscreen()?.candles).toEqual([]);
    expect(api.fullscreen()?.hit).toBeNull();
    expect(api.fullscreen()?.hits).toEqual([]);

    pending.resolve({ ...chartPayload(), candles: candleSeries(1) });
    await settled(api);
  });

  test("a seed older than the seed bound does not paint", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async () => ({
      ...chartPayload([makeHit(41, "2026-11-13")]),
      candles: candleSeries(3, 111),
      stale: true,
    }));

    hook = dockHook();
    const api = hook.result.current;
    api.openFromSymbol("KAYNES");
    await settled(api);
    api.closeFullscreen();

    const pending = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart).mockImplementation(() => pending.promise);
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60_000);
    api.openFromSymbol("KAYNES");
    nowSpy.mockRestore();

    expect(api.fullscreen()?.candles).toEqual([]);
    expect(api.fullscreen()?.hit).toBeNull();
    expect(api.fullscreen()?.loading).toBe(true);

    pending.resolve({ ...chartPayload(), candles: candleSeries(1, 222) });
    await settled(api);
  });

  test("getCachedSymbolChart prefers phase p then l and respects the exact key parts", async () => {
    const pHit = makeHit(51, "2026-11-13");
    vi.mocked(fetchSymbolChart).mockImplementation(async (_symbol, _tf, opts) =>
      typeof opts === "object" && (opts as { detectPatterns?: boolean })?.detectPatterns
        ? { ...chartPayload([pHit]), candles: candleSeries(3) }
        : { ...chartPayload([]), candles: candleSeries(2) },
    );

    await prefetchSymbolChart("KAYNES", { timeframe: "1D" });
    expect(getCachedSymbolChart("KAYNES", { timeframe: "1D" })?.hits?.map((h) => h.id)).toEqual([51]);
    expect(getCachedSymbolChart("KAYNES", { timeframe: "5m" })).toBeNull();
    expect(getCachedSymbolChart("KAYNES", { timeframe: "1D", asOf: "2026-01-01" })).toBeNull();
    expect(getCachedSymbolChart("OTHER", { timeframe: "1D" })).toBeNull();

    // Phase l alone is the fallback when no p entry exists.
    __resetFullscreenChartCacheForTests();
    await prefetchSymbolChart("KAYNES", { timeframe: "1D", detectPatterns: false });
    expect(getCachedSymbolChart("KAYNES", { timeframe: "1D" })?.candles).toHaveLength(2);
  });

  test("superseding with a different symbol aborts the previous joined fetch", async () => {
    const signals = new Map<string, AbortSignal>();
    const pending = new Map<string, ReturnType<typeof deferred<ChartPayload>>>();
    const forSymbol = (symbol: string) => {
      let entry = pending.get(symbol);
      if (!entry) {
        entry = deferred<ChartPayload>();
        pending.set(symbol, entry);
      }
      return entry;
    };
    vi.mocked(fetchSymbolChart).mockImplementation((symbol, _tf, opts) => {
      const signal = (opts as { signal?: AbortSignal } | undefined)?.signal;
      if (signal) signals.set(symbol, signal);
      return forSymbol(symbol).promise;
    });

    hook = dockHook();
    const api = hook.result.current;
    api.openFromSymbol("AAA");
    const aaaSignal = signals.get("AAA");
    expect(aaaSignal).toBeInstanceOf(AbortSignal);
    expect(aaaSignal?.aborted).toBe(false);

    api.openFromSymbol("BBB");
    expect(aaaSignal?.aborted).toBe(true);
    expect(signals.get("BBB")?.aborted).toBe(false);

    forSymbol("BBB").resolve({ ...chartPayload(), symbol: "BBB", candles: candleSeries(1) });
    await settled(api);
    forSymbol("AAA").resolve({ ...chartPayload(), symbol: "AAA", candles: candleSeries(9, 999) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.fullscreen()?.symbol).toBe("BBB");
  });

  test("pinning the same symbol+timeframe does not abort the joined preview fetch", async () => {
    const phase1 = deferred<ChartPayload>();
    const phase2 = deferred<ChartPayload>();
    const signals: AbortSignal[] = [];
    vi.mocked(fetchSymbolChart).mockImplementation((_symbol, _tf, opts) => {
      const signal = (opts as { signal?: AbortSignal } | undefined)?.signal;
      if (signal) signals.push(signal);
      return (opts as { detectPatterns?: boolean } | undefined)?.detectPatterns
        ? phase2.promise
        : phase1.promise;
    });

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;
    api.previewFromSymbol("KAYNES");
    expect(signals[0]?.aborted).toBe(false);

    api.openFromSymbol("KAYNES");
    expect(signals[0]?.aborted).toBe(false);
    expect(
      vi.mocked(fetchSymbolChart).mock.calls.filter(
        (call) => (call[2] as { detectPatterns?: boolean } | undefined)?.detectPatterns === false,
      ),
    ).toHaveLength(1);

    phase1.resolve({ ...chartPayload([]), candles: candleSeries(3) });
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));
    phase2.resolve({ ...chartPayload([makeHit(61, "2026-11-13")]), candles: candleSeries(3) });
    await settled(api);
    expect(api.fullscreen()?.pinned).toBe(true);
    expect(api.fullscreen()?.hit?.id).toBe(61);
  });

  test("an aborted fetch does not write the cache", async () => {
    const pending = new Map<string, ReturnType<typeof deferred<ChartPayload>>>();
    const forSymbol = (symbol: string) => {
      let entry = pending.get(symbol);
      if (!entry) {
        entry = deferred<ChartPayload>();
        pending.set(symbol, entry);
      }
      return entry;
    };
    vi.mocked(fetchSymbolChart).mockImplementation((symbol) => forSymbol(symbol).promise);

    hook = dockHook();
    const api = hook.result.current;
    api.openFromSymbol("AAA");
    api.openFromSymbol("BBB");
    forSymbol("BBB").resolve({ ...chartPayload(), symbol: "BBB", candles: candleSeries(1, 222) });
    await settled(api);

    // The superseded AAA fetch resolves late (mock ignores the signal): its
    // candles must not land in the shared cache as a seed for the next open.
    forSymbol("AAA").resolve({ ...chartPayload(), symbol: "AAA", candles: candleSeries(9, 999) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const reopen = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart).mockImplementation(() => reopen.promise);
    api.openFromSymbol("AAA");
    expect(api.fullscreen()?.candles).toEqual([]);
    expect(getCachedSymbolChart("AAA", { timeframe: "1D" })).toBeNull();

    reopen.resolve({ ...chartPayload(), symbol: "AAA", candles: candleSeries(1, 333) });
    await settled(api);
    expect(api.fullscreen()?.candles[0].c).toBe(333);
  });

  test("rapid card thrash A->B->close->A aborts superseded fetches and paints only the final card", async () => {
    const pending = new Map<string, ReturnType<typeof deferred<ChartPayload>>>();
    const signals = new Map<string, AbortSignal[]>();
    const forSymbol = (symbol: string) => {
      let entry = pending.get(symbol);
      if (!entry) {
        entry = deferred<ChartPayload>();
        pending.set(symbol, entry);
      }
      return entry;
    };
    vi.mocked(fetchSymbolChart).mockImplementation((symbol, _tf, opts) => {
      const signal = (opts as { signal?: AbortSignal } | undefined)?.signal;
      if (signal) signals.set(symbol, [...(signals.get(symbol) ?? []), signal]);
      return forSymbol(symbol).promise;
    });

    const hitA: PatternHitDTO = { ...makeHit(1, "2026-11-13"), symbol: "AAA" };
    const hitB: PatternHitDTO = { ...makeHit(2, "2026-11-12"), symbol: "BBB" };

    hook = renderSolidHook(() => usePatternFullscreen({ timeframe: "1D" }));
    const api = hook.result.current;

    api.openFromCard(hitA);
    const firstA = signals.get("AAA")?.[0];
    expect(firstA?.aborted).toBe(false);

    api.openFromCard(hitB);
    expect(firstA?.aborted).toBe(true);
    const bSignal = signals.get("BBB")?.[0];
    expect(bSignal?.aborted).toBe(false);
    expect(api.fullscreen()?.symbol).toBe("BBB");

    api.closeFullscreen();
    expect(bSignal?.aborted).toBe(true);
    expect(api.fullscreen()).toBeNull();

    api.openFromCard(hitA);
    expect(api.fullscreen()?.symbol).toBe("AAA");
    expect(api.fullscreen()?.hit?.id).toBe(hitA.id);

    // Superseded BBB resolves late (mock ignores the signal): no paint, no cache.
    forSymbol("BBB").resolve({ ...chartPayload([hitB]), symbol: "BBB", candles: candleSeries(9, 999) });
    forSymbol("AAA").resolve({ ...chartPayload([hitA]), symbol: "AAA", candles: candleSeries(1, 111) });
    // Card opens never set patternsLoading; loading alone is the settled signal here.
    await vi.waitFor(() => expect(api.fullscreen()?.loading).toBe(false));

    expect(api.fullscreen()?.symbol).toBe("AAA");
    expect(api.fullscreen()?.hit?.id).toBe(hitA.id);
    expect(api.fullscreen()?.candles[0].c).toBe(111);
    expect(getCachedSymbolChart("BBB", { timeframe: "1D" })).toBeNull();
  });
});

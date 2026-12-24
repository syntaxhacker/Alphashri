import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../state/auth", async () => (await import("./apiTestMocks")).fetchWithAuthModuleMock());

import { fetchWithAuth } from "../state/auth";
import { ApiError } from "./apiError";
import {
  QueueFullError,
  buildPatternsQuery,
  fetchMarketStatus,
  fetchTimeframes,
  fetchUniverses,
  fetchPatternCatalog,
  startScan,
  detectPatterns,
  fetchJob,
  fetchActiveJobs,
  fetchResults,
  fetchSummary,
  fetchSymbolDetail,
  fetchSymbolChart,
  fetchWatch,
  clearPatternsApiCache,
  RESULTS_FETCH_TIMEOUT_MS,
} from "./chartPatterns";
import { errorResponse, okResponse } from "./apiTestMocks";

const mockedFetch = vi.mocked(fetchWithAuth);

function queryOf(url: string): URLSearchParams {
  const idx = url.indexOf("?");
  return new URLSearchParams(idx >= 0 ? url.slice(idx + 1) : "");
}

beforeEach(() => {
  vi.clearAllMocks();
  clearPatternsApiCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("catalog endpoints", () => {
  it("fetchTimeframes GETs the registry", async () => {
    const tf = { id: "1D", label: "1D", minutes: 1440, native: "days/1", source_tf: null, max_lookback_days: 730, min_bars: 60 };
    mockedFetch.mockResolvedValue(okResponse({ timeframes: [tf] }));

    await expect(fetchTimeframes()).resolves.toEqual([tf]);
    expect(mockedFetch).toHaveBeenCalledWith(expect.stringContaining("/api/chart-patterns/timeframes"));
  });

  it("fetchUniverses returns universes + default", async () => {
    mockedFetch.mockResolvedValue(okResponse({ universes: [{ id: "nifty500", label: "Nifty 500", count: 500 }], default: "nifty500" }));
    await expect(fetchUniverses()).resolves.toEqual({
      universes: [{ id: "nifty500", label: "Nifty 500", count: 500 }],
      default: "nifty500",
    });
  });

  it("fetchPatternCatalog returns families + patterns", async () => {
    mockedFetch.mockResolvedValue(okResponse({ families: [{ id: "reversal", label: "Reversal" }], patterns: [] }));
    await expect(fetchPatternCatalog()).resolves.toEqual({ families: [{ id: "reversal", label: "Reversal" }], patterns: [] });
  });

  it("throws server detail on catalog failure", async () => {
    mockedFetch.mockResolvedValue(errorResponse(500, { detail: "boom" }));
    await expect(fetchTimeframes()).rejects.toThrow("boom");
  });
});

describe("startScan", () => {
  it("POSTs universe/timeframe/force as JSON", async () => {
    mockedFetch.mockResolvedValue(okResponse({ job_id: "cpj_1", status: "queued", queue_position: 0, queue_size: 1 }));

    const result = await startScan({ universe: "nifty500", timeframe: "1D", force: true });
    expect(result.job_id).toBe("cpj_1");

    const [url, options] = mockedFetch.mock.calls[0];
    expect(url).toContain("/api/chart-patterns/scan");
    expect(options?.method).toBe("POST");
    expect(JSON.parse(options?.body as string)).toEqual({ universe: "nifty500", timeframe: "1D", force: true });
  });

  it("passes refresh:true through to the scan body", async () => {
    mockedFetch.mockResolvedValue(okResponse({ job_id: "cpj_3", status: "queued", queue_position: 0, queue_size: 1 }));

    await startScan({ universe: "nifty500", timeframe: "1D", refresh: true });

    const [, options] = mockedFetch.mock.calls[0];
    expect(JSON.parse(options?.body as string)).toEqual({
      universe: "nifty500",
      timeframe: "1D",
      refresh: true,
    });
  });

  it("maps HTTP 429 to QueueFullError with queue metadata", async () => {
    mockedFetch.mockResolvedValue(errorResponse(429, { detail: "queue full", queue_size: 8, max_queue: 8 }));

    const err = await startScan({ universe: "nifty500", timeframe: "1D" }).catch((e) => e);
    expect(err).toBeInstanceOf(QueueFullError);
    expect(err.message).toBe("Queue full.");
    expect((err as QueueFullError).queueSize).toBe(8);
    expect((err as QueueFullError).maxQueue).toBe(8);
  });

  it("maps the per-user scan 429 to a calm message with the wait and cap", async () => {
    mockedFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          detail: "too many concurrent chart-pattern scans for this user",
          code: "user_scan_limit",
          in_flight: 3,
          max_in_flight: 3,
        }),
        { status: 429, headers: { "Retry-After": "10" } },
      ),
    );

    const err = (await startScan({ universe: "nifty500", timeframe: "1D" }).catch((e) => e)) as QueueFullError;
    expect(err).toBeInstanceOf(QueueFullError);
    expect(err.message).toBe("Too many pattern scans are already running (3 at a time). Try again in 10s.");
    expect(err.retryAfterMs).toBe(10_000);
    expect(err.maxInFlight).toBe(3);
    expect(err.code).toBe("user_scan_limit");
  });

  it("maps the /detect 429 to a specific ApiError with the wait and cap", async () => {
    mockedFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          detail: "too many synchronous pattern checks for this user",
          code: "too_many_detects",
          in_flight: 2,
          max_in_flight: 2,
        }),
        { status: 429, headers: { "Retry-After": "5" } },
      ),
    );

    const err = (await detectPatterns("NIFTY", "5m").catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe("Too many pattern checks are already running (2 at a time). Try again in 5s.");
    expect(err.retryAfterMs).toBe(5_000);
    expect(err.maxInFlight).toBe(2);
    expect(err.code).toBe("too_many_detects");
  });

  it("throws a plain error on non-429 failure", async () => {
    mockedFetch.mockResolvedValue(errorResponse(500, { detail: "bad universe" }));
    await expect(startScan({ universe: "x", timeframe: "1D" })).rejects.toThrow("bad universe");
  });
});

describe("jobs", () => {
  it("fetchJob URL-encodes the id", async () => {
    mockedFetch.mockResolvedValue(okResponse({ job_id: "cpj_1", status: "running" }));
    await fetchJob("cpj_1");
    expect(mockedFetch).toHaveBeenCalledWith(expect.stringContaining("/api/chart-patterns/jobs/cpj_1"));
  });

  it("fetchActiveJobs requests ?active=1", async () => {
    mockedFetch.mockResolvedValue(okResponse({ jobs: [] }));
    await expect(fetchActiveJobs()).resolves.toEqual([]);
    expect(mockedFetch.mock.calls[0][0]).toContain("/api/chart-patterns/jobs?active=1");
  });
});

describe("results + summary query building", () => {
  const summary = { scanned: 10, patterns: 3, in_view: 2, confirmed: 1, bullish: 1, bearish: 1, data_through: "2026-09-30" };

  it("serializes array + scalar filters into repeated query params", async () => {
    mockedFetch.mockResolvedValue(okResponse({ items: [], total: 0, summary, data_through: "2026-09-30" }));

    await fetchResults({
      universe: "nifty500",
      timeframe: "1D",
      family: ["reversal", "curve_cup"],
      direction: ["bullish"],
      status: ["confirmed"],
      quality: "strong",
      formed_within_bars: 5,
      volume_confirmed: true,
      min_rr: 1.5,
      symbol: "IRCON",
      limit: 100,
      offset: 20,
    });

    const params = queryOf(mockedFetch.mock.calls[0][0] as string);
    expect(params.get("universe")).toBe("nifty500");
    expect(params.get("timeframe")).toBe("1D");
    expect(params.getAll("family")).toEqual(["reversal", "curve_cup"]);
    expect(params.getAll("direction")).toEqual(["bullish"]);
    expect(params.getAll("status")).toEqual(["confirmed"]);
    expect(params.get("quality")).toBe("strong");
    expect(params.get("formed_within_bars")).toBe("5");
    expect(params.get("volume_confirmed")).toBe("true");
    expect(params.get("min_rr")).toBe("1.5");
    expect(params.get("symbol")).toBe("IRCON");
    expect(params.get("limit")).toBe("100");
    expect(params.get("offset")).toBe("20");
  });

  it("omits null/empty filters", async () => {
    mockedFetch.mockResolvedValue(okResponse({ items: [], total: 0, summary, data_through: null }));
    await fetchResults({ family: [], direction: [], status: [], quality: null, formed_within_bars: null, volume_confirmed: null, min_rr: null, symbol: null });
    const url = mockedFetch.mock.calls[0][0] as string;
    expect(url).not.toContain("?");
  });

  it("fetchSummary hits /summary with the same filters", async () => {
    mockedFetch.mockResolvedValue(okResponse(summary));
    await expect(fetchSummary({ universe: "nifty500", timeframe: "1D" })).resolves.toEqual(summary);
    const url = mockedFetch.mock.calls[0][0] as string;
    expect(url).toContain("/api/chart-patterns/summary?");
    expect(queryOf(url).get("universe")).toBe("nifty500");
  });

  it("buildPatternsQuery repeats pattern_id for each selected pattern", () => {
    const query = buildPatternsQuery({ pattern_id: ["a", "b"] });
    expect(query).toContain("pattern_id=a&pattern_id=b");
    expect(new URLSearchParams(query.slice(1)).getAll("pattern_id")).toEqual(["a", "b"]);
  });

  it("buildPatternsQuery repeats symbol for each symbol and sets q", () => {
    const query = buildPatternsQuery({ symbols: ["SBIN", "TCS"], q: "bank" });
    const params = new URLSearchParams(query.slice(1));
    expect(params.getAll("symbol")).toEqual(["SBIN", "TCS"]);
    expect(params.get("q")).toBe("bank");
    expect(query).toContain("symbol=SBIN&symbol=TCS");
    expect(query).toContain("q=bank");
  });

  it("buildPatternsQuery omits empty symbols and q", () => {
    const query = buildPatternsQuery({ symbols: [], q: "" });
    expect(query).not.toContain("symbol");
    expect(query).not.toContain("q=");
  });

  it("buildPatternsQuery returns an empty string for no filters", () => {
    expect(buildPatternsQuery({})).toBe("");
  });

  it("buildPatternsQuery serializes consolidation params", () => {
    const params = new URLSearchParams(buildPatternsQuery({ min_base_days: 90, max_range_pct: 20 }).slice(1));
    expect(params.get("min_base_days")).toBe("90");
    expect(params.get("max_range_pct")).toBe("20");
    expect(buildPatternsQuery({ min_base_days: 90, max_range_pct: 20 })).toContain(
      "min_base_days=90&max_range_pct=20",
    );
  });

  it("buildPatternsQuery serializes min_breakout_score", () => {
    expect(buildPatternsQuery({ min_breakout_score: 60 })).toContain(
      "min_breakout_score=60",
    );
    expect(buildPatternsQuery({})).not.toContain("min_breakout_score");
    expect(buildPatternsQuery({ min_breakout_score: null })).not.toContain(
      "min_breakout_score",
    );
  });

  it("buildPatternsQuery serializes sort=newest and omits the default", () => {
    expect(buildPatternsQuery({ sort: "newest" })).toContain("sort=newest");
    expect(buildPatternsQuery({ sort: "confidence" })).not.toContain("sort");
    expect(buildPatternsQuery({})).not.toContain("sort");
  });

  it("buildPatternsQuery never emits client-only display_statuses/min_confidence", () => {
    // Both are applied client-side in passesResultFilters; sending them to
    // /results would be silently ignored server-side, so they stay off the wire.
    const query = buildPatternsQuery({
      display_statuses: ["armed", "breakout"],
      min_confidence: 70,
    });
    expect(query).not.toContain("display_statuses");
    expect(query).not.toContain("min_confidence");
    expect(buildPatternsQuery({ display_statuses: [] })).not.toContain("display_statuses");
  });

  it("buildPatternsQuery serializes lookback_bars and omits null/undefined", () => {
    expect(new URLSearchParams(buildPatternsQuery({ lookback_bars: 250 }).slice(1)).get("lookback_bars")).toBe("250");
    expect(buildPatternsQuery({ lookback_bars: 250 })).toContain("lookback_bars=250");
    expect(buildPatternsQuery({})).not.toContain("lookback_bars");
    expect(buildPatternsQuery({ lookback_bars: null })).not.toContain("lookback_bars");
  });

});

describe("symbol endpoints", () => {
  it("fetchSymbolDetail encodes the symbol and passes timeframe", async () => {
    mockedFetch.mockResolvedValue(okResponse({ symbol: "IRCON" }));
    await fetchSymbolDetail("IRCON", "1D");
    const url = mockedFetch.mock.calls[0][0] as string;
    expect(url).toContain("/api/chart-patterns/symbol/IRCON?");
    expect(queryOf(url).get("timeframe")).toBe("1D");
    // No options: the URL stays byte-identical (no universe param).
    expect(url.endsWith("/symbol/IRCON?timeframe=1D")).toBe(true);
  });

  it("fetchSymbolDetail appends universe only when provided", async () => {
    mockedFetch.mockResolvedValue(okResponse({ symbol: "ASIANPAINT" }));
    await fetchSymbolDetail("ASIANPAINT", "1D", { universe: "nifty50" });
    let url = mockedFetch.mock.calls[0][0] as string;
    expect(queryOf(url).get("universe")).toBe("nifty50");
    expect(queryOf(url).get("timeframe")).toBe("1D");

    mockedFetch.mockClear();
    mockedFetch.mockResolvedValue(okResponse({ symbol: "ASIANPAINT" }));
    await fetchSymbolDetail("ASIANPAINT", "1D", { universe: "" });
    url = mockedFetch.mock.calls[0][0] as string;
    expect(queryOf(url).get("universe")).toBeNull();
  });

  it("fetchSymbolChart includes limit when provided", async () => {
    mockedFetch.mockResolvedValue(okResponse({ symbol: "IRCON", candles: [], overlays: [] }));
    await fetchSymbolChart("IRCON", "1D", 300);
    const url = mockedFetch.mock.calls[0][0] as string;
    expect(url).toContain("/api/chart-patterns/symbol/IRCON/chart?");
    expect(queryOf(url).get("timeframe")).toBe("1D");
    expect(queryOf(url).get("limit")).toBe("300");
  });

  it("fetchSymbolChart sends lookback_bars only when provided", async () => {
    mockedFetch.mockResolvedValue(okResponse({ symbol: "IRCON", candles: [], overlays: [] }));
    await fetchSymbolChart("IRCON", "1D", { lookbackBars: 250 });
    let url = mockedFetch.mock.calls[0][0] as string;
    expect(queryOf(url).get("lookback_bars")).toBe("250");
    expect(queryOf(url).get("limit")).toBeNull();

    mockedFetch.mockClear();
    mockedFetch.mockResolvedValue(okResponse({ symbol: "IRCON", candles: [], overlays: [] }));
    await fetchSymbolChart("IRCON", "1D");
    url = mockedFetch.mock.calls[0][0] as string;
    expect(queryOf(url).get("lookback_bars")).toBeNull();

    mockedFetch.mockClear();
    mockedFetch.mockResolvedValue(okResponse({ symbol: "IRCON", candles: [], overlays: [] }));
    await fetchSymbolChart("IRCON", "1D", { limit: 500, lookbackBars: 120 });
    url = mockedFetch.mock.calls[0][0] as string;
    expect(queryOf(url).get("limit")).toBe("500");
    expect(queryOf(url).get("lookback_bars")).toBe("120");

    mockedFetch.mockClear();
    mockedFetch.mockResolvedValue(okResponse({ symbol: "IRCON", candles: [], overlays: [] }));
    await fetchSymbolChart("IRCON", "1D", { lookbackBars: null });
    url = mockedFetch.mock.calls[0][0] as string;
    expect(queryOf(url).get("lookback_bars")).toBeNull();
  });

  it("fetchSymbolChart clamps an over-cap lookback_bars to the target timeframe's ladder", async () => {
    const chart = () => okResponse({ symbol: "IRCON", candles: [], overlays: [] });

    // A non-primary preview (e.g. a Matrix 1M column) carries the store's
    // primary-TF lookback; over-cap values clamp per the *target* TF ladder
    // (1M cap 121 → largest option ≤ cap = 120, never 121; 1W cap 521 → 500).
    mockedFetch.mockResolvedValue(chart());
    await fetchSymbolChart("IRCON", "1M", { lookbackBars: 1000 });
    expect(queryOf(mockedFetch.mock.calls[0][0] as string).get("lookback_bars")).toBe("120");

    mockedFetch.mockClear();
    mockedFetch.mockResolvedValue(chart());
    await fetchSymbolChart("IRCON", "1W", { lookbackBars: 1000 });
    expect(queryOf(mockedFetch.mock.calls[0][0] as string).get("lookback_bars")).toBe("500");

    // Within-cap values (ladder or not) and absent lookback stay byte-identical.
    for (const [tf, requested, sent] of [
      ["1M", 120, "120"],
      ["1M", 121, "121"],
      ["1D", 1000, "1000"],
    ] as const) {
      mockedFetch.mockClear();
      mockedFetch.mockResolvedValue(chart());
      await fetchSymbolChart("IRCON", tf, { lookbackBars: requested });
      expect(queryOf(mockedFetch.mock.calls[0][0] as string).get("lookback_bars")).toBe(sent);
    }

    mockedFetch.mockClear();
    mockedFetch.mockResolvedValue(chart());
    await fetchSymbolChart("IRCON", "1M");
    expect(queryOf(mockedFetch.mock.calls[0][0] as string).get("lookback_bars")).toBeNull();
  });

  it("fetchSymbolChart appends market=usa only when market is set", async () => {
    mockedFetch.mockResolvedValue(okResponse({ symbol: "AAPL", candles: [], overlays: [] }));
    await fetchSymbolChart("AAPL", "1D", { market: "usa" });
    let url = mockedFetch.mock.calls[0][0] as string;
    expect(url).toContain("/api/chart-patterns/symbol/AAPL/chart?");
    expect(queryOf(url).get("market")).toBe("usa");
    expect(queryOf(url).get("timeframe")).toBe("1D");

    mockedFetch.mockClear();
    mockedFetch.mockResolvedValue(okResponse({ symbol: "IRCON", candles: [], overlays: [] }));
    await fetchSymbolChart("IRCON", "1D", { detectPatterns: false });
    url = mockedFetch.mock.calls[0][0] as string;
    expect(queryOf(url).get("market")).toBeNull();
  });

  it("fetchSymbolChart appends universe only when provided", async () => {
    mockedFetch.mockResolvedValue(okResponse({ symbol: "ASIANPAINT", candles: [], overlays: [] }));
    await fetchSymbolChart("ASIANPAINT", "1D", { universe: "nifty50" });
    let url = mockedFetch.mock.calls[0][0] as string;
    expect(queryOf(url).get("universe")).toBe("nifty50");
    expect(queryOf(url).get("timeframe")).toBe("1D");

    mockedFetch.mockClear();
    await fetchSymbolChart("ASIANPAINT", "1D", { detectPatterns: false });
    url = mockedFetch.mock.calls[0][0] as string;
    expect(queryOf(url).get("universe")).toBeNull();
  });

  it("fetchSymbolChart keeps other params alongside market=usa", async () => {
    mockedFetch.mockResolvedValue(okResponse({ symbol: "AAPL", candles: [], overlays: [] }));
    await fetchSymbolChart("AAPL", "5m", { market: "usa", limit: 200 });
    const params = queryOf(mockedFetch.mock.calls[0][0] as string);
    expect(params.get("market")).toBe("usa");
    expect(params.get("timeframe")).toBe("5m");
    expect(params.get("limit")).toBe("200");
  });
});

describe("watch REST fallback", () => {
  it("threads an abort signal into the watch request", async () => {
    let captured: AbortSignal | undefined;
    mockedFetch.mockImplementation((_url, opts) => {
      const signal = (opts as { signal?: AbortSignal } | undefined)?.signal;
      captured = signal;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });
    });
    const controller = new AbortController();

    const pending = fetchWatch(
      { setup: "breakout", universe: "nifty500", timeframe: "1D" },
      controller.signal,
    ).catch(() => undefined);

    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/chart-patterns/watch?"),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(captured?.aborted).toBe(false);
    controller.abort();
    await pending;
    expect(captured?.aborted).toBe(true);
  });

  it("bounds the request with a timeout signal when no caller signal is supplied", async () => {
    mockedFetch.mockResolvedValue(
      okResponse({
        setup: "breakout",
        min_rel_volume: 0.7,
        updated_at: null,
        items: [],
      }),
    );

    await fetchWatch({ setup: "breakout", universe: "nifty500", timeframe: "1D" });

    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/chart-patterns/watch?"),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
});

describe("buildPatternsQuery missing serialization", () => {
  it("serializes universe/timeframe/job_id", () => {
    const params = new URLSearchParams(
      buildPatternsQuery({ universe: "nifty500", timeframe: "1D", job_id: "cpj_9" }).slice(1),
    );
    expect(params.get("universe")).toBe("nifty500");
    expect(params.get("timeframe")).toBe("1D");
    expect(params.get("job_id")).toBe("cpj_9");
  });

  it("serializes family/direction/status arrays + scalar filters + singular symbol", () => {
    const query = buildPatternsQuery({
      family: ["reversal"],
      direction: ["bullish", "bearish"],
      status: ["confirmed", "forming"],
      quality: "strong",
      formed_within_bars: 5,
      volume_confirmed: true,
      min_rr: 2,
      symbol: "SBIN",
    });
    const params = new URLSearchParams(query.slice(1));
    expect(params.getAll("family")).toEqual(["reversal"]);
    expect(params.getAll("direction")).toEqual(["bullish", "bearish"]);
    expect(params.getAll("status")).toEqual(["confirmed", "forming"]);
    expect(params.get("quality")).toBe("strong");
    expect(params.get("formed_within_bars")).toBe("5");
    expect(params.get("volume_confirmed")).toBe("true");
    expect(params.get("min_rr")).toBe("2");
    expect(params.get("symbol")).toBe("SBIN");
  });

  it("serializes limit/offset and omits them when absent", () => {
    const params = new URLSearchParams(
      buildPatternsQuery({ limit: 50, offset: 10 }).slice(1),
    );
    expect(params.get("limit")).toBe("50");
    expect(params.get("offset")).toBe("10");
    expect(buildPatternsQuery({})).not.toContain("limit");
    expect(buildPatternsQuery({})).not.toContain("offset");
  });

  it("serializes volume_confirmed=false (explicit opt-out is kept)", () => {
    const params = new URLSearchParams(
      buildPatternsQuery({ volume_confirmed: false }).slice(1),
    );
    expect(params.get("volume_confirmed")).toBe("false");
  });
});

describe("results/summary/symbol error messages", () => {
  it("fetchResults throws the server detail on failure", async () => {
    mockedFetch.mockResolvedValue(errorResponse(500, { detail: "results boom" }));
    await expect(fetchResults({ universe: "nifty500" })).rejects.toThrow("results boom");
  });

  it("fetchResults falls back when the error body is not JSON", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    await expect(fetchResults({})).rejects.toThrow("Failed to fetch pattern results");
  });

  it("fetchResults defaults missing items/total/data_through", async () => {
    mockedFetch.mockResolvedValue(okResponse({ summary: { scanned: 1 } }));
    const result = await fetchResults({});
    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.data_through).toBeNull();
  });

  it("fetchSummary throws the server detail on failure", async () => {
    mockedFetch.mockResolvedValue(errorResponse(500, { detail: "summary boom" }));
    await expect(fetchSummary({})).rejects.toThrow("summary boom");
  });

  it("fetchSummary falls back when the error body is not JSON", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    await expect(fetchSummary({})).rejects.toThrow("Failed to fetch pattern summary");
  });

  it("fetchSymbolDetail throws the server detail and encodes special chars", async () => {
    mockedFetch.mockResolvedValue(errorResponse(404, { detail: "no such symbol" }));
    await expect(fetchSymbolDetail("M&M", "1D")).rejects.toThrow("no such symbol");
    expect(mockedFetch.mock.calls[0][0]).toContain("/symbol/M%26M?");
  });

  it("fetchSymbolDetail falls back to Failed to load <symbol> on non-JSON errors", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    await expect(fetchSymbolDetail("SBIN", "1D")).rejects.toThrow("Failed to load SBIN");
  });

  it("fetchSymbolChart passes freshness metadata through unchanged", async () => {
    const payload = {
      symbol: "IRCON",
      timeframe: "15m",
      candles: [{ t: "2026-11-27T10:15:00+05:30", o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }],
      overlays: [],
      cached: true,
      stale: false,
      data_source: "cache+tail",
      cache_through: "2026-11-27T10:00:00+05:30",
      latest_bar: "2026-11-27T10:15:00+05:30",
      appended: 3,
      updated: 2,
      market_open: true,
      cache_age_sec: 12,
      refreshing: false,
      note: "Tail merged.",
    };
    mockedFetch.mockResolvedValue(okResponse(payload));

    const result = await fetchSymbolChart("IRCON", "15m");

    expect(result).toMatchObject(payload);
  });

  it("fetchSymbolChart threads an AbortSignal from options (and positional) into the request", async () => {
    mockedFetch.mockResolvedValue(okResponse({ symbol: "IRCON", candles: [], overlays: [] }));
    const controller = new AbortController();
    await fetchSymbolChart("IRCON", "1D", { signal: controller.signal });
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/chart-patterns/symbol/IRCON/chart?"),
      expect.objectContaining({ signal: controller.signal }),
    );

    mockedFetch.mockClear();
    mockedFetch.mockResolvedValue(okResponse({ symbol: "IRCON", candles: [], overlays: [] }));
    const positional = new AbortController();
    await fetchSymbolChart("IRCON", "1D", { detectPatterns: true }, positional.signal);
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/chart-patterns/symbol/IRCON/chart?"),
      expect.objectContaining({ signal: positional.signal }),
    );

    // Backwards compatible: no signal keeps the bare call shape.
    mockedFetch.mockClear();
    mockedFetch.mockResolvedValue(okResponse({ symbol: "IRCON", candles: [], overlays: [] }));
    await fetchSymbolChart("IRCON", "1D", 300);
    expect(mockedFetch.mock.calls[0][1]).toBeUndefined();
  });

  it("fetchSymbolChart sends refresh=1 only when refresh is true", async () => {
    mockedFetch.mockResolvedValue(okResponse({ symbol: "IRCON", candles: [], overlays: [] }));
    await fetchSymbolChart("IRCON", "1D", { refresh: true });
    let url = mockedFetch.mock.calls[0][0] as string;
    expect(queryOf(url).get("refresh")).toBe("1");

    mockedFetch.mockClear();
    mockedFetch.mockResolvedValue(okResponse({ symbol: "IRCON", candles: [], overlays: [] }));
    await fetchSymbolChart("IRCON", "1D");
    url = mockedFetch.mock.calls[0][0] as string;
    expect(queryOf(url).get("refresh")).toBeNull();
  });

  it("fetchSymbolChart throws the server detail on failure", async () => {
    mockedFetch.mockResolvedValue(errorResponse(500, { detail: "chart boom" }));
    await expect(fetchSymbolChart("SBIN", "1D")).rejects.toThrow("chart boom");
  });

  it("fetchSymbolChart falls back to Failed to load <symbol> chart on non-JSON errors", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    await expect(fetchSymbolChart("SBIN", "1D")).rejects.toThrow(
      "Failed to load SBIN chart",
    );
  });
});

describe("fetchMarketStatus", () => {
  it("GETs /market-status and returns the payload", async () => {
    const status = {
      open: true,
      holiday: false,
      now_ist: "2026-10-05T10:00:00+05:30",
      reason: "open",
    };
    mockedFetch.mockResolvedValue(okResponse(status));
    await expect(fetchMarketStatus()).resolves.toEqual(status);
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/chart-patterns/market-status"),
    );
  });

  it("defaults missing fields", async () => {
    mockedFetch.mockResolvedValue(okResponse({}));
    await expect(fetchMarketStatus()).resolves.toEqual({
      open: false,
      holiday: false,
      now_ist: "",
      reason: "",
    });
  });

  it("throws server detail on failure", async () => {
    mockedFetch.mockResolvedValue(errorResponse(500, { detail: "status boom" }));
    await expect(fetchMarketStatus()).rejects.toThrow("status boom");
  });
});

describe("startScan extended body + 429 fallbacks", () => {
  it("POSTs lookback_bars and symbols through untouched", async () => {
    mockedFetch.mockResolvedValue(
      okResponse({ job_id: "cpj_2", status: "queued", queue_position: 1, queue_size: 2 }),
    );

    await startScan({
      universe: "custom",
      timeframe: "1D",
      symbols: ["SBIN", "TCS"],
      lookback_bars: 250,
    });

    const [url, options] = mockedFetch.mock.calls[0];
    expect(url).toContain("/api/chart-patterns/scan");
    expect(JSON.parse(options?.body as string)).toEqual({
      universe: "custom",
      timeframe: "1D",
      symbols: ["SBIN", "TCS"],
      lookback_bars: 250,
    });
  });

  it("maps 429 without queue metadata to null sizes", async () => {
    mockedFetch.mockResolvedValue(errorResponse(429, { detail: "queue full" }));
    const err = await startScan({ universe: "nifty500", timeframe: "1D" }).catch((e) => e);
    expect(err).toBeInstanceOf(QueueFullError);
    expect((err as QueueFullError).queueSize).toBeNull();
    expect((err as QueueFullError).maxQueue).toBeNull();
  });

  it("renders an object 429 detail as prose and keeps queue metadata", async () => {
    mockedFetch.mockResolvedValue(
      errorResponse(429, {
        detail: { code: "rate_limited", message: "Too many scans" },
        queue_size: 5,
      }),
    );
    const err = await startScan({ universe: "nifty500", timeframe: "1D" }).catch((e) => e);
    expect(err).toBeInstanceOf(QueueFullError);
    expect((err as QueueFullError).message).toBe("Too many scans.");
    expect((err as QueueFullError).message).not.toContain("[object Object]");
    expect((err as QueueFullError).queueSize).toBe(5);
  });

  it("maps 429 with non-JSON body to the fallback detail", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    const err = await startScan({ universe: "nifty500", timeframe: "1D" }).catch((e) => e);
    expect(err).toBeInstanceOf(QueueFullError);
    expect((err as QueueFullError).message).toBe("Pattern scan queue is full.");
    expect((err as QueueFullError).queueSize).toBeNull();
  });

  it("falls back to Failed to start scan (<status>) on non-JSON non-429 errors", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    await expect(startScan({ universe: "x", timeframe: "1D" })).rejects.toThrow(
      "Failed to start scan (502)",
    );
  });

  it("QueueFullError defaults to null metadata", () => {
    const err = new QueueFullError("full");
    expect(err.name).toBe("QueueFullError");
    expect(err.queueSize).toBeNull();
    expect(err.maxQueue).toBeNull();
  });
});

describe("results/summary fetch timeouts", () => {
  const summary = { scanned: 10, patterns: 3, in_view: 2, confirmed: 1, bullish: 1, bearish: 1, data_through: "2026-09-30" };

  it("bounds results + summary GETs at the 15s precedent value", () => {
    expect(RESULTS_FETCH_TIMEOUT_MS).toBe(15_000);
  });

  it("fetchResults times out a hanging fetch into a timeout ApiError and aborts the request signal", async () => {
    vi.useFakeTimers();
    try {
      mockedFetch.mockReturnValue(new Promise(() => {}));
      const settled = fetchResults({ universe: "nifty500" }).then(
        () => null,
        (err: unknown) => err,
      );
      await vi.advanceTimersByTimeAsync(RESULTS_FETCH_TIMEOUT_MS);
      const err = await settled;
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ kind: "timeout", message: "Pattern results timed out" });
      const signal = (mockedFetch.mock.calls[0][1] as { signal?: AbortSignal } | undefined)?.signal;
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fetchSummary times out a hanging fetch with its own timeout copy", async () => {
    vi.useFakeTimers();
    try {
      mockedFetch.mockReturnValue(new Promise(() => {}));
      const settled = fetchSummary({ universe: "nifty500" }).then(
        () => null,
        (err: unknown) => err,
      );
      await vi.advanceTimersByTimeAsync(RESULTS_FETCH_TIMEOUT_MS);
      expect(await settled).toMatchObject({ kind: "timeout", message: "Pattern summary timed out" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("fetchResults resolves a slow-but-within-bound fetch", async () => {
    vi.useFakeTimers();
    try {
      let resolveFetch!: (response: Response) => void;
      mockedFetch.mockReturnValue(
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
      );
      const pending = fetchResults({});
      await vi.advanceTimersByTimeAsync(5_000);
      resolveFetch(okResponse({ items: [], total: 0, summary, data_through: null }));
      await expect(pending).resolves.toMatchObject({ items: [], total: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("typed API errors (getJson / startScan)", () => {
  it("(c) a 401 from getJson throws an ApiError with kind unauthorized (not network)", async () => {
    mockedFetch.mockResolvedValue(errorResponse(401, { detail: "Session expired" }));

    const err = await fetchTimeframes().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 401, kind: "unauthorized", message: "Session expired" });
  });

  it("a 401 from startScan throws the same typed ApiError", async () => {
    mockedFetch.mockResolvedValue(errorResponse(401, { detail: "Session expired" }));

    const err = await startScan({ universe: "nifty500", timeframe: "1D" }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 401, kind: "unauthorized" });
    expect((err as ApiError).message).toBe("Session expired");
  });

  it("a 500 from getJson is kind server (not network)", async () => {
    mockedFetch.mockResolvedValue(errorResponse(500, { detail: "boom" }));

    const err = await fetchTimeframes().catch((e: unknown) => e);

    expect(err).toMatchObject({ status: 500, kind: "server" });
  });

  it("(d) a successful getJson returns byte-identical data", async () => {
    const payload = { timeframes: [{ id: "1D", label: "1D" }] };
    mockedFetch.mockResolvedValue(okResponse(payload));

    await expect(fetchTimeframes()).resolves.toEqual(payload.timeframes);
  });
});

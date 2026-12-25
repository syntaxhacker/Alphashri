import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { JobDTO, PatternHitDTO, PatternSummary } from "../types/chartPatterns";
import { ApiError } from "../api/apiError";
import { parsePatternParams } from "../hooks/usePatternUrlSync";

vi.mock("../api/chartPatterns", async () => {
  const actual = await vi.importActual<typeof import("../api/chartPatterns")>("../api/chartPatterns");
  return {
    QueueFullError: actual.QueueFullError,
    buildPatternsQuery: actual.buildPatternsQuery,
    fetchTimeframes: vi.fn(),
    fetchUniverses: vi.fn(),
    fetchPatternCatalog: vi.fn(),
    startScan: vi.fn(),
    fetchJob: vi.fn(),
    fetchActiveJobs: vi.fn(),
    fetchResults: vi.fn(),
    fetchSummary: vi.fn(),
    fetchSymbolDetail: vi.fn(),
    fetchSymbolChart: vi.fn(),
    // Pin the stream to "unavailable" so every test deterministically exercises
    // the non-streaming `fetchResults` fallback (real SSE would hit the network).
    streamResults: vi.fn(async (_query: unknown, handlers: { onError?: (e: Error) => void }) => {
      handlers.onError?.(new Error("stream unavailable"));
    }),
    streamJobStatus: vi.fn(async (_id: unknown, handlers: { onError?: (e: Error) => void }) => {
      handlers.onError?.(new Error("job stream unavailable"));
    }),
  };
});

vi.mock("./auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "./auth";
import {
  QueueFullError,
  fetchTimeframes,
  fetchUniverses,
  fetchPatternCatalog,
  startScan,
  fetchJob,
  fetchActiveJobs,
  fetchResults,
  fetchSummary,
  fetchSymbolDetail,
  fetchSymbolChart,
  streamResults,
  streamJobStatus,
} from "../api/chartPatterns";
import {
  POLL_INTERVAL_MS,
  DEFAULT_PATTERN_FILTERS,
  STALE_SCAN_MINUTES,
  getChartPatternsState,
  subscribe,
  subscribeToFields,
  resetChartPatternsState,
  setTimeframe,
  selectTimeframe,
  setTimeframes,
  selectTimeframes,
  setUniverse,
  selectUniverse,
  selectSymbols,
  CUSTOM_UNIVERSE,
  LIVE_UNIVERSE,
  isLiveUniverse,
  fetchLiveStatus,
  loadLiveFallbackHits,
  LIVE_FALLBACK_LIMIT,
  isLiveBellEnabled,
  setLiveBellEnabled,
  __rememberLiveBellSeen,
  __liveBellSeenKeys,
  setFilter,
  setFilters,
  setLookbackBars,
  resetFilters,
  applyFilters,
  passesResultFilters,
  applyResultFilters,
  batchSelectionLoads,
  loadCatalog,
  loadResults,
  loadSummary,
  loadActiveJobs,
  triggerScan,
  RESULTS_STREAM_IDLE_TIMEOUT_MS,
  forceRefresh,
  pollJob,
  setScanning,
  setJob,
  loadSymbolDetail,
  hasRestrictiveFilter,
  sortStreamedHits,
  availableUsPatternUniverses,
  isUsPatternUniverse,
  isUsaPatternUniverse,
  patternUniverseMarket,
  patternUniverseScope,
  preferredUsPatternUniverse,
  US_PATTERN_UNIVERSE_IDS,
} from "./chartPatterns";

const mockedFetchWithAuth = vi.mocked(fetchWithAuth);

const mocked = {
  fetchTimeframes: vi.mocked(fetchTimeframes),
  fetchUniverses: vi.mocked(fetchUniverses),
  fetchPatternCatalog: vi.mocked(fetchPatternCatalog),
  startScan: vi.mocked(startScan),
  fetchJob: vi.mocked(fetchJob),
  fetchActiveJobs: vi.mocked(fetchActiveJobs),
  fetchResults: vi.mocked(fetchResults),
  fetchSummary: vi.mocked(fetchSummary),
  fetchSymbolDetail: vi.mocked(fetchSymbolDetail),
  fetchSymbolChart: vi.mocked(fetchSymbolChart),
  streamResults: vi.mocked(streamResults),
  streamJobStatus: vi.mocked(streamJobStatus),
};

const SUMMARY: PatternSummary = {
  scanned: 500,
  patterns: 12,
  in_view: 8,
  confirmed: 5,
  forming: 0,
  bullish: 4,
  bearish: 1,
  data_through: "2026-09-30",
};

function makeJob(overrides: Partial<JobDTO> = {}): JobDTO {
  return {
    job_id: "cpj_1",
    universe: "nifty500",
    timeframe: "1D",
    status: "running",
    total: 500,
    done: 10,
    failed: 0,
    skipped: 0,
    queue_position: null,
    started_at: null,
    finished_at: null,
    data_through: null,
    error: null,
    ...overrides,
  };
}

function mockDefaults() {
  mocked.fetchTimeframes.mockResolvedValue([]);
  mocked.fetchUniverses.mockResolvedValue({ universes: [], default: "nifty500" });
  mocked.fetchPatternCatalog.mockResolvedValue({ families: [], patterns: [] });
  mocked.fetchActiveJobs.mockResolvedValue([]);
  mocked.fetchResults.mockResolvedValue({ items: [], total: 0, summary: SUMMARY, data_through: "2026-09-30" });
  mocked.fetchSummary.mockResolvedValue(SUMMARY);
  // Tests that override the stream must not leak that implementation into the
  // next case: reset to the deterministic non-streaming fallback every time.
  mocked.streamResults.mockImplementation(async (_query, handlers = {}) => {
    handlers.onError?.(new Error("stream unavailable"));
  });
  mocked.streamJobStatus.mockImplementation(async (_id, handlers = {}) => {
    handlers.onError?.(new Error("job stream unavailable"));
  });
  // Auto-scan may fire when results are empty; keep the scan queue happy and
  // its poll pending so no timer work runs unexpectedly.
  mocked.startScan.mockResolvedValue({ job_id: "cpj_auto", status: "queued", queue_position: null, queue_size: 8 });
  mocked.fetchJob.mockImplementation(() => new Promise(() => {}));
}

/** Flush the microtask chain produced by the async loaders/auto-scan. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetChartPatternsState();
  mockDefaults();
});

afterEach(() => {
  resetChartPatternsState();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("initial state", () => {
  it("starts empty with the default timeframe", () => {
    const state = getChartPatternsState();
    expect(state.timeframes).toEqual([]);
    expect(state.universes).toEqual([]);
    expect(state.patterns).toEqual([]);
    expect(state.timeframe).toBe("1D");
    expect(state.universe).toBe("");
    expect(state.filters).toEqual(DEFAULT_PATTERN_FILTERS);
    expect(DEFAULT_PATTERN_FILTERS.pattern_id).toEqual([]);
    expect(DEFAULT_PATTERN_FILTERS.symbols).toEqual([]);
    expect(DEFAULT_PATTERN_FILTERS.q).toBe("");
    expect(DEFAULT_PATTERN_FILTERS.min_base_days).toBeNull();
    expect(DEFAULT_PATTERN_FILTERS.max_range_pct).toBeNull();
    expect(DEFAULT_PATTERN_FILTERS.sort).toBe("confidence");
    expect(state.job).toBeNull();
    expect(state.scanning).toBe(false);
    expect(state.results).toEqual([]);
    expect(state.total).toBe(0);
    expect(state.detail).toBeNull();
    expect(state.error).toBeNull();
  });
});

describe("setters + notification", () => {
  it("setTimeframe updates state and notifies subscribers", () => {
    const cb = vi.fn();
    const unsub = subscribe(cb);
    setTimeframe("1h");
    expect(getChartPatternsState().timeframe).toBe("1h");
    expect(cb).toHaveBeenCalledTimes(1);
    unsub();
  });

  it("field listeners only fire for the fields a patch touched", () => {
    const onTimeframe = vi.fn();
    const onResults = vi.fn();
    const offTimeframe = subscribeToFields(["timeframe"], onTimeframe);
    const offResults = subscribeToFields(["results"], onResults);
    setTimeframe("1h");
    expect(onTimeframe).toHaveBeenCalledTimes(1);
    expect(onResults).not.toHaveBeenCalled();
    offTimeframe();
    offResults();
  });

  it("setUniverse updates state", () => {
    setUniverse("nifty50");
    expect(getChartPatternsState().universe).toBe("nifty50");
  });

  it("setFilter updates one key without touching the others", () => {
    setFilter("family", ["reversal"]);
    expect(getChartPatternsState().filters.family).toEqual(["reversal"]);
    expect(getChartPatternsState().filters.direction).toEqual([]);
  });
});

describe("selectTimeframe / selectUniverse", () => {
  it("selectTimeframe reloads results + summary", async () => {
    selectTimeframe("1h");
    await flush();
    expect(getChartPatternsState().timeframe).toBe("1h");
    expect(mocked.fetchResults).toHaveBeenCalledWith(expect.objectContaining({ timeframe: "1h" }));
    expect(mocked.fetchSummary).toHaveBeenCalledWith(expect.objectContaining({ timeframe: "1h" }));
  });

  it("selectTimeframe is a no-op reload when unchanged", () => {
    selectTimeframe("1D");
    expect(mocked.fetchResults).not.toHaveBeenCalled();
  });

  it("selectTimeframes([]) falls back to the default timeframe and reloads with it", async () => {
    selectTimeframes(["5m"]);
    await flush();
    expect(getChartPatternsState().selectedTimeframes).toEqual(["5m"]);
    expect(getChartPatternsState().timeframe).toBe("5m");

    mocked.fetchResults.mockClear();
    mocked.fetchSummary.mockClear();
    selectTimeframes([]);
    await flush();

    const state = getChartPatternsState();
    expect(state.selectedTimeframes).toEqual(["1D"]);
    expect(state.timeframe).toBe("1D");
    expect(mocked.fetchResults).toHaveBeenCalledWith(expect.objectContaining({ timeframe: "1D" }));
    expect(mocked.fetchSummary).toHaveBeenCalledWith(expect.objectContaining({ timeframe: "1D" }));
  });

  it("setTimeframe('') never empties the primary timeframe", () => {
    selectTimeframes(["5m"]);
    setTimeframe("");
    const state = getChartPatternsState();
    expect(state.timeframe).toBe("1D");
    expect(state.selectedTimeframes).toEqual(["1D"]);
  });

  it("selectUniverse reloads with the new universe", async () => {
    selectUniverse("nifty50");
    await flush();
    expect(getChartPatternsState().universe).toBe("nifty50");
    expect(mocked.fetchResults).toHaveBeenCalledWith(expect.objectContaining({ universe: "nifty50" }));
  });
});

describe("custom symbol scope", () => {
  it("selectSymbols switches to the custom universe and queries by symbol", async () => {
    setUniverse("nifty500");
    mocked.fetchResults.mockClear();
    selectSymbols(["bse", " infy ", "BSE"]);
    await flush();
    const state = getChartPatternsState();
    expect(state.universe).toBe(CUSTOM_UNIVERSE);
    expect(state.filters.symbols).toEqual(["BSE", "INFY"]);
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ universe: null, symbols: ["BSE", "INFY"] }),
    );
  });

  it("selecting a preset universe clears the custom symbols", async () => {
    selectSymbols(["BSE"]);
    mocked.fetchResults.mockClear();
    selectUniverse("nifty50");
    await flush();
    const state = getChartPatternsState();
    expect(state.universe).toBe("nifty50");
    expect(state.filters.symbols).toEqual([]);
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ universe: "nifty50", symbols: [] }),
    );
  });

  it("a custom scan sends the symbol scope to startScan", async () => {
    selectSymbols(["BSE", "INFY"]);
    await flush();
    mocked.startScan.mockClear();
    await triggerScan(true);
    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.objectContaining({ universe: "custom", symbols: ["BSE", "INFY"], force: true }),
    );
  });

  it("an empty custom scope neither queries nor auto-scans", async () => {
    selectUniverse(CUSTOM_UNIVERSE);
    await flush();
    expect(getChartPatternsState().universe).toBe(CUSTOM_UNIVERSE);
    expect(mocked.fetchResults).not.toHaveBeenCalled();
    expect(mocked.startScan).not.toHaveBeenCalled();
  });
});

describe("auto-scan on empty universe|timeframe", () => {
  it("auto-scans once per universe|timeframe and not again for the same combo", async () => {
    setUniverse("nifty500");
    // The default-on 10d avg volume pre-filter counts as restrictive, so it
    // must be cleared for the empty-results auto-scan to fire.
    setFilter("min_avg_volume_10d", null);

    selectTimeframe("15m");
    await flush();
    expect(mocked.startScan).toHaveBeenCalledTimes(1);

    // Simulate the first scan finishing, then switch to a new timeframe.
    setScanning(false);
    setJob(null);
    selectTimeframe("1D");
    await flush();
    expect(mocked.startScan).toHaveBeenCalledTimes(2);

    // Returning to an already-requested combo must not rescan.
    setScanning(false);
    setJob(null);
    selectTimeframe("15m");
    await flush();
    expect(mocked.startScan).toHaveBeenCalledTimes(2);
  });

  it("does not auto-scan while a scan is already running", async () => {
    setUniverse("nifty500");
    setScanning(true);

    selectTimeframe("15m");
    await flush();
    expect(mocked.startScan).not.toHaveBeenCalled();
  });

  /** Stub a combo that has hits and a completed scan at ``lastScanAt``. */
  function stubPopulatedResults(lastScanAt: string | null) {
    mocked.fetchResults.mockResolvedValue({
      items: [{ id: 1, symbol: "IRCON", pattern_id: "falling_wedge" } as never],
      total: 1,
      summary: SUMMARY,
      data_through: "2026-09-30",
    });
    mocked.fetchSummary.mockResolvedValue({ ...SUMMARY, last_scan_at: lastScanAt });
  }

  it("does not auto-scan when results exist and the last scan is fresh", async () => {
    setUniverse("nifty500");
    const recent = new Date(Date.now() - 5 * 60_000).toISOString();
    stubPopulatedResults(recent);

    selectTimeframe("15m");
    await flush();
    expect(mocked.startScan).not.toHaveBeenCalled();
  });

  it("reads a recent naive UTC scan stamp as fresh (not IST wall time)", async () => {
    setUniverse("nifty500");
    // Backend `finished_at` is naive UTC; stripping the Z must not make a
    // 5-minute-old scan look 5h35m old and trigger an auto-scan.
    const recent = new Date(Date.now() - 5 * 60_000).toISOString().replace("Z", "");
    stubPopulatedResults(recent);

    selectTimeframe("15m");
    await flush();
    expect(mocked.startScan).not.toHaveBeenCalled();
  });

  it("auto-scans when results exist but the last scan is stale", async () => {
    setUniverse("nifty500");
    const stale = new Date(Date.now() - (STALE_SCAN_MINUTES + 5) * 60_000).toISOString();
    stubPopulatedResults(stale);

    selectTimeframe("15m");
    await flush();
    expect(mocked.startScan).toHaveBeenCalledTimes(1);
  });

  it("auto-scans when results exist but last_scan_at is missing", async () => {
    setUniverse("nifty500");
    stubPopulatedResults(null);

    selectTimeframe("15m");
    await flush();
    expect(mocked.startScan).toHaveBeenCalledTimes(1);
  });

  it("does not rescan a stale combo twice in one session", async () => {
    setUniverse("nifty500");
    const stale = new Date(Date.now() - (STALE_SCAN_MINUTES + 5) * 60_000).toISOString();
    stubPopulatedResults(stale);

    selectTimeframe("15m");
    await flush();
    expect(mocked.startScan).toHaveBeenCalledTimes(1);

    // Finish the scan, then return to the same (still stale) combo: guard holds.
    setScanning(false);
    setJob(null);
    selectTimeframe("1D");
    await flush();
    setScanning(false);
    setJob(null);
    selectTimeframe("15m");
    await flush();
    expect(mocked.startScan).toHaveBeenCalledTimes(2);
  });

  it("does not auto-scan when only a filter changes", async () => {
    setUniverse("nifty500");

    setFilter("family", ["reversal"]);
    await flush();
    expect(mocked.startScan).not.toHaveBeenCalled();
  });

  it("does not auto-scan on loadCatalog when the store universe is the USA alias 'us'", async () => {
    setUniverse("us");
    mocked.startScan.mockClear();

    await loadCatalog();
    await flush();

    expect(mocked.startScan).not.toHaveBeenCalled();
  });

  it("does not auto-scan when selecting the USA alias 'usa' (reloadSelection path)", async () => {
    selectUniverse("usa");
    await flush();

    expect(mocked.startScan).not.toHaveBeenCalled();
  });

  it("still auto-scans for an Indian universe on loadCatalog (regression)", async () => {
    setUniverse("nifty500");
    mocked.startScan.mockClear();

    await loadCatalog();
    await flush();

    expect(mocked.startScan).toHaveBeenCalledTimes(1);
    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.objectContaining({ universe: "nifty500" }),
    );
  });

  it("auto-scans a US index universe: it is a real scope, not a USA alias", async () => {
    setUniverse("us_sp500");
    mocked.startScan.mockClear();

    await loadCatalog();
    await flush();

    expect(mocked.startScan).toHaveBeenCalledTimes(1);
    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.objectContaining({ universe: "us_sp500" }),
    );
  });

  it("auto-scans a fresh scope hydrated from the filtered grid URL", async () => {
    const parsed = parsePatternParams(
      new URLSearchParams(
        "universe=all_equity_tradeable&avgvol=150&view=grid&tf=5m&direction=bullish",
      ),
    );
    expect(parsed.filters).toEqual({ direction: ["bullish"], min_avg_volume_10d: 150 });
    // No completed scan exists for all_equity_tradeable|5m yet.
    mocked.fetchSummary.mockResolvedValue({
      scanned: 0,
      patterns: 0,
      in_view: 0,
      confirmed: 0,
      forming: 0,
      bullish: 0,
      bearish: 0,
      data_through: null,
      last_scan_at: null,
    });

    batchSelectionLoads(() => {
      selectUniverse(parsed.universe!);
      if (parsed.timeframes) selectTimeframes(parsed.timeframes);
      applyFilters(parsed.filters);
    });
    await flush();

    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({
        universe: "all_equity_tradeable",
        timeframe: "5m",
        direction: ["bullish"],
      }),
    );
    expect(mocked.startScan).toHaveBeenCalledTimes(1);
    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.objectContaining({
        universe: "all_equity_tradeable",
        timeframe: "5m",
        min_avg_volume_10d: 150,
      }),
    );
    expect(mocked.startScan.mock.calls[0][0]).not.toHaveProperty("direction");
  });

  it("does not auto-scan an unknown universe once the registry is loaded", async () => {
    mocked.fetchUniverses.mockResolvedValue({
      universes: [{ id: "nifty500", label: "Nifty 500", count: 500 }],
      default: "nifty500",
    });
    await loadCatalog();
    setUniverse("banana");
    setFilter("min_avg_volume_10d", null);
    selectTimeframe("15m");
    await flush();

    expect(mocked.startScan).not.toHaveBeenCalledWith(
      expect.objectContaining({ universe: "banana" }),
    );
  });

  it("falls back to the default universe on loadCatalog when hydrated with an unknown one", async () => {
    mocked.fetchUniverses.mockResolvedValue({
      universes: [{ id: "nifty500", label: "Nifty 500", count: 500 }],
      default: "nifty500",
    });
    setUniverse("banana");
    await loadCatalog();
    await flush();

    expect(getChartPatternsState().universe).toBe("nifty500");
    expect(mocked.startScan).not.toHaveBeenCalledWith(
      expect.objectContaining({ universe: "banana" }),
    );
  });

  it("defers early auto-scan until the catalog settles, so a URL-hydrated unknown universe never POSTs /scan", async () => {
    let releaseCatalog!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });
    mocked.fetchTimeframes.mockImplementation(async () => {
      await gate;
      return [];
    });
    mocked.fetchUniverses.mockResolvedValue({
      universes: [{ id: "nifty500", label: "Nifty 500", count: 500 }],
      default: "nifty500",
    });
    const catalogPromise = loadCatalog();
    batchSelectionLoads(() => selectUniverse("banana"));
    await flush();
    expect(mocked.startScan).not.toHaveBeenCalledWith(
      expect.objectContaining({ universe: "banana" }),
    );

    releaseCatalog();
    await catalogPromise;
    await flush();
    expect(getChartPatternsState().universe).toBe("nifty500");
    expect(mocked.startScan).not.toHaveBeenCalledWith(
      expect.objectContaining({ universe: "banana" }),
    );
  });
});

describe("US index pattern universes", () => {
  it("are real scopes, not USA aliases", () => {
    for (const id of US_PATTERN_UNIVERSE_IDS) {
      expect(isUsaPatternUniverse(id)).toBe(false);
      expect(isUsPatternUniverse(id)).toBe(true);
      expect(patternUniverseMarket(id)).toBe("usa");
      expect(patternUniverseScope(id)).toBe(id);
    }
    // The alias spellings stay aliases, and Indian ids stay India.
    expect(isUsPatternUniverse("us")).toBe(false);
    expect(isUsPatternUniverse("usa")).toBe(false);
    expect(isUsPatternUniverse("nifty500")).toBe(false);
    expect(patternUniverseMarket("nifty500")).toBeNull();
    expect(patternUniverseScope("us")).toBeNull();
  });

  it("lists only registered US universes, default-first, and prefers the picked one", () => {
    const universes = [{ id: "nifty500" }, { id: "us_nasdaq" }, { id: "us_dow" }];
    expect(availableUsPatternUniverses(universes)).toEqual(["us_nasdaq", "us_dow"]);
    expect(availableUsPatternUniverses([])).toEqual([]);
    expect(availableUsPatternUniverses(null)).toEqual([]);

    expect(preferredUsPatternUniverse("us_dow", ["us_nasdaq", "us_dow"])).toBe("us_dow");
    // A picked US universe that the backend no longer serves falls back.
    expect(preferredUsPatternUniverse("us_sp500", ["us_nasdaq", "us_dow"])).toBe("us_nasdaq");
    // A non-US pick lands on the default when it is served.
    expect(preferredUsPatternUniverse("nifty500", ["us_sp500", "us_nasdaq"])).toBe("us_sp500");
    expect(preferredUsPatternUniverse("nifty500", [])).toBeNull();
  });
});

describe("filters", () => {
  it("setFilter persists the value and reloads", async () => {
    setFilter("min_rr", 1.5);
    await flush();
    expect(getChartPatternsState().filters.min_rr).toBe(1.5);
    expect(mocked.fetchResults).toHaveBeenCalled();
    expect(mocked.fetchSummary).toHaveBeenCalled();
  });

  it("setFilter pattern_id persists it and includes it in the reload query", async () => {
    setFilter("pattern_id", ["ascending_channel"]);
    await flush();
    expect(getChartPatternsState().filters.pattern_id).toEqual(["ascending_channel"]);
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ pattern_id: ["ascending_channel"] }),
    );
    expect(mocked.fetchSummary).toHaveBeenCalledWith(
      expect.objectContaining({ pattern_id: ["ascending_channel"] }),
    );
  });

  it("setFilter sort persists it and forwards it to results + summary", async () => {
    setFilter("sort", "newest");
    await flush();
    expect(getChartPatternsState().filters.sort).toBe("newest");
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ sort: "newest" }),
    );
    expect(mocked.fetchSummary).toHaveBeenCalledWith(
      expect.objectContaining({ sort: "newest" }),
    );
  });

  it("setFilter sort=distance is coerced to confidence on the wire (never sent to /results or /summary)", async () => {
    setUniverse("nifty500");
    setFilter("sort", "distance");
    await flush();
    expect(getChartPatternsState().filters.sort).toBe("distance");
    // The UI keeps `distance`, but the wire query must never carry it.
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ sort: "confidence" }),
    );
    expect(mocked.fetchSummary).toHaveBeenCalledWith(
      expect.objectContaining({ sort: "confidence" }),
    );
    expect(mocked.fetchResults).not.toHaveBeenCalledWith(
      expect.objectContaining({ sort: "distance" }),
    );
    expect(mocked.fetchSummary).not.toHaveBeenCalledWith(
      expect.objectContaining({ sort: "distance" }),
    );
  });

  it("setFilter symbols + q persist and forward to results + summary", async () => {
    setFilter("symbols", ["SBIN", "TCS"]);
    setFilter("q", "bank");
    await flush();
    expect(getChartPatternsState().filters.symbols).toEqual(["SBIN", "TCS"]);
    expect(getChartPatternsState().filters.q).toBe("bank");
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ symbols: ["SBIN", "TCS"], q: "bank" }),
    );
    expect(mocked.fetchSummary).toHaveBeenCalledWith(
      expect.objectContaining({ symbols: ["SBIN", "TCS"], q: "bank" }),
    );
  });

  it("setFilter trims q so padded search forwards the bare query", async () => {
    setFilter("q", "  bank  ");
    await flush();
    expect(getChartPatternsState().filters.q).toBe("bank");
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ q: "bank" }),
    );
    expect(mocked.fetchResults).not.toHaveBeenCalledWith(
      expect.objectContaining({ q: "  bank  " }),
    );
  });

  it("spaces-only q commits as no query (blank state, no q on the wire)", async () => {
    setFilter("q", "   ");
    await flush();
    expect(getChartPatternsState().filters.q).toBe("");
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ q: "" }),
    );
    expect(mocked.fetchResults).not.toHaveBeenCalledWith(
      expect.objectContaining({ q: "   " }),
    );
    expect(hasRestrictiveFilter(getChartPatternsState().filters)).toBe(false);
  });

  it("applyFilters trims q from URL/preset patches", async () => {
    applyFilters({ q: "  infy " });
    await flush();
    expect(getChartPatternsState().filters.q).toBe("infy");
    applyFilters({ q: "   " });
    await flush();
    expect(getChartPatternsState().filters.q).toBe("");
  });

  it("hasRestrictiveFilter treats whitespace-only q as unset", () => {
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, q: "   " })).toBe(false);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, q: " bank " })).toBe(true);
  });

  it("resetFilters restores defaults and reloads", async () => {
    setFilter("family", ["reversal"]);
    mocked.fetchResults.mockClear();
    resetFilters();
    await flush();
    expect(getChartPatternsState().filters).toEqual(DEFAULT_PATTERN_FILTERS);
    expect(mocked.fetchResults).toHaveBeenCalled();
  });

  it("applyFilters merges onto defaults, resets unspecified keys, and reloads", async () => {
    setFilter("family", ["reversal"]);
    setFilter("direction", ["bullish"]);
    mocked.fetchResults.mockClear();
    mocked.fetchSummary.mockClear();

    applyFilters({ pattern_id: ["ascending_channel"], min_base_days: 90 });
    await flush();

    const filters = getChartPatternsState().filters;
    expect(filters.pattern_id).toEqual(["ascending_channel"]);
    expect(filters.min_base_days).toBe(90);
    // Unspecified keys reset to defaults.
    expect(filters.family).toEqual([]);
    expect(filters.direction).toEqual([]);
    expect(filters.sort).toBe("confidence");
    expect(mocked.fetchResults).toHaveBeenCalled();
    expect(mocked.fetchSummary).toHaveBeenCalled();
  });

  it("min_confidence defaults to null", () => {
    expect(DEFAULT_PATTERN_FILTERS.min_confidence).toBeNull();
    expect(DEFAULT_PATTERN_FILTERS.min_breakout_score).toBeNull();
  });
});

describe("sortStreamedHits", () => {
  function makeHit(id: number, overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
    return {
      id,
      symbol: `S${id}`,
      name: null,
      timeframe: "1D",
      pattern_id: "falling_wedge",
      pattern_name: "Falling Wedge",
      family: "reversal",
      direction: "bullish",
      status: "confirmed",
      quality: "strong",
      confidence: 50,
      start_date: "2026-01-01",
      end_date: "2026-02-01",
      start_price: 100,
      end_price: 110,
      breakout_level: 110,
      target: 120,
      stop: 95,
      rr: 2,
      bars_ago: 1,
      volume_confirmed: true,
      trendlines: [],
      notes: "",
      ...overrides,
    };
  }

  it("orders by absolute pct_to_trigger asc, nulls last, then confidence desc then id desc", () => {
    const hits = [
      makeHit(1, { symbol: "FAR", confidence: 90, pct_to_trigger: 18.2 }),
      makeHit(2, { symbol: "CLOSE", confidence: 40, pct_to_trigger: -1.8 }),
      makeHit(3, { symbol: "NULL1", confidence: 80, pct_to_trigger: null }),
      makeHit(4, { symbol: "NULL2", confidence: 90 }), // field absent -> null
      makeHit(5, { symbol: "TIE", confidence: 70, pct_to_trigger: 1.8 }),
      makeHit(6, { symbol: "TIE_HIGHID", confidence: 70, pct_to_trigger: -1.8 }),
    ];
    const ordered = sortStreamedHits(hits, "distance");
    // |pct| 1.8 group first: the conf-70 pair wins on confidence over CLOSE
    // (sign ignored), and TIE_HIGHID wins that pair on id desc; then FAR;
    // then null/missing last (NULL2 before NULL1 on confidence).
    expect(ordered.map((h) => h.symbol)).toEqual([
      "TIE_HIGHID",
      "TIE",
      "CLOSE",
      "FAR",
      "NULL2",
      "NULL1",
    ]);
  });

  it("sorts by the pct_to_trigger field alone — missing/null last regardless of pattern", () => {
    const hits = [
      makeHit(1, { symbol: "WEDGE_NOFIELD", confidence: 99 }),
      makeHit(2, {
        symbol: "BASE",
        pattern_id: "consolidation",
        base_days: 80,
        confidence: 10,
        pct_to_trigger: 1.8,
      }),
      makeHit(3, { symbol: "WEDGE_NEAR", confidence: 5, pct_to_trigger: 0.5 }),
      makeHit(4, { symbol: "WEDGE_NULL", confidence: 100, pct_to_trigger: null }),
    ];
    const ordered = sortStreamedHits(hits, "distance");
    // A non-base hit with a field sorts by it (not demoted by pattern); hits
    // without the field sort last on confidence (WEDGE_NULL 100 > WEDGE_NOFIELD 99).
    expect(ordered.map((h) => h.symbol)).toEqual(["WEDGE_NEAR", "BASE", "WEDGE_NULL", "WEDGE_NOFIELD"]);
  });

  it("treats an undefined sort as confidence desc", () => {
    const hits = [makeHit(1, { confidence: 40 }), makeHit(2, { confidence: 90 })];
    const ordered = sortStreamedHits(hits, undefined);
    expect(ordered.map((h) => h.id)).toEqual([2, 1]);
  });
});

describe("result-level client filters", () => {
  function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
    return {
      id: 1,
      symbol: "AAA",
      name: null,
      timeframe: "1D",
      pattern_id: "falling_wedge",
      pattern_name: "Falling Wedge",
      family: "reversal",
      direction: "bullish",
      status: "confirmed",
      quality: "strong",
      confidence: 80,
      breakout_score: 70,
      start_date: "2026-01-01",
      end_date: "2026-02-01",
      start_price: 100,
      end_price: 110,
      breakout_level: 110,
      target: 120,
      stop: 95,
      rr: 2,
      bars_ago: 1,
      volume_confirmed: true,
      trendlines: [],
      notes: "",
      ...overrides,
    };
  }

  it("passesResultFilters honors the score and breakout floors", () => {
    expect(passesResultFilters(makeHit(), DEFAULT_PATTERN_FILTERS)).toBe(true);
    expect(
      passesResultFilters(makeHit({ confidence: 69.9 }), { ...DEFAULT_PATTERN_FILTERS, min_confidence: 70 }),
    ).toBe(false);
    expect(
      passesResultFilters(makeHit({ confidence: 70 }), { ...DEFAULT_PATTERN_FILTERS, min_confidence: 70 }),
    ).toBe(true);
    expect(
      passesResultFilters(makeHit({ breakout_score: 59 }), {
        ...DEFAULT_PATTERN_FILTERS,
        min_breakout_score: 60,
      }),
    ).toBe(false);
    // A missing score never passes an active bound.
    expect(
      passesResultFilters(makeHit({ breakout_score: null }), {
        ...DEFAULT_PATTERN_FILTERS,
        min_breakout_score: 10,
      }),
    ).toBe(false);
  });

  it("the breakout floor reads breakout_score on production-shaped items", () => {
    // /results now ships breakout_score while still stripping the four risk
    // price-level fields; the rail filter must work on that exact shape.
    const { breakout_level: _bl, target: _t, stop: _s, rr: _r, ...production } =
      makeHit({ breakout_score: 75 });
    const item = production as unknown as PatternHitDTO;
    expect(
      passesResultFilters(item, { ...DEFAULT_PATTERN_FILTERS, min_breakout_score: 60 }),
    ).toBe(true);
    expect(
      passesResultFilters(item, { ...DEFAULT_PATTERN_FILTERS, min_breakout_score: 80 }),
    ).toBe(false);
  });

  // Backend owns the classification: filtering is a passthrough match on the
  // hit's `display_status` field — the store does no price/pattern computation.
  const hitWithStatus = (display_status: string | null | undefined, overrides: Partial<PatternHitDTO> = {}) =>
    makeHit({ display_status, ...overrides });

  it("display_statuses matches the backend display_status field exactly (passthrough)", () => {
    expect(
      passesResultFilters(hitWithStatus("armed"), { ...DEFAULT_PATTERN_FILTERS, display_statuses: ["armed"] }),
    ).toBe(true);
    expect(
      passesResultFilters(hitWithStatus("armed"), {
        ...DEFAULT_PATTERN_FILTERS,
        display_statuses: ["breakout"],
      }),
    ).toBe(false);
    expect(
      passesResultFilters(hitWithStatus("breakout"), {
        ...DEFAULT_PATTERN_FILTERS,
        display_statuses: ["breakout"],
      }),
    ).toBe(true);
    expect(
      passesResultFilters(hitWithStatus("extended"), {
        ...DEFAULT_PATTERN_FILTERS,
        display_statuses: ["extended"],
      }),
    ).toBe(true);
    expect(
      passesResultFilters(hitWithStatus("invalid"), { ...DEFAULT_PATTERN_FILTERS, display_statuses: ["invalid"] }),
    ).toBe(true);
    expect(
      passesResultFilters(hitWithStatus("invalid"), { ...DEFAULT_PATTERN_FILTERS, display_statuses: ["armed"] }),
    ).toBe(false);
    expect(
      passesResultFilters(hitWithStatus("armed"), {
        ...DEFAULT_PATTERN_FILTERS,
        display_statuses: ["armed", "invalid"],
      }),
    ).toBe(true);
    // Any backend value passes through, not only the base setup vocabulary.
    expect(
      passesResultFilters(hitWithStatus("confirmed"), {
        ...DEFAULT_PATTERN_FILTERS,
        display_statuses: ["confirmed"],
      }),
    ).toBe(true);
  });

  it("missing/null display_status never passes an active display_statuses filter", () => {
    const all = ["armed", "breakout", "extended", "invalid"];
    expect(passesResultFilters(makeHit(), { ...DEFAULT_PATTERN_FILTERS, display_statuses: all })).toBe(false);
    expect(
      passesResultFilters(hitWithStatus(null), { ...DEFAULT_PATTERN_FILTERS, display_statuses: all }),
    ).toBe(false);
    expect(
      passesResultFilters(hitWithStatus(""), { ...DEFAULT_PATTERN_FILTERS, display_statuses: all }),
    ).toBe(false);
    expect(
      passesResultFilters(hitWithStatus(undefined), { ...DEFAULT_PATTERN_FILTERS, display_statuses: ["armed"] }),
    ).toBe(false);
    // No active filter: a missing field still passes (other floors aside).
    expect(passesResultFilters(makeHit(), DEFAULT_PATTERN_FILTERS)).toBe(true);
  });

  it("raw status filters stay server-side and do not affect display_statuses", () => {
    expect(
      passesResultFilters(hitWithStatus("armed"), { ...DEFAULT_PATTERN_FILTERS, status: ["failed"] }),
    ).toBe(true);
  });

  it("applyResultFilters is a no-op when both floors are unset", () => {
    const hits = [makeHit({ symbol: "AAA", confidence: 10 })];
    expect(applyResultFilters(hits, DEFAULT_PATTERN_FILTERS)).toBe(hits);
    expect(
      applyResultFilters(hits, { ...DEFAULT_PATTERN_FILTERS, display_statuses: [] }),
    ).toBe(hits);
  });

  it("applyResultFilters narrows by display_statuses when set (missing field dropped)", () => {
    const hits = [hitWithStatus("armed"), hitWithStatus("breakout"), makeHit({ id: 99 })];
    expect(
      applyResultFilters(hits, { ...DEFAULT_PATTERN_FILTERS, display_statuses: ["armed"] }),
    ).toEqual([hits[0]]);
  });

  it("display filtering matches the backend field on every timeframe", () => {
    const breakout = hitWithStatus("breakout");
    const armed = hitWithStatus("armed");
    const filters = { ...DEFAULT_PATTERN_FILTERS, display_statuses: ["armed"] };
    // Passthrough on the backend field: the timeframe argument never changes it.
    expect(passesResultFilters(breakout, filters)).toBe(false);
    expect(passesResultFilters(breakout, filters, "5m")).toBe(false);
    expect(passesResultFilters(breakout, filters, "1D")).toBe(false);
    expect(passesResultFilters(armed, filters)).toBe(true);
    expect(passesResultFilters(armed, filters, "5m")).toBe(true);
    expect(passesResultFilters(armed, filters, "1D")).toBe(true);
    // Score floors are client-only on every timeframe.
    expect(
      passesResultFilters(
        makeHit({ confidence: 40 }),
        { ...filters, display_statuses: [], min_confidence: 70 },
        "1D",
      ),
    ).toBe(false);
  });

  it("applyResultFilters applies the display check on 1D and keeps score floors", () => {
    const hits = [
      hitWithStatus("armed"),
      hitWithStatus("breakout"),
      hitWithStatus("armed", { confidence: 40 }),
    ];
    const filters = { ...DEFAULT_PATTERN_FILTERS, display_statuses: ["armed"], min_confidence: 70 };
    // The low-confidence row is dropped and BREAKOUT does not pass ARMED on 1D.
    expect(applyResultFilters(hits, filters, "1D")).toEqual([hits[0]]);
    expect(applyResultFilters(hits, filters, "5m")).toEqual([hits[0]]);
  });

  it("loadResults narrows rows client-side and reports the filtered total", async () => {
    mocked.fetchResults.mockResolvedValue({
      items: [
        makeHit({ id: 1, symbol: "HI", confidence: 90, breakout_score: 80 }),
        makeHit({ id: 2, symbol: "LO", confidence: 40, breakout_score: 20 }),
      ],
      total: 2,
      summary: SUMMARY,
      data_through: "2026-09-30",
    });
    setFilter("min_confidence", 70);
    await flush();
    const state = getChartPatternsState();
    expect(state.results.map((r) => r.symbol)).toEqual(["HI"]);
    expect(state.total).toBe(1);
  });

  it("1D setup-state filtering is client-side: omitted from the wire, 1000-row page, filtered total", async () => {
    mocked.fetchResults.mockResolvedValue({
      items: [
        makeHit({ id: 1, symbol: "ARMED", confidence: 90, display_status: "armed" }),
        makeHit({ id: 2, symbol: "BREAKOUT", confidence: 80, display_status: "breakout" }),
        makeHit({ id: 3, symbol: "NOFIELD", confidence: 85 }), // no display_status -> never passes
      ],
      total: 3,
      summary: SUMMARY,
      data_through: "2026-09-30",
    });
    setFilter("display_statuses", ["armed"]);
    await flush();
    const state = getChartPatternsState();
    // Passthrough on the backend `display_status` field: BREAKOUT and the
    // field-less row are dropped, ARMED kept.
    expect(state.results.map((r) => r.symbol)).toEqual(["ARMED"]);
    expect(state.total).toBe(1);
    // Setup filtering runs after the page is fetched, on every timeframe.
    expect(mocked.fetchResults.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ limit: 1000 }),
    );
    expect(mocked.fetchResults.mock.calls.at(-1)?.[0]).toEqual(
      expect.not.objectContaining({ display_statuses: expect.anything() }),
    );
    expect(mocked.fetchSummary.mock.calls.at(-1)?.[0]).toEqual(
      expect.not.objectContaining({ display_statuses: expect.anything() }),
    );
  });

  it("5m setup-state filtering is client-side: omitted from the wire, 1000-row page, filtered total", async () => {
    selectTimeframe("5m");
    await flush();
    expect(getChartPatternsState().timeframe).toBe("5m");
    // No setup filter: the normal page size applies on an intraday timeframe.
    expect(mocked.fetchResults.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ limit: 200 }),
    );

    mocked.fetchResults.mockResolvedValue({
      items: [
        makeHit({ id: 1, symbol: "ARMED", confidence: 90, display_status: "armed" }),
        makeHit({ id: 2, symbol: "BREAKOUT", confidence: 80, display_status: "breakout" }),
        makeHit({ id: 3, symbol: "NOFIELD", confidence: 85 }),
      ],
      total: 3,
      summary: SUMMARY,
      data_through: "2026-09-30",
    });
    setFilter("display_statuses", ["armed"]);
    await flush();
    const state = getChartPatternsState();
    expect(state.results.map((r) => r.symbol)).toEqual(["ARMED"]);
    expect(state.total).toBe(1);
    // The backend field drives the filter on every timeframe, so the client
    // must fetch the full page before narrowing it.
    expect(mocked.fetchResults.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ limit: 1000 }),
    );
    expect(mocked.fetchResults.mock.calls.at(-1)?.[0]).toEqual(
      expect.not.objectContaining({ display_statuses: expect.anything() }),
    );
    expect(mocked.fetchSummary.mock.calls.at(-1)?.[0]).toEqual(
      expect.not.objectContaining({ display_statuses: expect.anything() }),
    );
  });

  it("min_confidence stays client-only; min_breakout_score is sent to the API", async () => {
    expect(
      hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, min_confidence: 70, min_avg_volume_10d: null }),
    ).toBe(true);
    expect(
      hasRestrictiveFilter({
        ...DEFAULT_PATTERN_FILTERS,
        min_breakout_score: 60,
        min_avg_volume_10d: null,
      }),
    ).toBe(true);
    mocked.fetchResults.mockClear();
    mocked.fetchSummary.mockClear();
    setFilter("min_breakout_score", 60);
    await flush();
    expect(getChartPatternsState().filters.min_breakout_score).toBe(60);
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ min_breakout_score: 60 }),
    );
    expect(mocked.fetchSummary).toHaveBeenCalledWith(
      expect.objectContaining({ min_breakout_score: 60 }),
    );
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.not.objectContaining({ min_confidence: expect.anything() }),
    );
    expect(mocked.fetchSummary).toHaveBeenCalledWith(
      expect.not.objectContaining({ min_confidence: expect.anything() }),
    );
  });
});

describe("scan-time volume pre-filters", () => {
  it("triggerScan sends the default-on min_avg_volume_10d and omits it when cleared", async () => {
    setUniverse("nifty500");
    await flush();
    mocked.startScan.mockClear();
    mocked.fetchJob.mockImplementation(() => new Promise(() => {}));

    await triggerScan(true);
    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.objectContaining({ min_avg_volume_10d: 150 }),
    );

    setFilter("min_avg_volume_10d", null);
    await flush();
    mocked.startScan.mockClear();
    await triggerScan(true);
    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.not.objectContaining({ min_avg_volume_10d: expect.anything() }),
    );
  });

  it("never sends min_avg_volume_10d to /results or /summary", async () => {
    setFilter("min_avg_volume_10d", 200);
    await flush();
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.not.objectContaining({ min_avg_volume_10d: expect.anything() }),
    );
    expect(mocked.fetchSummary).toHaveBeenCalledWith(
      expect.not.objectContaining({ min_avg_volume_10d: expect.anything() }),
    );
  });
});

describe("loaders", () => {
  it("loadResults populates items, total and dataThrough", async () => {
    mocked.fetchResults.mockResolvedValue({
      items: [{ id: 1, symbol: "IRCON", pattern_id: "falling_wedge" } as never],
      total: 42,
      summary: SUMMARY,
      data_through: "2026-09-30",
    });

    await loadResults();
    const state = getChartPatternsState();
    expect(state.results).toHaveLength(1);
    expect(state.total).toBe(42);
    expect(state.dataThrough).toBe("2026-09-30");
    expect(state.loading).toBe(false);
  });

  it("loadSummary populates the summary", async () => {
    await loadSummary();
    expect(getChartPatternsState().summary).toEqual(SUMMARY);
  });

  it("stores an error when loadResults fails", async () => {
    mocked.fetchResults.mockRejectedValue(new Error("network down"));
    await loadResults();
    expect(getChartPatternsState().error).toBe("network down");
    expect(getChartPatternsState().loading).toBe(false);
  });

  it("loadCatalog sets catalog, default universe, then loads data", async () => {
    mocked.fetchTimeframes.mockResolvedValue([
      { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
    ]);
    mocked.fetchUniverses.mockResolvedValue({ universes: [{ id: "nifty500", label: "Nifty 500", count: 500 }], default: "nifty500" });
    mocked.fetchPatternCatalog.mockResolvedValue({ families: [{ id: "reversal", label: "Reversal" }], patterns: [{ pattern_id: "falling_wedge", name: "Falling Wedge", family: "reversal", direction: "bullish", description: "" }] });

    await loadCatalog();
    const state = getChartPatternsState();
    expect(state.timeframes).toHaveLength(1);
    // The API list plus the client-side live pseudo-universe (count 0 here:
    // this mock has no `all_equity_tradeable` entry to borrow the count from).
    expect(state.universes).toEqual([
      { id: "nifty500", label: "Nifty 500", count: 500 },
      { id: "live", label: "Live Intraday", count: 0 },
    ]);
    expect(state.defaultUniverse).toBe("nifty500");
    expect(state.universe).toBe("nifty500");
    expect(state.families).toHaveLength(1);
    expect(state.patterns).toHaveLength(1);
    expect(mocked.fetchResults).toHaveBeenCalled();
    expect(mocked.fetchSummary).toHaveBeenCalled();
  });
});

describe("stale async responses", () => {
  it("ignores a loadResults response that resolves after a newer one", async () => {
    // Slow load hangs inside its stream; the fast load completes first via
    // its own stream. When the slow stream finally delivers, the stale
    // generation must not clobber the newer results.
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    mocked.streamResults
      .mockImplementationOnce(async (_query, handlers = {}) => {
        await slowGate;
        handlers.onItem?.({ id: 1, symbol: "STALE", pattern_id: "flag" } as never);
        handlers.onDone?.();
      })
      .mockImplementationOnce(async (_query, handlers = {}) => {
        handlers.onMeta?.({ total: 7, summary: SUMMARY, data_through: "2026-10-01" });
        handlers.onDone?.();
      });

    const slow = loadResults();
    const fast = loadResults({ q: "newer" }); // different query: not coalesced, aborts the slow stream
    await fast;
    await flush();
    expect(getChartPatternsState().total).toBe(7);

    releaseSlow();
    await slow;
    await flush();
    expect(getChartPatternsState().total).toBe(7);
    expect(getChartPatternsState().dataThrough).toBe("2026-10-01");
  });

  it("ignores a stale loadResults failure after a newer success", async () => {
    // Slow load hangs inside its stream; the fast load fails its stream and
    // succeeds via the fallback fetch. The slow stream's late failure must
    // not surface an error for the recovered view.
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    mocked.streamResults
      .mockImplementationOnce(async (_query, handlers = {}) => {
        await slowGate;
        handlers.onError?.(new Error("slow boom"));
      })
      .mockImplementationOnce(async (_query, handlers = {}) => {
        handlers.onError?.(new Error("fast stream down"));
      });
    mocked.fetchResults.mockResolvedValueOnce({
      items: [],
      total: 3,
      summary: SUMMARY,
      data_through: "2026-10-01",
    });

    const slow = loadResults();
    const fast = loadResults({ q: "newer" }); // different query: not coalesced, aborts the slow stream
    await fast;
    await flush();
    expect(getChartPatternsState().error).toBeNull();

    releaseSlow();
    await slow;
    await flush();
    expect(getChartPatternsState().error).toBeNull();
    expect(getChartPatternsState().total).toBe(3);
  });

  it("ignores a stale loadSummary response that resolves after a newer one", async () => {
    let resolveSlow!: (value: PatternSummary) => void;
    mocked.fetchSummary
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSlow = resolve; }))
      .mockImplementationOnce(() => Promise.resolve({ ...SUMMARY, scanned: 999 }));

    const slow = loadSummary();
    const fast = loadSummary({ q: "newer" }); // different query: not joined, supersedes the slow one
    await fast;
    await flush();
    expect(getChartPatternsState().summary?.scanned).toBe(999);

    resolveSlow({ ...SUMMARY, scanned: 1 });
    await slow;
    await flush();
    expect(getChartPatternsState().summary?.scanned).toBe(999);
  });
});

describe("concurrent error handling", () => {
  it("a background reload does not erase a recorded failure", async () => {
    mocked.fetchResults.mockRejectedValueOnce(new Error("results down"));
    await loadResults();
    expect(getChartPatternsState().error).toBe("results down");

    // A subsequent background loader succeeds: the earlier failure must stand
    // (previously `startLoading` wiped it unconditionally on every loader).
    await loadSummary();
    expect(getChartPatternsState().summary).toEqual(SUMMARY);
    expect(getChartPatternsState().error).toBe("results down");
  });

  it("an explicit action clears a previous error at its start", async () => {
    mocked.fetchResults.mockRejectedValueOnce(new Error("results down"));
    await loadResults();
    expect(getChartPatternsState().error).toBe("results down");

    mocked.fetchResults.mockResolvedValueOnce({ items: [], total: 0, summary: SUMMARY, data_through: null });
    mocked.fetchSummary.mockResolvedValueOnce(SUMMARY);
    resetFilters();
    await flush();
    expect(getChartPatternsState().error).toBeNull();
  });
});

describe("loadActiveJobs", () => {
  it("prefers the active job matching the current combo", async () => {
    setUniverse("nifty500");
    mocked.fetchActiveJobs.mockResolvedValue([
      makeJob({ job_id: "cpj_other", universe: "nifty50", timeframe: "1h" }),
      makeJob({ job_id: "cpj_mine", universe: "nifty500", timeframe: "1D" }),
    ]);

    await loadActiveJobs();
    expect(getChartPatternsState().job?.job_id).toBe("cpj_mine");
    expect(getChartPatternsState().scanning).toBe(true);
  });

  it("adopts a cross-combo job only as a fallback without flipping scanning", async () => {
    setUniverse("nifty500");
    mocked.fetchActiveJobs.mockResolvedValue([
      makeJob({ job_id: "cpj_other", universe: "nifty50", timeframe: "1h" }),
    ]);

    await loadActiveJobs();
    expect(getChartPatternsState().job?.job_id).toBe("cpj_other");
    expect(getChartPatternsState().scanning).toBe(false);
    expect(mocked.fetchJob).not.toHaveBeenCalled();
  });

  it("concurrent calls share one active-jobs fetch", async () => {
    let release!: () => void;
    mocked.fetchActiveJobs.mockImplementation(
      () => new Promise((resolve) => { release = () => resolve([]); }),
    );

    const first = loadActiveJobs();
    const second = loadActiveJobs();
    release();
    await Promise.all([first, second]);
    expect(mocked.fetchActiveJobs).toHaveBeenCalledTimes(1);
  });

  it("a response landing after a reset cannot resurrect the job", async () => {
    let release!: () => void;
    mocked.fetchActiveJobs.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve([makeJob({ job_id: "cpj_old", status: "running" })]);
        }),
    );

    const pending = loadActiveJobs();
    resetChartPatternsState();
    release();
    await pending;

    expect(getChartPatternsState().job).toBeNull();
    expect(getChartPatternsState().scanning).toBe(false);
  });
});

describe("auto-scan bookkeeping", () => {
  it("retries a combo whose enqueue failed (key added only on success)", async () => {
    setUniverse("nifty500");
    setFilter("min_avg_volume_10d", null);
    mocked.startScan.mockRejectedValueOnce(new Error("boom"));

    selectTimeframe("15m");
    await flush();
    expect(mocked.startScan).toHaveBeenCalledTimes(1);
    expect(getChartPatternsState().scanning).toBe(false);
    expect(getChartPatternsState().error).toBe("boom");

    setScanning(false);
    setJob(null);
    selectTimeframe("1D");
    await flush();
    setScanning(false);
    setJob(null);
    selectTimeframe("15m");
    await flush();
    // The failed 15m combo is retried instead of being marked done.
    expect(mocked.startScan).toHaveBeenCalledTimes(3);
  });

  it("does not auto-scan when a restrictive filter is active and results are empty", async () => {
    // The default-on 10d avg volume pre-filter is baseline, not user narrowing.
    expect(hasRestrictiveFilter(DEFAULT_PATTERN_FILTERS)).toBe(false);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, min_avg_volume_10d: 200 })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, min_avg_volume_10d: null })).toBe(false);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, q: "bank" })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, symbol: "IRCON" })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, symbols: ["IRCON"] })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, volume_confirmed: true })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, min_rr: 1.5 })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, pattern_id: ["falling_wedge"] })).toBe(true);
    // Ordering-only `sort` is not restrictive (with the default-on volume pre-filter cleared).
    expect(
      hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, sort: "newest", min_avg_volume_10d: null }),
    ).toBe(false);

    setUniverse("nifty500");
    mocked.fetchSummary.mockResolvedValue({
      ...SUMMARY,
      last_scan_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    });
    setFilter("q", "bank");
    await flush();
    mocked.startScan.mockClear();

    selectTimeframe("15m");
    await flush();
    expect(mocked.startScan).not.toHaveBeenCalled();
  });
});

describe("selectTimeframe / selectUniverse detail preservation", () => {
  it("re-selecting the active timeframe keeps the open symbol detail", async () => {
    mocked.fetchSymbolDetail.mockResolvedValue({ symbol: "IRCON" } as never);
    mocked.fetchSymbolChart.mockResolvedValue({ symbol: "IRCON", timeframe: "1D", candles: [], overlays: [] });

    await loadSymbolDetail("IRCON");
    expect(getChartPatternsState().detail).toEqual({ symbol: "IRCON" });

    mocked.fetchResults.mockClear();
    selectTimeframe("1D");
    expect(getChartPatternsState().detail).toEqual({ symbol: "IRCON" });
    expect(mocked.fetchResults).not.toHaveBeenCalled();
  });
});

describe("pollJob", () => {
  it("concurrent pollJob calls for the same job share one job stream", async () => {
    setUniverse("nifty500");
    setScanning(true);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mocked.streamJobStatus.mockImplementation(async (_id, handlers = {}) => {
      await gate;
      handlers.onStatus?.({ job_id: "cpj_1", status: "completed", done: 1, total: 1 });
    });

    const first = pollJob("cpj_1");
    const second = pollJob("cpj_1");
    release();
    await Promise.all([first, second]);
    expect(mocked.streamJobStatus).toHaveBeenCalledTimes(1);
  });

  it("a reused completion (stream) skips the reload — hits are unchanged", async () => {
    setUniverse("nifty500");
    setScanning(true);
    mocked.streamJobStatus.mockImplementation(async (_id, handlers = {}) => {
      handlers.onStatus?.({
        job_id: "cpj_1", status: "completed", done: 1, total: 1,
        reused: true, reused_from: "cpj_0",
      });
    });

    await pollJob("cpj_1");
    expect(getChartPatternsState().scanning).toBe(false);
    expect(getChartPatternsState().job?.reused).toBe(true);
    expect(mocked.fetchResults).not.toHaveBeenCalled();
    expect(mocked.fetchSummary).not.toHaveBeenCalled();
  });

  it("a reused completion (poll) skips the reload — hits are unchanged", async () => {
    mocked.fetchJob.mockResolvedValue(makeJob({ status: "completed", reused: true }));
    setUniverse("nifty500");
    setScanning(true);

    await pollJob("cpj_1");
    expect(getChartPatternsState().scanning).toBe(false);
    expect(mocked.fetchResults).not.toHaveBeenCalled();
    expect(mocked.fetchSummary).not.toHaveBeenCalled();
  });

  it("transitions through running → completed and stops, then refreshes results", async () => {
    mocked.fetchJob.mockResolvedValueOnce(makeJob({ status: "running", queue_position: 1 })).mockResolvedValueOnce(makeJob({ status: "completed", queue_position: null }));
    setUniverse("nifty500");
    setScanning(true);

    await pollJob("cpj_1");
    expect(getChartPatternsState().job?.status).toBe("running");
    expect(getChartPatternsState().scanning).toBe(true);

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

    expect(mocked.fetchJob).toHaveBeenCalledTimes(2);
    expect(getChartPatternsState().job?.status).toBe("completed");
    expect(getChartPatternsState().scanning).toBe(false);
    expect(mocked.fetchResults).toHaveBeenCalled();
    expect(mocked.fetchSummary).toHaveBeenCalled();
  });

  it("skips the reload when the combo changed while the job ran", async () => {
    mocked.fetchJob.mockResolvedValue(makeJob({ status: "completed", universe: "nifty500", timeframe: "1D" }));
    setUniverse("nifty500");
    setScanning(true);
    // The user switched combos mid-scan: the payload belongs to the old view.
    setUniverse("nifty50");

    await pollJob("cpj_1");
    expect(getChartPatternsState().job?.status).toBe("completed");
    expect(getChartPatternsState().scanning).toBe(false);
    expect(mocked.fetchResults).not.toHaveBeenCalled();
    expect(mocked.fetchSummary).not.toHaveBeenCalled();
  });

  it("stops and surfaces the error when a job fails", async () => {
    mocked.fetchJob.mockResolvedValue(makeJob({ status: "failed", error: "detector crashed" }));
    setScanning(true);

    await pollJob("cpj_1");
    expect(getChartPatternsState().scanning).toBe(false);
    expect(getChartPatternsState().error).toBe("detector crashed");
    expect(mocked.fetchResults).not.toHaveBeenCalled();
  });

  it("stops polling when fetchJob rejects", async () => {
    mocked.fetchJob.mockRejectedValue(new Error("connection lost"));
    setScanning(true);

    await pollJob("cpj_1");
    expect(getChartPatternsState().scanning).toBe(false);
    expect(getChartPatternsState().error).toBe("connection lost");
  });

  it("a late frame from a superseded job does not patch state or flip scanning", async () => {
    setUniverse("nifty500");
    setScanning(true);
    setJob(makeJob({ job_id: "cpj_A", status: "running" }));

    type Handlers = import("../api/chartPatterns").JobStreamHandlers;
    const streams = new Map<string, { handlers: Handlers; release: () => void }>();
    mocked.streamJobStatus.mockImplementation(async (id: unknown, handlers: Handlers = {}) => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      streams.set(String(id), { handlers, release });
      await gate;
    });

    const pollA = pollJob("cpj_A");
    void pollA;
    // A streams a running frame, then job B supersedes it (as a fresh scan
    // would: state job/scanning repointed at B, pollJob(B) called).
    streams.get("cpj_A")?.handlers.onStatus?.({ job_id: "cpj_A", status: "running", done: 5, total: 10 });
    await flush();
    expect(getChartPatternsState().job?.job_id).toBe("cpj_A");

    setJob(makeJob({ job_id: "cpj_B", status: "running", done: 0 }));
    setScanning(true);
    const pollB = pollJob("cpj_B");
    void pollB;
    streams.get("cpj_B")?.handlers.onStatus?.({ job_id: "cpj_B", status: "running", done: 1, total: 10 });
    await flush();
    expect(getChartPatternsState().job?.job_id).toBe("cpj_B");
    expect(getChartPatternsState().scanning).toBe(true);

    // A's late terminal frame arrives after supersede: it must be ignored.
    streams.get("cpj_A")?.handlers.onStatus?.({ job_id: "cpj_A", status: "completed", done: 10, total: 10 });
    streams.get("cpj_A")?.release();
    await flush();

    const state = getChartPatternsState();
    expect(state.job?.job_id).toBe("cpj_B");
    expect(state.job?.status).toBe("running");
    expect(state.scanning).toBe(true);
    expect(mocked.fetchResults).not.toHaveBeenCalled();
    expect(mocked.fetchSummary).not.toHaveBeenCalled();

    streams.get("cpj_B")?.release();
  });
});

describe("poll backoff", () => {
  it("keeps 2s ticks for a short job", async () => {
    mocked.fetchJob
      .mockResolvedValueOnce(makeJob({ status: "running", done: 1 }))
      .mockResolvedValueOnce(makeJob({ status: "running", done: 2 }))
      .mockResolvedValueOnce(makeJob({ status: "completed", done: 3 }));
    setScanning(true);

    await pollJob("cpj_1");
    expect(getChartPatternsState().job?.done).toBe(1);

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(getChartPatternsState().job?.done).toBe(2);

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(getChartPatternsState().job?.done).toBe(3);
    expect(getChartPatternsState().scanning).toBe(false);
  });

  it("backs off for a long job: far fewer ticks over 60s than the 2s cadence", async () => {
    mocked.fetchJob.mockResolvedValue(makeJob({ status: "running" }));
    setScanning(true);
    await pollJob("cpj_1");

    await vi.advanceTimersByTimeAsync(60_000);

    const ticks = mocked.fetchJob.mock.calls.length;
    // The old fixed 2s interval fires 31 times over 60s (initial + 30). With
    // backoff the first ticks stay fast, then 5s, then the 10s cap.
    expect(ticks).toBeLessThanOrEqual(10);
    expect(ticks).toBeGreaterThanOrEqual(5);
    expect(getChartPatternsState().scanning).toBe(true);
  });

  it("stops polling as soon as a job reaches a terminal status", async () => {
    mocked.fetchJob
      .mockResolvedValueOnce(makeJob({ status: "running" }))
      .mockResolvedValueOnce(makeJob({ status: "cancelled" }));
    setScanning(true);
    await pollJob("cpj_1");

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(getChartPatternsState().scanning).toBe(false);
    const calls = mocked.fetchJob.mock.calls.length;

    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocked.fetchJob.mock.calls.length).toBe(calls);
  });

  it("resets the backoff when a different job starts", async () => {
    mocked.fetchJob.mockResolvedValue(makeJob({ status: "running" }));
    setScanning(true);
    await pollJob("cpj_A");
    // Long enough that A has left the fast ticks behind.
    await vi.advanceTimersByTimeAsync(20_000);

    void pollJob("cpj_B");
    await flush();
    expect(mocked.fetchJob).toHaveBeenLastCalledWith("cpj_B");

    const calls = mocked.fetchJob.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(mocked.fetchJob.mock.calls.length).toBe(calls + 1);
    expect(mocked.fetchJob).toHaveBeenLastCalledWith("cpj_B");
  });

  it("does not stack ticks while a status request is slow", async () => {
    let release!: (job: JobDTO) => void;
    mocked.fetchJob
      .mockResolvedValueOnce(makeJob({ status: "running" }))
      .mockImplementationOnce(
        () => new Promise<JobDTO>((resolve) => { release = resolve; }),
      );
    setScanning(true);
    void pollJob("cpj_1");
    await flush();
    expect(mocked.fetchJob).toHaveBeenCalledTimes(1);

    // The next tick is slow: two more intervals pass without stacking a
    // second request on top of it.
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2);
    expect(mocked.fetchJob).toHaveBeenCalledTimes(2);

    release(makeJob({ status: "running" }));
    await flush();
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(mocked.fetchJob).toHaveBeenCalledTimes(3);
  });
});

describe("triggerScan", () => {
  it("concurrent scans for the same combo share one POST /scan", async () => {
    setUniverse("nifty500");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mocked.startScan.mockImplementation(async () => {
      await gate;
      return { job_id: "cpj_join", status: "queued", queue_position: null, queue_size: 1 };
    });

    const first = triggerScan(false, { universe: "nifty500", timeframe: "1D" });
    const second = triggerScan(false, { universe: "nifty500", timeframe: "1D" });
    release();
    await Promise.all([first, second]);
    expect(mocked.startScan).toHaveBeenCalledTimes(1);
  });

  it("only the newest of two racing scans applies its job", async () => {
    setUniverse("nifty500");
    const gates: Array<() => void> = [];
    let seq = 0;
    mocked.startScan.mockImplementation(() => {
      seq += 1;
      const id = seq;
      return new Promise((resolve) => {
        gates.push(() =>
          resolve({ job_id: `cpj_${id}`, status: "queued", queue_position: null, queue_size: 1 }),
        );
      });
    });

    const first = triggerScan(false, { universe: "nifty500", timeframe: "1D" });
    const second = triggerScan(true, { universe: "nifty500", timeframe: "1D" });
    // The older POST settles last: it must not overwrite the newer job.
    gates[1]();
    await second;
    gates[0]();
    await first;

    expect(getChartPatternsState().job?.job_id).toBe("cpj_2");
  });

  it("concurrent scans differing only in force do not join (two POSTs)", async () => {
    setUniverse("nifty500");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let seq = 0;
    mocked.startScan.mockImplementation(async () => {
      await gate;
      seq += 1;
      return { job_id: `cpj_force_${seq}`, status: "queued", queue_position: null, queue_size: 1 };
    });

    const first = triggerScan(false, { universe: "nifty500", timeframe: "1D" });
    const second = triggerScan(true, { universe: "nifty500", timeframe: "1D" });
    release();
    await Promise.all([first, second]);

    expect(mocked.startScan).toHaveBeenCalledTimes(2);
    expect(mocked.startScan.mock.calls[0][0]).toMatchObject({ force: false });
    expect(mocked.startScan.mock.calls[1][0]).toMatchObject({ force: true });
  });

  it("concurrent custom-scope scans differing only in symbol order join (one POST, sorted key)", async () => {
    selectSymbols(["SBIN", "TCS"]);
    await flush();
    mocked.startScan.mockClear();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mocked.startScan.mockImplementation(async () => {
      await gate;
      return { job_id: "cpj_syms", status: "queued", queue_position: null, queue_size: 1 };
    });

    const first = triggerScan(true, { universe: CUSTOM_UNIVERSE, timeframe: "1D" });
    // Same custom scope, symbols reordered: setFilters patches filters only
    // (no reload/scan side effects), so the second call must join the first.
    setFilters({ ...getChartPatternsState().filters, symbols: ["TCS", "SBIN"] });
    const second = triggerScan(true, { universe: CUSTOM_UNIVERSE, timeframe: "1D" });
    release();
    await Promise.all([first, second]);

    expect(mocked.startScan).toHaveBeenCalledTimes(1);
    expect(mocked.startScan.mock.calls[0][0]).toMatchObject({ symbols: ["SBIN", "TCS"] });
  });

  it("starts a job and begins scanning", async () => {
    mocked.startScan.mockResolvedValue({ job_id: "cpj_9", status: "queued", queue_position: 2, queue_size: 8 });
    // Keep polling pending so no interval work runs during the assertion.
    mocked.fetchJob.mockImplementation(() => new Promise(() => {}));

    await triggerScan();
    const state = getChartPatternsState();
    expect(state.job?.job_id).toBe("cpj_9");
    expect(state.scanning).toBe(true);
  });

  it("scans the explicitly requested combo, not current state", async () => {
    setUniverse("nifty500");
    mocked.startScan.mockResolvedValue({ job_id: "cpj_x", status: "queued", queue_position: 0, queue_size: 1 });
    mocked.fetchJob.mockImplementation(() => new Promise(() => {}));

    await triggerScan(false, { universe: "nifty50", timeframe: "15m" });
    expect(mocked.startScan).toHaveBeenCalledWith({
      universe: "nifty50",
      timeframe: "15m",
      force: false,
      min_avg_volume_10d: 150,
    });
    const state = getChartPatternsState();
    expect(state.job?.universe).toBe("nifty50");
    expect(state.job?.timeframe).toBe("15m");
    // Current selection is untouched by the pinned request.
    expect(state.universe).toBe("nifty500");
  });

  it("maps a full queue (429) to an error without scanning", async () => {
    mocked.startScan.mockRejectedValue(new QueueFullError("queue full", 8, 8));

    await triggerScan();
    const state = getChartPatternsState();
    expect(state.scanning).toBe(false);
    expect(state.error).toBe("queue full");
  });
});

describe("forceRefresh", () => {
  it("triggers a scan with refresh:true + force:true for the current scope", async () => {
    setUniverse("nifty500");
    await flush();
    mocked.startScan.mockClear();
    mocked.fetchJob.mockImplementation(() => new Promise(() => {}));

    forceRefresh();
    await flush();

    expect(mocked.startScan).toHaveBeenCalledTimes(1);
    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.objectContaining({
        universe: "nifty500",
        timeframe: "1D",
        refresh: true,
        force: true,
      }),
    );
    expect(getChartPatternsState().scanning).toBe(true);
  });

  it("passes refresh through triggerScan for a custom symbol scope", async () => {
    selectSymbols(["SBIN", "TCS"]);
    await flush();
    mocked.startScan.mockClear();

    await triggerScan(true, { refresh: true });

    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.objectContaining({
        universe: "custom",
        symbols: ["SBIN", "TCS"],
        refresh: true,
        force: true,
      }),
    );
  });
});

describe("loadSymbolDetail", () => {
  it("loads detail + chart for the selected symbol", async () => {
    mocked.fetchSymbolDetail.mockResolvedValue({ symbol: "IRCON" } as never);
    mocked.fetchSymbolChart.mockResolvedValue({ symbol: "IRCON", timeframe: "1D", candles: [], overlays: [] });

    await loadSymbolDetail("IRCON");
    const state = getChartPatternsState();
    expect(state.selectedSymbol).toBe("IRCON");
    expect(state.detail).toEqual({ symbol: "IRCON" });
    expect(state.detailChart?.symbol).toBe("IRCON");
  });

  it("passes the store lookbackBars through to fetchSymbolChart", async () => {
    mocked.fetchSymbolDetail.mockResolvedValue({ symbol: "IRCON" } as never);
    mocked.fetchSymbolChart.mockResolvedValue({ symbol: "IRCON", timeframe: "1D", candles: [], overlays: [] });

    setLookbackBars(250);
    await flush();
    mocked.fetchSymbolChart.mockClear();
    await loadSymbolDetail("IRCON");
    expect(mocked.fetchSymbolChart).toHaveBeenCalledWith(
      "IRCON",
      "1D",
      { lookbackBars: 250 },
    );
  });

  it("omits lookbackBars when the store is Auto (null)", async () => {
    mocked.fetchSymbolDetail.mockResolvedValue({ symbol: "IRCON" } as never);
    mocked.fetchSymbolChart.mockResolvedValue({ symbol: "IRCON", timeframe: "1D", candles: [], overlays: [] });

    expect(getChartPatternsState().lookbackBars).toBeNull();
    await loadSymbolDetail("IRCON");
    expect(mocked.fetchSymbolChart).toHaveBeenCalledWith("IRCON", "1D", {});
  });

});

describe("lookbackBars", () => {
  it("defaults to null (Auto) and sends no lookback_bars", async () => {
    expect(getChartPatternsState().lookbackBars).toBeNull();
    setUniverse("nifty500");
    mocked.startScan.mockClear();
    await triggerScan(true);
    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.not.objectContaining({ lookback_bars: expect.anything() }),
    );
  });

  it("setLookbackBars(250) sets state and startScan receives lookback_bars: 250", async () => {
    setUniverse("nifty500");
    mocked.startScan.mockClear();
    setLookbackBars(250);
    expect(getChartPatternsState().lookbackBars).toBe(250);
    await flush();
    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.objectContaining({ lookback_bars: 250, force: true }),
    );
  });
});

describe("lookbackBars in results query", () => {
  it("fetchResults is called with lookback_bars when set", async () => {
    setUniverse("nifty500");
    setLookbackBars(250);
    await flush();
    mocked.fetchResults.mockClear();
    await loadResults();
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ lookback_bars: 250 }),
    );
  });

  it("fetchResults omits lookback_bars when Auto (null)", async () => {
    setUniverse("nifty500");
    expect(getChartPatternsState().lookbackBars).toBeNull();
    await loadResults();
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.not.objectContaining({ lookback_bars: expect.anything() }),
    );
  });
});

describe("custom scope edge cases", () => {
  it("selectSymbols([]) keeps the current universe instead of switching to custom", async () => {
    setUniverse("nifty500");
    mocked.fetchResults.mockClear();
    selectSymbols([]);
    await flush();
    const state = getChartPatternsState();
    expect(state.universe).toBe("nifty500");
    expect(state.filters.symbols).toEqual([]);
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ universe: "nifty500" }),
    );
  });

  it("selectUniverse(custom) preserves symbols and queries universe:null + symbols", async () => {
    selectSymbols(["BSE"]);
    await flush();
    mocked.fetchResults.mockClear();
    mocked.fetchSummary.mockClear();
    selectUniverse(CUSTOM_UNIVERSE);
    await flush();
    const state = getChartPatternsState();
    expect(state.universe).toBe(CUSTOM_UNIVERSE);
    expect(state.filters.symbols).toEqual(["BSE"]);
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ universe: null, symbols: ["BSE"] }),
    );
    expect(mocked.fetchSummary).toHaveBeenCalledWith(
      expect.objectContaining({ universe: null, symbols: ["BSE"] }),
    );
  });

  it("direct loaders no-op on an empty custom scope without touching the server", async () => {
    setUniverse(CUSTOM_UNIVERSE);
    await loadResults();
    await loadSummary();
    expect(mocked.fetchResults).not.toHaveBeenCalled();
    expect(mocked.fetchSummary).not.toHaveBeenCalled();
    expect(getChartPatternsState().results).toEqual([]);
    expect(getChartPatternsState().total).toBe(0);
    expect(getChartPatternsState().summary).toBeNull();
  });
});

describe("setLookbackBars lifecycle", () => {
  it("is a no-op when the value is unchanged (no reload, no forced scan)", async () => {
    expect(getChartPatternsState().lookbackBars).toBeNull();
    setLookbackBars(null);
    await flush();
    expect(mocked.fetchResults).not.toHaveBeenCalled();
    expect(mocked.fetchSummary).not.toHaveBeenCalled();
    expect(mocked.startScan).not.toHaveBeenCalled();
  });

  it("forwards lookback_bars to the summary query and clears a prior error", async () => {
    setUniverse("nifty500");
    await flush();
    mocked.fetchResults.mockClear();
    mocked.fetchSummary.mockClear();
    mocked.startScan.mockClear();
    mocked.fetchResults.mockRejectedValueOnce(new Error("results down"));
    await loadResults();
    expect(getChartPatternsState().error).toBe("results down");

    mocked.fetchResults.mockResolvedValueOnce({ items: [], total: 0, summary: SUMMARY, data_through: null });
    setLookbackBars(250);
    await flush();
    expect(getChartPatternsState().error).toBeNull();
    expect(mocked.fetchSummary).toHaveBeenCalledWith(
      expect.objectContaining({ lookback_bars: 250 }),
    );
    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.objectContaining({ lookback_bars: 250, force: true }),
    );
  });

  it("resetting to Auto (null) omits lookback_bars from the next scan", async () => {
    setUniverse("nifty500");
    setLookbackBars(250);
    await flush();
    setLookbackBars(null);
    expect(getChartPatternsState().lookbackBars).toBeNull();
    await flush();
    mocked.startScan.mockClear();
    await triggerScan(true);
    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.not.objectContaining({ lookback_bars: expect.anything() }),
    );
  });
});

describe("lookback per-timeframe caps", () => {
  it("clamps the lookback when switching the primary to 1M (single reload, clamped value on the wire)", async () => {
    setUniverse("nifty500");
    setLookbackBars(1000);
    await flush();
    expect(getChartPatternsState().lookbackBars).toBe(1000);
    mocked.fetchResults.mockClear();
    mocked.fetchSummary.mockClear();
    selectTimeframe("1M");
    expect(getChartPatternsState().timeframe).toBe("1M");
    expect(getChartPatternsState().lookbackBars).toBe(120);
    await flush();
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ timeframe: "1M", lookback_bars: 120 }),
    );
    expect(mocked.fetchSummary).toHaveBeenCalledWith(
      expect.objectContaining({ timeframe: "1M", lookback_bars: 120 }),
    );
  });

  it("setLookbackBars clamps an over-cap value for the active timeframe (1W → 500)", async () => {
    setUniverse("nifty500");
    selectTimeframe("1W");
    await flush();
    setLookbackBars(1000);
    expect(getChartPatternsState().lookbackBars).toBe(500);
    await flush();
    expect(mocked.startScan).toHaveBeenCalledWith(
      expect.objectContaining({ timeframe: "1W", lookback_bars: 500 }),
    );
  });

  it("setTimeframe clamps an over-cap lookback in the same patch", async () => {
    setLookbackBars(1000);
    await flush();
    setTimeframe("1M");
    expect(getChartPatternsState().lookbackBars).toBe(120);
  });

  it("leaves a within-cap lookback untouched on timeframe switch", async () => {
    setUniverse("nifty500");
    setLookbackBars(120);
    await flush();
    selectTimeframe("1M");
    expect(getChartPatternsState().lookbackBars).toBe(120);
  });
});

describe("hasRestrictiveFilter exhaustive", () => {
  it("flags every narrowing key and ignores ordering/default state", () => {
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, family: ["reversal"] })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, direction: ["bullish"] })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, status: ["confirmed"] })).toBe(true);
    expect(
      hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, display_statuses: ["armed"] }),
    ).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, quality: "a" })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, formed_within_bars: 10 })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, volume_confirmed: false })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, min_base_days: 30 })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, max_range_pct: 20 })).toBe(true);
    // Empty symbol string is not restrictive (with the default-on volume
    // pre-filter cleared).
    expect(
      hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, symbol: "", min_avg_volume_10d: null }),
    ).toBe(false);
    expect(
      hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, symbol: null, min_avg_volume_10d: null }),
    ).toBe(false);
    // The default-on 10d avg volume pre-filter is baseline, not narrowing;
    // a non-default floor is restrictive.
    expect(hasRestrictiveFilter(DEFAULT_PATTERN_FILTERS)).toBe(false);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, min_avg_volume_10d: 200 })).toBe(true);
    expect(hasRestrictiveFilter({ ...DEFAULT_PATTERN_FILTERS, min_avg_volume_10d: null })).toBe(false);
  });
});

describe("scan lifecycle extras", () => {
  it("triggerScan for a preset universe sends symbols:undefined with lookback", async () => {
    setUniverse("nifty500");
    setFilter("symbols", ["X"]);
    setLookbackBars(250);
    await flush();
    mocked.startScan.mockClear();
    await triggerScan(true);
    expect(mocked.startScan).toHaveBeenCalledTimes(1);
    const req = mocked.startScan.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(req["symbols"]).toBeUndefined();
    expect(req["lookback_bars"]).toBe(250);
    expect(req["force"]).toBe(true);
  });

  it("pollJob on a cancelled job stops without error and without reload", async () => {
    mocked.fetchJob.mockResolvedValue(makeJob({ status: "cancelled" }));
    setScanning(true);
    await pollJob("cpj_1");
    expect(getChartPatternsState().job?.status).toBe("cancelled");
    expect(getChartPatternsState().scanning).toBe(false);
    expect(getChartPatternsState().error).toBeNull();
    expect(mocked.fetchResults).not.toHaveBeenCalled();
    expect(mocked.fetchSummary).not.toHaveBeenCalled();
  });

  it("pollJob on a queued job keeps scanning and keeps polling", async () => {
    mocked.fetchJob.mockResolvedValue(makeJob({ status: "queued", queue_position: 3 }));
    setScanning(true);
    await pollJob("cpj_1");
    expect(getChartPatternsState().job?.status).toBe("queued");
    expect(getChartPatternsState().scanning).toBe(true);
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(mocked.fetchJob).toHaveBeenCalledTimes(2);
  });
});

describe("loading + error generations", () => {
  it("loadResults sets loading while in flight and clears it after", async () => {
    const pending = loadResults();
    expect(getChartPatternsState().loading).toBe(true);
    await pending;
    expect(getChartPatternsState().loading).toBe(false);
  });

  it("stores an error when loadSummary fails", async () => {
    mocked.fetchSummary.mockRejectedValue(new Error("summary down"));
    await loadSummary();
    expect(getChartPatternsState().error).toBe("summary down");
    expect(getChartPatternsState().loading).toBe(false);
  });

  it("ignores a stale loadSummary failure after a newer success", async () => {
    let rejectSlow!: (reason: unknown) => void;
    mocked.fetchSummary
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSlow = reject; }))
      .mockImplementationOnce(() => Promise.resolve({ ...SUMMARY, scanned: 5 }));
    const slow = loadSummary();
    const fast = loadSummary({ q: "newer" }); // different query: not joined, supersedes the slow one
    await fast;
    await flush();
    expect(getChartPatternsState().error).toBeNull();
    rejectSlow(new Error("slow summary boom"));
    await slow;
    await flush();
    expect(getChartPatternsState().error).toBeNull();
    expect(getChartPatternsState().summary?.scanned).toBe(5);
  });
});

describe("resetChartPatternsState", () => {
  it("restores the full initial state", async () => {
    setUniverse("nifty500");
    setTimeframe("15m");
    setFilter("q", "bank");
    setLookbackBars(250);
    setScanning(true);
    setJob(makeJob({ job_id: "cpj_dirty" }));
    await flush();
    resetChartPatternsState();
    const state = getChartPatternsState();
    expect(state.universe).toBe("");
    expect(state.timeframe).toBe("1D");
    expect(state.lookbackBars).toBeNull();
    expect(state.filters).toEqual(DEFAULT_PATTERN_FILTERS);
    expect(state.job).toBeNull();
    expect(state.scanning).toBe(false);
    expect(state.results).toEqual([]);
    expect(state.total).toBe(0);
    expect(state.summary).toBeNull();
    expect(state.error).toBeNull();
    expect(state.loading).toBe(false);
    expect(state.selectedSymbol).toBeNull();
    expect(state.detail).toBeNull();
  });
});

describe("loadSymbolDetail extras", () => {
  it("scopes detail + chart to the active universe when one is set", async () => {
    mocked.fetchSymbolDetail.mockResolvedValue({ symbol: "ASIANPAINT" } as never);
    mocked.fetchSymbolChart.mockResolvedValue({ symbol: "ASIANPAINT", timeframe: "1D", candles: [], overlays: [] });
    setUniverse("nifty50");
    await loadSymbolDetail("ASIANPAINT");
    expect(mocked.fetchSymbolDetail).toHaveBeenCalledWith("ASIANPAINT", "1D", { universe: "nifty50" });
    expect(mocked.fetchSymbolChart).toHaveBeenCalledWith("ASIANPAINT", "1D", { universe: "nifty50" });
  });

  it("forwards an explicit timeframe to detail + chart", async () => {
    mocked.fetchSymbolDetail.mockResolvedValue({ symbol: "IRCON" } as never);
    mocked.fetchSymbolChart.mockResolvedValue({ symbol: "IRCON", timeframe: "15m", candles: [], overlays: [] });
    await loadSymbolDetail("IRCON", "15m");
    // No active universe in this case: detail stays unscoped (undefined opts).
    expect(mocked.fetchSymbolDetail).toHaveBeenCalledWith("IRCON", "15m", undefined);
    expect(mocked.fetchSymbolChart).toHaveBeenCalledWith("IRCON", "15m", {});
  });

  it("stores an error when the detail request fails", async () => {
    mocked.fetchSymbolDetail.mockRejectedValue(new Error("detail down"));
    mocked.fetchSymbolChart.mockResolvedValue({ symbol: "IRCON", timeframe: "1D", candles: [], overlays: [] });
    await loadSymbolDetail("IRCON");
    expect(getChartPatternsState().error).toBe("detail down");
    expect(getChartPatternsState().loading).toBe(false);
  });

  it("forwards an explicit lookback to the chart request", async () => {
    mocked.fetchSymbolDetail.mockResolvedValue({ symbol: "IRCON" } as never);
    mocked.fetchSymbolChart.mockResolvedValue({ symbol: "IRCON", timeframe: "1D", candles: [], overlays: [] });
    setLookbackBars(250);
    await flush();
    mocked.fetchSymbolChart.mockClear();
    await loadSymbolDetail("IRCON");
    expect(mocked.fetchSymbolChart).toHaveBeenCalledWith(
      "IRCON",
      "1D",
      { lookbackBars: 250 },
    );
  });

  it("a stale detail failure cannot overwrite a newer selection", async () => {
    let rejectA!: (error: Error) => void;
    mocked.fetchSymbolDetail
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectA = reject; }))
      .mockResolvedValueOnce({ symbol: "B" } as never);
    mocked.fetchSymbolChart.mockResolvedValue({ symbol: "B", timeframe: "1D", candles: [], overlays: [] });

    const a = loadSymbolDetail("A");
    const b = loadSymbolDetail("B");
    await b;
    rejectA(new Error("A failed"));
    await a;

    expect(getChartPatternsState().selectedSymbol).toBe("B");
    expect(getChartPatternsState().error).toBeNull();
  });
});

describe("query coalescing and same-query reload", () => {
  it("a duplicate call for the same query does not start a second stream", async () => {
    mocked.fetchResults.mockResolvedValue({
      items: [],
      total: 0,
      summary: SUMMARY,
      data_through: "2026-09-30",
    });
    // The default `streamResults` mock fails immediately, so the load lands in
    // the `fetchResults` fallback. Both calls share one query signature.
    const first = loadResults();
    const second = loadResults(); // same query, no await between
    await first;
    await second;
    await flush();
    expect(getChartPatternsState().streaming).toBe(false);
    expect(mocked.streamResults).toHaveBeenCalledTimes(1);
    expect(mocked.fetchResults).toHaveBeenCalledTimes(1);
  });

  it("a duplicate loadResults call joins the in-flight stream instead of resolving early", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mocked.streamResults.mockImplementation(async (_query, handlers = {}) => {
      await gate;
      handlers.onMeta?.({ total: 1, summary: SUMMARY, data_through: "2026-09-30" });
      handlers.onItem?.({ id: 1, symbol: "IRCON", pattern_id: "flag" } as never);
      handlers.onDone?.();
    });

    const first = loadResults();
    let secondSettled = false;
    const second = loadResults().then(() => { secondSettled = true; });
    await flush();
    expect(secondSettled).toBe(false); // joined call waits for the shared load

    release();
    await first;
    await second;
    expect(mocked.streamResults).toHaveBeenCalledTimes(1);
  });

  it("concurrent loadSummary calls for the same query share one fetch; a later call refetches", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mocked.fetchSummary.mockImplementation(async () => {
      await gate;
      return SUMMARY;
    });

    const first = loadSummary();
    const second = loadSummary();
    release();
    await Promise.all([first, second]);
    expect(mocked.fetchSummary).toHaveBeenCalledTimes(1);

    // The join is in-flight only (no TTL): after settle the same query refetches.
    await loadSummary();
    expect(mocked.fetchSummary).toHaveBeenCalledTimes(2);
  });

  it("concurrent loadSummary calls for different queries are not joined", async () => {
    const first = loadSummary();
    const second = loadSummary({ q: "newer" });
    await Promise.all([first, second]);
    expect(mocked.fetchSummary).toHaveBeenCalledTimes(2);
  });

  it("a same-query reload keeps existing results until new items arrive", async () => {
    let releaseFirst!: () => void;
    mocked.streamResults.mockImplementation(async (_query, handlers = {}) => {
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      handlers.onMeta?.({ total: 2, summary: SUMMARY, data_through: "2026-09-30" });
      handlers.onItem?.({ id: 1, symbol: "IRCON", pattern_id: "falling_wedge", confidence: 90 } as never);
      handlers.onItem?.({ id: 2, symbol: "TCS", pattern_id: "flag", confidence: 80 } as never);
      handlers.onDone?.();
    });

    const first = loadResults();
    releaseFirst();
    await first;
    await flush();
    expect(getChartPatternsState().results.map((r) => r.symbol)).toEqual(["IRCON", "TCS"]);

    let releaseSecond!: () => void;
    mocked.streamResults.mockImplementation(async (_query, handlers = {}) => {
      await new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      handlers.onItem?.({ id: 3, symbol: "RELIANCE", pattern_id: "flag", confidence: 99 } as never);
      handlers.onDone?.();
    });

    // Same query signature: no `results: []` blanking — the current results
    // stay on screen until the first new item arrives.
    const second = loadResults();
    expect(getChartPatternsState().results.map((r) => r.symbol)).toEqual(["IRCON", "TCS"]);
    expect(getChartPatternsState().streaming).toBe(true);

    releaseSecond();
    await second;
    await flush();
    expect(getChartPatternsState().results).toEqual([expect.objectContaining({ symbol: "RELIANCE" })]);
    expect(mocked.streamResults).toHaveBeenCalledTimes(2);
    expect(mocked.fetchResults).not.toHaveBeenCalled();
  });

  it("selecting a different symbol scope keeps painted results until the new load lands", async () => {
    mocked.fetchSummary.mockResolvedValue({
      ...SUMMARY,
      last_scan_at: new Date().toISOString(),
    });
    mocked.fetchResults
      .mockResolvedValueOnce({
        items: [{ id: 1, symbol: "IRCON", pattern_id: "falling_wedge" } as never],
        total: 1,
        summary: SUMMARY,
        data_through: "2026-09-30",
      })
      .mockImplementationOnce(() => new Promise(() => {}));

    await loadResults();
    expect(getChartPatternsState().results.map((r) => r.symbol)).toEqual(["IRCON"]);

    selectSymbols(["TCS"]);
    // The painted grid must stay mounted (no full-results skeleton) while the
    // new symbol scope loads; the refresh badge owns the pending signal.
    expect(getChartPatternsState().results.map((r) => r.symbol)).toEqual(["IRCON"]);
    expect(getChartPatternsState().streaming).toBe(true);
    expect(getChartPatternsState().loading).toBe(true);
  });

  it("re-selecting the same symbol scope does not blank painted results", async () => {
    mocked.fetchSummary.mockResolvedValue({
      ...SUMMARY,
      last_scan_at: new Date().toISOString(),
    });
    mocked.fetchResults.mockResolvedValue({
      items: [{ id: 1, symbol: "TCS", pattern_id: "flag" } as never],
      total: 1,
      summary: SUMMARY,
      data_through: "2026-09-30",
    });

    selectSymbols(["TCS"]);
    await flush();
    expect(getChartPatternsState().results.map((r) => r.symbol)).toEqual(["TCS"]);

    mocked.fetchResults.mockImplementationOnce(() => new Promise(() => {}));
    selectSymbols(["TCS"]);
    expect(getChartPatternsState().results.map((r) => r.symbol)).toEqual(["TCS"]);
  });

  it("a different query keeps results mounted until the new load lands", async () => {
    // Prime load returns one hit; the reload's fallback fetch returns none.
    mocked.fetchResults
      .mockResolvedValueOnce({
        items: [{ id: 1, symbol: "IRCON", pattern_id: "falling_wedge" } as never],
        total: 1,
        summary: SUMMARY,
        data_through: "2026-09-30",
      })
      .mockResolvedValue({ items: [], total: 0, summary: SUMMARY, data_through: "2026-09-30" });
    // Restore the pinned "stream unavailable" behaviour for this test.
    mocked.streamResults.mockImplementation(async (_query, handlers = {}) => {
      handlers.onError?.(new Error("stream unavailable"));
    });

    await loadResults();
    expect(getChartPatternsState().results).toHaveLength(1);

    // A genuinely different query keeps the painted grid mounted while it
    // loads; only the resolved payload replaces the rows.
    setFilters({ ...DEFAULT_PATTERN_FILTERS, q: "bank" });
    const reloading = loadResults();
    expect(getChartPatternsState().results).toHaveLength(1);
    expect(getChartPatternsState().streaming).toBe(true);

    await reloading;
    await flush();
    expect(getChartPatternsState().results).toEqual([]);
    expect(mocked.streamResults).toHaveBeenCalledTimes(2);
    expect(mocked.fetchResults).toHaveBeenCalledTimes(2);
  });
});

describe("hydration load coalescing", () => {
  const TF_1D = {
    id: "1D",
    label: "1D",
    minutes: 1440,
    native: true,
    source_tf: null,
    max_lookback_days: 730,
    min_bars: 60,
  };

  it("batchSelectionLoads fires one pair for the final query, not one per adopted field", async () => {
    // Cold tf=all URL adoption (container): universe, timeframe and filters
    // land in sequence; only the final query may hit the network.
    mocked.fetchSummary.mockResolvedValue({
      ...SUMMARY,
      last_scan_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    });
    batchSelectionLoads(() => {
      selectUniverse("nifty50");
      selectTimeframes(["5m"]);
      applyFilters({ q: "bank" });
    });
    await flush();
    expect(mocked.streamResults).toHaveBeenCalledTimes(1);
    expect(mocked.streamResults.mock.calls[0][0]).toEqual(
      expect.objectContaining({ universe: "nifty50", timeframe: "5m", q: "bank" }),
    );
    expect(mocked.fetchSummary).toHaveBeenCalledTimes(1);
    expect(mocked.fetchSummary.mock.calls[0][0]).toEqual(
      expect.objectContaining({ universe: "nifty50", timeframe: "5m", q: "bank" }),
    );
    expect(mocked.startScan).not.toHaveBeenCalled();
  });

  it("a lookback adopted inside the batch fires one pair plus one forced scan for the final scope", async () => {
    mocked.fetchSummary.mockResolvedValue({ ...SUMMARY, last_scan_at: new Date().toISOString() });
    batchSelectionLoads(() => {
      selectUniverse("nifty50");
      setLookbackBars(250);
    });
    await flush();
    await flush();
    expect(mocked.streamResults).toHaveBeenCalledTimes(1);
    expect(mocked.fetchSummary).toHaveBeenCalledTimes(1);
    expect(mocked.fetchSummary.mock.calls[0][0]).toEqual(
      expect.objectContaining({ universe: "nifty50", lookback_bars: 250 }),
    );
    expect(mocked.startScan).toHaveBeenCalledTimes(1);
    expect(mocked.startScan.mock.calls[0][0]).toEqual(
      expect.objectContaining({ universe: "nifty50", timeframe: "1D", force: true, lookback_bars: 250 }),
    );
  });

  it("loadCatalog trailing loads skip when the same query settled during the catalog fetch (reload-list)", async () => {
    let releaseCatalog!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });
    mocked.fetchTimeframes.mockImplementation(async () => {
      await gate;
      return [TF_1D];
    });
    const catalogPromise = loadCatalog();
    // Hydration pair for the final query settles while the catalog is in flight.
    batchSelectionLoads(() => selectUniverse("nifty50"));
    await flush();
    await flush();
    expect(mocked.fetchSummary).toHaveBeenCalledTimes(1);
    expect(mocked.streamResults).toHaveBeenCalledTimes(1);

    releaseCatalog();
    await catalogPromise;
    await flush();
    // Post-catalog trailing pair must not refetch the identical query.
    expect(mocked.fetchSummary).toHaveBeenCalledTimes(1);
    expect(mocked.streamResults).toHaveBeenCalledTimes(1);
  });

  it("loadCatalog trailing loads still fire when the catalog changes the effective query", async () => {
    let releaseCatalog!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });
    mocked.fetchTimeframes.mockImplementation(async () => {
      await gate;
      return [TF_1D];
    });
    mocked.fetchUniverses.mockResolvedValue({
      universes: [{ id: "nifty500", label: "Nifty 500", count: 500 }],
      default: "nifty500",
    });
    const catalogPromise = loadCatalog();
    // Pre-catalog pair ran with no universe (null query); the catalog then
    // assigns the default universe, so the trailing pair is a new query.
    await loadSummary();
    await loadResults();
    expect(mocked.fetchSummary).toHaveBeenCalledTimes(1);

    releaseCatalog();
    await catalogPromise;
    await flush();
    expect(mocked.fetchSummary).toHaveBeenCalledTimes(2);
    expect(mocked.fetchSummary.mock.calls[1][0]).toEqual(
      expect.objectContaining({ universe: "nifty500", timeframe: "1D" }),
    );
    expect(mocked.streamResults).toHaveBeenCalledTimes(2);
  });

  it("loadCatalog(force) trailing loads bypass the settled-skip (explicit retry)", async () => {
    let releaseCatalog!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });
    mocked.fetchTimeframes.mockImplementation(async () => {
      await gate;
      return [TF_1D];
    });
    const catalogPromise = loadCatalog(true);
    batchSelectionLoads(() => selectUniverse("nifty50"));
    await flush();
    await flush();
    expect(mocked.fetchSummary).toHaveBeenCalledTimes(1);

    releaseCatalog();
    await catalogPromise;
    await flush();
    expect(mocked.fetchSummary).toHaveBeenCalledTimes(2);
    expect(mocked.streamResults).toHaveBeenCalledTimes(2);
  });

  it("concurrent catalog loads share one registry fetch", async () => {
    let releaseCatalog!: () => void;
    mocked.fetchTimeframes.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseCatalog = () => resolve([]);
        }),
    );

    const first = loadCatalog();
    const second = loadCatalog();
    releaseCatalog();
    await Promise.all([first, second]);

    expect(mocked.fetchTimeframes).toHaveBeenCalledTimes(1);
    expect(mocked.fetchUniverses).toHaveBeenCalledTimes(1);
    expect(mocked.fetchPatternCatalog).toHaveBeenCalledTimes(1);
  });
});

describe("filter actions vs re-entrant URL sync", () => {
  it("a stale applyFilters fired during a filter action's patch cannot revert the change", async () => {
    // The patterns URL sync re-parses the not-yet-written URL on a store
    // notification and calls applyFilters with the previous filter values.
    // Arm exactly one such re-entrant call for the chip-removal action.
    let armed = false;
    const unsub = subscribe(() => {
      if (!armed) return;
      armed = false;
      applyFilters({ direction: ["bearish"], min_avg_volume_10d: 150 });
    });
    try {
      setFilter("direction", ["bearish"]);
      await flush();
      expect(getChartPatternsState().filters.direction).toEqual(["bearish"]);

      armed = true;
      setFilter("direction", []);
      // Old code: the re-entrant applyFilters reverts state to ["bearish"]
      // and the load below issues a stale query. Fixed code keeps [].
      expect(getChartPatternsState().filters.direction).toEqual([]);
      await flush();
      const lastQuery = mocked.fetchResults.mock.calls.at(-1)?.[0] as
        | { direction?: string[] }
        | undefined;
      expect(lastQuery?.direction).toEqual([]);
    } finally {
      unsub();
    }
  });
});

describe("typed API errors", () => {
  it("a 401 from loadSummary surfaces status + kind and keeps the string error", async () => {
    mocked.fetchSummary.mockRejectedValueOnce(new ApiError("Session expired", 401));

    await loadSummary();
    await flush();

    const state = getChartPatternsState();
    expect(state.apiError).toMatchObject({ status: 401, kind: "unauthorized" });
    expect(state.error).toBe("Session expired");
    expect(state.apiError?.message).toBe(state.error);
  });

  it("a 429 from loadResults carries retryAfterMs from the header", async () => {
    mocked.fetchResults.mockRejectedValueOnce(new ApiError("Slow down", 429, 4000));

    await loadResults({ offset: 0 });
    await flush();

    expect(getChartPatternsState().apiError).toMatchObject({
      status: 429,
      kind: "rate_limited",
      retryAfterMs: 4000,
    });
  });

  it("an abort is a silent no-op", async () => {
    mocked.fetchSummary.mockRejectedValueOnce(new DOMException("Aborted", "AbortError"));

    await loadSummary();
    await flush();

    const state = getChartPatternsState();
    expect(state.apiError).toBeNull();
    expect(state.error).toBeNull();
  });
});

describe("live pseudo-universe", () => {
  const TF_1D = { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 };
  const tf = (id: string) => ({ id, label: id, minutes: 0, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 });

  it("isLiveUniverse matches every live form (id, label, case, trim) and nothing else", () => {
    for (const v of ["live", "LIVE", " Live ", "Live Intraday", "LIVE INTRADAY", " live intraday "]) {
      expect(isLiveUniverse(v), JSON.stringify(v)).toBe(true);
    }
    for (const v of ["nifty50", "live2", "lives", "", "custom", "all_equity_tradeable", null, undefined]) {
      expect(isLiveUniverse(v), JSON.stringify(v)).toBe(false);
    }
  });

  it("loadCatalog appends the live pill with an honest zero count, keeping the backend default", async () => {
    mocked.fetchTimeframes.mockResolvedValue([TF_1D]);
    mocked.fetchUniverses.mockResolvedValue({
      universes: [
        { id: "nifty50", label: "Nifty 50", count: 50 },
        { id: "all_equity_tradeable", label: "All NSE Tradeable Equity", count: 2214 },
      ],
      default: "nifty50",
    });

    await loadCatalog();
    const state = getChartPatternsState();
    expect(LIVE_UNIVERSE).toBe("live");
    expect(state.universes).toEqual([
      { id: "nifty50", label: "Nifty 50", count: 50 },
      { id: "all_equity_tradeable", label: "All NSE Tradeable Equity", count: 2214 },
      // Count 0 (pill renders no number): the live scope size is backend-mode
      // dependent, so borrowing all_equity_tradeable's count would lie.
      { id: "live", label: "Live Intraday", count: 0 },
    ]);
    expect(state.defaultUniverse).toBe("nifty50");
    expect(state.universe).toBe("nifty50");
  });

  it("loadCatalog does not duplicate the live pill when the API already returns it", async () => {
    mocked.fetchTimeframes.mockResolvedValue([TF_1D]);
    const apiUniverses = [
      { id: "nifty50", label: "Nifty 50", count: 50 },
      { id: "all_equity_tradeable", label: "All NSE Tradeable Equity", count: 2214 },
      { id: "live", label: "Live Intraday", count: 77 },
    ];
    mocked.fetchUniverses.mockResolvedValue({ universes: apiUniverses, default: "nifty50" });

    await loadCatalog();
    const state = getChartPatternsState();
    expect(state.universes).toEqual(apiUniverses);
    expect(state.universes.filter((u) => u.id === "live")).toHaveLength(1);
  });

  it("selectUniverse(live) flows universe=live into results/summary and never auto-scans", async () => {
    selectUniverse("live");
    await flush();
    await flush();

    const state = getChartPatternsState();
    expect(state.universe).toBe("live");
    expect(mocked.fetchResults).toHaveBeenCalledWith(expect.objectContaining({ universe: "live" }));
    expect(mocked.fetchSummary).toHaveBeenCalledWith(expect.objectContaining({ universe: "live" }));
    expect(mocked.startScan).not.toHaveBeenCalled();
  });

  it("triggerScan refuses the live scope (current and pinned) without calling startScan", async () => {
    setUniverse("live");
    await triggerScan(true);
    expect(mocked.startScan).not.toHaveBeenCalled();
    expect(getChartPatternsState().error).toBe(
      "Live Intraday updates automatically during market hours — scanning is not available for this scope.",
    );
    expect(getChartPatternsState().scanning).toBe(false);

    mocked.fetchResults.mockClear();
    await triggerScan(false, { universe: "live" });
    expect(mocked.startScan).not.toHaveBeenCalled();
  });

  it("setLookbackBars in the live scope reloads results with the new lookback but never scans or errors", async () => {
    setUniverse("live");
    mocked.fetchResults.mockClear();
    mocked.fetchSummary.mockClear();
    mocked.startScan.mockClear();

    setLookbackBars(250);
    await flush();
    await flush();

    const state = getChartPatternsState();
    expect(state.lookbackBars).toBe(250);
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ universe: "live", lookback_bars: 250 }),
    );
    expect(mocked.startScan).not.toHaveBeenCalled();
    expect(state.error).toBeNull();
  });

  it("selecting live from a 1D primary switches primary to 5m and queries 5m; leaving live does not switch back", async () => {
    setTimeframes([tf("1D"), tf("5m"), tf("15m")]);
    mocked.fetchResults.mockClear();
    mocked.fetchSummary.mockClear();

    selectUniverse("live");
    await flush();
    await flush();

    const state = getChartPatternsState();
    expect(state.universe).toBe("live");
    expect(state.timeframe).toBe("5m");
    expect(state.selectedTimeframes).toEqual(["5m"]);
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ universe: "live", timeframe: "5m" }),
    );

    selectUniverse("nifty500");
    await flush();
    expect(getChartPatternsState().timeframe).toBe("5m");
  });

  it("selecting live from a 15m primary leaves the timeframe unchanged", async () => {
    setTimeframes([tf("1D"), tf("5m"), tf("15m")]);
    setTimeframe("15m");
    mocked.fetchResults.mockClear();

    selectUniverse("live");
    await flush();
    await flush();

    const state = getChartPatternsState();
    expect(state.timeframe).toBe("15m");
    expect(state.selectedTimeframes).toEqual(["15m"]);
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ universe: "live", timeframe: "15m" }),
    );
  });

  it("selecting live from a 1D+15m multi-selection replaces 1D with 5m and retains 15m", async () => {
    setTimeframes([tf("1D"), tf("5m"), tf("15m")]);
    selectTimeframes(["1D", "15m"]);
    await flush();
    expect(getChartPatternsState().timeframe).toBe("1D");

    selectUniverse("live");
    await flush();
    await flush();

    const state = getChartPatternsState();
    expect(state.timeframe).toBe("5m");
    expect(state.selectedTimeframes).toEqual(["5m", "15m"]);
  });

  it("selecting live from 1D is a no-op when 5m is not in the registry", async () => {
    setTimeframes([tf("1D"), tf("15m")]);

    selectUniverse("live");
    await flush();
    await flush();

    const state = getChartPatternsState();
    expect(state.timeframe).toBe("1D");
    expect(state.selectedTimeframes).toEqual(["1D"]);
  });

  it("loadCatalog with a preseeded live universe and 1D primary falls back to 5m", async () => {
    setUniverse("live");
    mocked.fetchTimeframes.mockResolvedValue([tf("1D"), tf("5m")]);
    mocked.fetchUniverses.mockResolvedValue({
      universes: [{ id: "nifty500", label: "Nifty 500", count: 500 }],
      default: "nifty500",
    });
    mocked.fetchResults.mockClear();
    mocked.startScan.mockClear();

    await loadCatalog();

    const state = getChartPatternsState();
    expect(state.universe).toBe("live");
    expect(state.timeframe).toBe("5m");
    expect(state.selectedTimeframes).toEqual(["5m"]);
    expect(mocked.fetchResults).toHaveBeenCalledWith(
      expect.objectContaining({ universe: "live", timeframe: "5m" }),
    );
    expect(mocked.startScan).not.toHaveBeenCalled();
  });

  it("fetchLiveStatus returns the parsed status from the live/status endpoint", async () => {
    const body = { enabled: true, last_poll_at: "2026-12-15T10:00:00Z", seeded_symbols: 2140 };
    mockedFetchWithAuth.mockResolvedValue({
      ok: true,
      json: async () => body,
    } as unknown as Response);

    await expect(fetchLiveStatus()).resolves.toEqual(body);
    expect(mockedFetchWithAuth.mock.calls[0][0]).toContain("/api/chart-patterns/live/status");
  });

  it("fetchLiveStatus returns null on a non-ok response (fail-soft)", async () => {
    mockedFetchWithAuth.mockResolvedValue({ ok: false, status: 404 } as Response);
    await expect(fetchLiveStatus()).resolves.toBeNull();
  });

  it("fetchLiveStatus propagates network failures for the caller to hide on", async () => {
    mockedFetchWithAuth.mockRejectedValue(new Error("network down"));
    await expect(fetchLiveStatus()).rejects.toThrow("network down");
  });

  it("loadLiveFallbackHits reuses /results unscoped and keeps a bounded read-only copy", async () => {
    const hits = Array.from({ length: 7 }, (_, i) => ({
      id: i + 1,
      symbol: `S${i}`,
      timeframe: "1D",
      pattern_id: "p",
      pattern_name: "P",
    })) as PatternHitDTO[];
    mocked.fetchResults.mockResolvedValue({ items: hits, total: 7, summary: SUMMARY, data_through: null });

    await loadLiveFallbackHits();

    // No universe: recent stored hits across scopes, never a new endpoint.
    expect(mocked.fetchResults).toHaveBeenCalledWith({
      timeframe: "1D",
      limit: LIVE_FALLBACK_LIMIT,
      sort: "newest",
    });
    expect(getChartPatternsState().liveFallbackHits.map((h) => h.symbol)).toEqual([
      "S0", "S1", "S2", "S3", "S4",
    ]);
    // The main results feed is untouched by the advisory fallback.
    expect(getChartPatternsState().results).toEqual([]);

    // Deduped within the refresh window.
    await loadLiveFallbackHits();
    expect(mocked.fetchResults).toHaveBeenCalledTimes(1);
  });

  it("loadLiveFallbackHits retries after a failure instead of caching it", async () => {
    mocked.fetchResults.mockRejectedValueOnce(new Error("down"));
    await loadLiveFallbackHits();

    mocked.fetchResults.mockResolvedValueOnce({
      items: [{ id: 1, symbol: "AAA", timeframe: "1D", pattern_id: "p" } as PatternHitDTO],
      total: 1,
      summary: SUMMARY,
      data_through: null,
    });
    await loadLiveFallbackHits();

    expect(mocked.fetchResults).toHaveBeenCalledTimes(2);
    expect(getChartPatternsState().liveFallbackHits.map((h) => h.symbol)).toEqual(["AAA"]);
  });
});

describe("live bell notifications", () => {
  class MockNotification {
    static permission = "granted";
    static instances: Array<{ title: string; body?: string }> = [];
    static requestPermission = vi.fn(async () => MockNotification.permission);
    constructor(title: string, options?: { body?: string }) {
      MockNotification.instances.push({ title, body: options?.body });
    }
  }

  const bellHit = (overrides: Record<string, unknown> = {}) => ({
    id: 1,
    symbol: "IRCON",
    timeframe: "5m",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    direction: "bullish",
    status: "confirmed",
    start_date: "2026-12-01",
    ...overrides,
  });

  let querySeq = 0;
  async function streamBellItems(items: unknown[]): Promise<void> {
    const q = `bell${(querySeq += 1)}`;
    mocked.streamResults.mockImplementationOnce(async (_query, handlers = {}) => {
      for (const item of items) handlers.onItem?.(item as never);
      handlers.onDone?.();
    });
    await loadResults({ q });
    await flush();
  }

  beforeEach(() => {
    localStorage.clear();
    MockNotification.instances = [];
    MockNotification.permission = "granted";
    MockNotification.requestPermission.mockClear();
    vi.stubGlobal("Notification", MockNotification);
    setLiveBellEnabled(false);
  });

  afterEach(() => {
    setLiveBellEnabled(false);
    vi.unstubAllGlobals();
  });

  it("enabling requests permission once and persists the flag", () => {
    setLiveBellEnabled(true);
    expect(isLiveBellEnabled()).toBe(true);
    expect(MockNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("pattern-live-bell")).toBe("true");

    setLiveBellEnabled(false);
    expect(isLiveBellEnabled()).toBe(false);
    expect(localStorage.getItem("pattern-live-bell")).toBe("false");
  });

  it("notifies once for a new confirmed hit after the silent seed batch; duplicates stay silent", async () => {
    setLiveBellEnabled(true);
    // First batch after enabling seeds silently (no flood).
    await streamBellItems([bellHit({ symbol: "RELIANCE" })]);
    expect(MockNotification.instances).toHaveLength(0);

    await streamBellItems([bellHit({ symbol: "RELIANCE" })]);
    expect(MockNotification.instances).toHaveLength(0);

    await streamBellItems([bellHit({ symbol: "TCS" })]);
    expect(MockNotification.instances).toEqual([
      { title: "TCS Falling Wedge confirmed", body: "5m · bullish" },
    ]);

    await streamBellItems([bellHit({ symbol: "TCS" })]);
    expect(MockNotification.instances).toHaveLength(1);
  });

  it("does not notify for forming hits, but a later confirmation of the same identity does", async () => {
    setLiveBellEnabled(true);
    await streamBellItems([bellHit({ status: "forming" })]);
    expect(MockNotification.instances).toHaveLength(0);

    await streamBellItems([bellHit({ status: "confirmed" })]);
    expect(MockNotification.instances).toHaveLength(1);
  });

  it("never notifies while disabled", async () => {
    await streamBellItems([bellHit({ symbol: "TCS" })]);
    expect(MockNotification.instances).toHaveLength(0);

    setLiveBellEnabled(true);
    await streamBellItems([bellHit({ symbol: "SBIN" })]);
    setLiveBellEnabled(false);
    await streamBellItems([bellHit({ symbol: "INFY" })]);
    expect(MockNotification.instances).toHaveLength(0);
  });

  it("seeds identities already in results at enable time without notifying for them", async () => {
    await streamBellItems([bellHit({ symbol: "RELIANCE" })]);
    expect(getChartPatternsState().results.map((r) => r.symbol)).toEqual(["RELIANCE"]);

    setLiveBellEnabled(true);
    await streamBellItems([bellHit({ symbol: "SBIN" })]);
    await streamBellItems([bellHit({ symbol: "RELIANCE" })]);
    expect(MockNotification.instances).toHaveLength(0);

    await streamBellItems([bellHit({ symbol: "TCS" })]);
    expect(MockNotification.instances.map((n) => n.title)).toEqual([
      "TCS Falling Wedge confirmed",
    ]);
  });

  it("never notifies when permission is denied", async () => {
    MockNotification.permission = "denied";
    setLiveBellEnabled(true);
    await streamBellItems([bellHit({ symbol: "SBIN" })]);
    await streamBellItems([bellHit({ symbol: "TCS" })]);
    expect(MockNotification.instances).toHaveLength(0);
  });

  it("caps the seen set so a long session cannot grow it without bound", () => {
    for (let i = 0; i < 2001; i++) __rememberLiveBellSeen(`hit-${i}`);
    const keys = __liveBellSeenKeys();
    expect(keys).toHaveLength(2000);
    expect(keys).not.toContain("hit-0");
    expect(keys).toContain("hit-2000");
  });
});

describe("results load timeout bounds", () => {
  const hit = { id: 1, symbol: "IRCON", pattern_id: "falling_wedge", confidence: 90 } as never;

  it("held stream with no frame falls back to GET /results once on a cold load (tfleg sole-1D probe)", async () => {
    // Ignores the abort signal entirely: only the raced idle bound can settle.
    // Live repro: cold sole-1D stream sent headers/meta, then no item for
    // >15s under load; the client aborted (~20s) and hard-failed with no
    // /results fallback, while a non-timeout stream error fell back fine.
    mocked.streamResults.mockImplementation(() => new Promise(() => {}));
    mocked.fetchResults.mockResolvedValueOnce({
      items: [hit],
      total: 1,
      summary: SUMMARY,
      data_through: "2026-09-30",
    });

    const pending = loadResults();
    await vi.advanceTimersByTimeAsync(RESULTS_STREAM_IDLE_TIMEOUT_MS);
    await pending;

    const state = getChartPatternsState();
    expect(mocked.fetchResults).toHaveBeenCalledTimes(1);
    expect(state.error).toBeNull();
    expect(state.apiError).toBeNull();
    expect(state.loading).toBe(false);
    expect(state.streaming).toBe(false);
    expect(state.results.map((row) => row.symbol)).toEqual(["IRCON"]);
    expect(state.total).toBe(1);
  });

  it("meta/item then silence falls back to GET /results, replacing partial items with the full payload", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocked.streamResults.mockImplementation(async (_query, handlers = {}) => {
      handlers.onMeta?.({ total: 1, summary: SUMMARY, data_through: "2026-09-30" });
      handlers.onItem?.(hit);
      await gate;
    });
    // Mirror the switch-path onError behaviour: buffered items land, then the
    // fallback payload replaces them wholesale (never a partial merge).
    mocked.fetchResults.mockResolvedValueOnce({
      items: [
        hit,
        { id: 2, symbol: "TCS", pattern_id: "flag", confidence: 80 } as never,
      ],
      total: 2,
      summary: SUMMARY,
      data_through: "2026-09-30",
    });

    const pending = loadResults();
    await flush();
    // One ms short of the bound since the last frame: still loading, item landed.
    await vi.advanceTimersByTimeAsync(RESULTS_STREAM_IDLE_TIMEOUT_MS - 1);
    expect(getChartPatternsState().error).toBeNull();
    expect(getChartPatternsState().results).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    await pending;

    const state = getChartPatternsState();
    expect(mocked.fetchResults).toHaveBeenCalledTimes(1);
    expect(state.error).toBeNull();
    expect(state.loading).toBe(false);
    expect(state.streaming).toBe(false);
    expect(state.results.map((row) => row.symbol)).toEqual(["IRCON", "TCS"]);
    expect(state.total).toBe(2);
    release();
  });

  it("cold loadCatalog trailing load falls back to GET /results when the stream times out pre-first-payload", async () => {
    mocked.fetchSummary.mockResolvedValue({
      ...SUMMARY,
      last_scan_at: new Date().toISOString(),
    });
    mocked.streamResults.mockImplementation(() => new Promise(() => {}));
    mocked.fetchResults.mockResolvedValueOnce({
      items: [hit],
      total: 1,
      summary: SUMMARY,
      data_through: "2026-09-30",
    });

    const pending = loadCatalog();
    await flush();
    await flush();
    await vi.advanceTimersByTimeAsync(RESULTS_STREAM_IDLE_TIMEOUT_MS);
    await pending;
    await flush();

    const state = getChartPatternsState();
    expect(mocked.streamResults).toHaveBeenCalledTimes(1);
    expect(mocked.fetchResults).toHaveBeenCalledTimes(1);
    expect(state.error).toBeNull();
    expect(state.streaming).toBe(false);
    expect(state.results.map((row) => row.symbol)).toEqual(["IRCON"]);
  });

  it("stream idle timeout whose GET fallback also fails surfaces the fallback error and stays retryable", async () => {
    mocked.streamResults.mockImplementation(() => new Promise(() => {}));
    mocked.fetchResults.mockRejectedValueOnce(
      new ApiError("Pattern results timed out", 0, null, "timeout"),
    );

    const pending = loadResults();
    await vi.advanceTimersByTimeAsync(RESULTS_STREAM_IDLE_TIMEOUT_MS);
    await pending;
    await flush();

    let state = getChartPatternsState();
    expect(mocked.fetchResults).toHaveBeenCalledTimes(1);
    expect(state.error).toBe("Pattern results timed out");
    expect(state.apiError).toMatchObject({ kind: "timeout" });
    expect(state.loading).toBe(false);
    expect(state.streaming).toBe(false);

    // The in-flight signature was cleared, so an immediate Retry refetches.
    mocked.streamResults.mockImplementation(async (_query, handlers = {}) => {
      handlers.onError?.(new Error("stream unavailable"));
    });
    mocked.fetchResults.mockResolvedValueOnce({
      items: [hit],
      total: 1,
      summary: SUMMARY,
      data_through: "2026-09-30",
    });
    await loadResults();
    await flush();

    state = getChartPatternsState();
    expect(state.error).toBeNull();
    expect(state.results.map((row) => row.symbol)).toEqual(["IRCON"]);
    expect(mocked.fetchResults).toHaveBeenCalledTimes(2);
  });

  it("slow-but-progressing stream (frames every 10s, 30s total) succeeds without timing out", async () => {
    let releaseItem!: () => void;
    let releaseDone!: () => void;
    const itemGate = new Promise<void>((resolve) => {
      releaseItem = resolve;
    });
    const doneGate = new Promise<void>((resolve) => {
      releaseDone = resolve;
    });
    mocked.streamResults.mockImplementation(async (_query, handlers = {}) => {
      await itemGate;
      handlers.onMeta?.({ total: 1, summary: SUMMARY, data_through: "2026-09-30" });
      handlers.onItem?.(hit);
      await doneGate;
      handlers.onDone?.();
    });

    const pending = loadResults();
    await vi.advanceTimersByTimeAsync(10_000);
    releaseItem();
    await flush();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getChartPatternsState().error).toBeNull();
    expect(getChartPatternsState().results).toHaveLength(1);
    expect(getChartPatternsState().streaming).toBe(true);

    releaseDone();
    await pending;

    const state = getChartPatternsState();
    expect(state.error).toBeNull();
    expect(state.streaming).toBe(false);
    expect(state.loading).toBe(false);
    expect(state.results.map((row) => row.symbol)).toEqual(["IRCON"]);
    expect(mocked.fetchResults).not.toHaveBeenCalled();
  });

  it("GET fallback timeout surfaces the timeout error and a retry load refetches successfully", async () => {
    // Default stream mock errors immediately, so this load takes the GET fallback.
    mocked.fetchResults.mockRejectedValueOnce(
      new ApiError("Pattern results timed out", 0, null, "timeout"),
    );

    await loadResults();
    await flush();

    let state = getChartPatternsState();
    expect(state.error).toBe("Pattern results timed out");
    expect(state.apiError).toMatchObject({ kind: "timeout" });
    expect(state.loading).toBe(false);
    expect(state.streaming).toBe(false);

    mocked.fetchResults.mockResolvedValueOnce({
      items: [hit],
      total: 1,
      summary: SUMMARY,
      data_through: "2026-09-30",
    });

    await loadResults();
    await flush();

    state = getChartPatternsState();
    expect(state.error).toBeNull();
    expect(state.results.map((row) => row.symbol)).toEqual(["IRCON"]);
    expect(mocked.fetchResults).toHaveBeenCalledTimes(2);
  });

  it("a failed results load does not auto-scan over the error surface", async () => {
    mocked.fetchResults.mockRejectedValue(
      new ApiError("Pattern results timed out", 0, null, "timeout"),
    );

    await loadCatalog();
    await flush();

    const state = getChartPatternsState();
    expect(state.error).toBe("Pattern results timed out");
    expect(state.apiError).toMatchObject({ kind: "timeout" });
    expect(mocked.startScan).not.toHaveBeenCalled();
  });

  it("loadSummary surfaces a summary timeout with kind timeout", async () => {
    mocked.fetchSummary.mockRejectedValueOnce(
      new ApiError("Pattern summary timed out", 0, null, "timeout"),
    );

    await loadSummary();
    await flush();

    const state = getChartPatternsState();
    expect(state.error).toBe("Pattern summary timed out");
    expect(state.apiError).toMatchObject({ kind: "timeout" });
  });
});

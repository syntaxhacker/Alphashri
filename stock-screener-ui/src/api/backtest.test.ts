import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../state/backtest", () => ({
  setStrategies: vi.fn(),
  setStrategiesLoading: vi.fn(),
  setVariations: vi.fn(),
  setResults: vi.fn(),
  setRunning: vi.fn(),
  setProgress: vi.fn(),
  setError: vi.fn(),
  setChartData: vi.fn(),
  setChartDataBatch: vi.fn(),
  setChartLoading: vi.fn(),
  getBacktestState: vi.fn(() => ({
    selectedStrategy: "orb_breakout",
    selectedVariation: 1,
    selectedSymbols: ["TATASTEEL", "INFY"],
    params: { or_minutes: 45 },
    days: 30,
    includeCosts: true,
  })),
}));

vi.mock("./chartBuilder", () => ({
  buildChartData: vi.fn(() => ({
    candles: [],
    orb_zones: [],
    pivot_levels: [],
    trades: [],
  })),
}));

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../state/auth";
import { API_BASE } from "./config";
import { buildChartData } from "./chartBuilder";
import {
  BACKTEST_UPSTOX_ERROR_COPY,
  runBacktest,
  extractPooledTrades,
  getLastBacktestRunCapture,
  fetchStrategies,
  fetchVariations,
  fetchChartData,
  fetchProgress,
  fetchResults,
  fetchBacktestHistory,
  fetchBacktestDetails,
  deleteBacktest,
  startBacktestJob,
  fetchBacktestJob,
  cancelBacktestRun,
  isBacktestJobPolling,
  BACKTEST_JOB_POLL_INTERVAL_MS,
  runPortfolioBacktest,
} from "./backtest";

const mockedFetch = vi.mocked(fetchWithAuth);

function jsonResponse(body: unknown, status = 200, ok = true): Response {
  return { ok, status, json: async () => body } as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cancelBacktestRun();
  vi.useRealTimers();
});

describe("runBacktest totals (backend canonical, never recomputed)", () => {
  it("passes backend totals through unchanged, including pf null", async () => {
    const { setResults } = await import("../state/backtest");
    const totals = {
      trades: 30, gross_pnl: 13000, total_costs: 1300, net_pnl: 11700, win_rate: 60,
      pf: null, expectancy: 390,
      max_drawdown: { abs_inr: 2000, pct: 8.5, peak_inr: 23529.41 },
      sharpe_ratio: 1.4,
    };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ results: [{ symbol: "TCS" }], totals }),
    } as Response);

    await runBacktest();

    expect(setResults).toHaveBeenCalledWith([{ symbol: "TCS" }], { ...totals, skipped_stocks: [] });
  });

  it("leaves totals unknown when backend omits totals (no fabricated zero-PnL run)", async () => {
    const { setResults } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [{ trades: 10, wins: 6, gross_pnl: 5000, total_costs: 500 }],
      }),
    } as Response);

    await runBacktest();

    const totals = vi.mocked(setResults).mock.calls[0][1];
    // Unknown, not zero: zeros would render as a real flat run, `pf: 0` is the
    // backend "no profits" sentinel and `pf: null` means infinite PF.
    expect(totals.trades).toBeUndefined();
    expect(totals.gross_pnl).toBeUndefined();
    expect(totals.total_costs).toBeUndefined();
    expect(totals.net_pnl).toBeUndefined();
    expect(totals.win_rate).toBeUndefined();
    expect(totals.pf).toBeUndefined();
    expect(totals.expectancy).toBeUndefined();
    expect(totals.max_drawdown).toBeUndefined();
    expect(totals.sharpe_ratio).toBeUndefined();
    expect(totals.skipped_stocks).toEqual([]);
  });

  it("treats a partial totals object exactly like a missing one (no zero defaults)", async () => {
    const { setResults } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [{ symbol: "TCS" }],
        totals: {
          trades: 4,
          gross_pnl: 800,
          total_costs: 80,
          net_pnl: 720,
          win_rate: 50,
          pf: null,
        },
      }),
    } as Response);

    await runBacktest();

    const totals = vi.mocked(setResults).mock.calls[0][1];
    expect(totals).toMatchObject({
      trades: 4,
      gross_pnl: 800,
      total_costs: 80,
      net_pnl: 720,
      win_rate: 50,
      // Present null is meaningful (infinite PF) and must survive the spread.
      pf: null,
    });
    // Fields the backend did not send stay unknown, same as when totals is absent.
    expect(totals.expectancy).toBeUndefined();
    expect(totals.max_drawdown).toBeUndefined();
    expect(totals.sharpe_ratio).toBeUndefined();
  });
});

describe("runBacktest normaliser preservation (skipped / pooled / provenance)", () => {
  it("preserves skipped_stocks, config and run_time on the returned response and totals", async () => {
    const { setResults } = await import("../state/backtest");
    const config = { symbols: ["TCS", "BAD"], days: 30, params: {} };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [{ symbol: "TCS" }],
        totals: { trades: 3, gross_pnl: 300, total_costs: 0, net_pnl: 300, win_rate: 100, pf: null },
        skipped_stocks: [{ symbol: "BAD", error: "No data" }],
        config,
        run_time: "1.23s",
      }),
    } as Response);

    const result = await runBacktest();

    expect(result?.skipped_stocks).toEqual([{ symbol: "BAD", error: "No data" }]);
    expect(result?.config).toEqual(config);
    expect(result?.run_time).toBe("1.23s");
    expect(setResults).toHaveBeenCalledWith(
      [{ symbol: "TCS" }],
      expect.objectContaining({ skipped_stocks: [{ symbol: "BAD", error: "No data" }] }),
    );
    expect(getLastBacktestRunCapture()?.skipped_stocks).toEqual([{ symbol: "BAD", error: "No data" }]);
    expect(getLastBacktestRunCapture()?.run_time).toBe("1.23s");
  });

  it("pools raw trades from ALL symbols unwrapped from markers, before selective chart seeding", async () => {
    // Real backend shape (backtest/chart_data.py): each trade emits an entry
    // AND an exit marker with the same trade_id and byte-identical inner trade.
    const pair = (trade_id: number, inner: Record<string, unknown>) => [
      { trade_id, type: "entry", time: inner.entry_time, trade: inner },
      { trade_id, type: "exit", time: inner.exit_time, trade: { ...inner } },
    ];
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [{ symbol: "AAA" }, { symbol: "BBB" }],
        totals: { trades: 3, gross_pnl: 0, total_costs: 0, net_pnl: 0, win_rate: 0, pf: 0 },
        chart_data: {
          // No levels on either symbol: neither is chart-store seeded, both must pool.
          AAA: {
            trades: [
              ...pair(1, { net_pnl: 100, gross_pnl: 120 }),
              ...pair(2, { net_pnl: -5, gross_pnl: -4 }),
            ],
          },
          BBB: { trades: [...pair(1, { net_pnl: 7, gross_pnl: 9 })] },
        },
      }),
    } as Response);

    const result = await runBacktest();

    // Each real trade counted ONCE (entry markers only) — no double-count.
    expect(result?.pooled_trades).toHaveLength(3);
    expect(result?.pooled_trades).toEqual([
      { net_pnl: 100, gross_pnl: 120, symbol: "AAA" },
      { net_pnl: -5, gross_pnl: -4, symbol: "AAA" },
      { net_pnl: 7, gross_pnl: 9, symbol: "BBB" },
    ]);
    expect(
      (result?.pooled_trades ?? []).reduce((sum, t) => sum + (t.net_pnl as number), 0),
    ).toBe(102);
    expect(getLastBacktestRunCapture()?.pooled_trades).toHaveLength(3);
  });

  it("drops exit markers from extractPooledTrades but passes untyped legacy entries through", () => {
    const inner = { net_pnl: 100, gross_pnl: 120 };
    expect(
      extractPooledTrades({
        AAA: {
          trades: [
            { trade_id: 1, type: "entry", trade: inner },
            { trade_id: 1, type: "exit", trade: { ...inner } },
            { net_pnl: 5 },
          ],
        },
      }),
    ).toEqual([
      { net_pnl: 100, gross_pnl: 120, symbol: "AAA" },
      { net_pnl: 5, symbol: "AAA" },
    ]);
  });

  it("clears the captured provenance when a new run fails (no stale previous run)", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [{ symbol: "TCS" }],
        totals: { trades: 1, gross_pnl: 0, total_costs: 0, net_pnl: 0, win_rate: 0, pf: 0 },
        run_time: "2025-01-01T00:00:00+05:30",
      }),
    } as Response);
    await runBacktest();
    expect(getLastBacktestRunCapture()).not.toBeNull();

    mockedFetch.mockRejectedValue(new Error("Network error"));
    await runBacktest();
    expect(getLastBacktestRunCapture()).toBeNull();
  });

  it("seeds all selected chart_data entries in one setChartDataBatch call", async () => {
    const { setChartData, setChartDataBatch } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [{ symbol: "AAA" }, { symbol: "BBB" }],
        totals: { trades: 1, gross_pnl: 0, total_costs: 0, net_pnl: 0, win_rate: 0, pf: 0 },
        chart_data: {
          AAA: { trades: [], pivot_levels: [{ price: 100 }] },
          BBB: { trades: [], orb_zones: [{ high: 110 }] },
          DDD: { trades: [], week52_levels: [{ high: 52 }] },
          CCC: { trades: [] },
        },
      }),
    } as Response);

    await runBacktest();

    expect(setChartData).not.toHaveBeenCalled();
    expect(setChartDataBatch).toHaveBeenCalledTimes(1);
    expect(setChartDataBatch).toHaveBeenCalledWith({
      AAA: { trades: [], pivot_levels: [{ price: 100 }] },
      BBB: { trades: [], orb_zones: [{ high: 110 }] },
      DDD: { trades: [], week52_levels: [{ high: 52 }] },
    });
  });

  it("treats empty level arrays as no levels and never drops a trade-only symbol", async () => {
    const { setChartDataBatch } = await import("../state/backtest");
    const candles = {
      index: ["2025-10-24T09:15:00"],
      open: [100],
      high: [102],
      low: [99],
      close: [101],
      volume: [500],
    };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [{ symbol: "AAA" }, { symbol: "BBB" }],
        totals: { trades: 2, gross_pnl: 0, total_costs: 0, net_pnl: 0, win_rate: 0, pf: 0 },
        chart_data: {
          // Empty level arrays are truthy but carry nothing: this must fall
          // through to the legacy builder with its candles/trades.
          AAA: {
            trades: [{ entry_price: 100 }],
            pivot_levels: [],
            orb_zones: [],
            week52_levels: [],
          },
          // Trade-only, no levels and no candle payload: still seeded, not skipped.
          BBB: { trades: [{ entry_price: 50 }] },
        },
        candles: { AAA: candles },
      }),
    } as Response);

    await runBacktest();

    expect(buildChartData).toHaveBeenCalledWith("AAA", candles, [{ entry_price: 100 }], undefined);
    expect(setChartDataBatch).toHaveBeenCalledWith({
      AAA: { candles: [], orb_zones: [], pivot_levels: [], trades: [] },
      BBB: { trades: [{ entry_price: 50 }] },
    });
  });

  it("builds legacy raw chart_data entries from the separate candles payload", async () => {
    const candles = {
      index: ["2025-10-24T09:15:00"],
      open: [100],
      high: [102],
      low: [99],
      close: [101],
      volume: [500],
    };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [{ symbol: "AAA" }],
        totals: { trades: 1, gross_pnl: 0, total_costs: 0, net_pnl: 0, win_rate: 0, pf: 0 },
        chart_data: { AAA: { trades: [{ entry_price: 100 }], visuals: [] } },
        candles: { AAA: candles },
      }),
    } as Response);

    await runBacktest();

    expect(buildChartData).toHaveBeenCalledWith("AAA", candles, [{ entry_price: 100 }], undefined);
  });

  it("extractPooledTrades tolerates missing/non-array payloads", () => {
    expect(extractPooledTrades(null)).toEqual([]);
    expect(extractPooledTrades(undefined)).toEqual([]);
    expect(extractPooledTrades({ AAA: { trades: "nope" }, BBB: undefined })).toEqual([]);
    expect(extractPooledTrades({ AAA: { trades: [null, 42, { net_pnl: 1 }] } })).toEqual([
      { net_pnl: 1, symbol: "AAA" },
    ]);
  });
});

describe("runBacktest", () => {
  it("sends correct POST body with state params", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ results: [{ trades: 10, wins: 5, gross_pnl: 1000, total_costs: 100 }] }),
    } as Response);

    await runBacktest(true);

    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/backtest/run?include_chart_data=true"),
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"strategy":"orb_breakout"'),
      }),
    );

    const body = JSON.parse((mockedFetch.mock.calls[0][1] as RequestInit).body as string);
    expect(body.symbols).toEqual(["TATASTEEL", "INFY"]);
    expect(body.params).toEqual({ or_minutes: 45 });
    expect(body.days).toBe(30);
    expect(body.include_costs).toBe(true);
    expect(body.save_to_history).toBe(true);
  });

  it("defaults saveToHistory to true so every UI run is saved to history", async () => {
    const savedUuid = "bt-history-1";
    mockedFetch.mockImplementation(async (url) => {
      if (String(url).includes("/api/backtest/history")) {
        return jsonResponse({
          history: [{
            id: savedUuid,
            strategy_id: "orb_breakout",
            strategy_name: "ORB Best",
            parameters: { days: 30 },
            symbols: ["TATASTEEL", "INFY"],
            metrics: { total_pnl: 100, total_pnl_pct: 1, win_rate: 50, total_trades: 2 },
            created_at: "2026-11-10T10:30:00Z",
          }],
        });
      }
      return jsonResponse({ results: [], saved_uuid: savedUuid });
    });

    await runBacktest();

    const body = JSON.parse((mockedFetch.mock.calls[0][1] as RequestInit).body as string);
    expect(body.save_to_history).toBe(true);
    const history = await fetchBacktestHistory();
    expect(history.map((row) => row.id)).toContain(savedUuid);
  });

  it("returns null when response contains error", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ error: "Invalid strategy" }),
    } as Response);

    const result = await runBacktest();

    expect(result).toBeNull();
  });

  it("returns null on network error", async () => {
    mockedFetch.mockRejectedValue(new Error("Network error"));

    const result = await runBacktest();

    expect(result).toBeNull();
  });

  it("returns null and calls setError on non-2xx response", async () => {
    const { setError } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: "Upstox API credentials not configured" }),
    } as Response);

    const result = await runBacktest();

    expect(result).toBeNull();
    expect(setError).toHaveBeenCalledWith(BACKTEST_UPSTOX_ERROR_COPY);
  });

  it("renders a 422 array detail as joined field messages (not [object Object])", async () => {
    const { setError } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({
        detail: [
          { loc: ["body", "days"], msg: "Input should be a valid integer", type: "int_parsing" },
          { loc: ["body", "symbols"], msg: "Field required", type: "missing" },
        ],
      }),
    } as Response);

    const result = await runBacktest();

    expect(result).toBeNull();
    expect(setError).toHaveBeenCalledWith(
      "days: Input should be a valid integer; symbols: Field required",
    );
  });

  it("renders the inner message of a nested-detail 503 object (not the generic fallback)", async () => {
    const { setError } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({
        detail: {
          code: "upstox_credential_missing",
          detail: "Upstox credential not configured. Set UPSTOX_ANALYTICS_TOKEN in the environment.",
        },
      }),
    } as Response);

    const result = await runBacktest();

    expect(result).toBeNull();
    expect(setError).toHaveBeenCalledWith(BACKTEST_UPSTOX_ERROR_COPY);
    expect(BACKTEST_UPSTOX_ERROR_COPY).toContain("Connect Upstox in Settings → Brokers");
  });

  it("renders the inner message of a nested-detail 500 object (not the generic fallback)", async () => {
    const { setError } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({
        detail: {
          code: "internal_error",
          detail: "Internal server error. Retry shortly; if it persists, check the server log.",
        },
      }),
    } as Response);

    const result = await runBacktest();

    expect(result).toBeNull();
    expect(setError).toHaveBeenCalledWith(
      "Internal server error. Retry shortly; if it persists, check the server log.",
    );
  });

  it("renders the structured 429 with the wait and the in-flight cap", async () => {
    const { setError } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 429,
      headers: { get: (name: string) => (name === "Retry-After" ? "10" : null) },
      json: async () => ({
        detail: {
          code: "too_many_runs",
          detail: "Too many backtests are already running for this account. Wait for one to finish and retry.",
          max_in_flight: 2,
        },
      }),
    } as unknown as Response);

    const result = await runBacktest();

    expect(result).toBeNull();
    expect(setError).toHaveBeenCalledWith(
      "Too many backtests are already running (2 at a time). Try again in 10s.",
      10_000,
    );
  });

  it("passes a 400 string detail through unchanged", async () => {    const { setError } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ detail: "Invalid parameters: Stop Loss must be less than Take Profit" }),
    } as Response);

    const result = await runBacktest();

    expect(result).toBeNull();
    expect(setError).toHaveBeenCalledWith("Invalid parameters: Stop Loss must be less than Take Profit");
  });

  it("returns null with status message when error body has no detail", async () => {
    const { setError } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ message: "Internal server error" }),
    } as Response);

    const result = await runBacktest();

    expect(result).toBeNull();
    expect(setError).toHaveBeenCalledWith("Request failed (500)");
  });

  it("returns null with status message when json parse fails on error", async () => {
    const { setError } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error("not json");
      },
    } as unknown as Response);

    const result = await runBacktest();

    expect(result).toBeNull();
    expect(setError).toHaveBeenCalledWith("Request failed (502)");
  });

  it("treats a 200 with no results as an error (does not hang)", async () => {
    const { setError } = await import("../state/backtest");
    const data = { message: "queued" };
    mockedFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => data,
    } as Response);

    const result = await runBacktest();

    expect(result).toBeNull();
    expect(setError).toHaveBeenCalledWith("Backtest returned no results");
  });

  it("replaces a 503 Upstox connection detail with the actionable copy", async () => {
    const { setError } = await import("../state/backtest");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({
        detail: {
          code: "upstox_credential_missing",
          detail: "Upstox isn't connected, so live market data can't load.",
        },
      }),
    } as Response);

    const result = await runBacktest();

    expect(result).toBeNull();
    expect(setError).toHaveBeenCalledWith(BACKTEST_UPSTOX_ERROR_COPY);
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });

  it("logs the same thrown run error once and keeps non-credential details", async () => {
    const { setError } = await import("../state/backtest");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    mockedFetch.mockRejectedValue(new Error("backtest dedupe fixture: feed offline"));

    await runBacktest();
    await runBacktest();
    expect(setError).toHaveBeenCalledWith("backtest dedupe fixture: feed offline");
    expect(err).toHaveBeenCalledTimes(1);

    mockedFetch.mockRejectedValue(new Error("backtest dedupe fixture: different failure"));
    await runBacktest();
    expect(setError).toHaveBeenCalledWith("backtest dedupe fixture: different failure");
    expect(err).toHaveBeenCalledTimes(2);
    err.mockRestore();
  });
});

describe("fetchVariations", () => {
  it("returns array when response is array", async () => {
    const variations = [{ id: 1, name: "Default" }];
    mockedFetch.mockResolvedValue({
      json: async () => variations,
    } as Response);

    const result = await fetchVariations();

    expect(result).toEqual(variations);
  });

  it("returns empty array for non-array response", async () => {
    mockedFetch.mockResolvedValue({
      json: async () => ({ error: "Not found" }),
    } as Response);

    const result = await fetchVariations();

    expect(result).toEqual([]);
  });

  it("returns empty array on error", async () => {
    mockedFetch.mockRejectedValue(new Error("Network error"));

    const result = await fetchVariations();

    expect(result).toEqual([]);
  });
});

describe("fetchStrategies", () => {
  it("fetches and returns strategies list", async () => {
    const strategies = [
      { id: "orb", name: "ORB Breakout" },
      { id: "52w", name: "52-Week" },
    ];
    mockedFetch.mockResolvedValue({
      json: async () => ({ strategies }),
    } as Response);

    const result = await fetchStrategies();

    expect(result).toEqual(strategies);
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/backtest/strategies"),
    );
  });

  it("returns empty array on error", async () => {
    mockedFetch.mockRejectedValue(new Error("Network error"));

    const result = await fetchStrategies();

    expect(result).toEqual([]);
  });
});

describe("fetchChartData", () => {
  it("fetches chart data for symbol", async () => {
    const chartData = {
      candles: [
        { time: "2024-01-01T09:15:00", open: 100, high: 105, low: 99, close: 103 },
      ],
      trades: [],
    };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => chartData,
    } as Response);

    const result = await fetchChartData("TATASTEEL");

    expect(result).toEqual(chartData);
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/backtest/chart/TATASTEEL"),
    );
  });

  it("includes tf param when provided", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ candles: [], trades: [] }),
    } as Response);

    await fetchChartData("TATASTEEL", 60);

    const calledUrl = mockedFetch.mock.calls[0][0] as string;
    expect(calledUrl).toContain("tf=60");
  });

  it("returns null on non-ok response", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({}),
    } as Response);

    const result = await fetchChartData("BAD");

    expect(result).toBeNull();
  });

  it("returns null when candles are missing", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ trades: [] }),
    } as Response);

    const result = await fetchChartData("TATASTEEL");

    expect(result).toBeNull();
  });

  it("returns null on fetch error", async () => {
    mockedFetch.mockRejectedValue(new Error("Network error"));

    const result = await fetchChartData("TATASTEEL");

    expect(result).toBeNull();
  });

  it("handles data.error field gracefully", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ error: "No data" }),
    } as Response);

    const result = await fetchChartData("TATASTEEL");

    expect(result).toBeNull();
  });
});

describe("fetchProgress", () => {
  it("fetches progress data", async () => {
    const progress = { current: 5, total: 10, message: "Processing..." };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => progress,
    } as Response);

    const result = await fetchProgress();

    expect(result).toEqual(progress);
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/backtest/progress"),
    );
  });

  it("returns null on error", async () => {
    mockedFetch.mockRejectedValue(new Error("Network error"));

    const result = await fetchProgress();

    expect(result).toBeNull();
  });

  it("returns null instead of the error envelope on a non-ok response", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: "backtest engine unavailable" }),
    } as Response);

    const result = await fetchProgress();

    expect(result).toBeNull();
  });
});

describe("fetchResults", () => {
  it("fetches cached results", async () => {
    const results = {
      results: [{ trades: 10, wins: 5, gross_pnl: 1000, total_costs: 100 }],
      totals: { trades: 10, gross_pnl: 1000, total_costs: 100, net_pnl: 900, win_rate: 50 },
    };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => results,
    } as Response);

    const result = await fetchResults();

    expect(result).toEqual(results);
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/backtest/results"),
    );
  });

  it("returns null on error", async () => {
    mockedFetch.mockRejectedValue(new Error("Network error"));

    const result = await fetchResults();

    expect(result).toBeNull();
  });

  it("returns null instead of the error envelope on a non-ok response", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ detail: "results failed" }),
    } as Response);

    const result = await fetchResults();

    expect(result).toBeNull();
  });
});

describe("fetchBacktestHistory", () => {
  it("returns history list from response", async () => {
    const history = [
      { uuid: "abc-123", strategy: "orb", created_at: "2024-01-01T00:00:00Z" },
    ];
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ history }),
    } as Response);

    const result = await fetchBacktestHistory();

    expect(result).toEqual(history);
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/backtest/history"),
    );
  });

  it("returns empty array when no history key", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({}),
    } as Response);

    const result = await fetchBacktestHistory();

    expect(result).toEqual([]);
  });

  it("returns empty array for an empty history list", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ history: [] }),
    } as Response);

    const result = await fetchBacktestHistory();

    expect(result).toEqual([]);
  });

  it("throws on a non-ok HTTP response so the UI can show its error state", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: "unavailable" }),
    } as Response);

    await expect(fetchBacktestHistory()).rejects.toThrow(
      "Failed to fetch backtest history (503)",
    );
  });

  it("propagates network errors instead of hiding them behind an empty list", async () => {
    mockedFetch.mockRejectedValue(new Error("Network error"));

    await expect(fetchBacktestHistory()).rejects.toThrow("Network error");
  });
});

describe("fetchBacktestDetails", () => {
  it("fetches details for a specific uuid", async () => {
    const details = {
      uuid: "abc-123",
      strategy: "orb",
      results: [],
      created_at: "2024-01-01T00:00:00Z",
    };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => details,
    } as Response);

    const result = await fetchBacktestDetails("abc-123");

    expect(result).toEqual(details);
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/backtest/history/abc-123"),
    );
  });

  it("returns null when response not ok", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 404,
    } as Response);

    const result = await fetchBacktestDetails("bad-uuid");

    expect(result).toBeNull();
  });

  it("returns null on error", async () => {
    mockedFetch.mockRejectedValue(new Error("Network error"));

    const result = await fetchBacktestDetails("abc-123");

    expect(result).toBeNull();
  });

  it("clears the captured provenance when history is loaded", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [{ symbol: "TCS" }],
        totals: { trades: 1, gross_pnl: 0, total_costs: 0, net_pnl: 0, win_rate: 0, pf: 0 },
        run_time: "1.23s",
        skipped_stocks: [{ symbol: "BAD", error: "No data" }],
      }),
    } as Response);
    await runBacktest();
    expect(getLastBacktestRunCapture()).not.toBeNull();

    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        uuid: "abc-123",
        strategy: "orb",
        results: [],
        created_at: "2024-01-01T00:00:00Z",
      }),
    } as Response);
    const details = await fetchBacktestDetails("abc-123");

    expect(details).not.toBeNull();
    expect(getLastBacktestRunCapture()).toBeNull();
  });
});

describe("deleteBacktest", () => {
  it("sends DELETE and returns true on success", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
    } as Response);

    const result = await deleteBacktest("abc-123");

    expect(result).toBe(true);
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/backtest/history/abc-123"),
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("returns false when response not ok", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 404,
    } as Response);

    const result = await deleteBacktest("bad-uuid");

    expect(result).toBe(false);
  });

  it("returns false on error", async () => {
    mockedFetch.mockRejectedValue(new Error("Network error"));

    const result = await deleteBacktest("abc-123");

    expect(result).toBe(false);
  });
});

describe("queued backtest jobs", () => {
  it("startBacktestJob POSTs the run config to /api/backtest/jobs and returns the 202 envelope", async () => {
    mockedFetch.mockResolvedValue(jsonResponse({ job_id: "job-42", status: "queued" }, 202));

    const job = await startBacktestJob(true);

    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/backtest/jobs?include_chart_data=true"),
      expect.objectContaining({ method: "POST" }),
    );
    const [url, init] = mockedFetch.mock.calls[0];
    expect(url).not.toContain("/api/backtest/run");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body).toEqual({
      strategy: "orb_breakout",
      variation_id: 1,
      symbols: ["TATASTEEL", "INFY"],
      params: { or_minutes: 45 },
      days: 30,
      include_costs: true,
      save_to_history: true,
    });
    expect(job).toEqual({ job_id: "job-42", status: "queued" });
  });

  it("fetchBacktestJob GETs the encoded job id with the caller's abort signal", async () => {
    const frame = {
      status: "running",
      progress: { current: 1, total: 2, message: "Processing TATASTEEL" },
    };
    mockedFetch.mockResolvedValue(jsonResponse(frame));
    const controller = new AbortController();

    const result = await fetchBacktestJob("job 42", controller.signal);

    expect(result).toEqual(frame);
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/backtest/jobs/job%2042"),
      { signal: controller.signal },
    );
  });

  it("polls queued -> running -> completed at 1s and applies results, totals and chart_data", async () => {
    vi.useFakeTimers();
    const { setResults, setProgress, setChartDataBatch, setError } = await import("../state/backtest");
    const totals = {
      trades: 2, gross_pnl: 200, total_costs: 20, net_pnl: 180, win_rate: 100, pf: null,
    };
    const chartEntry = { pivot_levels: [{ price: 100 }], trades: [], orb_zones: [], week52_levels: [] };
    const frames = [
      { status: "queued", progress: 0, stage: "queued" },
      { status: "running", progress: 50, stage: "Processing TCS" },
      {
        status: "completed",
        progress: 100,
        stage: "completed",
        result: {
          results: [{ symbol: "TCS" }],
          totals,
          chart_data: { TCS: chartEntry },
          skipped_stocks: [{ symbol: "BAD", error: "No data" }],
          config: { symbols: ["TCS"], days: 30, params: {} },
          run_time: "1.23s",
        },
      },
    ];
    let statusCalls = 0;
    mockedFetch.mockImplementation(async (url) => {
      if (String(url).includes("/api/backtest/jobs?") && mockedFetch.mock.calls.length === 1) {
        return jsonResponse({ job_id: "job-1", status: "queued" }, 202);
      }
      return jsonResponse(frames[Math.min(statusCalls++, frames.length - 1)]);
    });

    const promise = runBacktest();
    await vi.advanceTimersByTimeAsync(0);

    const submitBody = JSON.parse((mockedFetch.mock.calls[0][1] as RequestInit).body as string);
    expect(submitBody.save_to_history).toBe(true);
    expect(statusCalls).toBe(1);
    expect(setProgress).toHaveBeenCalledWith({ current: 0, total: 100, message: "queued" });
    expect(isBacktestJobPolling()).toBe(true);

    await vi.advanceTimersByTimeAsync(BACKTEST_JOB_POLL_INTERVAL_MS);
    expect(statusCalls).toBe(2);
    expect(setProgress).toHaveBeenCalledWith({ current: 50, total: 100, message: "Processing TCS" });

    await vi.advanceTimersByTimeAsync(BACKTEST_JOB_POLL_INTERVAL_MS);
    const response = await promise;

    expect(statusCalls).toBe(3);
    expect(isBacktestJobPolling()).toBe(false);
    expect(setResults).toHaveBeenCalledWith(
      [{ symbol: "TCS" }],
      { ...totals, skipped_stocks: [{ symbol: "BAD", error: "No data" }] },
    );
    expect(setChartDataBatch).toHaveBeenCalledWith({ TCS: chartEntry });
    expect(response?.results).toEqual([{ symbol: "TCS" }]);
    expect(response?.skipped_stocks).toEqual([{ symbol: "BAD", error: "No data" }]);
    expect(setError).not.toHaveBeenCalledWith(expect.any(String));
  });

  it("cancelBacktestRun aborts an in-flight poll and writes no results or error", async () => {
    vi.useFakeTimers();
    const { setResults, setError } = await import("../state/backtest");
    let observedSignal: AbortSignal | undefined;
    let statusCalls = 0;
    mockedFetch.mockImplementation(async (url, init) => {
      if (String(url).includes("/api/backtest/jobs?")) {
        return jsonResponse({ job_id: "job-cancel", status: "queued" }, 202);
      }
      statusCalls += 1;
      if (statusCalls === 1) {
        return jsonResponse({ status: "running", progress: 40, stage: "Working" });
      }
      observedSignal = (init as RequestInit | undefined)?.signal ?? undefined;
      return new Promise((_resolve, reject) => {
        observedSignal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      }) as Promise<Response>;
    });

    const promise = runBacktest();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(BACKTEST_JOB_POLL_INTERVAL_MS);
    expect(statusCalls).toBe(2);
    expect(observedSignal?.aborted).toBe(false);

    cancelBacktestRun();
    expect(await promise).toBeNull();

    expect(observedSignal?.aborted).toBe(true);
    expect(isBacktestJobPolling()).toBe(false);
    expect(setResults).not.toHaveBeenCalled();
    expect(setError).not.toHaveBeenCalledWith(expect.any(String));
    await vi.advanceTimersByTimeAsync(3000);
    expect(statusCalls).toBe(2);
  });

  it("a newer run aborts the stale generation so its late job frame cannot overwrite results", async () => {
    vi.useFakeTimers();
    const { setResults } = await import("../state/backtest");
    let resolveRunA!: (response: Response) => void;
    let signalA: AbortSignal | undefined;
    let postCalls = 0;
    mockedFetch.mockImplementation(async (url, init) => {
      if (String(url).includes("/api/backtest/jobs?")) {
        postCalls += 1;
        if (postCalls === 1) {
          signalA = (init as RequestInit | undefined)?.signal ?? undefined;
          return new Promise<Response>((resolve) => { resolveRunA = resolve; });
        }
        return jsonResponse({ job_id: "job-B", status: "queued" }, 202);
      }
      if (String(url).endsWith("/job-B")) {
        const result = { results: [{ symbol: "B" }], totals: { trades: 1 }, chart_data: {} };
        return jsonResponse({ status: "completed", result });
      }
      // Late frame for the stale run A, ignoring the abort signal.
      return jsonResponse({
        status: "completed",
        result: { results: [{ symbol: "A" }], totals: { trades: 99 }, chart_data: {} },
      });
    });

    const runA = runBacktest();
    await vi.advanceTimersByTimeAsync(0);
    const runB = runBacktest();
    expect(await runB).not.toBeNull();
    expect(signalA?.aborted).toBe(true);

    resolveRunA(jsonResponse({ job_id: "job-A", status: "queued" }, 202));
    expect(await runA).toBeNull();
    await vi.advanceTimersByTimeAsync(3000);

    expect(setResults).toHaveBeenCalledTimes(1);
    expect(vi.mocked(setResults).mock.calls[0][0]).toEqual([{ symbol: "B" }]);
  });

  it("propagates a failed job frame and preserves BACKTEST_UPSTOX_ERROR_COPY", async () => {
    vi.useFakeTimers();
    const { setError, setResults } = await import("../state/backtest");
    mockedFetch.mockImplementation(async (url) =>
      String(url).includes("/api/backtest/jobs?")
        ? jsonResponse({ job_id: "job-fail", status: "queued" }, 202)
        : jsonResponse({ status: "failed", error: "Engine crashed while loading candles" }),
    );

    const promise = runBacktest();
    await vi.advanceTimersByTimeAsync(0);
    expect(await promise).toBeNull();

    expect(setError).toHaveBeenCalledWith("Engine crashed while loading candles");
    expect(setResults).not.toHaveBeenCalled();
    expect(isBacktestJobPolling()).toBe(false);
  });

  it("maps a credential failure on the job status frame to the actionable Upstox copy", async () => {
    vi.useFakeTimers();
    const { setError } = await import("../state/backtest");
    mockedFetch.mockImplementation(async (url) =>
      String(url).includes("/api/backtest/jobs?")
        ? jsonResponse({ job_id: "job-cred", status: "queued" }, 202)
        : jsonResponse({ status: "failed", error: "Upstox credential not configured" }),
    );

    const promise = runBacktest();
    await vi.advanceTimersByTimeAsync(0);
    expect(await promise).toBeNull();

    expect(setError).toHaveBeenCalledWith(BACKTEST_UPSTOX_ERROR_COPY);
  });

  it("propagates HTTP errors from job submission and status polling", async () => {
    const { setError } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: "Upstox API credentials not configured" }),
    } as Response);

    expect(await runBacktest()).toBeNull();
    expect(setError).toHaveBeenCalledWith(BACKTEST_UPSTOX_ERROR_COPY);
    expect(mockedFetch).toHaveBeenCalledTimes(1);

    mockedFetch.mockImplementation(async (url) =>
      String(url).includes("/api/backtest/jobs?")
        ? jsonResponse({ job_id: "job-http", status: "queued" }, 202)
        : { ok: false, status: 500, json: async () => ({ detail: "Worker lost" }) } as Response,
    );
    vi.useFakeTimers();
    const promise = runBacktest();
    await vi.advanceTimersByTimeAsync(0);
    expect(await promise).toBeNull();
    expect(setError).toHaveBeenCalledWith("Worker lost");
  });

  it("also accepts object-shaped progress frames from a status endpoint", async () => {
    vi.useFakeTimers();
    const { setProgress } = await import("../state/backtest");
    mockedFetch.mockImplementation(async (url) =>
      String(url).includes("/api/backtest/jobs?")
        ? jsonResponse({ job_id: "job-obj", status: "queued" }, 202)
        : jsonResponse({
            status: "running",
            progress: { current: 2, total: 4, message: "Loading SBILIFE" },
          }),
    );

    const promise = runBacktest();
    await vi.advanceTimersByTimeAsync(0);
    cancelBacktestRun();
    await promise;

    expect(setProgress).toHaveBeenCalledWith({
      current: 2,
      total: 4,
      message: "Loading SBILIFE",
    });
  });

  it("surfaces a 429 queue refusal with its Retry-After wait", async () => {
    const { setError } = await import("../state/backtest");
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 429,
      headers: { get: (name: string) => (name === "Retry-After" ? "10" : null) },
      json: async () => ({
        detail: "backtest job queue is full",
        code: "queue_full",
        queue_size: 4,
        max_queue: 4,
      }),
    } as unknown as Response);

    expect(await runBacktest()).toBeNull();
    expect(setError).toHaveBeenCalledWith("Backtest job queue is full. Try again in 10s.", 10_000);
  });

  it("falls back to the sync /run path when the job queue route is unavailable", async () => {
    const { setResults } = await import("../state/backtest");
    mockedFetch.mockImplementation(async (url) =>
      String(url).includes("/api/backtest/jobs")
        ? jsonResponse({ detail: "Not Found" }, 404, false)
        : jsonResponse({ results: [{ symbol: "SYNC" }], totals: { trades: 1 } }),
    );

    const response = await runBacktest();

    expect(mockedFetch.mock.calls[1][0]).toContain("/api/backtest/run?include_chart_data=true");
    expect(setResults).toHaveBeenCalledWith(
      [{ symbol: "SYNC" }],
      expect.objectContaining({ trades: 1 }),
    );
    expect(response?.results).toEqual([{ symbol: "SYNC" }]);
  });
});

describe("runPortfolioBacktest", () => {
  const payload = {
    strategy: "dd_dip_band",
    config: { strategy: "dd_dip_band", days: 2190, lookback_peak: 120 },
    results: [
      { symbol: "RELIANCE", net_pnl: 1200000, trades: 0, win_rate: 0, pf: null },
      { symbol: "TCS", net_pnl: 720000, trades: 0, win_rate: 0, pf: null },
    ],
    totals: {
      net_pnl: 19238955,
      win_rate: 58.4,
      trades: 412,
      pf: 1.85,
      sharpe_ratio: 2.09,
      max_drawdown: { abs_inr: 112000, pct: -11.18, peak_inr: 1000000 },
    },
    stats: { sharpe: 2.09, max_drawdown_pct: -11.18 },
    buy_hold: {
      net_pnl: 15096347,
      pct_return: 301.93,
      positive_symbols: 44,
      total_symbols: 50,
      per_symbol: [],
      capital_basis: "equal-weight NIFTY50 basket",
    },
    equity_curve: [
      { date: "2020-01-01", equity: 1000000, exposure: 1.0 },
      { date: "2026-01-01", equity: 29238955, exposure: 0.0 },
    ],
    portfolio_trades: [{ date: "2024-03-01", action: "CASH_SWITCH", exposure: 0 }],
    per_symbol: [
      { symbol: "RELIANCE", net_pnl: 1200000, contribution_pct: 6.24 },
      { symbol: "TCS", net_pnl: 720000, contribution_pct: 3.74 },
    ],
  };

  it("posts the portfolio-alpha request with days=2190 default and normalizes the full response", async () => {
    const { setResults, getBacktestState } = await import("../state/backtest");
    mockedFetch.mockResolvedValue(jsonResponse(payload));

    const result = await runPortfolioBacktest({
      strategy: "dd_dip_band",
      symbols: ["RELIANCE", "TCS"],
      params: { lookback_peak: 120, dd_low_pct: 2.0, dd_high_pct: 6.0, rebalance: "month_start" },
    });

    expect(mockedFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockedFetch.mock.calls[0];
    expect(url).toBe(`${API_BASE}/api/backtest/portfolio/run`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      strategy: "dd_dip_band",
      symbols: ["RELIANCE", "TCS"],
      days: getBacktestState().days,
      params: { lookback_peak: 120, dd_low_pct: 2.0, dd_high_pct: 6.0, rebalance: "month_start" },
    });
    expect(result?.results).toEqual(payload.results);
    expect(result?.totals.net_pnl).toBe(19238955);
    expect(result?.stats).toEqual(payload.stats);
    expect(result?.buy_hold?.net_pnl).toBe(15096347);
    expect(result?.equity_curve).toEqual(payload.equity_curve);
    expect(result?.portfolio_trades).toEqual(payload.portfolio_trades);
    expect(result?.per_symbol).toEqual(payload.per_symbol);
    expect(setResults).toHaveBeenCalledWith(
      payload.results,
      expect.objectContaining({
        net_pnl: 19238955,
        buy_hold: expect.objectContaining({ net_pnl: 15096347 }),
        portfolio_detail: expect.objectContaining({ strategy: "dd_dip_band" }),
      }),
    );
  });

  it("classifies portfolio-level alpha strategies only", async () => {
    const { isPortfolioAlphaStrategy } = await import("./backtest");
    expect(isPortfolioAlphaStrategy("dd_dip_band")).toBe(true);
    expect(isPortfolioAlphaStrategy("MOMENTUM12_ROTATION")).toBe(true);
    expect(isPortfolioAlphaStrategy("ema_cross")).toBe(false);
  });

  it("translates seeded causal param names onto backend canonical keys", async () => {
    const { portfolioRunParams } = await import("./backtest");
    expect(portfolioRunParams("dd_dip_band", {
      locked: true, timeframe: 1440, days: 2190,
      lookback_peak: 120, dd_low_pct: 2.0, dd_high_pct: 6.0, rebalance: "month_start",
    })).toEqual({ peak_window: 120, dip_low_pct: 2.0, dip_high_pct: 6.0, rebalance: "monthly" });
    expect(portfolioRunParams("momentum12_rotation", {
      locked: true, timeframe: 1440, days: 2190,
      lookback: 252, skip_recent: 5, rebalance_every: 5, top_k: 10,
    })).toEqual({ lookback_days: 252, skip_days: 5, rebalance_every: 5, top_k: 10 });
  });

  it("surfaces a non-ok portfolio response as an error without writing results", async () => {
    const { setError, setResults } = await import("../state/backtest");
    mockedFetch.mockResolvedValue(jsonResponse({ detail: "unknown strategy" }, 400, false));

    const result = await runPortfolioBacktest({ strategy: "dd_dip_band", symbols: ["RELIANCE"] });

    expect(result).toBeNull();
    expect(setError).toHaveBeenCalledWith("unknown strategy");
    expect(setResults).not.toHaveBeenCalled();
  });

  it("maps the backend portfolio metrics vocabulary onto summary-facing aliases", async () => {
    const { setResults } = await import("../state/backtest");
    mockedFetch.mockResolvedValue(jsonResponse({
      strategy: "dd_dip_band",
      config: { strategy: "dd_dip_band", days: 2190, symbol_count: 50, include_costs: true },
      results: [{ symbol: "RELIANCE", contribution_pnl: 1200000, contribution_pct: 6.24 }],
      totals: { total_pnl: 19238955, total_pnl_pct: 1923.9, sharpe_ratio: 2.09, max_drawdown_pct: -11.18, win_rate: 58.4, trades: 412 },
      stats: { total_pnl: 19238955, sharpe_ratio: 2.09, max_drawdown_pct: -11.18, switches: 6 },
      buy_hold: { total_pnl: 15096347, total_pnl_pct: 1509.6, sharpe_ratio: 1.7, max_drawdown_pct: -20.15, symbol_count: 50 },
      equity_curve: [{ date: "2020-01-01", equity: 1000000, benchmark_equity: 1000000, exposure: 1 }],
      portfolio_trades: [{ date: "2023-01-01", action: "switch", exposure_after: 0 }],
      per_symbol: { RELIANCE: { symbol: "RELIANCE", contribution_pnl: 1200000, contribution_pct: 6.24 } },
    }));

    const result = await runPortfolioBacktest({ strategy: "dd_dip_band", symbols: ["RELIANCE"] });

    expect(result?.totals.net_pnl).toBe(19238955);
    expect(result?.totals.net_pnl_pct).toBe(1923.9);
    expect(result?.buy_hold?.net_pnl).toBe(15096347);
    expect(result?.buy_hold?.pct_return).toBe(1509.6);
    expect(result?.buy_hold?.capital_basis).toContain("50 symbols");
    expect(result?.results[0].net_pnl).toBe(1200000);
    expect(result?.per_symbol[0].net_pnl).toBe(1200000);
    expect(result?.equity_curve[0].benchmark_equity).toBe(1000000);
    const storedTotals = vi.mocked(setResults).mock.calls[0][1];
    expect(storedTotals).toEqual(
      expect.objectContaining({
        portfolio_detail: expect.objectContaining({
          stats: expect.objectContaining({ sharpe_ratio: 2.09 }),
        }),
        buy_hold: expect.objectContaining({ net_pnl: 15096347 }),
      }),
    );
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../state/paperTrading", () => ({
  setPositions: vi.fn(),
  setPortfolio: vi.fn(),
  setLoading: vi.fn(),
  setError: vi.fn(),
  setupAutoRefresh: vi.fn(),
  stopAutoRefresh: vi.fn(),
  setBotStatus: vi.fn(),
  setBotSnapshot: vi.fn(),
  beginPaperTradingBatch: vi.fn(),
  endPaperTradingBatch: vi.fn(),
}));

vi.mock("../state/auth", () => ({
  apiFetch: vi.fn(),
}));

vi.mock("./paperTrading", () => ({
  fetchTrades: vi.fn(),
  refreshLiveData: vi.fn(),
}));

import { apiFetch } from "../state/auth";
import {
  setupAutoRefresh,
  stopAutoRefresh,
  setBotStatus,
  setPortfolio,
  setPositions,
  setBotSnapshot,
  setLoading,
} from "../state/paperTrading";
import { fetchTrades, refreshLiveData } from "./paperTrading";
import { describeNormalizeBotPortfolio, mockError } from "./apiTestMocks";
import {
  fetchPaperBotStatus,
  startPaperBot,
  stopPaperBot,
  initLiveAutoRefresh,
  initBotAutoRefresh,
  stopLiveAutoRefresh,
  fetchBotSummaries,
  listBots,
  getBot,
  startBot,
  stopBot,
  fetchBotPortfolio,
  fetchBotPositions,
  fetchBotScanItems,
  fetchBotStrategyPerformance,
  normalizeBotPortfolio,
  refreshBotLiveData,
} from "./botControlApi";

const mockedApiFetch = vi.mocked(apiFetch);
const mockFetchTrades = vi.mocked(fetchTrades);

beforeEach(() => {
  vi.clearAllMocks();
});

describeNormalizeBotPortfolio(normalizeBotPortfolio);

describe("fetchPaperBotStatus", () => {
  it("fetches and returns bot status on success", async () => {
    const mockStatus = { running: true, pid: 12345, log_file: "/var/log/bot.log" };
    mockedApiFetch.mockResolvedValue(mockStatus);

    const result = await fetchPaperBotStatus();

    expect(result).toEqual(mockStatus);
    expect(mockedApiFetch).toHaveBeenCalledWith("http://localhost:8765/api/paper/bot/status");
  });

  it("returns null on error", async () => {
    mockError(mockedApiFetch);

    const result = await fetchPaperBotStatus();

    expect(result).toBeNull();
  });
});

describe("startPaperBot", () => {
  it("starts bot and returns true on success", async () => {
    const mockResponse = { running: true, pid: 12345, log_file: "/var/log/bot.log" };
    mockedApiFetch.mockResolvedValue(mockResponse);

    const result = await startPaperBot();

    expect(result).toBe(true);
    expect(mockedApiFetch).toHaveBeenCalledWith("http://localhost:8765/api/paper/bot/start", {
      method: "POST",
    });
  });

  it("returns false on error", async () => {
    mockError(mockedApiFetch, "Failed to start");

    const result = await startPaperBot();

    expect(result).toBe(false);
  });
});

describe("stopPaperBot", () => {
  it("stops bot and returns true on success", async () => {
    const mockResponse = { running: false, pid: null, log_file: null };
    mockedApiFetch.mockResolvedValue(mockResponse);

    const result = await stopPaperBot();

    expect(result).toBe(true);
    expect(mockedApiFetch).toHaveBeenCalledWith("http://localhost:8765/api/paper/bot/stop", {
      method: "POST",
    });
  });

  it("returns false on error", async () => {
    mockError(mockedApiFetch, "Failed to stop");

    const result = await stopPaperBot();

    expect(result).toBe(false);
  });
});

describe("initLiveAutoRefresh & stopLiveAutoRefresh", () => {
  it("initLiveAutoRefresh calls setupAutoRefresh with correct interval", () => {
    initLiveAutoRefresh();

    expect(setupAutoRefresh).toHaveBeenCalledWith(refreshLiveData, 20000);
  });

  it("initBotAutoRefresh calls setupAutoRefresh with refreshBotLiveData wrapper and correct interval", () => {
    initBotAutoRefresh("bot-42");

    expect(setupAutoRefresh).toHaveBeenCalledTimes(1);
    expect(setupAutoRefresh).toHaveBeenCalledWith(expect.any(Function), 20000);

    const wrapperFn = (setupAutoRefresh as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(wrapperFn.toString()).toContain("refreshBotLiveData");
  });

  it("stopLiveAutoRefresh calls stopAutoRefresh", () => {
    stopLiveAutoRefresh();

    expect(stopAutoRefresh).toHaveBeenCalled();
  });
});

describe("fetchBotSummaries", () => {
  it("returns bot summaries array on success", async () => {
    const summaries = [
      { bot_id: "1", name: "Bot1" },
      { bot_id: "2", name: "Bot2" },
    ];
    mockedApiFetch.mockResolvedValue(summaries);

    const result = await fetchBotSummaries();

    expect(result).toEqual(summaries);
    expect(mockedApiFetch).toHaveBeenCalledWith("http://localhost:8765/api/bots/summary");
  });

  it("returns empty array on error", async () => {
    mockError(mockedApiFetch);

    const result = await fetchBotSummaries();

    expect(result).toEqual([]);
  });
});

describe("listBots", () => {
  it("returns bots array on success", async () => {
    const bots = [{ bot_id: "1" }, { bot_id: "2" }];
    mockedApiFetch.mockResolvedValue(bots);

    const result = await listBots();

    expect(result).toEqual(bots);
    expect(mockedApiFetch).toHaveBeenCalledWith("http://localhost:8765/api/bots");
  });

  it("returns empty array on error", async () => {
    mockError(mockedApiFetch);

    const result = await listBots();

    expect(result).toEqual([]);
  });
});

describe("getBot", () => {
  it("returns bot details on success", async () => {
    const bot = { bot_id: "1", name: "Test Bot" };
    mockedApiFetch.mockResolvedValue(bot);

    const result = await getBot("1");

    expect(result).toEqual(bot);
    expect(mockedApiFetch).toHaveBeenCalledWith("http://localhost:8765/api/bots/1", expect.objectContaining({}));
  });

  it("returns null on error", async () => {
    mockError(mockedApiFetch, "Not found");

    const result = await getBot("999");

    expect(result).toBeNull();
  });
});

describe("startBot", () => {
  it("starts bot and returns success with data", async () => {
    const response = {
      success: true,
      pid: 12345,
      log_file: "/var/log/bot.log",
      message: "Started",
    };
    mockedApiFetch.mockResolvedValue(({ pid: 12345, log_file: "/var/log/bot.log", message: "Started" }));

    const result = await startBot("bot-123");

    expect(result).toEqual(response);
    expect(mockedApiFetch).toHaveBeenCalledWith("http://localhost:8765/api/bots/bot-123/start", {
      method: "POST",
    });
  });

  it("returns failure on error", async () => {
    mockError(mockedApiFetch, "Failed to start");

    const result = await startBot("bot-123");

    expect(result.success).toBe(false);
    expect(result.message).toContain("Failed to start");
  });
});

describe("stopBot", () => {
  it("stops bot and returns success", async () => {
    const response = { success: true, message: "Stopped" };
    mockedApiFetch.mockResolvedValue(({ message: "Stopped" }));

    const result = await stopBot("bot-123");

    expect(result).toEqual(response);
    expect(mockedApiFetch).toHaveBeenCalledWith("http://localhost:8765/api/bots/bot-123/stop", {
      method: "POST",
    });
  });

  it("returns failure on error", async () => {
    mockError(mockedApiFetch, "Failed to stop");

    const result = await stopBot("bot-123");

    expect(result.success).toBe(false);
  });
});

describe("fetchBotPortfolio", () => {
  it("returns portfolio data on success", async () => {
    const portfolio = {
      bot_id: "1",
      portfolio: { total_value: 100000 },
      positions: [],
      strategies: {},
    };
    mockedApiFetch.mockResolvedValue(portfolio);

    const result = await fetchBotPortfolio("1");

    expect(result).toEqual(portfolio);
    expect(mockedApiFetch).toHaveBeenCalledWith("http://localhost:8765/api/bots/1/portfolio", expect.objectContaining({}));
  });

  it("returns null on error", async () => {
    mockError(mockedApiFetch);

    const result = await fetchBotPortfolio("1");

    expect(result).toBeNull();
  });
});

describe("fetchBotPositions", () => {
  it("fetches all positions without filter", async () => {
    const response = { positions: [{ symbol: "TATASTEEL" }], count: 1 };
    mockedApiFetch.mockResolvedValue(response);

    const result = await fetchBotPositions("bot-1");

    expect(result).toEqual(response.positions);
    expect(mockedApiFetch).toHaveBeenCalledWith("http://localhost:8765/api/bots/bot-1/positions", expect.objectContaining({}));
  });

  it("adds strategy_id query param when provided", async () => {
    mockedApiFetch.mockResolvedValue(({ positions: [], count: 0 }));

    await fetchBotPositions("bot-1", "strategy-1");

    const calledUrl = mockedApiFetch.mock.calls[0][0] as string;
    expect(calledUrl).toContain("strategy_id=strategy-1");
  });

  it("returns empty array on error", async () => {
    mockError(mockedApiFetch);

    const result = await fetchBotPositions("bot-1");

    expect(result).toEqual([]);
  });
});

describe("fetchBotScanItems", () => {
  it("fetches scan items and timestamp", async () => {
    const response = { scan_items: [{ symbol: "INFY" }], timestamp: "2026-08-04T11:00:00+05:30" };
    mockedApiFetch.mockResolvedValue(response);

    const result = await fetchBotScanItems("bot-1");

    expect(result).toEqual({ items: response.scan_items, timestamp: response.timestamp });
    expect(mockedApiFetch).toHaveBeenCalledWith("http://localhost:8765/api/bots/bot-1/scan", expect.objectContaining({}));
  });

  it("returns empty items and null timestamp when scan_items missing", async () => {
    mockedApiFetch.mockResolvedValue({});

    const result = await fetchBotScanItems("bot-1");

    expect(result).toEqual({ items: [], timestamp: null });
  });

  it("adds strategy_id query param when provided", async () => {
    mockedApiFetch.mockResolvedValue(({ scan_items: [] }));

    await fetchBotScanItems("bot-1", "strategy-1");

    const calledUrl = mockedApiFetch.mock.calls[0][0] as string;
    expect(calledUrl).toContain("strategy_id=strategy-1");
  });

  it("returns empty items and null timestamp on error", async () => {
    mockError(mockedApiFetch);

    const result = await fetchBotScanItems("bot-1");

    expect(result).toEqual({ items: [], timestamp: null });
  });
});

describe("fetchBotStrategyPerformance", () => {
  it("fetches performance with default includeTest=true", async () => {
    const perf = { bot_id: "1", strategies: [{ id: "orb", pnl: 1000 }] };
    mockedApiFetch.mockResolvedValue(perf);

    const result = await fetchBotStrategyPerformance("bot-1");

    expect(result).toEqual(perf);
    expect(mockedApiFetch).toHaveBeenCalledWith(
      "http://localhost:8765/api/bots/bot-1/strategy-performance",
    );
  });

  it("omits include_test param when true", async () => {
    mockedApiFetch.mockResolvedValue(({}));

    await fetchBotStrategyPerformance("bot-1", true);

    const calledUrl = mockedApiFetch.mock.calls[0][0] as string;
    expect(calledUrl).not.toContain("include_test");
  });

  it("adds include_test=false when false", async () => {
    mockedApiFetch.mockResolvedValue(({}));

    await fetchBotStrategyPerformance("bot-1", false);

    const calledUrl = mockedApiFetch.mock.calls[0][0] as string;
    expect(calledUrl).toContain("include_test=false");
  });

  it("returns null on error", async () => {
    mockError(mockedApiFetch);

    const result = await fetchBotStrategyPerformance("bot-1");

    expect(result).toBeNull();
  });
});

describe("refreshBotLiveData", () => {
  function queueTwoBotsMockResponses(): void {
    mockedApiFetch
      .mockResolvedValueOnce(({ running: true, pid: 111 }))
      .mockResolvedValueOnce(({ portfolio: { total_value: 100, initial_capital: 100 }, watchlist: ["BOT1"] }))
      .mockResolvedValueOnce(({ positions: [{ symbol: "BOT1_POS", side: "BUY" }] }))
      .mockResolvedValueOnce(({ scan_items: [{ symbol: "BOT1_SCAN" }] }))
      .mockResolvedValueOnce(({ running: true, pid: 222 }))
      .mockResolvedValueOnce(({ portfolio: { total_value: 200, initial_capital: 200 }, watchlist: ["BOT2"] }))
      .mockResolvedValueOnce(({ positions: [{ symbol: "BOT2_POS", side: "BUY" }] }))
      .mockResolvedValueOnce(({ scan_items: [{ symbol: "BOT2_SCAN" }] }));
  }

  it("refreshes all bot data and updates state", async () => {
    const scanTimestamp = "2026-08-04T11:00:00+05:30";
    mockedApiFetch
      .mockResolvedValueOnce(({ running: true, pid: 12345, log_file: "test.log" }))
      .mockResolvedValueOnce(({
          portfolio: { total_value: 100000, initial_capital: 100000 },
          watchlist: ["RELIANCE", "INFY"],
        }))
      .mockResolvedValueOnce(({ positions: [{ symbol: "TATASTEEL", side: "BUY" }] }))
      .mockResolvedValueOnce(({ scan_items: [{ symbol: "INFY" }], timestamp: scanTimestamp }));

    await refreshBotLiveData("bot-1");

    expect(setBotStatus).toHaveBeenCalledWith(true, 12345, null);
    expect(setPortfolio).toHaveBeenCalled();
    expect(setPositions).toHaveBeenCalledWith([
      expect.objectContaining({ symbol: "TATASTEEL", side: "BUY" }),
    ]);
    expect(setBotSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        timestamp: scanTimestamp,
        watchlist: ["RELIANCE", "INFY"],
        open_positions: ["TATASTEEL"],
        scan_items: [{ symbol: "INFY" }],
      }),
    );
  });

  it("falls back to browser timestamp when backend timestamp missing", async () => {
    mockedApiFetch
      .mockResolvedValueOnce(({ running: true }))
      .mockResolvedValueOnce(({ portfolio: { total_value: 1, initial_capital: 1 }, watchlist: [] }))
      .mockResolvedValueOnce(({ positions: [] }))
      .mockResolvedValueOnce(({ scan_items: [], timestamp: null }));

    await refreshBotLiveData("bot-1");

    const snapshot = vi.mocked(setBotSnapshot).mock.calls[0][0];
    expect(snapshot?.timestamp).toEqual(expect.any(String));
  });

  it("does not throw when individual APIs return null/empty", async () => {
    mockedApiFetch
      .mockResolvedValueOnce(({ running: false }))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(({ positions: [] }))
      .mockResolvedValueOnce(({ scan_items: [] }));

    await expect(refreshBotLiveData("bot-1")).resolves.not.toThrow();

    // State should still be set appropriately
    expect(setBotStatus).toHaveBeenCalledWith(false, null, null);
    expect(setPortfolio).not.toHaveBeenCalled(); // because portfolioData is null
    expect(setLoading).toHaveBeenCalledWith(false);
  });

  it("updates scan snapshot even when portfolio fetch fails", async () => {
    const scanTimestamp = "2026-08-04T11:00:00+05:30";
    mockedApiFetch
      .mockResolvedValueOnce(({ running: true }))
      .mockResolvedValueOnce(null) // portfolio fails
      .mockResolvedValueOnce(({ positions: [{ symbol: "TATASTEEL", side: "BUY" }] }))
      .mockResolvedValueOnce(({ scan_items: [{ symbol: "INFY" }], timestamp: scanTimestamp }));

    await refreshBotLiveData("bot-1");

    expect(setPortfolio).not.toHaveBeenCalled();
    expect(setBotSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        timestamp: scanTimestamp,
        scan_items: [{ symbol: "INFY" }],
        open_positions: ["TATASTEEL"],
      }),
    );
  });

  async function runRefresh(positions: any[], portfolio: any = {}) {
    mockedApiFetch
      .mockResolvedValueOnce(({ running: true }))
      .mockResolvedValueOnce(({ portfolio, watchlist: [] }))
      .mockResolvedValueOnce(({ positions }))
      .mockResolvedValueOnce(({ scan_items: [] }));
    await refreshBotLiveData("bot-1");
    return vi.mocked(setPositions).mock.calls[0][0] as any[];
  }

  it("uses backend daily fields verbatim and never fetches trades for the portfolio", async () => {
    await runRefresh([], {
      initial_capital: 100000,
      unrealized_pnl: 2000,
      unrealized_pnl_net: 1700,
      realized_pnl_today_net: 800,
      realized_pnl: 5000,
      total_value: 120000,
      daily_pnl: 2600,
      daily_pnl_pct: 2.0,
      day_start_total_value: 117400,
    });

    expect(mockFetchTrades).not.toHaveBeenCalled();
    expect(setPortfolio).toHaveBeenCalledWith(
      expect.objectContaining({
        daily_pnl: 2600,
        daily_pnl_pct: 2.0,
        day_start_total_value: 117400,
        realized_pnl_today_net: 800,
        unrealized_pnl_net: 1700,
      }),
    );
  });

  it("preserves a legit backend zero pnl instead of recomputing", async () => {
    const [pos] = await runRefresh([
      {
        symbol: "ZERO",
        side: "BUY",
        quantity: 10,
        entry_price: 100,
        current_price: 110,
        unrealized_pnl: 0,
        unrealized_pnl_pct: 0,
        strategy_id: 1,
      },
    ]);

    expect(pos.pnl).toBe(0);
    expect(pos.pnl_pct).toBe(0);
  });

  it("maps pnl/pnl_pct from backend unrealized fields and carries the net alias", async () => {
    const [pos] = await runRefresh([
      {
        symbol: "NET",
        side: "BUY",
        quantity: 10,
        entry_price: 100,
        current_price: 110,
        pnl_net_unrealized: 85,
        pnl_gross: 100,
        costs_est_entry: 15,
        unrealized_pnl: 100,
        unrealized_pnl_pct: 10,
        lot_size: 50,
        qty_units: 10,
        strategy_id: 1,
      },
    ]);

    expect(pos.pnl).toBe(100);
    expect(pos.pnl_pct).toBe(10);
    expect(pos.pnl_net_unrealized).toBe(85);
    expect(pos.pnl_gross).toBe(100);
    expect(pos.costs_est_entry).toBe(15);
    expect(pos.lot_size).toBe(50);
    expect(pos.qty_units).toBe(10);
  });

  it("recomputes only when backend pnl fields are missing (net of costs, incl. short)", async () => {
    const mapped = await runRefresh([
      {
        symbol: "LONGFB",
        side: "BUY",
        quantity: 10,
        entry_price: 100,
        current_price: 110,
        costs_est_entry: 15,
        strategy_id: 1,
      },
      {
        symbol: "SHORTFB",
        side: "SELL",
        quantity: 4,
        entry_price: 200,
        current_price: 190,
        costs_est_entry: 10,
        strategy_id: 1,
      },
    ]);

    expect(mapped[0]).toEqual(
      expect.objectContaining({
        pnl: 100,
        pnl_pct: 10,
        pnl_gross: 100,
        pnl_net_unrealized: 85,
        lot_size: null,
        qty_units: null,
      }),
    );
    expect(mapped[1]).toEqual(
      expect.objectContaining({ pnl: 40, pnl_pct: 5, pnl_gross: 40, pnl_net_unrealized: 30 }),
    );
  });

  it("ignores stale responses when newer request started before first completed", async () => {
    // Setup mocks for Bot 1 (will be stale) and Bot 2 (winner)
    queueTwoBotsMockResponses();

    vi.clearAllMocks();

    // Restore mock implementations: Bot 1 (4 calls) + Bot 2 (4 calls)
    queueTwoBotsMockResponses();

    // Fire bot-1 without await, then await bot-2
    refreshBotLiveData("bot-1");
    await refreshBotLiveData("bot-2");

    // Bot 1's response should be stale — verify only Bot 2's state was applied
    const loadingFalse = vi.mocked(setLoading).mock.calls.filter(c => c[0] === false);
    expect(loadingFalse).toHaveLength(1);

    const portfolioCalls = vi.mocked(setPortfolio).mock.calls;
    expect(portfolioCalls).toHaveLength(1);
    expect(portfolioCalls[0][0]?.initial_capital).toBe(200);

    const posCalls = vi.mocked(setPositions).mock.calls;
    expect(posCalls).toHaveLength(1);
    expect(posCalls[0][0][0].symbol).toBe("BOT2_POS");
  });
});

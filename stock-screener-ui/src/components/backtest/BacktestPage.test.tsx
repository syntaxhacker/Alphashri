// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import type { Trade } from "../../types/backtest";

interface SortEntry {
  id: string;
  desc: boolean;
}

// Seed/prefs writes are observable through the mocked useTablePrefs hook.
const prefsMock = vi.hoisted(() => ({
  ids: [] as string[],
  setPrefs: null as ((next: { sorting: SortEntry[]; order: string[]; hidden: string[] }) => void) | null,
  sortingCalls: [] as SortEntry[][],
}));

vi.mock("../common/useTablePrefs", async () => {
  const { createSignal } = await import("solid-js");
  const [get, set] = createSignal<{ sorting: SortEntry[]; order: string[]; hidden: string[] }>({
    sorting: [],
    order: [],
    hidden: [],
  });
  prefsMock.setPrefs = set;
  return {
    useTablePrefs: (tableId: string) => {
      prefsMock.ids.push(tableId);
      return {
        prefs: () => get(),
        hydrated: () => true,
        status: () => "ready",
        error: () => null,
        setSorting: (next: SortEntry[]) => {
          prefsMock.sortingCalls.push(next);
        },
        setColumnPrefs: () => {},
        retry: () => {},
      };
    },
  };
});

// Render-count probes: one entry per reactive re-run of the mocked children,
// so a store notify that touches no slice they read must add no entries.
const resultsTable = vi.hoisted(() => ({ renders: 0 }));

// A probe for the props the page hands to the Config form.
const configProbe = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>> }));

// A probe for the props the page hands to the unified (prop-sorted) table.
const tradeTable = vi.hoisted(() => ({
  props: [] as Array<{
    sortColumn: string;
    sortDirection: string;
    onSort: (col: string) => void;
    symbol?: string;
    tradesCount?: number;
    includeCosts?: boolean;
    onPickSymbol?: () => void;
  }>,
}));

vi.mock("./index", async (importOriginal) => {
  const { createEffect } = await import("solid-js");
  const actual = await importOriginal<typeof import("./index")>();
  return {
    BacktestConfig: (props: Record<string, unknown>) => {
      configProbe.props.push(props);
      return <input data-testid="symbol-multiselect" />;
    },
    BacktestProgress: () => null,
    BacktestSummary: (props: { totals?: { portfolio_detail?: unknown } | null }) =>
      props.totals?.portfolio_detail ? <actual.BacktestSummary {...(props as never)} /> : null,
    BacktestResultsTable: (props: { results?: Array<{ symbol: string; trades?: number }> }) => {
      const el = document.createElement("div");
      el.setAttribute("data-testid", "results-table-probe");
      createEffect(() => {
        resultsTable.renders += 1;
        el.textContent = (props.results ?? []).map((r) => r.symbol).join(",");
      });
      return el;
    },
    BacktestHistory: (props: { active?: boolean; onLoad?: (savedAt?: string | null) => void }) => {
      const el = document.createElement("div");
      el.setAttribute("data-testid", "history-tab-probe");
      el.setAttribute("data-active", props.active ? "true" : "false");
      const load = document.createElement("button");
      load.setAttribute("data-testid", "probe-history-load");
      load.textContent = "Load saved backtest";
      load.addEventListener("click", () => props.onLoad?.("2026-11-10T10:30:00.000Z"));
      el.appendChild(load);
      return el;
    },
  };
});

// The ledger is lazy in the page now, so it is mocked at its own module path
// (a barrel mock no longer intercepts the dynamic import).
vi.mock("./TradeHistoryTable", async () => {
  const { createEffect } = await import("solid-js");
  return {
    TradeHistoryTable: (props: {
      sortColumn: string;
      sortDirection: string;
      onSort: (col: string) => void;
      onRowClick?: (tradeNumber: number) => void;
      onClose?: () => void;
      onPickSymbol?: () => void;
      symbol?: string;
      trades?: unknown[];
      includeCosts?: boolean;
    }) => {
      createEffect(() => {
        tradeTable.props.push({
          sortColumn: props.sortColumn,
          sortDirection: props.sortDirection,
          onSort: props.onSort,
          onRowClick: props.onRowClick,
          symbol: props.symbol,
          tradesCount: props.trades?.length,
          includeCosts: props.includeCosts,
          onPickSymbol: props.onPickSymbol,
        });
      });
      const el = document.createElement("div");
      el.setAttribute("data-testid", "trade-table-probe");
      const button = document.createElement("button");
      button.setAttribute("data-testid", "probe-sort-entry-price");
      button.textContent = "sort entry_price";
      button.addEventListener("click", () => props.onSort("entry_price"));
      el.appendChild(button);
      const closeButton = document.createElement("button");
      closeButton.setAttribute("data-testid", "probe-close-trades");
      closeButton.textContent = "close trades";
      closeButton.addEventListener("click", () => props.onClose?.());
      el.appendChild(closeButton);
      const rowButton = document.createElement("button");
      rowButton.setAttribute("data-testid", "probe-trade-row");
      rowButton.textContent = "select trade 1";
      rowButton.addEventListener("click", () => props.onRowClick?.(1));
      el.appendChild(rowButton);
      return el;
    },
  };
});

vi.mock("../../api/backtest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/backtest")>();
  return {
    ...actual,
    runBacktest: vi.fn(),
    runPortfolioBacktest: vi.fn(),
    fetchStrategies: vi.fn(async () => {}),
    fetchVariations: vi.fn(async () => {}),
    fetchChartData: vi.fn(async () => {}),
    fetchProgress: vi.fn(async () => null),
    getLastBacktestRunCapture: vi.fn(() => null),
    isBacktestJobPolling: vi.fn(() => false),
  };
});

vi.mock("../../state/holidays", () => ({
  getHolidayState: () => ({ holidays: [] }),
  subscribeToHolidays: () => () => {},
  loadHolidays: vi.fn(),
}));

vi.mock("./BacktestChart", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./BacktestChart")>();
  const { createEffect } = await import("solid-js");
  return {
    // Keep the real data helpers (mapTrades, candlePriceSpan, dedupeNearLevels)
    // so the per-trade chart list renders the same rows it does in the app.
    ...actual,
    zoomToTrade: vi.fn(),
    BacktestChart: (props: {
      symbol: string;
      strategyId?: string | null;
      highlightedTradeId?: number | null;
      isLoading?: boolean;
    }) => {
      const el = document.createElement("div");
      el.setAttribute("data-testid", "echarts-container");
      createEffect(() => {
        el.setAttribute("data-symbol", props.symbol);
        el.setAttribute("data-strategy", props.strategyId ?? "");
        el.setAttribute("data-loading", props.isLoading ? "true" : "false");
        el.setAttribute(
          "data-highlighted-trade",
          props.highlightedTradeId == null ? "" : String(props.highlightedTradeId),
        );
      });
      return el;
    },
  };
});

// The per-trade list renders a chart per mounted row; stub the heavy
// lightweight-charts wrapper so windowing is what the test measures.
vi.mock("../chart/TradingViewChart", () => ({
  TradingViewChart: (props: { candles?: unknown[]; markLines?: unknown[] }) => (
    <div
      data-testid="tv"
      data-candle-count={props.candles?.length ?? 0}
      data-marklines={JSON.stringify(props.markLines ?? [])}
    />
  ),
}));

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ user: { initial_capital: 100_000 } }),
}));

import { BacktestPage, formatHistorySavedAt, sortResults } from "./BacktestPage";
import { BacktestConfig as RealBacktestConfig } from "./BacktestConfig";
import { decodeConfig } from "./useBacktestQueryParams";
import { BACKTEST_UNIVERSES } from "../../config/backtestUniverses";
import {
  DEFAULT_DAYS,
  backtestConfigSignature,
  getBacktestState,
  resetBacktestState,
  setDays,
  setIncludeCosts,
  setParams,
  setSelectedSymbols,
  setSelectedStrategy,
  setSelectedVariationId,
  setSelectedVariation,
  setTradeHistory,
  setResults,
  setChartDataBatch,
  setStrategies,
  setRunning,
  setProgress,
  setError,
  setVariations,
  isLockedVariation,
} from "../../state/backtest";
import {
  fetchChartData,
  fetchProgress,
  fetchStrategies,
  fetchVariations,
  getLastBacktestRunCapture,
  isBacktestJobPolling,
  runBacktest,
  runPortfolioBacktest,
} from "../../api/backtest";
import { loadHolidays } from "../../state/holidays";
import { compressToEncodedURIComponent } from "lz-string";

function makeTrade(): Trade {
  return {
    entry_price: 100,
    exit_price: 110,
    entry_time: "2025-06-15T09:30:00Z",
    exit_time: "2025-06-15T10:45:00Z",
    quantity: 10,
    gross_pnl: 100,
    gross_pnl_pct: 1,
    trading_costs: 5,
    net_pnl: 95,
    net_pnl_pct: 0.95,
    exit_reason: "TP",
    hold_duration_minutes: 75,
    date: "2025-06-15",
  };
}

function mountPage(openTrades = false) {
  const result = render(() => (
    <UIProvider>
      <BacktestPage />
    </UIProvider>
  ));
  // The stage mounts one body at a time: tests that need the Trades body select
  // its tab explicitly (the tab test id keeps the old panel-toggle name).
  if (openTrades) {
    const toggle = screen.queryByTestId("panel-toggle-trades");
    if (toggle) fireEvent.click(toggle);
  }
  return result;
}

type StageId = "chart" | "results" | "trades" | "edge" | "robustness";

function openStage(id: StageId) {
  fireEvent.click(screen.getByTestId(`panel-toggle-${id}`));
}

function chartDataFor(symbol: string) {
  const trade = {
    side: "LONG", entry_price: 100, exit_price: 110, quantity: 1,
    gross_pnl: 10, gross_pnl_pct: 1, trading_costs: 1, net_pnl: 9,
    net_pnl_pct: 1, exit_reason: "TP", hold_duration_minutes: 10,
    entry_time: "2025-06-15T09:30:00Z", exit_time: "2025-06-15T10:00:00Z",
  };
  return {
    symbol,
    timeframe: 1440,
    candles: [],
    trades: [{ type: "entry", trade_id: 1, time: trade.entry_time, date: "2025-06-15", trade }],
    orb_zones: [],
    pivot_levels: [],
    week52_levels: [],
    date_range: { start: "2025-06-15", end: "2025-06-15" },
    total_candles: 0,
    total_trades: 1,
  };
}

function manyTradeChartData(symbol: string, count: number) {
  const base = chartDataFor(symbol);
  const trades = Array.from({ length: count }, (_, i) => i + 1).map((id) => ({
    trade_id: id,
    type: "entry" as const,
    time: "2025-06-15T09:30:00Z",
    date: "2025-06-15",
    price: 100,
    marker: { symbol: "triangle", color: "#00f", size: 10 },
    trade: {
      side: "LONG", entry_price: 100, exit_price: 110, quantity: 1,
      gross_pnl: 10, gross_pnl_pct: 1, trading_costs: 1, net_pnl: 9,
      net_pnl_pct: 1, exit_reason: "TP", hold_duration_minutes: 10,
      entry_time: "2025-06-15T09:30:00Z", exit_time: "2025-06-15T10:00:00Z",
    },
  }));
  return { ...base, trades, total_trades: count };
}

function seedTwoSymbolResults() {
  setResults(
    [
      { symbol: "NETWEB", net_pnl: -10, trades: 1, win_rate: 0, pf: 0 },
      { symbol: "SBILIFE", net_pnl: 20, trades: 1, win_rate: 100, pf: 2 },
    ] as never,
    { net_pnl: 10, total_costs: 1, win_rate: 50, trades: 2, gross_pnl: 11 } as never,
  );
  setChartDataBatch({
    NETWEB: chartDataFor("NETWEB"),
    SBILIFE: chartDataFor("SBILIFE"),
  } as never);
}

const lastProps = () => tradeTable.props[tradeTable.props.length - 1];
const seed = (sorting: SortEntry[]) =>
  prefsMock.setPrefs?.({ sorting, order: [], hidden: [] });

const setUrl = (search: string) => {
  window.history.replaceState(null, "", `/backtest${search}`);
};
const encodedP = (raw: unknown) =>
  `?p=${compressToEncodedURIComponent(JSON.stringify(raw))}`;
const ORB_VARIATION = {
  id: "orb-template",
  internal_id: 1,
  name: "ORB Template",
  strategy_type: "orb",
  description: "",
  is_template: true,
  is_default: true,
};

// Percent-encoded shared link: synthetic locked variation "42" + all 50
// NIFTY50 symbols, whose lz-string form contains '+'.
const LOCKED_SHARED_P =
  "N4IgbiBcICwEwgDQgM5RAUwLYEMD6AxgE4D2KayAnlANogCCAIvQHICSAoiwCpIPPsACgHkAStwDKfeiIAys4QAlhEwdIltWg%2Bmx7SAGmwkAhVgGk%2BxiR0v0AUvYC09AKrdhtuwDFdrAMI2yKYO3roSAGqWHLKWivTimuIxyH5sgrL0fH7C9LK6jJp8jKKiHIyMAJp8HGx%2BihyiALLCvMgc3A0suXwA4qL0Go18in6yHXXDjF5%2BpiwWyIpTo2xegSCK%2BbnZw-ku7LLhony1J7PzIGzcfscsXlXI%2BWw9Hsh2EgDqEh3RfHZswj4WHwzC16GYznwxnxGgAyIbIRrxNxsaH0fT1XLcRR8HiCa7IFgcL6yGosRh8YQsHr4kAid4NPpscnIUp5fxrExsPKrPgSRSiNj9RqA3nGXS8vaCOJNTLIK5SOX0bj0bIsCQueEgbiNQSRRXKr4cH5yjh1TXcS6sPjcUp6ZAuMb9AKNbYAXQAvkA";

const LOCKED_STRATEGIES = [
  { id: "orb", name: "Opening Range Breakout", description: "", params: [] },
  { id: "ema_cross", name: "EMA Crossover", description: "", params: [] },
];

const LOCKED_VARIATION = {
  id: "a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
  internal_id: 42,
  name: "Locked EMA 9/21 (1:2)",
  strategy_type: "EMA_CROSS",
  description: "Locked EMA 9/21 1:2 variation",
  is_template: false,
  is_active: true,
  is_default: false,
  ema_fast_period: 9,
  ema_slow_period: 21,
  sl_pct: 1.0,
  tp_pct: 2.0,
  enable_shorts: false,
  params_json: {
    risk_reward: "1:2",
    min_day_return_pct: 1.0,
    exit_on_reverse_cross: false,
    trail_arm_pct: 0.2,
    trail_giveback_pct: 0.1,
    timeframe: 5,
    trade_size: 100,
    cooldown_bars: 3,
    capital: 100000,
    locked: true,
  },
};

const LOCKED_VARIATIONS = [
  ORB_VARIATION,
  {
    id: "810a61e5-60ee-4ae4-ac7b-320863b108dc",
    internal_id: 9,
    name: "EMA 9/21 Cross Template",
    strategy_type: "EMA_CROSS",
    description: "",
    is_template: true,
    is_default: false,
    ema_fast_period: 9,
    ema_slow_period: 21,
  },
  LOCKED_VARIATION,
];

beforeAll(() => {
  // happy-dom's IntersectionObserver never fires, which keeps per-trade charts
  // unmounted; report every row visible so markLines can be asserted.
  class ImmediateIO {
    cb: IntersectionObserverCallback;
    constructor(cb: IntersectionObserverCallback) { this.cb = cb; }
    observe(el: Element) {
      this.cb([{ isIntersecting: true, target: el } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    disconnect() {}
    unobserve() {}
    takeRecords() { return []; }
    root = null; rootMargin = ""; thresholds = [];
  }
  vi.stubGlobal("IntersectionObserver", ImmediateIO);
});

beforeEach(() => {
  localStorage.clear();
  prefsMock.ids.length = 0;
  prefsMock.sortingCalls.length = 0;
  tradeTable.props.length = 0;
  configProbe.props.length = 0;
  resultsTable.renders = 0;
  seed([]);
  setUrl("");
  resetBacktestState();
  setTradeHistory([makeTrade()], "TEST");
  vi.mocked(isBacktestJobPolling).mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setUrl("");
});

describe("BacktestPage trade-history sort persistence", () => {
  it("hydrates a single saved sort entry into sortColumn/sortDirection", async () => {
    seed([{ id: "net_pnl", desc: false }]);
    mountPage(true);

    await waitFor(() => {
      expect(lastProps()?.sortColumn).toBe("net_pnl");
      expect(lastProps()?.sortDirection).toBe("asc");
    });
    expect(prefsMock.ids).toContain("backtest.trades");
    // Hydration must never echo back as a write.
    expect(prefsMock.sortingCalls).toHaveLength(0);
  });

  it("writes the new {id,desc} pair when a different column is sorted", async () => {
    seed([{ id: "net_pnl", desc: false }]);
    mountPage(true);
    await waitFor(() => expect(lastProps()?.sortColumn).toBe("net_pnl"));

    fireEvent.click(screen.getByTestId("probe-sort-entry-price"));

    await waitFor(() => {
      expect(prefsMock.sortingCalls.at(-1)).toEqual([{ id: "entry_price", desc: true }]);
    });
    expect(lastProps()?.sortColumn).toBe("entry_price");
    expect(lastProps()?.sortDirection).toBe("desc");
  });

  it("toggles direction (and persists the flipped desc flag) on the same column", async () => {
    seed([{ id: "entry_price", desc: true }]);
    mountPage(true);
    await waitFor(() => expect(lastProps()?.sortDirection).toBe("desc"));

    fireEvent.click(screen.getByTestId("probe-sort-entry-price"));

    await waitFor(() => {
      expect(prefsMock.sortingCalls.at(-1)).toEqual([{ id: "entry_price", desc: false }]);
    });
    expect(lastProps()?.sortDirection).toBe("asc");
  });

  it("keeps the page default and does not write when saved sorting is empty", async () => {
    seed([]);
    mountPage(true);

    await waitFor(() => expect(lastProps()).toBeDefined());
    expect(lastProps()?.sortColumn).toBe("entry_time");
    expect(lastProps()?.sortDirection).toBe("desc");
    expect(prefsMock.sortingCalls).toHaveLength(0);
  });
});

describe("BacktestPage trade ledger cost wiring", () => {
  it("passes the page cost toggle through to the trade ledger", async () => {
    seedTwoSymbolResults();
    mountPage(true);
    await waitFor(() => expect(lastProps()).toBeDefined());
    expect(lastProps()?.includeCosts).toBe(true);

    setIncludeCosts(false);
    await waitFor(() => expect(lastProps()?.includeCosts).toBe(false));
  });
});

describe("BacktestPage mount effects", () => {
  it("fetches strategies and variations on mount", async () => {
    mountPage();
    await waitFor(() => {
      expect(vi.mocked(fetchStrategies)).toHaveBeenCalled();
      expect(vi.mocked(fetchVariations)).toHaveBeenCalled();
      expect(vi.mocked(loadHolidays)).toHaveBeenCalledWith(2026);
    });
  });
});

describe("BacktestPage error surfacing", () => {
  it("maps a network failure to a human message with a Retry action", async () => {
    setError("Failed to fetch");
    mountPage(false);

    const alert = await screen.findByTestId("backtest-error");
    expect(alert).toHaveTextContent("Could not reach the backtest API");
    expect(alert).not.toHaveTextContent("Failed to fetch");

    fireEvent.click(screen.getByTestId("backtest-error-retry"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalled());
    expect(screen.queryByTestId("backtest-error")).not.toBeInTheDocument();
  });

  it("keeps backend error text and offers no retry for a validation failure", async () => {
    setError("Invalid parameters: min_touches must be >= 1");
    mountPage(false);

    const alert = await screen.findByTestId("backtest-error");
    expect(alert).toHaveTextContent("Invalid parameters: min_touches must be >= 1");
    expect(screen.queryByTestId("backtest-error-retry")).not.toBeInTheDocument();
  });

  it("offers a 429 Retry that stays disabled until its wait elapses", async () => {
    setError("Too many backtests are already running (2 at a time). Try again in 10s.", 10_000);
    mountPage(false);

    const alert = await screen.findByTestId("backtest-error");
    expect(alert).toHaveTextContent("Too many backtests are already running (2 at a time).");
    const retry = screen.getByTestId("backtest-error-retry");
    expect(retry).toBeDisabled();
    expect(retry).toHaveTextContent("Retry in 10s");
  });
});

describe("BacktestPage progress polling", () => {
  it("mirrors backend progress into the overlay while running", async () => {
    vi.mocked(fetchProgress).mockResolvedValueOnce({
      current: 0,
      total: 1,
      message: "Fetching candles...",
      running: true,
    } as never);
    setRunning(true);
    setProgress({ current: 0, total: 1, message: "Starting..." });
    mountPage(false);

    await waitFor(() =>
      expect(screen.getByTestId("progress-overlay")).toHaveTextContent("Fetching candles..."),
    );
  });

  it("leaves progress to the queued job poller instead of polling legacy /progress", async () => {
    vi.mocked(isBacktestJobPolling).mockReturnValue(true);
    setRunning(true);
    setProgress({ current: 0, total: 1, message: "Starting..." });
    mountPage(false);

    await Promise.resolve();
    expect(fetchProgress).not.toHaveBeenCalled();

    setProgress({ current: 1, total: 1, message: "Processing NETWEB" });
    await waitFor(() =>
      expect(screen.getByTestId("progress-overlay")).toHaveTextContent("Processing NETWEB"),
    );
  });
});

describe("BacktestPage stage discipline", () => {
  it("does not re-render the mounted stage body for a notify that touches no slice it reads", async () => {
    seedTwoSymbolResults();
    mountPage(true);
    await waitFor(() => expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument());

    const tradesBefore = tradeTable.props.length;
    // Progress is read only by the progress UI, so this notify must not reach
    // the trade ledger.
    setProgress({ current: 1, total: 2, message: "unrelated" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(tradeTable.props.length - tradesBefore).toBe(0);
  });

  it("unmounts an inactive stage body: one body at a time", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    openStage("results");
    await waitFor(() => expect(screen.getByTestId("results-table-probe")).toBeInTheDocument());

    openStage("trades");
    await waitFor(() => expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument());
    expect(screen.queryByTestId("results-table-probe")).not.toBeInTheDocument();
  });
});

describe("BacktestPage edge stats wiring", () => {
  it("passes the run response stats to the edge panel and keeps them for the displayed results", async () => {
    const stats = {
      edge: {
        byHour: [
          { key: "10", label: "10–11", count: 5, wins: 4, losses: 1, net_pnl: 500 },
          { key: "14", label: "14–15", count: 3, wins: 0, losses: 3, net_pnl: -90 },
        ],
      },
    };
    vi.mocked(runBacktest).mockResolvedValueOnce({ stats } as never);
    mountPage(false);
    openStage("edge");
    // Seeded trade is 09:30Z = 15:00 IST, so client buckets say 15–16 pre-run.
    // The edge panel is lazy now: the first open compiles its chunk, so give
    // the first assertion a longer window than the default 1s.
    await waitFor(() => expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("15–16"), { timeout: 10_000 });

    fireEvent.click(screen.getByTestId("toolbar-run-btn"));

    await waitFor(() => expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("10–11"));
    expect(vi.mocked(runBacktest)).toHaveBeenCalledWith(true);

    // Editing config does not change the displayed results, so the run stats
    // still describe what is on screen (provenance stays truthful too).
    setSelectedSymbols(["OTHER"]);
    expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("10–11");
  });

  it("drops the previous run's stats and pooled equity when history results load", async () => {
    const stats = {
      edge: {
        byHour: [
          { key: "10", label: "10–11", count: 5, wins: 4, losses: 1, net_pnl: 500 },
        ],
      },
    };
    vi.mocked(runBacktest).mockImplementationOnce(async () => {
      setResults(
        [{ symbol: "NETWEB", net_pnl: 9, trades: 1, win_rate: 100, pf: 2 }] as never,
        { net_pnl: 9, total_costs: 0, win_rate: 100, trades: 1, gross_pnl: 9 } as never,
      );
      setChartDataBatch({ NETWEB: chartDataFor("NETWEB") } as never);
      return {
        stats,
        pooled_trades: [
          { symbol: "NETWEB", net_pnl: 9, exit_time: "2025-06-15T10:00:00Z" },
        ],
      } as never;
    });
    mountPage(false);
    openStage("edge");
    await waitFor(() => expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("15–16"));

    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("10–11"));

    // The equity strip lives on the Chart stage; visit it to observe the run.
    openStage("chart");
    await waitFor(() =>
      expect(screen.getByTestId("backtest-equity-section")).toBeInTheDocument(),
    );

    // History load: BacktestHistory applies the saved config, then setResults
    // with a fresh results array (the identity run artifacts are keyed to).
    setSelectedStrategy("ema_cross");
    setDays(30);
    setSelectedSymbols(["TCS"]);
    setResults(
      [{ symbol: "HISTORY", net_pnl: 5, trades: 1, win_rate: 100, pf: 1 }] as never,
      { net_pnl: 5, total_costs: 0, win_rate: 100, trades: 1, gross_pnl: 5 } as never,
    );
    setChartDataBatch({ HISTORY: chartDataFor("HISTORY") } as never);

    await waitFor(() =>
      expect(screen.queryByTestId("backtest-equity-section")).not.toBeInTheDocument(),
    );
    openStage("edge");
    await waitFor(() => expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("15–16"));
    expect(screen.getByTestId("edge-insight-best")).not.toHaveTextContent("10–11");
  });

  it("labels exits as per-symbol when the per-symbol results row supplies stats", async () => {
    setResults(
      [
        {
          symbol: "NETWEB",
          net_pnl: 9,
          trades: 1,
          win_rate: 100,
          pf: 2,
          stats: { trades: 1, exits: { TP: 1 } },
        },
      ] as never,
      { net_pnl: 9, total_costs: 0, win_rate: 100, trades: 1, gross_pnl: 9 } as never,
    );
    setChartDataBatch({ NETWEB: chartDataFor("NETWEB") } as never);
    mountPage(false);
    openStage("edge");

    await waitFor(() =>
      expect(screen.getByTestId("edge-exits-mix")).toHaveTextContent("Exits (symbol): TP 1"),
    );
    expect(screen.queryByTestId("edge-scope-pooled")).not.toBeInTheDocument();
  });

  it("labels exits as run-wide when the Edge stats fall back to the run response", async () => {
    vi.mocked(runBacktest).mockResolvedValueOnce({ stats: { exits: { TP: 2 } } } as never);
    seedTwoSymbolResults();
    mountPage(false);
    openStage("edge");

    fireEvent.click(screen.getByTestId("toolbar-run-btn"));

    await waitFor(() =>
      expect(screen.getByTestId("edge-exits-mix")).toHaveTextContent("Exits (run): TP 2"),
    );
  });
});

describe("BacktestPage pre-run empty state", () => {
  it("shows state-derived steps: strategy and symbols already set read as done (D10)", () => {
    mountPage(false);
    const empty = screen.getByTestId("backtest-empty-state");
    expect(empty).toHaveTextContent("Ready to backtest");

    const steps = screen.getByTestId("backtest-empty-steps");
    expect(steps).toHaveTextContent("Choose a strategy — done");
    expect(steps).toHaveTextContent("Pick symbols — done");
    expect(steps).toHaveTextContent("Run the backtest");
    expect(steps).not.toHaveTextContent("Open Config");
  });

  it("marks steps not-done when nothing is selected", () => {
    setSelectedSymbols([]);
    mountPage(false);
    const steps = screen.getByTestId("backtest-empty-steps");
    expect(steps).toHaveTextContent("Choose a strategy — done");
    expect(steps).not.toHaveTextContent("Pick symbols — done");
    expect(steps).toHaveTextContent("Pick symbols");
  });

  it("suppresses the empty card while running — the progress overlay is the only surface (D09)", async () => {
    setRunning(true);
    mountPage(false);
    expect(screen.queryByText("Ready to backtest")).not.toBeInTheDocument();
    expect(screen.queryByTestId("backtest-empty-card")).not.toBeInTheDocument();
    const overlay = screen.getByTestId("progress-overlay");
    expect(overlay).toBeInTheDocument();
    // No intermediate backend unit exists before the run reports one, so the
    // overlay is indeterminate instead of a frozen "0/1 Starting…".
    expect(overlay).toHaveTextContent("Running backtest…");
    expect(overlay).not.toHaveTextContent("0/1");
    expect(overlay).not.toHaveTextContent("Starting...");
    await waitFor(() => {
      expect(screen.getByTestId("toolbar-run-btn")).toHaveTextContent("Running…");
    });
  });
});

describe("BacktestPage completed zero-trade run", () => {
  it("shows a completed no-trades state with provenance instead of the ready-to-run workspace", async () => {
    const zeroTotals = {
      net_pnl: 0,
      total_costs: 0,
      win_rate: 0,
      trades: 0,
      gross_pnl: 0,
      stocks_tested: 2,
      skipped_stocks: [],
    };
    vi.mocked(runBacktest).mockImplementationOnce(async () => {
      setResults([], zeroTotals as never);
      return {
        results: [],
        totals: zeroTotals,
        stats: null,
        pooled_trades: [],
      } as never;
    });
    mountPage(false);

    fireEvent.click(screen.getByTestId("toolbar-run-btn"));

    // A completed run stages Results; the no-trades workspace is the Chart tab.
    await waitFor(() => expect(screen.getByTestId("stage-body-results")).toBeInTheDocument());
    openStage("chart");
    await waitFor(() => {
      expect(screen.getByTestId("backtest-no-trades")).toHaveTextContent("No trades matched this run");
    });
    expect(screen.queryByTestId("backtest-empty-state")).not.toBeInTheDocument();
    expect(screen.getByTestId("backtest-no-trades")).toHaveTextContent("2 symbols tested · 0 trades");
    expect(screen.getByTestId("backtest-no-trades-provenance")).toHaveTextContent("NETWEB, SBILIFE");
  });

  it("shows the no-trades card when every returned symbol row has zero trades, keeping the rows", async () => {
    setResults(
      [
        { symbol: "RELIANCE", net_pnl: 0, trades: 0, win_rate: 0, pf: 0 },
        { symbol: "TCS", net_pnl: 0, trades: 0, win_rate: 0, pf: 0 },
      ] as never,
      { net_pnl: 0, total_costs: 0, win_rate: 0, trades: 0, gross_pnl: 0, stocks_tested: 2 } as never,
    );
    mountPage(false);

    await waitFor(() =>
      expect(screen.getByTestId("backtest-no-trades")).toHaveTextContent("No trades matched this run"),
    );
    expect(screen.getByTestId("backtest-no-trades")).toHaveTextContent("2 symbols tested · 0 trades");
    expect(screen.queryByTestId("backtest-empty-state")).not.toBeInTheDocument();
    // The zero-trade symbol rows stay visible in the Results stage.
    openStage("results");
    const probe = await screen.findByTestId("results-table-probe");
    expect(probe).toHaveTextContent("RELIANCE");
    expect(probe).toHaveTextContent("TCS");
  });

  it("keeps the chart when at least one row traded, even beside a zero-trade row", async () => {
    setResults(
      [
        { symbol: "NETWEB", net_pnl: 0, trades: 0, win_rate: 0, pf: 0 },
        { symbol: "SBILIFE", net_pnl: 20, trades: 1, win_rate: 100, pf: 2 },
      ] as never,
      { net_pnl: 20, total_costs: 0, win_rate: 100, trades: 1, gross_pnl: 20 } as never,
    );
    setChartDataBatch({
      NETWEB: chartDataFor("NETWEB"),
      SBILIFE: chartDataFor("SBILIFE"),
    } as never);
    mountPage(false);

    await waitFor(() => expect(screen.getByTestId("echarts-container")).toBeInTheDocument());
    expect(screen.queryByTestId("backtest-no-trades")).not.toBeInTheDocument();
  });
});

describe("BacktestPage chart timeframe changes", () => {
  async function changeTf(value: string) {
    const tfSelect = within(screen.getByTestId("chart-tf-select")).getByRole("combobox");
    fireEvent.input(tfSelect, { target: { value } });
  }

  it("fetches the selected timeframe candles and updates the tab badge", async () => {
    seedTwoSymbolResults();
    vi.mocked(fetchChartData).mockResolvedValueOnce({
      ...chartDataFor("NETWEB"),
      timeframe: 15,
    } as never);
    mountPage(false);
    await waitFor(() =>
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "NETWEB"),
    );
    expect(screen.getByTestId("chart-tab-tf-NETWEB")).toHaveTextContent("1D");

    await changeTf("15");

    await waitFor(() => expect(vi.mocked(fetchChartData)).toHaveBeenCalledWith("NETWEB", 15));
    expect(screen.getByTestId("chart-tab-tf-NETWEB")).toHaveTextContent("15m");
  });

  it("shows a loading status when the timeframe changes over an existing chart", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    await waitFor(() =>
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "NETWEB"),
    );
    // A slow TF fetch: the old chart must not sit there silently.
    let release!: (value: never) => void;
    vi.mocked(fetchChartData).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve as never;
      }) as never,
    );
    await changeTf("15");
    // The old chart stays mounted but reports the pending TF load instead of
    // silently swapping candles.
    await waitFor(() =>
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-loading", "true"),
    );
    release(null as never);
    await waitFor(() =>
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-loading", "false"),
    );
  });

  it("reverts the selector and surfaces an error when the timeframe fetch fails", async () => {
    seedTwoSymbolResults();
    vi.mocked(fetchChartData).mockResolvedValueOnce(null as never);
    mountPage(false);
    await waitFor(() =>
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "NETWEB"),
    );
    await changeTf("60");
    await waitFor(() => expect(vi.mocked(fetchChartData)).toHaveBeenCalledWith("NETWEB", 60));
    await waitFor(() =>
      expect(screen.getByTestId("chart-tab-tf-NETWEB")).toHaveTextContent("1D"),
    );
    expect(screen.getByTestId("backtest-error")).toHaveTextContent(
      "Could not load 1H candles for NETWEB. Keeping the previous chart.",
    );
  });
});

describe("BacktestPage chart trade highlight", () => {
  it("passes the selected trade id to the chart and clears it on symbol and timeframe changes", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    await waitFor(() =>
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "NETWEB"),
    );
    expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-highlighted-trade", "");

    // The ledger lives on the Trades stage; selecting a row keeps it mounted
    // and hands the zoom to the Chart stage.
    openStage("trades");
    await waitFor(() => expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("probe-trade-row"));
    expect(screen.getByTestId("panel-toggle-trades")).toHaveAttribute("aria-selected", "true");

    openStage("chart");
    await waitFor(() =>
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-highlighted-trade", "1"),
    );
    expect(screen.getByTestId("chart-zoom-chip")).toHaveTextContent("Trade #1 · NETWEB");

    // A symbol switch drops the selection: the id belongs to the old chart.
    fireEvent.click(screen.getByTestId("chart-tab-SBILIFE"));
    await waitFor(() => {
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "SBILIFE");
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-highlighted-trade", "");
    });

    fireEvent.click(screen.getByTestId("chart-tab-NETWEB"));
    await waitFor(() =>
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "NETWEB"),
    );
    openStage("trades");
    await waitFor(() => expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("probe-trade-row"));
    openStage("chart");
    await waitFor(() =>
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-highlighted-trade", "1"),
    );

    // A timeframe switch replaces the candles, so the trade id must clear too.
    vi.mocked(fetchChartData).mockResolvedValueOnce(chartDataFor("NETWEB") as never);
    const tfSelect = within(screen.getByTestId("chart-tf-select")).getByRole("combobox");
    fireEvent.input(tfSelect, { target: { value: "15" } });
    await waitFor(() => expect(vi.mocked(fetchChartData)).toHaveBeenCalledWith("NETWEB", 15));
    await waitFor(() =>
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-highlighted-trade", ""),
    );
  });
});

describe("BacktestPage zoom to a trade outside the per-trade window", () => {
  it("mounts and reveals trade #80 in a 100-trade list windowed to 12 rows", async () => {
    setResults(
      [{ symbol: "NETWEB", net_pnl: 9, trades: 100, win_rate: 100, pf: 2 }] as never,
      { net_pnl: 9, total_costs: 0, win_rate: 100, trades: 100, gross_pnl: 9 } as never,
    );
    setChartDataBatch({ NETWEB: manyTradeChartData("NETWEB", 100) } as never);
    mountPage(false);

    fireEvent.click(screen.getByTestId("chart-mode-trades"));
    const scroller = await screen.findByTestId("trade-charts");
    // The windowed list mounts only its 12-row budget, so #80 is not there yet.
    expect(scroller.querySelectorAll("[data-trade-number]")).toHaveLength(12);
    expect(scroller.querySelector('[data-trade-number="80"]')).toBeNull();

    // The ledger stays mounted on its row click; the Chart stage reveals the
    // selected row in the windowed list when it mounts.
    openStage("trades");
    await waitFor(() => expect(lastProps()?.onRowClick).toBeTypeOf("function"));
    lastProps().onRowClick!(80);
    expect(screen.getByTestId("panel-toggle-trades")).toHaveAttribute("aria-selected", "true");

    openStage("chart");
    const nextScroller = await screen.findByTestId("trade-charts");
    await waitFor(() => {
      expect(nextScroller.querySelector('[data-trade-number="80"]')).not.toBeNull();
    });
    expect(nextScroller.scrollTop).toBeGreaterThan(0);
  });
});

describe("BacktestPage strategy label (D07)", () => {
  it("shows the human strategy name from the strategies list, never the raw slug", () => {
    setStrategies([
      { id: "orb", name: "Opening Range Breakout", description: "", params: [] },
    ] as never);
    mountPage(false);
    expect(screen.getByTestId("backtest-preset-label")).toHaveTextContent("Opening Range Breakout");
    expect(screen.getByTestId("backtest-preset-label")).not.toHaveTextContent("orb");
  });
});

describe("BacktestPage stage default (D11)", () => {
  it("stays on Chart for seeded results, then stages Results after a run", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    expect(screen.getByTestId("panel-toggle-chart")).toHaveAttribute("aria-selected", "true");

    vi.mocked(runBacktest).mockResolvedValue({} as never);
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("panel-toggle-results")).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    expect(screen.queryByTestId("stage-body-chart")).not.toBeInTheDocument();
    // The switch is announced in the existing polite live region.
    expect(screen.getByTestId("backtest-run-announcement")).toHaveTextContent("Results opened");
  });

  it("does not stage Results under a resting pointer", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    const resultsTab = screen.getByTestId("panel-toggle-results");
    vi.spyOn(resultsTab, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 40,
      right: 220,
      bottom: 72,
      width: 120,
      height: 32,
      x: 100,
      y: 40,
      toJSON: () => ({}),
    } as DOMRect);
    fireEvent.pointerMove(window, { clientX: 150, clientY: 50 });

    vi.mocked(runBacktest).mockResolvedValue({} as never);
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalled());
    // Pointer is over the Results tab: the stage stays put instead of
    // activating a control the next click would toggle off.
    expect(screen.getByTestId("panel-toggle-chart")).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByTestId("stage-body-results")).not.toBeInTheDocument();
  });

  it("never re-opens Results after the user leaves it", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    vi.mocked(runBacktest).mockResolvedValue({} as never);

    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("panel-toggle-results")).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );

    openStage("chart");
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("panel-toggle-chart")).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByTestId("stage-body-results")).not.toBeInTheDocument();
  });
});

describe("BacktestPage Results panel pre-run", () => {
  it("keeps Results/History tabs usable before any run, with the centered empty state", async () => {
    mountPage(false);
    fireEvent.click(screen.getByTestId("panel-toggle-results"));

    expect(await screen.findByTestId("backtest-left-tabs")).toBeInTheDocument();
    const empty = screen.getByTestId("results-empty");
    expect(empty).toHaveTextContent("No results yet. Run a backtest.");
    expect(empty).toHaveClass("flex", "items-center", "justify-center");
    expect(screen.queryByTestId("run-provenance-line")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("backtest-tab-history"));
    expect(await screen.findByTestId("history-tab-probe")).toHaveAttribute("data-active", "true");
  });

  it("shows provenance and the stale badge only on the Results tab", async () => {
    seedTwoSymbolResults();
    vi.mocked(runBacktest).mockResolvedValue({} as never);
    mountPage(false);
    await waitFor(() => expect(screen.getByTestId("echarts-container")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalled());

    setSelectedSymbols(["OTHER"]);
    await waitFor(() => expect(screen.getByTestId("stale-results-badge")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("backtest-tab-history"));
    await waitFor(() => expect(screen.getByTestId("history-tab-probe")).toBeInTheDocument());
    expect(screen.queryByTestId("run-provenance-line")).not.toBeInTheDocument();
    expect(screen.queryByTestId("stale-results-badge")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("backtest-tab-results"));
    await waitFor(() => expect(screen.getByTestId("run-provenance-line")).toBeInTheDocument());
    expect(screen.getByTestId("stale-results-badge")).toBeInTheDocument();
  });
});

describe("BacktestPage stale-results badge (U08)", () => {
  it("marks results stale after a returns-edit and clears on re-run", async () => {
    seedTwoSymbolResults();
    vi.mocked(runBacktest).mockResolvedValue({} as never);
    mountPage(false);
    await waitFor(() => expect(screen.getByTestId("echarts-container")).toBeInTheDocument());
    expect(screen.queryByTestId("stale-results-badge")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalled());
    expect(screen.queryByTestId("stale-results-badge")).not.toBeInTheDocument();

    // Editing run inputs after the run leaves previous results displayed but marked.
    setSelectedSymbols(["OTHER"]);
    await waitFor(() => {
      expect(screen.getByTestId("stale-results-badge")).toHaveTextContent(
        "Settings changed — results from previous run are stale.",
      );
    });
    expect(screen.getByTestId("stage-body-results")).toBeInTheDocument();
    expect(screen.getByTestId("backtest-left-tabs")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => {
      expect(screen.queryByTestId("stale-results-badge")).not.toBeInTheDocument();
    });
  });

  it("keeps the badge after a FAILED re-run and clears only on success (F3)", async () => {
    seedTwoSymbolResults();
    vi.mocked(runBacktest).mockResolvedValue({} as never);
    mountPage(false);
    await waitFor(() => expect(screen.getByTestId("echarts-container")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalledTimes(1));

    setSelectedSymbols(["OTHER"]);
    await waitFor(() => expect(screen.getByTestId("stale-results-badge")).toBeInTheDocument());
    // F4b: the stale marker is mirrored into the Results panel header.
    expect(screen.getByTestId("stale-results-header-dot")).toBeInTheDocument();

    vi.mocked(runBacktest).mockResolvedValue(null as never);
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalledTimes(2));
    // Failed run: previous results still displayed — badge must remain.
    expect(screen.getByTestId("stale-results-badge")).toBeInTheDocument();
    expect(screen.getByTestId("stale-results-header-dot")).toBeInTheDocument();

    vi.mocked(runBacktest).mockResolvedValue({} as never);
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => {
      expect(screen.queryByTestId("stale-results-badge")).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId("stale-results-header-dot")).not.toBeInTheDocument();
  });

  it("shows provenance from the submitted snapshot, unchanged after edits (R48)", async () => {
    seedTwoSymbolResults();
    vi.mocked(runBacktest).mockResolvedValue({} as never);
    mountPage(false);
    openStage("results");
    // Seeded (no in-page run yet): provenance already reflects displayed results.
    expect(screen.getByTestId("run-provenance-line")).toHaveTextContent("NETWEB, SBILIFE");
    expect(screen.getByTestId("run-provenance-line")).toHaveTextContent("90d");
    expect(screen.getByTestId("run-provenance-line")).toHaveTextContent("Costs on");
    // Single-line ellipsis: full provenance preserved in the title on hover.
    const provenance = screen.getByTestId("run-provenance-line");
    expect(provenance.className).toContain("min-w-0");
    const provenanceText = provenance.firstElementChild as HTMLElement;
    expect(provenanceText).toHaveAttribute("title", provenance.textContent?.trim());
    expect(provenanceText.className).toContain("truncate");
    expect(provenanceText.style.whiteSpace).toBe("nowrap");
    expect(provenanceText.style.textOverflow).toBe("ellipsis");
    expect(provenanceText.style.overflow).toBe("hidden");

    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalled());
    setSelectedSymbols(["OTHER"]);
    await waitFor(() => expect(screen.getByTestId("stale-results-badge")).toBeInTheDocument());
    // Provenance still shows the submitted symbols, not the edited config.
    expect(screen.getByTestId("run-provenance-line")).toHaveTextContent("NETWEB, SBILIFE");
    expect(screen.getByTestId("run-provenance-line")).not.toHaveTextContent("OTHER");
  });

  it("formats the run timestamp in provenance instead of printing the raw ISO stamp", async () => {
    seedTwoSymbolResults();
    vi.mocked(runBacktest).mockResolvedValue({} as never);
    vi.mocked(getLastBacktestRunCapture).mockReturnValueOnce({
      run_time: "2026-12-20T21:04:31.718684Z",
    } as never);
    mountPage(false);
    openStage("results");
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId("run-provenance-line")).toHaveTextContent("21 Dec 2026, 02:34"),
    );
    expect(screen.getByTestId("run-provenance-line")).not.toHaveTextContent("T21:04:31");
  });

  it("labels results loaded from saved history as such, and still marks them stale", async () => {
    // No in-page run: the artifacts are seeded from the loaded results, the
    // same path BacktestHistory uses after applying a saved config.
    seedTwoSymbolResults();
    mountPage(false);
    openStage("results");

    await waitFor(() =>
      expect(screen.getByTestId("run-provenance-line")).toHaveTextContent(/^Loaded from history/),
    );
    const provenance = screen.getByTestId("run-provenance-line");
    expect(provenance).toHaveTextContent("NETWEB, SBILIFE");
    expect(provenance).toHaveTextContent("Costs on");
    expect(screen.queryByTestId("stale-results-badge")).not.toBeInTheDocument();

    // The history provenance stays truthful while an edit flags staleness.
    setDays(30);
    await waitFor(() => expect(screen.getByTestId("stale-results-badge")).toBeInTheDocument());
    expect(screen.getByTestId("run-provenance-line")).toHaveTextContent(/^Loaded from history/);
  });

  it("labels an in-page run as Ran", async () => {
    seedTwoSymbolResults();
    vi.mocked(runBacktest).mockResolvedValue({} as never);
    mountPage(false);
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("run-provenance-line")).toHaveTextContent(/^Ran /),
    );
    expect(screen.getByTestId("run-provenance-line")).not.toHaveTextContent(
      /^Loaded from history/,
    );
  });

  it("seeds the submitted signature when results arrive without an in-page run (F4a)", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    openStage("results");
    expect(screen.queryByTestId("stale-results-badge")).not.toBeInTheDocument();

    setSelectedSymbols(["OTHER"]);
    await waitFor(() => expect(screen.getByTestId("stale-results-badge")).toBeInTheDocument());
  });
});

describe("BacktestPage closed trades recovery (F2)", () => {
  it("closing trades shows closed copy with a reopen action, and symbol tabs also reopen", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    await waitFor(() => expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "NETWEB"));
    openStage("trades");
    await waitFor(() => expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("probe-close-trades"));
    await waitFor(() => {
      expect(screen.getByTestId("trades-closed-state")).toHaveTextContent("Trades closed");
    });
    expect(screen.queryByText(/No trades for NETWEB/)).not.toBeInTheDocument();

    // The closed state offers its own reopen action instead of only pointing
    // at the symbol tabs.
    fireEvent.click(screen.getByTestId("reopen-trades"));
    await waitFor(() => expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument());

    // Symbol tabs live on the Chart stage; switching a symbol reopens trades.
    openStage("chart");
    fireEvent.click(screen.getByTestId("chart-tab-SBILIFE"));
    await waitFor(() => expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "SBILIFE"));
    fireEvent.click(screen.getByTestId("chart-tab-NETWEB"));
    await waitFor(() => expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "NETWEB"));
    openStage("trades");
    await waitFor(() => expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument());
    expect(screen.queryByText(/Trades closed/)).not.toBeInTheDocument();
  });
});

describe("BacktestPage RSI gate wiring", () => {
  it("passes the selected strategy id through to the chart (ema_cross / rsi_thrust)", async () => {
    seedTwoSymbolResults();
    setSelectedStrategy("ema_cross");
    mountPage(false);
    await waitFor(() => {
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-strategy", "ema_cross");
    });

    setSelectedStrategy("rsi_thrust");
    // No new run: the displayed results still come from the ema_cross snapshot.
    await waitFor(() => {
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-strategy", "ema_cross");
    });
    vi.mocked(runBacktest).mockResolvedValue({} as never);
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalled());
    openStage("chart");
    await waitFor(() => {
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-strategy", "rsi_thrust");
    });
  });
});

describe("BacktestPage URL state", () => {
  it.each([
    ["symbols string", { y: "NIFTY" }],
    ["strategy number", { s: 123 }],
    ["symbols object", { y: { a: 1 } }],
  ])("renders safely for a malformed p= payload (%s)", async (_label, raw) => {
    setVariations([ORB_VARIATION]);
    setUrl(encodedP(raw));
    mountPage(false);

    expect(screen.getByTestId("backtest-view")).toBeInTheDocument();
    expect(await screen.findByTestId("backtest-url-banner")).toBeInTheDocument();
    expect(screen.queryByText("Page hit an error")).not.toBeInTheDocument();
    expect(getBacktestState().selectedSymbols).toEqual(["NETWEB", "SBILIFE"]);
  });

  it("dismisses the URL notice", async () => {
    setUrl("?p=not-valid-lz");
    mountPage(false);

    const banner = await screen.findByTestId("backtest-url-banner");
    fireEvent.click(within(banner).getByLabelText("Close"));
    expect(screen.queryByTestId("backtest-url-banner")).not.toBeInTheDocument();
  });

  it("clears the URL params from the notice action", async () => {
    setUrl("?p=not-valid-lz");
    mountPage(false);

    await screen.findByTestId("backtest-url-banner");
    fireEvent.click(screen.getByTestId("backtest-url-clear"));
    expect(window.location.search).toBe("");
    expect(screen.queryByTestId("backtest-url-banner")).not.toBeInTheDocument();
    // A queued sync write must not resurrect the params after clearing.
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(window.location.search).toBe("");
  });

  it("resumes URL syncing after a URL config loads", async () => {
    setVariations([ORB_VARIATION]);
    setUrl("?strategy=trendline_fvg&symbols=NIFTY&days=365");
    mountPage(false);

    await waitFor(() => expect(getBacktestState().days).toBe(365));
    setDays(45);
    await waitFor(() => {
      const encoded = new URLSearchParams(window.location.search).get("p");
      expect(encoded).toBeTruthy();
      expect(decodeConfig(encoded!)?.days).toBe(45);
    });
  });

  it("rewrites the URL when the config is reset after a URL load", async () => {
    setVariations([ORB_VARIATION]);
    setUrl("?strategy=trendline_fvg&days=365");
    mountPage(false);

    await waitFor(() => expect(getBacktestState().days).toBe(365));
    resetBacktestState();
    await waitFor(() => {
      // Defaults still carry the seeded symbol list, so the payload is not
      // empty - but the loaded strategy/days must be gone.
      const encoded = new URLSearchParams(window.location.search).get("p");
      const decoded = encoded ? decodeConfig(encoded) : null;
      expect(decoded?.strategy).toBeUndefined();
      expect(decoded?.days).toBeUndefined();
    });
  });

  it("persists a history-style config load in the URL", async () => {
    mountPage(false);
    await waitFor(() => expect(fetchVariations).toHaveBeenCalled());

    // Same setters BacktestHistory.handleLoad uses for a saved run.
    setSelectedStrategy("ema_cross");
    setParams({
      ema_fast_period: 8,
      ema_slow_period: 34,
      stop_loss_pct: 1,
      take_profit_pct: 2,
      timeframe: 15,
      trade_size: 100,
      enable_shorts: false,
      cooldown_bars: 3,
      include_costs: true,
    });
    setDays(30);
    setSelectedSymbols(["TCS"]);
    setSelectedVariationId(null);

    await waitFor(() => {
      const encoded = new URLSearchParams(window.location.search).get("p");
      const decoded = encoded ? decodeConfig(encoded) : null;
      expect(decoded?.strategy).toBe("ema_cross");
      expect(decoded?.days).toBe(30);
      expect(decoded?.symbols).toEqual(["TCS"]);
    });
  });

  it("clamps out-of-range URL params against the generated schema", async () => {
    setVariations([ORB_VARIATION]);
    setUrl(
      encodedP({
        s: "trendline_fvg",
        d: 1000000000,
        r: { min_touches: -5, max_hold_bars: 999999 },
      }),
    );
    mountPage(false);

    await waitFor(() => expect(getBacktestState().days).toBe(2190));
    expect(getBacktestState().selectedStrategy).toBe("trendline_fvg");
    expect(getBacktestState().params.min_touches).toBe(2);
    expect(getBacktestState().params.max_hold_bars).toBe(500);
  });

  it("drops unknown variation ids instead of keeping them in state", async () => {
    setVariations([ORB_VARIATION]);
    setUrl("?variation=does-not-exist-123");
    mountPage(false);

    await waitFor(() => expect(screen.getByTestId("backtest-url-banner")).toBeInTheDocument());
    expect(getBacktestState().selectedVariation).toBeNull();
  });

  it("normalizes a wrong-typed days value to the default instead of blanking it", async () => {
    setUrl("?days=abc");
    mountPage(false);

    await waitFor(() => expect(screen.getByTestId("backtest-url-banner")).toBeInTheDocument());
    expect(getBacktestState().days).toBe(DEFAULT_DAYS);
  });

  it("loads the shared EMA_CROSS p= link as EMA 9/21 Cross Template, never ORB", async () => {
    // Exact compressed link reported for /backtest?p=... showing ORB instead of EMA cross.
    const sharedQuery =
      "?p=N4IgbiBcIBwIwAYCGA2OBTArAWhQ962ALEukdkgMYDsARtgMwBMCMKDtiMAJpSADQgAnlADaIABIARAGIBhAEIBBAHIBpEAF1BAJyigAzgBcA9gAcA%2BgBsTBgxbOUjUOIPQA7JLSvoLBgBYmOkYGUEY6AK7oAL6CodDoALZIFpQ6tqHRQA";
    const variationId = "810a61e5-60ee-4ae4-ac7b-320863b108dc";
    const strategies = [
      { id: "orb", name: "Opening Range Breakout", description: "", params: [] },
      { id: "ema_cross", name: "EMA Crossover", description: "", params: [] },
    ];
    const variations = [
      {
        id: variationId,
        internal_id: 9,
        name: "EMA 9/21 Cross Template",
        strategy_type: "EMA_CROSS",
        description: "",
        is_template: true,
        is_default: false,
        ema_fast_period: 9,
        ema_slow_period: 21,
        stop_loss_pct: 0.5,
        enable_shorts: false,
      },
    ];
    expect(decodeConfig(new URLSearchParams(sharedQuery).get("p")!)).toEqual({
      variation: variationId,
      symbols: ["HDFCBANK"],
      params: { stop_loss_pct: 1, enable_shorts: true },
      strategy: "ema_cross",
    });

    setStrategies(strategies as never);
    setVariations(variations as never);
    setUrl(sharedQuery);
    mountPage(false);

    await waitFor(() =>
      expect(screen.getByTestId("backtest-preset-label")).toHaveTextContent(
        "EMA 9/21 Cross Template (EMA Crossover)",
      ),
    );
    expect(screen.queryByTestId("backtest-url-banner")).not.toBeInTheDocument();
    const state = getBacktestState();
    // Links may carry the legacy UUID while selected state uses the short id.
    const selectedVariation = variations.find(
      (v) => v.id === state.selectedVariation || String(v.internal_id) === state.selectedVariation,
    );
    expect(selectedVariation?.name).toBe("EMA 9/21 Cross Template");
    expect(selectedVariation?.strategy_type).toBe("EMA_CROSS");
    expect(state.selectedStrategy).toBe("ema_cross");
    expect(state.selectedSymbols).toEqual(["HDFCBANK"]);
    expect(state.params).toMatchObject({
      ema_fast_period: 9,
      ema_slow_period: 21,
      stop_loss_pct: 1,
      enable_shorts: true,
    });
    expect(state.params).not.toHaveProperty("or_minutes");
    expect(state.params).not.toHaveProperty("sl_pct");
    expect(configProbe.props.at(-1)?.selectedStrategy).toBe("ema_cross");
    expect(configProbe.props.at(-1)?.selectedVariation).toBe(state.selectedVariation);

    cleanup();
    render(() => (
      <UIProvider>
        <RealBacktestConfig
          strategies={strategies as never}
          variations={variations as never}
          selectedStrategy={state.selectedStrategy}
          selectedVariation={state.selectedVariation}
          params={state.params}
          selectedSymbols={state.selectedSymbols}
          days={state.days}
          includeCosts={state.includeCosts}
          isRunning={false}
          saveToHistory
          onStrategyChange={() => {}}
          onVariationChange={() => {}}
          onParamChange={() => {}}
          onDaysChange={() => {}}
          onIncludeCostsChange={() => {}}
          onSaveToHistoryChange={() => {}}
          onSymbolsChange={() => {}}
          onReset={() => {}}
          onRun={() => {}}
          onRunAndSave={() => {}}
          hideRunActions
        />
      </UIProvider>
    ));
    expect(screen.getByText("Fast EMA Period")).toBeInTheDocument();
    expect(screen.getByText("Slow EMA Period")).toBeInTheDocument();
    expect(within(screen.getByTestId("param-ema_fast_period")).getByRole("spinbutton")).toHaveValue(9);
    expect(within(screen.getByTestId("param-ema_slow_period")).getByRole("spinbutton")).toHaveValue(21);
    expect(within(screen.getByTestId("param-stop_loss_pct")).getByRole("spinbutton")).toHaveValue(1);
    expect(screen.getByTestId("param-enable_shorts")).toBeInTheDocument();
    expect(screen.queryByTestId("param-or_minutes")).not.toBeInTheDocument();
    expect(screen.queryByTestId("param-sl_pct")).not.toBeInTheDocument();
  });

  it("renders no OR-H/OR-L lines on per-trade charts for the shared EMA_CROSS p= link, while SL/TP and ORB do", async () => {
    const sharedQuery =
      "?p=N4IgbiBcIBwIwAYCGA2OBTArAWhQ962ALEukdkgMYDsARtgMwBMCMKDtiMAJpSADQgAnlADaIABIARAGIBhAEIBBAHIBpEAF1BAJyigAzgBcA9gAcA%2BgBsTBgxbOUjUOIPQA7JLSvoLBgBYmOkYGUEY6AK7oAL6CodDoALZIFpQ6tqHRQA";
    const strategies = [
      { id: "orb", name: "Opening Range Breakout", description: "", params: [] },
      { id: "ema_cross", name: "EMA Crossover", description: "", params: [] },
    ];
    const variations = [
      {
        id: "810a61e5-60ee-4ae4-ac7b-320863b108dc",
        internal_id: 9,
        name: "EMA 9/21 Cross Template",
        strategy_type: "EMA_CROSS",
        description: "",
        is_template: true,
        is_default: false,
        ema_fast_period: 9,
        ema_slow_period: 21,
        stop_loss_pct: 0.5,
        enable_shorts: false,
      },
    ];
    // Backend backfills or_high/or_low on every trade regardless of strategy.
    const candles = Array.from({ length: 6 }, (_, i) => ({
      time: `2025-06-15T09:${String(30 + i).padStart(2, "0")}:00`,
      date: "2025-06-15",
      open: 100 + i,
      high: 106 + i,
      low: 94 + i,
      close: 100 + i,
      volume: 1000,
    }));
    const trade = {
      side: "LONG", entry_price: 100, exit_price: 104, quantity: 1,
      gross_pnl: 4, gross_pnl_pct: 4, trading_costs: 1, net_pnl: 3,
      net_pnl_pct: 3, exit_reason: "TP", hold_duration_minutes: 30,
      entry_time: "2025-06-15T09:30:00", exit_time: "2025-06-15T10:00:00",
      sl_price: 98, tp_price: 104, or_high: 105, or_low: 95,
      ema_fast_period: 9, ema_slow_period: 21,
    };
    const emaChartData = {
      symbol: "HDFCBANK",
      timeframe: 1440,
      candles,
      trades: [{ type: "entry", trade_id: 1, time: trade.entry_time, date: "2025-06-15", price: 100, trade }],
      orb_zones: [],
      pivot_levels: [],
      week52_levels: [],
      date_range: { start: "2025-06-15", end: "2025-06-15" },
      total_candles: candles.length,
      total_trades: 1,
    };

    setStrategies(strategies as never);
    setVariations(variations as never);
    setResults(
      [{ symbol: "HDFCBANK", net_pnl: 3, trades: 1, win_rate: 100, pf: 1 }] as never,
      { net_pnl: 3, total_costs: 1, win_rate: 100, trades: 1, gross_pnl: 4 } as never,
    );
    setChartDataBatch({ HDFCBANK: emaChartData } as never);
    setUrl(sharedQuery);
    mountPage(false);

    await waitFor(() =>
      expect(screen.getByTestId("backtest-preset-label")).toHaveTextContent(
        "EMA 9/21 Cross Template (EMA Crossover)",
      ),
    );
    fireEvent.click(screen.getByTestId("chart-mode-trades"));
    expect(await screen.findByTestId("trade-charts")).toBeInTheDocument();

    const labelsOf = (charts: HTMLElement[]) =>
      charts.flatMap((chart) =>
        (JSON.parse(chart.getAttribute("data-marklines") ?? "[]") as Array<{
          label: { formatter: string };
        }>).map((line) => line.label.formatter),
      );
    await waitFor(() => expect(screen.getAllByTestId("tv").length).toBeGreaterThan(0));
    const emaLabels = labelsOf(screen.getAllByTestId("tv"));
    expect(emaLabels.some((l) => l.startsWith("OR-H") || l.startsWith("OR-L"))).toBe(false);
    expect(emaLabels).toContain("SL 98.00");
    expect(emaLabels).toContain("TP 104.00");

    // Switching the selector without a new run must not redraw displayed
    // EMA-cross trades with ORB levels.
    setSelectedVariationId(null);
    setSelectedStrategy("orb");
    openStage("chart");
    fireEvent.click(screen.getByTestId("chart-mode-all"));
    await waitFor(() => {
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-strategy", "EMA_CROSS");
    });
    fireEvent.click(screen.getByTestId("chart-mode-trades"));
    expect(await screen.findByTestId("trade-charts")).toBeInTheDocument();
    expect(labelsOf(screen.getAllByTestId("tv")).some((l) => l.startsWith("OR-H") || l.startsWith("OR-L"))).toBe(false);
  });

  it("keeps OR-H/OR-L off EMA-cross per-trade charts when the selector switches to ORB after a run", async () => {
    const strategies = [
      { id: "orb", name: "Opening Range Breakout", description: "", params: [] },
      { id: "ema_cross", name: "EMA Crossover", description: "", params: [] },
    ];
    const variations = [
      {
        id: "810a61e5-60ee-4ae4-ac7b-320863b108dc",
        internal_id: 9,
        name: "EMA 9/21 Cross Template",
        strategy_type: "EMA_CROSS",
        description: "",
        is_template: true,
        is_default: false,
        ema_fast_period: 9,
        ema_slow_period: 21,
      },
    ];
    const candles = Array.from({ length: 6 }, (_, i) => ({
      time: `2025-06-15T09:${String(30 + i).padStart(2, "0")}:00`,
      date: "2025-06-15",
      open: 100 + i,
      high: 106 + i,
      low: 94 + i,
      close: 100 + i,
      volume: 1000,
    }));
    const trade = {
      side: "LONG", entry_price: 100, exit_price: 104, quantity: 1,
      gross_pnl: 4, gross_pnl_pct: 4, trading_costs: 1, net_pnl: 3,
      net_pnl_pct: 3, exit_reason: "TP", hold_duration_minutes: 30,
      entry_time: "2025-06-15T09:30:00", exit_time: "2025-06-15T10:00:00",
      sl_price: 98, tp_price: 104, or_high: 105, or_low: 95,
      ema_fast_period: 9, ema_slow_period: 21,
    };
    const emaChartData = {
      symbol: "HDFCBANK",
      timeframe: 1440,
      candles,
      trades: [{ type: "entry", trade_id: 1, time: trade.entry_time, date: "2025-06-15", price: 100, trade }],
      orb_zones: [],
      pivot_levels: [],
      week52_levels: [],
      date_range: { start: "2025-06-15", end: "2025-06-15" },
      total_candles: candles.length,
      total_trades: 1,
    };

    setStrategies(strategies as never);
    setVariations(variations as never);
    setSelectedVariationId("9");
    setSelectedStrategy("ema_cross");
    setSelectedSymbols(["HDFCBANK"]);
    setResults(
      [{ symbol: "HDFCBANK", net_pnl: 3, trades: 1, win_rate: 100, pf: 1 }] as never,
      { net_pnl: 3, total_costs: 1, win_rate: 100, trades: 1, gross_pnl: 4 } as never,
    );
    setChartDataBatch({ HDFCBANK: emaChartData } as never);
    vi.mocked(runBacktest).mockResolvedValue({} as never);
    mountPage(false);

    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalled());
    openStage("chart");
    fireEvent.click(screen.getByTestId("chart-mode-trades"));
    expect(await screen.findByTestId("trade-charts")).toBeInTheDocument();

    const labelsOf = (charts: HTMLElement[]) =>
      charts.flatMap((chart) =>
        (JSON.parse(chart.getAttribute("data-marklines") ?? "[]") as Array<{
          label: { formatter: string };
        }>).map((line) => line.label.formatter),
      );
    await waitFor(() => expect(screen.getAllByTestId("tv").length).toBeGreaterThan(0));

    // Editing the selector after the run must not redraw the displayed
    // EMA-cross trades with ORB levels.
    setSelectedVariationId(null);
    setSelectedStrategy("orb");
    openStage("chart");
    fireEvent.click(screen.getByTestId("chart-mode-all"));
    await waitFor(() => {
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-strategy", "ema_cross");
    });
    fireEvent.click(screen.getByTestId("chart-mode-trades"));
    expect(await screen.findByTestId("trade-charts")).toBeInTheDocument();
    const labels = labelsOf(screen.getAllByTestId("tv"));
    expect(labels.some((l) => l.startsWith("OR-H") || l.startsWith("OR-L"))).toBe(false);
    expect(labels).toContain("SL 98.00");
    expect(labels).toContain("TP 104.00");
  });

  it("decodes the raw percent-encoded ?p= value and hydrates a locked variation, never ORB", async () => {
    const lockedQuery = `?p=${LOCKED_SHARED_P}`;
    const expected = {
      variation: "42",
      strategy: "ema_cross",
      symbols: expect.arrayContaining(["M&M", "RELIANCE", "TCS"]),
    };
    expect(decodeConfig(LOCKED_SHARED_P)).toMatchObject(expected);
    expect(decodeConfig(LOCKED_SHARED_P)?.symbols).toHaveLength(50);
    expect(decodeConfig(new URLSearchParams(lockedQuery).get("p")!)).toMatchObject(expected);

    setStrategies(LOCKED_STRATEGIES as never);
    setVariations(LOCKED_VARIATIONS as never);
    setUrl(lockedQuery);
    mountPage(false);

    await waitFor(() =>
      expect(screen.getByTestId("backtest-preset-label")).toHaveTextContent(
        "Locked EMA 9/21 (1:2)",
      ),
    );
    expect(screen.getByTestId("backtest-preset-label")).not.toHaveTextContent("Orb");
    expect(screen.queryByTestId("backtest-url-banner")).not.toBeInTheDocument();

    const state = getBacktestState();
    expect(state.selectedStrategy).toBe("ema_cross");
    expect(state.selectedVariation).toBe("42");
    expect(state.selectedSymbols).toHaveLength(50);
    expect(state.selectedSymbols).toContain("M&M");
    expect(state.params).toMatchObject({
      ema_fast_period: 9,
      ema_slow_period: 21,
      stop_loss_pct: 1.0,
      take_profit_pct: 2.0,
      enable_shorts: false,
      risk_reward: "1:2",
      min_day_return_pct: 1.0,
      exit_on_reverse_cross: false,
      trail_arm_pct: 0.2,
      trail_giveback_pct: 0.1,
    });
    expect(isLockedVariation(LOCKED_VARIATION as never, state.params)).toBe(true);
    expect(state.params).not.toHaveProperty("or_minutes");
    expect(state.params).not.toHaveProperty("sl_pct");
    expect(configProbe.props.at(-1)?.selectedStrategy).toBe("ema_cross");
    expect(configProbe.props.at(-1)?.selectedVariation).toBe("42");
    expect(screen.getByTestId("toolbar-run-btn")).toBeEnabled();
  });

  it("hydrates a link whose p= value still contains %2B after URLSearchParams (never ORB)", async () => {
    // Link handlers that escape '%' as '%25' leave '%2B' inside searchParams.get('p').
    const lockedQuery = `?p=${encodeURIComponent(LOCKED_SHARED_P)}`;
    expect(new URLSearchParams(lockedQuery).get("p")).toContain("%2B");

    setStrategies(LOCKED_STRATEGIES as never);
    setVariations(LOCKED_VARIATIONS as never);
    setUrl(lockedQuery);
    mountPage(false);

    await waitFor(() =>
      expect(screen.getByTestId("backtest-preset-label")).toHaveTextContent(
        "Locked EMA 9/21 (1:2)",
      ),
    );
    expect(screen.queryByTestId("backtest-url-banner")).not.toBeInTheDocument();
    const state = getBacktestState();
    expect(state.selectedStrategy).toBe("ema_cross");
    expect(state.selectedVariation).toBe("42");
    expect(state.selectedSymbols).toHaveLength(50);
    expect(isLockedVariation(LOCKED_VARIATION as never, state.params)).toBe(true);
  });
});

describe("BacktestPage chart/trades symbol invariant (D12)", () => {
  it("keeps trades on the chart symbol even when the store pair diverges, and switching tabs moves both", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    await waitFor(() => {
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "NETWEB");
    });

    // Simulate a late async chart-data landing for SBILIFE overwriting the
    // store's tradeHistorySymbol (chartActions.setChartData) while the chart
    // still shows NETWEB.
    setTradeHistory([makeTrade()], "SBILIFE");
    openStage("trades");
    await waitFor(() => expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument());
    expect(lastProps()?.symbol).toBe("NETWEB");

    openStage("chart");
    fireEvent.click(screen.getByTestId("chart-tab-SBILIFE"));
    await waitFor(() =>
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "SBILIFE"),
    );
    openStage("trades");
    await waitFor(() => expect(lastProps()?.symbol).toBe("SBILIFE"));
    expect(lastProps()?.tradesCount).toBe(1);
  });
});

describe("BacktestPage equity strip", () => {
  async function runWithPooledTrades() {
    seedTwoSymbolResults();
    vi.mocked(runBacktest).mockResolvedValueOnce({
      pooled_trades: [{ symbol: "NETWEB", net_pnl: 9, exit_time: "2025-06-15T10:00:00Z" }],
    } as never);
    mountPage(false);
    await waitFor(() => expect(screen.getByTestId("echarts-container")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    // A run stages Results; the equity strip belongs to the Chart stage.
    await waitFor(() => expect(screen.getByTestId("stage-body-results")).toBeInTheDocument());
    openStage("chart");
    await waitFor(() =>
      expect(screen.getByTestId("backtest-equity-section")).toBeInTheDocument(),
    );
  }

  it("starts closed with one 24px header carrying the summary and toggle", async () => {
    await runWithPooledTrades();
    const header = screen.getByTestId("backtest-equity-header");
    expect(header).toHaveTextContent("Equity");
    expect(header).toHaveTextContent(/Final ₹/);
    expect(header).toHaveTextContent(/Max DD ₹/);
    const toggle = screen.getByTestId("backtest-equity-toggle");
    expect(toggle).toHaveTextContent("Show");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("backtest-equity-body")).not.toBeInTheDocument();
    // The old separate Hide row and duplicated stats row are gone.
    expect(screen.queryByTestId("backtest-equity-trades")).not.toBeInTheDocument();
  });

  it("opens a fixed 72px sparkline body (96px strip with the header) and hides again", async () => {
    await runWithPooledTrades();
    fireEvent.click(screen.getByTestId("backtest-equity-toggle"));
    const body = screen.getByTestId("backtest-equity-body");
    expect(body.style.height).toBe("72px");
    const host = await screen.findByTestId("backtest-equity-chart");
    expect(host.style.height).toBe("72px");
    expect(screen.getByTestId("backtest-equity-toggle")).toHaveTextContent("Hide");
    fireEvent.click(screen.getByTestId("backtest-equity-toggle"));
    expect(screen.queryByTestId("backtest-equity-body")).not.toBeInTheDocument();
  });

  it("never overrides the user's choice when the chart mode changes", async () => {
    await runWithPooledTrades();
    // User opens it in the all-trades view: entering per-trade mode must not close it.
    fireEvent.click(screen.getByTestId("backtest-equity-toggle"));
    expect(screen.getByTestId("backtest-equity-body")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("chart-mode-trades"));
    expect(screen.getByTestId("backtest-equity-body")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("chart-mode-all"));
    expect(screen.getByTestId("backtest-equity-body")).toBeInTheDocument();

    // And a Hide survives switching modes too.
    fireEvent.click(screen.getByTestId("backtest-equity-toggle"));
    expect(screen.queryByTestId("backtest-equity-body")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("chart-mode-trades"));
    fireEvent.click(screen.getByTestId("chart-mode-all"));
    expect(screen.queryByTestId("backtest-equity-body")).not.toBeInTheDocument();
  });
});

describe("BacktestPage progress and notices", () => {
  it("reports a re-run as a 2px toolbar progress bar, not a chip over the axes", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    await waitFor(() => expect(screen.getByTestId("echarts-container")).toBeInTheDocument());
    setRunning(true);
    setProgress({ current: 2, total: 4, message: "Fetching candles..." });
    const bar = await screen.findByTestId("progress-chip");
    expect(bar).toHaveAttribute("role", "progressbar");
    expect(bar).toHaveAttribute("aria-label", "2/4 · Fetching candles...");
    expect(bar.className).not.toContain("bottom-2");
    expect(bar.className).not.toContain("right-2");
    // The centred overlay stays reserved for the first run.
    expect(screen.queryByTestId("progress-overlay")).not.toBeInTheDocument();
  });

  it("keeps URL issues and errors in one notice slot (error wins)", async () => {
    setUrl("?p=not-valid-lz");
    setError("Failed to fetch");
    mountPage(false);
    expect(await screen.findByTestId("backtest-error")).toBeInTheDocument();
    expect(screen.getByTestId("backtest-notice-strip")).toBeInTheDocument();
    expect(screen.queryByTestId("backtest-url-banner")).not.toBeInTheDocument();
  });
});

describe("BacktestPage Monte Carlo panel", () => {
  it("mounts under Robustness and unmounts on sub-tab switch", async () => {
    mountPage(false);
    expect(screen.queryByTestId("mc-section-empty")).not.toBeInTheDocument();

    openStage("robustness");
    // Walk-forward is the default sub-tab, so Monte Carlo is not mounted yet.
    expect(screen.getByTestId("panel-toggle-walkforward")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByTestId("mc-section-empty")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("panel-toggle-montecarlo"));
    // No pooled trades in this mount: the section says what it needs instead
    // of simulating. The section is lazy (non-default surface), so the first
    // open also pays for compiling its chunk.
    expect(await screen.findByTestId("mc-section-empty", {}, { timeout: 10_000 })).toHaveTextContent(
      "Run a backtest with trades",
    );
    fireEvent.click(screen.getByTestId("panel-toggle-walkforward"));
    expect(screen.queryByTestId("mc-section-empty")).not.toBeInTheDocument();
  });
});

describe("BacktestPage stage shell (M6)", () => {
  it("defaults to Chart with exactly one mounted body", () => {
    mountPage(false);
    expect(screen.getByTestId("panel-toggle-chart")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("stage-body-chart")).toBeInTheDocument();
    expect(screen.queryByTestId("stage-body-results")).not.toBeInTheDocument();
    expect(screen.queryByTestId("stage-body-trades")).not.toBeInTheDocument();
  });

  it("keeps one roving tab stop per strip; arrows move focus without activating", () => {
    mountPage(false);
    const chart = screen.getByTestId("panel-toggle-chart");
    const results = screen.getByTestId("panel-toggle-results");
    expect(chart).toHaveAttribute("tabindex", "0");
    expect(results).toHaveAttribute("tabindex", "-1");

    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(document.activeElement).toBe(results);
    expect(results).toHaveAttribute("tabindex", "0");
    expect(chart).toHaveAttribute("tabindex", "-1");
    // Focus moved; selection did not.
    expect(chart).toHaveAttribute("aria-selected", "true");
    expect(results).toHaveAttribute("aria-selected", "false");

    fireEvent.keyDown(results, { key: "End" });
    expect(document.activeElement).toBe(screen.getByTestId("panel-toggle-robustness"));
    fireEvent.keyDown(screen.getByTestId("panel-toggle-robustness"), { key: "Home" });
    expect(document.activeElement).toBe(chart);
    // Still one tab stop after moving focus around.
    const stops = within(screen.getByTestId("stage-tabs"))
      .getAllByRole("tab")
      .filter((tab) => tab.getAttribute("tabindex") === "0");
    expect(stops).toHaveLength(1);
  });

  it("activates with Enter and moves focus to the new body heading", async () => {
    mountPage(false);
    const results = screen.getByTestId("panel-toggle-results");
    results.focus();
    fireEvent.keyDown(results, { key: "Enter" });

    await waitFor(() => expect(screen.getByTestId("stage-body-results")).toBeInTheDocument());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("stage-heading-results")),
    );
  });

  it("clicking a tab stages it and unmounts the previous body", () => {
    mountPage(false);
    openStage("edge");
    expect(screen.getByTestId("panel-toggle-edge")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("stage-body-edge")).toBeInTheDocument();
    expect(screen.queryByTestId("stage-body-chart")).not.toBeInTheDocument();
    const stops = within(screen.getByTestId("stage-tabs"))
      .getAllByRole("tab")
      .filter((tab) => tab.getAttribute("tabindex") === "0");
    expect(stops).toHaveLength(1);
  });

  it("restores the selected stage from storage on the next visit", async () => {
    mountPage(false);
    openStage("trades");
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem("alphashri.backtest.layout.v2") || "{}").stage).toBe(
        "trades",
      ),
    );
    cleanup();
    mountPage(false);
    expect(screen.getByTestId("panel-toggle-trades")).toHaveAttribute("aria-selected", "true");
  });

  it("does not yank an analysis stage when a run completes", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    openStage("edge");
    vi.mocked(runBacktest).mockResolvedValue({} as never);
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalled());
    expect(screen.getByTestId("stage-body-edge")).toBeInTheDocument();
    expect(screen.queryByTestId("stage-body-results")).not.toBeInTheDocument();
  });
});

describe("BacktestPage console bands (M6)", () => {
  it("renders the Run card with strategy, meta, status and one primary", () => {
    mountPage(false);
    expect(screen.getByTestId("run-card-strategy")).toHaveTextContent("Orb");
    expect(screen.getByTestId("run-card-meta")).toHaveTextContent("90d");
    expect(screen.getByTestId("run-card-meta")).toHaveTextContent("costs on");
    expect(screen.getByTestId("run-card-status")).toHaveTextContent("Ready");
    expect(screen.getByTestId("run-backtest-btn")).toBeEnabled();
    expect(screen.getByTestId("toolbar-run-btn")).toBeInTheDocument();
  });

  it("disables Run when no symbol is selected", () => {
    setSelectedSymbols([]);
    mountPage(false);
    expect(screen.getByTestId("run-backtest-btn")).toBeDisabled();
  });

  it("options run the save variant and clear the setup", async () => {
    vi.mocked(runBacktest).mockResolvedValue({} as never);
    mountPage(false);
    setDays(30);
    await waitFor(() => expect(screen.getByTestId("run-card-meta")).toHaveTextContent("30d"));

    await fireEvent.click(screen.getByTestId("run-card-menu-btn"));
    await fireEvent.click(await screen.findByTestId("run-card-run-save"));
    await waitFor(() => expect(vi.mocked(runBacktest)).toHaveBeenCalledWith(true));

    await fireEvent.click(screen.getByTestId("run-card-menu-btn"));
    await fireEvent.click(await screen.findByTestId("run-card-clear"));
    await waitFor(() => expect(screen.getByTestId("run-card-meta")).toHaveTextContent("90d"));
  });

  it("Run index mirrors the stage: one selection, live summaries, click stages", async () => {
    seedTwoSymbolResults();
    // Row summaries are the low-priority cells: hidden below a 440px rail.
    localStorage.setItem("alphashri.backtest.layout.v2", JSON.stringify({ railWidth: 440 }));
    mountPage(false);
    fireEvent.click(screen.getByTestId("run-index-toggle"));
    await waitFor(() => expect(screen.getByTestId("run-index-body")).toBeInTheDocument());

    expect(screen.getByTestId("run-index-summary")).toHaveTextContent("2 results · 2 trades");
    expect(screen.getByTestId("run-index-row-summary-results")).toHaveTextContent(
      "2 symbols · +₹10",
    );
    expect(screen.getByTestId("run-index-row-results")).not.toHaveAttribute("aria-current");

    fireEvent.click(screen.getByTestId("run-index-row-results"));
    expect(screen.getByTestId("panel-toggle-results")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("run-index-row-results")).toHaveAttribute("aria-current", "true");
    const selected = within(screen.getByTestId("run-index-body"))
      .getAllByRole("button")
      .filter((row) => row.getAttribute("aria-current") === "true");
    expect(selected).toHaveLength(1);

    fireEvent.keyDown(screen.getByTestId("run-index-row-results"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("run-index-row-trades"));
  });

  it("badges a count only while the body does not repeat it", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    expect(screen.getByTestId("stage-badge-results")).toHaveTextContent("2");
    expect(screen.getByTestId("stage-badge-trades")).toHaveTextContent("1");

    openStage("trades");
    // The ledger header repeats the trade count, so the tab badge goes away.
    expect(screen.queryByTestId("stage-badge-trades")).not.toBeInTheDocument();
    expect(screen.getByTestId("stage-badge-results")).toHaveTextContent("2");
  });

  it("passes hideRunActions and leaves no CSS hack (Run lives in the card)", () => {
    mountPage(false);
    expect(configProbe.props.at(-1)?.hideRunActions).toBe(true);
    expect(screen.queryByTestId("config-band-run-css")).not.toBeInTheDocument();
  });

  it("hideRunActions keeps Days/Costs and drops the footer run controls", () => {
    render(() => (
      <UIProvider>
        <RealBacktestConfig
          strategies={[]}
          variations={[]}
          selectedStrategy="orb"
          selectedVariation={null}
          params={{}}
          selectedSymbols={["NETWEB"]}
          days={90}
          includeCosts
          isRunning={false}
          saveToHistory
          onStrategyChange={() => {}}
          onVariationChange={() => {}}
          onParamChange={() => {}}
          onDaysChange={() => {}}
          onIncludeCostsChange={() => {}}
          onSaveToHistoryChange={() => {}}
          onSymbolsChange={() => {}}
          onReset={() => {}}
          onRun={() => {}}
          onRunAndSave={() => {}}
          hideRunActions
        />
      </UIProvider>
    ));
    // Grouped form is real, not a CSS overlay...
    expect(screen.getByTestId("config-section-universe")).toBeInTheDocument();
    expect(screen.getByTestId("config-section-window")).toBeInTheDocument();
    // ...the editable footer fields stay...
    expect(screen.getByTestId("days-input")).toBeInTheDocument();
    expect(screen.getByTestId("include-costs-checkbox")).toBeInTheDocument();
    // ...and the duplicated run cluster is gone by prop, not by CSS.
    expect(screen.queryByTestId("run-backtest-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("run-menu-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("reset-btn")).not.toBeInTheDocument();
  });
});

describe("BacktestPage M6 phase 2", () => {
  it("nests Walk-forward and Monte Carlo under Robustness with child-level selection", async () => {
    mountPage(false);
    fireEvent.click(screen.getByTestId("run-index-toggle"));
    await waitFor(() => expect(screen.getByTestId("run-index-body")).toBeInTheDocument());

    expect(within(screen.getByTestId("run-index-body")).getAllByRole("button")).toHaveLength(7);
    expect(screen.getByTestId("run-index-row-robustness")).toHaveAttribute("data-depth", "0");
    expect(screen.getByTestId("run-index-row-walkforward")).toHaveAttribute("data-depth", "1");
    expect(screen.getByTestId("run-index-row-montecarlo")).toHaveAttribute("data-depth", "1");

    fireEvent.click(screen.getByTestId("run-index-row-montecarlo"));
    expect(screen.getByTestId("panel-toggle-robustness")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("panel-toggle-montecarlo")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("run-index-row-montecarlo")).toHaveAttribute(
      "aria-current",
      "true",
    );
    // One selection: the parent is a group label, not a second selected row.
    expect(screen.getByTestId("run-index-row-robustness")).not.toHaveAttribute(
      "aria-current",
    );
    expect(screen.getByTestId("stage-body-robustness")).toBeInTheDocument();
  });

  it("Escape from a stage body returns focus to the selected index row", async () => {
    mountPage(false);
    fireEvent.click(screen.getByTestId("run-index-toggle"));
    openStage("edge");

    const heading = screen.getByTestId("stage-heading-edge");
    heading.focus();
    fireEvent.keyDown(heading, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByTestId("run-index-row-edge"));
  });

  it("Escape returns to the stage tab when the index is closed", () => {
    mountPage(false);
    openStage("edge");

    const heading = screen.getByTestId("stage-heading-edge");
    heading.focus();
    fireEvent.keyDown(heading, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByTestId("panel-toggle-edge"));
  });

  it("asks before resetting the layout and can cancel", () => {
    mountPage(false);
    openStage("edge");

    fireEvent.click(screen.getByTestId("toolbar-reset-layout"));
    expect(screen.getByTestId("reset-layout-confirm")).toBeInTheDocument();
    expect(screen.getByTestId("panel-toggle-edge")).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByTestId("reset-layout-cancel-btn"));
    expect(screen.queryByTestId("reset-layout-confirm")).not.toBeInTheDocument();
    expect(screen.getByTestId("panel-toggle-edge")).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByTestId("toolbar-reset-layout"));
    fireEvent.click(screen.getByTestId("reset-layout-confirm-btn"));
    expect(screen.getByTestId("panel-toggle-chart")).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByTestId("reset-layout-confirm")).not.toBeInTheDocument();
  });

  it("uses the stage's verbatim tab labels in the robustness index summary", async () => {
    localStorage.setItem("alphashri.backtest.layout.v2", JSON.stringify({ railWidth: 440 }));
    mountPage(false);
    fireEvent.click(screen.getByTestId("run-index-toggle"));
    await waitFor(() => expect(screen.getByTestId("run-index-body")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("run-index-row-robustness"));
    expect(screen.getByTestId("run-index-row-summary-robustness")).toHaveTextContent(
      "Walk-forward",
    );
    fireEvent.click(screen.getByTestId("run-index-row-montecarlo"));
    expect(screen.getByTestId("run-index-row-summary-robustness")).toHaveTextContent(
      "Monte Carlo",
    );
  });

  it("hides low-priority index summaries below a 440px rail and keeps badges", async () => {
    seedTwoSymbolResults();
    mountPage(false); // 360 default
    fireEvent.click(screen.getByTestId("run-index-toggle"));
    await waitFor(() => expect(screen.getByTestId("run-index-body")).toBeInTheDocument());
    expect(screen.queryByTestId("run-index-row-summary-results")).not.toBeInTheDocument();
    expect(screen.getByTestId("stage-badge-results")).toBeInTheDocument();
    expect(screen.queryByText("Universe · Window · Parameters · Costs")).not.toBeInTheDocument();

    cleanup();
    localStorage.setItem("alphashri.backtest.layout.v2", JSON.stringify({ railWidth: 440 }));
    mountPage(false);
    fireEvent.click(screen.getByTestId("run-index-toggle"));
    await waitFor(() =>
      expect(screen.getByTestId("run-index-row-summary-results")).toBeInTheDocument(),
    );
  });

  it("Back to trades restores the ledger after a zoom", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    openStage("trades");
    await waitFor(() => expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("probe-trade-row"));

    openStage("chart");
    await waitFor(() => expect(screen.getByTestId("chart-zoom-chip")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("back-to-trades"));

    expect(screen.getByTestId("panel-toggle-trades")).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument());
  });

  it("shows a dated IST provenance for a history load when the saved timestamp is forwarded", async () => {
    seedTwoSymbolResults();
    render(() => (
      <UIProvider>
        <BacktestPage historySavedAt="2026-11-02T09:15:00Z" />
      </UIProvider>
    ));
    openStage("results");

    await waitFor(() => {
      const line = screen.getByTestId("run-provenance-line");
      expect(line).toHaveTextContent(/^Loaded from history/);
      expect(line).toHaveTextContent(formatHistorySavedAt("2026-11-02T09:15:00Z")!);
    });
    // The dated label does not change the stale contract.
    setDays(30);
    await waitFor(() => expect(screen.getByTestId("stale-results-badge")).toBeInTheDocument());
  });
});

describe("BacktestPage trades empty body", () => {
  it("keeps the trade table mounted for an empty ledger and forwards the picker", async () => {
    setTradeHistory([], "TEST");
    mountPage(false);
    openStage("trades");

    await waitFor(() => expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument());
    expect(lastProps()?.tradesCount).toBe(0);
    expect(lastProps()?.onPickSymbol).toBeTypeOf("function");
  });

  it("activating Trades with no symbol focuses the body and keeps the picker in-stage", async () => {
    setSelectedSymbols([]);
    setTradeHistory(null, null);
    mountPage(false);
    openStage("trades");

    const empty = await screen.findByTestId("trades-no-symbol");
    await waitFor(() => expect(document.activeElement).toBe(empty));
    expect(empty).toHaveAttribute("tabindex", "-1");
    const stageBody = screen.getByTestId("stage-body-trades");
    expect(stageBody.contains(empty)).toBe(true);
    // The next tab stop is the in-body action, never the rail.
    const pick = screen.getByTestId("trades-pick-symbol");
    expect(empty.contains(pick)).toBe(true);

    fireEvent.click(pick);
    expect(document.activeElement).toBe(screen.getByTestId("symbol-multiselect"));
  });

  it("the real empty trade table focuses its body on mount and exposes the picker", async () => {
    const { TradeHistoryTable: RealTradeHistoryTable } = await vi.importActual<
      typeof import("./TradeHistoryTable")
    >("./TradeHistoryTable");
    const onPick = vi.fn();
    render(() => (
      <UIProvider>
        <RealTradeHistoryTable
          symbol="NETWEB"
          trades={[]}
          sortColumn="entry_time"
          sortDirection="desc"
          onSort={() => {}}
          onRowClick={() => {}}
          onClose={() => {}}
          onPickSymbol={onPick}
        />
      </UIProvider>
    ));

    const empty = await screen.findByTestId("trade-history-empty");
    await waitFor(() => expect(document.activeElement).toBe(empty));
    const pick = screen.getByTestId("trade-history-pick-symbol");
    expect(empty.contains(pick)).toBe(true);
    fireEvent.click(pick);
    expect(onPick).toHaveBeenCalledTimes(1);
  });
});

describe("BacktestPage short share URLs", () => {
  const nifty50 = [...BACKTEST_UNIVERSES.nifty50];

  it("hydrates ?u=nifty50&v=42&d=180 into the locked config and keeps the short URL", async () => {
    setStrategies(LOCKED_STRATEGIES as never);
    setVariations(LOCKED_VARIATIONS as never);
    setUrl("?u=nifty50&v=42&d=180");
    mountPage(false);

    await waitFor(() =>
      expect(screen.getByTestId("backtest-preset-label")).toHaveTextContent("Locked EMA 9/21 (1:2)"),
    );
    expect(screen.queryByTestId("backtest-url-banner")).not.toBeInTheDocument();
    const state = getBacktestState();
    expect(state.selectedSymbols).toEqual(nifty50);
    expect(state.selectedVariation).toBe("42");
    expect(state.selectedStrategy).toBe("ema_cross");
    expect(state.days).toBe(180);
    expect(state.params).toMatchObject({
      ema_fast_period: 9,
      ema_slow_period: 21,
      risk_reward: "1:2",
      trail_arm_pct: 0.2,
    });
    expect(isLockedVariation(LOCKED_VARIATION as never, state.params)).toBe(true);
    expect(configProbe.props.at(-1)?.selectedVariation).toBe("42");

    await waitFor(() => expect(window.location.search).toBe("?u=nifty50&v=42&d=180"));
    expect(window.location.search.length).toBeLessThan(30);
    expect(window.location.search).not.toContain("%2B");
  });

  it("hydrates the short URL identically to the legacy 50-symbol %2B ?p= link", async () => {
    setStrategies(LOCKED_STRATEGIES as never);
    setVariations(LOCKED_VARIATIONS as never);
    setUrl(`?p=${LOCKED_SHARED_P}`);
    mountPage(false);
    await waitFor(() => expect(getBacktestState().selectedVariation).toBe("42"));
    const legacySignature = backtestConfigSignature(getBacktestState());
    const legacyParams = { ...getBacktestState().params };
    cleanup();

    resetBacktestState();
    setStrategies(LOCKED_STRATEGIES as never);
    setVariations(LOCKED_VARIATIONS as never);
    setUrl("?u=nifty50&v=42");
    mountPage(false);
    await waitFor(() => expect(getBacktestState().selectedVariation).toBe("42"));
    expect(backtestConfigSignature(getBacktestState())).toBe(legacySignature);
    expect(getBacktestState().params).toEqual(legacyParams);
    expect(isLockedVariation(LOCKED_VARIATION as never, getBacktestState().params)).toBe(true);
    await waitFor(() => expect(window.location.search).toBe("?u=nifty50&v=42"));
  });

  it("ignores an unknown u preset without a notice while still applying v", async () => {
    setStrategies(LOCKED_STRATEGIES as never);
    setVariations(LOCKED_VARIATIONS as never);
    setUrl("?u=not-a-real-index&v=42");
    mountPage(false);

    await waitFor(() => expect(getBacktestState().selectedVariation).toBe("42"));
    expect(screen.queryByTestId("backtest-url-banner")).not.toBeInTheDocument();
    expect(getBacktestState().selectedSymbols).toEqual(["NETWEB", "SBILIFE"]);
  });

  it("switches back to ?p= for custom symbols and restores ?u= on a reordered preset", async () => {
    setStrategies(LOCKED_STRATEGIES as never);
    setVariations(LOCKED_VARIATIONS as never);
    setUrl("?u=nifty50&v=42");
    mountPage(false);
    await waitFor(() => expect(window.location.search).toBe("?u=nifty50&v=42"));

    setSelectedSymbols(["TCS", "RELIANCE"]);
    await waitFor(() => {
      const p = new URLSearchParams(window.location.search);
      expect(p.get("u")).toBeNull();
      expect(decodeConfig(p.get("p") ?? "")?.symbols).toEqual(["TCS", "RELIANCE"]);
    });

    setSelectedSymbols([...nifty50].reverse());
    await waitFor(() => expect(window.location.search).toBe("?u=nifty50&v=42"));
  });
});

describe("sortResults", () => {
  const row = (symbol: string, pf: unknown) => ({ symbol, pf });

  it("ranks an all-win symbol (pf null = infinite) above every finite factor", () => {
    const rows = [row("LOW", 0.5), row("ALLWIN", null), row("HIGH", 3)];
    expect(sortResults(rows, "pf", "desc").map((r) => r.symbol)).toEqual(["ALLWIN", "HIGH", "LOW"]);
    expect(sortResults(rows, "pf", "asc").map((r) => r.symbol)).toEqual(["LOW", "HIGH", "ALLWIN"]);
  });

  it("trails missing pf in both directions instead of producing NaN", () => {
    const rows = [row("MISSING", undefined), row("TWO", 2), row("ONE", 1)];
    expect(sortResults(rows, "pf", "desc").map((r) => r.symbol)).toEqual(["TWO", "ONE", "MISSING"]);
    expect(sortResults(rows, "pf", "asc").map((r) => r.symbol)).toEqual(["ONE", "TWO", "MISSING"]);
  });

  it("returns an empty list for null results", () => {
    expect(sortResults(null, "pf", "desc")).toEqual([]);
  });
});

describe("BacktestPage history quick-use", () => {
  it("saves every primary Run to history by default", async () => {
    vi.mocked(runBacktest).mockResolvedValue({} as never);
    mountPage(false);
    fireEvent.click(screen.getByTestId("run-backtest-btn"));
    await waitFor(() => expect(runBacktest).toHaveBeenCalledWith(true));
  });

  it("History tab reaches saved runs and Load restores results with a dated IST provenance", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    openStage("results");
    fireEvent.click(screen.getByTestId("backtest-tab-history"));
    expect(await screen.findByTestId("history-tab-probe")).toHaveAttribute("data-active", "true");

    fireEvent.click(screen.getByTestId("probe-history-load"));
    await waitFor(() =>
      expect(screen.getByTestId("panel-toggle-results")).toHaveAttribute("aria-selected", "true"),
    );
    const line = screen.getByTestId("run-provenance-line");
    expect(line).toHaveTextContent(/^Loaded from history/);
    expect(line).toHaveTextContent(formatHistorySavedAt("2026-11-10T10:30:00.000Z")!);
    expect(line).toHaveTextContent("10 Nov 2026, 16:00");
  });

  it("?p= URL sync does not clobber a locked variation restored from history", async () => {
    setStrategies(LOCKED_STRATEGIES as never);
    setVariations(LOCKED_VARIATIONS as never);
    setUrl(`?p=${LOCKED_SHARED_P}`);
    mountPage(false);
    await waitFor(() => expect(getBacktestState().selectedVariation).toBe("42"));
    // User loads a saved run that restores the locked variation + results.
    setSelectedVariation("42");
    setResults(
      [{ symbol: "RELIANCE", net_pnl: 500, trades: 3 }] as never,
      { net_pnl: 500, win_rate: 66.7, trades: 3 } as never,
    );
    openStage("results");
    fireEvent.click(screen.getByTestId("backtest-tab-history"));
    fireEvent.click(screen.getByTestId("probe-history-load"));
    await waitFor(() => expect(window.location.search).not.toContain("?p="));
    const state = getBacktestState();
    expect(state.selectedVariation).toBe("42");
    expect(state.selectedStrategy).toBe("ema_cross");
    expect(state.params).toMatchObject({ risk_reward: "1:2", min_day_return_pct: 1.0 });
    expect(isLockedVariation(LOCKED_VARIATION as never, state.params)).toBe(true);
    expect(state.results).toEqual([{ symbol: "RELIANCE", net_pnl: 500, trades: 3 }]);
  });
});

describe("BacktestPage portfolio alpha routing", () => {
  const DD_VARIATION = {
    id: "dd-variation-uuid",
    internal_id: 44,
    name: "DD Dip Band Overlay (NIFTY50)",
    strategy_type: "DD_DIP_BAND",
    description: "Locked portfolio alpha",
    is_template: false,
    is_active: true,
    is_default: false,
    params_json: {
      locked: true,
      timeframe: 1440,
      days: 2190,
      lookback_peak: 120,
      dd_low_pct: 2.0,
      dd_high_pct: 6.0,
      rebalance: "month_start",
    },
  };
  const PORTFOLIO_STRATEGIES = [
    ...LOCKED_STRATEGIES,
    { id: "dd_dip_band", name: "DD Dip Band Overlay", description: "", params: [] },
  ];
  const PORTFOLIO_VARIATIONS = [...LOCKED_VARIATIONS, DD_VARIATION];

  const portfolioPayload = () => ({
    strategy: "dd_dip_band",
    config: { strategy: "dd_dip_band", days: 2190, lookback_peak: 120 },
    results: [
      { symbol: "RELIANCE", net_pnl: 1200000, trades: 0, win_rate: 0, pf: null },
      { symbol: "TCS", net_pnl: 720000, trades: 0, win_rate: 0, pf: null },
    ],
    totals: {
      net_pnl: 19238955,
      gross_pnl: 19300000,
      total_costs: 61045,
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
      { date: "2020-01-01", equity: 1000000, exposure: 1 },
      { date: "2026-01-01", equity: 29238955, exposure: 0 },
    ],
    portfolio_trades: [{ date: "2023-01-01", action: "CASH_SWITCH", exposure: 0 }],
    per_symbol: [
      { symbol: "RELIANCE", net_pnl: 1200000, contribution_pct: 6.24 },
      { symbol: "TCS", net_pnl: 720000, contribution_pct: 3.74 },
    ],
  });

  function mockPortfolioRun() {
    vi.mocked(runPortfolioBacktest).mockImplementationOnce(async (request) => {
      const data = portfolioPayload();
      setResults(
        data.results as never,
        {
          ...data.totals,
          buy_hold: data.buy_hold,
          portfolio_detail: {
            strategy: data.strategy,
            config: data.config,
            stats: data.stats,
            equity_curve: data.equity_curve,
            portfolio_trades: data.portfolio_trades,
            per_symbol: data.per_symbol,
          },
        } as never,
      );
      return data as never;
    });
  }

  it("routes a locked dd_dip_band run through runPortfolioBacktest with days=2190 and shows portfolio summary", async () => {
    setStrategies(PORTFOLIO_STRATEGIES as never);
    setVariations(PORTFOLIO_VARIATIONS as never);
    setSelectedVariation("44");
    setSelectedSymbols(["RELIANCE", "TCS"]);
    mockPortfolioRun();
    mountPage(false);

    expect(configProbe.props.at(-1)?.selectedStrategy).toBe("dd_dip_band");
    fireEvent.click(screen.getByTestId("toolbar-run-btn"));

    await waitFor(() => expect(runPortfolioBacktest).toHaveBeenCalledTimes(1));
    expect(runBacktest).not.toHaveBeenCalled();
    expect(vi.mocked(runPortfolioBacktest).mock.calls[0][0]).toMatchObject({
      strategy: "dd_dip_band",
      symbols: ["RELIANCE", "TCS"],
      days: 2190,
      params: {
        peak_window: 120,
        dip_low_pct: 2.0,
        dip_high_pct: 6.0,
        rebalance: "monthly",
      },
    });

    await waitFor(() => expect(screen.getByTestId("summary-portfolio-section")).toBeInTheDocument());
    expect(screen.getByTestId("summary-net-pnl")).toHaveTextContent("+₹19239.0K");
    expect(screen.getByTestId("summary-wr")).toHaveTextContent("58%");
    expect(screen.getByTestId("summary-pf")).toHaveTextContent("1.9");
    expect(screen.getByTestId("summary-buy-hold-delta")).toHaveTextContent("+₹4142.6K");
    expect(screen.getByTestId("portfolio-equity-path")).toHaveAttribute("points");
    expect(screen.getByTestId("portfolio-row-RELIANCE")).toBeInTheDocument();
  });

  it("hydrates ?u=nifty50&v=44 for a portfolio alpha and keeps the short URL", async () => {
    setStrategies(PORTFOLIO_STRATEGIES as never);
    setVariations(PORTFOLIO_VARIATIONS as never);
    setUrl("?u=nifty50&v=44");
    mockPortfolioRun();
    mountPage(false);

    await waitFor(() => expect(getBacktestState().selectedVariation).toBe("44"));
    expect(getBacktestState().selectedStrategy).toBe("dd_dip_band");
    expect(getBacktestState().days).toBe(2190);
    expect(getBacktestState().selectedSymbols).toEqual([...BACKTEST_UNIVERSES.nifty50]);
    expect(isLockedVariation(DD_VARIATION as never, getBacktestState().params)).toBe(true);
    await waitFor(() => expect(window.location.search).toBe("?u=nifty50&v=44"));

    fireEvent.click(screen.getByTestId("toolbar-run-btn"));
    await waitFor(() => expect(runPortfolioBacktest).toHaveBeenCalledTimes(1));
    expect(vi.mocked(runPortfolioBacktest).mock.calls[0][0]).toMatchObject({
      strategy: "dd_dip_band",
      days: 2190,
    });
  });
});

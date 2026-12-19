// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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

// A probe for the props the page hands to the unified (prop-sorted) table.
const tradeTable = vi.hoisted(() => ({
  props: [] as Array<{
    sortColumn: string;
    sortDirection: string;
    onSort: (col: string) => void;
    symbol?: string;
    tradesCount?: number;
  }>,
}));

vi.mock("./index", async () => {
  const { createEffect } = await import("solid-js");
  return {
    BacktestConfig: () => null,
    BacktestProgress: () => null,
    BacktestSummary: () => null,
    BacktestResultsTable: (props: { results?: Array<{ symbol: string; trades?: number }> }) => {
      const el = document.createElement("div");
      el.setAttribute("data-testid", "results-table-probe");
      createEffect(() => {
        el.textContent = (props.results ?? []).map((r) => r.symbol).join(",");
      });
      return el;
    },
    BacktestHistory: (props: { active?: boolean }) => {
      const el = document.createElement("div");
      el.setAttribute("data-testid", "history-tab-probe");
      el.setAttribute("data-active", props.active ? "true" : "false");
      return el;
    },
    TradeHistoryTable: (props: {
      sortColumn: string;
      sortDirection: string;
      onSort: (col: string) => void;
      onClose?: () => void;
      symbol?: string;
      trades?: unknown[];
    }) => {
      createEffect(() => {
        tradeTable.props.push({
          sortColumn: props.sortColumn,
          sortDirection: props.sortDirection,
          onSort: props.onSort,
          symbol: props.symbol,
          tradesCount: props.trades?.length,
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
      return el;
    },
  };
});

vi.mock("../../api/backtest", () => ({
  runBacktest: vi.fn(),
  fetchStrategies: vi.fn(async () => {}),
  fetchVariations: vi.fn(async () => {}),
  fetchChartData: vi.fn(async () => {}),
  fetchProgress: vi.fn(async () => null),
  getLastBacktestRunCapture: vi.fn(() => null),
}));

vi.mock("../../state/holidays", () => ({
  getHolidayState: () => ({ holidays: [] }),
  subscribeToHolidays: () => () => {},
  loadHolidays: vi.fn(),
}));

vi.mock("./BacktestChart", async () => {
  const { createEffect } = await import("solid-js");
  return {
    zoomToTrade: vi.fn(),
    BacktestChart: (props: { symbol: string; strategyId?: string | null }) => {
      const el = document.createElement("div");
      el.setAttribute("data-testid", "echarts-container");
      createEffect(() => {
        el.setAttribute("data-symbol", props.symbol);
        el.setAttribute("data-strategy", props.strategyId ?? "");
      });
      return el;
    },
  };
});

import { BacktestPage } from "./BacktestPage";
import { decodeConfig } from "./useBacktestQueryParams";
import {
  DEFAULT_DAYS,
  getBacktestState,
  resetBacktestState,
  setDays,
  setParams,
  setSelectedSymbols,
  setSelectedStrategy,
  setSelectedVariationId,
  setTradeHistory,
  setResults,
  setChartDataBatch,
  setStrategies,
  setRunning,
  setProgress,
  setError,
  setVariations,
} from "../../state/backtest";
import { fetchChartData, fetchProgress, fetchStrategies, fetchVariations, runBacktest } from "../../api/backtest";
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

function mountPage(openTradesPanel = true) {
  const result = render(() => (
    <UIProvider>
      <BacktestPage />
    </UIProvider>
  ));
  // D11: the page no longer auto-opens Trades on results — tests that need the
  // trades probe open the panel explicitly.
  if (openTradesPanel) {
    const toggle = screen.queryByTestId("panel-toggle-trades");
    if (toggle) fireEvent.click(toggle);
  }
  return result;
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

beforeEach(() => {
  localStorage.clear();
  prefsMock.ids.length = 0;
  prefsMock.sortingCalls.length = 0;
  tradeTable.props.length = 0;
  seed([]);
  setUrl("");
  resetBacktestState();
  setTradeHistory([makeTrade()], "TEST");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setUrl("");
});

describe("BacktestPage viewport shell", () => {
  it("keeps the route fixed so panels and the trade chart own scrolling", () => {
    mountPage();
    const shell = screen.getByTestId("backtest-view");
    expect(shell).toHaveClass("h-full", "min-h-0", "flex", "flex-col", "overflow-hidden");
    expect(screen.getByTestId("backtest-rail")).toHaveClass("h-full", "min-h-0", "overflow-hidden");
  });
});

describe("BacktestPage trade-history sort persistence", () => {
  it("hydrates a single saved sort entry into sortColumn/sortDirection", async () => {
    seed([{ id: "net_pnl", desc: false }]);
    mountPage();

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
    mountPage();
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
    mountPage();
    await waitFor(() => expect(lastProps()?.sortDirection).toBe("desc"));

    fireEvent.click(screen.getByTestId("probe-sort-entry-price"));

    await waitFor(() => {
      expect(prefsMock.sortingCalls.at(-1)).toEqual([{ id: "entry_price", desc: false }]);
    });
    expect(lastProps()?.sortDirection).toBe("asc");
  });

  it("keeps the page default and does not write when saved sorting is empty", async () => {
    seed([]);
    mountPage();

    await waitFor(() => expect(lastProps()).toBeDefined());
    expect(lastProps()?.sortColumn).toBe("entry_time");
    expect(lastProps()?.sortDirection).toBe("desc");
    expect(prefsMock.sortingCalls).toHaveLength(0);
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
});

describe("BacktestPage edge stats wiring", () => {
  it("passes the run response stats to the edge panel and clears them on symbol change", async () => {
    const stats = {
      edge: {
        byHour: [
          { key: "10", label: "10–11", count: 5, wins: 4, losses: 1, net_pnl: 500 },
          { key: "14", label: "14–15", count: 3, wins: 0, losses: 3, net_pnl: -90 },
        ],
      },
    };
    vi.mocked(runBacktest).mockResolvedValueOnce({ stats } as never);
    mountPage();
    fireEvent.click(screen.getByTestId("panel-toggle-edge"));
    // Seeded trade is 09:30Z = 15:00 IST, so client buckets say 15–16 pre-run.
    await waitFor(() => expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("15–16"));

    fireEvent.click(screen.getByTestId("toolbar-run-btn"));

    await waitFor(() => expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("10–11"));
    expect(vi.mocked(runBacktest)).toHaveBeenCalledWith(false);

    setSelectedSymbols(["OTHER"]);
    await waitFor(() => expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("15–16"));
    expect(screen.getByTestId("edge-insight-best")).not.toHaveTextContent("10–11");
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
    // The zero-trade symbol rows stay visible in the Results panel.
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

describe("BacktestPage panel auto-open (D11)", () => {
  it("auto-opens Results only; Trades stays collapsed with its badge", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    await waitFor(() => {
      expect(screen.getByTestId("panel-results")).toHaveAttribute("data-open", "true");
    });
    expect(screen.getByTestId("panel-trades")).toHaveAttribute("data-open", "false");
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
    expect(screen.getByTestId("echarts-container")).toBeInTheDocument();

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
    await waitFor(() => expect(screen.getByTestId("echarts-container")).toBeInTheDocument());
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

  it("seeds the submitted signature when results arrive without an in-page run (F4a)", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    await waitFor(() => expect(screen.getByTestId("echarts-container")).toBeInTheDocument());
    expect(screen.queryByTestId("stale-results-badge")).not.toBeInTheDocument();

    setSelectedSymbols(["OTHER"]);
    await waitFor(() => expect(screen.getByTestId("stale-results-badge")).toBeInTheDocument());
  });
});

describe("BacktestPage closed trades recovery (F2)", () => {
  it("closing trades shows closed copy, and re-selecting the symbol tab reopens them", async () => {
    seedTwoSymbolResults();
    mountPage(false);
    await waitFor(() => expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "NETWEB"));
    fireEvent.click(screen.getByTestId("panel-toggle-trades"));
    await waitFor(() => expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("probe-close-trades"));
    await waitFor(() => {
      expect(screen.getByText(/Trades closed — pick the symbol tab to reopen/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/No trades for NETWEB/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("chart-tab-SBILIFE"));
    await waitFor(() => expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "SBILIFE"));
    fireEvent.click(screen.getByTestId("chart-tab-NETWEB"));
    await waitFor(() => {
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "NETWEB");
      expect(screen.getByTestId("trade-table-probe")).toBeInTheDocument();
    });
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

    await waitFor(() => expect(getBacktestState().days).toBe(3650));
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
    fireEvent.click(screen.getByTestId("panel-toggle-trades"));
    await waitFor(() => {
      expect(screen.getByTestId("panel-toggle-trades")).toHaveTextContent("Trades — NETWEB");
    });
    expect(lastProps()?.symbol).toBe("NETWEB");

    fireEvent.click(screen.getByTestId("chart-tab-SBILIFE"));
    await waitFor(() => {
      expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "SBILIFE");
      expect(screen.getByTestId("panel-toggle-trades")).toHaveTextContent("Trades — SBILIFE");
    });
    expect(lastProps()?.symbol).toBe("SBILIFE");
    expect(lastProps()?.tradesCount).toBe(1);
  });
});

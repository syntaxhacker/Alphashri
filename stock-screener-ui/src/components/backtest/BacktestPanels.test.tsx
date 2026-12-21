// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { BacktestLeftPanel, BacktestRunProgress } from "./BacktestPanels";
import type { BacktestHistoryItem } from "../../types/backtest";
import "@testing-library/jest-dom/vitest";

const historyApi = vi.hoisted(() => ({
  fetchBacktestHistory: vi.fn(async () => [] as unknown[]),
  deleteBacktest: vi.fn(async () => true),
  fetchBacktestDetails: vi.fn(async () => null as unknown),
}));

vi.mock("../../api/backtest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/backtest")>();
  return {
    ...actual,
    fetchBacktestHistory: historyApi.fetchBacktestHistory,
    deleteBacktest: historyApi.deleteBacktest,
    fetchBacktestDetails: historyApi.fetchBacktestDetails,
  };
});

const historyItem: BacktestHistoryItem = {
  id: "bt-1",
  user_id: 1,
  strategy_id: "orb",
  strategy_name: "ORB Best",
  parameters: { days: 90 },
  symbols: ["RELIANCE", "TCS"],
  metrics: { total_pnl: 12500, total_pnl_pct: 8.4, win_rate: 62.5, total_trades: 16 },
  created_at: "2026-11-10T10:30:00.000Z",
};

beforeEach(() => {
  historyApi.fetchBacktestHistory.mockReset();
  historyApi.deleteBacktest.mockReset();
  historyApi.fetchBacktestDetails.mockReset();
  historyApi.fetchBacktestHistory.mockResolvedValue([]);
  historyApi.deleteBacktest.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

type LeftPanelProps = Parameters<typeof BacktestLeftPanel>[0];

function baseProps(): LeftPanelProps {
  return {
    activeTab: "results",
    setActiveTab: () => {},
    isRunning: false,
    progress: { current: 0, total: 0, message: "" },
    results: null,
    totals: null,
    selectedChartSymbol: null,
    sortedResults: [],
    resultsSortColumn: "",
    resultsSortDirection: "asc",
    onRowClick: () => {},
    onSort: () => {},
  };
}

function renderPanel(overrides: Partial<LeftPanelProps> = {}) {
  return render(() => <BacktestLeftPanel {...baseProps()} {...overrides} />, { wrapper: Wrapper });
}

describe("BacktestLeftPanel tabs (rail-ux)", () => {
  it("renders a full-width balanced Results/History tab bar", async () => {
    const setActiveTab = vi.fn();
    render(
      () => (
        <BacktestLeftPanel
          activeTab="results"
          setActiveTab={setActiveTab}
          isRunning={false}
          progress={{ current: 0, total: 0, message: "" }}
          results={null}
          totals={null}
          selectedChartSymbol={null}
          sortedResults={[]}
          resultsSortColumn=""
          resultsSortDirection="asc"
          onRowClick={() => {}}
          onSort={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );
    const list = screen.getByTestId("backtest-left-tabs");
    expect(list.className).toContain("w-full");
    for (const id of ["backtest-tab-results", "backtest-tab-history"]) {
      expect(screen.getByTestId(id).className).toContain("flex-1");
    }
    expect(screen.getByTestId("results-empty")).toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("backtest-tab-history"));
    expect(setActiveTab).toHaveBeenCalledWith("history");
  });

  it("shows the pre-run empty panel, not the summary, before any run", () => {
    render(
      () => (
        <BacktestLeftPanel
          activeTab="results"
          setActiveTab={() => {}}
          isRunning={false}
          progress={{ current: 0, total: 0, message: "" }}
          results={null}
          totals={null}
          selectedChartSymbol={null}
          sortedResults={[]}
          resultsSortColumn=""
          resultsSortDirection="asc"
          onRowClick={() => {}}
          onSort={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("results-empty")).toHaveTextContent("No results yet. Run a backtest.");
    expect(screen.queryByTestId("results-summary")).not.toBeInTheDocument();
  });

  it("renders the summary above a scrollable results table when trades exist", () => {
    const rows = [
      { symbol: "AAA", net_pnl: 1200, trades: 4, win_rate: 50, pf: 1.4 },
      { symbol: "BBB", net_pnl: -300, trades: 2, win_rate: 0, pf: 0 },
    ];
    render(
      () => (
        <BacktestLeftPanel
          activeTab="results"
          setActiveTab={() => {}}
          isRunning={false}
          progress={{ current: 0, total: 0, message: "" }}
          results={rows}
          totals={{ net_pnl: 900, total_costs: 40, win_rate: 33, trades: 6, gross_pnl: 940, pf: 1.2 }}
          selectedChartSymbol={null}
          sortedResults={rows}
          resultsSortColumn="net_pnl"
          resultsSortDirection="desc"
          onRowClick={() => {}}
          onSort={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("results-summary")).toBeInTheDocument();
    expect(screen.getByTestId("backtest-results-scroll")).toBeInTheDocument();
    expect(screen.queryByTestId("results-no-trades")).not.toBeInTheDocument();
    expect(screen.queryByTestId("results-empty")).not.toBeInTheDocument();
  });

  it("dashes PF/WR on a zero-trade row while keeping the row visible", () => {
    const rows = [{ symbol: "ITC", net_pnl: -0.004, trades: 0, win_rate: 0, pf: 0 }];
    renderPanel({
      results: rows,
      sortedResults: rows,
      totals: { net_pnl: 0, total_costs: 0, win_rate: 0, trades: 0, gross_pnl: 0, pf: 0 },
    });
    expect(screen.getByTestId("result-row-ITC")).toBeInTheDocument();
    expect(screen.getByTestId("wr-ITC")).toHaveTextContent("—");
    expect(screen.getByTestId("pf-ITC")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-pf")).toHaveTextContent("—");
    expect(screen.getByTestId("summary-wr")).toHaveTextContent("—");
    expect(screen.queryByTestId("results-no-trades")).not.toBeInTheDocument();
  });

  it("renders a zero summary even when a zero-trade run carries no totals", () => {
    render(
      () => (
        <BacktestLeftPanel
          activeTab="results"
          setActiveTab={() => {}}
          isRunning={false}
          progress={{ current: 0, total: 0, message: "" }}
          results={[]}
          totals={null}
          selectedChartSymbol={null}
          sortedResults={[]}
          resultsSortColumn=""
          resultsSortDirection="asc"
          onRowClick={() => {}}
          onSort={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("results-summary")).toBeInTheDocument();
    expect(screen.getByTestId("summary-trades")).toHaveTextContent("0");
    expect(screen.getByTestId("results-no-trades")).toHaveTextContent("No trades matched this run.");
  });

  it("shows the zero-trade summary and completed message instead of the pre-run empty panel", () => {
    render(
      () => (
        <BacktestLeftPanel
          activeTab="results"
          setActiveTab={() => {}}
          isRunning={false}
          progress={{ current: 0, total: 0, message: "" }}
          results={[]}
          totals={{
            net_pnl: 0,
            total_costs: 0,
            win_rate: 0,
            trades: 0,
            gross_pnl: 0,
            stats: {
              by_side: [],
              by_hour: [],
              by_day: [],
              by_hold: [],
              by_exit_reason: [],
              avg_win: null,
              avg_loss: null,
              expectancy: null,
              profit_factor: null,
              max_drawdown: { abs_inr: 0, pct: null },
            },
          } as never}
          selectedChartSymbol={null}
          sortedResults={[]}
          resultsSortColumn=""
          resultsSortDirection="asc"
          onRowClick={() => {}}
          onSort={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );

    expect(screen.getByTestId("results-summary")).toBeInTheDocument();
    expect(screen.getByTestId("results-no-trades")).toHaveTextContent("No trades matched this run.");
    expect(screen.queryByTestId("results-empty")).not.toBeInTheDocument();
  });
});

describe("BacktestRunProgress", () => {
  it("renders an indeterminate message instead of 0/1 for a single-symbol run", () => {
    render(
      () => <BacktestRunProgress progress={{ current: 0, total: 1, message: "Starting..." }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("progress-container")).toBeInTheDocument();
    expect(screen.getByTestId("progress-message")).toHaveTextContent("Running backtest…");
    expect(screen.queryByTestId("progress-counter")).not.toBeInTheDocument();
    expect(screen.queryByText("0/1")).not.toBeInTheDocument();
    expect(screen.queryByText("Starting...")).not.toBeInTheDocument();
  });

  it("keeps the real counter for a multi-symbol run", () => {
    render(
      () => <BacktestRunProgress progress={{ current: 1, total: 3, message: "Completed AAA..." }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("progress-counter")).toHaveTextContent("1/3");
    expect(screen.getByTestId("progress-message")).toHaveTextContent("Completed AAA...");
  });
});

describe("BacktestLeftPanel accessibility", () => {
  it("names the tablist and links each mounted tab to its labelled tabpanel", () => {
    renderPanel();
    expect(
      screen.getByRole("tablist", { name: "Backtest results and history" }),
    ).toBeInTheDocument();
    const resultsTab = screen.getByRole("tab", { name: "Results" });
    const resultsPanel = screen.getByRole("tabpanel", { name: "Results" });
    expect(resultsTab).toHaveAttribute("aria-selected", "true");
    expect(resultsTab).toHaveAttribute("aria-controls", resultsPanel.id);
    expect(resultsPanel).toHaveAttribute("aria-labelledby", resultsTab.id);
    // The unmounted History panel must not leave a dangling aria-controls.
    expect(screen.getByRole("tab", { name: "History" })).not.toHaveAttribute("aria-controls");
  });

  it("exposes the results scrollport as a named, keyboard-focusable region in the empty state", () => {
    renderPanel();
    const region = screen.getByRole("region", { name: "Backtest results" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toContainElement(screen.getByTestId("results-empty"));
  });

  it("keeps the zero-trade summary and message inside the focusable results region", () => {
    renderPanel({ results: [], totals: null });
    const region = screen.getByRole("region", { name: "Backtest results" });
    expect(region).toContainElement(screen.getByTestId("results-summary"));
    expect(region).toContainElement(screen.getByTestId("results-no-trades"));
  });

  it("names the history scrollport and keeps the history panel reachable", async () => {
    renderPanel({ activeTab: "history" });
    const region = screen.getByRole("region", { name: "Backtest history" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(await screen.findByTestId("backtest-history-empty")).toBeInTheDocument();
    expect(region).toContainElement(screen.getByTestId("backtest-history-empty"));
  });

  it("shows the results scroll cue only while content remains below the fold", async () => {
    const rows = [{ symbol: "AAA", net_pnl: 1200, trades: 4, win_rate: 50, pf: 1.4 }];
    renderPanel({
      results: rows,
      sortedResults: rows,
      totals: { net_pnl: 1200, total_costs: 0, win_rate: 100, trades: 4, gross_pnl: 1200, pf: 1.4 },
    });
    const region = screen.getByRole("region", { name: "Backtest results" });
    Object.defineProperty(region, "scrollHeight", { configurable: true, value: 600 });
    Object.defineProperty(region, "clientHeight", { configurable: true, value: 300 });
    Object.defineProperty(region, "scrollTop", { configurable: true, value: 0, writable: true });

    await fireEvent.scroll(region);
    const cue = screen.getByTestId("backtest-results-scroll-cue");
    expect(cue).toBeInTheDocument();
    // The cue is a sibling strip below the scrollport, never an overlay on the
    // last visible row.
    expect(region).not.toContainElement(cue);
    expect(screen.getByTestId("backtest-panel-results")).toContainElement(cue);
    expect(cue.style.height).toBe("18px");
    expect(region).toContainElement(screen.getByTestId("summary-more-stats-toggle"));

    region.scrollTop = 300;
    await fireEvent.scroll(region);
    expect(screen.queryByTestId("backtest-results-scroll-cue")).not.toBeInTheDocument();
  });

  it("moves focus to the Results tab when loading a history item unmounts the History panel", async () => {
    historyApi.fetchBacktestHistory.mockResolvedValueOnce([historyItem]);
    historyApi.fetchBacktestDetails.mockResolvedValueOnce({
      ...historyItem,
      results: [],
      totals: { net_pnl: 0 },
      variation_id: null,
      chart_data: undefined,
    });

    function Harness() {
      const [tab, setTab] = createSignal<string | null>("history");
      return <BacktestLeftPanel {...baseProps()} activeTab={tab()} setActiveTab={setTab} />;
    }

    render(() => <Harness />, { wrapper: Wrapper });
    const load = await screen.findByTestId("history-load-btn-bt-1");
    load.focus();
    expect(load).toHaveFocus();

    await fireEvent.click(load);
    await waitFor(() =>
      expect(screen.getByTestId("backtest-tab-results")).toHaveFocus(),
    );
  });
});

describe("BacktestLeftPanel reset regression", () => {
  it("does not evaluate .length on null when results go from rows to null (reset)", async () => {
    let setResults: ((value: any[] | null) => void) | undefined;
    const rows = [{ symbol: "AAA", net_pnl: 1200, trades: 4, win_rate: 50, pf: 1.4 }];

    function Harness() {
      const [results, set] = createSignal<any[] | null>(rows);
      setResults = set;
      return (
        <BacktestLeftPanel
          {...baseProps()}
          results={results()}
          sortedResults={results() ?? []}
          totals={{ net_pnl: 1200, total_costs: 0, win_rate: 100, trades: 4, gross_pnl: 1200, pf: 1.4 }}
        />
      );
    }

    render(() => <Harness />, { wrapper: Wrapper });
    expect(screen.getByTestId("backtest-results-scroll")).toBeInTheDocument();

    expect(() => setResults!(null)).not.toThrow();
    await waitFor(() => expect(screen.getByTestId("results-empty")).toBeInTheDocument());
    expect(screen.queryByTestId("backtest-results-scroll")).not.toBeInTheDocument();
  });
});

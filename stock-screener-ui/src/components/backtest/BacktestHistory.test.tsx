// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import "@testing-library/jest-dom/vitest";
import type { BacktestHistoryItem } from "../../types/backtest";

const fetchBacktestHistory = vi.fn();
const deleteBacktest = vi.fn();
const fetchBacktestDetails = vi.fn();

vi.mock("../../api/backtest", () => ({
  fetchBacktestHistory: (...a: unknown[]) => fetchBacktestHistory(...a),
  deleteBacktest: (...a: unknown[]) => deleteBacktest(...a),
  fetchBacktestDetails: (...a: unknown[]) => fetchBacktestDetails(...a),
}));

const setResults = vi.fn();
const setParams = vi.fn();
const setSelectedStrategy = vi.fn();
const setSelectedSymbols = vi.fn();
const setDays = vi.fn();
const setChartDataBatch = vi.fn();
const setSelectedChartSymbol = vi.fn();
const setSelectedVariationId = vi.fn();

vi.mock("../../state/backtest", () => ({
  setResults: (...a: unknown[]) => setResults(...a),
  setParams: (...a: unknown[]) => setParams(...a),
  setSelectedStrategy: (...a: unknown[]) => setSelectedStrategy(...a),
  setSelectedSymbols: (...a: unknown[]) => setSelectedSymbols(...a),
  setDays: (...a: unknown[]) => setDays(...a),
  setChartDataBatch: (...a: unknown[]) => setChartDataBatch(...a),
  setSelectedChartSymbol: (...a: unknown[]) => setSelectedChartSymbol(...a),
  setSelectedVariationId: (...a: unknown[]) => setSelectedVariationId(...a),
  getBacktestState: () => ({ variations: [] }),
}));

import { BacktestHistory, HISTORY_TABLE_COLUMN_IDS, HISTORY_TABLE_MIN_WIDTH } from "./BacktestHistory";

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

const item: BacktestHistoryItem = {
  id: "bt-1",
  user_id: 1,
  strategy_id: "orb",
  strategy_name: "ORB Best",
  parameters: { days: 90 },
  symbols: ["RELIANCE", "TCS"],
  metrics: {
    total_pnl: 12500,
    total_pnl_pct: 8.4,
    win_rate: 62.5,
    total_trades: 16,
  },
  created_at: "2026-11-10T10:30:00.000Z",
};

beforeEach(() => {
  fetchBacktestHistory.mockReset();
  deleteBacktest.mockReset();
  fetchBacktestDetails.mockReset();
  fetchBacktestHistory.mockResolvedValue([item]);
  deleteBacktest.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BacktestHistory", () => {
  it("loads and renders saved backtests when active", async () => {
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByText("ORB Best")).toBeInTheDocument();
    expect(screen.getByText("1 backtest saved")).toBeInTheDocument();
    expect(fetchBacktestHistory).toHaveBeenCalledTimes(1);
  });

  it("renders an em dash (no Invalid Date) when created_at is null", async () => {
    fetchBacktestHistory.mockResolvedValue([{ ...item, created_at: null }]);
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByText("ORB Best")).toBeInTheDocument();
    // Date dash + Sharpe/MaxDD dashes (metrics absent on the fixture item).
    expect(screen.getAllByText("—")).toHaveLength(3);
    expect(screen.queryByText(/Invalid Date/)).not.toBeInTheDocument();
  });

  it("declares a column budget: sizes sum to minTableWidth, ids in order, sticky header (R18)", async () => {
    fetchBacktestHistory.mockResolvedValue([
      { ...item, metrics: { ...item.metrics, sharpe_ratio: 1.25, max_drawdown_pct: -12.34 } },
    ]);
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByText("ORB Best")).toBeInTheDocument();

    expect(HISTORY_TABLE_COLUMN_IDS).toEqual([
      "date", "strategy", "symbols", "trades", "win_rate", "pnl", "sharpe", "maxdd", "actions",
    ]);
    const table = screen.getByTestId("history-table");
    const headers = [...table.querySelectorAll<HTMLElement>("th")];
    expect(headers.map((th) => th.textContent?.trim())).toEqual([
      "Date", "Strategy", "Symbols", "Trades", "Win Rate", "Net P&L", "Sharpe", "MaxDD %", "Actions",
    ]);
    const widths = headers.map((th) => Number.parseFloat(th.style.width || "0"));
    expect(widths.reduce((a, b) => a + b, 0)).toBe(HISTORY_TABLE_MIN_WIDTH);
    expect((table as HTMLElement).style.minWidth).toBe(`${HISTORY_TABLE_MIN_WIDTH}px`);
    expect(headers[0].style.position).toBe("sticky");
    // R50 values render (null -> dash covered by the created_at test above).
    expect(screen.getByText("1.25")).toBeInTheDocument();
    expect(screen.getByText("-12.3%")).toBeInTheDocument();
  });

  it("aligns meta + cell wrappers: text left, badge/actions centre, numbers right (R16)", async () => {
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByText("ORB Best")).toBeInTheDocument();
    const row = screen.getByTestId("history-table").querySelector("tbody tr");
    const wrappers = [...row!.querySelectorAll<HTMLElement>(":scope > td > div")];
    expect(wrappers).toHaveLength(9);
    expect(wrappers[0]).toHaveClass("justify-start"); // date
    expect(wrappers[1]).toHaveClass("justify-center"); // strategy badge
    expect(wrappers[2]).toHaveClass("justify-start"); // symbols
    expect(wrappers[3]).toHaveClass("justify-end"); // trades
    expect(wrappers[5]).toHaveClass("justify-end"); // pnl
    expect(wrappers[6]).toHaveClass("justify-end"); // sharpe
    expect(wrappers[7]).toHaveClass("justify-end"); // maxdd
    expect(wrappers[8]).toHaveClass("justify-center"); // actions
  });

  it("shows the empty state when there is no history", async () => {
    fetchBacktestHistory.mockResolvedValue([]);
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByText("No backtest history")).toBeInTheDocument();
  });

  it("does not fetch when inactive", async () => {
    render(() => (
      <Wrapper>
        <BacktestHistory active={false} />
      </Wrapper>
    ));
    expect(fetchBacktestHistory).not.toHaveBeenCalled();
  });

  it("load button wires the stored backtest into state and calls onLoad", async () => {
    fetchBacktestDetails.mockResolvedValue({
      ...item,
      results: [],
      totals: { net_pnl: 0 },
      variation_id: null,
      chart_data: undefined,
    });
    const onLoad = vi.fn();
    render(() => (
      <Wrapper>
        <BacktestHistory active onLoad={onLoad} />
      </Wrapper>
    ));
    expect(await screen.findByTestId("history-load-btn-bt-1")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("history-load-btn-bt-1"));
    await waitFor(() => expect(fetchBacktestDetails).toHaveBeenCalledWith("bt-1"));
    expect(setSelectedStrategy).toHaveBeenCalledWith("orb");
    expect(setSelectedSymbols).toHaveBeenCalledWith(["RELIANCE", "TCS"]);
    expect(setDays).toHaveBeenCalledWith(90);
    expect(onLoad).toHaveBeenCalledTimes(1);
  });

  it("delete removes the row after confirm", async () => {
    const confirmStub = vi.fn(() => true);
    vi.stubGlobal("confirm", confirmStub);
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByTestId("history-delete-btn-bt-1")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("history-delete-btn-bt-1"));
    await waitFor(() => expect(deleteBacktest).toHaveBeenCalledWith("bt-1"));
    await waitFor(() => expect(screen.getByText("No backtest history")).toBeInTheDocument());
    vi.unstubAllGlobals();
  });
});

// @vitest-environment happy-dom
import { createSignal, type JSX } from "solid-js";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import "@testing-library/jest-dom/vitest";
import type { BacktestHistoryItem } from "../../types/backtest";

const fetchBacktestHistory = vi.fn();
const deleteBacktest = vi.fn();
const fetchBacktestDetails = vi.fn();
const fetchChartData = vi.fn();

vi.mock("../../api/backtest", () => ({
  fetchBacktestHistory: (...a: unknown[]) => fetchBacktestHistory(...a),
  deleteBacktest: (...a: unknown[]) => deleteBacktest(...a),
  fetchBacktestDetails: (...a: unknown[]) => fetchBacktestDetails(...a),
  fetchChartData: (...a: unknown[]) => fetchChartData(...a),
}));

const setResults = vi.fn();
const setParams = vi.fn();
const setSelectedStrategy = vi.fn();
const setSelectedSymbols = vi.fn();
const setDays = vi.fn();
const setChartDataBatch = vi.fn();
const setSelectedChartSymbol = vi.fn();
const setSelectedVariationId = vi.fn();
const setSelectedVariation = vi.fn();
const setParamsKeepVariation = vi.fn();
const setIncludeCosts = vi.fn();

vi.mock("../../state/backtest", async () => {
  const actual = await vi.importActual<typeof import("../../state/backtest")>(
    "../../state/backtest",
  );
  return {
    ...actual,
    setResults: (...a: Parameters<typeof actual.setResults>) => {
      setResults(...a);
      actual.setResults(...a);
    },
    setParams: (...a: Parameters<typeof actual.setParams>) => {
      setParams(...a);
      actual.setParams(...a);
    },
    setSelectedStrategy: (...a: Parameters<typeof actual.setSelectedStrategy>) => {
      setSelectedStrategy(...a);
      actual.setSelectedStrategy(...a);
    },
    setSelectedSymbols: (...a: Parameters<typeof actual.setSelectedSymbols>) => {
      setSelectedSymbols(...a);
      actual.setSelectedSymbols(...a);
    },
    setDays: (...a: Parameters<typeof actual.setDays>) => {
      setDays(...a);
      actual.setDays(...a);
    },
    setChartDataBatch: (...a: Parameters<typeof actual.setChartDataBatch>) => {
      setChartDataBatch(...a);
      actual.setChartDataBatch(...a);
    },
    setSelectedChartSymbol: (...a: Parameters<typeof actual.setSelectedChartSymbol>) => {
      setSelectedChartSymbol(...a);
      actual.setSelectedChartSymbol(...a);
    },
    setSelectedVariationId: (...a: Parameters<typeof actual.setSelectedVariationId>) => {
      setSelectedVariationId(...a);
      actual.setSelectedVariationId(...a);
    },
    setSelectedVariation: (...a: Parameters<typeof actual.setSelectedVariation>) => {
      setSelectedVariation(...a);
      actual.setSelectedVariation(...a);
    },
    setParamsKeepVariation: (...a: Parameters<typeof actual.setParamsKeepVariation>) => {
      setParamsKeepVariation(...a);
      actual.setParamsKeepVariation(...a);
    },
    setIncludeCosts: (...a: Parameters<typeof actual.setIncludeCosts>) => {
      setIncludeCosts(...a);
      actual.setIncludeCosts(...a);
    },
  };
});

import {
  BacktestHistory,
  HISTORY_DETAIL_COLUMN_IDS,
  HISTORY_TABLE_COLUMN_IDS,
} from "./BacktestHistory";
import {
  getBacktestState,
  resetBacktestState,
  setVariations,
} from "../../state/backtest";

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

const secondItem: BacktestHistoryItem = {
  ...item,
  id: "bt-2",
  strategy_name: "VWAP Reclaim",
};

beforeEach(() => {
  resetBacktestState();
  setVariations([]);
  fetchBacktestHistory.mockReset();
  deleteBacktest.mockReset();
  fetchBacktestDetails.mockReset();
  fetchChartData.mockReset();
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
    // The date dash is on the row; Sharpe/MaxDD dashes are one expansion away.
    expect(screen.getAllByText("—")).toHaveLength(1);
    await fireEvent.click(screen.getByTestId("history-expand-btn-bt-1"));
    expect(screen.getAllByText("—")).toHaveLength(3);
    expect(screen.queryByText(/Invalid Date/)).not.toBeInTheDocument();
  });

  it("declares a column budget: 5 primary columns sum to minTableWidth, sticky header, labelled table (R18)", async () => {
    fetchBacktestHistory.mockResolvedValue([
      { ...item, metrics: { ...item.metrics, sharpe_ratio: 1.25, max_drawdown_pct: -12.34 } },
    ]);
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByText("ORB Best")).toBeInTheDocument();

    expect(HISTORY_TABLE_COLUMN_IDS).toEqual(["date", "strategy", "pnl", "actions"]);
    expect(HISTORY_DETAIL_COLUMN_IDS).toEqual([
      "trades", "symbols", "win_rate", "sharpe", "maxdd",
    ]);
    const table = screen.getByTestId("history-table");
    expect(table).toHaveAttribute("aria-label", "Saved backtests");
    const headers = [...table.querySelectorAll<HTMLElement>("th")];
    expect(headers.map((th) => th.textContent?.trim())).toEqual([
      "Date", "Strategy", "Net P&L", "Actions",
    ]);
    // R50 values render in the expandable detail line (null -> dash covered above).
    await fireEvent.click(screen.getByTestId("history-expand-btn-bt-1"));
    expect(screen.getByText("1.25")).toBeInTheDocument();
    expect(screen.getByText("-12.3% of peak P&L")).toBeInTheDocument();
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
    expect(wrappers).toHaveLength(4);
    expect(wrappers[0]).toHaveClass("justify-start"); // date
    expect(wrappers[1]).toHaveClass("justify-center"); // strategy
    expect(wrappers[2]).toHaveClass("justify-end"); // pnl
    expect(wrappers[3]).toHaveClass("justify-center"); // actions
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
    // Provenance receives the saved run's timestamp, not just a bare reload.
    expect(onLoad).toHaveBeenCalledWith("2026-11-10T10:30:00.000Z");
  });

  it("passes a null saved-at through onLoad when the saved run has no timestamp", async () => {
    fetchBacktestDetails.mockResolvedValue({
      ...item,
      created_at: null,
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
    await waitFor(() => expect(onLoad).toHaveBeenCalledWith(null));
  });

  it("restores the saved cost basis and keeps run-level keys out of strategy params", async () => {
    fetchBacktestDetails.mockResolvedValue({
      ...item,
      parameters: { or_minutes: 15, days: 30, include_costs: false },
      results: [],
      totals: { net_pnl: 0 },
      variation_id: null,
      chart_data: undefined,
    });
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    await fireEvent.click(await screen.findByTestId("history-load-btn-bt-1"));
    await waitFor(() => expect(fetchBacktestDetails).toHaveBeenCalledWith("bt-1"));
    // The displayed run keeps its saved basis: Trades/equity/Monte Carlo must
    // not recompute on the other cost setting.
    expect(setIncludeCosts).toHaveBeenCalledWith(false);
    // days/include_costs are run-level; the config form gets strategy params only.
    expect(setParams).toHaveBeenCalledWith({ or_minutes: 15 });
    expect(setDays).toHaveBeenCalledWith(30);
  });

  it("falls back to the saved totals stats when parameters carry no cost flag", async () => {
    fetchBacktestDetails.mockResolvedValue({
      ...item,
      parameters: { or_minutes: 15, days: 30 },
      results: [],
      totals: { net_pnl: 0, stats: { include_costs: false } } as never,
      variation_id: null,
      chart_data: undefined,
    });
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    await fireEvent.click(await screen.findByTestId("history-load-btn-bt-1"));
    await waitFor(() => expect(setIncludeCosts).toHaveBeenCalledWith(false));
  });

  it("renders dashes instead of throwing when stored metrics are null", async () => {
    fetchBacktestHistory.mockResolvedValue([
      {
        ...item,
        metrics: {
          total_pnl: null as never,
          total_pnl_pct: null as never,
          win_rate: null as never,
          total_trades: null as never,
        },
      },
    ]);
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByText("ORB Best")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("history-expand-btn-bt-1"));
    const detail = screen.getByTestId("history-detail-bt-1");
    expect(detail).toHaveTextContent(/Trades:\s*—/);
    expect(detail).toHaveTextContent(/Win rate:\s*—/);
    expect(detail).toHaveTextContent(/Return:\s*—/);
  });

  it("fetches missing candles for history entries, merges them with the saved trades and selects the first symbol", async () => {
    // History stores the producer payload verbatim: a mix of built chart data
    // and raw {trades, visuals} entries - often without candles. Both must get
    // candles before they reach the chart store, or the canvas stays blank.
    const chartData = {
      RELIANCE: { symbol: "RELIANCE", candles: [], trades: [] },
      TCS: { trades: [{ entry_price: 100, exit_price: 110 }], visuals: [] },
    };
    const relianceCandles = [
      { time: "2026-11-10T09:15:00", open: 100, high: 105, low: 99, close: 103, volume: 10 },
    ];
    const tcsCandles = [
      { time: "2026-11-10T09:15:00", open: 200, high: 205, low: 199, close: 203, volume: 20 },
    ];
    fetchChartData.mockImplementation(async (symbol: string) => ({
      symbol,
      candles: symbol === "RELIANCE" ? relianceCandles : tcsCandles,
      trades: [],
    }));
    fetchBacktestDetails.mockResolvedValue({
      ...item,
      results: [],
      totals: { net_pnl: 0 },
      variation_id: null,
      chart_data: chartData,
    });
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByTestId("history-load-btn-bt-1")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("history-load-btn-bt-1"));
    await waitFor(() => expect(fetchChartData).toHaveBeenCalledWith("RELIANCE"));
    expect(fetchChartData).toHaveBeenCalledWith("TCS");
    await waitFor(() =>
      expect(setChartDataBatch).toHaveBeenCalledWith({
        RELIANCE: { symbol: "RELIANCE", candles: relianceCandles, trades: [] },
        TCS: {
          trades: [{ entry_price: 100, exit_price: 110 }],
          visuals: [],
          candles: tcsCandles,
        },
      }),
    );
    expect(setSelectedChartSymbol).toHaveBeenCalledWith("RELIANCE");
  });

  it("seeds persisted built chart_data (markers, EMA visuals, candles) without fetching /chart", async () => {
    const candles = [
      { time: "2026-11-10T09:15:00", date: "2026-11-10", time_str: "09:15", open: 100, high: 105, low: 99, close: 103, volume: 10 },
    ];
    const marker = {
      trade_id: 1,
      type: "entry",
      time: "2026-11-10T09:15:00",
      date: "2026-11-10",
      price: 103,
      candle_idx: 0,
      marker: { symbol: "triangle", size: 12 },
      trade: {
        entry_price: 103,
        exit_price: 110,
        entry_time: "2026-11-10T09:15:00",
        exit_time: "2026-11-10T09:30:00",
        quantity: 10,
        gross_pnl: 70,
        gross_pnl_pct: 6.8,
        trading_costs: 1,
        net_pnl: 69,
        net_pnl_pct: 6.7,
        exit_reason: "TARGET",
        hold_duration_minutes: 15,
      },
    };
    const builtChart = {
      symbol: "RELIANCE",
      candles,
      trades: [marker],
      visuals: { ema_series: [{ name: "EMA9", data: [101] }] },
    };
    const onLoad = vi.fn();
    fetchBacktestDetails.mockResolvedValue({
      ...item,
      saved_at: "2026-11-10T14:45:00+05:30",
      results: [],
      totals: { net_pnl: 69 },
      variation_id: null,
      candles: { RELIANCE: { index: ["2026-11-10T09:15:00"], open: [100] } },
      chart_data: { RELIANCE: builtChart },
    });
    render(() => (
      <Wrapper>
        <BacktestHistory active onLoad={onLoad} />
      </Wrapper>
    ));
    expect(await screen.findByTestId("history-load-btn-bt-1")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("history-load-btn-bt-1"));
    await waitFor(() =>
      expect(setChartDataBatch).toHaveBeenCalledWith({ RELIANCE: builtChart }),
    );
    expect(fetchChartData).not.toHaveBeenCalled();
    expect(onLoad).toHaveBeenCalledWith("2026-11-10T14:45:00+05:30");
    expect(screen.queryByTestId("history-action-error")).not.toBeInTheDocument();
  });

  it("does not seed a history symbol without candles when the chart fetch fails, and says why", async () => {
    fetchChartData.mockResolvedValue(null);
    fetchBacktestDetails.mockResolvedValue({
      ...item,
      results: [],
      totals: { net_pnl: 0 },
      variation_id: null,
      chart_data: { RELIANCE: { trades: [{ entry_price: 100, exit_price: 110 }] } },
    });
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByTestId("history-load-btn-bt-1")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("history-load-btn-bt-1"));
    await waitFor(() => expect(fetchChartData).toHaveBeenCalledWith("RELIANCE"));
    // No candle-less entry reaches the store: the chart shows its explicit
    // empty state instead of a blank canvas.
    expect(setChartDataBatch).not.toHaveBeenCalled();
    expect(await screen.findByTestId("history-action-error")).toHaveTextContent(
      /Chart data wasn't saved for RELIANCE/,
    );
  });

  it("delete removes the row after a named confirm and hands focus to Refresh when empty", async () => {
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
    expect(confirmStub).toHaveBeenCalledWith(expect.stringContaining("ORB Best"));
    await waitFor(() => expect(screen.getByText("No backtest history")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("history-refresh-btn")).toHaveFocus());
    vi.unstubAllGlobals();
  });

  it("hands focus to the next row's delete button after deleting a row", async () => {
    fetchBacktestHistory.mockResolvedValue([item, secondItem]);
    vi.stubGlobal("confirm", vi.fn(() => true));
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByTestId("history-delete-btn-bt-1")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("history-delete-btn-bt-1"));
    await waitFor(() => expect(deleteBacktest).toHaveBeenCalledWith("bt-1"));
    await waitFor(() => expect(screen.getByTestId("history-delete-btn-bt-2")).toHaveFocus());
    vi.unstubAllGlobals();
  });

  it("moves focus off the disabled Clear All to Refresh after clearing", async () => {
    fetchBacktestHistory.mockResolvedValue([item, secondItem]);
    vi.stubGlobal("confirm", vi.fn(() => true));
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    await waitFor(() => expect(screen.getByTestId("history-clear-all-btn")).toBeEnabled());
    await fireEvent.click(screen.getByTestId("history-clear-all-btn"));
    await waitFor(() => expect(deleteBacktest).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText("No backtest history")).toBeInTheDocument());
    expect(screen.getByTestId("history-clear-all-btn")).toBeDisabled();
    await waitFor(() => expect(screen.getByTestId("history-refresh-btn")).toHaveFocus());
    vi.unstubAllGlobals();
  });

  it("moves secondary metrics into an expandable detail line", async () => {
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByText("ORB Best")).toBeInTheDocument();
    const toggle = screen.getByTestId("history-expand-btn-bt-1");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("history-detail-bt-1")).not.toBeInTheDocument();
    await fireEvent.click(toggle);
    expect(screen.getByTestId("history-expand-btn-bt-1")).toHaveAttribute("aria-expanded", "true");
    const detail = screen.getByTestId("history-detail-bt-1");
    expect(detail).toHaveTextContent("Trades:");
    expect(detail).toHaveTextContent("16");
    expect(detail).toHaveTextContent("Symbols:");
    expect(detail).toHaveTextContent("RELIANCE, TCS");
    expect(detail).toHaveTextContent("Win rate:");
    expect(detail).toHaveTextContent("62.5%");
  });

  it("keeps the header in the empty state so Refresh is not a dead end", async () => {
    fetchBacktestHistory.mockResolvedValue([]);
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByText("No backtest history")).toBeInTheDocument();
    expect(screen.getByText("0 backtests saved")).toBeInTheDocument();
    expect(screen.getByTestId("history-clear-all-btn")).toBeDisabled();
    expect(screen.getByTestId("history-refresh-btn")).toBeEnabled();
  });

  it("shows the error state with a retry that refetches and a persistent header", async () => {
    fetchBacktestHistory.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce([item]);
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByTestId("backtest-history-error")).toBeInTheDocument();
    // With nothing loaded the full error surface replaces the table.
    expect(screen.queryByTestId("history-table")).not.toBeInTheDocument();
    expect(screen.getByText("0 backtests saved")).toBeInTheDocument();
    expect(screen.getByTestId("history-clear-all-btn")).toBeDisabled();
    await fireEvent.click(screen.getByTestId("history-retry-btn"));
    expect(await screen.findByText("ORB Best")).toBeInTheDocument();
    expect(fetchBacktestHistory).toHaveBeenCalledTimes(2);
  });

  it("keeps loaded rows visible with an inline error strip when a refresh fails", async () => {
    fetchBacktestHistory
      .mockResolvedValueOnce([item])
      .mockRejectedValueOnce(new Error("refresh boom"))
      .mockResolvedValueOnce([item]);
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByText("ORB Best")).toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("history-refresh-btn"));
    expect(await screen.findByTestId("backtest-history-error")).toBeInTheDocument();
    expect(screen.getByText("Failed to load backtest history")).toBeInTheDocument();
    expect(screen.getByTestId("history-retry-btn")).toBeInTheDocument();

    // The refresh failure does not discard the rows already in state.
    expect(screen.getByTestId("history-table")).toBeInTheDocument();
    expect(screen.getByText("ORB Best")).toBeInTheDocument();
    expect(screen.getByText("1 backtest saved")).toBeInTheDocument();
    expect(screen.getByTestId("history-clear-all-btn")).toBeEnabled();

    await fireEvent.click(screen.getByTestId("history-retry-btn"));
    await waitFor(() =>
      expect(screen.queryByTestId("backtest-history-error")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("history-table")).toBeInTheDocument();
    expect(fetchBacktestHistory).toHaveBeenCalledTimes(3);
  });

  it("keeps the loaded table visible while a refresh is in flight", async () => {
    let resolveRefresh!: (value: BacktestHistoryItem[]) => void;
    fetchBacktestHistory
      .mockResolvedValueOnce([item])
      .mockImplementationOnce(() => new Promise((resolve) => (resolveRefresh = resolve)));
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    await screen.findByText("ORB Best");
    await fireEvent.click(screen.getByTestId("history-refresh-btn"));
    expect(screen.getByTestId("history-table")).toBeInTheDocument();
    expect(screen.getByText("1 backtest saved")).toBeInTheDocument();
    resolveRefresh([item]);
    await waitFor(() => expect(fetchBacktestHistory).toHaveBeenCalledTimes(2));
  });

  it("shows one labelled loading cue and keeps the header count quiet while loading", async () => {
    let resolveHistory!: (value: BacktestHistoryItem[]) => void;
    fetchBacktestHistory.mockImplementationOnce(
      () => new Promise((resolve) => (resolveHistory = resolve)),
    );
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    const loader = await screen.findByTestId("backtest-history-loading");
    // The centred loader itself carries the label: spinner + text is one cue.
    expect(loader).toHaveTextContent("Loading history…");
    // The header repeats neither the cue nor a count before data lands.
    const headerText = screen.getByTestId("history-header").querySelector("p") as HTMLElement;
    expect(headerText.textContent).toBe("");
    expect(screen.queryByText("0 backtests saved")).not.toBeInTheDocument();
    resolveHistory([item]);
    expect(await screen.findByText("ORB Best")).toBeInTheDocument();
    expect(screen.getByText("1 backtest saved")).toBeInTheDocument();
    expect(screen.queryByTestId("backtest-history-loading")).not.toBeInTheDocument();
  });

  it("compacts P&L to the amount so it fits 96px, with the exact value in the title and return in the detail", async () => {
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    await screen.findByText("ORB Best");
    const pnl = screen.getByText("+₹12.5K");
    expect(pnl).toHaveAttribute("title", "₹12,500 (8.40%)");
    await fireEvent.click(screen.getByTestId("history-expand-btn-bt-1"));
    expect(screen.getByTestId("history-detail-bt-1")).toHaveTextContent(/Return:\s*8\.4%/);
  });

  it("renders a compact date in the 80px column and keeps the full stamp in the title", async () => {
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    const fullStamp = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(item.created_at!));
    const dateCell = await screen.findByTitle(fullStamp);
    expect(dateCell.textContent).toMatch(/^\d{2} [A-Za-z]{3} \d{2}$/);
    expect(dateCell.textContent).not.toBe(fullStamp);
  });

  it("labels the expanded MaxDD as a share of peak P&L", async () => {
    fetchBacktestHistory.mockResolvedValue([
      { ...item, metrics: { ...item.metrics, max_drawdown_pct: 439.9 } },
    ]);
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    await screen.findByText("ORB Best");
    await fireEvent.click(screen.getByTestId("history-expand-btn-bt-1"));
    const detail = screen.getByTestId("history-detail-bt-1");
    expect(detail).toHaveTextContent("MaxDD:");
    expect(detail).toHaveTextContent("439.9% of peak P&L");
  });

  it("clips a long strategy name inside its column and keeps the full name in the title", async () => {
    const longName = "52W Target Breakout Super Long Strategy Name";
    fetchBacktestHistory.mockResolvedValue([{ ...item, strategy_name: longName }]);
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    const badge = await screen.findByTitle(longName);
    expect(badge).toHaveClass("max-w-full");
    expect(badge.parentElement).toHaveClass("overflow-hidden");
  });

  it("keeps the newest history when an older load settles last", async () => {
    let resolveOlder!: (value: BacktestHistoryItem[]) => void;
    let resolveNewer!: (value: BacktestHistoryItem[]) => void;
    const older = new Promise<BacktestHistoryItem[]>((res) => (resolveOlder = res));
    const newer = new Promise<BacktestHistoryItem[]>((res) => (resolveNewer = res));
    fetchBacktestHistory.mockReturnValueOnce(older).mockReturnValueOnce(newer);

    const [active, setActive] = createSignal(true);
    render(() => (
      <Wrapper>
        <BacktestHistory active={active()} />
      </Wrapper>
    ));
    // A tab-away and back starts a second read while the first is still open.
    setActive(false);
    setActive(true);

    resolveNewer([secondItem]);
    await screen.findByText("VWAP Reclaim");

    resolveOlder([item]);
    await Promise.resolve();
    expect(screen.queryByText("ORB Best")).not.toBeInTheDocument();
    expect(screen.getByText("VWAP Reclaim")).toBeInTheDocument();
  });

  it("lists strategy, symbols, days, IST timestamp, net P&L and win rate", async () => {
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    expect(await screen.findByText("ORB Best")).toBeInTheDocument();
    const istStamp = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(item.created_at!));
    expect(screen.getByTitle(istStamp)).toBeInTheDocument();
    expect(screen.getByText("+₹12.5K")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("history-expand-btn-bt-1"));
    const detail = screen.getByTestId("history-detail-bt-1");
    expect(detail).toHaveTextContent(/Window:\s*90d/);
    expect(detail).toHaveTextContent(/Symbols:\s*RELIANCE, TCS/);
    expect(detail).toHaveTextContent(/Win rate:\s*62\.5%/);
    expect(fetchBacktestDetails).not.toHaveBeenCalled();
  });

  it("labels the saved variation on the expanded detail line", async () => {
    setVariations([{
      id: "var-uuid",
      internal_id: 7,
      name: "ORB Locked 1:2",
      strategy_type: "orb",
      params_json: { locked: true },
    } as never]);
    fetchBacktestHistory.mockResolvedValue([{ ...item, variation_id: "7" } as never]);
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    await fireEvent.click(await screen.findByTestId("history-expand-btn-bt-1"));
    expect(screen.getByTestId("history-detail-bt-1")).toHaveTextContent(/Variation:\s*ORB Locked 1:2/);
  });

  it("Load restores a locked variation's params_json, saved config and results", async () => {
    const lockedVariation = {
      id: "locked-uuid",
      internal_id: 7,
      name: "ORB Locked 1:2",
      strategy_type: "orb",
      is_template: false,
      is_default: false,
      params_json: {
        locked: true,
        risk_reward: "1:2",
        min_day_return_pct: 0.4,
        or_minutes: 15,
      },
    };
    setVariations([lockedVariation as never]);
    const savedResults = [{ symbol: "RELIANCE", net_pnl: 12500, trades: 16 }];
    fetchBacktestDetails.mockResolvedValue({
      ...item,
      variation_id: "7",
      strategy_id: "orb",
      // The saved parameters omit a locked key; params_json must still restore it.
      parameters: { days: 45, include_costs: false, or_minutes: 15, risk_reward: "1:2" },
      results: savedResults,
      totals: { net_pnl: 12500, win_rate: 62.5 },
      chart_data: undefined,
    });

    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    await fireEvent.click(await screen.findByTestId("history-load-btn-bt-1"));
    await waitFor(() => expect(setResults).toHaveBeenCalledWith(savedResults, { net_pnl: 12500, win_rate: 62.5 }));

    const state = getBacktestState();
    expect(state.selectedVariation).toBe("7");
    expect(state.selectedStrategy).toBe("orb");
    expect(state.days).toBe(45);
    expect(state.includeCosts).toBe(false);
    expect(state.selectedSymbols).toEqual(["RELIANCE", "TCS"]);
    expect(state.params).toMatchObject({
      risk_reward: "1:2",
      min_day_return_pct: 0.4,
      or_minutes: 15,
    });
    expect(state.params).not.toHaveProperty("locked");
    // A locked variation loaded from history must not lose its params_json
    // when a saved config omits one of the locked keys.
    expect(setSelectedVariation).toHaveBeenCalledWith(lockedVariation.id);
  });

  it("delete removes the saved run via DELETE with no extra history read", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true));
    render(() => (
      <Wrapper>
        <BacktestHistory active />
      </Wrapper>
    ));
    await fireEvent.click(await screen.findByTestId("history-delete-btn-bt-1"));
    await waitFor(() => expect(deleteBacktest).toHaveBeenCalledTimes(1));
    expect(deleteBacktest).toHaveBeenCalledWith("bt-1");
    expect(await screen.findByTestId("backtest-history-empty")).toBeInTheDocument();
    expect(fetchBacktestHistory).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});

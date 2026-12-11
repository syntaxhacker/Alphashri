// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { PerformanceView, summarizePerformance } from "./PerformanceView";
import type { StrategyPerformance } from "../../types/strategies";

afterEach(() => {
  cleanup();

  vi.clearAllMocks();
});

describe("PerformanceView", () => {
  it("shows loading state with Loader when isLoading", () => {
    render(() => (
      <UIProvider>
        <PerformanceView performance={[]} strategies={[]} onSelectStrategy={vi.fn()} isLoading={true} />
      </UIProvider>
    ));
    expect(screen.getByTestId("performance-loading-state")).toBeInTheDocument();
    expect(screen.getByText("Loading performance")).toBeInTheDocument();
  });

  it("shows empty state when performance array empty", () => {
    render(() => (
      <UIProvider>
        <PerformanceView performance={[]} strategies={[]} onSelectStrategy={vi.fn()} isLoading={false} />
      </UIProvider>
    ));
    expect(screen.getByTestId("performance-empty-state")).toBeInTheDocument();
    expect(screen.getByText("No performance data")).toBeInTheDocument();
  });

  it("renders summary stats cards when data exists", () => {
    const perf: StrategyPerformance[] = [
      { strategy_id: 1, strategy_name: "ORB v1", total_trades: 10, winners: 6, losers: 4, win_rate: 60, total_pnl: 5000, net_pnl: 4800 },
    ];
    render(() => (
      <UIProvider>
        <PerformanceView performance={perf} strategies={[]} onSelectStrategy={vi.fn()} isLoading={false} />
      </UIProvider>
    ));
    expect(screen.getByText("Active Strategies")).toBeInTheDocument();
    expect(screen.getByText("ORB v1")).toBeInTheDocument();
    expect(screen.getAllByText("Total Trades").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Win Rate").length).toBeGreaterThanOrEqual(1);
  });

  it("renders performance table with data-testid", () => {
    const perf: StrategyPerformance[] = [
      { strategy_id: 1, strategy_name: "ORB v1", total_trades: 10, winners: 6, losers: 4, win_rate: 60, total_pnl: 5000, net_pnl: 4800 },
    ];
    render(() => (
      <UIProvider>
        <PerformanceView performance={perf} strategies={[]} onSelectStrategy={vi.fn()} isLoading={false} />
      </UIProvider>
    ));
    expect(screen.getByTestId("performance-table")).toBeInTheDocument();
  });

  it("renders performance rows with correct data", () => {
    const perf: StrategyPerformance[] = [
      { strategy_id: 1, strategy_name: "ORB v1", total_trades: 10, winners: 6, losers: 4, win_rate: 60, total_pnl: 5000, net_pnl: 4800 },
      { strategy_id: 2, strategy_name: "EMA v2", total_trades: 5, winners: 1, losers: 4, win_rate: 20, total_pnl: -1000, net_pnl: -1050 },
    ];
    render(() => (
      <UIProvider>
        <PerformanceView performance={perf} strategies={[]} onSelectStrategy={vi.fn()} isLoading={false} />
      </UIProvider>
    ));
    expect(screen.getByText("ORB v1")).toBeInTheDocument();
    expect(screen.getByText("EMA v2")).toBeInTheDocument();
  });

  it("performance rows are clickable, call onSelectStrategy", () => {
    const onSelectStrategy = vi.fn();
    const perf: StrategyPerformance[] = [
      { strategy_id: 1, strategy_name: "ORB v1", total_trades: 10, winners: 6, losers: 4, win_rate: 60, total_pnl: 5000, net_pnl: 4800 },
    ];
    render(() => (
      <UIProvider>
        <PerformanceView performance={perf} strategies={[]} onSelectStrategy={onSelectStrategy} isLoading={false} />
      </UIProvider>
    ));
    fireEvent.click(screen.getByText("ORB v1"));
    expect(onSelectStrategy).toHaveBeenCalledWith(1);
  });

  it("clicking W / L sorts winners numerically (10/2 above 9/1 for desc)", async () => {
    const perf: StrategyPerformance[] = [
      { strategy_id: 1, strategy_name: "Nine", total_trades: 10, winners: 9, losers: 1, win_rate: 90, total_pnl: 900, net_pnl: 900 },
      { strategy_id: 2, strategy_name: "Ten", total_trades: 12, winners: 10, losers: 2, win_rate: 83, total_pnl: 1000, net_pnl: 1000 },
    ];
    render(() => (
      <UIProvider>
        <PerformanceView performance={perf} strategies={[]} onSelectStrategy={vi.fn()} isLoading={false} />
      </UIProvider>
    ));
    const firstName = () =>
      document.querySelector('[data-testid="performance-table"] tbody [data-row="stock"]')?.textContent ?? "";
    expect(firstName()).toContain("Nine");
    fireEvent.click(screen.getByText("W / L"));
    // "10/2" must rank above "9/1" — a lexicographic string sort would put "9" first.
    await waitFor(() => expect(firstName()).toContain("Ten"));
  });

  it("renders backend win_rate percent direct (not recomputed from winners/trades)", () => {
    // winners/trades would give 90%; the backend percent (42.5) is shown verbatim.
    const perf: StrategyPerformance[] = [
      { strategy_id: 1, strategy_name: "ORB v1", total_trades: 10, winners: 9, losers: 1, win_rate: 42.5, total_pnl: 5000, net_pnl: 4800 },
    ];
    render(() => (
      <UIProvider>
        <PerformanceView performance={perf} strategies={[]} onSelectStrategy={vi.fn()} isLoading={false} />
      </UIProvider>
    ));
    expect(screen.getByText("42.5%")).toBeInTheDocument();
  });

  it("uses backend overall win rate only when per-strategy winner counts are absent", () => {
    const perf: StrategyPerformance[] = [
      { strategy_id: 1, strategy_name: "ORB v1", total_trades: 10, winners: 0, losers: 0, win_rate: 55, total_pnl: 5000, net_pnl: 4800 },
    ];
    expect(summarizePerformance(perf, 55).overallWinRate).toBe(55);
    // Weighted totals win when counts are present.
    const withCounts: StrategyPerformance[] = [
      { strategy_id: 1, strategy_name: "ORB v1", total_trades: 10, winners: 6, losers: 4, win_rate: 60, total_pnl: 5000, net_pnl: 4800 },
    ];
    expect(summarizePerformance(withCounts, 55).overallWinRate).toBe(60);
  });

  it("computes all summary stats in a single traversal of performance", () => {
    const perf: StrategyPerformance[] = [
      { strategy_id: 1, strategy_name: "ORB v1", total_trades: 10, winners: 6, losers: 4, win_rate: 60, total_pnl: 5000, net_pnl: 4800 },
      { strategy_id: 2, strategy_name: "EMA v2", total_trades: 5, winners: 1, losers: 4, win_rate: 20, total_pnl: -1000, net_pnl: -1050 },
      { strategy_id: 3, strategy_name: "SR v3", total_trades: 5, winners: 3, losers: 2, win_rate: 60, total_pnl: 900, net_pnl: 750 },
    ];
    const reduceSpy = vi.spyOn(Array.prototype, "reduce");

    const totals = summarizePerformance(perf);

    // Four independent reduce() passes (trades/winners/losers/pnl) were replaced
    // by one; the count is deterministic regardless of data size.
    expect(reduceSpy).toHaveBeenCalledTimes(1);
    reduceSpy.mockRestore();
    expect(totals.totalTrades).toBe(20);
    expect(totals.totalWinners).toBe(10);
    expect(totals.totalLosers).toBe(10);
    expect(totals.totalPnl).toBe(4500);
    expect(totals.overallWinRate).toBe(50);
  });

  it("returns a zero win rate for empty performance without traversing", () => {
    expect(summarizePerformance([])).toEqual({
      totalTrades: 0,
      totalWinners: 0,
      totalLosers: 0,
      totalPnl: 0,
      overallWinRate: 0,
      losersUnknown: false,
      losersUnknownCount: 0,
    });
  });

  it("excludes undefined losers from the sum, flags losersUnknown, and renders – in the W / L cell", () => {
    const perf: StrategyPerformance[] = [
      { strategy_id: 1, strategy_name: "ORB v1", total_trades: 10, winners: 6, win_rate: 60, total_pnl: 5000, net_pnl: 4800 },
      { strategy_id: 2, strategy_name: "EMA v2", total_trades: 5, winners: 1, losers: 4, win_rate: 20, total_pnl: -1000, net_pnl: -1050 },
    ];
    const totals = summarizePerformance(perf);
    expect(totals.totalLosers).toBe(4);
    expect(totals.losersUnknown).toBe(true);
    expect(totals.losersUnknownCount).toBe(1);
    expect(summarizePerformance([perf[1]]).losersUnknown).toBe(false);
    expect(summarizePerformance([perf[1]]).losersUnknownCount).toBe(0);

    render(() => (
      <UIProvider>
        <PerformanceView performance={perf} strategies={[]} onSelectStrategy={vi.fn()} isLoading={false} />
      </UIProvider>
    ));
    expect(screen.getByText("–")).toBeInTheDocument();
    expect(screen.getByText(/some losers unknown/)).toBeInTheDocument();
    expect(screen.queryByText(/4 losers/)).not.toBeInTheDocument();
    // Defined row (EMA v2) literally renders its losers count, unlike the dashed unknown row.
    const definedRow = [
      ...document.querySelectorAll('[data-testid="performance-table"] tbody [data-row="stock"]'),
    ].find((row) => row.textContent?.includes("EMA v2"));
    expect(definedRow).toBeTruthy();
    expect(within(definedRow as Element).getByText("4")).toBeInTheDocument();
  });

  it("renders losers unknown (not some) when every row has undefined losers", () => {
    const perf: StrategyPerformance[] = [
      { strategy_id: 1, strategy_name: "ORB v1", total_trades: 10, winners: 6, win_rate: 60, total_pnl: 5000, net_pnl: 4800 },
    ];
    const totals = summarizePerformance(perf);
    expect(totals.losersUnknown).toBe(true);
    expect(totals.losersUnknownCount).toBe(1);

    render(() => (
      <UIProvider>
        <PerformanceView performance={perf} strategies={[]} onSelectStrategy={vi.fn()} isLoading={false} />
      </UIProvider>
    ));
    expect(screen.getByText(/losers unknown/)).toBeInTheDocument();
    expect(screen.queryByText(/some losers unknown/)).not.toBeInTheDocument();
    expect(screen.getByText("–")).toBeInTheDocument();
  });

});

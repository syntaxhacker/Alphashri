// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, fireEvent, cleanup, screen, waitFor, within } from "@solidjs/testing-library";
import { AggregatedDashboard } from "./AggregatedDashboard";
import * as paperTradingState from "../../state/paperTrading";
import type { PaperDashboardAnalyticsData } from "../../types/paperTrading";

const fetchDashboardAnalytics = vi.fn().mockResolvedValue(null);
const chartOptions = vi.hoisted(() => new Map<string, any>());

vi.mock("./EChartSolid", () => ({
  EChartSolid: (props: any) => {
    chartOptions.set(props["data-testid"], props.option());
    return <div data-testid="mock-echarts" data-chart={props["data-testid"]}>ECharts</div>;
  },
}));

vi.mock("../../api/paperTrading", () => ({
  fetchDashboardAnalytics: (...args: any[]) => fetchDashboardAnalytics(...args),
}));

function mockDashboardData(overrides: Partial<PaperDashboardAnalyticsData> = {}): PaperDashboardAnalyticsData {
  return {
    period: { preset: "30D", from_date: "2026-06-15", to_date: "2026-07-15", bot_id: "all", trade_count: 4 },
    summary: {
      total_trades: 4,
      winners: 2,
      losers: 2,
      win_rate: 50,
      total_gross_pnl: 12000,
      total_net_pnl: 9840,
      total_costs: 2160,
      avg_win: 4300,
      avg_loss: -1380,
      profit_factor: 3.12,
      avg_hold_minutes: 72,
      max_drawdown: 2100,
      max_drawdown_pct: 12.5,
      best_day: { date: "2026-07-12", net_pnl: 4250, trades: 1, winners: 1, losers: 0 },
      worst_day: { date: "2026-07-14", net_pnl: -2100, trades: 1, winners: 0, losers: 1 },
    },
    bot_rankings: [
      {
        bot_id: "bot-1",
        bot_name: "ORB Bot",
        running: true,
        total_net_pnl: 12800,
        total_trades: 42,
        win_rate: 61.9,
        profit_factor: 1.92,
        max_drawdown: 2100,
        max_drawdown_pct: 8.3,
        avg_hold_minutes: 55,
      },
      {
        bot_id: "bot-2",
        bot_name: "EMA Bot",
        running: false,
        total_net_pnl: -3050,
        total_trades: 19,
        win_rate: 47.4,
        profit_factor: 0.82,
        max_drawdown: 2400,
        max_drawdown_pct: 11.1,
        avg_hold_minutes: 80,
      },
    ],
    strategy_rankings: [
      {
        bot_id: "bot-1",
        bot_name: "ORB Bot",
        strategy_id: 1,
        strategy_name: "ORB Best",
        total_net_pnl: 12800,
        total_trades: 42,
        win_rate: 61.9,
        profit_factor: 1.92,
        avg_hold_minutes: 55,
      },
    ],
    daily_pnl: [
      { date: "2026-07-12", net_pnl: 4250, trades: 1, winners: 1, losers: 0 },
      { date: "2026-07-14", net_pnl: -2100, trades: 1, winners: 0, losers: 1 },
    ],
    equity_curve: [
      { date: "2026-07-12", cumulative_pnl: 4250 },
      { date: "2026-07-14", cumulative_pnl: 2150 },
    ],
    drawdown: [
      { date: "2026-07-12", drawdown: 0, drawdown_pct: 0 },
      { date: "2026-07-14", drawdown: 2100, drawdown_pct: 49.41 },
    ],
    biggest_winners: [
      {
        trade_id: "TRADE-000001",
        symbol: "RELIANCE",
        bot_id: "bot-1",
        bot_name: "ORB Bot",
        strategy_id: 1,
        strategy_name: "ORB Best",
        side: "BUY",
        entry_time: "2026-07-12T09:20:00+05:30",
        exit_time: "2026-07-12T10:20:00+05:30",
        net_pnl: 4250,
        pnl_pct: 2.4,
        exit_reason: "TP",
        hold_duration_minutes: 60,
      },
    ],
    biggest_losers: [
      {
        trade_id: "TRADE-000002",
        symbol: "TCS",
        bot_id: "bot-2",
        bot_name: "EMA Bot",
        strategy_id: 2,
        strategy_name: "EMA Cross",
        side: "SELL",
        entry_time: "2026-07-14T09:20:00+05:30",
        exit_time: "2026-07-14T10:20:00+05:30",
        net_pnl: -2100,
        pnl_pct: -1.1,
        exit_reason: "SL",
        hold_duration_minutes: 60,
      },
    ],
    symbol_performance: [
      { symbol: "RELIANCE", total_net_pnl: 4250, total_trades: 1, win_rate: 100 },
      { symbol: "TCS", total_net_pnl: -2100, total_trades: 1, win_rate: 0 },
    ],
    exit_reasons: [
      { reason: "TP", count: 1, pct: 50 },
      { reason: "SL", count: 1, pct: 50 },
    ],
    ...overrides,
  };
}

describe("AggregatedDashboard", () => {
  beforeEach(() => {
    paperTradingState.resetPaperTradingState();
    fetchDashboardAnalytics.mockClear();
    chartOptions.clear();
  });

  afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

  it("loads all bots 30D analytics by default", async () => {
    render(() => <AggregatedDashboard />);
    await waitFor(() => {
      expect(fetchDashboardAnalytics).toHaveBeenCalledWith({
        preset: "30D",
        botId: "all",
        fromDate: null,
        toDate: null,
      });
    });
  });

  it("shows empty state when no dashboard data is available", () => {
    render(() => <AggregatedDashboard />);
    expect(screen.getByText("No closed trades found for this period.")).toBeInTheDocument();
  });

  it("collapses zero-trade data into one empty state", () => {
    const base = mockDashboardData();
    paperTradingState.setDashboardAnalyticsData({
      ...base,
      summary: { ...base.summary, total_trades: 0 },
      period: { ...base.period, trade_count: 0 },
    });
    render(() => <AggregatedDashboard />);

    expect(screen.getAllByText("No closed trades found for this period.")).toHaveLength(1);
    expect(screen.queryByText("Equity Curve")).not.toBeInTheDocument();
  });

  it("copies a symbol cell from the winners table without any row action", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    paperTradingState.setDashboardAnalyticsData(mockDashboardData());
    render(() => <AggregatedDashboard />);

    const copies = screen.getAllByTestId("copy-symbol-RELIANCE");
    expect(copies.length).toBeGreaterThan(0);
    expect(copies[0]).toHaveAttribute("aria-label", "Copy RELIANCE");
    await fireEvent.click(copies[0]);
    expect(writeText).toHaveBeenCalledWith("RELIANCE");
  });

  it("renders summary, bot rankings, strategy rows, winners, and losers", () => {
    paperTradingState.setDashboardAnalyticsData(mockDashboardData());
    render(() => <AggregatedDashboard />);

    expect(screen.getByText("Dashboard")).toBeInTheDocument();
    expect(screen.getAllByText("Net P&L").length).toBeGreaterThan(0);
    expect(screen.getByText("Profit Factor")).toBeInTheDocument();
    expect(screen.getAllByText("ORB Bot").length).toBeGreaterThan(0);
    expect(screen.getAllByText("EMA Bot").length).toBeGreaterThan(0);
    expect(screen.getAllByText("ORB Best").length).toBeGreaterThan(0);
    expect(screen.getAllByText("RELIANCE").length).toBeGreaterThan(0);
    expect(screen.getAllByText("TCS").length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("mock-echarts").length).toBeGreaterThanOrEqual(5);
  });

  it("renders option symbols in canonical form in both trade and symbol tables", () => {
    const data = mockDashboardData({
      biggest_winners: [{ ...mockDashboardData().biggest_winners[0], symbol: "NIFTY26OCT23000PE" }],
      symbol_performance: [{ symbol: "NIFTY26OCT23000PE", total_net_pnl: 4250, total_trades: 1, win_rate: 100 }],
    });
    paperTradingState.setDashboardAnalyticsData(data);
    render(() => <AggregatedDashboard />);
    const labels = screen.getAllByText("NIFTY 23000 PE");
    expect(labels.length).toBeGreaterThanOrEqual(2);
    for (const label of labels) expect(label).toHaveAttribute("title", "NIFTY26OCT23000PE");
    expect(screen.queryByText("NIFTY26OCT23000PE")).not.toBeInTheDocument();
  });

  it("keeps exit-reason donut labels inside the panel with their names and shares", () => {
    paperTradingState.setDashboardAnalyticsData(mockDashboardData());
    render(() => <AggregatedDashboard />);

    const label = chartOptions.get("exit-reason-chart")?.series?.[0]?.label;
    expect(label).toBeDefined();
    expect(label.alignTo).toBe("edge");
    expect(label.edgeDistance).toBeGreaterThanOrEqual(8);
    expect(label.formatter).toContain("{b}");
    expect(label.formatter).toContain("{d}%");
  });

  it("compacts bot-comparison currency ticks so neighbouring values do not collide", () => {
    paperTradingState.setDashboardAnalyticsData(mockDashboardData());
    render(() => <AggregatedDashboard />);

    const axisLabel = chartOptions.get("bot-comparison-chart")?.xAxis?.axisLabel;
    expect(axisLabel).toBeDefined();
    expect(axisLabel.hideOverlap).toBe(true);
    // Shared formatCurrencyCompact is the single compact-currency descriptor.
    expect(axisLabel.formatter(12000)).toBe("₹12.0K");
    expect(axisLabel.formatter(15000)).toBe("₹15.0K");
  });

  it("uses available bots in the bot filter and fetches selected bot analytics", async () => {
    paperTradingState.setAvailableBots([
      { id: "bot-1", name: "ORB Bot", strategies: [], is_active: true, live_trading: false },
    ]);
    render(() => <AggregatedDashboard />);

    const botFilter = within(screen.getByTestId("dashboard-bot-filter")).getByRole("combobox");
    await fireEvent.input(botFilter, { target: { value: "bot-1" } });

    await waitFor(() => {
      expect(fetchDashboardAnalytics).toHaveBeenLastCalledWith({
        preset: "30D",
        botId: "bot-1",
        fromDate: null,
        toDate: null,
      });
    });
  });
});

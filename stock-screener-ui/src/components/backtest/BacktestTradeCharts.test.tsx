// @vitest-environment happy-dom
import { describe, expect, test, vi, beforeAll } from "vitest";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { SymbolChartData } from "../../types/backtest";
import { BacktestTradeCharts } from "./BacktestTradeCharts";
import "@testing-library/jest-dom/vitest";

// The real chart is heavy (lightweight-charts); stub it — this test covers the
// per-trade row/list logic, not chart rendering.
vi.mock("../chart/TradingViewChart", () => ({
  TradingViewChart: (props: { markLines?: unknown; rsiData?: { period: number; data: (number | null)[] } }) => (
    <div data-testid="tv" data-marklines={JSON.stringify(props.markLines ?? [])} data-rsi={JSON.stringify(props.rsiData?.data ?? null)} />
  ),
}));

beforeAll(() => {
  class IO {
    cb: IntersectionObserverCallback;
    constructor(cb: IntersectionObserverCallback) { this.cb = cb; }
    observe(el: Element) { this.cb([{ isIntersecting: true, target: el } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    disconnect() {}
    unobserve() {}
    takeRecords() { return []; }
    root = null; rootMargin = ""; thresholds = [];
  }
  global.IntersectionObserver = IO as unknown as typeof IntersectionObserver;
});

function makeChartData(): SymbolChartData {
  const candles = [0, 1, 2, 3, 4, 5].map((i) => ({
    time: `2026-05-07T09:${String(15 + i).padStart(2, "0")}:00`,
    date: "2026-05-07",
    time_str: `09:${String(15 + i).padStart(2, "0")}`,
    open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 1000,
  }));
  const mk = (id: number, type: "entry" | "exit", time: string, price: number) => ({
    trade_id: id, type, time, date: "2026-05-07", candle_idx: 0, price,
    marker: { symbol: "triangle", color: "#00f", size: 10 },
    trade: {
      entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: 20, trading_costs: 2,
      net_pnl: 18, net_pnl_pct: 1.8, exit_reason: "TP" as const, hold_duration_minutes: 60,
      or_high: 105, or_low: 95, sl_price: 98, tp_price: 104,
    },
  });
  return {
    symbol: "NETWEB",
    candles,
    orb_zones: [],
    pivot_levels: [],
    week52_levels: [],
    trades: [mk(1, "entry", "2026-05-07T09:15:00", 100), mk(1, "exit", "2026-05-07T09:20:00", 102)],
    date_range: { start: "2026-05-07", end: "2026-05-07" },
    total_candles: candles.length,
    total_trades: 1,
  } as unknown as SymbolChartData;
}

describe("BacktestTradeCharts", () => {
  test("renders one row per trade with its own chart", () => {
    render(() => <BacktestTradeCharts chartData={makeChartData()} />, { wrapper: UIProvider });
    expect(screen.getByTestId("trade-charts")).toBeInTheDocument();
    expect(screen.getAllByTestId("tv")).toHaveLength(1);
    cleanup();
  });

  test("uses one vertical scroll owner below the fixed symbol header", () => {
    const { container } = render(() => <BacktestTradeCharts chartData={makeChartData()} />, { wrapper: UIProvider });
    const shell = container.firstElementChild as HTMLElement;
    expect(shell).toHaveClass("h-full", "min-h-0", "overflow-hidden");
    const scroller = screen.getByTestId("trade-charts");
    expect(scroller).toHaveClass("flex-1", "min-h-0", "overflow-auto");
    cleanup();
  });

  test("empty state when no trades", () => {
    const data = { ...makeChartData(), trades: [] } as unknown as SymbolChartData;
    render(() => <BacktestTradeCharts chartData={data} />, { wrapper: UIProvider });
    expect(screen.queryByTestId("trade-charts")).toBeNull();
    expect(screen.getByText("No trades to show.")).toBeInTheDocument();
    cleanup();
  });

  test("keeps the symbol switcher visible when a symbol has zero trades", () => {
    const data = { ...makeChartData(), trades: [] } as unknown as SymbolChartData;
    render(() => <BacktestTradeCharts chartData={data} symbols={["NETWEB", "SBILIFE"]} selectedSymbol="NETWEB" onSymbolSelect={() => {}} />,
      { wrapper: UIProvider },
    );
    expect(screen.getByTestId("trade-charts-header")).toBeInTheDocument();
    expect(screen.getByTestId("trade-symbol-tab-SBILIFE")).toBeInTheDocument();
    cleanup();
  });

  test("renders SL/TP lines from backend sl_price/tp_price only (params ignored)", () => {
    render(() => <BacktestTradeCharts chartData={makeChartData()} params={{ sl_pct: 1.0, take_profit_pct: 2.0 }} strategyType="ORB" />,
      { wrapper: UIProvider },
    );
    const lines = screen.getByTestId("tv").getAttribute("data-marklines") ?? "";
    expect(lines).toContain("SL 98.0");
    expect(lines).toContain("TP 104.0");
    cleanup();
  });

  test("draws no SL/TP lines when backend fields are missing, even with strategy params", () => {
    const data = makeChartData();
    for (const m of data.trades) {
      delete (m.trade as unknown as Record<string, unknown>).sl_price;
      delete (m.trade as unknown as Record<string, unknown>).tp_price;
    }
    render(() => <BacktestTradeCharts chartData={data} params={{ sl_pct: 1.0, take_profit_pct: 2.0 }} strategyType="ORB" />,
      { wrapper: UIProvider },
    );
    const lines = screen.getByTestId("tv").getAttribute("data-marklines") ?? "";
    expect(lines).not.toContain("SL ");
    expect(lines).not.toContain("TP ");
    cleanup();
  });

  test("does not use 52w_high as SL for the 52W Chaser strategy", () => {
    const data = makeChartData();
    (data.trades[0].trade as unknown as Record<string, number>)["52w_high"] = 97.5;
    render(() => <BacktestTradeCharts chartData={data} params={{ stop_loss_pct: 5, take_profit_pct: 2.0 }} strategyType="52W_CHASER" />,
      { wrapper: UIProvider },
    );
    const lines = screen.getByTestId("tv").getAttribute("data-marklines") ?? "";
    expect(lines).toContain("SL 98.0");
    expect(lines).not.toContain("SL 97.5");
    expect(lines).toContain("52W 97.5");
    cleanup();
  });

  function makeTwoTradeData(): SymbolChartData {
    const base = makeChartData();
    const mk = (id: number, type: "entry" | "exit", net: number) => ({
      trade_id: id, type, time: "2026-05-07T09:15:00", date: "2026-05-07", candle_idx: 0, price: 100,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: net, trading_costs: 0,
        net_pnl: net, net_pnl_pct: 1, exit_reason: "TP", hold_duration_minutes: 60,
        or_high: 105, or_low: 95,
      },
    });
    return {
      ...base,
      trades: [mk(1, "entry", 10), mk(1, "exit", 10), mk(2, "entry", -5), mk(2, "exit", -5)],
    } as unknown as SymbolChartData;
  }

  test("applies filters to the per-trade chart list", () => {
    render(() => <BacktestTradeCharts chartData={makeTwoTradeData()} filters={{ side: "ALL", result: "WIN", reason: "ALL" }} />,
      { wrapper: UIProvider },
    );
    expect(screen.getAllByTestId("tv")).toHaveLength(1);
    cleanup();
  });

  test("shows a filtered-empty message when no trade matches", () => {
    render(() => <BacktestTradeCharts chartData={makeChartData()} filters={{ side: "SHORT", result: "ALL", reason: "ALL" }} />,
      { wrapper: UIProvider },
    );
    expect(screen.queryByTestId("trade-charts")).toBeNull();
    expect(screen.getByText("No trades match the current filters.")).toBeInTheDocument();
    cleanup();
  });

  test("labels each row with its symbol and shows symbol tabs", async () => {
    const onSelect = vi.fn();
    render(() => <BacktestTradeCharts
        chartData={makeChartData()}
        symbols={["NETWEB", "SBILIFE"]}
        selectedSymbol="NETWEB"
        onSymbolSelect={onSelect}
      />,
      { wrapper: UIProvider },
    );
    expect(screen.getByTestId("trade-symbol-tab-NETWEB")).toBeInTheDocument();
    expect(screen.getByTestId("trade-symbol-tab-SBILIFE")).toBeInTheDocument();
    // per-row symbol chip
    expect(screen.getAllByText("NETWEB").length).toBeGreaterThanOrEqual(2);

    await fireEvent.click(screen.getByTestId("trade-symbol-tab-SBILIFE"));
    expect(onSelect).toHaveBeenCalledWith("SBILIFE");
    cleanup();
  });

  test("symbol tabs are real buttons: focusable, Enter/Space activate, aria-pressed reflects active (R1)", async () => {
    const onSelect = vi.fn();
    render(() => <BacktestTradeCharts
        chartData={makeChartData()}
        symbols={["NETWEB", "SBILIFE"]}
        selectedSymbol="NETWEB"
        onSymbolSelect={onSelect}
      />,
      { wrapper: UIProvider },
    );
    const activeTab = screen.getByTestId("trade-symbol-tab-NETWEB");
    const inactiveTab = screen.getByTestId("trade-symbol-tab-SBILIFE");
    expect(activeTab.tagName).toBe("BUTTON");
    expect(inactiveTab.tagName).toBe("BUTTON");
    expect(activeTab).toHaveAttribute("type", "button");
    expect(activeTab).toHaveAttribute("aria-pressed", "true");
    expect(inactiveTab).toHaveAttribute("aria-pressed", "false");
    // Header strip is on-grid tokens, not the old 1px/4px raw Stack props (V-15).
    expect(screen.getByTestId("trade-charts-header")).toHaveClass("px-0", "py-1");

    inactiveTab.focus();
    expect(inactiveTab).toHaveFocus();
    // Native <button>: Enter/Space activate via click in browsers; happy-dom has
    // no default activation, so pair the keydown with the click it would fire.
    await fireEvent.keyDown(inactiveTab, { key: "Enter" });
    await fireEvent.click(inactiveTab);
    expect(onSelect).toHaveBeenCalledWith("SBILIFE");

    onSelect.mockClear();
    await fireEvent.keyDown(inactiveTab, { key: " " });
    await fireEvent.click(inactiveTab);
    expect(onSelect).toHaveBeenCalledWith("SBILIFE");
    cleanup();
  });

  test("badges and chart heights come from tokens, single-sourced (R26/R32)", () => {
    render(() => <BacktestTradeCharts chartData={makeChartData()} />, { wrapper: UIProvider });
    // Row badges: Badge size "sm" token height 16px (was inline height override on xs).
    expect((screen.getByTestId("trade-symbol-0") as HTMLElement).style.height).toBe("16px");
    expect((screen.getByText("#1").parentElement as HTMLElement).style.height).toBe("16px");
    // Chart container: height only from its classes, no duplicated inline style.
    const chartHost = screen.getByTestId("tv").parentElement as HTMLElement;
    expect(chartHost).toHaveClass("h-[340px]", "min-h-[340px]");
    expect(chartHost.style.height).toBe("");
    expect(chartHost.style.minHeight).toBe("");

    cleanup();
    // Symbol tab: Badge size "md" token height 18px inside the real button (R1).
    render(() => <BacktestTradeCharts
        chartData={makeChartData()}
        symbols={["NETWEB", "SBILIFE"]}
        selectedSymbol="NETWEB"
        onSymbolSelect={() => {}}
      />,
      { wrapper: UIProvider },
    );
    const tabBadge = screen.getByTestId("trade-symbol-tab-NETWEB").querySelector("[data-variant]") as HTMLElement;
    expect(tabBadge.style.height).toBe("18px");
    cleanup();
  });

  test("RSI pane data is gated to RSI-using strategies (ema_cross omits, rsi_thrust keeps)", () => {
    const data = {
      ...makeChartData(),
      rsi: { period: 14, data: [50, 51, 52, 53, 54, 55] },
    } as unknown as SymbolChartData;
    render(() => <BacktestTradeCharts chartData={data} strategyType="ema_cross" />, { wrapper: UIProvider });
    expect(screen.getByTestId("tv").getAttribute("data-rsi")).toBe("null");
    cleanup();

    render(() => <BacktestTradeCharts chartData={data} strategyType="rsi_thrust" />, { wrapper: UIProvider });
    // Window slice covers all 6 candles, so the RSI series passes through intact.
    expect(screen.getByTestId("tv").getAttribute("data-rsi")).toBe("[50,51,52,53,54,55]");
    cleanup();
  });

  test("keeps stable trade numbers under filters so scroll-to-trade matches the blotter", () => {
    const base = makeChartData();
    const mk = (id: number, type: "entry" | "exit", net: number, reason: string) => ({
      trade_id: id, type, time: "2026-05-07T09:15:00", date: "2026-05-07", candle_idx: 0, price: 100,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: net, trading_costs: 0,
        net_pnl: net, net_pnl_pct: 1, exit_reason: reason, hold_duration_minutes: 60,
        or_high: 105, or_low: 95,
      },
    });
    const data = {
      ...base,
      trades: [mk(1, "entry", -5, "EOD"), mk(1, "exit", -5, "EOD"), mk(2, "entry", 10, "TP"), mk(2, "exit", 10, "TP")],
    } as unknown as SymbolChartData;

    render(() => <BacktestTradeCharts chartData={data} filters={{ side: "ALL", result: "WIN", reason: "ALL" }} />,
      { wrapper: UIProvider },
    );
    const rows = screen.getByTestId("trade-charts").querySelectorAll("[data-trade-number]");
    // the surviving (winning) trade is #2 in the unfiltered list — not re-indexed to #1
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute("data-trade-number")).toBe("2");
    cleanup();
  });
});

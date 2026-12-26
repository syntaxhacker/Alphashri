// @vitest-environment happy-dom
import { describe, expect, test, vi, beforeAll } from "vitest";
import { createRoot, createSignal } from "solid-js";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { SymbolChartData } from "../../types/backtest";
import {
  BacktestTradeCharts,
  TRADE_CHART_MAX_MOUNTED,
  TRADE_CHART_ROW_WINDOW,
  createTradeChartBudget,
  createTradeWindowCache,
} from "./BacktestTradeCharts";
import "@testing-library/jest-dom/vitest";

// The real chart is heavy (lightweight-charts); stub it — this test covers the
// per-trade row/list logic, not chart rendering.
vi.mock("../chart/TradingViewChart", () => ({
  TradingViewChart: (props: {
    markLines?: unknown;
    rsiData?: { period: number; data: (number | null)[] };
    entryLabels?: boolean;
    executionLabels?: boolean;
    hideLastPriceLine?: boolean;
    candles?: unknown[];
    emaData?: unknown[];
  }) => (
    <div
      data-testid="tv"
      data-marklines={JSON.stringify(props.markLines ?? [])}
      data-rsi={JSON.stringify(props.rsiData?.data ?? null)}
      data-ema={JSON.stringify(props.emaData ?? [])}
      data-entry-labels={String(Boolean(props.entryLabels))}
      data-execution-labels={String(Boolean(props.executionLabels))}
      data-hide-last-price-line={String(Boolean(props.hideLastPriceLine))}
      data-candle-count={props.candles?.length ?? 0}
    />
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

function makeManyTradeData(count: number): SymbolChartData {
  const base = makeChartData();
  const trades = Array.from({ length: count }, (_, i) => i + 1).flatMap((id) =>
    (["entry", "exit"] as const).map((type) => ({
      trade_id: id, type, time: "2026-05-07T09:15:00", date: "2026-05-07", candle_idx: 0, price: 100,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: 20, trading_costs: 2,
        net_pnl: 18, net_pnl_pct: 1.8, exit_reason: "TP", hold_duration_minutes: 60,
        or_high: 105, or_low: 95,
      },
    })),
  );
  return { ...base, trades, total_trades: count } as unknown as SymbolChartData;
}

describe("BacktestTradeCharts", () => {
  test("pattern badge appears in the per-trade row header when trade metadata carries a pattern", () => {
    const data = makeChartData();
    (data.trades[0].trade as unknown as Record<string, unknown>).matched_pattern_names = [
      "Bear Flag",
      "Head & Shoulders",
    ];
    (data.trades[0].trade as unknown as Record<string, unknown>).match_mode = "any";
    render(() => <BacktestTradeCharts chartData={data} />, { wrapper: UIProvider });
    expect(screen.getByTestId("trade-pattern-badge-0")).toHaveTextContent(
      "Bear Flag OR Head & Shoulders",
    );
    cleanup();
  });

  test("draws entry/exit as markers only — no horizontal Entry/Exit price lines", () => {
    render(() => <BacktestTradeCharts chartData={makeChartData()} />, { wrapper: UIProvider });
    const chart = screen.getByTestId("tv");
    const lines = chart.getAttribute("data-marklines") ?? "";
    expect(lines).not.toContain("Entry");
    expect(lines).not.toContain("Exit");
    // Per-trade chart opts into detailed ENTRY/EXIT execution labels.
    expect(chart).toHaveAttribute("data-entry-labels", "true");
    expect(chart).toHaveAttribute("data-execution-labels", "true");
    expect(chart).toHaveAttribute("data-hide-last-price-line", "true");
    // Strategy reference levels still render.
    expect(lines).toContain("SL 98.0");
    expect(lines).toContain("TP 104.0");
    cleanup();
  });

  test("daily per-trade chart keeps a tight 15-bar context around the trade", () => {
    const base = makeChartData();
    const start = new Date("2026-01-01T00:00:00Z").getTime();
    const candles = Array.from({ length: 60 }, (_, i) => {
      const day = new Date(start + i * 86400000).toISOString().slice(0, 10);
      return {
        time: `${day}T09:15:00`,
        date: day,
        time_str: "09:15",
        open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 1000,
      };
    });
    const day30 = candles[29].date;
    const mk = (type: "entry" | "exit", time: string) => ({
      trade_id: 1, type, time, date: day30, candle_idx: 29, price: 100,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_time: `${day30}T09:15:00`, exit_time: `${day30}T15:30:00`,
        entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: 20, trading_costs: 2,
        net_pnl: 18, net_pnl_pct: 1.8, exit_reason: "EOD", hold_duration_minutes: 60,
        side: "SHORT",
      },
    });
    const data = {
      ...base,
      candles,
      trades: [mk("entry", `${day30}T09:15:00`), mk("exit", `${day30}T15:30:00`)],
    } as unknown as SymbolChartData;
    render(() => <BacktestTradeCharts chartData={data} />, { wrapper: UIProvider });
    // 15 bars before + trade bar + 15 bars after = 31 candles (not the full 60).
    expect(screen.getByTestId("tv")).toHaveAttribute("data-candle-count", "31");
    cleanup();
  });

  test("per-trade chart overlays matched pattern trendlines and expands window to cover the pattern", () => {
    const base = makeChartData();
    const start = new Date("2026-01-01T00:00:00Z").getTime();
    const candles = Array.from({ length: 60 }, (_, i) => {
      const day = new Date(start + i * 86400000).toISOString().slice(0, 10);
      return {
        time: `${day}T09:15:00`, date: day, time_str: "09:15",
        open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 1000,
      };
    });
    const entryDay = candles[29].date;
    const patternStartDay = candles[5].date;
    const patternEndDay = candles[28].date;
    const mk = (type: "entry" | "exit", time: string) => ({
      trade_id: 1, type, time, date: entryDay, candle_idx: 29, price: 100,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_time: `${entryDay}T09:15:00`, exit_time: `${entryDay}T15:30:00`,
        entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: 20, trading_costs: 2,
        net_pnl: 18, net_pnl_pct: 1.8, exit_reason: "EOD", hold_duration_minutes: 60,
        side: "SHORT",
      },
    });
    const data = {
      ...base,
      candles,
      trades: [mk("entry", `${entryDay}T09:15:00`), mk("exit", `${entryDay}T15:30:00`)],
      pattern_overlays: [{
        trade_id: 1,
        patterns: [{
          pattern_id: "bear_flag",
          pattern_name: "Bear Flag",
          start_date: patternStartDay,
          end_date: patternEndDay,
          trendlines: [[
            { t: `${patternStartDay}T09:15:00`, price: 110 },
            { t: `${patternEndDay}T09:15:00`, price: 130 },
          ]],
        }],
      }],
    } as unknown as SymbolChartData;
    render(() => <BacktestTradeCharts chartData={data} />, { wrapper: UIProvider });
    const chart = screen.getByTestId("tv");
    // Window grows from 31 (15+1+15) to cover pattern bars 5..28 with 3-bar pad:
    // start index 2, end index 44 => 43 candles.
    expect(chart).toHaveAttribute("data-candle-count", "43");
    const lines = JSON.parse(chart.getAttribute("data-ema") ?? "[]") as Array<{
      label: string; color: string; data: (number | null)[]; width: number; dashed: boolean;
    }>;
    const patternLine = lines.find((line) => line.label === "pattern:bear_flag:0");
    expect(patternLine).toBeTruthy();
    expect(patternLine?.width).toBe(2);
    expect(patternLine?.dashed).toBe(false);
    expect(patternLine?.data.filter((v) => v != null).length).toBeGreaterThan(2);
    cleanup();
  });

  test("per-trade header spells out Entry and Exit fill prices", () => {
    const data = makeChartData();
    (data.trades[0].trade as unknown as Record<string, unknown>).entry_price = 3132.3;
    (data.trades[1].trade as unknown as Record<string, unknown>).exit_price = 3162.05;
    render(() => <BacktestTradeCharts chartData={data} />, { wrapper: UIProvider });
    const fills = screen.getByTestId("trade-fills-0");
    expect(fills.textContent).toContain("Entry");
    expect(fills.textContent).toContain("3,132.30");
    expect(fills.textContent).toContain("Exit");
    expect(fills.textContent).toContain("3,162.05");
    cleanup();
  });

  test("per-trade header shows current timeframe and TF changer when wired", async () => {
    const onTfChange = vi.fn();
    const data = makeChartData();
    (data as unknown as { timeframe: number }).timeframe = 1440;
    render(() => (
      <BacktestTradeCharts
        chartData={data}
        selectedTf={null}
        onTfChange={onTfChange}
      />
    ), { wrapper: UIProvider });
    expect(screen.getByTestId("trade-symbol-tf-NETWEB")).toHaveTextContent("1D");
    expect(screen.getByTestId("trade-charts-tf-caption")).toHaveTextContent("TF");
    const tf = screen.getByRole("combobox", { name: "Chart timeframe" }) as HTMLSelectElement;
    expect(tf).toBeInTheDocument();
    expect(tf.querySelector('option[value=""]')?.textContent).toBe("Native (1D)");
    await fireEvent.input(tf, { target: { value: "15" } });
    expect(onTfChange).toHaveBeenCalledWith("15");
    cleanup();
  });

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

  function makeDistinctTwoTradeData(): SymbolChartData {
    const base = makeChartData();
    const mk = (id: number, type: "entry" | "exit", levels: Record<string, number>) => ({
      trade_id: id, type, time: "2026-05-07T09:15:00", date: "2026-05-07", candle_idx: 0, price: 100,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: id === 1 ? 20 : -10,
        trading_costs: 0, net_pnl: id === 1 ? 20 : -10, net_pnl_pct: 1,
        exit_reason: "TP", hold_duration_minutes: 60,
        ...levels,
      },
    });
    return {
      ...base,
      trades: [
        mk(1, "entry", {
          sl_price: 90, tp_price: 110, or_high: 120, or_low: 80, pp: 100,
          r1: 130, s1: 70, r2: 140, s2: 60, "52w_high": 150,
        }),
        mk(1, "exit", {}),
        mk(2, "entry", {
          sl_price: 190, tp_price: 210, or_high: 220, or_low: 180, pp: 200,
          r1: 230, s1: 170, r2: 240, s2: 160, "52w_high": 250,
        }),
        mk(2, "exit", {}),
      ],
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

  test("each per-trade card only draws its own trade's levels (no cross-trade leak)", () => {
    render(() => <BacktestTradeCharts chartData={makeDistinctTwoTradeData()} strategyType="ORB" />, { wrapper: UIProvider });
    const charts = screen.getAllByTestId("tv");
    expect(charts).toHaveLength(2);
    const lines = (chart: HTMLElement) =>
      (JSON.parse(chart.getAttribute("data-marklines") ?? "[]") as Array<{
        yAxis: number;
        label: { formatter: string };
        includeInScale?: boolean;
      }>).map((line) => line.label.formatter);

    const first = lines(charts[0]);
    expect(first).toContain("SL 90.00");
    expect(first).toContain("TP 110.00");
    expect(first).toContain("OR-H 120.00");
    expect(first).toContain("OR-L 80.00");
    for (const other of ["SL 190.00", "TP 210.00", "OR-H 220.00", "OR-L 180.00", "PP 200.00", "52W 250.00"]) {
      expect(first).not.toContain(other);
    }

    const second = lines(charts[1]);
    expect(second).toContain("SL 190.00");
    expect(second).toContain("TP 210.00");
    expect(second).toContain("OR-H 220.00");
    expect(second).toContain("OR-L 180.00");
    for (const other of ["SL 90.00", "TP 110.00", "OR-H 120.00", "OR-L 80.00", "PP 100.00", "52W 150.00"]) {
      expect(second).not.toContain(other);
    }
    cleanup();
  });

  test("ema_cross omits OR-H/OR-L while keeping SL/TP and EMA lines; ORB still draws OR-H/OR-L", () => {
    const data = makeChartData();
    (data as unknown as { pattern_overlays: unknown[] }).pattern_overlays = [{
      trade_id: 1,
      patterns: [{
        pattern_id: "bear_flag",
        pattern_name: "Bear Flag",
        start_date: "2026-05-07",
        end_date: "2026-05-07",
        trendlines: [[
          { t: "2026-05-07T09:15:00", price: 106 },
          { t: "2026-05-07T09:20:00", price: 104 },
        ]],
      }],
    }];
    const labelsOf = (chart: HTMLElement) =>
      (JSON.parse(chart.getAttribute("data-marklines") ?? "[]") as Array<{
        label: { formatter: string };
      }>).map((line) => line.label.formatter);

    render(() => <BacktestTradeCharts chartData={data} strategyType="ema_cross" />, { wrapper: UIProvider });
    const emaChart = screen.getByTestId("tv");
    const emaLabels = labelsOf(emaChart);
    expect(emaLabels).toContain("SL 98.00");
    expect(emaLabels).toContain("TP 104.00");
    expect(emaLabels.some((l) => l.startsWith("OR-H") || l.startsWith("OR-L"))).toBe(false);
    const emaOverlays = JSON.parse(emaChart.getAttribute("data-ema") ?? "[]") as Array<{
      label: string;
    }>;
    expect(emaOverlays.map((line) => line.label)).toEqual([
      "EMA 9",
      "EMA 21",
      "pattern:bear_flag:0",
    ]);
    cleanup();

    render(() => <BacktestTradeCharts chartData={data} strategyType="ORB" />, { wrapper: UIProvider });
    const orbLabels = labelsOf(screen.getByTestId("tv"));
    expect(orbLabels).toContain("OR-H 105.00");
    expect(orbLabels).toContain("OR-L 95.00");
    expect(orbLabels).toContain("SL 98.00");
    expect(orbLabels).toContain("TP 104.00");
    cleanup();
  });

  test("strategy-unrelated reference lines are gated by level family", () => {
    const labelsFor = (strategyType: string) => {
      render(() => <BacktestTradeCharts chartData={makeDistinctTwoTradeData()} strategyType={strategyType} />, { wrapper: UIProvider });
      const labels = (JSON.parse(screen.getAllByTestId("tv")[0].getAttribute("data-marklines") ?? "[]") as Array<{
        label: { formatter: string };
      }>).map((line) => line.label.formatter);
      cleanup();
      return labels;
    };
    const nonOrb = (labels: string[]) => !labels.some((l) => l.startsWith("OR-H") || l.startsWith("OR-L"));
    const nonPivot = (labels: string[]) => !labels.some((l) => /^(PP|R1|S1|R2|S2)\b/.test(l));
    const non52w = (labels: string[]) => !labels.some((l) => l.startsWith("52W"));

    const orb = labelsFor("ORB");
    expect(orb).toContain("OR-H 120.00");
    expect(orb).toContain("OR-L 80.00");
    expect(nonPivot(orb) && non52w(orb)).toBe(true);

    const sr = labelsFor("SR_BREAKOUT");
    for (const label of ["PP 100.00", "R1 130.00", "S1 70.00", "R2 140.00", "S2 60.00"]) {
      expect(sr).toContain(label);
    }
    expect(nonOrb(sr) && non52w(sr)).toBe(true);

    const week52 = labelsFor("52W_CHASER");
    expect(week52).toContain("52W 150.00");
    expect(nonOrb(week52) && nonPivot(week52)).toBe(true);

    const ema = labelsFor("ema_cross");
    expect(ema).toContain("SL 90.00");
    expect(ema).toContain("TP 110.00");
    expect(nonOrb(ema) && nonPivot(ema) && non52w(ema)).toBe(true);
  });

  test("TF badge is only shown on the active symbol tab", () => {
    const data = makeChartData();
    (data as unknown as { timeframe: number }).timeframe = 1440;
    render(() => (
      <BacktestTradeCharts
        chartData={data}
        symbols={["NETWEB", "SBILIFE"]}
        selectedSymbol="NETWEB"
        onSymbolSelect={() => {}}
      />
    ), { wrapper: UIProvider });
    expect(screen.getByTestId("trade-symbol-tf-NETWEB")).toHaveTextContent("1D");
    expect(screen.queryByTestId("trade-symbol-tf-SBILIFE")).toBeNull();
    cleanup();
  });

  test("missing exit_time keeps the entry centred in the window", () => {
    const base = makeChartData();
    const start = new Date("2026-01-01T00:00:00Z").getTime();
    const candles = Array.from({ length: 60 }, (_, i) => {
      const day = new Date(start + i * 86400000).toISOString().slice(0, 10);
      return {
        time: `${day}T09:15:00`, date: day, time_str: "09:15",
        open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 1000,
      };
    });
    const entryDay = candles[29].date;
    const data = {
      ...base,
      candles,
      trades: [{
        trade_id: 1, type: "entry", time: `${entryDay}T09:15:00`, date: entryDay, candle_idx: 29, price: 100,
        marker: { symbol: "triangle", color: "#00f", size: 10 },
        trade: {
          entry_time: `${entryDay}T09:15:00`, entry_price: 100, exit_price: 102, quantity: 10,
          gross_pnl: 20, trading_costs: 2, net_pnl: 18, net_pnl_pct: 1.8, exit_reason: "EOD",
          hold_duration_minutes: 60, side: "SHORT",
        },
      }],
    } as unknown as SymbolChartData;
    render(() => <BacktestTradeCharts chartData={data} />, { wrapper: UIProvider });
    // entry index 29 ± 15 daily pad -> 31 candles, not the old [14, 15] two bars.
    expect(screen.getByTestId("tv")).toHaveAttribute("data-candle-count", "31");
    cleanup();
  });

  test("windows a 100-trade list to the viewport row budget and caps mounted charts", () => {
    render(() => <BacktestTradeCharts chartData={makeManyTradeData(100)} />, { wrapper: UIProvider });
    const rows = screen.getByTestId("trade-charts").querySelectorAll("[data-trade-number]");
    // Before this change all 100 cards (and, under the observer stub, 100 chart
    // instances) were mounted. Now: a 12-row scroll window, 8 charts max.
    expect(rows).toHaveLength(TRADE_CHART_ROW_WINDOW);
    expect(screen.getAllByTestId("tv")).toHaveLength(TRADE_CHART_MAX_MOUNTED);
    cleanup();
  });

  test("reuses the row and chart instance when chartData is replaced with an equivalent payload", () => {
    const [data, setData] = createSignal(makeChartData());
    render(() => <BacktestTradeCharts chartData={data()} />, { wrapper: UIProvider });
    const row = screen.getByTestId("trade-symbol-0");
    const chart = screen.getByTestId("tv");
    // mapTrades allocates a fresh trade object; identity must not follow it.
    setData(makeChartData());
    expect(screen.getByTestId("trade-symbol-0")).toBe(row);
    expect(screen.getByTestId("tv")).toBe(chart);
    cleanup();
  });

  test("chart budget is a bounded LRU: newest requests win, releases free slots", () => {
    createRoot((dispose) => {
      const budget = createTradeChartBudget(2);
      budget.request(1);
      budget.request(2);
      expect(budget.isGranted(1)).toBe(true);
      expect(budget.isGranted(2)).toBe(true);

      budget.request(3);
      expect(budget.isGranted(1)).toBe(false);
      expect(budget.isGranted(2)).toBe(true);
      expect(budget.isGranted(3)).toBe(true);

      budget.request(2); // touch 2, so 3 is now the least recent
      budget.request(4);
      expect(budget.isGranted(3)).toBe(false);
      expect(budget.isGranted(2)).toBe(true);
      expect(budget.isGranted(4)).toBe(true);

      budget.release(2);
      expect(budget.isGranted(3)).toBe(true);
      dispose();
    });
  });

  test("trade window cache reuses a slice per (bars, key) until the bars array changes", () => {
    const cache = createTradeWindowCache();
    const bars = [{ time: "2026-05-07T09:15:00", open: 1, high: 2, low: 1, close: 2, volume: 1 }];
    let calls = 0;
    const compute = () => {
      calls += 1;
      return { bars: [] };
    };
    const first = cache(bars, "1|09:15|09:20", compute);
    const second = cache(bars, "1|09:15|09:20", compute);
    expect(calls).toBe(1);
    expect(second).toBe(first);

    cache(bars, "2|09:15|09:20", compute);
    expect(calls).toBe(2);

    cache([...bars], "1|09:15|09:20", compute);
    expect(calls).toBe(3);
  });

  function makeEmaPatternData(): SymbolChartData {
    const base = makeChartData();
    const candles = Array.from({ length: 30 }, (_, i) => {
      const minute = 9 * 60 + 15 + i * 5;
      const hh = String(Math.floor(minute / 60)).padStart(2, "0");
      const mm = String(minute % 60).padStart(2, "0");
      return {
        time: `2026-05-07T${hh}:${mm}:00`,
        date: "2026-05-07",
        time_str: `${hh}:${mm}`,
        open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 1000,
      };
    });
    const mk = (type: "entry" | "exit", time: string) => ({
      trade_id: 1, type, time, date: "2026-05-07", candle_idx: 0, price: 100,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_time: "2026-05-07T09:15:00", exit_time: "2026-05-07T09:30:00",
        entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: 20, trading_costs: 2,
        net_pnl: 18, net_pnl_pct: 1.8, exit_reason: "TP", hold_duration_minutes: 15,
        sl_price: 98, tp_price: 104,
      },
    });
    return {
      ...base,
      candles,
      trades: [mk("entry", "2026-05-07T09:15:00"), mk("exit", "2026-05-07T09:30:00")],
      pattern_overlays: [{
        trade_id: 1,
        patterns: [{
          pattern_id: "bear_flag",
          pattern_name: "Bear Flag",
          start_date: "2026-05-07",
          end_date: "2026-05-07",
          trendlines: [[
            { t: "2026-05-07T09:15:00", price: 130 },
            { t: "2026-05-07T09:30:00", price: 120 },
          ]],
        }],
      }],
    } as unknown as SymbolChartData;
  }

  type OverlayLine = { label: string; color: string; data: (number | null)[] };
  const overlaysOf = (chart: HTMLElement) =>
    JSON.parse(chart.getAttribute("data-ema") ?? "[]") as OverlayLine[];

  test("ema_cross trade cards render EMA line overlays and keep pattern lines labelled pattern:*", () => {
    render(() => (
      <BacktestTradeCharts
        chartData={makeEmaPatternData()}
        strategyType="ema_cross"
        params={{ ema_fast_period: 3, ema_slow_period: 5 }}
      />
    ), { wrapper: UIProvider });
    const chart = screen.getByTestId("tv");
    const overlays = overlaysOf(chart);
    expect(overlays.map((line) => line.label)).toEqual(["EMA 3", "EMA 5", "pattern:bear_flag:0"]);
    expect(overlays[0]!.data).toHaveLength(Number(chart.getAttribute("data-candle-count")));
    expect(overlays[0]!.data[2]).toBe(101);
    expect(overlays[1]!.data.slice(0, 4)).toEqual([null, null, null, null]);
    expect(overlays[1]!.data[4]).toBeCloseTo(102, 10);
    expect(overlays[2]!.data.some((v) => v != null)).toBe(true);
    expect(screen.getByTestId("trade-indicator-toggle-ema")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("trade-indicator-toggle-pattern")).toHaveAttribute("aria-pressed", "true");
    cleanup();
  });

  test("per-trade indicator toggles independently hide and show EMA and pattern overlays", async () => {
    render(() => (
      <BacktestTradeCharts
        chartData={makeEmaPatternData()}
        strategyType="ema_cross"
        params={{ ema_fast_period: 3, ema_slow_period: 5 }}
      />
    ), { wrapper: UIProvider });
    const chart = screen.getByTestId("tv");
    const emaToggle = screen.getByTestId("trade-indicator-toggle-ema");
    const patternToggle = screen.getByTestId("trade-indicator-toggle-pattern");

    await fireEvent.click(emaToggle);
    expect(emaToggle).toHaveAttribute("aria-pressed", "false");
    expect(overlaysOf(chart).map((line) => line.label)).toEqual(["pattern:bear_flag:0"]);

    await fireEvent.click(emaToggle);
    expect(emaToggle).toHaveAttribute("aria-pressed", "true");
    expect(overlaysOf(chart).map((line) => line.label)).toEqual([
      "EMA 3", "EMA 5", "pattern:bear_flag:0",
    ]);

    await fireEvent.click(patternToggle);
    expect(patternToggle).toHaveAttribute("aria-pressed", "false");
    expect(overlaysOf(chart).map((line) => line.label)).toEqual(["EMA 3", "EMA 5"]);

    await fireEvent.click(patternToggle);
    expect(patternToggle).toHaveAttribute("aria-pressed", "true");
    expect(overlaysOf(chart).map((line) => line.label)).toEqual([
      "EMA 3", "EMA 5", "pattern:bear_flag:0",
    ]);
    cleanup();
  });

  test("non-EMA strategies get no EMA lines and no EMA toggle", async () => {
    render(() => (
      <BacktestTradeCharts
        chartData={makeEmaPatternData()}
        strategyType="ORB"
        params={{ ema_fast_period: 3, ema_slow_period: 5 }}
      />
    ), { wrapper: UIProvider });
    expect(screen.queryByTestId("trade-indicator-toggle-ema")).toBeNull();
    expect(overlaysOf(screen.getByTestId("tv")).map((line) => line.label)).toEqual([
      "pattern:bear_flag:0",
    ]);
    const patternToggle = screen.getByTestId("trade-indicator-toggle-pattern");
    await fireEvent.click(patternToggle);
    expect(overlaysOf(screen.getByTestId("tv"))).toEqual([]);
    cleanup();
  });

  function makeIndexChartData(overrides: Record<string, unknown> = {}): SymbolChartData {
    const base = makeChartData();
    const candles = [0, 1, 2, 3, 4, 5].map((i) => ({
      time: `2026-05-07T09:${String(15 + i).padStart(2, "0")}:00`,
      date: "2026-05-07",
      time_str: `09:${String(15 + i).padStart(2, "0")}`,
      open: 24500 + i, high: 24501 + i, low: 24499 + i, close: 24500 + i, volume: 1000,
    }));
    const mk = (type: "entry" | "exit") => ({
      trade_id: 1, type, time: "2026-05-07T09:15:00", date: "2026-05-07", candle_idx: 0, price: 24500,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_price: 24500, exit_price: 24512.5, quantity: 2, gross_pnl: 2500, trading_costs: 20,
        net_pnl: 2480, net_pnl_pct: 0.05, exit_reason: "TP", hold_duration_minutes: 15,
        ...overrides,
      },
    });
    return {
      ...base,
      symbol: "NIFTY",
      candles,
      trades: [mk("entry"), mk("exit")],
    } as unknown as SymbolChartData;
  }

  test("equity card displays Shares and Capital alongside Entry/Exit fills, no index points", () => {
    const data = makeChartData();
    (data.trades[0].trade as unknown as Record<string, unknown>).capital = 125000;
    render(() => <BacktestTradeCharts chartData={data} />, { wrapper: UIProvider });
    const fills = screen.getByTestId("trade-fills-0");
    expect(fills).toHaveTextContent("Entry");
    expect(fills).toHaveTextContent("Exit");
    expect(screen.getByTestId("trade-size-0")).toHaveTextContent("Shares 10");
    expect(screen.getByTestId("trade-capital-0")).toHaveTextContent("Capital ₹1,25,000");
    expect(screen.queryByTestId("trade-points-0")).toBeNull();
    cleanup();
  });

  test("index card displays Lots, Capital and derived points / 0.05-point ticks", () => {
    render(() => <BacktestTradeCharts chartData={makeIndexChartData({ capital: 150000 })} />,
      { wrapper: UIProvider });
    expect(screen.getByTestId("trade-size-0")).toHaveTextContent("Lots 2");
    expect(screen.getByTestId("trade-capital-0")).toHaveTextContent("Capital ₹1,50,000");
    expect(screen.getByTestId("trade-points-0")).toHaveTextContent("+12.50 pts / +250 ticks");
    expect(screen.getByTestId("trade-fills-0")).not.toHaveTextContent("Shares");
    cleanup();
  });

  test("index card honours backend price_points/ticks and instrument_kind", () => {
    const data = {
      ...makeIndexChartData({
        quantity: 3,
        capital: 75000,
        price_points: -8.25,
        ticks: -165,
        instrument_kind: "index",
      }),
      symbol: "CUSTOM_INDEX",
    } as unknown as SymbolChartData;
    render(() => <BacktestTradeCharts chartData={data} />, { wrapper: UIProvider });
    expect(screen.getByTestId("trade-size-0")).toHaveTextContent("Lots 3");
    expect(screen.getByTestId("trade-capital-0")).toHaveTextContent("Capital ₹75,000");
    expect(screen.getByTestId("trade-points-0")).toHaveTextContent("-8.25 pts / -165 ticks");
    // Capital/points display adds nothing to SL/TP reference levels.
    expect(screen.getByTestId("tv").getAttribute("data-marklines")).not.toContain("Capital");
    cleanup();
  });

  function makeDetectedPatternData(): SymbolChartData {
    const base = makeChartData();
    const start = new Date("2026-01-01T00:00:00Z").getTime();
    const candles = Array.from({ length: 120 }, (_, i) => {
      const day = new Date(start + i * 86400000).toISOString().slice(0, 10);
      return {
        time: `${day}T09:15:00`, date: day, time_str: "09:15",
        open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 1000,
      };
    });
    const mk = (id: number, idx: number) => {
      const day = candles[idx].date;
      const trade = {
        entry_time: `${day}T09:15:00`, exit_time: `${day}T15:30:00`,
        entry_price: 100, exit_price: 102, quantity: 10, gross_pnl: 20, trading_costs: 2,
        net_pnl: 18, net_pnl_pct: 1.8, exit_reason: "EOD", hold_duration_minutes: 60,
        side: "LONG",
      };
      return (["entry", "exit"] as const).map((type) => ({
        trade_id: id, type, time: trade[`${type}_time` as "entry_time" | "exit_time"],
        date: day, candle_idx: idx, price: type === "entry" ? 100 : 102,
        marker: { symbol: "triangle", color: "#00f", size: 10 },
        trade,
      }));
    };
    const d1 = candles[15].date;
    const d2 = candles[22].date;
    const d3 = candles[85].date;
    const d4 = candles[92].date;
    return {
      ...base,
      candles,
      trades: [...mk(1, 20), ...mk(2, 90)],
      pattern_overlays: [
        {
          trade_id: 1,
          pattern_id: "bull_flag",
          patterns: [{
            pattern_id: "bull_flag",
            pattern_name: "Bull Flag",
            start_date: candles[18].date,
            end_date: candles[21].date,
            trendlines: [[
              { t: `${candles[18].date}T09:15:00`, price: 115 },
              { t: `${candles[21].date}T09:15:00`, price: 120 },
            ]],
          }],
        },
        {
          trade_id: null,
          pattern_id: null,
          pattern_name: null,
          signal_date: null,
          match_mode: null,
          patterns: [
            {
              pattern_id: "head_shoulders",
              pattern_name: "Head & Shoulders",
              start_date: d1,
              end_date: d2,
              trendlines: [[
                { t: `${d1}T09:15:00`, price: 110 },
                { t: `${d2}T09:15:00`, price: 130 },
              ]],
            },
            {
              pattern_id: "ascending_triangle",
              pattern_name: "Ascending Triangle",
              start_date: d3,
              end_date: d4,
              trendlines: [[
                { t: `${d3}T09:15:00`, price: 190 },
                { t: `${d4}T09:15:00`, price: 195 },
              ]],
            },
          ],
        },
      ],
    } as unknown as SymbolChartData;
  }

  const patternLinesOf = (chart: HTMLElement) =>
    overlaysOf(chart).filter((line) => line.label.startsWith("pattern:"));

  test("trade-less detected patterns render only on per-trade cards overlapping their dates", () => {
    render(() => <BacktestTradeCharts chartData={makeDetectedPatternData()} strategyType="ema_cross" />,
      { wrapper: UIProvider });
    const charts = screen.getAllByTestId("tv");
    expect(charts).toHaveLength(2);
    const first = patternLinesOf(charts[0]);
    expect(first.map((line) => line.label)).toEqual([
      "pattern:bull_flag:0", "pattern:head_shoulders:0",
    ]);
    expect(first[1].data.some((v) => v != null)).toBe(true);
    expect(patternLinesOf(charts[1]).map((line) => line.label)).toEqual([
      "pattern:ascending_triangle:0",
    ]);
    expect(screen.getAllByTestId("trade-indicator-toggle-pattern").map((b) => b.getAttribute("aria-pressed")))
      .toEqual(["true", "true"]);
    cleanup();
  });

  test("pattern toggle hides trade-less detected patterns on the card", async () => {
    render(() => <BacktestTradeCharts chartData={makeDetectedPatternData()} strategyType="ema_cross" />,
      { wrapper: UIProvider });
    const chart = screen.getAllByTestId("tv")[0];
    const toggle = screen.getAllByTestId("trade-indicator-toggle-pattern")[0];
    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(patternLinesOf(chart)).toEqual([]);
    await fireEvent.click(toggle);
    expect(patternLinesOf(chart).map((line) => line.label)).toEqual([
      "pattern:bull_flag:0", "pattern:head_shoulders:0",
    ]);
    cleanup();
  });

  test("detected pattern with only trendline/pivot t stamps gates by those stamps", () => {
    const data = makeDetectedPatternData();
    const detected = (data as unknown as { pattern_overlays: Array<Record<string, unknown>> })
      .pattern_overlays[1];
    detected.patterns = [{
      pattern_id: "double_bottom",
      start_date: null,
      end_date: null,
      trendlines: [[
        { t: `${data.candles[86].date}T09:15:00`, price: 180 },
        { t: `${data.candles[90].date}T09:15:00`, price: 185 },
      ]],
      pivots: [{ t: `${data.candles[88].date}T09:15:00`, price: 182 }],
    }];
    render(() => <BacktestTradeCharts chartData={data} />, { wrapper: UIProvider });
    const charts = screen.getAllByTestId("tv");
    expect(overlaysOf(charts[0]).map((line) => line.label)).toEqual(["pattern:bull_flag:0"]);
    expect(overlaysOf(charts[1]).map((line) => line.label)).toEqual(["pattern:double_bottom:0"]);
    cleanup();
  });

  function makeDailyEmaChartData(withVisuals = true): SymbolChartData {
    const start = Date.UTC(2026, 0, 1);
    const closes = Array.from({ length: 40 }, (_, i) => 100 + i * 0.5);
    const candles = closes.map((close, i) => {
      const day = new Date(start + i * 86400000).toISOString().slice(0, 10);
      return {
        time: `${day}T09:15:00`, date: day, time_str: "09:15",
        open: close - 0.25, high: close + 0.5, low: close - 0.5, close, volume: 100000,
      };
    });
    const ema = (period: number): (number | null)[] => {
      const k = 2 / (period + 1);
      let e = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
      const out: (number | null)[] = Array.from({ length: period - 1 }, () => null);
      out.push(e);
      for (let i = period; i < closes.length; i++) e = closes[i]! * k + e * (1 - k), out.push(e);
      return out;
    };
    const entryDay = candles[30].date;
    const mk = (type: "entry" | "exit") => ({
      trade_id: 1, type,
      time: type === "entry" ? `${entryDay}T09:15:00` : `${entryDay}T15:30:00`,
      date: entryDay, candle_idx: 30, price: 115,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_time: `${entryDay}T09:15:00`, exit_time: `${entryDay}T15:30:00`,
        entry_price: 115, exit_price: 116, quantity: 10, gross_pnl: 10, trading_costs: 2,
        net_pnl: 8, net_pnl_pct: 0.7, exit_reason: "EOD" as const, hold_duration_minutes: 375,
        sl_price: 110, tp_price: 120,
      },
    });
    const emaSeries = [
      { label: "EMA 9", color: "#10ac84", data: ema(9) },
      { label: "EMA 21", color: "#ee5253", data: ema(21) },
    ];
    return {
      symbol: "NETWEB",
      candles,
      orb_zones: [],
      pivot_levels: [],
      week52_levels: [],
      trades: [mk("entry"), mk("exit")],
      visuals: withVisuals ? { overlays: [], ema_series: emaSeries } : undefined,
      date_range: { start: candles[0].date, end: candles[candles.length - 1].date },
      total_candles: candles.length,
      total_trades: 1,
    } as unknown as SymbolChartData;
  }

  test("ema_cross_daily per-trade card shows the EMA toggle and backend EMA 9/21 line data", async () => {
    const data = makeDailyEmaChartData();
    render(() => <BacktestTradeCharts chartData={data} strategyType="ema_cross_daily" />, { wrapper: UIProvider });
    const toggle = screen.getByTestId("trade-indicator-toggle-ema");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    const chart = screen.getByTestId("tv");
    const lines = overlaysOf(chart);
    expect(lines.map((l) => l.label)).toEqual(["EMA 9", "EMA 21"]);
    const start = Math.max(0, 30 - 15);
    expect(lines[0]!.data).toEqual(data.visuals!.ema_series![0]!.data.slice(start, 40));
    expect(lines[1]!.data).toEqual(data.visuals!.ema_series![1]!.data.slice(start, 40));
    expect(lines.every((l) => l.data.some((v) => v != null))).toBe(true);

    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(overlaysOf(chart)).toEqual([]);
    cleanup();
  });

  test("ema_stack fallback (no visuals) derives continuous daily EMA lines and the EMA toggle", () => {
    const data = makeDailyEmaChartData(false);
    render(() => <BacktestTradeCharts chartData={data} strategyType="ema_stack_nogate" />, { wrapper: UIProvider });
    expect(screen.getByTestId("trade-indicator-toggle-ema")).toBeInTheDocument();
    const lines = overlaysOf(screen.getByTestId("tv"));
    expect(lines.map((l) => l.label)).toEqual(["EMA 9", "EMA 21"]);
    expect(lines.every((l) => l.data.some((v) => v != null))).toBe(true);
    cleanup();
  });

  test("orb with no EMA visuals keeps no EMA toggle and no EMA lines", () => {
    const data = makeDailyEmaChartData(false);
    render(() => <BacktestTradeCharts chartData={data} strategyType="orb" />, { wrapper: UIProvider });
    expect(screen.queryByTestId("trade-indicator-toggle-ema")).toBeNull();
    expect(overlaysOf(screen.getByTestId("tv"))).toEqual([]);
    cleanup();
  });
});

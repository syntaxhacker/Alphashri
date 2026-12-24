// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import { describe, expect, test, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, within } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { SymbolChartData } from "../../types/backtest";
import { BacktestChartTabs, buildTradeLegend } from "./BacktestChartTabs";
import "@testing-library/jest-dom/vitest";

// The real chart is heavy (lightweight-charts); this test guards the chart-vs-placeholder
// branch in BacktestChartTabs, not the chart renderer itself.
vi.mock("../chart/TradingViewChart", () => ({
  TradingViewChart: (props: { rsiData?: unknown }) => (
    <div data-testid="tv-chart" data-has-rsi={props.rsiData ? "yes" : "no"} />
  ),
}));

afterEach(cleanup);

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

function chartData(symbol: string): SymbolChartData {
  return {
    symbol,
    timeframe: 1440,
    rsi: { period: 14, data: [55] },
    candles: [
      {
        time: "2026-05-07T09:15:00",
        date: "2026-05-07",
        time_str: "09:15",
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        volume: 1000,
      },
    ],
    orb_zones: [],
    pivot_levels: [],
    week52_levels: [],
    trades: [],
    date_range: { start: "2026-05-07", end: "2026-05-07" },
    total_candles: 1,
    total_trades: 0,
  } as unknown as SymbolChartData;
}

function renderTabs(selectedSymbol: string | null, strategyId?: string | null) {
  return render(
    () => (
      <BacktestChartTabs
        symbols={["RELIANCE"]}
        strategyId={strategyId}
        selectedSymbol={selectedSymbol}
        onSymbolSelect={() => {}}
        zoomValue="all"
        onZoomChange={() => {}}
        chartDataMap={new Map([["RELIANCE", chartData("RELIANCE")]])}
        selectedTf={null}
        onTfChange={() => {}}
      />
    ),
    { wrapper: Wrapper },
  );
}

describe("BacktestChartTabs chart branch", () => {
  test("mounts the chart and tabs when a symbol is selected (non-null)", async () => {
    renderTabs("RELIANCE");
    expect(screen.queryByTestId("chart-placeholder")).not.toBeInTheDocument();
    expect(screen.getByTestId("echarts-container")).toBeInTheDocument();
    expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "RELIANCE");
    // L1: the chart wrapper lazy-loads, so the mocked engine mounts async.
    await waitFor(() => expect(screen.getByTestId("tv-chart")).toBeInTheDocument());
    expect(screen.getByTestId("chart-tabs-header")).toBeInTheDocument();
    expect(screen.getByText("RELIANCE")).toBeInTheDocument();
  });

  test("timeframe select is wide enough to show its label (≥96px, D13)", () => {
    renderTabs("RELIANCE");
    const tf = screen.getByTestId("chart-tf-select");
    let node: HTMLElement | null = tf as HTMLElement;
    let width = "";
    for (let i = 0; i < 6 && node; i += 1) {
      if (node.style?.width) { width = node.style.width; break; }
      node = node.parentElement;
    }
    expect(Number.parseFloat(width)).toBeGreaterThanOrEqual(96);
  });

  // R15: w={104} alone sets the root width but as a flex item the select still
  // shrank below it in the header row (rendered ~70px, "Nativ" clipped). The
  // flex-none + min-w floor makes the declared width effective.
  test("timeframe/zoom selects carry flex-none + min-width floors at their declared w (R15)", () => {
    renderTabs("RELIANCE");
    const tf = screen.getByTestId("chart-tf-select");
    expect(tf).toHaveClass("flex-none", "min-w-[132px]");
    expect((tf as HTMLElement).style.width).toBe("132px");
    const zoom = screen.getByTestId("chart-zoom-select");
    expect(zoom).toHaveClass("flex-none", "min-w-[80px]");
    expect((zoom as HTMLElement).style.width).toBe("80px");
    // Live-measured root cause (R15 residual): a clear × inside the select's
    // adornments row ate 32px, leaving the native select narrower than its root.
    // "Native" is itself the cleared state, so no clear button may render.
    expect(tf.querySelector('button[aria-label="clear"]')).toBeNull();
  });

  test("shows the resolved timeframe on the symbol tab and Native option (1D daily)", () => {
    renderTabs("RELIANCE");
    expect(screen.getByTestId("chart-tab-tf-RELIANCE")).toHaveTextContent("1D");
    expect(screen.getByTestId("chart-tf-caption")).toHaveTextContent("TF");
    expect(screen.getByTestId("chart-zoom-caption")).toHaveTextContent("Zoom");
    const nativeOption = within(screen.getByTestId("chart-tf-select")).getByRole("option", {
      name: "Native (1D)",
    });
    expect(nativeOption).toBeInTheDocument();
  });

  test("all-trades legend explains only the entry/exit marker types present", () => {
    expect(
      buildTradeLegend([
        { side: "SHORT", exit_reason: "EOD" },
        { side: "SHORT", exit_reason: "EOD" },
      ]).map((i) => [i.marker, i.label]),
    ).toEqual([
      ["▼", "Short entry"],
      ["●", "Exit EOD"],
    ]);
    expect(
      buildTradeLegend([
        { side: "LONG", exit_reason: "TP" },
        { side: "LONG", exit_reason: "SL" },
        { side: "SHORT", exit_reason: "TP" },
      ]).map((i) => i.label),
    ).toEqual(["Long entry", "Short entry", "Exit TP", "Exit SL"]);
  });

  test("header renders the trade legend for a symbol with trades", () => {
    const data = chartData("RELIANCE");
    data.trades = [
      {
        trade_id: 1, type: "entry", time: "2026-05-07T09:15:59", date: "2026-05-07",
        candle_idx: 0, price: 100,
        marker: { symbol: "triangle", color: "#00f", size: 10 },
        trade: {
          entry_price: 100, exit_price: 98, quantity: 10, gross_pnl: -20,
          net_pnl: -22, net_pnl_pct: -2.2, exit_reason: "EOD", hold_duration_minutes: 60,
          side: "SHORT",
        },
      },
      {
        trade_id: 1, type: "exit", time: "2026-05-07T15:15:00", date: "2026-05-07",
        candle_idx: 0, price: 98,
        marker: { symbol: "circle", color: "#0f0", size: 10 },
        trade: {
          entry_price: 100, exit_price: 98, quantity: 10, gross_pnl: -20,
          net_pnl: -22, net_pnl_pct: -2.2, exit_reason: "EOD", hold_duration_minutes: 60,
          side: "SHORT",
        },
      },
    ] as unknown as SymbolChartData["trades"];
    render(
      () => (
        <BacktestChartTabs
          symbols={["RELIANCE"]}
          selectedSymbol="RELIANCE"
          onSymbolSelect={() => {}}
          zoomValue="all"
          onZoomChange={() => {}}
          chartDataMap={new Map([["RELIANCE", data]])}
          selectedTf={null}
          onTfChange={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("chart-trade-legend")).toHaveTextContent("Short entry");
    expect(screen.getByTestId("chart-trade-legend")).toHaveTextContent("Exit EOD");
    expect(screen.queryByTestId("chart-legend-entry-long")).toBeNull();
  });

  test("header shows the active pattern overlay trade/pattern and honors patternTradeId", () => {
    const data = chartData("RELIANCE");
    (data as unknown as { pattern_overlays?: unknown[] }).pattern_overlays = [
      {
        trade_id: 1,
        patterns: [{
          pattern_id: "bear_flag",
          pattern_name: "Bear Flag",
          trendlines: [[
            { t: "2026-05-07T00:00:00+05:30", price: 100 },
            { t: "2026-05-08T00:00:00+05:30", price: 104 },
          ]],
        }],
      },
      {
        trade_id: 2,
        patterns: [{
          pattern_id: "head_shoulders",
          pattern_name: "Head & Shoulders",
          trendlines: [[
            { t: "2026-05-07T00:00:00+05:30", price: 110 },
            { t: "2026-05-08T00:00:00+05:30", price: 114 },
          ]],
        }],
      },
    ];
    render(
      () => (
        <BacktestChartTabs
          symbols={["RELIANCE"]}
          selectedSymbol="RELIANCE"
          onSymbolSelect={() => {}}
          zoomValue="all"
          onZoomChange={() => {}}
          chartDataMap={new Map([["RELIANCE", data]])}
          selectedTf={null}
          onTfChange={() => {}}
          patternTradeId={1}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("chart-pattern-overlay-label")).toHaveTextContent("#1 Bear Flag");
    cleanup();
    // No explicit selection falls back to the latest trade carrying geometry.
    render(
      () => (
        <BacktestChartTabs
          symbols={["RELIANCE"]}
          selectedSymbol="RELIANCE"
          onSymbolSelect={() => {}}
          zoomValue="all"
          onZoomChange={() => {}}
          chartDataMap={new Map([["RELIANCE", data]])}
          selectedTf={null}
          onTfChange={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("chart-pattern-overlay-label")).toHaveTextContent(
      "#2 Head & Shoulders",
    );
  });

  test("header renders a detected pattern overlay without a numeric trade_id cleanly", () => {
    const detected = {
      trade_id: null,
      patterns: [{
        pattern_id: "ascending_triangle",
        pattern_name: "Ascending Triangle",
        trendlines: [[
          { t: "2026-05-07T00:00:00+05:30", price: 100 },
          { t: "2026-05-08T00:00:00+05:30", price: 104 },
        ]],
      }],
    };
    const absent: Record<string, unknown> = { ...detected };
    delete absent.trade_id;
    for (const overlay of [detected, absent]) {
      cleanup();
      const data = chartData("RELIANCE");
      (data as unknown as { pattern_overlays?: unknown[] }).pattern_overlays = [overlay];
      render(
        () => (
          <BacktestChartTabs
            symbols={["RELIANCE"]}
            selectedSymbol="RELIANCE"
            onSymbolSelect={() => {}}
            zoomValue="all"
            onZoomChange={() => {}}
            chartDataMap={new Map([["RELIANCE", data]])}
            selectedTf={null}
            onTfChange={() => {}}
            patternTradeId={1}
          />
        ),
        { wrapper: Wrapper },
      );
      const label = screen.getByTestId("chart-pattern-overlay-label");
      expect(label).toHaveTextContent("Ascending Triangle");
      expect(label.textContent).not.toMatch(/#(undefined|null)/);
      expect(screen.getByTestId("chart-tabs-header").textContent).not.toMatch(/#(undefined|null)/);
      expect(label).toHaveAttribute("title", "Pattern overlay: Ascending Triangle");
    }
  });

  // The TF select is global, so the badge must not imply a per-symbol
  // timeframe by appearing only on the active tab. Every tab carries the same
  // resolved label; the per-symbol testid stays for existing consumers.
  test("repeats the global timeframe badge on every symbol tab", () => {
    render(
      () => (
        <BacktestChartTabs
          symbols={["RELIANCE", "TCS"]}
          selectedSymbol="RELIANCE"
          onSymbolSelect={() => {}}
          zoomValue="all"
          onZoomChange={() => {}}
          chartDataMap={
            new Map([
              ["RELIANCE", chartData("RELIANCE")],
              ["TCS", chartData("TCS")],
            ])
          }
          selectedTf={null}
          onTfChange={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("chart-tab-tf-RELIANCE")).toHaveTextContent("1D");
    expect(screen.getByTestId("chart-tab-tf-TCS")).toHaveTextContent("1D");
  });

  test("zoom caption is visual only; the select keeps its accessible name", () => {
    renderTabs("RELIANCE");
    const caption = screen.getByTestId("chart-zoom-caption");
    expect(caption).toHaveTextContent("Zoom");
    expect(caption).toHaveAttribute("aria-hidden", "true");
    // One accessible name per control: the caption must not double it.
    expect(screen.getByRole("combobox", { name: "Chart zoom range" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Zoom" })).toBeNull();
  });

  test("selected timeframe label overrides the native badge", () => {
    render(
      () => (
        <BacktestChartTabs
          symbols={["RELIANCE"]}
          selectedSymbol="RELIANCE"
          onSymbolSelect={() => {}}
          zoomValue="all"
          onZoomChange={() => {}}
          chartDataMap={new Map([["RELIANCE", chartData("RELIANCE")]])}
          selectedTf="15"
          onTfChange={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("chart-tab-tf-RELIANCE")).toHaveTextContent("15m");
  });

  // R27/R29: empty states fill the flex panel (h-full), radius comes from the
  // rounded-fin class — no h={400} arbitrary height, no 2px style duplicate.
  test("zero-symbols empty state fills the panel with token radius only (R27)", () => {
    render(
      () => (
        <BacktestChartTabs
          symbols={[]}
          selectedSymbol={null}
          onSymbolSelect={() => {}}
          zoomValue="all"
          onZoomChange={() => {}}
          chartDataMap={new Map()}
          selectedTf={null}
          onTfChange={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );
    const empty = screen.getByTestId("chart-container");
    expect(empty).toHaveClass("h-full", "rounded-fin", "bg-fin-surface");
    expect((empty as HTMLElement).style.height).not.toBe("400px");
    expect((empty as HTMLElement).style.borderRadius).not.toBe("2px");
  });

  test("symbol placeholder fills the content box with token radius only (R27)", () => {
    renderTabs(null);
    const placeholder = screen.getByTestId("chart-placeholder");
    expect(placeholder).toHaveClass("h-full", "rounded-fin", "bg-fin-surface");
    expect((placeholder as HTMLElement).style.borderRadius).not.toBe("2px");
  });

  // R29: header is a single padding layer (inner p-2); the outer Box no longer
  // stamps p={1}/mb={1} (1px each) around it.
  test("chart-tabs header has no outer 1px padding layer (R29)", () => {
    renderTabs("RELIANCE");
    const header = screen.getByTestId("chart-tabs-header") as HTMLElement;
    expect(header.style.paddingTop).toBe("");
    expect(header.style.marginBottom).toBe("");
  });

  test("forwards strategyId so ema_cross gates RSI off and rsi_thrust keeps it", async () => {
    renderTabs("RELIANCE", "ema_cross");
    await waitFor(() => expect(screen.getByTestId("tv-chart")).toBeInTheDocument());
    expect(screen.getByTestId("tv-chart")).toHaveAttribute("data-has-rsi", "no");
  });

  test("rsi_thrust keeps the RSI pane through the wiring", async () => {
    renderTabs("RELIANCE", "rsi_thrust");
    await waitFor(() => expect(screen.getByTestId("tv-chart")).toHaveAttribute("data-has-rsi", "yes"));
  });

  test("timeframe and zoom selects carry accessible names (A7)", () => {
    renderTabs("RELIANCE");
    // Select puts aria-label on its combobox input; data-testid is the wrapper.
    expect(screen.getByRole("combobox", { name: "Chart timeframe" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Chart zoom range" })).toBeInTheDocument();
  });

  test("mounts the placeholder when symbols exist but none is selected", () => {
    renderTabs(null);
    expect(screen.getByTestId("chart-placeholder")).toBeInTheDocument();
    expect(screen.queryByTestId("echarts-container")).not.toBeInTheDocument();
  });

  // The store starts with `selectedChartSymbol: null` and only fills it in once
  // results arrive, so the prop updates after mount. Both readings below are
  // non-reactive snapshots that render the placeholder forever while the tab
  // strip (which reads the prop reactively) shows the symbol as selected.
  test("swaps the placeholder for the chart when the selection arrives after mount", () => {
    const [selected, setSelected] = createSignal<string | null>(null);
    render(
      () => (
        <BacktestChartTabs
          symbols={["RELIANCE"]}
          selectedSymbol={selected()}
          onSymbolSelect={() => {}}
          zoomValue="all"
          onZoomChange={() => {}}
          chartDataMap={new Map([["RELIANCE", chartData("RELIANCE")]])}
          selectedTf={null}
          onTfChange={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );

    expect(screen.getByTestId("chart-placeholder")).toBeInTheDocument();

    setSelected("RELIANCE");

    expect(screen.queryByTestId("chart-placeholder")).not.toBeInTheDocument();
    expect(screen.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "RELIANCE");
    expect(screen.getByTestId("tv-chart")).toBeInTheDocument();
  });
});

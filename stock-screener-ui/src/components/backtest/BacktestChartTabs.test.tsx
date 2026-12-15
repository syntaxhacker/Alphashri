// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import { describe, expect, test, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { SymbolChartData } from "../../types/backtest";
import { BacktestChartTabs } from "./BacktestChartTabs";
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
    expect(tf).toHaveClass("flex-none", "min-w-[104px]");
    expect((tf as HTMLElement).style.width).toBe("104px");
    const zoom = screen.getByTestId("chart-zoom-select");
    expect(zoom).toHaveClass("flex-none", "min-w-[80px]");
    expect((zoom as HTMLElement).style.width).toBe("80px");
    // Live-measured root cause (R15 residual): a clear × inside the select's
    // adornments row ate 32px, leaving the native select at 72px of the 104px
    // root. "Native" is the cleared state, so no clear button may render.
    expect(tf.querySelector('button[aria-label="clear"]')).toBeNull();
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

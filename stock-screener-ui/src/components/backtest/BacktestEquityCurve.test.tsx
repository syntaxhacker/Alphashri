// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup } from "@solidjs/testing-library";

// Mock the lazy echarts loader (canvas is not inspectable in happy-dom);
// the mock reflects the init argument so chart-option assertions observe
// the real option the component built. Precedent: OptionPayoffChart.test,
// EChartsHost.test.
const mocks = vi.hoisted(() => {
  const setOption = vi.fn();
  const resize = vi.fn();
  const dispose = vi.fn();
  const instance = { setOption, resize, dispose, on: vi.fn(), off: vi.fn() };
  const init = vi.fn(() => instance);
  const load = vi.fn(async () => ({ init }));
  return { setOption, resize, dispose, instance, init, load };
});

vi.mock("../../utils/loadEcharts", () => ({ loadEcharts: mocks.load }));

import {
  BacktestEquityCurve,
  buildEquityCurveOption,
  compactEquityExtent,
  deriveEquityCurve,
  maxDrawdownPctText,
  niceDrawdownInterval,
  EQUITY_CHART_HEIGHT,
} from "./BacktestEquityCurve";
import type { PooledRawTrade } from "../../types/backtest";

class FakeResizeObserver {
  readonly observe = vi.fn();
  readonly disconnect = vi.fn();
  constructor(private readonly callback: ResizeObserverCallback) {}
  emit(width: number, height: number) {
    this.callback(
      [{ contentRect: { width, height } } as DOMRectReadOnly] as unknown as ResizeObserverEntry[],
      this as unknown as ResizeObserver,
    );
  }
}

beforeEach(() => {
  for (const spy of [mocks.setOption, mocks.resize, mocks.dispose, mocks.init, mocks.load]) {
    spy.mockClear();
  }
  mocks.load.mockImplementation(async () => ({ init: mocks.init }));
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const trade = (overrides: Partial<PooledRawTrade>): PooledRawTrade => ({
  symbol: "AAA",
  ...overrides,
});

// +100, -150, +100 in exit order; input intentionally shuffled.
const FIXTURE: PooledRawTrade[] = [
  trade({ exit_time: "2026-01-07T04:30:00Z", entry_time: "2026-01-07T04:00:00Z", net_pnl: 100 }),
  trade({ exit_time: "2026-01-05T04:30:00Z", entry_time: "2026-01-05T04:00:00Z", net_pnl: 100 }),
  trade({ exit_time: "2026-01-06T04:30:00Z", entry_time: "2026-01-06T04:00:00Z", net_pnl: -150 }),
];

describe("deriveEquityCurve", () => {
  test("sorts by exit_time and builds the cumulative series starting at 0", () => {
    const s = deriveEquityCurve(FIXTURE);
    expect(s.tradeCount).toBe(3);
    // start point, then trades in exit order (+100, -150, +100)
    expect(s.points.map((p) => p.equity)).toEqual([0, 100, -50, 50]);
    expect(s.points.map((p) => p.netPnl)).toEqual([0, 100, -150, 100]);
    expect(s.points[0]!.tradeIndex).toBe(-1);
    expect(s.finalEquity).toBe(50);
  });

  test("running peak and drawdown ₹/% series (backend stats.py parity)", () => {
    // Hand-computed per stats.py:260-279: peak starts 0; dd = peak - equity;
    // pct = dd/peak*100; maxdd peak = peak at trough. Trough equity=-50 at
    // peak=100 → maxDD 150 = 150% of peak.
    const s = deriveEquityCurve(FIXTURE);
    expect(s.points.map((p) => p.peak)).toEqual([0, 100, 100, 100]);
    expect(s.points.map((p) => p.drawdown)).toEqual([0, 0, 150, 50]);
    expect(s.points.map((p) => p.drawdownPct)).toEqual([0, 0, 150, 50]);
    expect(s.maxDrawdown).toBe(150);
    expect(s.maxDrawdownPct).toBe(150);
    expect(s.maxDrawdownPeak).toBe(100);
    expect(s.maxDrawdownIndex).toBe(2);
  });

  test("peak=0 edge: all losses from the start give drawdown % of 0, never NaN/Infinity", () => {
    const s = deriveEquityCurve([
      trade({ exit_time: "2026-01-05T04:30:00Z", net_pnl: -50 }),
      trade({ exit_time: "2026-01-06T04:30:00Z", net_pnl: -50 }),
    ]);
    expect(s.points.map((p) => p.peak)).toEqual([0, 0, 0]);
    expect(s.points.map((p) => p.drawdown)).toEqual([0, 50, 100]);
    expect(s.points.map((p) => p.drawdownPct)).toEqual([0, 0, 0]);
    expect(s.maxDrawdown).toBe(100);
    expect(s.maxDrawdownPct).toBe(0);
    expect(s.maxDrawdownPeak).toBe(0);
    expect(s.finalEquity).toBe(-100);
  });

  test("falls back to entry_time when exit_time is absent, and exit_date for date-only trades", () => {
    const s = deriveEquityCurve([
      trade({ entry_time: "2026-01-06T04:00:00Z", net_pnl: 10 }),
      trade({ entry_time: "2026-01-05T04:00:00Z", net_pnl: 20 }),
      trade({ exit_date: "2026-01-04", entry_date: "2026-01-01", net_pnl: 5 }),
    ]);
    expect(s.points.map((p) => p.netPnl)).toEqual([0, 5, 20, 10]);
    expect(s.points.map((p) => p.equity)).toEqual([0, 5, 25, 35]);
  });

  test("empty and single-trade inputs", () => {
    const empty = deriveEquityCurve([]);
    expect(empty.points).toEqual([]);
    expect(empty.tradeCount).toBe(0);
    expect(empty.finalEquity).toBe(0);
    expect(empty.maxDrawdown).toBe(0);
    expect(empty.maxDrawdownIndex).toBe(-1);

    const single = deriveEquityCurve([
      trade({ exit_time: "2026-01-05T04:30:00Z", net_pnl: 42 }),
    ]);
    expect(single.points.map((p) => p.equity)).toEqual([0, 42]);
    expect(single.tradeCount).toBe(1);
    expect(single.maxDrawdown).toBe(0);
    expect(single.maxDrawdownIndex).toBe(-1);
  });

  test("canonical net: includeCosts=false uses gross, true uses gross-costs, default uses stored net", () => {
    const rows = [
      trade({ exit_time: "2026-01-05T04:30:00Z", gross_pnl: 1000, trading_costs: 100, net_pnl: 900 }),
    ];
    expect(deriveEquityCurve(rows).finalEquity).toBe(900);
    expect(deriveEquityCurve(rows, { includeCosts: true }).finalEquity).toBe(900);
    expect(deriveEquityCurve(rows, { includeCosts: false }).finalEquity).toBe(1000);
  });

  test("rows without any P&L field are skipped, not charted as zero", () => {
    const s = deriveEquityCurve([
      trade({ exit_time: "2026-01-05T04:30:00Z" }),
      trade({ exit_time: "2026-01-06T04:30:00Z", net_pnl: 30 }),
      trade({ exit_time: "2026-01-07T04:30:00Z", net_pnl: Number.NaN }),
    ]);
    expect(s.tradeCount).toBe(1);
    expect(s.points.map((p) => p.equity)).toEqual([0, 30]);
  });
});

describe("buildEquityCurveOption", () => {
  test("single grid: equity line over the drawdown area, no legend, IST date labels", () => {
    const opt = buildEquityCurveOption(deriveEquityCurve(FIXTURE)) as any;
    expect(opt.legend).toBeUndefined();
    expect(opt.title).toBeUndefined();
    expect(opt.grid).toHaveLength(1);
    expect(opt.series).toHaveLength(2);
    // Area first (background), line second (foreground).
    expect(opt.series[0].name).toBe("Drawdown (₹)");
    expect(opt.series[0].data).toEqual([0, 0, 150, 50]);
    expect(opt.series[0].lineStyle.width).toBe(0);
    expect(opt.series[0].areaStyle.origin).toBe("start");
    expect(opt.series[1].name).toBe("Cumulative net P&L (₹)");
    expect(opt.series[1].data).toEqual([0, 100, -50, 50]);
    // 04:30Z = 10:00 IST same session date; start point reuses the first trade's date.
    expect(opt.xAxis[0].data).toEqual(["2026-01-05", "2026-01-05", "2026-01-06", "2026-01-07"]);
  });

  test("folds the two pane titles into y-axis names", () => {
    const opt = buildEquityCurveOption(deriveEquityCurve(FIXTURE)) as any;
    expect(opt.yAxis.map((a: any) => a.name)).toEqual(["Equity (₹)", "Drawdown (₹)"]);
    // Equity on the left scale, drawdown area on the right.
    expect(opt.series[1].yAxisIndex).toBe(0);
    expect(opt.series[0].yAxisIndex).toBe(1);
  });

  test("compact sparkline keeps the ₹ scale and the start/end dates, drops only the axis names", () => {
    const opt = buildEquityCurveOption(deriveEquityCurve(FIXTURE), { compact: true }) as any;
    expect(opt.grid[0]).toMatchObject({ left: 48, right: 6, top: 8, bottom: 14 });
    expect(opt.yAxis.map((a: any) => a.name)).toEqual([undefined, undefined]);
    // Equity scale labels the line's real extent (zero baseline included).
    expect(opt.yAxis[0].min).toBe(-50);
    expect(opt.yAxis[0].max).toBe(100);
    expect(opt.yAxis[0].interval).toBe(150);
    expect(opt.yAxis[0].axisLabel.formatter(-50)).toBe("-₹50");
    expect(opt.yAxis[0].axisLabel.formatter(100)).toBe("₹100");
    // Edge labels are pinned inside the strip so the 12px text is not clipped.
    expect(opt.yAxis[0].axisLabel.verticalAlignMinLabel).toBe("bottom");
    expect(opt.yAxis[0].axisLabel.verticalAlignMaxLabel).toBe("top");
    // The drawdown axis stays unlabelled in the strip.
    expect(opt.yAxis[1].axisLabel.show).toBe(false);
    // Dates: only the two ends are labelled, aligned to their edges.
    const interval = opt.xAxis[0].axisLabel.interval;
    expect(opt.xAxis[0].data.map((value: string, i: number) => interval(i, value))).toEqual([
      true,
      false,
      false,
      true,
    ]);
    expect(opt.xAxis[0].axisLabel.alignMinLabel).toBe("left");
    expect(opt.xAxis[0].axisLabel.alignMaxLabel).toBe("right");
    expect(opt.xAxis[0].axisLine.show).toBe(false);
    expect(opt.series[1].data).toEqual([0, 100, -50, 50]);
  });

  test("compactEquityExtent anchors at ₹0 and never returns a zero span", () => {
    expect(compactEquityExtent(deriveEquityCurve(FIXTURE).points)).toEqual({ min: -50, max: 100 });
    const winners = deriveEquityCurve([
      trade({ exit_time: "2026-01-05T04:30:00Z", net_pnl: 100 }),
      trade({ exit_time: "2026-01-06T04:30:00Z", net_pnl: 50 }),
    ]).points;
    expect(compactEquityExtent(winners)).toEqual({ min: 0, max: 150 });
    const losers = deriveEquityCurve([
      trade({ exit_time: "2026-01-05T04:30:00Z", net_pnl: -50 }),
      trade({ exit_time: "2026-01-06T04:30:00Z", net_pnl: -50 }),
    ]).points;
    expect(compactEquityExtent(losers)).toEqual({ min: -100, max: 0 });
    const flat = deriveEquityCurve([
      trade({ exit_time: "2026-01-05T04:30:00Z", net_pnl: 0 }),
    ]).points;
    expect(compactEquityExtent(flat)).toEqual({ min: 0, max: 1 });
    expect(compactEquityExtent([])).toEqual({ min: 0, max: 1 });
  });

  test("tooltip names the drawdown denominator, not just the hover title", () => {
    const opt = buildEquityCurveOption(deriveEquityCurve(FIXTURE)) as any;
    const text = opt.tooltip.formatter([{ dataIndex: 2 }]);
    expect(text).toContain("Drawdown (₹): -₹150 (150.0% of peak P&L)");
  });

  test("marks the max-drawdown trough; no mark when there is no drawdown", () => {
    const withDd = buildEquityCurveOption(deriveEquityCurve(FIXTURE)) as any;
    const mark = withDd.series[0].markPoint.data[0];
    expect(mark.coord).toEqual([2, 150]);

    const noDd = buildEquityCurveOption(
      deriveEquityCurve([trade({ exit_time: "2026-01-05T04:30:00Z", net_pnl: 10 })]),
    ) as any;
    expect(noDd.series[0].markPoint).toBeUndefined();
  });
});

describe("axis configuration (drawdown pane density)", () => {
  test("niceDrawdownInterval targets ~2 intervals with 1/2/5 steps", () => {
    expect(niceDrawdownInterval(15128)).toBe(10000);
    expect(niceDrawdownInterval(3200)).toBe(2000);
    expect(niceDrawdownInterval(999)).toBe(500);
    expect(niceDrawdownInterval(150)).toBe(100);
    expect(niceDrawdownInterval(0)).toBe(1);
  });

  test("drawdown axis: magnitude from 0 to a nice ceiling, compact ₹ labels", () => {
    const opt = buildEquityCurveOption(deriveEquityCurve(FIXTURE)) as any;
    const ddAxis = opt.yAxis[1];
    expect(ddAxis.min).toBe(0);
    expect(ddAxis.max).toBe(200); // FIXTURE maxDD = 150, step 100
    expect(ddAxis.interval).toBe(100); // ~2 intervals
    expect(ddAxis.axisLabel.formatter(0)).toBe("₹0");
    expect(ddAxis.axisLabel.formatter(500)).toBe("-₹500");
    expect(ddAxis.axisLabel.formatter(5000)).toBe("-₹5.0K");
    expect(ddAxis.axisLabel.formatter(15128)).toBe("-₹15.1K");
    // Equity axis uses the same compact formatter (full precision stays in tooltip/header).
    expect(opt.yAxis[0].axisLabel.formatter(9200)).toBe("₹9.2K");
    expect(opt.yAxis[0].axisLabel.formatter(-9200)).toBe("₹-9.2K");
  });

  test("one grid reserves label space (containLabel), so most of the host is plot", () => {
    const opt = buildEquityCurveOption(deriveEquityCurve(FIXTURE)) as any;
    expect(opt.grid).toHaveLength(1);
    expect(opt.grid[0].containLabel).toBe(true);
    // Fixed 260px host: only a 18px top + 24px x-axis band leaves the plot.
    expect(opt.grid[0]).toMatchObject({ top: 18, bottom: 24 });
    expect(opt.grid[0].height).toBeUndefined();
  });

  test("Max DD dot marks the trough with no in-plot label (the footer carries the text)", () => {
    const opt = buildEquityCurveOption(deriveEquityCurve(FIXTURE)) as any;
    const [dot] = opt.series[0].markPoint.data;
    expect(dot.coord).toEqual([2, 150]);
    expect(dot.label.show).toBe(false);
  });

  test("no positive peak: pct reads '— of peak P&L', never a measured 0.0%", () => {
    expect(maxDrawdownPctText(150, 150)).toBe("150.0% of peak P&L");
    expect(maxDrawdownPctText(100, 0)).toBe("— of peak P&L");
    expect(maxDrawdownPctText(0, 0)).toBe("0.0% of peak P&L");
    const allLosses = deriveEquityCurve([
      trade({ exit_time: "2026-01-05T04:30:00Z", net_pnl: -50 }),
      trade({ exit_time: "2026-01-06T04:30:00Z", net_pnl: -50 }),
    ]);
    // The drawdown area still gets its trough dot; only the misleading 0.0%
    // text is gone (rendered as the footer's "— of peak P&L").
    expect((buildEquityCurveOption(allLosses) as any).series[0].markPoint.data[0].coord).toEqual([2, 100]);
  });

  test("repeated session dates render one x-axis tick, not duplicates", () => {
    const opt = buildEquityCurveOption(deriveEquityCurve(FIXTURE)) as any;
    const formatter = opt.xAxis[0].axisLabel.formatter;
    // The synthetic start point reuses the first trade's date.
    expect(opt.xAxis[0].data).toEqual(["2026-01-05", "2026-01-05", "2026-01-06", "2026-01-07"]);
    expect(formatter("2026-01-05", 0)).toBe("2026-01-05");
    expect(formatter("2026-01-05", 1)).toBe("");
    expect(formatter("2026-01-06", 2)).toBe("2026-01-06");
    expect(formatter("2026-01-07", 3)).toBe("2026-01-07");
  });
});

describe("BacktestEquityCurve component", () => {
  test("empty state: exact text, fixed height, echarts never loaded", () => {
    render(() => <BacktestEquityCurve trades={[]} />);
    expect(screen.getByTestId("backtest-equity-empty")).toHaveTextContent("No trades to chart");
    expect(screen.getByTestId("backtest-equity-empty").style.height).toBe(`${EQUITY_CHART_HEIGHT}px`);
    expect(screen.queryByTestId("backtest-equity-chart")).not.toBeInTheDocument();
    expect(mocks.load).not.toHaveBeenCalled();
  });

  test("renders header stats and feeds the derived option to ECharts", async () => {
    render(() => <BacktestEquityCurve trades={FIXTURE} />);
    expect(screen.getByText("Equity curve")).toBeInTheDocument();
    expect(screen.getByText(/pooled across symbols/)).toBeInTheDocument();
    expect(screen.getByTestId("backtest-equity-maxdd")).toHaveTextContent("Max DD ₹150 (150.0% of peak P&L)");
    expect(screen.getByTestId("backtest-equity-maxdd")).toHaveTextContent("150.0% of peak P&L");
    const host = screen.getByTestId("backtest-equity-chart");
    expect(host.style.height).toBe(`${EQUITY_CHART_HEIGHT}px`);
    expect(host).toHaveAttribute("aria-label", expect.stringContaining("equity curve"));

    await vi.waitFor(() => expect(mocks.setOption).toHaveBeenCalled());
    const opt = mocks.setOption.mock.calls[0]![0] as any;
    expect(opt.series[0].data).toEqual([0, 0, 150, 50]);
    expect(opt.series[1].data).toEqual([0, 100, -50, 50]);
    expect(mocks.init.mock.calls[0]![0]).toBe(host);
  });

  test("compact mode drops header/stats and honours the host height", async () => {
    render(() => <BacktestEquityCurve trades={FIXTURE} compact height={72} />);
    // No title, no stats row: the page header owns those.
    expect(screen.queryByText("Equity curve")).not.toBeInTheDocument();
    expect(screen.queryByTestId("backtest-equity-maxdd")).not.toBeInTheDocument();
    const host = screen.getByTestId("backtest-equity-chart");
    expect(host.style.height).toBe("72px");
    await vi.waitFor(() => expect(mocks.setOption).toHaveBeenCalled());
    const opt = mocks.setOption.mock.calls[0]![0] as any;
    expect(opt.grid[0]).toMatchObject({ left: 48, right: 6, top: 8, bottom: 14 });
    expect(opt.yAxis[0].axisLabel.formatter(100)).toBe("₹100");
  });

  test("compact empty state keeps the same reserved height", () => {
    render(() => <BacktestEquityCurve trades={[]} compact height={72} />);
    expect(screen.getByTestId("backtest-equity-empty").style.height).toBe("72px");
  });

  test("footer dashes the MaxDD percentage when there is no positive peak", () => {
    render(() => (
      <BacktestEquityCurve
        trades={[
          trade({ exit_time: "2026-01-05T04:30:00Z", net_pnl: -50 }),
          trade({ exit_time: "2026-01-06T04:30:00Z", net_pnl: -50 }),
        ]}
      />
    ));
    expect(screen.getByTestId("backtest-equity-maxdd")).toHaveTextContent("Max DD ₹100 (— of peak P&L)");
    expect(screen.getByTestId("backtest-equity-maxdd")).not.toHaveTextContent("0.0% of peak P&L");
  });

  test("custom title replaces the default", () => {
    render(() => <BacktestEquityCurve trades={FIXTURE} title="Growth of ₹1" />);
    expect(screen.getByText("Growth of ₹1")).toBeInTheDocument();
    expect(screen.queryByText("Equity curve")).not.toBeInTheDocument();
  });
});

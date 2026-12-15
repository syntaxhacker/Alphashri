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
  deriveEquityCurve,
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
  test("dual pane: equity series, negated drawdown series, legend names, IST date labels", () => {
    const opt = buildEquityCurveOption(deriveEquityCurve(FIXTURE)) as any;
    expect(opt.legend.data).toEqual(["Cumulative net P&L (₹)", "Drawdown (₹)"]);
    expect(opt.grid).toHaveLength(2);
    expect(opt.series).toHaveLength(2);
    expect(opt.series[0].name).toBe("Cumulative net P&L (₹)");
    expect(opt.series[0].data).toEqual([0, 100, -50, 50]);
    expect(opt.series[0].gridIndex).toBe(0);
    expect(opt.series[1].name).toBe("Drawdown (₹)");
    expect(opt.series[1].data).toEqual([0, 0, -150, -50]);
    expect(opt.series[1].gridIndex).toBe(1);
    // 04:30Z = 10:00 IST same session date; start point reuses the first trade's date.
    expect(opt.xAxis[1].data).toEqual(["2026-01-05", "2026-01-05", "2026-01-06", "2026-01-07"]);
    expect(opt.xAxis[0].axisLabel.show).toBe(false);
  });

  test("marks the max-drawdown trough; no mark when there is no drawdown", () => {
    const withDd = buildEquityCurveOption(deriveEquityCurve(FIXTURE)) as any;
    const mark = withDd.series[1].markPoint.data[0];
    expect(mark.coord).toEqual([2, -150]);

    const noDd = buildEquityCurveOption(
      deriveEquityCurve([trade({ exit_time: "2026-01-05T04:30:00Z", net_pnl: 10 })]),
    ) as any;
    expect(noDd.series[1].markPoint).toBeUndefined();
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
    expect(screen.getByTestId("backtest-equity-maxdd")).toHaveTextContent("Max DD ₹150 (150.0% of peak)");
    expect(screen.getByTestId("backtest-equity-maxdd")).toHaveTextContent("150.0% of peak");
    const host = screen.getByTestId("backtest-equity-chart");
    expect(host.style.height).toBe(`${EQUITY_CHART_HEIGHT}px`);
    expect(host).toHaveAttribute("aria-label", expect.stringContaining("equity curve"));

    await vi.waitFor(() => expect(mocks.setOption).toHaveBeenCalled());
    const opt = mocks.setOption.mock.calls[0]![0] as any;
    expect(opt.series[0].data).toEqual([0, 100, -50, 50]);
    expect(opt.series[1].data).toEqual([0, 0, -150, -50]);
    expect(mocks.init.mock.calls[0]![0]).toBe(host);
  });

  test("custom title replaces the default", () => {
    render(() => <BacktestEquityCurve trades={FIXTURE} title="Growth of ₹1" />);
    expect(screen.getByText("Growth of ₹1")).toBeInTheDocument();
    expect(screen.queryByText("Equity curve")).not.toBeInTheDocument();
  });
});

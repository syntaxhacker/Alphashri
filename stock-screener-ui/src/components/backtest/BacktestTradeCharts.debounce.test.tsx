// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { SymbolChartData } from "../../types/backtest";
import { BacktestTradeCharts, TRADE_CHART_ROW_HEIGHT } from "./BacktestTradeCharts";
import "@testing-library/jest-dom/vitest";

// The real chart is heavy (lightweight-charts); stub it - this file covers the
// scroll-to-window latch, not chart rendering.
vi.mock("../chart/TradingViewChart", () => ({
  TradingViewChart: () => <div data-testid="tv" />,
}));

beforeAll(() => {
  class IO {
    cb: IntersectionObserverCallback;
    constructor(cb: IntersectionObserverCallback) {
      this.cb = cb;
    }
    observe(el: Element) {
      this.cb(
        [{ isIntersecting: true, target: el } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
    }
    disconnect() {}
    unobserve() {}
    takeRecords() {
      return [];
    }
    root = null;
    rootMargin = "";
    thresholds = [];
  }
  global.IntersectionObserver = IO as unknown as typeof IntersectionObserver;
});

function makeManyTradeData(count: number): SymbolChartData {
  const trades = Array.from({ length: count }, (_, i) => i + 1).flatMap((id) =>
    (["entry", "exit"] as const).map((type) => ({
      trade_id: id,
      type,
      time: "2026-05-07T09:15:00",
      date: "2026-05-07",
      candle_idx: 0,
      price: 100,
      marker: { symbol: "triangle", color: "#00f", size: 10 },
      trade: {
        entry_price: 100,
        exit_price: 102,
        quantity: 10,
        gross_pnl: 20,
        trading_costs: 2,
        net_pnl: 18,
        net_pnl_pct: 1.8,
        exit_reason: "TP",
        hold_duration_minutes: 60,
        or_high: 105,
        or_low: 95,
      },
    })),
  );
  return {
    symbol: "NETWEB",
    candles: [],
    orb_zones: [],
    pivot_levels: [],
    week52_levels: [],
    trades,
    date_range: { start: "2026-05-07", end: "2026-05-07" },
    total_candles: 0,
    total_trades: count,
  } as unknown as SymbolChartData;
}

function mountManyTrades(count = 60) {
  render(() => <BacktestTradeCharts chartData={makeManyTradeData(count)} />, {
    wrapper: UIProvider,
  });
  const scroller = screen.getByTestId("trade-charts");
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 600 });
  const rowNumbers = () =>
    Array.from(scroller.querySelectorAll("[data-trade-number]")).map((el) =>
      Number(el.getAttribute("data-trade-number")),
    );
  return { scroller, rowNumbers };
}

describe("BacktestTradeCharts scroll window", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test("rapid scroll events coalesce into one window update on the next frame", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const { scroller, rowNumbers } = mountManyTrades();
    expect(rowNumbers()[0]).toBe(1);

    const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame");
    scroller.scrollTop = TRADE_CHART_ROW_HEIGHT * 10;
    fireEvent.scroll(scroller);
    scroller.scrollTop = TRADE_CHART_ROW_HEIGHT * 20;
    fireEvent.scroll(scroller);

    // One frame scheduled for the burst, and nothing applied yet.
    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(rowNumbers()[0]).toBe(1);

    vi.advanceTimersByTime(16);
    // The latest scrollTop wins: first visible row 20 minus the 5-row overscan.
    expect(rowNumbers()[0]).toBe(16);
  });

  test("unmount cancels a scheduled window update", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    const { scroller } = mountManyTrades();

    const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame");
    const cancelSpy = vi.spyOn(globalThis, "cancelAnimationFrame");
    rafSpy.mockClear();
    scroller.scrollTop = TRADE_CHART_ROW_HEIGHT * 10;
    fireEvent.scroll(scroller);
    const frameId = rafSpy.mock.results[0]?.value as number;

    cleanup();
    expect(cancelSpy).toHaveBeenCalledWith(frameId);
  });
});

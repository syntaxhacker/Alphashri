// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";

const lwMocks = vi.hoisted(() => ({ series: [] as any[], markers: [] as any[] }));

vi.mock("lightweight-charts", () => {
  const makeSeries = () => {
    const series = {
      setData: vi.fn(),
      applyOptions: vi.fn(),
      removePriceLine: vi.fn(),
      createPriceLine: vi.fn(),
      priceScale: () => ({
        applyOptions: vi.fn(),
        getVisibleRange: vi.fn(() => null),
        options: vi.fn(() => ({ tickMarkDensity: 2.5 })),
      }),
      priceToCoordinate: vi.fn(() => null),
    };
    lwMocks.series.push(series);
    return series;
  };
  return {
    createChart: vi.fn(() => ({
      addSeries: vi.fn(() => makeSeries()),
      removeSeries: vi.fn(),
      remove: vi.fn(),
      applyOptions: vi.fn(),
      options: vi.fn(() => ({ layout: { fontSize: 12 } })),
      panes: vi.fn(() => []),
      priceScale: vi.fn(() => ({
        applyOptions: vi.fn(),
        getVisibleRange: vi.fn(() => null),
        options: vi.fn(() => ({ tickMarkDensity: 2.5 })),
        width: vi.fn(() => 64),
      })),
      subscribeClick: vi.fn(),
      unsubscribeClick: vi.fn(),
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
      timeScale: vi.fn(() => ({
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        fitContent: vi.fn(),
        setVisibleLogicalRange: vi.fn(),
        setVisibleRange: vi.fn(),
        timeToCoordinate: vi.fn(() => null),
        height: vi.fn(() => 0),
      })),
    })),
    createSeriesMarkers: vi.fn(() => {
      const plugin = { setMarkers: vi.fn() };
      lwMocks.markers.push(plugin);
      return plugin;
    }),
    ColorType: { Solid: "solid" },
    CandlestickSeries: "candlestick",
    HistogramSeries: "histogram",
    LineSeries: "line",
    LineStyle: { Dashed: 2, Dotted: 1, LargeDashed: 3, SparseDotted: 4, Solid: 0 },
    TickMarkType: { Year: 0, Month: 1, DayOfMonth: 2, TimeWithSeconds: 3, Time: 4 },
  };
});

import { createChart } from "lightweight-charts";
import { TradingViewChart } from "./TradingViewChart";
import { mapTrades } from "../backtest/chartTrades";
import { TV_ENTRY_LONG, TV_EXIT_LOSS, TV_EXIT_PROFIT } from "@/ui/palette";
import { toEpochSeconds } from "@/utils/chart/time";

afterEach(() => {
  cleanup();
});

// Mirrors the backend chart_data payload shape (backtest/chart_data.py): naive
// IST ISO candle times, paired entry/exit markers and visuals.ema_series.
const BACKTEST_CHART_DATA = {
  symbol: "NIFTY",
  candles: [
    { time: "2026-09-09T09:15:00", date: "2026-09-09", time_str: "09:15", open: 25000, high: 25040, low: 24990, close: 25020, volume: 1200 },
    { time: "2026-09-09T12:30:00", date: "2026-09-09", time_str: "12:30", open: 25020, high: 25080, low: 25010, close: 25060, volume: 1500 },
    { time: "2026-09-09T12:35:00", date: "2026-09-09", time_str: "12:35", open: 25060, high: 25090, low: 25040, close: 25050, volume: 1300 },
    { time: "2026-09-09T15:15:00", date: "2026-09-09", time_str: "15:15", open: 25050, high: 25070, low: 25000, close: 25010, volume: 1700 },
  ],
  trades: [
    {
      trade_id: 1,
      type: "entry",
      time: "2026-09-09T12:30:00",
      date: "2026-09-09",
      price: 25060,
      candle_idx: 1,
      marker: { symbol: "triangle", color: "#2196F3", size: 12 },
      trade: {
        entry_price: 25060,
        entry_time: "2026-09-09T12:30:00",
        exit_price: 25050,
        exit_time: "2026-09-09T12:35:00",
        exit_reason: "TP",
        side: "LONG",
        quantity: 75,
        net_pnl: -750,
        trading_costs: 0,
      },
    },
    {
      trade_id: 1,
      type: "exit",
      time: "2026-09-09T12:35:00",
      date: "2026-09-09",
      price: 25050,
      candle_idx: 2,
      marker: { symbol: "circle", color: "#4CAF50", size: 10 },
      trade: {
        entry_price: 25060,
        entry_time: "2026-09-09T12:30:00",
        exit_price: 25050,
        exit_time: "2026-09-09T12:35:00",
        exit_reason: "TP",
        side: "LONG",
        quantity: 75,
        net_pnl: -750,
        trading_costs: 0,
      },
    },
    {
      trade_id: 2,
      type: "entry",
      time: "2026-09-09T12:35:00",
      date: "2026-09-09",
      price: 25050,
      candle_idx: 2,
      marker: { symbol: "triangle", color: "#2196F3", size: 12 },
      trade: {
        entry_price: 25050,
        entry_time: "2026-09-09T12:35:00",
        exit_price: 25010,
        exit_time: "2026-09-09T15:15:00",
        exit_reason: "SL",
        side: "SHORT",
        quantity: 75,
        net_pnl: 3000,
        trading_costs: 0,
      },
    },
    {
      trade_id: 2,
      type: "exit",
      time: "2026-09-09T15:15:00",
      date: "2026-09-09",
      price: 25010,
      candle_idx: 3,
      marker: { symbol: "circle", color: "#F44336", size: 10 },
      trade: {
        entry_price: 25050,
        entry_time: "2026-09-09T12:35:00",
        exit_price: 25010,
        exit_time: "2026-09-09T15:15:00",
        exit_reason: "SL",
        side: "SHORT",
        quantity: 75,
        net_pnl: 3000,
        trading_costs: 0,
      },
    },
  ],
  visuals: {
    ema_series: [
      { label: "EMA 9", color: "#10ac84", data: [25000, 25030, 25045, 25020] },
      { label: "EMA 21", color: "#ee5253", data: [24990, 25000, 25010, 25005] },
    ],
  },
} as any;

describe("TradingViewChart with realistic backtest chart_data DTO", () => {
  test("entry/exit markers and EMA line series are pushed to lightweight-charts", () => {
    const seriesStart = lwMocks.series.length;
    const markersStart = lwMocks.markers.length;
    render(() => (
      <TradingViewChart
        theme="nt"
        compactMarkers
        showVolume={false}
        candles={BACKTEST_CHART_DATA.candles}
        trades={mapTrades(BACKTEST_CHART_DATA)}
        emaData={BACKTEST_CHART_DATA.visuals.ema_series}
      />
    ));

    const markers = lwMocks.markers[markersStart]?.setMarkers.mock.calls.at(-1)?.[0] as any[];
    expect(markers?.length).toBe(4);
    expect(markers.find((m) => m.shape === "arrowUp")).toMatchObject({
      time: toEpochSeconds("2026-09-09T12:30:00"),
      position: "belowBar",
      color: TV_ENTRY_LONG,
      shape: "arrowUp",
    });
    expect(markers.find((m) => m.shape === "arrowDown")).toMatchObject({
      time: toEpochSeconds("2026-09-09T12:35:00"),
      position: "aboveBar",
      shape: "arrowDown",
    });
    expect(markers.find((m) => m.shape === "circle" && m.color === TV_EXIT_PROFIT)?.time).toBe(
      toEpochSeconds("2026-09-09T12:35:00"),
    );
    expect(markers.find((m) => m.shape === "circle" && m.color === TV_EXIT_LOSS)?.time).toBe(
      toEpochSeconds("2026-09-09T15:15:00"),
    );

    const created = vi.mocked(createChart).mock.results.at(-1)?.value as any;
    const emaCalls = created.addSeries.mock.calls.filter(([kind]: any[]) => kind === "line");
    expect(emaCalls.map(([, opts]: any[]) => opts.color)).toEqual(["#10ac84", "#ee5253"]);
    const emaSeries = lwMocks.series.slice(seriesStart + 1, seriesStart + 3);
    expect(emaSeries[0].setData.mock.calls.at(-1)?.[0]).toEqual([
      { time: toEpochSeconds("2026-09-09T09:15:00"), value: 25000 },
      { time: toEpochSeconds("2026-09-09T12:30:00"), value: 25030 },
      { time: toEpochSeconds("2026-09-09T12:35:00"), value: 25045 },
      { time: toEpochSeconds("2026-09-09T15:15:00"), value: 25020 },
    ]);
    expect(emaSeries[1].setData.mock.calls.at(-1)?.[0]).toHaveLength(4);
  });
});

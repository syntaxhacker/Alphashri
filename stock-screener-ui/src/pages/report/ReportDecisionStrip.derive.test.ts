import { createRoot } from "solid-js";
import { describe, expect, test } from "vitest";

import type { NiftyReport } from "@/types/niftyReport";
import type { NiftyReportStore } from "./niftyReportStore";
import { createDecisionView } from "./ReportDecisionStrip.derive";

const CANDLE = { time: "2026-11-20T09:15:00+05:30", open: 24_900, high: 25_010, low: 24_890, close: 25_000 };

function baseReport(overrides: Partial<Record<keyof NiftyReport, unknown>> = {}): NiftyReport {
  return {
    mode: "live",
    date: "2026-11-20",
    expiry: "2026-11-27",
    spot: 25_000,
    ohlc: { open: 24_900, high: 25_010, low: 24_890, close: 25_000 },
    pcrOi: 1,
    pcrVol: 1,
    maxPain: 25_000,
    walls: { calls: [], puts: [] },
    strikes: [],
    timeline: [],
    intraday: [],
    candles: [],
    ...overrides,
  } as unknown as NiftyReport;
}

function withView<T>(report: NiftyReport | null, run: (sessionChange: () => unknown) => T): T {
  const store = {
    data: {
      report: () => report,
      metrics: () => null,
      tapeRows: () => [],
      setup: () => ({ gates: [] }),
      preMove: () => ({ state: "none" }),
      tapeSpeed: () => null,
      lastFlip: () => null,
      flowReport: () => null,
    },
    ui: { isDesk: () => true },
    selection: {
      symbol: () => "NIFTY",
      mode: () => "live",
      expiry: () => "nearest",
      date: () => "",
    },
  } as unknown as NiftyReportStore;
  return createRoot((dispose) => {
    try {
      return run(createDecisionView(store, () => false).sessionChange);
    } finally {
      dispose();
    }
  });
}

describe("decision strip derivation — session change", () => {
  test("a flat OHLC synthesised at spot without candles reads as no data", () => {
    const report = baseReport({
      ohlc: { open: 25_000, high: 25_000, low: 25_000, close: 25_000 },
    });
    expect(withView(report, (sessionChange) => sessionChange())).toBeNull();
  });

  test("intraday candles make the open real, so the change is measured", () => {
    const report = baseReport({ intraday: [CANDLE] });
    expect(withView(report, (sessionChange) => sessionChange())).toEqual({
      pts: 100,
      pct: (100 / 24_900) * 100,
    });
  });

  test("replay candles alone also make the open real", () => {
    const report = baseReport({ candles: [CANDLE] });
    expect(withView(report, (sessionChange) => sessionChange())).toEqual({
      pts: 100,
      pct: (100 / 24_900) * 100,
    });
  });

  test("no report reads as no data", () => {
    expect(withView(null, (sessionChange) => sessionChange())).toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NiftyOptionSide, NiftyReport } from "@/types/niftyReport";

// Count real plan builds: computeLevels runs exactly once per buildDeskPlan
// computation, and never on a cache hit.
vi.mock("./deskPlanLevels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./deskPlanLevels")>();
  return { ...actual, computeLevels: vi.fn(actual.computeLevels) };
});

import { computeLevels } from "./deskPlanLevels";
import { buildDeskPlan } from "./deskPlan";

const computeLevelsSpy = vi.mocked(computeLevels);

function leg(overrides: Partial<NiftyOptionSide> = {}): NiftyOptionSide {
  return {
    ltp: 100,
    close: 95,
    oi: 100_000,
    prevOi: 90_000,
    oiChange: 10_000,
    priceChange: 5,
    sentiment: "SB",
    ...overrides,
  };
}

function makeReport(overrides: Partial<NiftyReport> = {}): NiftyReport {
  return {
    mode: "live",
    date: "2026-12-22",
    expiry: "2026-12-25",
    spot: 24_000,
    ohlc: { open: 23_950, high: 24_060, low: 23_920, close: 24_000 },
    maxPain: 24_050,
    pivots: {
      type: "classic",
      pp: 23_990,
      r1: 24_080,
      r2: 24_160,
      r3: 24_240,
      s1: 23_910,
      s2: 23_830,
      s3: 23_750,
    },
    walls: {
      calls: [{ strike: 24_100, oi: 500_000 }],
      puts: [{ strike: 23_900, oi: 400_000 }],
    },
    strikes: [
      { strike: 23_900, ce: leg(), pe: leg() },
      { strike: 24_000, ce: leg(), pe: leg() },
      { strike: 24_100, ce: leg(), pe: leg() },
    ],
    intraday: Array.from({ length: 6 }, (_, i) => ({
      time: `09:${String(15 + i).padStart(2, "0")}`,
      open: 24_000 + i,
      high: 24_010 + i,
      low: 23_990 + i,
      close: 24_005 + i,
    })),
    timeline: [],
    gex: {
      strikes: [
        { strike: 23_900, callGex: 10, putGex: -8, netGex: 2 },
        { strike: 24_000, callGex: 12, putGex: -9, netGex: 3 },
        { strike: 24_100, callGex: 14, putGex: -10, netGex: 4 },
      ],
      netTotal: 9,
      regime: "short",
      topPositive: [],
      topNegative: [],
      levels: {
        support: { strike: 23_900, netGex: 5 },
        resistance: { strike: 24_100, netGex: -5 },
        fuelDown: { strike: 23_800, netGex: 2 },
        fuelUp: { strike: 24_200, netGex: -2 },
      },
      zeroCross: 24_020,
    },
    strength: { ema20: 23_980, ema50: 23_950, rsi: 42 },
    reference: { ce_open: 100, ce_ltp: 120, pe_open: 90, pe_ltp: 85 },
    market: { is_open: true, as_of: "2026-12-22T10:05:00+05:30", session_date: "2026-12-22" },
    ...overrides,
  } as NiftyReport;
}

beforeEach(() => {
  computeLevelsSpy.mockClear();
});

describe("buildDeskPlan sharing", () => {
  it("builds once for three consumers of one frame and hands back one plan", () => {
    const report = makeReport();
    const chartLines = buildDeskPlan(report);
    const decisionStrip = buildDeskPlan(report);
    const deskPanel = buildDeskPlan(report);

    expect(computeLevelsSpy).toHaveBeenCalledTimes(1);
    expect(decisionStrip).toBe(chartLines);
    expect(deskPanel).toBe(chartLines);

    // Parity: an equal-content copy rebuilds and produces an identical plan.
    const copy = buildDeskPlan(structuredClone(report));
    expect(computeLevelsSpy).toHaveBeenCalledTimes(2);
    expect(copy).toEqual(chartLines);
    expect(copy).not.toBe(chartLines);
  });

  it("rebuilds after an in-place mutation at the top level", () => {
    const report = makeReport();
    const before = buildDeskPlan(report);
    report.spot = (report.spot ?? 0) + 250;
    const after = buildDeskPlan(report);

    expect(computeLevelsSpy).toHaveBeenCalledTimes(2);
    expect(after).not.toBe(before);
  });

  it("rebuilds after an in-place mutation deep in the payload", () => {
    const report = makeReport();
    buildDeskPlan(report);
    report.walls!.calls![0]!.strike += 50;
    buildDeskPlan(report);

    expect(computeLevelsSpy).toHaveBeenCalledTimes(2);
  });

  it("keeps rebuilding for a new frame object even when the content repeats", () => {
    const first = makeReport();
    const a = buildDeskPlan(first);
    const b = buildDeskPlan(makeReport());
    // Identity-scoped cache: new frame -> rebuild, but the output is identical.
    expect(computeLevelsSpy).toHaveBeenCalledTimes(2);
    expect(b).toEqual(a);
  });
});

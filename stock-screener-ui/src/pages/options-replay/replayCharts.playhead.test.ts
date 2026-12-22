import { describe, expect, test } from "vitest";
import type { OptionReplayResult, ReplayFrame } from "@/types/optionsPaper";
import { pathChartBase, pathChartOption, pathChartOptionAt } from "./replayCharts";

const FRAME_COUNT = 40;

function rawFrames(): ReplayFrame[] {
  return Array.from({ length: FRAME_COUNT }, (_, i) => ({
    t: `2026-11-17T09:${String(15 + i).padStart(2, "0")}:00+05:30`,
    spot: 82 + i / 10,
    marks: {},
    priced: true,
    grossPnl: i * 10,
    netPnl: i * 10 - 20,
    netDebit: 2400,
    equity: i * 10 - 20,
    // The middle frame is pre-fill (active legs but none filled).
    ...(i === 20 ? { active: { leg: false } } : {}),
    ...(i === 7 ? { active: { leg: true } } : {}),
    maxDrawdown: 100,
  }));
}

function makeResult(frames: ReplayFrame[]): OptionReplayResult {
  return {
    positionId: 1,
    underlying: "IRFC",
    expiry: "2026-11-23",
    source: "replay",
    legs: [],
    netDebit: 2400,
    frames,
    summary: { realized: 0, unrealized: 0, total: 0, maxDrawdown: 0, costs: 0, entryCosts: 0 },
    coverage: { frames: frames.length, first: null, last: null, gaps: 0 },
    payoff: { spots: [], expiry: [] },
    breakevens: [],
    maxProfit: null,
    maxLoss: null,
    skipped: null,
  } as unknown as OptionReplayResult;
}

const result = makeResult(rawFrames());
const playheads: Array<string | null> = [
  null,
  "2026-11-17T09:00:00+05:30", // before every frame
  ...rawFrames().map((frame) => frame.t),
  "2026-11-17T10:00:00+05:30", // after every frame
];

/** The option's callbacks, to check them by output (function identity always differs). */
function formatters(option: Record<string, unknown>) {
  const tooltip = option.tooltip as { formatter: (raw: unknown) => string };
  const xAxis = option.xAxis as { axisLabel: { formatter: (value: string) => string } };
  const yAxis = option.yAxis as { axisLabel: { formatter: (value: number) => string } };
  return { tooltip: tooltip.formatter, x: xAxis.axisLabel.formatter, y: yAxis.axisLabel.formatter };
}

describe("path chart playhead split", () => {
  test("assembling from the base is identical to the one-shot builder", () => {
    for (const compact of [false, true]) {
      const base = pathChartBase(result, compact);
      for (const asOf of playheads) {
        const split = pathChartOptionAt(base, asOf);
        const oneShot = pathChartOption(result, asOf, compact);
        // Callbacks differ by identity by construction; compare their output.
        expect(JSON.stringify(split), `compact=${compact} asOf=${asOf}`).toBe(
          JSON.stringify(oneShot),
        );
        const a = formatters(split);
        const b = formatters(oneShot);
        const sample = playheads[3] ?? "2026-11-17T09:20:00+05:30";
        expect(a.tooltip([{ axisValue: sample, value: 10 }])).toBe(
          b.tooltip([{ axisValue: sample, value: 10 }]),
        );
        expect(a.x(sample)).toBe(b.x(sample));
        expect(a.y(123.456)).toBe(b.y(123.456));
      }
    }
  });

  test("a playhead step reads no frame fields once the base is built", () => {
    // Count frame field reads: the base maps every frame once, a step must not.
    const reads = { n: 0 };
    const counting = rawFrames().map((frame) => {
      const row: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(frame)) {
        Object.defineProperty(row, key, {
          enumerable: true,
          get: () => {
            reads.n += 1;
            return value;
          },
        });
      }
      return row as ReplayFrame;
    });
    const countingResult = makeResult(counting);
    const steps = counting.map((frame) => frame.t);

    // Before: every playhead step rebuilt the whole option from the frames.
    reads.n = 0;
    for (const t of steps) pathChartOption(countingResult, t);
    const before = reads.n;

    // After: one base build shared by every step.
    reads.n = 0;
    const base = pathChartBase(countingResult);
    for (const t of steps) pathChartOptionAt(base, t);
    const after = reads.n;

    expect(after).toBeGreaterThan(0);
    // Each step used to pay a full pass; now the pass happens once.
    expect(before).toBe(after * steps.length);
  });
});

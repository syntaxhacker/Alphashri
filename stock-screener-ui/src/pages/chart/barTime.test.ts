import { afterEach, describe, expect, it, vi } from "vitest";
import { toEpochMs } from "@/utils/chart/time";
import { formatBarTime } from "./barTime";

const SESSION = new Set(["1D", "1W", "1M"]);
const realDateTimeFormat = Intl.DateTimeFormat;

/**
 * Count `new Intl.DateTimeFormat(...)` without losing the constructor's
 * behaviour: the wrapper records the call and returns a real formatter.
 */
function countDateTimeFormat() {
  const constructed = vi.fn();
  function Counting(this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
    constructed(...args);
    return new realDateTimeFormat(...args);
  }
  Object.defineProperty(Intl, "DateTimeFormat", {
    configurable: true,
    writable: true,
    value: Counting,
  });
  return constructed;
}

/** The pre-cache implementation, kept verbatim as the parity oracle. */
function oracle(raw: string | null, timeZone: string, timeframe: string): string | null {
  if (!raw) return null;
  const ms = toEpochMs(raw, timeZone);
  if (!Number.isFinite(ms)) return null;
  const coarse = SESSION.has(timeframe);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "short",
    ...(coarse ? {} : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" as const }),
  }).format(new Date(ms));
}

const RAWS = [
  null,
  "",
  "2026-12-22T09:15:00+05:30",
  "2026-12-22 09:15:00",
  "2026-12-22T03:45:00Z",
  "2026-12-22",
  "not-a-time",
];
const ZONES = ["Asia/Kolkata", "America/New_York", "Europe/London"];
const TFS = ["1D", "1W", "1M", "5m", "1h", "15m"];

afterEach(() => {
  Object.defineProperty(Intl, "DateTimeFormat", {
    configurable: true,
    writable: true,
    value: realDateTimeFormat,
  });
});

describe("formatBarTime", () => {
  it("constructs one formatter per (zone, timeframe class), not one per call", () => {
    const constructed = countDateTimeFormat();
    const zone = "Asia/Tokyo";
    const calls = Array.from({ length: 40 }, (_, i) => ({
      raw: "2026-12-22T09:15:00+05:30",
      zone,
      tf: i % 2 === 0 ? "5m" : "1D",
    }));

    const deltas: number[] = [];
    let seen = constructed.mock.calls.length;
    const outputs = calls.map((call) => {
      const out = formatBarTime(call.raw, call.zone, call.tf);
      deltas.push(constructed.mock.calls.length - seen);
      seen = constructed.mock.calls.length;
      return out;
    });

    // First call per class constructs, every later call reuses.
    expect(deltas.slice(0, 4)).toEqual([1, 1, 0, 0]);
    expect(deltas.reduce((a, b) => a + b, 0)).toBe(2);

    // The uncached path pays one construction for every single call.
    const oracleBefore = constructed.mock.calls.length;
    const oracleOutputs = calls.map((call) => oracle(call.raw, call.zone, call.tf));
    expect(constructed.mock.calls.length - oracleBefore).toBe(calls.length);

    expect(outputs).toEqual(oracleOutputs);
  });

  it("matches the uncached oracle for every existing case", () => {
    for (const raw of RAWS) {
      for (const zone of ZONES) {
        for (const tf of TFS) {
          expect(formatBarTime(raw, zone, tf), `${raw} | ${zone} | ${tf}`).toBe(
            oracle(raw, zone, tf),
          );
        }
      }
    }
  });

  it("returns null without constructing a formatter for empty or unparseable stamps", () => {
    const constructed = countDateTimeFormat();
    expect(formatBarTime(null, "Asia/Tokyo", "5m")).toBeNull();
    expect(formatBarTime("", "Asia/Tokyo", "5m")).toBeNull();
    expect(formatBarTime("not-a-time", "Asia/Tokyo", "5m")).toBeNull();
    expect(constructed).not.toHaveBeenCalled();
  });
});

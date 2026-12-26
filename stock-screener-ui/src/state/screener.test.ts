import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSwing52wPayload, type Swing52wPayload, type Swing52wRow } from "../api/screener";
import {
  formatSwingIndicator,
  loadSwing52w,
  resetSwing52w,
  setSwing52wPayload,
  swing52wState,
  swingEvidenceSummary,
  swingGateBadge,
  swingHonestyItems,
  subscribeSwing52w,
} from "./screener";

vi.mock("../api/screener", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/screener")>();
  return { ...actual, fetchSwing52wPayload: vi.fn() };
});

const fetchMock = vi.mocked(fetchSwing52wPayload);

const BASE_ROW = {
  score: 80,
  tv_price: 0,
  upstox_price: 3000,
  broker_diff: 0,
  high_52w: 3050,
  low_52w: 1400,
  to_52w_high: -1.6,
  recent_return_5d: 1.2,
  perf_w: 2.4,
  sector: "Energy",
  touched_52w: false,
};

const HIGH: Swing52wRow = {
  ...BASE_ROW,
  symbol: "TCS",
  section: "52W HIGH — CASH LONG",
  swing_gate: { passed: true, rule: "vol_ratio20>=1.5" },
  indicators: { dist_low_pct: 104, vol_ratio20: 1.8, adx14: null },
};

const LOW: Swing52wRow = {
  ...BASE_ROW,
  symbol: "VEDL",
  section: "52W LOW — OPTIONS ONLY",
  indicators: { rsi14: 31.2, vol_ratio20: 1.7, mom5: -3.4, adx14: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  resetSwing52w();
});

describe("52W swing store", () => {
  it("notifies subscribers when a payload is committed", () => {
    const listener = vi.fn();
    const off = subscribeSwing52w(listener);
    setSwing52wPayload({
      approaching: [HIGH, LOW],
      source: "upstox",
      as_of: "2026-12-24",
      stale: true,
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(swing52wState.high.rows.map((r) => r.symbol)).toEqual(["TCS"]);
    expect(swing52wState.low.rows.map((r) => r.symbol)).toEqual(["VEDL"]);
    expect(swing52wState.honesty.stale).toBe(true);
    expect(swing52wState.low.rows[0].swing_gate).toBeNull();
    off();
  });

  it("loads via the API, then clears loading", async () => {
    fetchMock.mockResolvedValue({ approaching: [HIGH, LOW], source: "upstox" });
    await loadSwing52w({ screener: "52w_high" });
    expect(fetchMock).toHaveBeenCalledWith(expect.objectContaining({ screener: "52w_high" }));
    expect(swing52wState.isLoading).toBe(false);
    expect(swing52wState.loaded).toBe(true);
    expect(swing52wState.error).toBeNull();
  });

  it("records an honest error without fabricating sections", async () => {
    fetchMock.mockRejectedValue(new Error("Upstream unavailable"));
    await loadSwing52w();
    expect(swing52wState.error).toBe("Upstream unavailable");
    expect(swing52wState.high.rows).toEqual([]);
    expect(swing52wState.isLoading).toBe(false);
  });

  it("does not let a late response overwrite a newer load", async () => {
    let resolveFirst!: (value: Swing52wPayload) => void;
    const first = new Promise<Swing52wPayload>((resolve) => (resolveFirst = resolve));
    fetchMock.mockReturnValueOnce(first).mockResolvedValueOnce({ approaching: [LOW], screener: "52w_low" });

    const slow = loadSwing52w({ screener: "52w_high" });
    const fast = loadSwing52w({ screener: "52w_low" });
    await fast;
    resolveFirst({ approaching: [HIGH], screener: "52w_high" });
    await slow;
    expect(swing52wState.low.rows.map((r) => r.symbol)).toEqual(["VEDL"]);
    expect(swing52wState.high.rows).toEqual([]);
  });
});

describe("52W swing display helpers", () => {
  it("renders null indicators as — and genuine zero as 0", () => {
    expect(formatSwingIndicator(null)).toBe("—");
    expect(formatSwingIndicator(undefined)).toBe("—");
    expect(formatSwingIndicator(Number.NaN)).toBe("—");
    expect(formatSwingIndicator(0, 1)).toBe("0.0");
    expect(formatSwingIndicator(1.9, 2, "x")).toBe("1.90x");
  });

  it("gate badge is only pass/fail for HIGH; missing gate is neutral", () => {
    expect(swingGateBadge({ passed: true })).toEqual({ label: "Gate PASS", tone: "success" });
    expect(swingGateBadge({ passed: false })).toEqual({ label: "Gate FAIL", tone: "error" });
    expect(swingGateBadge(null)).toEqual({ label: "Gate —", tone: "muted" });
    expect(swingGateBadge({ passed: null })).toEqual({ label: "Gate —", tone: "muted" });
  });

  it("summarises train / held-out / full expectancy from backend evidence", () => {
    expect(
      swingEvidenceSummary({
        train: { expectancy_pct: 0.808 },
        heldout: { expectancy_pct: 0.753 },
        full: { expectancy_pct: 0.801 },
      }),
    ).toBe("Train +0.808% · Held-out +0.753% · Full +0.801%");
    expect(swingEvidenceSummary(null)).toBeNull();
  });

  it("renders dash placeholders for missing honesty fields", () => {
    expect(swingHonestyItems({ source: null, as_of: null, delay_label: null, stale: false, stale_reason: null, range_updated_at: null, warning: null }))
      .toEqual([
        { label: "Source", value: "—" },
        { label: "As of", value: "—" },
        { label: "Delay", value: "—" },
        { label: "Range updated", value: "—" },
      ]);
  });
});

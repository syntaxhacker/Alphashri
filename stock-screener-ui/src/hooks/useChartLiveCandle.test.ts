// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSignal } from "solid-js";
import { renderSolidHook } from "../test-utils/solidRenderHook";
import {
  applyLiveCandle,
  candleBucketRolled,
  liveBucketTimestamp,
  quoteDelayLabel,
  useChartLiveCandle,
} from "./useChartLiveCandle";
import { toEpochMs } from "@/utils/chart/time";
import type { ChartCandle } from "@/types/chartPatterns";

const IST = "Asia/Kolkata";

const hub = vi.hoisted(() => ({
  acquire: vi.fn(),
  release: vi.fn(),
  setRows: null as null | ((rows: unknown[]) => void),
  setMode: null as null | ((mode: string | null) => void),
}));

vi.mock("@/components/window/panels/marketSnapshotHub", async () => {
  const { createSignal } = await import("solid-js");
  const [rows, setRows] = createSignal<unknown[]>([]);
  const [mode, setMode] = createSignal<string | null>(null);
  hub.setRows = setRows as (rows: unknown[]) => void;
  hub.setMode = setMode;
  const entry = {
    hook: {
      rows,
      asOf: () => "2026-12-21T13:30:00+05:30",
      snapshot: () => null,
      updateMode: mode,
    },
    refs: 1,
    dispose: () => {},
  };
  hub.acquire.mockImplementation(() => entry);
  return {
    acquireMarketSnapshot: hub.acquire,
    releaseMarketSnapshot: hub.release,
  };
});

function renderLiveHook(overrides: { market?: "india" | "usa" } = {}) {
  const [symbol] = createSignal("RELIANCE");
  const [replay, setReplay] = createSignal(false);
  const [marketOpen, setMarketOpen] = createSignal(true);
  const view = renderSolidHook(() =>
    useChartLiveCandle({
      symbol,
      market: () => overrides.market ?? "india",
      replay,
      marketOpen,
    }),
  );
  return { ...view, setReplay, setMarketOpen };
}

beforeEach(() => {
  vi.clearAllMocks();
  hub.setRows?.([]);
  hub.setMode?.(null);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useChartLiveCandle", () => {
  it("acquires the shared hub stream-only entry and exposes the symbol's LTP", () => {
    const view = renderLiveHook();
    expect(hub.acquire).toHaveBeenCalledWith("all_equity", { streamOnly: true });
    expect(view.result.current.quote()).toBeNull();

    hub.setRows?.([
      { symbol: "TCS", close: 3500, change: 0.8 },
      { symbol: "RELIANCE", close: 2901.5, change: 1.25 },
    ]);
    expect(view.result.current.quote()).toEqual({
      symbol: "RELIANCE",
      ltp: 2901.5,
      changePct: 1.25,
      asOf: "2026-12-21T13:30:00+05:30",
      delayLabel: "TV delayed",
    });
    expect(view.result.current.active()).toBe(true);
    view.unmount();
    expect(hub.release).toHaveBeenCalledTimes(1);
  });

  it("matches exchange-decorated row symbols to the bare chart ticker", () => {
    const view = renderLiveHook();
    hub.setRows?.([{ symbol: "NSE:RELIANCE", close: 2900, change: 1 }]);
    expect(view.result.current.quote()?.ltp).toBe(2900);
    view.unmount();
  });

  it("uses the us universe for a US chart", () => {
    const view = renderLiveHook({ market: "usa" });
    expect(hub.acquire).toHaveBeenCalledWith("us", { streamOnly: true });
    view.unmount();
  });

  it("stays unsubscribed while the market is closed and resumes when it opens", () => {
    const view = renderLiveHook();
    expect(hub.acquire).toHaveBeenCalledTimes(1);

    view.setMarketOpen(false);
    expect(hub.release).toHaveBeenCalledTimes(1);
    expect(view.result.current.active()).toBe(false);
    expect(view.result.current.quote()).toBeNull();

    view.setMarketOpen(true);
    expect(hub.acquire).toHaveBeenCalledTimes(2);
    expect(view.result.current.active()).toBe(true);
    view.unmount();
  });

  it("stays unsubscribed on a replay/as-of frame", () => {
    const view = renderLiveHook();
    view.setReplay(true);
    expect(hub.release).toHaveBeenCalledTimes(1);
    expect(view.result.current.active()).toBe(false);
    expect(view.result.current.quote()).toBeNull();
    view.unmount();
  });

  it("releases the hub while the tab is hidden and re-acquires when visible again", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const view = renderLiveHook();
    expect(hub.acquire).toHaveBeenCalledTimes(1);

    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(hub.release).toHaveBeenCalledTimes(1);
    expect(view.result.current.active()).toBe(false);

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(hub.acquire).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("never labels the quote live, and parses a vendor delay honestly", () => {
    expect(quoteDelayLabel("delayed_streaming_900")).toBe("TV 15m delayed");
    expect(quoteDelayLabel("delayed_streaming_60")).toBe("TV 1m delayed");
    expect(quoteDelayLabel("streaming")).toBe("TV delayed");
    expect(quoteDelayLabel(undefined)).toBe("TV delayed");
    for (const mode of ["delayed_streaming_900", "streaming", undefined]) {
      expect(quoteDelayLabel(mode)).not.toMatch(/live|real-time/i);
    }
  });
});

const candles: ChartCandle[] = [
  { t: "2026-12-21T09:15:00+05:30", o: 100, h: 105, l: 99, c: 104, v: 10 },
  { t: "2026-12-21T09:20:00+05:30", o: 104, h: 110, l: 103, c: 108, v: 20 },
];

describe("applyLiveCandle", () => {
  const at = (value: string) => Date.parse(value);

  it("patches the last candle in place and keeps its running high/low", () => {
    const now = at("2026-12-21T09:22:00+05:30");
    const up = applyLiveCandle(candles, 112, "5m", IST, now);
    expect(up).toHaveLength(2);
    expect(up[1]).toEqual({ ...candles[1], c: 112, h: 112, l: 103 });

    const down = applyLiveCandle(up, 101, "5m", IST, now);
    expect(down[1]).toEqual({ ...candles[1], c: 101, h: 112, l: 101 });
  });

  it("returns the same array for an unchanged tick (no chart churn)", () => {
    const now = at("2026-12-21T09:22:00+05:30");
    const patched = applyLiveCandle(candles, 108, "5m", IST, now);
    expect(patched).toBe(candles);
  });

  it("appends a new candle opened at the LTP when the bucket rolled over", () => {
    const now = at("2026-12-21T09:25:00+05:30");
    expect(candleBucketRolled(candles[1]!.t, "5m", IST, now)).toBe(true);
    const next = applyLiveCandle(candles, 111, "5m", IST, now);
    expect(next).toHaveLength(3);
    const appended = next[2]!;
    expect(toEpochMs(appended.t, IST)).toBe(at("2026-12-21T09:25:00+05:30"));
    expect(appended).toMatchObject({ o: 111, h: 111, l: 111, c: 111, v: 0 });
  });

  it("keeps the series' own grid for intraday rollover (09:15-anchored 1h bar)", () => {
    const now = at("2026-12-21T10:20:00+05:30");
    const stamp = liveBucketTimestamp("2026-12-21T09:15:00+05:30", "1h", IST, now);
    expect(toEpochMs(stamp, IST)).toBe(at("2026-12-21T10:15:00+05:30"));
  });

  it("rolls a daily candle on a new session date and keeps the same-date candle", () => {
    const now = at("2026-12-21T10:00:00+05:30");
    expect(candleBucketRolled("2026-12-18", "1D", IST, now)).toBe(true);
    expect(candleBucketRolled("2026-12-21", "1D", IST, now)).toBe(false);

    const daily: ChartCandle[] = [
      { t: "2026-12-18", o: 100, h: 102, l: 99, c: 101, v: 1000 },
    ];
    const next = applyLiveCandle(daily, 105, "1D", IST, now);
    expect(next).toHaveLength(2);
    expect(next[1]!.t).toBe("2026-12-21");
  });

  it("never appends for an unparseable timestamp", () => {
    const odd: ChartCandle[] = [{ t: "not-a-date", o: 1, h: 1, l: 1, c: 1, v: 0 }];
    expect(candleBucketRolled("not-a-date", "5m", IST, Date.now())).toBe(false);
    expect(applyLiveCandle(odd, 2, "5m", IST)).toHaveLength(1);
  });
});

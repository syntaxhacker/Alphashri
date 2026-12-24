import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/chartPatterns", async () => (await import("./chartPatternsTestFixtures")).chartPatternsApiMock());

import type { PatternSummary } from "../types/chartPatterns";
import { fetchResults, streamResults } from "../api/chartPatterns";
import {
  LIVE_TAIL_BACKOFF_MS,
  getChartPatternsState,
  loadResults,
  resetChartPatternsState,
  setUniverse,
  startLiveResultsTail,
  subscribeToFields,
} from "./chartPatterns";

const mockedStreamResults = vi.mocked(streamResults);
const mockedFetchResults = vi.mocked(fetchResults);

const SUMMARY: PatternSummary = {
  scanned: 500,
  patterns: 12,
  in_view: 8,
  confirmed: 5,
  forming: 0,
  bullish: 4,
  bearish: 1,
  data_through: "2026-09-30",
};

const LAST_BACKOFF = LIVE_TAIL_BACKOFF_MS[LIVE_TAIL_BACKOFF_MS.length - 1];
const HIDDEN_WAIT_MS = 60_000;

function makeHit(
  id: number,
  symbol: string,
  confidence: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    symbol,
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence,
    bars_ago: 2,
    ...overrides,
  };
}

let visibilityDescriptor: PropertyDescriptor | undefined;

function setVisibility(value: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { value, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.clearAllMocks();
  resetChartPatternsState();
  vi.useFakeTimers();
  setUniverse("live");
  visibilityDescriptor = Object.getOwnPropertyDescriptor(document, "visibilityState");
});

afterEach(() => {
  resetChartPatternsState();
  vi.useRealTimers();
  if (visibilityDescriptor) {
    Object.defineProperty(document, "visibilityState", visibilityDescriptor);
  } else {
    delete (document as unknown as Record<string, unknown>).visibilityState;
  }
});

describe("live results tail", () => {
  it("merges item frames from one open stream without a full reload", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
      handlers.onMeta?.({ total: 2, summary: SUMMARY, data_through: "2026-09-30" });
      handlers.onItem?.(makeHit(1, "LOW", 50) as never);
      handlers.onItem?.(makeHit(2, "HIGH", 90) as never);
      await gate;
    });

    const stop = startLiveResultsTail();
    await vi.advanceTimersByTimeAsync(250);

    // Both frames landed through the identity merge, sorted, from ONE request.
    expect(getChartPatternsState().results.map((hit) => hit.symbol)).toEqual(["HIGH", "LOW"]);
    expect(mockedStreamResults).toHaveBeenCalledTimes(1);
    // Never a full REST reload.
    expect(mockedFetchResults).not.toHaveBeenCalled();

    release();
    await vi.advanceTimersByTimeAsync(0);
    stop();
  });

  it("reconnects after done with bounded backoff and resets on progress", async () => {
    mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
      handlers.onDone?.();
    });

    const stop = startLiveResultsTail();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockedStreamResults).toHaveBeenCalledTimes(1);

    // No items => first reconnect waits the base delay.
    await vi.advanceTimersByTimeAsync(LIVE_TAIL_BACKOFF_MS[0] - 1);
    expect(mockedStreamResults).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mockedStreamResults).toHaveBeenCalledTimes(2);

    // Still no progress => the next delay is the longer step.
    await vi.advanceTimersByTimeAsync(LIVE_TAIL_BACKOFF_MS[1] - 1);
    expect(mockedStreamResults).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(mockedStreamResults).toHaveBeenCalledTimes(3);

    // Capped at the last step, not unbounded.
    await vi.advanceTimersByTimeAsync(LAST_BACKOFF);
    expect(mockedStreamResults).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(LAST_BACKOFF);
    expect(mockedStreamResults).toHaveBeenCalledTimes(5);

    // A connection that merges a new row resets to the base delay.
    mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
      handlers.onItem?.(makeHit(9, "NEW", 70) as never);
      handlers.onDone?.();
    });
    await vi.advanceTimersByTimeAsync(LAST_BACKOFF);
    const afterProgress = mockedStreamResults.mock.calls.length;
    await vi.advanceTimersByTimeAsync(LIVE_TAIL_BACKOFF_MS[0] - 1);
    expect(mockedStreamResults).toHaveBeenCalledTimes(afterProgress);
    await vi.advanceTimersByTimeAsync(1);
    expect(mockedStreamResults).toHaveBeenCalledTimes(afterProgress + 1);

    stop();
  });

  it("aborts the open stream on release and stops reconnecting", async () => {
    let signal: AbortSignal | undefined;
    mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
      signal = handlers.signal;
      await new Promise<void>((resolve) => {
        handlers.signal?.addEventListener("abort", () => resolve());
      });
    });

    const stop = startLiveResultsTail();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockedStreamResults).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(false);

    stop();
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(LAST_BACKOFF * 2);
    expect(mockedStreamResults).toHaveBeenCalledTimes(1);
  });

  it("reconnects after a stream error and keeps merging", async () => {
    let calls = 0;
    mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
      calls += 1;
      if (calls === 1) {
        handlers.onError?.(new Error("stream boom"));
        return;
      }
      if (calls === 2) throw new Error("connect boom");
      handlers.onItem?.(makeHit(3, "ERR", 80) as never);
      handlers.onDone?.();
    });

    const stop = startLiveResultsTail();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockedStreamResults).toHaveBeenCalledTimes(1);

    // Error frame with no progress: first backoff step.
    await vi.advanceTimersByTimeAsync(LIVE_TAIL_BACKOFF_MS[0]);
    expect(mockedStreamResults).toHaveBeenCalledTimes(2);

    // A rejected connection must not kill the loop: next backoff step.
    await vi.advanceTimersByTimeAsync(LIVE_TAIL_BACKOFF_MS[1]);
    expect(mockedStreamResults).toHaveBeenCalledTimes(3);
    expect(getChartPatternsState().results.map((hit) => hit.symbol)).toEqual(["ERR"]);

    stop();
  });

  it("an unchanged re-send patches nothing", async () => {
    const page = [makeHit(1, "A", 90), makeHit(2, "B", 80)];
    mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
      handlers.onMeta?.({ total: page.length, summary: SUMMARY, data_through: "2026-09-30" });
      // Fresh object graph every response, like a re-parsed SSE page.
      for (const hit of page) handlers.onItem?.({ ...hit } as never);
      handlers.onDone?.();
    });

    const stop = startLiveResultsTail();
    await vi.advanceTimersByTimeAsync(0);
    const painted = getChartPatternsState().results;
    expect(painted).toHaveLength(2);

    let notifications = 0;
    const off = subscribeToFields(["results"], () => {
      notifications += 1;
    });
    await vi.advanceTimersByTimeAsync(LIVE_TAIL_BACKOFF_MS[0]);
    expect(mockedStreamResults).toHaveBeenCalledTimes(2);
    expect(notifications).toBe(0);
    expect(getChartPatternsState().results).toBe(painted);
    off();
    stop();
  });

  it("pauses while the tab is hidden and resumes immediately", async () => {
    mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
      await new Promise<void>((resolve) => {
        handlers.signal?.addEventListener("abort", () => resolve());
      });
    });

    const stop = startLiveResultsTail();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockedStreamResults).toHaveBeenCalledTimes(1);

    setVisibility("hidden");
    await vi.advanceTimersByTimeAsync(HIDDEN_WAIT_MS * 2);
    expect(mockedStreamResults).toHaveBeenCalledTimes(1);

    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(mockedStreamResults).toHaveBeenCalledTimes(2);

    stop();
  });
});

describe("live results feed cost", () => {
  it("[PERF] one idle minute: poll vs streaming tail", async () => {
    const page = Array.from({ length: 5 }, (_, index) =>
      makeHit(index + 1, `S${index + 1}`, 90 - index),
    );
    mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
      handlers.onMeta?.({ total: page.length, summary: SUMMARY, data_through: "2026-09-30" });
      for (const hit of page) handlers.onItem?.({ ...hit } as never);
      handlers.onDone?.();
    });

    // BEFORE: the removed 3s interval poll, one full load per tick.
    await loadResults({ offset: 0 });
    const pollBase = mockedStreamResults.mock.calls.length;
    let pollPatches = 0;
    const offPoll = subscribeToFields(["results"], () => {
      pollPatches += 1;
    });
    const poll = setInterval(() => void loadResults({ offset: 0 }), 3000);
    await vi.advanceTimersByTimeAsync(60_000);
    clearInterval(poll);
    offPoll();
    const pollRequests = mockedStreamResults.mock.calls.length - pollBase;

    // AFTER: one tail, reconnecting after each closed response.
    resetChartPatternsState();
    mockedStreamResults.mockClear();
    setUniverse("live");
    const stop = startLiveResultsTail();
    await vi.advanceTimersByTimeAsync(0);
    const tailBase = mockedStreamResults.mock.calls.length;
    let tailPatches = 0;
    const offTail = subscribeToFields(["results"], () => {
      tailPatches += 1;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    offTail();
    const tailRequests = mockedStreamResults.mock.calls.length - tailBase;
    stop();

    expect(pollRequests).toBe(20);
    expect(pollPatches).toBe(20);
    // 3s, 5s, 10s, 15s, 15s after the initial page => 5 reconnects, all no-ops.
    expect(tailRequests).toBe(5);
    expect(tailPatches).toBe(0);
  });
});

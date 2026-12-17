// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReplayEvent } from "../../types/replay";

vi.mock("../../api/replay", () => ({
  runReplay: vi.fn(() => () => {}),
  fetchReplaySymbols: vi.fn(async () => []),
  saveReplayConfig: vi.fn(async () => ({})),
}));

import { runReplay } from "../../api/replay";
import * as rs from "../../state/replay";
import { renderSolidHook } from "../../test-utils/solidRenderHook";
import { useReplayState } from "./useReplayState";

const mockedRunReplay = vi.mocked(runReplay);

beforeEach(() => {
  vi.useFakeTimers();
  mockedRunReplay.mockClear();
  rs.reset();
});

afterEach(() => {
  vi.useRealTimers();
  rs.reset();
});

describe("useReplayState", () => {
  it("coalesces streamed events into one 50ms store flush, preserving order", () => {
    const { result, unmount } = renderSolidHook(() => useReplayState());
    result.current.startReplay();

    expect(mockedRunReplay).toHaveBeenCalledTimes(1);
    const onEvent = mockedRunReplay.mock.calls[0][1] as (event: ReplayEvent) => void;

    onEvent({ type: "loaded", symbols: 2, candles: 20 });
    onEvent({
      type: "candles",
      symbol: "TCS",
      candles: [
        { time: "2025-01-15T09:15:00", open: 100, high: 101, low: 99, close: 100.5, volume: 10 },
      ],
    });
    onEvent({
      type: "progress",
      candle: 1,
      total: 20,
      time: "09:15",
      symbol: "TCS",
    });

    // Buffered: nothing applied until the trailing flush.
    expect(rs.getReplayState().totalSymbols).toBe(0);
    expect(rs.getReplayState().candlesBySymbol).toEqual({});
    expect(rs.getReplayState().progress).toBeNull();

    vi.advanceTimersByTime(50);

    const state = rs.getReplayState();
    expect(state.totalSymbols).toBe(2);
    expect(state.totalCandles).toBe(20);
    expect(state.candlesBySymbol.TCS).toHaveLength(1);
    expect(state.selectedSymbol).toBe("TCS");
    expect(state.progress?.candle).toBe(1);
    unmount();
  });

  it("flushes terminal done events synchronously without waiting for the timer", () => {
    const { result, unmount } = renderSolidHook(() => useReplayState());
    result.current.startReplay();
    expect(rs.getReplayState().isRunning).toBe(true);

    const onEvent = mockedRunReplay.mock.calls[0][1] as (event: ReplayEvent) => void;
    onEvent({
      type: "progress",
      candle: 1,
      total: 20,
      time: "09:15",
      symbol: "TCS",
    });
    onEvent({ type: "done" });

    expect(rs.getReplayState().progress?.candle).toBe(1);
    expect(rs.getReplayState().isRunning).toBe(false);
    unmount();
  });
});

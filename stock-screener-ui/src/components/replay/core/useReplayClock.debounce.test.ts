// @vitest-environment happy-dom
/**
 * rAF coalescing for `jump`: a scrub drag fires at pointer rate and every call
 * repaints the chart + re-filters the trade table. The first call stays
 * synchronous (a click is instant); the rest of the burst collapses into one
 * trailing frame carrying the newest position.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, renderHook } from "@solidjs/testing-library";
import { useReplayClock } from "./useReplayClock";

let rafCbs = new Map<number, FrameRequestCallback>();
let rafId = 0;

beforeEach(() => {
  rafCbs = new Map();
  rafId = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = ++rafId;
    rafCbs.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    rafCbs.delete(id);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function frame(ts: number) {
  const cbs = [...rafCbs.values()];
  rafCbs.clear();
  for (const cb of cbs) cb(ts);
}

describe("useReplayClock jump coalescing", () => {
  test("first jump applies synchronously, later jumps in the burst collapse to the newest", () => {
    const onTick = vi.fn();
    const { result } = renderHook(() =>
      useReplayClock({ t0: 0, tEnd: 0, playing: false, speed: 1, onTick }),
    );

    result.jump(100);
    expect(onTick).toHaveBeenCalledTimes(1);
    expect(onTick).toHaveBeenLastCalledWith(100);
    expect(result.clock()).toBe(100);

    result.jump(200);
    result.jump(300);
    // One pending frame, nothing painted synchronously for the rest of the burst.
    expect(rafCbs.size).toBe(1);
    expect(onTick).toHaveBeenCalledTimes(1);
    // Imperative reads already see the newest target.
    expect(result.clockRef.current).toBe(300);

    frame(16);
    expect(onTick).toHaveBeenCalledTimes(2);
    expect(onTick).toHaveBeenLastCalledWith(300);
    expect(result.clock()).toBe(300);
  });

  test("a single jump leaves a no-op frame that paints nothing extra", () => {
    const onTick = vi.fn();
    const { result } = renderHook(() =>
      useReplayClock({ t0: 0, tEnd: 0, playing: false, speed: 1, onTick }),
    );

    result.jump(50);
    expect(onTick).toHaveBeenCalledTimes(1);
    frame(16);
    expect(onTick).toHaveBeenCalledTimes(1);
  });

  test("cleanup cancels the pending trailing frame", () => {
    const onTick = vi.fn();
    const { result, cleanup: dispose } = renderHook(() =>
      useReplayClock({ t0: 0, tEnd: 0, playing: false, speed: 1, onTick }),
    );

    result.jump(10);
    result.jump(20);
    expect(rafCbs.size).toBe(1);
    dispose();
    expect(rafCbs.size).toBe(0);
    expect(onTick).toHaveBeenCalledTimes(1);
    expect(onTick).toHaveBeenLastCalledWith(10);
  });
});

/**
 * Structural perf guard: `patch()` must not fan out to subscribers when a
 * setter writes the value the field already holds. The paper-trading tree
 * subscribes to this store during live ticks; identical writes (a poll's
 * `setLoading(false)` in `finally`, a repeated `setChartLoading(false)`) must
 * not wake every subscriber. Counted callbacks, not wall time.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getPaperTradingState,
  resetPaperTradingState,
  setChartLoading,
  setLoading,
  subscribe,
  triggerPaperTradingRerender,
} from "./paperTrading";

let unsubscribe = () => {};

beforeEach(() => {
  resetPaperTradingState();
});

afterEach(() => {
  unsubscribe();
  unsubscribe = () => {};
  resetPaperTradingState();
});

describe("paperTrading patch notification", () => {
  it("does not notify subscribers for an identical scalar write", () => {
    let calls = 0;
    unsubscribe = subscribe(() => {
      calls += 1;
    });
    // Initial state has isLoading === false.
    for (let i = 0; i < 100; i++) setLoading(false);
    expect(calls).toBe(0);
  });

  it("notifies once per real transition, and keeps state identity stable otherwise", () => {
    let calls = 0;
    unsubscribe = subscribe(() => {
      calls += 1;
    });
    setLoading(true);
    expect(calls).toBe(1);
    const stateAfterChange = getPaperTradingState();
    for (let i = 0; i < 99; i++) setLoading(true);
    expect(calls).toBe(1);
    // A no-op write must not replace the state object either.
    expect(getPaperTradingState()).toBe(stateAfterChange);
    setLoading(false);
    expect(calls).toBe(2);
  });

  it("still notifies on a mixed patch with at least one changed field", () => {
    let calls = 0;
    unsubscribe = subscribe(() => {
      calls += 1;
    });
    setChartLoading(true);
    expect(getPaperTradingState().chartLoading).toBe(true);
    expect(calls).toBe(1);
    // chartLoading is already true; the patch carries only that field.
    setChartLoading(true);
    expect(calls).toBe(1);
  });

  it("keeps the explicit rerender trigger notifying globally", () => {
    let calls = 0;
    unsubscribe = subscribe(() => {
      calls += 1;
    });
    triggerPaperTradingRerender();
    expect(calls).toBe(1);
  });
});

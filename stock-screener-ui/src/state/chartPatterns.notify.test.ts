/**
 * Structural perf guard: `chartPatterns.patch()` must not fan out to
 * subscribers when a setter re-writes the value the field already holds.
 * Consumers are all field-scoped (`subscribeToFields` / `useStoreSnapshot`),
 * so a suppressed notification for an unchanged field cannot change any
 * rendered value. Counted callbacks, not wall time.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getChartPatternsState,
  resetChartPatternsState,
  setTimeframe,
  setUniverse,
  subscribe,
  subscribeToFields,
} from "./chartPatterns";

afterEach(() => {
  resetChartPatternsState();
});

describe("chartPatterns patch notification", () => {
  it("does not notify global subscribers for an identical scalar write", () => {
    const cb = vi.fn();
    const unsub = subscribe(cb);
    try {
      setUniverse(getChartPatternsState().universe);
      expect(cb).not.toHaveBeenCalled();
      // A real change still notifies exactly once.
      setUniverse("nifty50");
      expect(cb).toHaveBeenCalledTimes(1);
    } finally {
      unsub();
    }
  });

  it("does not notify field subscribers for an identical write", () => {
    const onUniverse = vi.fn();
    const off = subscribeToFields(["universe"], onUniverse);
    try {
      setUniverse(getChartPatternsState().universe);
      expect(onUniverse).not.toHaveBeenCalled();
      setUniverse("nifty50");
      expect(onUniverse).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });

  it("keeps the state object identity for a no-op write", () => {
    const before = getChartPatternsState();
    setUniverse(getChartPatternsState().universe);
    expect(getChartPatternsState()).toBe(before);
  });

  it("notifies only the changed fields of a mixed patch", () => {
    setTimeframe("1h");
    const onTimeframe = vi.fn();
    const onSelected = vi.fn();
    const offTimeframe = subscribeToFields(["timeframe"], onTimeframe);
    const offSelected = subscribeToFields(["selectedTimeframes"], onSelected);
    try {
      // Re-applying the same primary timeframe patches both fields, but only
      // `selectedTimeframes` gets a new array: the unchanged scalar stays quiet.
      setTimeframe("1h");
      expect(onSelected).toHaveBeenCalledTimes(1);
      expect(onTimeframe).not.toHaveBeenCalled();
    } finally {
      offTimeframe();
      offSelected();
    }
  });
});

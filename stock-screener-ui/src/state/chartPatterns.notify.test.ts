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
  setSelectedSymbol,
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
    setSelectedSymbol("RELIANCE");
    const onSymbol = vi.fn();
    const onTrade = vi.fn();
    const offSymbol = subscribeToFields(["selectedSymbol"], onSymbol);
    const offTrade = subscribeToFields(["selectedTradeId"], onTrade);
    try {
      // selectedTradeId is already null: only selectedSymbol changed.
      setSelectedSymbol(null);
      expect(onSymbol).toHaveBeenCalledTimes(1);
      expect(onTrade).not.toHaveBeenCalled();
    } finally {
      offSymbol();
      offTrade();
    }
  });
});

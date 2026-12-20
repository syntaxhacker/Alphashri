import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createFlowUpdateGate } from "./moneyFlowMotion";

const WINDOW_MS = 300;

function recorder() {
  const values: string[] = [];
  return { values, apply: (value: string) => values.push(value) };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createFlowUpdateGate", () => {
  test("first update applies immediately, then one trailing update per window", () => {
    const { values, apply } = recorder();
    const gate = createFlowUpdateGate(apply, { windowMs: WINDOW_MS });

    gate.push("A");
    expect(values).toEqual(["A"]);
    vi.advanceTimersByTime(100);
    gate.push("B");
    expect(values).toEqual(["A"]);
    vi.advanceTimersByTime(WINDOW_MS);
    expect(values).toEqual(["A", "B"]);
    gate.dispose();
  });

  test("a superseded update never animates: only the newest target lands", () => {
    const { values, apply } = recorder();
    const gate = createFlowUpdateGate(apply, { windowMs: WINDOW_MS });

    gate.push("A");
    vi.advanceTimersByTime(50);
    gate.push("B");
    vi.advanceTimersByTime(50);
    gate.push("C");
    expect(gate.pending()).toBe("C");
    // Still one shared timer for the burst, not one per superseded target.
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(WINDOW_MS);
    expect(values).toEqual(["A", "C"]);
    expect(gate.pending()).toBeUndefined();
    gate.dispose();
  });

  test("reduced motion applies every value directly and never queues", () => {
    const { values, apply } = recorder();
    const gate = createFlowUpdateGate(apply, {
      windowMs: WINDOW_MS,
      reduced: () => true,
    });

    gate.push("A");
    gate.push("B");
    gate.push("C");
    expect(values).toEqual(["A", "B", "C"]);
    expect(gate.pending()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    gate.dispose();
  });

  test("an immediate push (mode switch) supersedes the queued target", () => {
    const { values, apply } = recorder();
    const gate = createFlowUpdateGate(apply, { windowMs: WINDOW_MS });

    gate.push("A");
    vi.advanceTimersByTime(50);
    gate.push("B");
    gate.push("C", { immediate: true });
    expect(values).toEqual(["A", "C"]);
    expect(gate.pending()).toBeUndefined();
    vi.advanceTimersByTime(WINDOW_MS);
    expect(values).toEqual(["A", "C"]);
    gate.dispose();
  });

  test("dispose drops the pending tween and its timer (unmount cleanup)", () => {
    const { values, apply } = recorder();
    const gate = createFlowUpdateGate(apply, { windowMs: WINDOW_MS });

    gate.push("A");
    vi.advanceTimersByTime(50);
    gate.push("B");
    expect(vi.getTimerCount()).toBe(1);
    gate.dispose();
    vi.advanceTimersByTime(WINDOW_MS * 4);
    expect(values).toEqual(["A"]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

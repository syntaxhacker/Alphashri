// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSignal } from "solid-js";
import { createRetryCountdown } from "./useRetryCountdown";
import { renderSolidHook } from "../test-utils/solidRenderHook";

afterEach(() => {
  vi.useRealTimers();
});

describe("createRetryCountdown", () => {
  it("keeps Retry blocked until the Retry-After wait elapses", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
    const [wait] = createSignal<number | null>(10_000);

    const { result } = renderSolidHook(() => createRetryCountdown(wait));

    expect(result.current.blocked()).toBe(true);
    expect(result.current.label()).toBe("Retry in 10s");

    vi.advanceTimersByTime(4_000);
    expect(result.current.blocked()).toBe(true);
    expect(result.current.remainingSec()).toBe(6);
    expect(result.current.label()).toBe("Retry in 6s");

    vi.advanceTimersByTime(6_000);
    expect(result.current.blocked()).toBe(false);
    expect(result.current.label()).toBe("Retry");
  });

  it("re-arms for a fresh 429 and clears when the error is gone", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
    const [wait, setWait] = createSignal<number | null>(null);

    const { result } = renderSolidHook(() => createRetryCountdown(wait));
    expect(result.current.blocked()).toBe(false);

    setWait(5_000);
    expect(result.current.blocked()).toBe(true);
    expect(result.current.remainingSec()).toBe(5);

    setWait(null);
    expect(result.current.blocked()).toBe(false);
    expect(result.current.remainingMs()).toBe(0);
  });

  it("never extends the block on re-reads of the same value", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
    const [wait] = createSignal<number | null>(8_000);

    const { result } = renderSolidHook(() => createRetryCountdown(wait));
    vi.advanceTimersByTime(3_000);
    expect(result.current.remainingSec()).toBe(5);
    // Reading again (a re-render) must not restart the 8s window.
    expect(result.current.remainingSec()).toBe(5);
  });
});

import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_RESULTS_POLL_MS, useLiveResultsPoll } from "./useLiveResultsPoll";

function mount(isLive: () => boolean, load: () => void) {
  return createRoot((dispose) => {
    useLiveResultsPoll(isLive, load);
    return dispose;
  });
}

describe("useLiveResultsPoll", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
  });

  it("polls while live and stops on dispose", () => {
    const load = vi.fn();
    const dispose = mount(() => true, load);
    vi.advanceTimersByTime(LIVE_RESULTS_POLL_MS * 3);
    expect(load).toHaveBeenCalledTimes(3);
    dispose();
    vi.advanceTimersByTime(LIVE_RESULTS_POLL_MS * 2);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("does not poll outside the live scope", () => {
    const load = vi.fn();
    const dispose = mount(() => false, load);
    vi.advanceTimersByTime(LIVE_RESULTS_POLL_MS * 3);
    expect(load).not.toHaveBeenCalled();
    dispose();
  });

  it("skips hidden tabs but resumes when visible", () => {
    const load = vi.fn();
    const dispose = mount(() => true, load);
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });
    vi.advanceTimersByTime(LIVE_RESULTS_POLL_MS);
    expect(load).not.toHaveBeenCalled();
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    vi.advanceTimersByTime(LIVE_RESULTS_POLL_MS);
    expect(load).toHaveBeenCalledTimes(1);
    dispose();
  });
});

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { PollTimer } from "./timer";

describe("PollTimer", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not arm a paused timer while the tab is hidden, then catches up on visible", async () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const timer = new PollTimer(fn, { pauseWhenHidden: true });

    timer.start(1000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(fn).not.toHaveBeenCalled();

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(fn).toHaveBeenCalledTimes(1); // catch-up tick

    await vi.advanceTimersByTimeAsync(1000);
    expect(fn).toHaveBeenCalledTimes(2);
    timer.stop();
  });

  it("arms normally when the tab is visible", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const fn = vi.fn();
    const timer = new PollTimer(fn, { pauseWhenHidden: true });

    timer.start(1000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fn).toHaveBeenCalledTimes(2);
    timer.stop();
  });

  it("never runs a tick while the enabled accessor is false", async () => {    vi.useFakeTimers();
    const fn = vi.fn();
    let enabled = false;
    const timer = new PollTimer(fn, { isEnabled: () => enabled });

    timer.start(1000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(fn).not.toHaveBeenCalled();

    enabled = true;
    // The consumer re-arms on a flip (usePolling's effect calls start again);
    // the timer itself never re-arms without a start().
    timer.start(1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fn).toHaveBeenCalledTimes(1);
    timer.stop();
  });

  it("swallows async rejections when skipIfRunning is false", async () => {
    vi.useFakeTimers();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const timer = new PollTimer(() => Promise.reject(new Error("boom")), {
        skipIfRunning: false,
      });
      timer.start(1000);
      await vi.advanceTimersByTimeAsync(1000);
      // Let the rejection settle through the microtask queue.
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).not.toHaveBeenCalled();
      timer.stop();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

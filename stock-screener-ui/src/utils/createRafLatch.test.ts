import { afterEach, describe, expect, test, vi } from "vitest";
import { createRoot } from "solid-js";
import { createRafLatch, type RafLatch } from "./createRafLatch";

interface QueuedFrame {
  id: number;
  cb: FrameRequestCallback;
}

/** Replace rAF with a manual queue; the latch must resolve it per schedule. */
function installManualRaf() {
  let frames: QueuedFrame[] = [];
  let nextId = 1;
  const raf = vi.fn((cb: FrameRequestCallback) => {
    const id = nextId++;
    frames.push({ id, cb });
    return id;
  });
  const caf = vi.fn((id: number) => {
    frames = frames.filter((frame) => frame.id !== id);
  });
  vi.stubGlobal("requestAnimationFrame", raf);
  vi.stubGlobal("cancelAnimationFrame", caf);
  const flush = () => {
    const pending = frames;
    frames = [];
    for (const frame of pending) frame.cb(0);
  };
  return { raf, caf, flush, queued: () => frames.length };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("createRafLatch", () => {
  test("coalesces a burst into one run carrying the newest value", () => {
    const raf = installManualRaf();
    const run = vi.fn();
    const latch = createRafLatch<string>((value) => run(value));

    latch.schedule("a");
    latch.schedule("b");
    latch.schedule("c");

    expect(raf.raf).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(latch.pending()).toBe(true);

    raf.flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("c");
    expect(latch.pending()).toBe(false);
  });

  test("cancel drops the pending value and the queued frame", () => {
    const raf = installManualRaf();
    const run = vi.fn();
    const latch = createRafLatch<string>((value) => run(value));

    latch.schedule("a");
    latch.cancel();

    expect(latch.pending()).toBe(false);
    expect(raf.queued()).toBe(0);
    raf.flush();
    expect(run).not.toHaveBeenCalled();
  });

  test("pending tracks the queued frame, not the last value", () => {
    const raf = installManualRaf();
    const run = vi.fn();
    const latch = createRafLatch(run);
    expect(latch.pending()).toBe(false);
    latch.schedule();
    expect(latch.pending()).toBe(true);
    raf.flush();
    expect(latch.pending()).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("a synchronous rAF shim cannot re-wedge the latch", () => {
    // Some shims run the callback before requestAnimationFrame returns. The
    // returned id must not be stored as if the frame were still queued.
    let shimCalls = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      shimCalls += 1;
      cb(0);
      return shimCalls;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const run = vi.fn();
    const latch = createRafLatch<string>((value) => run(value));

    latch.schedule("a");
    expect(run).toHaveBeenLastCalledWith("a");
    expect(latch.pending()).toBe(false);

    // A re-wedged latch would drop this second schedule entirely.
    latch.schedule("b");
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith("b");
    expect(shimCalls).toBe(2);
  });

  test("fallbackSync true runs synchronously when rAF is missing", () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    const runs: number[] = [];
    const latch = createRafLatch<number>((value) => runs.push(value), {
      fallbackSync: true,
    });

    latch.schedule(7);
    expect(runs).toEqual([7]);
    expect(latch.pending()).toBe(false);
  });

  test("fallbackSync false drops the burst when rAF is missing", () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    const run = vi.fn();
    const latch = createRafLatch(run, { fallbackSync: false });

    latch.schedule();
    expect(run).not.toHaveBeenCalled();
    expect(latch.pending()).toBe(false);
  });

  test("defaults to the synchronous fallback", () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    const run = vi.fn();
    const latch = createRafLatch(run);

    latch.schedule();
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("a rAF stub installed after import is the one used", () => {
    // This module was imported at the top of the file, before the stub below.
    const raf = installManualRaf();
    const run = vi.fn();
    const latch = createRafLatch(run);

    latch.schedule();
    expect(raf.raf).toHaveBeenCalledTimes(1);
    raf.flush();
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("a schedule from inside run queues the next frame instead of recursing", () => {
    const raf = installManualRaf();
    const seen: number[] = [];
    const latch: RafLatch<number> = createRafLatch((value) => {
      seen.push(value);
      if (value < 3) latch.schedule(value + 1);
    });

    latch.schedule(1);
    raf.flush();
    expect(seen).toEqual([1]);
    raf.flush();
    expect(seen).toEqual([1, 2]);
    raf.flush();
    expect(seen).toEqual([1, 2, 3]);
  });

  test("owner disposal cancels the pending frame", () => {
    const raf = installManualRaf();
    const runs: string[] = [];
    let latch!: RafLatch<string>;
    const dispose = createRoot((disposeRoot) => {
      latch = createRafLatch((value) => runs.push(value));
      return disposeRoot;
    });

    latch.schedule("a");
    expect(raf.queued()).toBe(1);

    dispose();
    expect(raf.caf).toHaveBeenCalled();
    expect(raf.queued()).toBe(0);

    raf.flush();
    expect(runs).toEqual([]);
  });
});

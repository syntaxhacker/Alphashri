// @vitest-environment happy-dom
/**
 * rAF latch for useVerticalScrollCue: scroll/resize bursts collapse into one
 * layout read per frame, the initial measure stays direct, and unmount cancels
 * a pending frame and detaches the listener.
 */
import { render, cleanup } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { useVerticalScrollCue } from "./useVerticalScrollCue";

function Harness() {
  const cue = useVerticalScrollCue();
  return (
    <div>
      <div ref={cue.setRef} data-testid="scroller" style={{ overflow: "auto" }}>
        <div style={{ height: "400px" }} />
      </div>
      <span data-testid="overflowing">{String(cue.overflowing())}</span>
      <span data-testid="at-end">{String(cue.atEnd())}</span>
    </div>
  );
}

interface Metrics {
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
}

/** Stub the scrollport metrics, counting reads of `scrollHeight`. */
function stubMetrics(el: HTMLElement, metrics: Metrics, reads: { count: number }) {
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    get: () => {
      reads.count += 1;
      return metrics.scrollHeight;
    },
  });
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    get: () => metrics.clientHeight,
  });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => metrics.scrollTop,
    set: (value: number) => {
      metrics.scrollTop = value;
    },
  });
}

function installManualRaf() {
  const pending = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    pending.set(id, cb);
    return id;
  });
  const cafSpy = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
    pending.delete(id);
  });
  return {
    queued: () => pending.size,
    flush: () => {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const cb of callbacks) cb(0);
    },
    cafSpy,
    restore: () => {
      rafSpy.mockRestore();
      cafSpy.mockRestore();
    },
  };
}

afterEach(cleanup);

describe("useVerticalScrollCue rAF latch", () => {
  test("a burst of scroll events produces one layout read in one frame", () => {
    const raf = installManualRaf();
    try {
      const { getByTestId } = render(() => <Harness />);
      const scroller = getByTestId("scroller");
      const reads = { count: 0 };
      const metrics: Metrics = { scrollHeight: 1000, clientHeight: 200, scrollTop: 0 };
      stubMetrics(scroller, metrics, reads);
      // Initial attach measured directly (no frame scheduled).
      expect(raf.queued()).toBe(0);

      for (let i = 0; i < 5; i += 1) scroller.dispatchEvent(new Event("scroll"));
      expect(raf.queued()).toBe(1);
      // Deferred: no read until the frame runs.
      expect(reads.count).toBe(0);
      raf.flush();
      expect(reads.count).toBe(1);
      expect(getByTestId("overflowing")).toHaveTextContent("true");
      expect(getByTestId("at-end")).toHaveTextContent("false");

      // Latest position wins for the next coalesced read.
      metrics.scrollTop = 800;
      for (let i = 0; i < 3; i += 1) scroller.dispatchEvent(new Event("scroll"));
      expect(raf.queued()).toBe(1);
      raf.flush();
      expect(reads.count).toBe(2);
      expect(getByTestId("at-end")).toHaveTextContent("true");
    } finally {
      raf.restore();
    }
  });

  test("resize observer entries share the same pending frame as scroll", () => {
    const callbacks: ResizeObserverCallback[] = [];
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const raf = installManualRaf();
    try {
      const { getByTestId } = render(() => <Harness />);
      const scroller = getByTestId("scroller");
      const reads = { count: 0 };
      stubMetrics(scroller, { scrollHeight: 1000, clientHeight: 200, scrollTop: 0 }, reads);

      scroller.dispatchEvent(new Event("scroll"));
      for (const cb of callbacks) {
        cb([], {} as ResizeObserver);
        cb([], {} as ResizeObserver);
      }
      expect(raf.queued()).toBe(1);
      raf.flush();
      expect(reads.count).toBe(1);
    } finally {
      raf.restore();
      vi.unstubAllGlobals();
    }
  });

  test("unmount cancels a pending frame and detaches the scroll listener", () => {
    const raf = installManualRaf();
    try {
      const { getByTestId, unmount } = render(() => <Harness />);
      const scroller = getByTestId("scroller");
      const reads = { count: 0 };
      stubMetrics(scroller, { scrollHeight: 1000, clientHeight: 200, scrollTop: 0 }, reads);

      scroller.dispatchEvent(new Event("scroll"));
      expect(raf.queued()).toBe(1);
      unmount();
      expect(raf.cafSpy).toHaveBeenCalled();
      expect(raf.queued()).toBe(0);

      // Listener is gone: a late scroll neither schedules nor reads.
      scroller.dispatchEvent(new Event("scroll"));
      expect(raf.queued()).toBe(0);
      expect(reads.count).toBe(0);
    } finally {
      raf.restore();
    }
  });
});

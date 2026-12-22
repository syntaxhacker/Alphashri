// @vitest-environment happy-dom
/**
 * rAF coalescing for OverlayCanvas: pan/zoom range changes and resizes arrive in
 * bursts and every redraw reallocates the canvas + measures the parent. One
 * pending frame per burst, and a pending frame is cancelled on unmount.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import OverlayCanvas from "./OverlayCanvas";

interface QueuedFrame {
  id: number;
  cb: FrameRequestCallback;
}

function installManualRaf() {
  let frames: QueuedFrame[] = [];
  let nextId = 1;
  const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    frames.push({ id, cb });
    return id;
  });
  const cafSpy = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
    frames = frames.filter((frame) => frame.id !== id);
  });
  const flush = () => {
    const pending = frames;
    frames = [];
    for (const frame of pending) frame.cb(0);
  };
  const restore = () => {
    rafSpy.mockRestore();
    cafSpy.mockRestore();
  };
  return { queued: () => frames.length, flush, restore, cafSpy };
}

function fakeChartApi() {
  const rangeHandlers = new Set<() => void>();
  return {
    rangeHandlers,
    api: {
      getChart: () => ({
        timeScale: () => ({
          subscribeVisibleLogicalRangeChange: (handler: () => void) => rangeHandlers.add(handler),
          unsubscribeVisibleLogicalRangeChange: (handler: () => void) => rangeHandlers.delete(handler),
          timeToCoordinate: () => 0,
        }),
      }),
      getSeries: () => ({ priceToCoordinate: () => 0 }),
    },
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("OverlayCanvas redraw coalescing", () => {
  it("a burst of range changes redraws once, in the next frame", () => {
    class NoopResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = NoopResizeObserver as never;
    try {
      const getContext = vi
        .spyOn(HTMLCanvasElement.prototype, "getContext")
        .mockReturnValue(null);
      const { api, rangeHandlers } = fakeChartApi();
      const raf = installManualRaf();
      try {
        render(() => (
          <OverlayCanvas chartApi={{ current: api }} height={200} draw={() => {}} />
        ));
        // Mount schedules one frame; drop it so the burst starts clean.
        raf.flush();
        const drawsAfterMount = getContext.mock.calls.length;

        const handler = [...rangeHandlers][0]!;
        handler();
        handler();
        handler();
        expect(raf.queued()).toBe(1);

        raf.flush();
        expect(getContext.mock.calls.length).toBe(drawsAfterMount + 1);
      } finally {
        raf.restore();
      }
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it("unmount cancels a pending redraw frame", () => {
    class NoopResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = NoopResizeObserver as never;
    try {
      const { api, rangeHandlers } = fakeChartApi();
      const raf = installManualRaf();
      try {
        const { unmount } = render(() => (
          <OverlayCanvas chartApi={{ current: api }} height={200} draw={() => {}} />
        ));
        raf.flush();
        const handler = [...rangeHandlers][0]!;
        handler();
        expect(raf.queued()).toBe(1);
        unmount();
        expect(raf.cafSpy).toHaveBeenCalled();
        expect(raf.queued()).toBe(0);
      } finally {
        raf.restore();
      }
    } finally {
      globalThis.ResizeObserver = original;
    }
  });
});

// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { sampleOrderFlowPayload } from "@/test-utils/orderflowFixtures";
import { FootprintCanvas } from "./FootprintCanvas";

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

interface CanvasCalls {
  names: string[];
}

/** Minimal 2D context that records method calls (drawFootprint only uses methods + style sets). */
function stubCanvasContext(): CanvasCalls {
  const calls: CanvasCalls = { names: [] };
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get(_target, prop) {
      if (prop === "measureText") return () => ({ width: 24 });
      if (typeof prop !== "string") return undefined;
      return (..._args: unknown[]) => {
        calls.names.push(prop);
      };
    },
    set() {
      return true;
    },
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    ctx as unknown as CanvasRenderingContext2D,
  );
  return calls;
}

const drawCount = (calls: CanvasCalls): number =>
  calls.names.filter((name) => name === "clearRect").length;

let resizeCallbacks: Array<(entries: Array<{ contentRect: { width: number; height: number } }>) => void>;

beforeEach(() => {
  resizeCallbacks = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: (entries: Array<{ contentRect: { width: number; height: number } }>) => void) {
        resizeCallbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("FootprintCanvas — frame-coalesced redraw work", () => {
  test("a wheel-zoom burst rebuilds and repaints once in the next frame", async () => {
    const calls = stubCanvasContext();
    render(() => <FootprintCanvas payload={sampleOrderFlowPayload()} />);
    const host = screen.getByTestId("orderflow-footprint-canvas");

    resizeCallbacks[0]!([{ contentRect: { width: 800, height: 600 } }]);
    expect(drawCount(calls)).toBeGreaterThan(0);
    calls.names.length = 0;

    for (let i = 0; i < 5; i += 1) {
      fireEvent.wheel(host, { clientX: 300, clientY: 200, deltaY: -100 });
    }
    // Wheel events only accumulate; the expensive rebuild/paint waits a frame.
    expect(drawCount(calls)).toBe(0);
    await nextFrame();
    expect(drawCount(calls)).toBe(1);
    await nextFrame();
    expect(drawCount(calls)).toBe(1);
  });

  test("identical resize notifications do not repaint the canvas", async () => {
    const calls = stubCanvasContext();
    render(() => <FootprintCanvas payload={sampleOrderFlowPayload()} />);

    resizeCallbacks[0]!([{ contentRect: { width: 800, height: 600 } }]);
    expect(drawCount(calls)).toBe(1);

    calls.names.length = 0;
    resizeCallbacks[0]!([{ contentRect: { width: 800, height: 600 } }]);
    expect(drawCount(calls)).toBe(0);

    resizeCallbacks[0]!([{ contentRect: { width: 900, height: 600 } }]);
    expect(drawCount(calls)).toBe(1);
  });

  test("unmount cancels a queued wheel frame", async () => {
    const calls = stubCanvasContext();
    const { unmount } = render(() => <FootprintCanvas payload={sampleOrderFlowPayload()} />);
    const host = screen.getByTestId("orderflow-footprint-canvas");
    resizeCallbacks[0]!([{ contentRect: { width: 800, height: 600 } }]);
    calls.names.length = 0;

    fireEvent.wheel(host, { clientX: 300, clientY: 200, deltaY: -100 });
    unmount();
    await nextFrame();
    expect(drawCount(calls)).toBe(0);
  });
});

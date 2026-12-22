// @vitest-environment happy-dom
/**
 * rAF coalescing for ScreenerSymbolPicker's virtualized list: a scroll burst
 * used to read the viewport (forced layout) and re-slice the window per event.
 * One frame per coalescing consumer per burst, latest position wins, pending
 * frames cancelled on unmount.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { ScreenerSymbolPicker } from "./ScreenerSymbolPicker";

const mockFetchWithAuth = vi.fn();

vi.mock("../../state/auth", () => ({
  fetchWithAuth: (...args: any[]) => mockFetchWithAuth(...args),
}));

/** 40 rows so a scrolled window is observably different from the first one. */
const MANY_STOCKS = {
  approaching: Array.from({ length: 40 }, (_, i) => ({
    symbol: `S${String(i).padStart(2, "0")}`,
    upstox_price: 100 + i,
    to_52w_high: -1,
    score: 50,
    touched_52w: false,
  })),
  touched: [],
};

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

async function mountLoadedPicker() {
  mockFetchWithAuth.mockResolvedValueOnce(
    new Response(JSON.stringify(MANY_STOCKS), { status: 200 }),
  );
  const view = render(() => (
    <UIProvider>
      <ScreenerSymbolPicker symbols={[]} onAddSymbols={vi.fn()} />
    </UIProvider>
  ));
  await fireEvent.click(screen.getByTestId("screener-picker-btn"));
  await fireEvent.click(screen.getByTestId("screener-load-btn"));
  const list = await screen.findByTestId("screener-stock-list");
  return { ...view, list };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ScreenerSymbolPicker scroll coalescing", () => {
  it("a burst of scroll events queues one frame and applies the latest position", async () => {
    const { list } = await mountLoadedPicker();
    Object.defineProperty(list, "clientHeight", { configurable: true, get: () => 60 });
    Object.defineProperty(list, "scrollTop", { configurable: true, writable: true, value: 0 });

    // First window starts at the top.
    expect(screen.getByTestId("stock-check-S00")).toBeInTheDocument();

    const raf = installManualRaf();
    try {
      fireEvent.scroll(list);
      const queued = raf.queued();
      expect(queued).toBeGreaterThan(0);
      fireEvent.scroll(list);
      fireEvent.scroll(list);
      // No extra frame per event.
      expect(raf.queued()).toBe(queued);

      // The latest position wins: 1200px into a 60px viewport lands on the tail.
      list.scrollTop = 1200;
      raf.flush();
      await waitFor(() => expect(screen.queryByTestId("stock-check-S00")).toBeNull());
      expect(screen.getByTestId("stock-check-S34")).toBeInTheDocument();
    } finally {
      raf.restore();
    }
  });

  it("unmount cancels the pending frames", async () => {
    const { list, unmount } = await mountLoadedPicker();
    const raf = installManualRaf();
    try {
      fireEvent.scroll(list);
      expect(raf.queued()).toBeGreaterThan(0);
      unmount();
      expect(raf.cafSpy).toHaveBeenCalled();
      expect(raf.queued()).toBe(0);
    } finally {
      raf.restore();
    }
  });
});

// @vitest-environment happy-dom
/**
 * rAF coalescing for Range52View's high-frequency layout reads: window resize
 * and list scroll each force a synchronous scrollHeight/clientHeight read, so
 * bursts of events must collapse into one read per animation frame, and a
 * pending frame must be cancelled on unmount.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import type { MarketRow } from "@/types/marketScreener";
import { Range52View } from "./Range52View";

vi.mock("@/api/levels", () => ({
  fetchWeek52Bulk: vi.fn(async () => ({ as_of: null, source_hash: null, rows: {} })),
}));

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: () => ({
      setOption: () => {},
      on: () => {},
      resize: () => {},
      dispose: () => {},
    }),
  }),
}));

function row(symbol: string): MarketRow {
  return {
    symbol,
    name: `${symbol} Full Name`,
    sector: "Technology",
    exchange: "NSE",
    close: 100,
    change: 1,
    relativeVolume: 1,
    marketCapCr: 1000,
    capTier: "mid",
    rsi: 50,
    adx: 20,
    sma20: null,
    sma50: null,
    sma200: null,
    perfW: null,
    perf1m: null,
    high52w: 120,
    low52w: 80,
    pos52w: 50,
    peRatio: null,
    pbRatio: null,
    dividendYield: null,
    roe: null,
    psRatio: null,
    fcfYield: null,
    revenue: null,
    netIncome: null,
    debtToEquity: null,
    currentRatio: null,
    grossMargin: null,
    operatingMargin: null,
    revYoy: null,
    epsYoy: null,
    volume: 1000,
    avgVolume: 1000,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: null,
    to52wHighPct: null,
    from52wLowPct: null,
    rangeVsAtr: null,
    fno: false,
    etf: false,
  };
}

// Four rows: the scroll cue needs more than three entries behind the list.
const ROWS: MarketRow[] = [row("AAA"), row("BBB"), row("CCC"), row("DDD")];

function setListMetrics(el: HTMLElement, scrollHeight: number, clientHeight: number, scrollTop = 0) {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
  Object.defineProperty(el, "scrollTop", { configurable: true, writable: true, value: scrollTop });
}

interface QueuedFrame {
  id: number;
  cb: FrameRequestCallback;
}

/**
 * Replace rAF with a manual queue AFTER mount, so only the handlers under test
 * feed it. Restored on teardown; any frame left queued is dropped.
 */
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
  return {
    queued: () => frames.length,
    flush,
    restore,
    cafSpy,
  };
}

async function renderView() {
  renderWithProviders(() => <Range52View rows={ROWS} />);
  await screen.findByTestId("range52-view");
  return screen.getByTestId("range52-list");
}

afterEach(cleanup);

describe("Range52View rAF coalescing", () => {
  test("a burst of window resize events measures the list once, in the next frame", async () => {
    const list = await renderView();
    const raf = installManualRaf();
    try {
      setListMetrics(list, 1000, 200);
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("resize"));
      expect(raf.queued()).toBe(1);
      // Deferred: no layout read (and no cue) until the frame runs.
      expect(screen.queryByTestId("range52-scroll-cue")).not.toBeInTheDocument();
      raf.flush();
      await waitFor(() =>
        expect(screen.getByTestId("range52-scroll-cue")).toBeInTheDocument(),
      );
    } finally {
      raf.restore();
    }
  });

  test("a burst of list scroll events coalesces into one frame, then tracks the last position", async () => {
    const list = await renderView();
    const raf = installManualRaf();
    try {
      setListMetrics(list, 1000, 200, 0);
      fireEvent.scroll(list);
      fireEvent.scroll(list);
      fireEvent.scroll(list);
      expect(raf.queued()).toBe(1);
      expect(screen.queryByTestId("range52-scroll-cue")).not.toBeInTheDocument();
      raf.flush();
      await waitFor(() =>
        expect(screen.getByTestId("range52-scroll-cue")).toBeInTheDocument(),
      );

      // Scrolled to the end: the coalesced read uses the latest position.
      setListMetrics(list, 1000, 200, 796);
      fireEvent.scroll(list);
      expect(raf.queued()).toBe(1);
      raf.flush();
      await waitFor(() =>
        expect(screen.queryByTestId("range52-scroll-cue")).not.toBeInTheDocument(),
      );
    } finally {
      raf.restore();
    }
  });

  test("unmount cancels a pending measure frame", async () => {
    const { unmount } = renderWithProviders(() => <Range52View rows={ROWS} />);
    await screen.findByTestId("range52-view");
    const list = screen.getByTestId("range52-list");
    // Install after mount: only the resize handler feeds the manual queue.
    const raf = installManualRaf();
    try {
      setListMetrics(list, 1000, 200);
      window.dispatchEvent(new Event("resize"));
      expect(raf.queued()).toBe(1);
      unmount();
      expect(raf.cafSpy).toHaveBeenCalled();
      expect(raf.queued()).toBe(0);
    } finally {
      raf.restore();
    }
  });
});

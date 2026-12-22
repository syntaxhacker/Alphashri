// @vitest-environment happy-dom
/**
 * TradeChart resize coalescing: window resize is a high-frequency stream and
 * every tick would run echarts' full resize pass, so a burst must collapse into
 * one resize per animation frame, with a pending frame cancelled on unmount.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { setupBrowserMocks } from "../../test-utils/setupBrowser";

const mockSetOption = vi.fn();
const mockDispatchAction = vi.fn();
const mockDispose = vi.fn();
const mockResize = vi.fn();
const mockChartInstance = {
  setOption: mockSetOption,
  dispatchAction: mockDispatchAction,
  dispose: mockDispose,
  resize: mockResize,
  on: vi.fn(),
};

vi.mock("../../utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({ init: vi.fn(() => mockChartInstance) })),
}));

vi.mock("../../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../../state/auth";
import { clearPreviewCache } from "../../api/chartPreview";
import { TradeChart } from "./TradeChart";

const mockedFetch = vi.mocked(fetchWithAuth);

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

const baseProps = {
  symbol: "TATASTEEL",
  date: "2025-10-24",
  entryPrice: 103,
  exitPrice: 107,
  entryTime: "2025-10-24T10:00",
  exitTime: "2025-10-24T10:30",
  height: 280,
};

const CANDLES = [
  { time: "2025-10-24T10:00", date: "2025-10-24", time_str: "10:00", open: 103, high: 106, low: 102, close: 105, volume: 1000 },
  { time: "2025-10-24T10:30", date: "2025-10-24", time_str: "10:30", open: 105, high: 108, low: 104, close: 107, volume: 1200 },
];

interface QueuedFrame {
  id: number;
  cb: FrameRequestCallback;
}

/** Replace rAF with a manual queue AFTER the chart mounts, so only resize feeds it. */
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

async function renderReadyChart() {
  const view = render(() => (
    <UIProvider>
      <TradeChart {...baseProps} />
    </UIProvider>
  ));
  await waitFor(() => expect(mockSetOption).toHaveBeenCalled());
  return view;
}

beforeEach(() => {
  setupBrowserMocks();
  vi.clearAllMocks();
  clearPreviewCache();
  mockedFetch.mockResolvedValue(jsonResponse({ symbol: "TATASTEEL", candles: CANDLES }));
});

afterEach(() => {
  cleanup();
  clearPreviewCache();
});

describe("TradeChart resize coalescing", () => {
  it("a burst of window resize events resizes the chart once, in the next frame", async () => {
    await renderReadyChart();
    const raf = installManualRaf();
    try {
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("resize"));

      expect(raf.queued()).toBe(1);
      // Deferred: echarts pays nothing until the frame runs.
      expect(mockResize).not.toHaveBeenCalled();

      raf.flush();
      expect(mockResize).toHaveBeenCalledTimes(1);
    } finally {
      raf.restore();
    }
  });

  it("unmount cancels a pending resize frame", async () => {
    const { unmount } = await renderReadyChart();
    const raf = installManualRaf();
    try {
      window.dispatchEvent(new Event("resize"));
      expect(raf.queued()).toBe(1);

      unmount();
      expect(raf.cafSpy).toHaveBeenCalled();
      expect(raf.queued()).toBe(0);
      expect(mockResize).not.toHaveBeenCalled();
    } finally {
      raf.restore();
    }
  });
});

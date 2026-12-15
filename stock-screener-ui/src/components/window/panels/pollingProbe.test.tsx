// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal, type Accessor } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/ui";
import type { DockPanelContext } from "../../dock/types";
import type { CanvasSize } from "../layout";
import type { WindowState } from "../types";
import { WindowManager } from "../WindowManager";
import { MARKET_HEATMAP_PANEL } from "./marketHeatmap";
import {
  MARKET_LIVE_POLL_MS,
  MARKET_SAFETY_POLL_WHEN_HEALTHY_MS,
} from "../../market/useMarketSnapshotSolid";

const ctl = vi.hoisted(() => ({
  snapshotFetches: 0,
  dockOpen: vi.fn(),
}));

const streamCtl = vi.hoisted(() => ({
  fetchWithAuth: vi.fn(),
  channels: [] as Array<{
    stream: ReadableStream<Uint8Array>;
    enqueue: (text: string) => void;
    close: () => void;
  }>,
}));

vi.mock("@/state/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/auth")>();
  return {
    ...actual,
    fetchWithAuth: (...args: unknown[]) => streamCtl.fetchWithAuth(...args),
  };
});

function controllableStream() {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    stream,
    enqueue: (text: string) => controller?.enqueue(new TextEncoder().encode(text)),
    close: () => controller?.close(),
  };
}

vi.mock("@/api/marketScreener", () => ({
  fetchMarketSnapshot: vi.fn(async () => {
    ctl.snapshotFetches += 1;
    return {
      asOf: "2026-11-19T10:00:00Z",
      universe: "all_equity",
      total: 0,
      updateMode: "delayed_streaming_600",
      rows: [],
      stale: false,
      ageSec: 1,
      cached: false,
    };
  }),
  readCachedMarketSnapshot: () => null,
  writeCachedMarketSnapshot: () => {},
}));

vi.mock("@/state/holidays", () => ({
  isMarketOpenNow: () => true,
  isMarketClosedToday: () => false,
  getHolidayList: () => [],
}));

vi.mock("../../market/MarketMapView", () => ({
  MarketMapView: () => <div data-testid="market-map-view" />,
}));

vi.mock("../../common/symbolDockContext", () => ({
  useSymbolDock: () => ({ open: ctl.dockOpen, preview: vi.fn(), endPreview: vi.fn() }),
}));

const CANVAS: CanvasSize = { w: 1280, h: 800 };
const CONTEXT: Accessor<DockPanelContext> = () => ({ symbol: "NIFTY" });
const spec = MARKET_HEATMAP_PANEL;

const win = (i: number): WindowState => ({
  id: `m${i}`,
  type: "market.heatmap",
  title: `HEATMAP ${i}`,
  x: 40 + i * 40,
  y: 40,
  w: 400,
  h: 260,
  z: i + 1,
});

function Desk() {
  const [layout, setLayout] = createSignal<{ windows: WindowState[] }>({
    windows: [win(0), win(1)],
  });
  return (
    <WindowManager
      layout={layout()}
      context={CONTEXT}
      onLayoutChange={(next) => setLayout({ windows: next.windows })}
      canvas={CANVAS}
      specs={[spec]}
    />
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

beforeEach(() => {
  ctl.snapshotFetches = 0;
  ctl.dockOpen.mockClear();
  streamCtl.channels = [];
  // Default: stream never answers (dead stream → plain MARKET_LIVE_POLL_MS poll).
  streamCtl.fetchWithAuth.mockReset();
  streamCtl.fetchWithAuth.mockImplementation(() => new Promise(() => {}));
});

describe("PERF PROBE — real panel fetch counts", () => {
  it("(5) two market heatmaps: actual snapshot request count on mount", async () => {
    vi.useFakeTimers();
    render(() => (
      <UIProvider>
        <Desk />
      </UIProvider>
    ));
    await vi.advanceTimersByTimeAsync(20);

    console.log("[PERF market-fetch]", JSON.stringify({
      windows: 2,
      requestsOnMount: ctl.snapshotFetches,
    }));

    expect(screen.getAllByTestId("market-heatmap-empty")).toHaveLength(2);
    // Baseline measurement; not an assertion of desired behaviour — logged above.
    expect(ctl.snapshotFetches).toBeGreaterThanOrEqual(1);
  });

  it("(4) minimizing one of two heatmaps: fetch count while minimized", async () => {
    vi.useFakeTimers();
    render(() => (
      <UIProvider>
        <Desk />
      </UIProvider>
    ));
    await vi.advanceTimersByTimeAsync(20);
    const afterMount = ctl.snapshotFetches;

    fireEvent.click(screen.getByTestId("window-minimize-m0"));
    await vi.advanceTimersByTimeAsync(11_000);
    const afterMinimize = ctl.snapshotFetches;
    await vi.advanceTimersByTimeAsync(11_000);
    const afterMore = ctl.snapshotFetches;

    console.log("[PERF minimize-fetch]", JSON.stringify({
      afterMount,
      afterMinimize,
      afterMore,
      requestsFromMinimizedOver22s: afterMore - afterMount,
    }));

    expect(screen.queryByTestId("window-body-m0")).not.toBeInTheDocument();
    expect(screen.getByTestId("window-body-m1")).toBeInTheDocument();
    // Steady state: the one visible panel polls at MARKET_LIVE_POLL_MS, so an
    // 11s window holds floor..ceil(11s / cadence) ticks of a single cadence
    // stream. Minimizing m0 must not add a second stream (which would double it).
    const ticksInWindow = 11_000 / MARKET_LIVE_POLL_MS;
    expect(afterMore - afterMinimize).toBeGreaterThanOrEqual(Math.floor(ticksInWindow));
    expect(afterMore - afterMinimize).toBeLessThanOrEqual(Math.ceil(ticksInWindow));
  });

  it("(6) healthy SSE stream: snapshot requests stay at the 60s safety cadence", async () => {
    vi.useFakeTimers();
    streamCtl.fetchWithAuth.mockImplementation(async () => {
      const channel = controllableStream();
      streamCtl.channels.push(channel);
      return { ok: true, status: 200, body: channel.stream } as unknown as Response;
    });
    render(() => (
      <UIProvider>
        <Desk />
      </UIProvider>
    ));
    await vi.advanceTimersByTimeAsync(20);
    const afterMount = ctl.snapshotFetches;

    // Stream connects and seeds health; the push then owns freshness.
    streamCtl.channels[0]?.enqueue(
      'event: connected\ndata: {"universe":"all_equity","version":"v1","as_of":"v1","heartbeat_sec":15}\n\n',
    );
    await vi.advanceTimersByTimeAsync(20);

    // Keep the stream genuinely healthy for the whole window: the server
    // heartbeats every 15s and the hub watchdog (35s) demotes a silent
    // stream to the live poll by design — a lone `connected` frame went
    // silent at 35s previously, so the 2-3 extra fetches were the watchdog
    // fallback + jittered reconnect, not a double safety fetch.
    for (let elapsed = 0; elapsed < 60_000; elapsed += 15_000) {
      await vi.advanceTimersByTimeAsync(15_000);
      streamCtl.channels[0]?.enqueue('event: heartbeat\ndata: {}\n\n');
    }
    console.log("[PERF healthy-stream-fetch]", JSON.stringify({
      afterMount,
      after60s: ctl.snapshotFetches,
      requestsIn60s: ctl.snapshotFetches - afterMount,
    }));
    // 60s of healthy stream: at most one safety tick (60s / safety cadence)
    // after the mount fetch measured above — a dead stream would have polled
    // every MARKET_LIVE_POLL_MS (~30x) in the same window.
    expect(ctl.snapshotFetches - afterMount).toBeLessThanOrEqual(
      60_000 / MARKET_SAFETY_POLL_WHEN_HEALTHY_MS,
    );
  });
});

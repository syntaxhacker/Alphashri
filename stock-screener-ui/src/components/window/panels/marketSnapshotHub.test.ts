// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createEffect, createRoot } from "solid-js";
import type { MarketSnapshot } from "@/types/marketScreener";
import { MARKET_LIVE_POLL_MS } from "../../market/useMarketSnapshotSolid";
import {
  acquireMarketSnapshot,
  releaseMarketSnapshot,
  __resetMarketSnapshotHub,
} from "./marketSnapshotHub";
import * as hubModule from "./marketSnapshotHub";

const api = vi.hoisted(() => ({
  fetchMarketSnapshot: vi.fn(),
  readCachedMarketSnapshot: vi.fn(),
  writeCachedMarketSnapshot: vi.fn(),
}));
const streamApi = vi.hoisted(() => ({ fetchWithAuth: vi.fn() }));
const clock = vi.hoisted(() => ({
  isMarketOpenNow: vi.fn(() => true),
  isUsMarketOpen: vi.fn(() => true),
}));
const sseLeader = vi.hoisted(() => {
  type LeaderState = { isLeader: boolean; visible: boolean };
  let state: LeaderState = { isLeader: true, visible: true };
  const listeners = new Set<(next: LeaderState) => void>();
  return {
    getState: (): LeaderState => ({ ...state }),
    subscribe: (listener: (next: LeaderState) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: vi.fn(() => () => {}),
    setState: (partial: Partial<LeaderState>) => {
      const next = { ...state, ...partial };
      if (next.isLeader === state.isLeader && next.visible === state.visible) return;
      state = next;
      for (const listener of Array.from(listeners)) listener({ ...state });
    },
    reset: () => {
      state = { isLeader: true, visible: true };
      listeners.clear();
    },
  };
});

vi.mock("@/api/marketScreener", async (importOriginal) => {
  // Spread the real module so pure helpers (mergeSnapshotDelta, mapMarketRow)
  // flow through unmocked; only the IO is stubbed.
  const actual = await importOriginal<typeof import("@/api/marketScreener")>();
  return {
    ...actual,
    fetchMarketSnapshot: api.fetchMarketSnapshot,
    readCachedMarketSnapshot: api.readCachedMarketSnapshot,
    writeCachedMarketSnapshot: api.writeCachedMarketSnapshot,
  };
});
vi.mock("@/state/auth", () => ({
  fetchWithAuth: (...args: unknown[]) => streamApi.fetchWithAuth(...args),
}));
vi.mock("@/state/holidays", () => ({ isMarketOpenNow: clock.isMarketOpenNow }));
vi.mock("@/utils/marketClock", () => ({ isUsMarketOpen: clock.isUsMarketOpen }));
vi.mock("@/state/sseLeader", () => ({
  getSseLeaderState: () => sseLeader.getState(),
  subscribeSseLeader: (listener: (next: { isLeader: boolean; visible: boolean }) => void) =>
    sseLeader.subscribe(listener),
  startSseLeaderElection: () => sseLeader.start(),
  __resetSseLeaderForTests: () => sseLeader.reset(),
}));

const V1 = "2026-11-17T10:00:00Z";
const V2 = "2026-11-17T10:00:05Z";
const V3 = "2026-11-17T10:00:10Z";

interface ControllableStream {
  stream: ReadableStream<Uint8Array>;
  enqueue: (text: string) => void;
  close: () => void;
}

function controllableStream(): ControllableStream {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    stream,
    enqueue: (text) => controller?.enqueue(new TextEncoder().encode(text)),
    close: () => controller?.close(),
  };
}

const frame = (event: string, payload: Record<string, unknown>) =>
  `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
const connected = (version: string) =>
  frame("connected", { universe: "all_equity", version, as_of: version, heartbeat_sec: 15 });
const snapshotFrame = (version: string) =>
  frame("snapshot", { universe: "all_equity", version, as_of: version });

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
  }
}

let channels: ControllableStream[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  channels = [];
  vi.clearAllMocks();
  sseLeader.reset();
  api.readCachedMarketSnapshot.mockReturnValue(null);
  api.fetchMarketSnapshot.mockResolvedValue({
    asOf: V1,
    universe: "all_equity",
    total: 0,
    updateMode: "streaming",
    rows: [],
  } satisfies MarketSnapshot);
  clock.isMarketOpenNow.mockReturnValue(true);
  clock.isUsMarketOpen.mockReturnValue(true);
  streamApi.fetchWithAuth.mockImplementation(async () => {
    const channel = controllableStream();
    channels.push(channel);
    return { ok: true, status: 200, body: channel.stream } as unknown as Response;
  });
});

afterEach(() => {
  __resetMarketSnapshotHub();
  sseLeader.reset();
  Reflect.deleteProperty(document, "hidden");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("marketSnapshotHub — SSE version notify", () => {
  test("snapshot frame for a new version triggers exactly one conditional fetch; duplicates fetch nothing", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1); // mount fetch
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);
    const [url, init] = streamApi.fetchWithAuth.mock.calls[0] as [
      string,
      { headers: Record<string, string>; signal: AbortSignal },
    ];
    expect(url).toContain("/api/market/snapshot/stream?universe=all_equity");
    expect(init.headers.Accept).toBe("text/event-stream");

    // The connected seed and a heartbeat never fetch.
    channels[0].enqueue(connected(V1));
    channels[0].enqueue(frame("heartbeat", {}));
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    // The seeded version is already seen.
    channels[0].enqueue(snapshotFrame(V1));
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    // A new version triggers one unforced (conditional/ETag) fetch.
    channels[0].enqueue(snapshotFrame(V2));
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
    expect(api.fetchMarketSnapshot.mock.calls[1][0]).toMatchObject({
      universe: "all_equity",
      force: false,
    });

    // Duplicate version and a malformed frame fetch nothing.
    channels[0].enqueue(snapshotFrame(V2));
    channels[0].enqueue("event: snapshot\ndata: {not json\n\n");
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
    expect(debug).not.toHaveBeenCalled();
    releaseMarketSnapshot(entry);
  });

  test("resync refetches once, reconnects, and the new connected frame reseeds the version", async () => {
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    channels[0].enqueue(connected(V1));
    channels[0].enqueue(snapshotFrame(V2));
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);

    channels[0].enqueue(frame("resync", { reason: "max_lifetime" }));
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(3); // resync refetch
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(2); // reconnected
    expect(channels).toHaveLength(2);

    // Reseeded version is a duplicate; the next newer version fetches again.
    channels[1].enqueue(connected(V2));
    channels[1].enqueue(snapshotFrame(V2));
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(3);
    channels[1].enqueue(snapshotFrame(V3));
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(4);
    releaseMarketSnapshot(entry);
  });

  test("stream 404 (gate off) falls back to the 5s poll, logged once, with no reconnect hammering", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    streamApi.fetchWithAuth.mockReset();
    streamApi.fetchWithAuth.mockResolvedValue({
      ok: false,
      status: 404,
      body: null,
    } as unknown as Response);
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(debug).toHaveBeenCalledTimes(1);
    expect(String(debug.mock.calls[0][0])).toContain("HTTP 404");

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(3);
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(debug).toHaveBeenCalledTimes(1);
    releaseMarketSnapshot(entry);
  });

  test("stream network error falls back to the 5s poll without reconnecting", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    streamApi.fetchWithAuth.mockReset();
    streamApi.fetchWithAuth.mockRejectedValue(new Error("network down"));
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(debug).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);
    releaseMarketSnapshot(entry);
  });

  test("streamOnly acquire owns the stream without fetching; a later data acquire wakes the shared entry", async () => {
    const streamState = (
      hubModule as unknown as {
        marketSnapshotStreamState?: (
          universe: string,
        ) => { healthy: () => boolean; version: () => string | null };
      }
    ).marketSnapshotStreamState;
    const streamOnly = acquireMarketSnapshot("all_equity", { streamOnly: true });
    await flush();
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1); // stream still owned
    expect(api.fetchMarketSnapshot).not.toHaveBeenCalled();

    // Dormant: the poll cadence and the connected seed fetch nothing, but
    // stream health/version still publish for the consumer's own hook.
    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS * 2);
    channels[0].enqueue(connected(V1));
    await flush();
    expect(api.fetchMarketSnapshot).not.toHaveBeenCalled();
    expect(streamState?.("all_equity").healthy()).toBe(true);
    expect(streamState?.("all_equity").version()).toBe(V1);

    // The first data consumer wakes the same entry: one fetch, one stream.
    const data = acquireMarketSnapshot("all_equity");
    expect(data).toBe(streamOnly);
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);

    channels[0].enqueue(snapshotFrame(V2));
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2); // version notify fetches again
    releaseMarketSnapshot(streamOnly);
    releaseMarketSnapshot(data);
  });

  test("two acquires share one stream; the last release aborts it", async () => {
    const first = acquireMarketSnapshot("all_equity");
    const second = acquireMarketSnapshot("all_equity");
    await flush();
    expect(second).toBe(first);
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    const init = streamApi.fetchWithAuth.mock.calls[0][1] as { signal: AbortSignal };

    releaseMarketSnapshot(first);
    expect(init.signal.aborted).toBe(false);
    releaseMarketSnapshot(second);
    expect(init.signal.aborted).toBe(true);

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS * 2);
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
  });
});

describe("marketSnapshotHub — reconnect, watchdog, health, delta", () => {
  // Resolved via namespace: a missing export fails only these tests.
  const streamState = (
    hubModule as unknown as {
      marketSnapshotStreamState?: (
        universe: string,
      ) => { healthy: () => boolean; version: () => string | null };
    }
  ).marketSnapshotStreamState;

  const deltaFrame = (
    version: string,
    baseVersion: string,
    upserts: Record<string, unknown>[] = [{ symbol: "AAA", close: 101 }],
  ) =>
    frame("snapshot_delta", {
      version,
      sequence: 2,
      base_version: baseVersion,
      as_of: version,
      total: 2,
      upserts,
      deletes: [],
      aggregates: {},
      facets: {},
    });

  function framedFetch() {
    api.fetchMarketSnapshot.mockResolvedValue({
      asOf: V1,
      universe: "all_equity",
      total: 2,
      updateMode: "streaming",
      rows: [
        { symbol: "AAA", close: 100 },
        { symbol: "BBB", close: 200 },
      ],
    } as unknown as MarketSnapshot);
  }

  test("health signal: unhealthy before connect, healthy+version after connected frame", async () => {
    expect(typeof streamState).toBe("function");
    expect(streamState!("all_equity").healthy()).toBe(false);
    expect(streamState!("all_equity").version()).toBeNull();
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    channels[0].enqueue(connected(V1));
    await flush();
    expect(streamState!("all_equity").healthy()).toBe(true);
    expect(streamState!("all_equity").version()).toBe(V1);
    releaseMarketSnapshot(entry);
  });

  test("stream drop reconnects with backoff instead of hammering or giving up", async () => {
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    channels[0].enqueue(connected(V1));
    await flush();
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);

    // Server closes the stream: no immediate reconnect storm…
    channels[0].close();
    await flush();
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);

    // …but a reconnect lands within a bounded backoff window.
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    const calls = streamApi.fetchWithAuth.mock.calls.length;
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(calls).toBeLessThanOrEqual(4);
    releaseMarketSnapshot(entry);
  });

  test("heartbeat watchdog: silence past the heartbeat window forces a reconnect", async () => {
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    channels[0].enqueue(connected(V1)); // heartbeat_sec: 15
    await flush();
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);

    // No frames at all for well over 2 heartbeat windows.
    await vi.advanceTimersByTimeAsync(90_000);
    await flush();
    expect(streamApi.fetchWithAuth.mock.calls.length).toBeGreaterThanOrEqual(2);
    releaseMarketSnapshot(entry);
  });

  test("in-sequence snapshot_delta merges into the hook without a fetch", async () => {
    framedFetch();
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    expect(typeof (entry.hook as unknown as Record<string, unknown>).applyExternalFrame).toBe(
      "function",
    );
    channels[0].enqueue(connected(V1));
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    channels[0].enqueue(deltaFrame(V2, V1));
    await flush();

    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1); // merged, not refetched
    const rows = entry.hook.rows() as unknown as Array<{ symbol: string; close: number }>;
    expect(rows.find((r) => r.symbol === "AAA")?.close).toBe(101);
    expect(streamState?.("all_equity").healthy()).toBe(true);
    expect(streamState?.("all_equity").version()).toBe(V2);
    releaseMarketSnapshot(entry);
  });

  test("aggregate-only delta: the shared rows reference survives, row consumers do not re-run", async () => {
    framedFetch();
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    channels[0].enqueue(connected(V1));
    await flush();
    const rowsBefore = entry.hook.rows();

    let rowRuns = 0;
    const dispose = createRoot((done) => {
      createEffect(() => {
        entry.hook.rows();
        rowRuns += 1;
      });
      return done;
    });
    await flush();
    rowRuns = 0;

    channels[0].enqueue(
      frame("snapshot_delta", {
        version: V2,
        sequence: 2,
        base_version: V1,
        as_of: V2,
        total: 2,
        upserts: [],
        deletes: [],
        aggregates: { advancers: 5 },
        facets: {},
      }),
    );
    await flush();

    expect(rowRuns).toBe(0);
    expect(entry.hook.rows()).toBe(rowsBefore);
    dispose();
    releaseMarketSnapshot(entry);
  });

  test("snapshot_delta with a base_version gap resyncs via fetch", async () => {
    framedFetch();
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    channels[0].enqueue(connected(V1));
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    channels[0].enqueue(deltaFrame(V2, "some-other-version"));
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
    releaseMarketSnapshot(entry);
  });

  test("stale snapshot_delta never merges; the hub resyncs via fetch", async () => {
    framedFetch();
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    channels[0].enqueue(connected(V2));
    await flush();
    const before = api.fetchMarketSnapshot.mock.calls.length;

    // Version V1 is not newer than the hook's current V1 frame: the hook
    // rejects it and the hub treats the broken chain as a resync (one
    // refetch + reconnect), leaving rows untouched.
    channels[0].enqueue(deltaFrame(V1, V1));
    await flush();

    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(before + 1);
    const rows = entry.hook.rows() as unknown as Array<{ symbol: string; close: number }>;
    expect(rows.find((r) => r.symbol === "AAA")?.close).toBe(100);
    releaseMarketSnapshot(entry);
  });

  test("health flips back to unhealthy when the stream errors out", async () => {
    expect(typeof streamState).toBe("function");
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    channels[0].enqueue(connected(V1));
    await flush();
    expect(streamState!("all_equity").healthy()).toBe(true);

    channels[0].close();
    await flush();
    expect(streamState!("all_equity").healthy()).toBe(false);
    releaseMarketSnapshot(entry);
  });
});

describe("marketSnapshotHub — SSE leader gating", () => {
  const streamState = (
    hubModule as unknown as {
      marketSnapshotStreamState?: (
        universe: string,
      ) => { healthy: () => boolean; version: () => string | null };
    }
  ).marketSnapshotStreamState;

  test("non-leader opens no stream and polls; becoming leader opens the stream", async () => {
    sseLeader.setState({ isLeader: false, visible: true });
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    expect(streamApi.fetchWithAuth).not.toHaveBeenCalled();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(sseLeader.start).toHaveBeenCalled();

    sseLeader.setState({ isLeader: true, visible: true });
    await flush();
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);
    channels[0].enqueue(connected(V1));
    await flush();
    expect(streamState?.("all_equity").healthy()).toBe(true);
    releaseMarketSnapshot(entry);
  });

  test("hidden tab opens no stream even with leader flag set", async () => {
    sseLeader.setState({ isLeader: true, visible: false });
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    expect(streamApi.fetchWithAuth).not.toHaveBeenCalled();

    sseLeader.setState({ isLeader: true, visible: true });
    await flush();
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);
    releaseMarketSnapshot(entry);
  });

  test("losing leadership aborts the stream, marks unhealthy, and regaining reconnects fresh", async () => {
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);
    const firstInit = streamApi.fetchWithAuth.mock.calls[0][1] as { signal: AbortSignal };
    channels[0].enqueue(connected(V1));
    await flush();
    expect(streamState?.("all_equity").healthy()).toBe(true);

    sseLeader.setState({ isLeader: false, visible: true });
    await flush();
    expect(firstInit.signal.aborted).toBe(true);
    expect(streamState?.("all_equity").healthy()).toBe(false);

    // Non-leader stays poll-only even past the reconnect backoff window.
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(api.fetchMarketSnapshot.mock.calls.length).toBeGreaterThan(1);

    sseLeader.setState({ isLeader: true, visible: true });
    await flush();
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(2);
    channels[1].enqueue(connected(V2));
    await flush();
    expect(streamState?.("all_equity").healthy()).toBe(true);
    expect(streamState?.("all_equity").version()).toBe(V2);
    releaseMarketSnapshot(entry);
  });

  test("hidden document aborts the stream through the hub visibility gate", async () => {
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    const firstInit = streamApi.fetchWithAuth.mock.calls[0][1] as { signal: AbortSignal };
    channels[0].enqueue(connected(V1));
    await flush();
    expect(streamState?.("all_equity").healthy()).toBe(true);

    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(firstInit.signal.aborted).toBe(true);
    expect(streamState?.("all_equity").healthy()).toBe(false);
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);

    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(2);
    releaseMarketSnapshot(entry);
  });

  test("rapid leader toggles keep a single active stream loop", async () => {
    const entry = acquireMarketSnapshot("all_equity");
    await flush();
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(1);
    sseLeader.setState({ isLeader: false, visible: true });
    await flush();
    sseLeader.setState({ isLeader: true, visible: true });
    await flush();
    sseLeader.setState({ isLeader: false, visible: true });
    await flush();
    sseLeader.setState({ isLeader: true, visible: true });
    await flush();
    await flush();
    expect(streamApi.fetchWithAuth).toHaveBeenCalledTimes(3);
    releaseMarketSnapshot(entry);
  });
});

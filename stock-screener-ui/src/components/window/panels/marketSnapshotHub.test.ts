// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { MarketSnapshot } from "@/types/marketScreener";
import { MARKET_LIVE_POLL_MS } from "../../market/useMarketSnapshotSolid";
import {
  acquireMarketSnapshot,
  releaseMarketSnapshot,
  __resetMarketSnapshotHub,
} from "./marketSnapshotHub";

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

vi.mock("@/api/marketScreener", () => ({
  fetchMarketSnapshot: api.fetchMarketSnapshot,
  readCachedMarketSnapshot: api.readCachedMarketSnapshot,
  writeCachedMarketSnapshot: api.writeCachedMarketSnapshot,
}));
vi.mock("@/state/auth", () => ({
  fetchWithAuth: (...args: unknown[]) => streamApi.fetchWithAuth(...args),
}));
vi.mock("@/state/holidays", () => ({ isMarketOpenNow: clock.isMarketOpenNow }));
vi.mock("@/utils/marketClock", () => ({ isUsMarketOpen: clock.isUsMarketOpen }));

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

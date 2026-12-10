// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockFetchWithAuth } = vi.hoisted(() => ({
  mockFetchWithAuth: vi.fn(),
}));

vi.mock("./auth", () => ({
  fetchWithAuth: (...args: unknown[]) => mockFetchWithAuth(...args),
}));

import type { NotifierEvent } from "../api/notifier";
import {
  NOTIFIER_POLL_INTERVAL_MS,
  NOTIFIER_SSE_BASE_BACKOFF_MS,
  NOTIFIER_SSE_IDLE_TIMEOUT_MS,
  NOTIFIER_SSE_MAX_ATTEMPTS,
  NOTIFIER_SSE_MAX_BACKOFF_MS,
  PollingTransport,
  SseTransport,
  type NotifierTransportStatus,
} from "./notifierTransport";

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

function streamResponse(stream: ReadableStream<Uint8Array>): Response {
  return { ok: true, status: 200, body: stream } as unknown as Response;
}

function failureResponse(status: number): Response {
  return { ok: false, status, body: null } as unknown as Response;
}

function serverEvent(overrides: Record<string, unknown> & { id: number }) {
  return {
    uuid: `uuid-${overrides.id}`,
    event_type: "price_move_spike",
    entity_kind: "symbol",
    entity_id: "RELIANCE",
    symbol: "RELIANCE",
    sector: null,
    direction: "up",
    severity: "warning",
    title: `Event ${overrides.id}`,
    body: null,
    payload_json: "{}",
    dedupe_key: `move:RELIANCE:${overrides.id}`,
    user_id: null,
    source_job_id: null,
    occurred_at: "2026-12-10T10:00:00+05:30",
    created_at: "2026-12-10T10:00:00+05:30",
    updated_at: "2026-12-10T10:00:00+05:30",
    read: false,
    ...overrides,
  };
}

function connectedFrame(cursor: string): string {
  return `event: connected\nid: ${cursor}\ndata: {"cursor":"${cursor}","heartbeat_sec":15}\n\n`;
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  mockFetchWithAuth.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SseTransport frame handling", () => {
  it("parses connected/notifier frames incl. id: and multi-line data:, advancing the resume cursor", async () => {
    const channel = controllableStream();
    mockFetchWithAuth.mockImplementation(async () => streamResponse(channel.stream));
    const events: Array<{ evt: NotifierEvent; frameCursor?: string | null }> = [];
    const connected: Array<string | null> = [];
    const statuses: NotifierTransportStatus[] = [];
    const transport = new SseTransport();
    transport.start({
      cursor: "cur-0",
      onEvent: (evt, frameCursor) => events.push({ evt, frameCursor }),
      onConnected: (cursor) => connected.push(cursor),
      onResyncNeeded: vi.fn(),
      onStatus: (s) => statuses.push(s),
    });
    await flush();

    // Initial connect carries the resume cursor both ways.
    const [initialUrl, initialInit] = mockFetchWithAuth.mock.calls[0] as [
      string,
      RequestInit & { headers: Record<string, string> },
    ];
    expect(initialUrl).toContain("/api/notifications/stream?");
    expect(initialUrl).toContain("cursor=cur-0");
    expect(initialInit.headers.Accept).toBe("text/event-stream");
    expect(initialInit.headers["Last-Event-ID"]).toBe("cur-0");

    channel.enqueue(connectedFrame("cur-0"));
    const row = serverEvent({ id: 7, severity: "high", title: "Live high" });
    const json = JSON.stringify(row);
    const splitAt = json.indexOf(",");
    channel.enqueue(
      `event: notifier\nid: cur-7\ndata: ${json.slice(0, splitAt + 1)}\ndata: ${json.slice(splitAt + 1)}\n\n`,
    );
    await flush();

    expect(connected).toEqual(["cur-0"]);
    expect(statuses).toContain("live");
    expect(events).toHaveLength(1);
    expect(events[0].evt.id).toBe(7);
    expect(events[0].evt.title).toBe("Live high");
    expect(events[0].frameCursor).toBe("cur-7");

    // Drop -> reconnect resumes from the last notifier frame cursor.
    channel.close();
    await flush();
    await vi.advanceTimersByTimeAsync(NOTIFIER_SSE_BASE_BACKOFF_MS);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
    const [secondUrl] = mockFetchWithAuth.mock.calls[1] as [string, ...unknown[]];
    expect(secondUrl).toContain("cursor=cur-7");
    transport.stop();
  });

  it("ignores heartbeat frames but lets them reset the idle watchdog", async () => {
    const channel = controllableStream();
    mockFetchWithAuth.mockImplementation(async () => streamResponse(channel.stream));
    const onEvent = vi.fn();
    const transport = new SseTransport({ idleTimeoutMs: 10_000 });
    transport.start({
      cursor: null,
      onEvent,
      onConnected: vi.fn(),
      onResyncNeeded: vi.fn(),
      onStatus: vi.fn(),
    });
    await flush();
    channel.enqueue(connectedFrame("cur-1"));
    await flush();

    await vi.advanceTimersByTimeAsync(9_000);
    channel.enqueue(`event: heartbeat\ndata: {}\n\n`);
    await flush();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(onEvent).not.toHaveBeenCalled();
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);

    // 10s of silence since the heartbeat -> watchdog aborts -> backoff -> reconnect.
    await vi.advanceTimersByTimeAsync(1_001);
    await flush();
    await vi.advanceTimersByTimeAsync(NOTIFIER_SSE_BASE_BACKOFF_MS);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
    transport.stop();
  });

  it("invokes onResyncNeeded on a resync frame and reconnects after backoff", async () => {
    const channels: ControllableStream[] = [];
    mockFetchWithAuth.mockImplementation(async () => {
      const channel = controllableStream();
      channels.push(channel);
      return streamResponse(channel.stream);
    });
    const onResyncNeeded = vi.fn();
    const transport = new SseTransport();
    transport.start({
      cursor: "cur-3",
      onEvent: vi.fn(),
      onConnected: vi.fn(),
      onResyncNeeded,
      onStatus: vi.fn(),
    });
    await flush();
    channels[0].enqueue(connectedFrame("cur-3"));
    await flush();
    channels[0].enqueue(`event: resync\ndata: {"reason":"max_lifetime"}\n\n`);
    await flush();

    expect(onResyncNeeded).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(NOTIFIER_SSE_BASE_BACKOFF_MS);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
    const [url] = mockFetchWithAuth.mock.calls[1] as [string, ...unknown[]];
    expect(url).toContain("cursor=cur-3");
    transport.stop();
  });

  it("skips malformed notifier frames and keeps delivering later frames", async () => {
    const channel = controllableStream();
    mockFetchWithAuth.mockImplementation(async () => streamResponse(channel.stream));
    const onEvent = vi.fn();
    const transport = new SseTransport();
    transport.start({
      cursor: null,
      onEvent,
      onConnected: vi.fn(),
      onResyncNeeded: vi.fn(),
      onStatus: vi.fn(),
    });
    await flush();
    channel.enqueue(connectedFrame("cur-1"));
    channel.enqueue(`event: notifier\nid: cur-bad\ndata: {not json\n\n`);
    channel.enqueue(
      `event: notifier\nid: cur-2\ndata: ${JSON.stringify(serverEvent({ id: 2 }))}\n\n`,
    );
    await flush();

    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent.mock.calls[0][0].id).toBe(2);
    transport.stop();
  });

  it("pollNow delegates to the injected poll (manual refresh path)", async () => {
    const channel = controllableStream();
    mockFetchWithAuth.mockImplementation(async () => streamResponse(channel.stream));
    const pollOnce = vi.fn(async () => {});
    const transport = new SseTransport({ pollOnce });
    transport.start({
      cursor: null,
      onEvent: vi.fn(),
      onConnected: vi.fn(),
      onResyncNeeded: vi.fn(),
      onStatus: vi.fn(),
    });
    await transport.pollNow();
    expect(pollOnce).toHaveBeenCalledTimes(1);
    transport.stop();
  });
});

describe("SseTransport reconnect / fallback", () => {
  it("backs off 1s, 2s, 4s... between failed connect attempts", async () => {
    mockFetchWithAuth.mockRejectedValue(new Error("network down"));
    const transport = new SseTransport();
    transport.start({
      cursor: null,
      onEvent: vi.fn(),
      onConnected: vi.fn(),
      onResyncNeeded: vi.fn(),
      onStatus: vi.fn(),
    });
    await flush();
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(NOTIFIER_SSE_BASE_BACKOFF_MS - 1);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(NOTIFIER_SSE_BASE_BACKOFF_MS * 2 - 1);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(3);
    transport.stop();
  });

  it("falls back after the max consecutive failures (no further attempts)", async () => {
    mockFetchWithAuth.mockRejectedValue(new Error("network down"));
    const statuses: NotifierTransportStatus[] = [];
    const transport = new SseTransport();
    transport.start({
      cursor: null,
      onEvent: vi.fn(),
      onConnected: vi.fn(),
      onResyncNeeded: vi.fn(),
      onStatus: (s) => statuses.push(s),
    });
    await flush();
    // Waits between attempts 1..5 are 1s, 2s, 4s, 8s; the 5th failure falls back.
    for (const wait of [1_000, 2_000, 4_000, 8_000]) {
      await vi.advanceTimersByTimeAsync(wait);
      await flush();
    }
    expect(NOTIFIER_SSE_MAX_ATTEMPTS).toBe(5);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(5);
    expect(statuses).toContain("fallback");
    expect(statuses).toContain("backoff");

    await vi.advanceTimersByTimeAsync(120_000);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(5);
    transport.stop();
  });

  it("falls back immediately on HTTP 404 (gate off) without hammering", async () => {
    mockFetchWithAuth.mockResolvedValue(failureResponse(404));
    const statuses: NotifierTransportStatus[] = [];
    const transport = new SseTransport();
    transport.start({
      cursor: null,
      onEvent: vi.fn(),
      onConnected: vi.fn(),
      onResyncNeeded: vi.fn(),
      onStatus: (s) => statuses.push(s),
    });
    await flush();
    expect(statuses).toContain("fallback");
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
    transport.stop();
  });

  it("stop() aborts a pending backoff wait", async () => {
    mockFetchWithAuth.mockRejectedValue(new Error("network down"));
    const statuses: NotifierTransportStatus[] = [];
    const transport = new SseTransport();
    transport.start({
      cursor: null,
      onEvent: vi.fn(),
      onConnected: vi.fn(),
      onResyncNeeded: vi.fn(),
      onStatus: (s) => statuses.push(s),
    });
    await flush();
    transport.stop();
    expect(statuses).toContain("stopped");

    await vi.advanceTimersByTimeAsync(120_000);
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
  });

  it("exposes the LivePriceUpdater backoff bounds (1s base, 30s cap, 45s idle)", () => {
    expect(NOTIFIER_SSE_BASE_BACKOFF_MS).toBe(1_000);
    expect(NOTIFIER_SSE_MAX_BACKOFF_MS).toBe(30_000);
    expect(NOTIFIER_SSE_IDLE_TIMEOUT_MS).toBe(45_000);
  });
});

describe("PollingTransport", () => {
  const baseOpts = () => ({
    cursor: null,
    onEvent: vi.fn(),
    onConnected: vi.fn(),
    onResyncNeeded: vi.fn(),
    onStatus: vi.fn(),
  });

  it("polls on the interval, skips while hidden or in flight, and stops cleanly", async () => {
    let hidden = false;
    // Holder object, not a bare `let`: TS narrows a closure-assigned
    // `let x: (() => void) | null = null` to `never` at the call sites.
    const pollControl: { resolve: (() => void) | null } = { resolve: null };
    const pollOnce = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          pollControl.resolve = resolve;
        }),
    );
    const transport = new PollingTransport({
      pollOnce: () => pollOnce(),
      intervalMs: 15_000,
      isHidden: () => hidden,
    });
    const opts = baseOpts();
    transport.start(opts);
    expect(opts.onStatus).toHaveBeenCalledWith("polling");

    await vi.advanceTimersByTimeAsync(15_000);
    expect(pollOnce).toHaveBeenCalledTimes(1);

    // In flight: the next tick is skipped, not queued.
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pollOnce).toHaveBeenCalledTimes(1);
    pollControl.resolve?.();
    await flush();

    // Hidden: ticks are paused.
    hidden = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pollOnce).toHaveBeenCalledTimes(1);

    hidden = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pollOnce).toHaveBeenCalledTimes(2);
    pollControl.resolve?.();
    await flush();

    transport.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pollOnce).toHaveBeenCalledTimes(2);
  });

  it("pollNow runs an immediate poll and defaults to the 15s cadence", async () => {
    expect(NOTIFIER_POLL_INTERVAL_MS).toBe(15_000);
    const pollOnce = vi.fn(async () => {});
    const transport = new PollingTransport({ pollOnce });
    transport.start(baseOpts());
    await transport.pollNow();
    expect(pollOnce).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(NOTIFIER_POLL_INTERVAL_MS);
    expect(pollOnce).toHaveBeenCalledTimes(2);
    transport.stop();
  });
});

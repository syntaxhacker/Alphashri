// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockFetchWithAuth, mockShowNotification, sseLeader } = vi.hoisted(() => {
  const mockFetchWithAuth = vi.fn();
  const mockShowNotification = vi.fn();
  type LeaderState = { isLeader: boolean; visible: boolean };
  let state: LeaderState = { isLeader: true, visible: true };
  const listeners = new Set<(next: LeaderState) => void>();
  const sseLeader = {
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
    listenerCount: () => listeners.size,
    reset: () => {
      state = { isLeader: true, visible: true };
      listeners.clear();
    },
  };
  return { mockFetchWithAuth, mockShowNotification, sseLeader };
});

vi.mock("./sseLeader", () => ({
  getSseLeaderState: () => sseLeader.getState(),
  subscribeSseLeader: (listener: (next: { isLeader: boolean; visible: boolean }) => void) =>
    sseLeader.subscribe(listener),
  startSseLeaderElection: () => sseLeader.start(),
  __resetSseLeaderForTests: () => sseLeader.reset(),
}));

vi.mock("./auth", () => ({
  fetchWithAuth: (...args: unknown[]) => mockFetchWithAuth(...args),
  // Develop's poll core token-guards on this; the SSE suite is authenticated.
  getAccessToken: () => "test-token",
}));

vi.mock("@/ui/notifications", () => ({
  showNotification: (...args: unknown[]) => mockShowNotification(...args),
}));

import {
  NOTIFIER_POLL_MS,
  NOTIFIER_TOMBSTONE_MS,
  __resetNotifierStore,
  ackNotifierEvent,
  notifierStore,
  pollNotifierOnce,
  startNotifierPolling,
} from "./notifierStore";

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
    dedupe_key: `move:RELIANCE:up:${overrides.id}`,
    user_id: null,
    source_job_id: null,
    occurred_at: "2026-12-10T10:00:00+05:30",
    created_at: "2026-12-10T10:00:00+05:30",
    updated_at: "2026-12-10T10:00:00+05:30",
    read: false,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => text,
    json: async () => JSON.parse(text),
  } as unknown as Response;
}

interface StreamChannel {
  enqueue: (text: string) => void;
}

interface FakeServer {
  events: ReturnType<typeof serverEvent>[];
  unread: number;
  todayCount: number;
  streamGated: boolean;
  channels: StreamChannel[];
  calls: {
    url: string;
    method: string;
    body: string | null;
    headers?: unknown;
    signal?: AbortSignal;
  }[];
}

function installServer(): FakeServer {
  const server: FakeServer = {
    events: [],
    unread: 0,
    todayCount: 0,
    streamGated: false,
    channels: [],
    calls: [],
  };
  mockFetchWithAuth.mockImplementation(async (url: string, options?: RequestInit) => {
    const method = options?.method ?? "GET";
    const body = typeof options?.body === "string" ? options.body : null;
    server.calls.push({
      url,
      method,
      body,
      headers: options?.headers,
      signal: options?.signal ?? undefined,
    });

    if (url.includes("/notifications/stream")) {
      if (server.streamGated) return jsonResponse({ detail: "notifier_sse_disabled" }, 404);
      let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
        },
      });
      server.channels.push({
        enqueue: (text) => controller?.enqueue(new TextEncoder().encode(text)),
      });
      return { ok: true, status: 200, body: stream } as unknown as Response;
    }
    const ackMatch = /\/events\/(\d+)\/read/.exec(url);
    if (ackMatch && method === "POST") {
      const id = Number(ackMatch[1]);
      const event = server.events.find((e) => e.id === id);
      if (!event) return jsonResponse({ detail: "unknown id" }, 404);
      event.read = true;
      server.unread = server.events.filter((e) => !e.read).length;
      return jsonResponse({ id, read: true, read_at: "2026-12-10T10:05:00+05:30" });
    }
    if (url.includes("/unread-count")) {
      return jsonResponse({ unread: server.unread, today_count: server.todayCount });
    }
    if (url.includes("/notifications/events")) {
      return jsonResponse({ events: server.events, unread_count: server.unread, next_cursor: null });
    }
    return jsonResponse({ detail: "not found" }, 404);
  });
  return server;
}

function callsTo(server: FakeServer, fragment: string) {
  return server.calls.filter((c) => c.url.includes(fragment));
}

function notifierFrame(id: number, cursor: string): string {
  const row = serverEvent({ id, severity: "high", title: `Live ${id}` });
  return `event: notifier\nid: ${cursor}\ndata: ${JSON.stringify(row)}\n\n`;
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(0);
}

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  sseLeader.reset();
  __resetNotifierStore();
  mockFetchWithAuth.mockReset();
  mockShowNotification.mockReset();
});

afterEach(() => {
  __resetNotifierStore();
  sseLeader.reset();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "hidden");
});

describe("notifierStore SSE mode", () => {
  it("merges + dedupes SSE events, toasts high severity, tombstone owns unread, ack stays REST, pollNow merges", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1 })];
    server.unread = 1;

    startNotifierPolling();
    await flush();
    // Seed poll ran first, then the stream was attempted with bearer-ready headers.
    expect(notifierStore.events.map((e) => e.id)).toEqual([1]);
    expect(callsTo(server, "/notifications/stream")).toHaveLength(1);
    const streamInit = callsTo(server, "/notifications/stream")[0].headers as
      | Record<string, string>
      | undefined;
    expect(streamInit?.Accept).toBe("text/event-stream");

    server.channels[0].enqueue(
      `event: connected\nid: cur-1\ndata: {"cursor":"cur-1","heartbeat_sec":15}\n\n`,
    );
    await flush();

    server.events = [serverEvent({ id: 2, severity: "high", title: "Live 2" }), ...server.events];
    server.channels[0].enqueue(notifierFrame(2, "cur-2"));
    await flush();
    expect(notifierStore.events.map((e) => e.id)).toEqual([2, 1]);
    expect(mockShowNotification).toHaveBeenCalledTimes(1);
    expect(mockShowNotification.mock.calls[0][0]).toMatchObject({
      message: expect.stringContaining("Live 2"),
    });
    // Optimistic badge from the fresh unread frame; tombstone reconciles below.
    expect(notifierStore.unreadCount).toBe(2);

    // Replay/overlap of the same frame dedupes by id: no re-toast, no double count.
    server.channels[0].enqueue(notifierFrame(2, "cur-2"));
    await flush();
    expect(notifierStore.events.map((e) => e.id)).toEqual([2, 1]);
    expect(mockShowNotification).toHaveBeenCalledTimes(1);
    expect(notifierStore.unreadCount).toBe(2);

    // Tombstone: 60s unread-count only while LIVE (no events page refetch).
    server.unread = 7;
    server.todayCount = 3;
    const eventsCallsBefore = callsTo(server, "/notifications/events").length;
    await vi.advanceTimersByTimeAsync(NOTIFIER_TOMBSTONE_MS);
    await flush();
    expect(notifierStore.unreadCount).toBe(7);
    expect(notifierStore.todayCount).toBe(3);
    expect(callsTo(server, "/notifications/events")).toHaveLength(eventsCallsBefore);

    // Ack is still plain REST in SSE mode.
    const ok = await ackNotifierEvent(2);
    expect(ok).toBe(true);
    expect(notifierStore.events.find((e) => e.id === 2)?.read).toBe(true);
    expect(notifierStore.unreadCount).toBe(6);
    expect(callsTo(server, "/events/2/read")[0].method).toBe("POST");

    // pollNow (manual refresh) works in SSE mode: newest page merges.
    server.events = [serverEvent({ id: 3 }), ...server.events];
    await pollNotifierOnce();
    expect(notifierStore.events.map((e) => e.id)).toEqual([3, 2, 1]);
  });

  it("falls back to the 15s poll when the stream endpoint is gated off (404)", async () => {
    const server = installServer();
    server.streamGated = true;
    server.events = [serverEvent({ id: 1 })];
    server.unread = 1;

    startNotifierPolling();
    await flush();
    expect(callsTo(server, "/notifications/stream")).toHaveLength(1);
    expect(callsTo(server, "/notifications/events")).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(NOTIFIER_POLL_MS);
    await flush();
    expect(callsTo(server, "/notifications/events")).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(NOTIFIER_POLL_MS * 2);
    await flush();
    expect(callsTo(server, "/notifications/events")).toHaveLength(4);
    // POLL_ONLY must not hammer the gated stream endpoint.
    expect(callsTo(server, "/notifications/stream")).toHaveLength(1);
  });

  it("refetches the newest page and reconnects on a resync frame", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1 })];
    server.unread = 1;

    startNotifierPolling();
    await flush();
    server.channels[0].enqueue(
      `event: connected\nid: cur-1\ndata: {"cursor":"cur-1","heartbeat_sec":15}\n\n`,
    );
    await flush();
    const eventsCallsBefore = callsTo(server, "/notifications/events").length;

    server.events = [serverEvent({ id: 2 }), ...server.events];
    server.channels[0].enqueue(`event: resync\ndata: {"reason":"slow_consumer"}\n\n`);
    await flush();

    // Store catch-up poll merged the missed event...
    expect(callsTo(server, "/notifications/events").length).toBeGreaterThan(eventsCallsBefore);
    expect(notifierStore.events.map((e) => e.id)).toEqual([2, 1]);

    // ...and the transport reconnected with the resume cursor.
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(callsTo(server, "/notifications/stream")).toHaveLength(2);
    expect(callsTo(server, "/notifications/stream")[1].url).toContain("cursor=cur-1");
  });

  it("starts polling only while non-leader (no stream fetch), then upgrades to SSE when elected leader", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1 })];
    server.unread = 1;
    sseLeader.setState({ isLeader: false, visible: true });

    startNotifierPolling();
    await flush();
    expect(callsTo(server, "/notifications/stream")).toHaveLength(0);
    expect(callsTo(server, "/notifications/events")).toHaveLength(1);
    expect(notifierStore.events.map((e) => e.id)).toEqual([1]);
    expect(sseLeader.listenerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(NOTIFIER_POLL_MS);
    await flush();
    expect(callsTo(server, "/notifications/events")).toHaveLength(2);
    expect(callsTo(server, "/notifications/stream")).toHaveLength(0);

    sseLeader.setState({ isLeader: true, visible: true });
    await flush();
    expect(callsTo(server, "/notifications/stream")).toHaveLength(1);
    // PollingTransport was stopped: no more event polls while SSE is live.
    await vi.advanceTimersByTimeAsync(NOTIFIER_POLL_MS);
    await flush();
    expect(callsTo(server, "/notifications/events")).toHaveLength(2);

    __resetNotifierStore();
    expect(sseLeader.listenerCount()).toBe(0);
  });

  it("losing leadership aborts SSE and resumes the 15s poll while preserving the cursor", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1 })];
    server.unread = 1;

    startNotifierPolling();
    await flush();
    expect(callsTo(server, "/notifications/stream")).toHaveLength(1);
    const firstStream = callsTo(server, "/notifications/stream")[0];
    server.channels[0].enqueue(
      `event: connected\nid: cur-1\ndata: {"cursor":"cur-1","heartbeat_sec":15}\n\n`,
    );
    await flush();
    const eventsBefore = callsTo(server, "/notifications/events").length;

    sseLeader.setState({ isLeader: false, visible: true });
    await flush();
    expect(firstStream.signal?.aborted).toBe(true);
    expect(callsTo(server, "/notifications/stream")).toHaveLength(1);
    expect(callsTo(server, "/notifications/events")).toHaveLength(eventsBefore);

    await vi.advanceTimersByTimeAsync(NOTIFIER_POLL_MS);
    await flush();
    expect(callsTo(server, "/notifications/events")).toHaveLength(eventsBefore + 1);
    expect(callsTo(server, "/notifications/stream")).toHaveLength(1);

    sseLeader.setState({ isLeader: true, visible: true });
    await flush();
    expect(callsTo(server, "/notifications/stream")).toHaveLength(2);
    expect(callsTo(server, "/notifications/stream")[1].url).toContain("cursor=cur-1");
  });

  it("losing visibility switches SSE to polling, aborts the stream, and returns to SSE when visible leader again", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1 })];
    server.unread = 1;

    startNotifierPolling();
    await flush();
    expect(callsTo(server, "/notifications/stream")).toHaveLength(1);
    const firstStream = callsTo(server, "/notifications/stream")[0];
    server.channels[0].enqueue(
      `event: connected\nid: cur-1\ndata: {"cursor":"cur-1","heartbeat_sec":15}\n\n`,
    );
    await flush();

    const eventsCallsBefore = callsTo(server, "/notifications/events").length;
    setHidden(true);
    sseLeader.setState({ isLeader: false, visible: false });
    await flush();

    expect(firstStream.signal?.aborted).toBe(true);
    // PollingTransport pauses while hidden: no events poll or tombstone tick.
    const unreadCallsBefore = callsTo(server, "/unread-count").length;
    await vi.advanceTimersByTimeAsync(NOTIFIER_TOMBSTONE_MS * 2);
    await flush();
    expect(callsTo(server, "/notifications/events")).toHaveLength(eventsCallsBefore);
    expect(callsTo(server, "/unread-count")).toHaveLength(unreadCallsBefore);
    expect(callsTo(server, "/notifications/stream")).toHaveLength(1);

    // Visible leader again: SSE reopens from the preserved cursor.
    setHidden(false);
    sseLeader.setState({ isLeader: true, visible: true });
    await flush();
    expect(callsTo(server, "/notifications/stream")).toHaveLength(2);
    expect(callsTo(server, "/notifications/stream")[1].url).toContain("cursor=cur-1");
  });
});

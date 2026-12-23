// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemo, createRoot } from "solid-js";

const { mockFetchWithAuth, mockGetAccessToken, mockShowNotification, sseLeader } = vi.hoisted(() => {
  const mockFetchWithAuth = vi.fn();
  const mockGetAccessToken = vi.fn();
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
    reset: () => {
      state = { isLeader: true, visible: true };
      listeners.clear();
    },
  };
  return { mockFetchWithAuth, mockGetAccessToken, mockShowNotification, sseLeader };
});

vi.mock("./sseLeader", () => ({
  getSseLeaderState: () => sseLeader.getState(),
  subscribeSseLeader: (listener: (next: { isLeader: boolean; visible: boolean }) => void) =>
    sseLeader.subscribe(listener),
  startSseLeaderElection: () => sseLeader.start(),
  __resetSseLeaderForTests: () => sseLeader.reset(),
}));

vi.mock("../state/auth", () => ({
  fetchWithAuth: (...args: unknown[]) => mockFetchWithAuth(...args),
  getAccessToken: (...args: unknown[]) => mockGetAccessToken(...args),
}));

vi.mock("@/ui/notifications", () => ({
  showNotification: (...args: unknown[]) => mockShowNotification(...args),
}));

import {
  ackAllNotifierEvents as ackAllNotifierEventsApi,
  ackNotifierEvent as ackNotifierEventApi,
  fetchNotifierCatalog,
  fetchNotifierEvents,
  fetchNotifierUnreadCount,
  saveNotifierPrefs as saveNotifierPrefsApi,
  type NotifierPrefs,
} from "../api/notifier";
import {
  NOTIFIER_POLL_MS,
  __resetNotifierStore,
  ackAllNotifierEvents,
  ackNotifierEvent,
  loadMoreNotifierEvents,
  loadNotifierPrefs,
  notifierStore,
  pollNotifierOnce,
  saveNotifierPrefs,
  useNotifierStore,
} from "./notifierStore";

/** Server-shaped event row (snake_case, `payload_json` as stored text). */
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
    payload_json: JSON.stringify({ move_pct: 3.5 }),
    dedupe_key: `move:RELIANCE:up:${overrides.id}`,
    user_id: null,
    source_job_id: null,
    occurred_at: "2026-12-09T10:00:00+05:30",
    created_at: "2026-12-09T10:00:00+05:30",
    updated_at: "2026-12-09T10:00:00+05:30",
    read: false,
    ...overrides,
  };
}

function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  const status = init.status ?? 200;
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => init.headers?.[name] ?? init.headers?.[name.toLowerCase()] ?? null,
    },
    text: async () => text,
    json: async () => JSON.parse(text),
  } as unknown as Response;
}

interface FakeServer {
  events: ReturnType<typeof serverEvent>[];
  unread: number;
  todayCount: number;
  nextCursor: string | null;
  prefs: unknown;
  failEvents: boolean;
  calls: { url: string; method: string; body: string | null }[];
}

function installServer(): FakeServer {
  const server: FakeServer = {
    events: [],
    unread: 0,
    todayCount: 0,
    nextCursor: null,
    prefs: { types: {}, cooldown_scale: 1, telegram_chat_ref: null },
    failEvents: false,
    calls: [],
  };
  mockFetchWithAuth.mockImplementation(async (url: string, options?: RequestInit) => {
    const method = options?.method ?? "GET";
    const body = typeof options?.body === "string" ? options.body : null;
    server.calls.push({ url, method, body });
    if (url.includes("/events/read-all")) {
      const parsed = body ? (JSON.parse(body) as { up_to_id?: number }) : {};
      let acked = 0;
      for (const event of server.events) {
        if (!event.read && (parsed.up_to_id == null || event.id <= parsed.up_to_id)) {
          event.read = true;
          acked += 1;
        }
      }
      server.unread = server.events.filter((e) => !e.read).length;
      return jsonResponse({ acked });
    }
    const ackMatch = /\/events\/(\d+)\/read/.exec(url);
    if (ackMatch && method === "POST") {
      const id = Number(ackMatch[1]);
      const event = server.events.find((e) => e.id === id);
      if (!event) return jsonResponse({ detail: "unknown id" }, { status: 404 });
      event.read = true;
      server.unread = server.events.filter((e) => !e.read).length;
      return jsonResponse({ id, read: true, read_at: "2026-12-09T10:05:00+05:30" });
    }
    if (url.includes("/unread-count")) {
      return jsonResponse({ unread: server.unread, today_count: server.todayCount });
    }
    if (url.includes("/prefs")) {
      if (method === "PUT") {
        server.prefs = body ? JSON.parse(body) : {};
        return jsonResponse(server.prefs);
      }
      return jsonResponse(server.prefs);
    }
    if (url.includes("/catalog")) {
      return jsonResponse({
        types: [
          { type: "pattern_breakout", label: "Pattern breakout", default_on: true, severity: "high" },
        ],
      });
    }
    if (url.includes("/notifications/events")) {
      if (server.failEvents) {
        return jsonResponse({ detail: "events service down" }, { status: 500 });
      }
      const cursorMatch = /[?&]cursor=([^&]*)/.exec(url);
      const cursor = cursorMatch ? decodeURIComponent(cursorMatch[1]) : null;
      const page =
        cursor === "older-1"
          ? [serverEvent({ id: 1, title: "Oldest", severity: "high" })]
          : server.events;
      return jsonResponse({
        events: page,
        unread_count: server.unread,
        next_cursor: cursor ? null : server.nextCursor,
      });
    }
    return jsonResponse({ detail: "not found" }, { status: 404 });
  });
  return server;
}

function eventCalls(server: FakeServer): FakeServer["calls"] {
  return server.calls.filter((c) => c.url.includes("/notifications/events"));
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
  mockGetAccessToken.mockReset();
  mockGetAccessToken.mockReturnValue("test-token");
  mockShowNotification.mockReset();
});

afterEach(() => {
  __resetNotifierStore();
  sseLeader.reset();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "hidden");
});

describe("pollNotifierOnce", () => {
  it("appends new events and dedupes by id across polls", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 2 }), serverEvent({ id: 1 })];
    server.unread = 2;
    server.nextCursor = "cur-1";

    await pollNotifierOnce();
    expect(notifierStore.events.map((e) => e.id)).toEqual([2, 1]);
    expect(notifierStore.cursor).toBe("cur-1");

    server.events = [serverEvent({ id: 3 }), serverEvent({ id: 2 }), serverEvent({ id: 1 })];
    server.nextCursor = "cur-2";
    await pollNotifierOnce();

    expect(notifierStore.events.map((e) => e.id)).toEqual([3, 2, 1]);
    expect(notifierStore.cursor).toBe("cur-2");
    expect(notifierStore.error).toBeNull();
    expect(notifierStore.loading).toBe(false);
  });

  it("does not re-run events subscribers when a poll returns the same page", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 2 }), serverEvent({ id: 1 })];
    let runs = 0;
    let read!: () => unknown;
    const dispose = createRoot((d) => {
      const seen = createMemo(() => {
        runs += 1;
        return notifierStore.events;
      });
      read = seen;
      return d;
    });
    try {
      read();
      await pollNotifierOnce();
      read();
      await pollNotifierOnce();
      read();
      expect(runs).toBe(2);
    } finally {
      dispose();
    }
  });

  it("skips network entirely with no auth token, then polls once a token appears", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1 })];
    server.unread = 3;
    mockGetAccessToken.mockReturnValue(null);

    await pollNotifierOnce();

    // Neither the events page nor the unread-count poll may fire on a
    // genuinely token-less mount (no access token in storage at all).
    expect(mockFetchWithAuth).not.toHaveBeenCalled();
    expect(notifierStore.events).toEqual([]);
    expect(notifierStore.unreadCount).toBe(0);
    expect(notifierStore.loading).toBe(false);

    mockGetAccessToken.mockReturnValue("tok-after-login");
    await pollNotifierOnce();

    const urls = mockFetchWithAuth.mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.includes("/notifications/events"))).toBe(true);
    expect(urls.some((url) => url.includes("/unread-count"))).toBe(true);
    expect(notifierStore.events.map((e) => e.id)).toEqual([1]);
    expect(notifierStore.unreadCount).toBe(3);
  });

  it("uses the unread-count endpoint as the authoritative badge count", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1 })];
    server.unread = 5;
    server.todayCount = 2;

    await pollNotifierOnce();

    expect(notifierStore.unreadCount).toBe(5);
    expect(notifierStore.todayCount).toBe(2);
  });

  it("retains the last good events and surfaces the error when a poll fails", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1 })];

    await pollNotifierOnce();
    expect(notifierStore.events).toHaveLength(1);

    server.failEvents = true;
    await pollNotifierOnce();

    expect(notifierStore.events.map((e) => e.id)).toEqual([1]);
    expect(notifierStore.error).toContain("events service down");
    expect(notifierStore.loading).toBe(false);
  });

  it("skips a second poll while one is already in flight", async () => {
    installServer();
    let resolveEvents!: (value: Response) => void;
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url.includes("/unread-count")) {
        return Promise.resolve(jsonResponse({ unread: 1, today_count: 1 }));
      }
      return new Promise<Response>((done) => {
        resolveEvents = done;
      });
    });

    const first = pollNotifierOnce();
    const second = pollNotifierOnce();
    expect(first).toBe(second);

    resolveEvents(
      jsonResponse({ events: [serverEvent({ id: 9 })], unread_count: 1, next_cursor: null }),
    );
    await first;

    expect(notifierStore.events.map((e) => e.id)).toEqual([9]);
    expect(
      mockFetchWithAuth.mock.calls.filter(([url]) => String(url).includes("/notifications/events")),
    ).toHaveLength(1);
  });

  it("does not let a late response repopulate the store after reset", async () => {
    installServer();
    let resolveEvents!: (value: Response) => void;
    let seenSignal: AbortSignal | undefined;
    mockFetchWithAuth.mockImplementation((url: string, options?: RequestInit) => {
      seenSignal = options?.signal ?? seenSignal;
      if (url.includes("/unread-count")) {
        return Promise.resolve(jsonResponse({ unread: 1, today_count: 1 }));
      }
      return new Promise<Response>((done) => {
        resolveEvents = done;
      });
    });

    const pending = pollNotifierOnce();
    __resetNotifierStore();
    expect(seenSignal?.aborted).toBe(true);

    resolveEvents(
      jsonResponse({ events: [serverEvent({ id: 9 })], unread_count: 1, next_cursor: null }),
    );
    await pending;
    await vi.advanceTimersByTimeAsync(0);

    expect(notifierStore.events).toEqual([]);
    expect(notifierStore.unreadCount).toBe(0);
  });
});

describe("toast bridging", () => {
  it("toasts only newly-seen high/critical events, deduped by id", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1, severity: "high", title: "Seeded high" })];

    await pollNotifierOnce();
    expect(mockShowNotification).not.toHaveBeenCalled();

    server.events = [
      serverEvent({ id: 3, severity: "warning", title: "New warning" }),
      serverEvent({ id: 2, severity: "high", title: "Pattern broke out" }),
      serverEvent({ id: 1, severity: "high", title: "Seeded high" }),
    ];
    await pollNotifierOnce();
    expect(mockShowNotification).toHaveBeenCalledTimes(1);
    expect(mockShowNotification.mock.calls[0][0]).toMatchObject({
      message: expect.stringContaining("Pattern broke out"),
      color: "warning",
      autoClose: 8000,
    });

    server.events = [
      serverEvent({ id: 4, severity: "critical", title: "Critical sector turn" }),
      ...server.events,
    ];
    await pollNotifierOnce();
    expect(mockShowNotification).toHaveBeenCalledTimes(2);
    expect(mockShowNotification.mock.calls[1][0]).toMatchObject({ color: "error" });

    await pollNotifierOnce();
    expect(mockShowNotification).toHaveBeenCalledTimes(2);
  });

  it("forgets toasted ids once their event leaves the retained window", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1, severity: "high" })];
    await pollNotifierOnce(); // seeding poll: no toast

    server.events = [serverEvent({ id: 2, severity: "high", title: "Fresh high" }), ...server.events];
    await pollNotifierOnce();
    expect(mockShowNotification).toHaveBeenCalledTimes(1);

    // A full retained page of newer low-severity events pushes id 2 out.
    server.events = Array.from({ length: 500 }, (_, i) =>
      serverEvent({ id: 1000 + i, severity: "info" }),
    );
    await pollNotifierOnce();

    // Outside the retained window the dedupe entry is gone, so it can toast anew.
    server.events = [serverEvent({ id: 2, severity: "high", title: "Fresh high" })];
    await pollNotifierOnce();
    expect(mockShowNotification).toHaveBeenCalledTimes(2);
  });

  it("suppresses a toast when the event type pref disables toasts", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1 })];
    server.prefs = {
      types: {
        price_move_spike: {
          enabled: true,
          min_severity: "info",
          toast: false,
          telegram: false,
        },
      },
      cooldown_scale: 1,
      telegram_chat_ref: null,
    };

    await pollNotifierOnce();
    await loadNotifierPrefs();
    server.events = [serverEvent({ id: 2, severity: "high", title: "Quiet high" }), ...server.events];
    await pollNotifierOnce();

    expect(mockShowNotification).not.toHaveBeenCalled();
  });

  it("bootstraps prefs with the first authenticated poll (no gear-open needed)", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1 })];
    server.prefs = {
      types: {
        price_move_spike: {
          enabled: true,
          min_severity: "info",
          toast: false,
          telegram: false,
        },
      },
      cooldown_scale: 1,
      telegram_chat_ref: null,
    };

    await pollNotifierOnce();
    await vi.advanceTimersByTimeAsync(0);

    expect(server.calls.some((c) => c.url.includes("/prefs") && c.method === "GET")).toBe(true);
    expect(notifierStore.prefs?.types.price_move_spike?.toast).toBe(false);

    server.events = [serverEvent({ id: 2, severity: "high", title: "Quiet high" }), ...server.events];
    await pollNotifierOnce();

    expect(mockShowNotification).not.toHaveBeenCalled();
  });
});

describe("ack actions", () => {
  it("ackOne marks the event read and decrements the unread count", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 2 }), serverEvent({ id: 1 })];
    server.unread = 2;

    await pollNotifierOnce();
    expect(notifierStore.unreadCount).toBe(2);

    const ok = await ackNotifierEvent(1);

    expect(ok).toBe(true);
    expect(notifierStore.events.find((e) => e.id === 1)?.read).toBe(true);
    expect(notifierStore.events.find((e) => e.id === 2)?.read).toBe(false);
    expect(notifierStore.unreadCount).toBe(1);
  });

  it("ackOne failure leaves state untouched and surfaces the error", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1 })];
    server.unread = 1;

    await pollNotifierOnce();
    const ok = await ackNotifierEvent(999);

    expect(ok).toBe(false);
    expect(notifierStore.events[0].read).toBe(false);
    expect(notifierStore.unreadCount).toBe(1);
    expect(notifierStore.error).not.toBeNull();
  });

  it("ackAll marks visible events read (all, or up to an id) and zeroes/adjusts unread", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 3 }), serverEvent({ id: 2 }), serverEvent({ id: 1 })];
    server.unread = 3;

    await pollNotifierOnce();
    const ackedUpTo = await ackAllNotifierEvents(2);
    expect(ackedUpTo).toBe(2);
    expect(notifierStore.events.map((e) => e.read)).toEqual([false, true, true]);
    expect(notifierStore.unreadCount).toBe(1);

    const ackedAll = await ackAllNotifierEvents();
    expect(ackedAll).toBe(1);
    expect(notifierStore.events.every((e) => e.read)).toBe(true);
    expect(notifierStore.unreadCount).toBe(0);
  });

  it("ackAll adopts server unread count when local rows are fewer than the backlog (V1005)", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 2 }), serverEvent({ id: 1 })];
    server.unread = 99;

    await pollNotifierOnce();
    expect(notifierStore.unreadCount).toBe(99);

    const acked = await ackAllNotifierEvents(2);

    expect(acked).toBe(2);
    expect(notifierStore.events.every((e) => e.read)).toBe(true);
    expect(notifierStore.unreadCount).toBe(0);
    expect(server.calls.some((c) => c.url.includes("/unread-count"))).toBe(true);
  });
});

describe("cursor paging", () => {
  it("loadMore fetches with the cursor, appends older events without toasting them", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 5, severity: "warning" })];
    server.nextCursor = "older-1";

    await pollNotifierOnce();
    expect(notifierStore.cursor).toBe("older-1");

    const loaded = await loadMoreNotifierEvents();

    expect(loaded).toBe(true);
    expect(notifierStore.events.map((e) => e.id)).toEqual([5, 1]);
    expect(notifierStore.cursor).toBeNull();
    expect(mockShowNotification).not.toHaveBeenCalled();
    expect(eventCalls(server).some((c) => c.url.includes("cursor=older-1"))).toBe(true);
  });

  it("does not rewind a deep cursor when a poll refreshes the newest page", async () => {
    installServer();
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url.includes("/unread-count")) {
        return Promise.resolve(jsonResponse({ unread: 0, today_count: 0 }));
      }
      if (url.includes("/notifications/events")) {
        const cursor = /[?&]cursor=([^&]*)/.exec(url)?.[1] ?? null;
        if (cursor === null) {
          return Promise.resolve(
            jsonResponse({
              events: [20, 19, 18, 17, 16].map((id) => serverEvent({ id })),
              unread_count: 0,
              next_cursor: "c16",
            }),
          );
        }
        if (cursor === "c16") {
          return Promise.resolve(
            jsonResponse({
              events: [15, 14, 13].map((id) => serverEvent({ id })),
              unread_count: 0,
              next_cursor: "c13",
            }),
          );
        }
        return Promise.resolve(jsonResponse({ events: [], unread_count: 0, next_cursor: null }));
      }
      return Promise.resolve(jsonResponse({ detail: "not found" }, { status: 404 }));
    });

    await pollNotifierOnce();
    expect(notifierStore.cursor).toBe("c16");

    expect(await loadMoreNotifierEvents()).toBe(true);
    expect(notifierStore.events.map((e) => e.id)).toEqual([20, 19, 18, 17, 16, 15, 14, 13]);
    expect(notifierStore.cursor).toBe("c13");

    // The 15 s refresh only reaches id 16; adopting its cursor would send the
    // next "Show more" back over rows the store already holds.
    await pollNotifierOnce();
    expect(notifierStore.events.map((e) => e.id)).toEqual([20, 19, 18, 17, 16, 15, 14, 13]);
    expect(notifierStore.cursor).toBe("c13");
  });
});

describe("prefs roundtrip", () => {
  it("loadPrefs parses a wrapped stored prefs payload into the store", async () => {
    const server = installServer();
    server.prefs = {
      scope: "notifier.prefs",
      value: {
        types: {
          pattern_breakout: {
            enabled: false,
            min_severity: "warning",
            toast: true,
            telegram: false,
          },
        },
        cooldown_scale: 2,
        telegram_chat_ref: "••••1234",
      },
    };

    const prefs = await loadNotifierPrefs();

    expect(prefs?.types.pattern_breakout).toEqual({
      enabled: false,
      min_severity: "warning",
      toast: true,
      telegram: false,
    });
    expect(notifierStore.prefs?.cooldown_scale).toBe(2);
    expect(notifierStore.prefs?.telegram_chat_ref).toBe("••••1234");
  });

  it("savePrefs PUTs the canonical prefs body and stores the returned prefs", async () => {
    const server = installServer();
    server.unread = 4;
    const next: NotifierPrefs = {
      types: {
        sector_turn_bullish: {
          enabled: true,
          min_severity: "high",
          toast: true,
          telegram: false,
        },
      },
      cooldown_scale: 1.5,
      telegram_chat_ref: null,
    };

    const saved = await saveNotifierPrefs(next);

    expect(saved).toEqual(next);
    expect(notifierStore.prefs).toEqual(next);
    const put = server.calls.find((c) => c.method === "PUT");
    expect(put?.url).toContain("/api/notifications/prefs");
    expect(JSON.parse(put?.body ?? "{}")).toEqual(next);
    expect(notifierStore.unreadCount).toBe(4);
  });
});

describe("polling lifecycle", () => {
  it("polls every 15s while visible, pauses hidden, and catches up on return", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 1 })];

    const dispose = createRoot((root) => {
      useNotifierStore();
      return root;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(eventCalls(server)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(NOTIFIER_POLL_MS - 1);
    expect(eventCalls(server)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(eventCalls(server)).toHaveLength(2);

    setHidden(true);
    await vi.advanceTimersByTimeAsync(NOTIFIER_POLL_MS * 3);
    expect(eventCalls(server)).toHaveLength(2);

    setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(eventCalls(server)).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(NOTIFIER_POLL_MS);
    expect(eventCalls(server)).toHaveLength(4);

    dispose();
    await vi.advanceTimersByTimeAsync(NOTIFIER_POLL_MS * 2);
    expect(eventCalls(server)).toHaveLength(4);
  });

  it("useNotifierStore hands every consumer the same store and handle actions", () => {
    const first = useNotifierStore();
    const second = useNotifierStore();
    expect(first).toBe(second);
    expect(first.store).toBe(notifierStore);
    expect(first.pollOnce).toBe(pollNotifierOnce);
    expect(first.ackOne).toBe(ackNotifierEvent);
    expect(first.ackAll).toBe(ackAllNotifierEvents);
    expect(first.loadPrefs).toBe(loadNotifierPrefs);
    expect(first.savePrefs).toBe(saveNotifierPrefs);
  });
});

describe("api/notifier client (via mocked fetchWithAuth)", () => {
  it("builds the events URL with cursor/limit/type/entity_kind/unread_only", async () => {
    const server = installServer();
    await fetchNotifierEvents({
      cursor: "a b",
      limit: 10,
      type: "pattern_breakout",
      entity_kind: "pattern",
      unread_only: true,
    });
    const url = server.calls[0].url;
    expect(url).toContain("/api/notifications/events?");
    expect(url).toContain("cursor=a+b");
    expect(url).toContain("limit=10");
    expect(url).toContain("type=pattern_breakout");
    expect(url).toContain("entity_kind=pattern");
    expect(url).toContain("unread_only=true");
  });

  it("parses payload_json text and coerces unknown severities defensively", async () => {
    installServer();
    mockFetchWithAuth.mockImplementation(async () =>
      jsonResponse({
        events: [
          serverEvent({ id: 7, severity: "banana", payload_json: "{\"score\":70}" }),
          serverEvent({ id: 8, severity: "high", payload_json: "{not json" }),
        ],
        unread_count: 1,
        next_cursor: "",
      }),
    );

    const result = await fetchNotifierEvents();

    expect(result.events[0].severity).toBe("info");
    expect(result.events[0].payload).toEqual({ score: 70 });
    expect(result.events[1].payload).toEqual({});
    expect(result.next_cursor).toBeNull();
    expect(result.unread_count).toBe(1);
  });

  it("rejects a malformed event row instead of fabricating a partial event", async () => {
    installServer();
    mockFetchWithAuth.mockImplementation(async () =>
      jsonResponse({
        events: [{ id: 1, event_type: "price_move_spike", entity_id: "RELIANCE" }],
        unread_count: 0,
        next_cursor: null,
      }),
    );

    await expect(fetchNotifierEvents()).rejects.toThrow(/malformed/);
  });

  it("posts ack-one and read-all with the plan bodies", async () => {
    const server = installServer();
    server.events = [serverEvent({ id: 7 }), serverEvent({ id: 9 })];

    await ackNotifierEventApi(7);
    const ackCall = server.calls.find((c) => c.url.includes("/events/7/read"));
    expect(ackCall?.method).toBe("POST");

    await ackAllNotifierEventsApi();
    const readAll = server.calls.find((c) => c.url.includes("/events/read-all"));
    expect(JSON.parse(readAll?.body ?? "{}")).toEqual({});

    await ackAllNotifierEventsApi(9);
    const readAllUpTo = server.calls.filter((c) => c.url.includes("/events/read-all"))[1];
    expect(JSON.parse(readAllUpTo?.body ?? "{}")).toEqual({ up_to_id: 9 });
  });

  it("reads the unread-count alias shape and normalizes the catalog", async () => {
    installServer();
    mockFetchWithAuth.mockImplementation(async (url: string) => {
      if (url.includes("/catalog")) {
        return jsonResponse({
          types: [
            { type: "pattern_breakout", label: "Pattern breakout", default_on: true, severity: "high" },
          ],
        });
      }
      return jsonResponse({ unread_count: 3, today_count: 1 });
    });

    await expect(fetchNotifierUnreadCount()).resolves.toEqual({ unread: 3, today_count: 1 });
    const catalog = await fetchNotifierCatalog();
    expect(catalog.types[0]).toMatchObject({
      event_type: "pattern_breakout",
      label: "Pattern breakout",
      default_enabled: true,
      severity: "high",
    });
  });

  it("saveNotifierPrefsApi PUTs exactly the canonical prefs keys", async () => {
    const server = installServer();
    const prefs: NotifierPrefs = {
      types: {},
      cooldown_scale: 1,
      telegram_chat_ref: null,
    };

    await saveNotifierPrefsApi(prefs);

    const put = server.calls.find((c) => c.method === "PUT");
    expect(JSON.parse(put?.body ?? "{}")).toEqual(prefs);
  });
});

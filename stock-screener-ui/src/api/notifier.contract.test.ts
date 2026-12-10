// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockFetchWithAuth, mockShowNotification } = vi.hoisted(() => ({
  mockFetchWithAuth: vi.fn(),
  mockShowNotification: vi.fn(),
}));

vi.mock("../state/auth", () => ({
  fetchWithAuth: (...args: unknown[]) => mockFetchWithAuth(...args),
  // The store now gates polling on an access token; contract polls are
  // authenticated by construction.
  getAccessToken: () => "test-token",
}));

vi.mock("@/ui/notifications", () => ({
  showNotification: (...args: unknown[]) => mockShowNotification(...args),
}));

import {
  ackAllNotifierEvents as ackAllNotifierEventsApi,
  ackNotifierEvent as ackNotifierEventApi,
  fetchNotifierCatalog,
  fetchNotifierEvents,
  fetchNotifierPrefs,
  fetchNotifierUnreadCount,
  saveNotifierPrefs as saveNotifierPrefsApi,
  type NotifierPrefs,
  type NotifierTypePref,
} from "./notifier";
import {
  __resetNotifierStore,
  ackAllNotifierEvents,
  ackNotifierEvent,
  loadMoreNotifierEvents,
  loadNotifierPrefs,
  notifierStore,
  pollNotifierOnce,
  saveNotifierPrefs,
} from "../state/notifierStore";

/**
 * Exact backend wire shapes, copied field-for-field from
 * `api/notifier/router.py` (EventOut/_event_dict, CatalogTypeOut,
 * PrefsOut/TypePrefOut, ReadOut/ReadAllOut) and `api/notifier/catalog.py`
 * (`catalog_types()`), NOT the legacy shapes used in notifierStore.test.ts
 * (payload_json string rows, wrapped prefs envelopes, `{type, default_on}`
 * catalog rows). Backend field notes that drive these fixtures:
 * events carry a parsed `payload` object and NO payload_json/dedupe_key/
 * user_id/updated_at keys; catalog rows use `id` + `default_severity`;
 * prefs are bare (unwrapped) with every type present and chat_ref masked.
 */
function backendEvent(overrides: Record<string, unknown> & { id: number }) {
  return {
    uuid: `uuid-${overrides.id}`,
    event_type: "pattern_breakout",
    entity_kind: "pattern",
    entity_id: "RELIANCE",
    symbol: "RELIANCE",
    sector: null,
    direction: "bullish",
    severity: "high",
    title: `Event ${overrides.id}`,
    body: "RELIANCE breakout confirmed",
    payload: {
      pattern_name: "Bullish Flag",
      timeframe: "1D",
      breakout_score: 72,
      breakout_level: 1460.5,
      pattern_id: null,
      previous_job_id: null,
      curr_job_id: "job-9",
    },
    source_job_id: "job-9",
    occurred_at: "2026-12-09T10:00:00+05:30",
    created_at: "2026-12-09T10:00:05+05:30",
    read: false,
    read_at: null as string | null,
    ...overrides,
  };
}

/** Router `_encode_cursor`: urlsafe-base64 of {"created_at": iso, "id": n}. */
function backendCursor(createdAtIso: string, id: number): string {
  const payload = JSON.stringify({ created_at: createdAtIso, id });
  return btoa(payload).replaceAll("+", "-").replaceAll("/", "_");
}

function backendCatalogBody() {
  return {
    types: [
      {
        id: "sector_turn_bullish",
        label: "Sector turned bullish",
        entity_kind: "sector",
        default_enabled: true,
        default_severity: "warning",
        description: "Sector signed turnover confirms a bullish sign.",
        thresholds: { confirm_ticks: 3, tick_sec: 30 },
      },
      {
        id: "index_move_spike",
        label: "Index move spike",
        entity_kind: "index",
        default_enabled: false,
        default_severity: "high",
        description: "Index change-percent moves at least 0.40% over 5 min.",
        thresholds: { move_5m_pct: 0.4 },
      },
      {
        id: "pattern_failed",
        label: "Pattern failed",
        entity_kind: "pattern",
        default_enabled: true,
        default_severity: "high",
        description: null,
        thresholds: null,
      },
    ],
  };
}

/**
 * Exact GET/PUT prefs response: `_default_prefs` overlaid with stored prefs
 * via `_prefs_out` — all catalog types present, toast only where the catalog
 * default is enabled+high (pattern_failed), chat_ref masked, never raw.
 */
function backendPrefsBody() {
  return {
    types: {
      sector_turn_bullish: { enabled: true, min_severity: "info", toast: false, telegram: false },
      index_move_spike: { enabled: false, min_severity: "info", toast: false, telegram: false },
      pattern_breakout: { enabled: true, min_severity: "info", toast: false, telegram: false },
      pattern_failed: { enabled: true, min_severity: "info", toast: true, telegram: false },
    },
    cooldown_scale: 2.5,
    telegram_chat_ref: "••••6789",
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

interface BackendServer {
  events: ReturnType<typeof backendEvent>[];
  olderEvents: ReturnType<typeof backendEvent>[];
  unread: number;
  todayCount: number;
  nextCursor: string | null;
  prefsBody: unknown;
  prefsPutResponse: unknown;
  catalogBody: unknown;
  calls: { url: string; method: string; body: string | null }[];
}

/** Stateful fake implementing the router's response shapes + read semantics. */
function installBackendServer(): BackendServer {
  const server: BackendServer = {
    events: [],
    olderEvents: [],
    unread: 0,
    todayCount: 0,
    nextCursor: null,
    prefsBody: backendPrefsBody(),
    prefsPutResponse: null,
    catalogBody: backendCatalogBody(),
    calls: [],
  };
  mockFetchWithAuth.mockImplementation(async (url: string, options?: RequestInit) => {
    const urlStr = String(url);
    const method = options?.method ?? "GET";
    const body = typeof options?.body === "string" ? options.body : null;
    server.calls.push({ url: urlStr, method, body });
    if (urlStr.includes("/events/read-all")) {
      const parsed = body ? (JSON.parse(body) as { up_to_id?: number }) : {};
      let acked = 0;
      for (const event of server.events) {
        if (!event.read && (parsed.up_to_id == null || event.id <= parsed.up_to_id)) {
          event.read = true;
          event.read_at = "2026-12-09T10:05:00+05:30";
          acked += 1;
        }
      }
      server.unread = server.events.filter((e) => !e.read).length;
      return jsonResponse({ acked });
    }
    const ackMatch = /\/events\/(\d+)\/read/.exec(urlStr);
    if (ackMatch && method === "POST") {
      const id = Number(ackMatch[1]);
      const event = server.events.find((e) => e.id === id);
      if (!event) return jsonResponse({ detail: "not_found" }, { status: 404 });
      event.read = true;
      event.read_at = "2026-12-09T10:05:00+05:30";
      server.unread = server.events.filter((e) => !e.read).length;
      return jsonResponse({ id, read: true, read_at: "2026-12-09T10:05:00+05:30" });
    }
    if (urlStr.includes("/unread-count")) {
      return jsonResponse({ unread: server.unread, today_count: server.todayCount });
    }
    if (urlStr.endsWith("/prefs") || urlStr.includes("/prefs?")) {
      if (method === "PUT") {
        return jsonResponse(server.prefsPutResponse ?? server.prefsBody);
      }
      return jsonResponse(server.prefsBody);
    }
    if (urlStr.includes("/catalog")) {
      return jsonResponse(server.catalogBody);
    }
    if (urlStr.includes("/notifications/events")) {
      const cursor = new URL(urlStr, "http://localhost").searchParams.get("cursor");
      if (cursor !== null) {
        return jsonResponse({
          events: server.olderEvents,
          unread_count: server.unread,
          next_cursor: null,
        });
      }
      return jsonResponse({
        events: server.events,
        unread_count: server.unread,
        next_cursor: server.nextCursor,
      });
    }
    return jsonResponse({ detail: "not found" }, { status: 404 });
  });
  return server;
}

beforeEach(() => {
  vi.useFakeTimers();
  __resetNotifierStore();
  mockFetchWithAuth.mockReset();
  mockShowNotification.mockReset();
});

afterEach(() => {
  __resetNotifierStore();
  vi.useRealTimers();
});

describe("backend-shaped events through the client parser", () => {
  it("parses EventOut rows: payload object (no payload_json key), read/read_at, nulls", async () => {
    const server = installBackendServer();
    server.events = [
      backendEvent({ id: 42 }),
      backendEvent({
        id: 41,
        event_type: "sector_turn_bullish",
        entity_kind: "sector",
        entity_id: "BANKING",
        symbol: null,
        sector: "BANKING",
        direction: "bullish",
        severity: "warning",
        title: "BANKING turned bullish",
        body: null,
        payload: {},
        source_job_id: null,
        read: true,
        read_at: "2026-12-09T09:31:00+05:30",
      }),
    ];
    server.unread = 7;
    server.nextCursor = backendCursor("2026-12-09T10:00:05+05:30", 41);

    const result = await fetchNotifierEvents({
      limit: 2,
      type: "pattern_breakout",
      entity_kind: "pattern",
      unread_only: true,
    });

    const url = server.calls[0].url;
    expect(url).toContain("/api/notifications/events?");
    expect(url).toContain("limit=2");
    expect(url).toContain("type=pattern_breakout");
    expect(url).toContain("entity_kind=pattern");
    expect(url).toContain("unread_only=true");

    expect(result.unread_count).toBe(7);
    expect(result.next_cursor).toBe(server.nextCursor);
    expect(result.events).toHaveLength(2);

    const [first, second] = result.events;
    expect(first).toMatchObject({
      id: 42,
      uuid: "uuid-42",
      event_type: "pattern_breakout",
      entity_kind: "pattern",
      entity_id: "RELIANCE",
      symbol: "RELIANCE",
      sector: null,
      direction: "bullish",
      severity: "high",
      title: "Event 42",
      body: "RELIANCE breakout confirmed",
      source_job_id: "job-9",
      occurred_at: "2026-12-09T10:00:00+05:30",
      created_at: "2026-12-09T10:00:05+05:30",
      read: false,
      read_at: null,
      // Keys the backend EventOut never sends are surfaced as null, never invented.
      dedupe_key: null,
      user_id: null,
      updated_at: null,
    });
    expect(first.payload).toEqual({
      pattern_name: "Bullish Flag",
      timeframe: "1D",
      breakout_score: 72,
      breakout_level: 1460.5,
      pattern_id: null,
      previous_job_id: null,
      curr_job_id: "job-9",
    });
    expect(JSON.parse(first.payload_json)).toEqual(first.payload);

    expect(second).toMatchObject({
      id: 41,
      event_type: "sector_turn_bullish",
      entity_kind: "sector",
      symbol: null,
      sector: "BANKING",
      severity: "warning",
      body: null,
      read: true,
      read_at: "2026-12-09T09:31:00+05:30",
    });
    expect(second.payload).toEqual({});
  });
});

describe("backend-shaped catalog through the client parser", () => {
  it("maps id->event_type and default_severity->severity, preserving enabled/description/thresholds", async () => {
    installBackendServer();

    const catalog = await fetchNotifierCatalog();

    expect(catalog.types).toHaveLength(3);
    expect(catalog.types[0]).toEqual({
      event_type: "sector_turn_bullish",
      label: "Sector turned bullish",
      entity_kind: "sector",
      severity: "warning",
      default_enabled: true,
      description: "Sector signed turnover confirms a bullish sign.",
      thresholds: { confirm_ticks: 3, tick_sec: 30 },
    });
    expect(catalog.types[1]).toMatchObject({
      event_type: "index_move_spike",
      label: "Index move spike",
      entity_kind: "index",
      severity: "high",
      default_enabled: false,
    });
    expect(catalog.types[2]).toMatchObject({
      event_type: "pattern_failed",
      severity: "high",
      default_enabled: true,
      description: null,
      thresholds: null,
    });
  });
});

describe("backend-shaped prefs/unread/ack through the client parser", () => {
  it("parses bare PrefsOut verbatim: explicit toast:false stays false, masked chat_ref preserved", async () => {
    installBackendServer();

    const prefs = await fetchNotifierPrefs();

    expect(prefs.cooldown_scale).toBe(2.5);
    expect(prefs.telegram_chat_ref).toBe("••••6789");
    expect(prefs.types.pattern_breakout).toEqual({
      enabled: true,
      min_severity: "info",
      toast: false,
      telegram: false,
    });
    expect(prefs.types.pattern_failed).toEqual({
      enabled: true,
      min_severity: "info",
      toast: true,
      telegram: false,
    });
    expect(prefs.types.index_move_spike.enabled).toBe(false);
  });

  it("parses UnreadCountOut {unread, today_count}", async () => {
    const server = installBackendServer();
    server.unread = 5;
    server.todayCount = 2;

    await expect(fetchNotifierUnreadCount()).resolves.toEqual({ unread: 5, today_count: 2 });
  });

  it("parses ReadOut {id, read, read_at} and posts {} to /events/{id}/read", async () => {
    const server = installBackendServer();
    server.events = [backendEvent({ id: 42 })];

    const ack = await ackNotifierEventApi(42);

    expect(ack).toEqual({ id: 42, read: true, read_at: "2026-12-09T10:05:00+05:30" });
    const call = server.calls.find((c) => c.url.includes("/events/42/read"));
    expect(call?.method).toBe("POST");
    expect(JSON.parse(call?.body ?? "{}")).toEqual({});
  });

  it("parses ReadAllOut {acked} for both {} and {up_to_id} requests", async () => {
    const server = installBackendServer();
    server.events = [backendEvent({ id: 1 }), backendEvent({ id: 2 }), backendEvent({ id: 3 })];

    await expect(ackAllNotifierEventsApi()).resolves.toEqual({ acked: 3 });
    const emptyCall = server.calls.find((c) => c.url.includes("/events/read-all"));
    expect(JSON.parse(emptyCall?.body ?? "{}")).toEqual({});

    server.events = [backendEvent({ id: 7 }), backendEvent({ id: 9 })];
    await expect(ackAllNotifierEventsApi(7)).resolves.toEqual({ acked: 1 });
    const upToCall = server.calls.filter((c) => c.url.includes("/events/read-all"))[1];
    expect(JSON.parse(upToCall?.body ?? "{}")).toEqual({ up_to_id: 7 });
  });
});

describe("store actions against exact backend shapes", () => {
  it("poll publishes parsed events, the opaque DESC cursor, and unread-count as authoritative", async () => {
    const server = installBackendServer();
    server.events = [
      backendEvent({ id: 42 }),
      backendEvent({ id: 41, severity: "warning", read: true, read_at: "2026-12-09T09:31:00+05:30" }),
    ];
    server.unread = 5;
    server.todayCount = 1;
    server.nextCursor = backendCursor("2026-12-09T10:00:05+05:30", 41);

    await pollNotifierOnce();

    expect(notifierStore.events.map((e) => e.id)).toEqual([42, 41]);
    expect(notifierStore.events[0].payload.pattern_name).toBe("Bullish Flag");
    expect(notifierStore.events[0].read).toBe(false);
    expect(notifierStore.events[1].read).toBe(true);
    expect(notifierStore.events[1].read_at).toBe("2026-12-09T09:31:00+05:30");
    expect(notifierStore.cursor).toBe(server.nextCursor);
    expect(notifierStore.unreadCount).toBe(5);
    expect(notifierStore.todayCount).toBe(1);
    expect(notifierStore.error).toBeNull();
  });

  it("honours backend prefs defaults for toasts: toast:false suppresses, toast:true fires", async () => {
    const server = installBackendServer();
    server.events = [backendEvent({ id: 1 })];
    server.unread = 1;

    await pollNotifierOnce();
    await loadNotifierPrefs();
    expect(notifierStore.prefs?.types.pattern_breakout.toast).toBe(false);

    // Backend default for pattern_breakout is toast:false (warning-tier default),
    // so even a high-severity arrival must stay badge-only.
    server.events = [backendEvent({ id: 2, title: "Quiet breakout" }), ...server.events];
    await pollNotifierOnce();
    expect(mockShowNotification).not.toHaveBeenCalled();

    // pattern_failed carries toast:true in the backend defaults.
    server.events = [
      backendEvent({
        id: 3,
        event_type: "pattern_failed",
        entity_kind: "pattern",
        title: "RELIANCE flag failed",
        severity: "high",
      }),
      ...server.events,
    ];
    await pollNotifierOnce();
    expect(mockShowNotification).toHaveBeenCalledTimes(1);
    expect(mockShowNotification.mock.calls[0][0]).toMatchObject({
      message: expect.stringContaining("RELIANCE flag failed"),
      color: "warning",
      autoClose: 8000,
    });
  });

  it("ackOne applies the exact ReadOut read_at and decrements unread", async () => {
    const server = installBackendServer();
    server.events = [backendEvent({ id: 42 }), backendEvent({ id: 41 })];
    server.unread = 2;

    await pollNotifierOnce();
    const ok = await ackNotifierEvent(41);

    expect(ok).toBe(true);
    const acked = notifierStore.events.find((e) => e.id === 41);
    expect(acked?.read).toBe(true);
    expect(acked?.read_at).toBe("2026-12-09T10:05:00+05:30");
    expect(notifierStore.events.find((e) => e.id === 42)?.read).toBe(false);
    expect(notifierStore.unreadCount).toBe(1);
  });

  it("ackAll returns the backend acked count and marks only covered events read", async () => {
    const server = installBackendServer();
    server.events = [backendEvent({ id: 3 }), backendEvent({ id: 2 }), backendEvent({ id: 1 })];
    server.unread = 3;

    await pollNotifierOnce();
    const acked = await ackAllNotifierEvents(2);

    expect(acked).toBe(2);
    expect(notifierStore.events.map((e) => e.read)).toEqual([false, true, true]);
    expect(notifierStore.unreadCount).toBe(1);
  });

  it("loadMore round-trips the opaque base64 cursor verbatim and appends the older DESC page", async () => {
    const server = installBackendServer();
    server.events = [backendEvent({ id: 42, created_at: "2026-12-09T10:00:05+05:30" })];
    server.olderEvents = [
      backendEvent({ id: 40, title: "Older event", created_at: "2026-12-09T09:00:00+05:30" }),
    ];
    server.unread = 1;
    server.nextCursor = backendCursor("2026-12-09T10:00:05+05:30", 42);

    await pollNotifierOnce();
    expect(notifierStore.cursor).toBe(server.nextCursor);

    const loaded = await loadMoreNotifierEvents();

    expect(loaded).toBe(true);
    expect(notifierStore.events.map((e) => e.id)).toEqual([42, 40]);
    expect(notifierStore.cursor).toBeNull();
    const pageCall = server.calls.filter((c) => c.url.includes("/notifications/events"))[1];
    expect(new URL(pageCall.url, "http://localhost").searchParams.get("cursor")).toBe(
      server.nextCursor,
    );
    expect(mockShowNotification).not.toHaveBeenCalled();
  });

  it("prefs roundtrip: masked chat_ref is echoed unchanged and the PUT body is exactly PrefsIn", async () => {
    const server = installBackendServer();
    server.unread = 4;
    server.todayCount = 1;
    const loaded = await loadNotifierPrefs();
    expect(loaded?.telegram_chat_ref).toBe("••••6789");

    server.prefsPutResponse = {
      types: {
        sector_turn_bullish: { enabled: true, min_severity: "info", toast: false, telegram: false },
        index_move_spike: { enabled: false, min_severity: "info", toast: false, telegram: false },
        pattern_breakout: { enabled: false, min_severity: "high", toast: true, telegram: false },
        pattern_failed: { enabled: true, min_severity: "info", toast: true, telegram: false },
      },
      cooldown_scale: 2.5,
      telegram_chat_ref: "••••6789",
    };

    const next: NotifierPrefs = {
      ...loaded!,
      types: {
        ...loaded!.types,
        pattern_breakout: { enabled: false, min_severity: "high", toast: true, telegram: false },
      },
    };
    const saved = await saveNotifierPrefs(next);

    expect(saved?.types.pattern_breakout).toEqual({
      enabled: false,
      min_severity: "high",
      toast: true,
      telegram: false,
    });
    expect(notifierStore.prefs?.telegram_chat_ref).toBe("••••6789");
    expect(notifierStore.unreadCount).toBe(4);
    expect(notifierStore.todayCount).toBe(1);

    const put = server.calls.find((c) => c.method === "PUT");
    expect(put?.url).toContain("/api/notifications/prefs");
    const body = JSON.parse(put?.body ?? "{}") as Record<string, unknown>;
    // PrefsIn is extra="forbid": exactly these top-level keys, and the masked
    // value must travel as-is (backend treats a masked echo as "unchanged").
    expect(Object.keys(body).sort()).toEqual(["cooldown_scale", "telegram_chat_ref", "types"]);
    expect(body.telegram_chat_ref).toBe("••••6789");
    expect(body.cooldown_scale).toBe(2.5);
    const sentTypes = body.types as Record<string, Record<string, unknown>>;
    for (const pref of Object.values(sentTypes)) {
      expect(Object.keys(pref).sort()).toEqual(["enabled", "min_severity", "telegram", "toast"]);
    }
  });

  it("saveNotifierPrefsApi never sends non-PrefsIn keys nested inside a type pref", async () => {
    const server = installBackendServer();
    // Runtime objects built from drawer rows carry {type, label} extras; the
    // backend TypePrefIn is extra="forbid", so any such key 422s the save.
    const prefs = {
      types: {
        pattern_breakout: {
          type: "pattern_breakout",
          label: "Pattern breakout",
          enabled: true,
          min_severity: "info",
          toast: false,
          telegram: false,
          bogus: 1,
        },
      },
      cooldown_scale: 1,
      telegram_chat_ref: null,
      bogus_top_level: true,
    } as unknown as NotifierPrefs;

    await saveNotifierPrefsApi(prefs);

    const put = server.calls.find((c) => c.method === "PUT");
    const body = JSON.parse(put?.body ?? "{}") as {
      types: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(body).sort()).toEqual(["cooldown_scale", "telegram_chat_ref", "types"]);
    expect(Object.keys(body.types.pattern_breakout).sort()).toEqual([
      "enabled",
      "min_severity",
      "telegram",
      "toast",
    ]);
  });

  it("saveNotifierPrefsApi omits null pref values entirely (server exclude_unset merge would write None)", async () => {
    const server = installBackendServer();
    // Runtime rows can carry explicit null despite the non-nullable TS type
    // (cast/drawer rows). Sending null puts None into the stored blob via
    // the backend exclude_unset merge, then TypePrefOut 500s on response.
    const prefs: NotifierPrefs = {
      types: {
        pattern_breakout: {
          enabled: null,
          min_severity: null,
          toast: null,
          telegram: null,
        } as unknown as NotifierTypePref,
        sector_turn_bullish: {
          enabled: null,
          min_severity: "warning",
          toast: null,
          telegram: false,
        } as unknown as NotifierTypePref,
      },
      cooldown_scale: 1,
      telegram_chat_ref: null,
    };

    await saveNotifierPrefsApi(prefs);

    const put = server.calls.find((c) => c.method === "PUT");
    const body = JSON.parse(put?.body ?? "{}") as {
      types: Record<string, Record<string, unknown>>;
    };
    expect(body.types.pattern_breakout).toEqual({});
    expect(Object.keys(body.types.pattern_breakout)).toEqual([]);
    expect(body.types.sector_turn_bullish).toEqual({ min_severity: "warning", telegram: false });
    expect(put?.body).not.toContain('"enabled":null');
    expect(put?.body).not.toContain('"toast":null');
  });

  it("saveNotifierPrefsApi omits undefined/absent pref keys (absent stays absent for backend merge)", async () => {
    const server = installBackendServer();
    const prefs = {
      types: {
        pattern_breakout: { enabled: true, min_severity: undefined, toast: undefined },
      },
      cooldown_scale: 1,
      telegram_chat_ref: null,
    } as unknown as NotifierPrefs;

    await saveNotifierPrefsApi(prefs);

    const put = server.calls.find((c) => c.method === "PUT");
    const body = JSON.parse(put?.body ?? "{}") as {
      types: Record<string, Record<string, unknown>>;
    };
    expect(body.types.pattern_breakout).toEqual({ enabled: true });
    expect(Object.keys(body.types.pattern_breakout)).toEqual(["enabled"]);
  });

  it("saveNotifierPrefsApi still sends explicit false and min_severity 'info' (no over-stripping)", async () => {
    const server = installBackendServer();
    const prefs: NotifierPrefs = {
      types: {
        pattern_breakout: { enabled: false, min_severity: "info", toast: false, telegram: false },
      },
      cooldown_scale: 1,
      telegram_chat_ref: null,
    };

    await saveNotifierPrefsApi(prefs);

    const put = server.calls.find((c) => c.method === "PUT");
    const body = JSON.parse(put?.body ?? "{}") as {
      types: Record<string, Record<string, unknown>>;
    };
    expect(body.types.pattern_breakout).toEqual({
      enabled: false,
      min_severity: "info",
      toast: false,
      telegram: false,
    });
  });
});

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFetchWithAuth } = vi.hoisted(() => ({ mockFetchWithAuth: vi.fn() }));

vi.mock("../state/auth", () => ({
  fetchWithAuth: (...args: unknown[]) => mockFetchWithAuth(...args),
}));

import {
  canonicalIndexName,
  fetchIndexAlerts,
  fetchNotifierEvents,
  indexAlertRequestItem,
  newIndexAlertId,
  parseIndexAlertsResponse,
  resetNotifierApiCache,
  saveIndexAlerts,
  type IndexAlert,
} from "./notifier";
import { ApiError } from "./apiError";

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

/** Exact `IndexAlertOut`/`IndexAlertsOut` shapes from api/notifier/router.py. */
function backendLevelItem(overrides: Record<string, unknown> = {}) {
  return {
    id: "level-1",
    index: "NIFTY",
    level: 24500.5,
    direction: "above",
    enabled: true,
    cooldown_sec: null,
    ...overrides,
  };
}

function backendMoveItem(overrides: Record<string, unknown> = {}) {
  return {
    id: "move-1",
    index: "BANKNIFTY",
    kind: "constituent_move",
    direction: "any",
    enabled: true,
    cooldown_sec: 900,
    threshold_pct: 0.5,
    window_min: 5,
    ...overrides,
  };
}

function levelAlert(overrides: Partial<IndexAlert> = {}): IndexAlert {
  return {
    id: "level-1",
    index: "NIFTY",
    kind: "level",
    level: 24500.5,
    direction: "above",
    enabled: true,
    cooldown_sec: null,
    threshold_pct: null,
    window_min: null,
    ...overrides,
  };
}

function moveAlert(overrides: Partial<IndexAlert> = {}): IndexAlert {
  return {
    id: "move-1",
    index: "NIFTY",
    kind: "constituent_move",
    level: null,
    direction: "any",
    enabled: true,
    cooldown_sec: null,
    threshold_pct: 0.5,
    window_min: 5,
    ...overrides,
  };
}

beforeEach(() => {
  mockFetchWithAuth.mockReset();
  resetNotifierApiCache();
});

describe("parseIndexAlertsResponse", () => {
  it("parses the backend GET payload with revision and both alert kinds", () => {
    const parsed = parseIndexAlertsResponse({
      items: [backendLevelItem(), backendMoveItem()],
      revision: "2026-12-22T10:00:00+05:30",
      base_revision: "2026-12-22T10:00:00+05:30",
    });

    expect(parsed.revision).toBe("2026-12-22T10:00:00+05:30");
    expect(parsed.base_revision).toBe("2026-12-22T10:00:00+05:30");
    expect(parsed.items).toEqual([
      {
        id: "level-1",
        index: "NIFTY",
        kind: "level",
        level: 24500.5,
        direction: "above",
        enabled: true,
        cooldown_sec: null,
        threshold_pct: null,
        window_min: null,
      },
      {
        id: "move-1",
        index: "BANKNIFTY",
        kind: "constituent_move",
        level: null,
        direction: "any",
        enabled: true,
        cooldown_sec: 900,
        threshold_pct: 0.5,
        window_min: 5,
      },
    ]);
  });

  it("is tolerant: unwraps envelopes, folds aliases, applies move defaults, drops bad rows", () => {
    const parsed = parseIndexAlertsResponse({
      value: {
        items: [
          backendLevelItem({
            id: "  level-alias  ",
            index: "^NSEI",
            direction: "up",
            extra: "ignored",
          }),
          backendMoveItem({
            id: "move-alias",
            index: "NSEBANK",
            kind: "constituent",
            direction: "below",
            threshold_pct: "0.75",
            window_min: "5",
          }),
          backendMoveItem({ id: "move-defaults", threshold_pct: undefined, window_min: undefined }),
          backendMoveItem({ id: "move-window", index: "NIFTY", window_min: 10, cooldown_sec: 5 }),
          backendLevelItem({ id: "bad-level", level: 0 }),
          backendLevelItem({ id: "bad-index", index: "SENSEX" }),
          backendLevelItem({ id: "level-alias" }),
          null,
          "nope",
        ],
        revision: "rev-1",
      },
    });

    expect(parsed.revision).toBe("rev-1");
    expect(parsed.items.map((item) => item.id)).toEqual([
      "level-alias",
      "move-alias",
      "move-defaults",
      "move-window",
    ]);
    expect(parsed.items[0]).toMatchObject({ index: "NIFTY", direction: "above" });
    expect(parsed.items[1]).toMatchObject({
      index: "BANKNIFTY",
      kind: "constituent_move",
      direction: "down",
      threshold_pct: 0.75,
      window_min: 5,
    });
    expect(parsed.items[2]).toMatchObject({ threshold_pct: 0.02, window_min: 5 });
    // Unsupported window and out-of-range cooldown read as the safe defaults.
    expect(parsed.items[3]).toMatchObject({ window_min: 5, cooldown_sec: null });
  });

  it("treats a missing items list as empty but rejects a non-array items field", () => {
    expect(parseIndexAlertsResponse({})).toEqual({
      items: [],
      revision: null,
      base_revision: null,
    });
    expect(() => parseIndexAlertsResponse({ items: "nope" })).toThrow(/items must be an array/);
    expect(() => parseIndexAlertsResponse(null)).toThrow(/expected an object/);
  });
});

describe("index alert client calls", () => {
  it("GETs /notifications/index-alerts and parses the response", async () => {
    mockFetchWithAuth.mockResolvedValue(
      jsonResponse({ items: [backendMoveItem()], revision: "rev-9", base_revision: "rev-9" }),
    );

    const result = await fetchIndexAlerts();

    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
    expect(String(mockFetchWithAuth.mock.calls[0][0])).toContain(
      "/api/notifications/index-alerts",
    );
    expect(result.items).toHaveLength(1);
    expect(result.revision).toBe("rev-9");
  });

  it("PUTs the canonical full list and returns the stored items", async () => {
    mockFetchWithAuth.mockResolvedValue(
      jsonResponse({
        items: [backendLevelItem(), backendMoveItem({ threshold_pct: 0.5 })],
        revision: "rev-2",
        base_revision: "rev-2",
      }),
    );

    const saved = await saveIndexAlerts(
      [levelAlert(), moveAlert({ threshold_pct: 0.5 })],
      { baseRevision: "rev-1" },
    );

    expect(saved.items).toHaveLength(2);
    const [url, init] = mockFetchWithAuth.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/notifications/index-alerts");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({
      items: [
        {
          id: "level-1",
          index: "NIFTY",
          direction: "above",
          enabled: true,
          cooldown_sec: null,
          level: 24500.5,
        },
        {
          id: "move-1",
          index: "NIFTY",
          direction: "any",
          enabled: true,
          cooldown_sec: null,
          kind: "constituent_move",
          threshold_pct: 0.5,
          window_min: 5,
        },
      ],
      base_revision: "rev-1",
    });
  });

  it("omits base_revision when the read had no revision", async () => {
    mockFetchWithAuth.mockResolvedValue(jsonResponse({ items: [] }));

    await saveIndexAlerts([], { baseRevision: null });

    const [, init] = mockFetchWithAuth.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ items: [] });
  });

  it("surfaces the backend error envelope as a typed ApiError, not raw JSON", async () => {
    mockFetchWithAuth.mockResolvedValue(
      jsonResponse(
        { detail: "invalid_alert_params", alert_id: "move-1", errors: ["direction must be any|up|down"] },
        { status: 422 },
      ),
    );

    const error = await saveIndexAlerts([moveAlert()]).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(422);
    expect((error as ApiError).message).toContain("direction must be any|up|down");
    expect((error as ApiError).message).not.toContain("{");
  });

  it("keeps the conflict status so callers can refetch on a stale revision", async () => {
    mockFetchWithAuth.mockResolvedValue(
      jsonResponse({ detail: "index_alerts_conflict", revision: "rev-new" }, { status: 409 }),
    );

    const error = await saveIndexAlerts([levelAlert()], { baseRevision: "rev-old" }).catch(
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(409);
    expect((error as ApiError).message).toContain("index_alerts_conflict");
  });

  it("does not revalidate a cached GET after a save cleared it", async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce(
        jsonResponse({ items: [] }, { headers: { ETag: '"v1"' } }),
      )
      .mockResolvedValueOnce(jsonResponse({ items: [] }))
      .mockResolvedValueOnce(jsonResponse({ items: [] }));

    await fetchIndexAlerts();
    await saveIndexAlerts([]);
    await fetchIndexAlerts();

    const thirdInit = mockFetchWithAuth.mock.calls[2][1] as RequestInit | undefined;
    expect(thirdInit?.headers).toBeUndefined();
  });

  it("caps the GET-ETag cache so paged event URLs cannot grow it forever", async () => {
    mockFetchWithAuth.mockResolvedValue(
      jsonResponse(
        { events: [], unread_count: 0, next_cursor: null },
        { headers: { ETag: '"v1"' } },
      ),
    );

    for (let i = 0; i <= 50; i++) {
      await fetchNotifierEvents({ cursor: `cursor-${i}` });
    }

    // Oldest URL was evicted: it revalidates from scratch.
    await fetchNotifierEvents({ cursor: "cursor-0" });
    const [, evictedInit] = mockFetchWithAuth.mock.calls.at(-1) as [string, RequestInit];
    expect(evictedInit.headers).toBeUndefined();

    // Most recent URL still revalidates with its stored ETag.
    await fetchNotifierEvents({ cursor: "cursor-50" });
    const [, recentInit] = mockFetchWithAuth.mock.calls.at(-1) as [string, RequestInit];
    expect(recentInit.headers).toEqual({ "If-None-Match": '"v1"' });
  });
});

describe("index alert helpers", () => {
  it("canonicalIndexName folds tickers and casing", () => {
    expect(canonicalIndexName("^nsei")).toBe("NIFTY");
    expect(canonicalIndexName("NSEBANK")).toBe("BANKNIFTY");
    expect(canonicalIndexName(" sensex ")).toBe("SENSEX");
    expect(canonicalIndexName(42)).toBeNull();
  });

  it("indexAlertRequestItem never sends kind-only fields on a level alert", () => {
    const row = indexAlertRequestItem(levelAlert({ threshold_pct: 1, window_min: 5 }));
    expect(row).not.toHaveProperty("kind");
    expect(row).not.toHaveProperty("threshold_pct");
    expect(row).not.toHaveProperty("window_min");
  });

  it("newIndexAlertId stays inside the backend's 36-char id cap", () => {
    expect(newIndexAlertId().length).toBeLessThanOrEqual(36);
  });
});

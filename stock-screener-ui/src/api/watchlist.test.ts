// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFetchWithAuth } = vi.hoisted(() => ({
  mockFetchWithAuth: vi.fn(),
}));

vi.mock("../state/auth", () => ({
  fetchWithAuth: (...args: unknown[]) => mockFetchWithAuth(...args),
}));

import {
  buildWatchlistPutBody,
  fetchWatchlist,
  isWatchlistConflictError,
  normalizeWatchRule,
  normalizeWatchlistItem,
  parseWatchlistResponse,
  resetWatchlistApiCache,
  saveWatchlist,
  WatchlistApiError,
  WatchlistConflictError,
  WatchlistUnavailableError,
  WatchlistValidationError,
  WATCHLIST_MAX_ALERTS,
  WATCHLIST_MAX_ALERTS_PER_SYMBOL,
  WATCHLIST_MAX_BYTES,
  WATCHLIST_MAX_ITEMS,
  type WatchlistItem,
} from "./watchlist";

/**
 * BACKEND.md §1.2/§3.1 wire shapes (W2 landed: `GET`/`PUT
 * /api/notifications/watchlist` in `api/notifier/router.py`):
 * `GET {items, revision}`, item `{id,symbol,market,alerts[]}`, rule
 * `{id,kind,enabled,cooldown_sec,severity_floor,telegram,params}` with
 * per-kind params; `PUT {items, base_revision?}`; 409
 * `{detail:"watchlist_conflict", revision:<current>}` (no items copy).
 * Phase A (`api/notifier/watch_rules.py`) admits `sma_cross` on `1D` only;
 * intraday frames get a loud 422 `invalid_alert_params` until Phase B.
 */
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

function lastCall(): { url: string; init: RequestInit } {
  const call = mockFetchWithAuth.mock.calls.at(-1);
  return { url: String(call?.[0]), init: (call?.[1] ?? {}) as RequestInit };
}

function putBody(): Record<string, unknown> {
  return JSON.parse(String(lastCall().init.body ?? "{}")) as Record<string, unknown>;
}

function validItem(overrides: Record<string, unknown> = {}) {
  return {
    id: "item-1",
    symbol: "RELIANCE",
    market: "india",
    alerts: [
      {
        id: "alert-1",
        kind: "price_above",
        enabled: true,
        cooldown_sec: 900,
        severity_floor: "high",
        telegram: false,
        params: { threshold: 2500, hysteresis_pct: 0.5 },
      },
    ],
    ...overrides,
  };
}

const EMPTY_OK = { items: [], revision: "rev-2" };

beforeEach(() => {
  resetWatchlistApiCache();
  mockFetchWithAuth.mockReset();
});

describe("fetchWatchlist GET parsing", () => {
  it("parses items/revision, fills BACKEND defaults, preserves explicit false/null", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse({
        revision: "2026-12-10T10:00:00.000001+05:30",
        items: [
          validItem({
            alerts: [
              {
                id: "a1",
                kind: "price_above",
                enabled: false,
                cooldown_sec: null,
                severity_floor: null,
                telegram: false,
                params: { threshold: 2500 },
              },
              {
                id: "a2",
                kind: "pct_move_day",
                enabled: true,
                cooldown_sec: 120,
                severity_floor: "warning",
                telegram: true,
                params: { threshold_pct: null },
              },
              {
                id: "a3",
                kind: "sma_cross",
                enabled: true,
                cooldown_sec: null,
                severity_floor: null,
                telegram: false,
                params: { timeframe: "5m", direction: "above" },
              },
            ],
          }),
        ],
      }),
    );

    const result = await fetchWatchlist();

    expect(lastCall().url).toContain("/api/notifications/watchlist");
    expect(lastCall().init.method).toBeUndefined();
    expect(result.revision).toBe("2026-12-10T10:00:00.000001+05:30");
    expect(result.items).toHaveLength(1);
    const [price, pct, sma] = result.items[0].alerts;
    expect(price).toEqual({
      id: "a1",
      kind: "price_above",
      enabled: false,
      cooldown_sec: null,
      severity_floor: null,
      telegram: false,
      params: { threshold: 2500, hysteresis_pct: 0 },
    });
    expect(pct.params).toEqual({ threshold_pct: null, direction: "any" });
    expect(sma.params).toEqual({
      period: 20,
      timeframe: "5m",
      direction: "above",
      hysteresis_pct: 0.1,
    });
  });

  it("tolerates malformed rows: bad items/alerts dropped, valid rows kept (never blanks the list)", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse({
        revision: null,
        items: [
          null,
          { id: "no-symbol" },
          { id: "bad-symbol", symbol: "BAD SYMBOL!", market: "india", alerts: [] },
          validItem({
            symbol: "reliance",
            alerts: [
              { id: "future", kind: "rsi_cross", enabled: true, params: { period: 14 } },
              { id: "no-threshold", kind: "price_below", enabled: true, params: {} },
              {
                id: "bad-pct",
                kind: "pct_move_5m",
                enabled: true,
                params: { direction: "sideways" },
              },
              {
                id: "flat",
                kind: "price_below",
                enabled: true,
                severity: "high",
                threshold: 1800,
              },
            ],
          }),
        ],
      }),
    );

    const result = await fetchWatchlist();

    expect(result.revision).toBeNull();
    expect(result.items).toHaveLength(1);
    expect(result.items[0].symbol).toBe("RELIANCE");
    expect(result.items[0].alerts).toEqual([
      {
        id: "flat",
        kind: "price_below",
        enabled: true,
        cooldown_sec: null,
        severity_floor: "high",
        telegram: false,
        params: { threshold: 1800, hysteresis_pct: 0 },
      },
    ]);
  });

  it("throws on a malformed top level instead of conflating failed with empty", async () => {
    expect(() => parseWatchlistResponse(null)).toThrow("expected an object");
    expect(() => parseWatchlistResponse({ items: "nope" })).toThrow("items must be an array");
    expect(() => parseWatchlistResponse({})).toThrow("items must be an array");

    mockFetchWithAuth.mockResolvedValueOnce(jsonResponse({ nope: 1 }));
    await expect(fetchWatchlist()).rejects.toThrow("items must be an array");
  });

  it("unwraps a user_configs envelope and a bare items array", () => {
    expect(
      parseWatchlistResponse({ value: { items: [validItem()], revision: "r1" } }).revision,
    ).toBe("r1");
    const bare = parseWatchlistResponse([validItem()]);
    expect(bare.items).toHaveLength(1);
    expect(bare.revision).toBeNull();
  });

  it("normalizeWatchlistItem/Rule drop malformed rows and normalize aliases", () => {
    expect(normalizeWatchlistItem(null)).toBeNull();
    expect(normalizeWatchlistItem({ symbol: "TCS" })).toBeNull();
    expect(normalizeWatchRule({ id: "x", kind: "rsi_cross", params: {} })).toBeNull();
    expect(normalizeWatchRule({ kind: "price_above", params: { threshold: 10 } })).toBeNull();
    expect(
      normalizeWatchRule({ id: "x", kind: "price_above", params: { threshold: 0 } }),
    ).toBeNull();
    expect(
      normalizeWatchRule({
        id: "s",
        kind: "sma_cross",
        params: { timeframe: "1d", direction: "below" },
      })?.params,
    ).toEqual({ period: 20, timeframe: "1D", direction: "below", hysteresis_pct: 0.1 });
    expect(
      normalizeWatchRule({
        id: "m1",
        kind: "pct_move_1m",
        params: { threshold_pct: 0.5, direction: "up" },
      }),
    ).toMatchObject({ kind: "pct_move_1m", params: { threshold_pct: 0.5, direction: "up" } });
    const putBody = buildWatchlistPutBody([
      {
        id: "item-1",
        symbol: "RELIANCE",
        market: "india",
        alerts: [
          {
            id: "m1",
            kind: "pct_move_1m",
            enabled: true,
            cooldown_sec: null,
            severity_floor: null,
            telegram: false,
            params: { threshold_pct: 0.5, direction: "down" },
          },
        ],
      },
    ]) as unknown as { items: { alerts: Record<string, unknown>[] }[] };
    expect(putBody.items[0].alerts[0]).toEqual({
      id: "m1",
      kind: "pct_move_1m",
      enabled: true,
      telegram: false,
      params: { threshold_pct: 0.5, direction: "down" },
    });
  });

  it("passes an AbortSignal through on GET", async () => {
    const controller = new AbortController();
    mockFetchWithAuth.mockResolvedValueOnce(jsonResponse({ items: [], revision: null }));
    await fetchWatchlist(controller.signal);
    expect(lastCall().init.signal).toBe(controller.signal);
  });
});

describe("saveWatchlist canonical PUT body", () => {
  it("rebuilds canonically: extras stripped at every level, null omitted, false/0 preserved, flat fields folded", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(jsonResponse(EMPTY_OK));
    const items = [
      {
        id: "item-1",
        symbol: "RELIANCE",
        market: "india",
        exchange: "NSE",
        added_at: "2026-01-01",
        alerts: [
          {
            id: "a1",
            kind: "price_above",
            enabled: false,
            cooldown_sec: 0,
            severity_floor: null,
            telegram: false,
            operator: ">=",
            label: "Above 2500",
            params: { threshold: 2500, hysteresis_pct: 0, timeframe: "5m", evil: true },
          },
          {
            id: "a2",
            kind: "pct_move_day",
            enabled: true,
            cooldown_sec: 900,
            severity: "high",
            telegram: true,
            bogus: 1,
            // Flat threshold_pct present but nested wins (3, not 4).
            threshold_pct: 4,
            params: { threshold_pct: 3, direction: "down", period: 20 },
          },
          {
            id: "a3",
            kind: "price_below",
            enabled: true,
            cooldown_sec: undefined,
            severity_floor: undefined,
            telegram: undefined,
            threshold: 900,
            timeframe: "5m",
            params: {},
          },
        ],
      },
    ] as unknown as WatchlistItem[];

    const result = await saveWatchlist(items, "rev-1");

    expect(result).toEqual({ items: [], revision: "rev-2" });
    expect(lastCall().url).toContain("/api/notifications/watchlist");
    expect(lastCall().init.method).toBe("PUT");
    expect(putBody()).toEqual({
      items: [
        {
          id: "item-1",
          symbol: "RELIANCE",
          market: "india",
          alerts: [
            {
              id: "a1",
              kind: "price_above",
              enabled: false,
              cooldown_sec: 0,
              telegram: false,
              params: { threshold: 2500, hysteresis_pct: 0 },
            },
            {
              id: "a2",
              kind: "pct_move_day",
              enabled: true,
              cooldown_sec: 900,
              severity_floor: "high",
              telegram: true,
              params: { threshold_pct: 3, direction: "down" },
            },
            {
              id: "a3",
              kind: "price_below",
              enabled: true,
              params: { threshold: 900 },
            },
          ],
        },
      ],
      base_revision: "rev-1",
    });
    expect(String(lastCall().init.body)).not.toContain('"severity_floor":null');
    expect(String(lastCall().init.body)).not.toContain("evil");
  });

  it("omits base_revision when null/undefined/empty (unguarded replace, BACKEND §3.1)", async () => {
    for (const revision of [null, undefined, ""] as const) {
      mockFetchWithAuth.mockResolvedValueOnce(jsonResponse(EMPTY_OK));
      await saveWatchlist([], revision);
      expect(putBody()).toEqual({ items: [] });
      expect(Object.keys(putBody())).toEqual(["items"]);
    }
    expect(buildWatchlistPutBody([], "rev-9")).toEqual({ items: [], base_revision: "rev-9" });
  });

  it("accepts an AbortSignal as the second argument (no base_revision)", async () => {
    const controller = new AbortController();
    mockFetchWithAuth.mockResolvedValueOnce(jsonResponse(EMPTY_OK));
    await saveWatchlist([], controller.signal);
    expect(lastCall().init.signal).toBe(controller.signal);
    expect(putBody()).toEqual({ items: [] });
  });

  it("sends pct null threshold_pct as absent (catalog default), not as null", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(jsonResponse(EMPTY_OK));
    const items = [
      validItem({
        alerts: [
          {
            id: "p1",
            kind: "pct_move_5m",
            enabled: true,
            cooldown_sec: null,
            severity_floor: null,
            telegram: false,
            params: { threshold_pct: null, direction: "any" },
          },
        ],
      }),
    ] as unknown as WatchlistItem[];
    await saveWatchlist(items);
    const body = putBody() as { items: { alerts: Record<string, unknown>[] }[] };
    expect(body.items[0].alerts[0]).toEqual({
      id: "p1",
      kind: "pct_move_5m",
      enabled: true,
      telegram: false,
      params: { direction: "any" },
    });
  });
});

describe("typed errors", () => {
  it("maps BACKEND 409 {detail:watchlist_conflict, revision} to WatchlistConflictError (no items copy sent)", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse({ detail: "watchlist_conflict", revision: "rev-9" }, { status: 409 }),
    );

    const error = await saveWatchlist([], "rev-1").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WatchlistConflictError);
    expect(isWatchlistConflictError(error)).toBe(true);
    const conflict = error as WatchlistConflictError;
    expect(conflict.status).toBe(409);
    expect(conflict.code).toBe("watchlist_conflict");
    expect(conflict.serverRevision).toBe("rev-9");
    expect(conflict.revision).toBe("rev-9");
    expect(conflict.serverItems).toBeNull();
    expect(conflict.message).toContain("changed elsewhere");
  });

  it("parses server items defensively when a 409 body carries them", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse(
        { detail: "watchlist_conflict", revision: "rev-10", items: [validItem()] },
        { status: 409 },
      ),
    );

    const error = await saveWatchlist([], "rev-1").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WatchlistConflictError);
    expect((error as WatchlistConflictError).serverItems).toHaveLength(1);
    expect((error as WatchlistConflictError).serverItems?.[0].symbol).toBe("RELIANCE");
  });

  it("409 with an unparseable body still surfaces a typed conflict with null revision/items", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(jsonResponse("not json at all", { status: 409 }));

    const error = await saveWatchlist([], "rev-1").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WatchlistConflictError);
    expect((error as WatchlistConflictError).serverRevision).toBeNull();
    expect((error as WatchlistConflictError).serverItems).toBeNull();
  });

  it("maps 422 detail codes to WatchlistValidationError with detail context", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse({ detail: "unknown_symbol", symbol: "NOPE" }, { status: 422 }),
    );

    const error = await saveWatchlist([validItem()] as unknown as WatchlistItem[]).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(WatchlistValidationError);
    const validation = error as WatchlistValidationError;
    expect(validation.status).toBe(422);
    expect(validation.detailCode).toBe("unknown_symbol");
    expect(validation.detailContext.symbol).toBe("NOPE");
    expect(validation.message).toContain("NOPE");
  });

  it("preserves invalid_alert_params errors and alert_id context", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse(
        {
          detail: "invalid_alert_params",
          alert_id: "a1",
          errors: ["threshold must be > 0"],
        },
        { status: 422 },
      ),
    );

    const error = await saveWatchlist([]).catch((e: unknown) => e);
    const validation = error as WatchlistValidationError;

    expect(validation).toBeInstanceOf(WatchlistValidationError);
    expect(validation.detailCode).toBe("invalid_alert_params");
    expect(validation.detailContext.alert_id).toBe("a1");
    expect(validation.errors).toEqual(["threshold must be > 0"]);
    expect(validation.message).toContain("threshold must be > 0");
  });

  it("maps a FastAPI validation-array 422 to WatchlistValidationError with msgs", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse({ detail: [{ msg: "items.0.id Field required" }] }, { status: 422 }),
    );

    const error = await saveWatchlist([]).catch((e: unknown) => e);
    const validation = error as WatchlistValidationError;

    expect(validation).toBeInstanceOf(WatchlistValidationError);
    expect(validation.detailCode).toBeNull();
    expect(validation.errors).toEqual(["items.0.id Field required"]);
  });

  it("maps 503 instruments_unavailable to a retryable WatchlistUnavailableError on PUT and GET", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse({ detail: "instruments_unavailable" }, { status: 503 }),
    );
    const putError = await saveWatchlist([]).catch((e: unknown) => e);
    expect(putError).toBeInstanceOf(WatchlistUnavailableError);
    expect((putError as WatchlistUnavailableError).retryable).toBe(true);
    expect((putError as WatchlistUnavailableError).status).toBe(503);

    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse({ detail: "instruments_unavailable" }, { status: 503 }),
    );
    const getError = await fetchWatchlist().catch((e: unknown) => e);
    expect(getError).toBeInstanceOf(WatchlistUnavailableError);
  });

  it("503 with Retry-After: 3 forwards retryAfterMs=3000 and stays retryable", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse(
        { detail: "instruments_unavailable" },
        { status: 503, headers: { "Retry-After": "3" } },
      ),
    );

    const error = await fetchWatchlist().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WatchlistUnavailableError);
    const unavailable = error as WatchlistUnavailableError;
    expect(unavailable.retryAfterMs).toBe(3000);
    expect(unavailable.retryable).toBe(true);
    expect(unavailable.status).toBe(503);
  });

  it("503 without a Retry-After header pins retryAfterMs to null", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse({ detail: "instruments_unavailable" }, { status: 503 }),
    );

    const error = await saveWatchlist([]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WatchlistUnavailableError);
    const unavailable = error as WatchlistUnavailableError;
    expect(unavailable.retryAfterMs).toBeNull();
    expect(unavailable.retryable).toBe(true);
  });

  it("other statuses surface as WatchlistApiError with the server sentence", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse({ detail: "database is on fire" }, { status: 500 }),
    );

    const error = await fetchWatchlist().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WatchlistApiError);
    expect(error).not.toBeInstanceOf(WatchlistConflictError);
    expect((error as WatchlistApiError).status).toBe(500);
    expect((error as WatchlistApiError).message).toBe("database is on fire");
  });
});

describe("GET ETag cache (notifier idiom)", () => {
  it("revalidates with If-None-Match and answers 304 from cache", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse({ items: [validItem()], revision: "rev-1" }, { headers: { ETag: '"v1"' } }),
    );
    const first = await fetchWatchlist();
    expect(first.revision).toBe("rev-1");

    mockFetchWithAuth.mockResolvedValueOnce(jsonResponse("", { status: 304 }));
    const second = await fetchWatchlist();

    expect(second).toEqual(first);
    const headers = lastCall().init.headers as Record<string, string>;
    expect(headers["If-None-Match"]).toBe('"v1"');
  });

  it("does not cache when the backend sends no ETag", async () => {
    mockFetchWithAuth.mockResolvedValue(jsonResponse({ items: [], revision: null }));
    await fetchWatchlist();
    await fetchWatchlist();
    expect(lastCall().init.headers).toBeUndefined();
  });

  it("a successful save clears the cache so the next GET cannot revalidate pre-save state", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse({ items: [], revision: "rev-1" }, { headers: { ETag: '"v1"' } }),
    );
    await fetchWatchlist();
    mockFetchWithAuth.mockResolvedValueOnce(jsonResponse(EMPTY_OK));
    await saveWatchlist([]);

    mockFetchWithAuth.mockResolvedValueOnce(jsonResponse({ items: [], revision: "rev-2" }));
    await fetchWatchlist();
    expect(lastCall().init.headers).toBeUndefined();
  });

  it("resetWatchlistApiCache forgets cached validators", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      jsonResponse({ items: [], revision: "rev-1" }, { headers: { ETag: '"v1"' } }),
    );
    await fetchWatchlist();
    resetWatchlistApiCache();

    mockFetchWithAuth.mockResolvedValueOnce(jsonResponse({ items: [], revision: "rev-1" }));
    await fetchWatchlist();
    expect(lastCall().init.headers).toBeUndefined();
  });

  it("304 with no cached result is a typed error, not a silent empty list", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(jsonResponse("", { status: 304 }));
    const error = await fetchWatchlist().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WatchlistApiError);
    expect((error as WatchlistApiError).status).toBe(304);
  });
});

describe("caps constants (BACKEND §1.4)", () => {
  it("exposes the single-source caps", () => {
    expect(WATCHLIST_MAX_ITEMS).toBe(100);
    expect(WATCHLIST_MAX_ALERTS_PER_SYMBOL).toBe(10);
    expect(WATCHLIST_MAX_ALERTS).toBe(200);
    expect(WATCHLIST_MAX_BYTES).toBe(65536);
  });
});

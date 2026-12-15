// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { runWalkForward } from "./walkforward";
import { setTokens } from "../state/auth";
import type { WalkForwardRequest, WalkForwardResponse } from "../types/walkforward";

// Real-path transport (no vi.mock of ../state/auth): runWalkForward delegates
// auth to fetchWithAuth, so stubbing global fetch + seeding a stored token is
// the only way to assert the Bearer header actually reaches the wire — the
// pattern src/state/auth.test.ts uses for fetchWithAuth itself.
const sampleResponse = { strategy: "orb", totals: { windows: 0 } } as WalkForwardResponse;

function mockFetchResponse(body: unknown, init: { ok?: boolean; status?: number } = {}) {
  // Real Response (not a partial cast): code under test reads only
  // ok/status/json, and ok derives from status — every call site pairs
  // ok:false with a 4xx/5xx status, so derivation matches the old mock.
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "Content-Type": "application/json" },
  });
}

function lastFetchCall() {
  const mockFetch = vi.mocked(fetch);
  const [url, options] = mockFetch.mock.calls[0] as [string, RequestInit];
  return { url, options };
}

function sentBody(): Record<string, unknown> {
  return JSON.parse(lastFetchCall().options.body as string);
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("runWalkForward", () => {
  it("POSTs a day-window request to /api/backtest/walkforward with the bearer token attached", async () => {
    setTokens("wfo-token", "wfo-refresh");
    vi.mocked(fetch).mockResolvedValue(mockFetchResponse(sampleResponse));

    const request: WalkForwardRequest = {
      strategy_id: "orb",
      symbols: ["NETWEB", "SBILIFE"],
      params: { or_minutes: 45 },
      days: 90,
      include_costs: true,
      train_days: 10,
      test_days: 5,
      step_days: 5,
    };
    const result = await runWalkForward(request);

    expect(result).toEqual(sampleResponse);
    const { url, options } = lastFetchCall();
    expect(url).toContain("/api/backtest/walkforward");
    expect(options.method).toBe("POST");
    const headers = options.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers.Authorization).toBe("Bearer wfo-token");
    expect(sentBody()).toEqual({
      strategy_id: "orb",
      symbols: ["NETWEB", "SBILIFE"],
      params: { or_minutes: 45 },
      days: 90,
      include_costs: true,
      train_days: 10,
      test_days: 5,
      step_days: 5,
    });
  });

  it("POSTs a bar-window request with exactly the bar triplet", async () => {
    setTokens("wfo-token", "wfo-refresh");
    vi.mocked(fetch).mockResolvedValue(mockFetchResponse(sampleResponse));

    await runWalkForward({
      strategy_id: "ema_cross",
      symbols: ["INFY"],
      train_bars: 100,
      test_bars: 50,
      step_bars: 50,
    });

    const body = sentBody();
    expect(body).toEqual({
      strategy_id: "ema_cross",
      symbols: ["INFY"],
      train_bars: 100,
      test_bars: 50,
      step_bars: 50,
    });
    expect(body).not.toHaveProperty("train_days");
  });

  it("sends no Authorization header when no token is stored", async () => {
    vi.mocked(fetch).mockResolvedValue(mockFetchResponse(sampleResponse));

    await runWalkForward({ symbols: ["INFY"], train_days: 10, test_days: 5, step_days: 5 });

    const headers = lastFetchCall().options.headers as Record<string, string>;
    expect(headers).not.toHaveProperty("Authorization");
    expect(headers["Content-Type"]).toBe("application/json");
  });

  it("throws the backend detail message on a non-2xx response", async () => {
    setTokens("wfo-token", "wfo-refresh");
    vi.mocked(fetch).mockResolvedValue(
      mockFetchResponse({ detail: "train/test/step must be complete" }, { ok: false, status: 400 }),
    );

    await expect(
      runWalkForward({ symbols: ["INFY"], train_days: 10, test_days: 5, step_days: 5 }),
    ).rejects.toThrow("train/test/step must be complete");
  });

  it("falls back to the error field, then to the status message", async () => {
    vi.mocked(fetch).mockResolvedValue(
      mockFetchResponse({ error: "walk-forward exploded" }, { ok: false, status: 500 }),
    );
    await expect(
      runWalkForward({ symbols: ["INFY"], train_days: 10, test_days: 5, step_days: 5 }),
    ).rejects.toThrow("walk-forward exploded");

    // Real Response with a non-JSON body: response.json() rejects, so the
    // helper keeps its generic status message (502 → ok:false by derivation).
    vi.mocked(fetch).mockResolvedValue(new Response("not json", { status: 502 }));
    await expect(
      runWalkForward({ symbols: ["INFY"], train_days: 10, test_days: 5, step_days: 5 }),
    ).rejects.toThrow("Walk-forward request failed (502)");
  });

  it("renders a FastAPI 422 validation array as 'field: msg' instead of [object Object]", async () => {
    setTokens("wfo-token", "wfo-refresh");
    vi.mocked(fetch).mockResolvedValue(
      mockFetchResponse(
        {
          detail: [
            {
              loc: ["body", "train_days"],
              msg: "Input should be a valid integer",
              type: "int_from_float",
              input: 2.5,
            },
            {
              loc: ["body", "test_days"],
              msg: "Input should be a valid integer",
              type: "int_from_float",
              input: 1.5,
            },
          ],
        },
        { ok: false, status: 422 },
      ),
    );

    await expect(
      runWalkForward({ symbols: ["INFY"], train_days: 2.5, test_days: 1.5, step_days: 5 }),
    ).rejects.toThrow(
      "train_days: Input should be a valid integer; test_days: Input should be a valid integer",
    );
  });

  it("never renders [object Object] for a non-string detail object", async () => {
    vi.mocked(fetch).mockResolvedValue(
      mockFetchResponse({ detail: { message: "nested failure" } }, { ok: false, status: 400 }),
    );
    await expect(
      runWalkForward({ symbols: ["INFY"], train_days: 10, test_days: 5, step_days: 5 }),
    ).rejects.toThrow("nested failure");

    vi.mocked(fetch).mockResolvedValue(
      mockFetchResponse({ detail: { unexpected: true } }, { ok: false, status: 400 }),
    );
    await expect(
      runWalkForward({ symbols: ["INFY"], train_days: 10, test_days: 5, step_days: 5 }),
    ).rejects.toThrow("Walk-forward request failed (400)");
  });

  it("renders the inner detail of a nested-object 503 body", async () => {
    vi.mocked(fetch).mockResolvedValue(
      mockFetchResponse(
        { detail: { code: "upstream_unavailable", detail: "Set UPSTOX_ANALYTICS_TOKEN to enable market data" } },
        { ok: false, status: 503 },
      ),
    );
    await expect(
      runWalkForward({ symbols: ["INFY"], train_days: 10, test_days: 5, step_days: 5 }),
    ).rejects.toThrow("Set UPSTOX_ANALYTICS_TOKEN to enable market data");
  });

  it("falls back to the status message when the error body has no detail/error", async () => {
    vi.mocked(fetch).mockResolvedValue(
      mockFetchResponse({}, { ok: false, status: 400 }),
    );
    await expect(
      runWalkForward({ symbols: ["INFY"], train_days: 10, test_days: 5, step_days: 5 }),
    ).rejects.toThrow("Walk-forward request failed (400)");
  });

  it("propagates a transport failure unchanged", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("Network error"));

    await expect(
      runWalkForward({ symbols: ["INFY"], train_days: 10, test_days: 5, step_days: 5 }),
    ).rejects.toThrow("Network error");
  });
});

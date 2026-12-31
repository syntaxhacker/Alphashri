// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "./apiError";
import { buildChartDepthUrl, fetchChartDepth, type ChartDepthResponse } from "./chartDepth";
import { AUTH_TOKEN_KEY } from "../state/session";

const DEPTH: ChartDepthResponse = {
  symbol: "RELIANCE",
  instrument_key: "NSE_EQ|INE002A01018",
  source: "upstox_v3_market_depth",
  as_of: "2026-12-30T14:45:00+05:30",
  latency_seconds: 1.2,
  delayed: false,
  delay_label: "live",
  market_state: "open",
  depth_levels: 5,
  bids: [{ price: 1488.5, quantity: 1200, orders: 14 }],
  asks: [{ price: 1488.6, quantity: 900, orders: 9 }],
  ltp: 1488.55,
  prev_close: 1475.0,
  total_buy_quantity: 1200,
  total_sell_quantity: 900,
  circuit_status: "none",
  cached: false,
  cache_age_seconds: 0,
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    headers: new Headers(),
  } as Response;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(AUTH_TOKEN_KEY, "test-bearer-token");
  fetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(DEPTH)));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("buildChartDepthUrl", () => {
  test("uppercases, trims and encodes the path symbol", () => {
    expect(buildChartDepthUrl("reliance")).toBe("/api/chart/depth/RELIANCE");
    expect(buildChartDepthUrl(" nse_eq|ine002a01018 ")).toBe(
      "/api/chart/depth/NSE_EQ%7CINE002A01018",
    );
    expect(buildChartDepthUrl("a/b c")).toBe("/api/chart/depth/A%2FB%20C");
  });
});

describe("fetchChartDepth", () => {
  test("sends bearer auth and returns the typed depth payload", async () => {
    await expect(fetchChartDepth("reliance")).resolves.toEqual(DEPTH);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("http://localhost:8765/api/chart/depth/RELIANCE");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      headers: { Authorization: "Bearer test-bearer-token" },
    });
  });

  test("rejects blank symbols without making a request", async () => {
    await expect(fetchChartDepth("  ")).rejects.toMatchObject({
      status: 400,
      message: "Chart depth requires a symbol",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("propagates structured 503 and 500 errors as typed ApiErrors", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        { detail: { code: "depth_upstream_unavailable", message: "Market depth feed is unavailable." } },
        503,
      ),
    );
    const err = await fetchChartDepth("RELIANCE").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 503,
      code: "depth_upstream_unavailable",
      message: "Market depth feed is unavailable.",
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: "Internal depth failure" }, 500));
    await expect(fetchChartDepth("RELIANCE")).rejects.toMatchObject({
      status: 500,
      kind: "server",
      message: "Internal depth failure",
    });
  });

  test("rejects malformed success bodies and network failures", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.reject(new SyntaxError("bad JSON")),
    } as Response);
    await expect(fetchChartDepth("RELIANCE")).rejects.toMatchObject({
      status: 200,
      message: "Failed to load chart depth response was not valid JSON",
    });

    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(fetchChartDepth("RELIANCE")).rejects.toThrow("Failed to fetch");
  });

  test("forwards AbortSignal to fetchWithAuth and propagates abort", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      expect(init.signal).toBe(controller.signal);
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    });

    await expect(fetchChartDepth("RELIANCE", controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

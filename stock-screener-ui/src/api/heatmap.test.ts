import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../state/auth", async () => (await import("./apiTestMocks")).fetchWithAuthModuleMock());

import { fetchHeatmapData, fetchHeatmapSectors, refreshHeatmapCache } from "./heatmap";
import { fetchWithAuth } from "../state/auth";

const HEATMAP_BASE = "http://localhost:8765/api/heatmap";

const mockedFetchWithAuth = vi.mocked(fetchWithAuth);

function okResponse(body: unknown, status = 200): Response {
  return { ok: true, status, json: async () => body } as unknown as Response;
}

function errorResponse(status: number, body: unknown): Response {
  return { ok: false, status, json: async () => body } as unknown as Response;
}

function mockFetchOnce(response: Partial<Response> & { json?: () => Promise<any> }) {
  const mock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({}),
    ...response,
  } as Response);
  vi.stubGlobal("fetch", mock);
  return mock;
}

function stockRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    symbol: "INFY",
    name: "Infosys",
    sector: "Technology",
    market_cap: 100,
    pe_ratio: 22,
    pb_ratio: 3,
    dividend_yield: 1,
    perf_1y: 12,
    roe: 18,
    high_52w: 200,
    low_52w: 100,
    price: 150,
    change_pct: 1,
    ...overrides,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  mockedFetchWithAuth.mockReset();
});

describe("fetchHeatmapData", () => {
  it("builds URL with min_pe, max_pe, sector, limit", async () => {
    const f = mockFetchOnce({ ok: true, json: async () => ({ stocks: [], count: 0, cached: false }) });
    await fetchHeatmapData(10, 30, "Technology", 100);
    const url = f.mock.calls[0][0] as string;
    expect(url).toContain(`${HEATMAP_BASE}/pe?`);
    expect(url).toContain("min_pe=10");
    expect(url).toContain("max_pe=30");
    expect(url).toContain("sector=Technology");
    expect(url).toContain("limit=100");
  });

  it("defaults limit to 500", async () => {
    const f = mockFetchOnce({ ok: true, json: async () => ({ stocks: [], count: 0, cached: false }) });
    await fetchHeatmapData();
    const url = f.mock.calls[0][0] as string;
    expect(url).toContain("limit=500");
  });

  it("omits undefined filters", async () => {
    const f = mockFetchOnce({ ok: true, json: async () => ({ stocks: [], count: 0, cached: false }) });
    await fetchHeatmapData(undefined, undefined, undefined, 200);
    const url = f.mock.calls[0][0] as string;
    expect(url).not.toContain("min_pe");
    expect(url).not.toContain("max_pe");
    expect(url).not.toContain("sector");
    expect(url).toContain("limit=200");
  });

  it("passes AbortSignal", async () => {
    const controller = new AbortController();
    const f = mockFetchOnce({ ok: true, json: async () => ({ stocks: [], count: 0, cached: false }) });
    await fetchHeatmapData(5, 10, undefined, 500, controller.signal);
    expect(f.mock.calls[0][1]).toMatchObject({ signal: controller.signal });
  });

  it("returns normalized stocks on success", async () => {
    const payload = { stocks: [stockRow()], count: 1, cached: true };
    mockFetchOnce({ ok: true, json: async () => payload });
    const result = await fetchHeatmapData();
    expect(result.stocks).toEqual([stockRow()]);
    expect(result.count).toBe(1);
    expect(result.cached).toBe(true);
  });

  it("normalizes NaN, Infinity, null and missing numeric fields to null", async () => {
    mockFetchOnce({
      ok: true,
      json: async () => ({
        stocks: [
          stockRow({
            market_cap: NaN,
            pe_ratio: null,
            pb_ratio: Infinity,
            dividend_yield: "not-a-number",
            perf_1y: -Infinity,
            roe: undefined,
            price: NaN,
            change_pct: null,
          }),
          null,
        ],
        count: 2,
        cached: false,
      }),
    });

    const result = await fetchHeatmapData();

    expect(result.stocks[0]).toEqual({
      symbol: "INFY",
      name: "Infosys",
      sector: "Technology",
      market_cap: null,
      pe_ratio: null,
      pb_ratio: null,
      dividend_yield: null,
      perf_1y: null,
      roe: null,
      high_52w: 200,
      low_52w: 100,
      price: null,
      change_pct: null,
    });
    // A null row must not crash the whole map.
    expect(result.stocks[1]).toMatchObject({ symbol: "", market_cap: null, price: null });
  });

  it("throws with detail from error body", async () => {
    mockFetchOnce({ ok: false, json: async () => ({ detail: "Bad request" }) } as any);
    await expect(fetchHeatmapData()).rejects.toThrow("Bad request");
  });

  it("unwraps a FastAPI detail object instead of rendering [object Object]", async () => {
    mockFetchOnce({
      ok: false,
      status: 503,
      json: async () => ({ detail: { code: "upstream", message: "TradingView unavailable" } }),
    } as any);

    const error = (await fetchHeatmapData().catch((e: Error) => e)) as Error;

    expect(error.message).toBe("TradingView unavailable");
    expect(error.message).not.toContain("[object Object]");
  });

  it("throws fallback when json lacks detail", async () => {
    mockFetchOnce({ ok: false, json: async () => ({}) } as any);
    await expect(fetchHeatmapData()).rejects.toThrow("Failed to fetch heatmap data");
  });

  it("throws fallback when json() rejects", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => { throw new Error("parse"); } } as unknown as Response));
    await expect(fetchHeatmapData()).rejects.toThrow("Failed to fetch heatmap data");
  });
});

describe("fetchHeatmapSectors", () => {
  it("calls /sectors with signal", async () => {
    const controller = new AbortController();
    const f = mockFetchOnce({ ok: true, json: async () => ({ sectors: [] }) });
    await fetchHeatmapSectors(controller.signal);
    expect(f.mock.calls[0][0]).toBe(`${HEATMAP_BASE}/sectors`);
    expect(f.mock.calls[0][1]).toMatchObject({ signal: controller.signal });
  });

  it("returns sectors", async () => {
    const data = { sectors: [{ name: "Tech", count: 10, avg_pe: 22 }] };
    mockFetchOnce({ ok: true, json: async () => data });
    const result = await fetchHeatmapSectors();
    expect(result).toEqual(data);
  });

  it("throws with detail on 401", async () => {
    mockFetchOnce({ ok: false, status: 401, statusText: "Unauthorized", json: async () => ({ detail: "Unauthorized" }) } as any);
    await expect(fetchHeatmapSectors()).rejects.toThrow("Unauthorized");
  });

  it("throws fallback on non-ok without detail", async () => {
    mockFetchOnce({ ok: false, json: async () => ({}) } as any);
    await expect(fetchHeatmapSectors()).rejects.toThrow("Failed to fetch sectors");
  });
});

describe("refreshHeatmapCache", () => {
  it("sends an authenticated POST to /refresh", async () => {
    mockedFetchWithAuth.mockResolvedValue(okResponse({ status: "ok", count: 10 }));
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const result = await refreshHeatmapCache();

    expect(mockedFetchWithAuth).toHaveBeenCalledWith(
      `${HEATMAP_BASE}/refresh`,
      expect.objectContaining({ method: "POST" }),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result).toEqual({ status: "ok", count: 10 });
  });

  it("throws on error with detail", async () => {
    mockedFetchWithAuth.mockResolvedValue(errorResponse(500, { detail: "Failed to refresh cache" }));
    await expect(refreshHeatmapCache()).rejects.toThrow("Failed to refresh cache");
  });

  it("passes signal", async () => {
    const controller = new AbortController();
    mockedFetchWithAuth.mockResolvedValue(okResponse({ status: "ok", count: 1 }));
    await refreshHeatmapCache(controller.signal);
    expect(mockedFetchWithAuth.mock.calls[0][1]).toMatchObject({ signal: controller.signal });
  });

  it("maps 401 to error envelope", async () => {
    mockedFetchWithAuth.mockResolvedValue(errorResponse(401, { detail: "Unauthorized" }));
    await expect(refreshHeatmapCache()).rejects.toThrow("Unauthorized");
  });
});

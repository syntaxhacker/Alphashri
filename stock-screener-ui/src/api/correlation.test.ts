import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../state/auth";
import { fetchCorrelation } from "./correlation";
import type { CorrelationResponse } from "./correlation";

const mockFetchWithAuth = vi.mocked(fetchWithAuth);

// Full B10 contract payload; typed so a missing/renamed field fails typecheck here.
function fullResponse(overrides: Partial<CorrelationResponse> = {}): CorrelationResponse {
  return {
    matrix: [
      [1, 0.5],
      [0.5, 1],
    ],
    symbols: ["RELIANCE", "TCS"],
    dropped_symbols: [],
    pair_counts: [
      [20, 20],
      [20, 20],
    ],
    method: "log-returns",
    cached: false,
    warning: null,
    normalized: {
      RELIANCE: [{ timestamp: "2024-01-01", value: 100 }],
      TCS: [{ timestamp: "2024-01-01", value: 200 }],
    },
    meta: { start_date: "2024-01-01", end_date: "2024-01-31", data_points: 20, timeframe: "daily" },
    ...overrides,
  };
}

function okResponse(body: CorrelationResponse): Response {
  return {
    ok: true,
    status: 200,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

describe("Correlation API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends POST with symbols, timeframe, period", async () => {
    mockFetchWithAuth.mockResolvedValue(okResponse(fullResponse({ matrix: [[1]], symbols: ["RELIANCE"], pair_counts: [[20]], normalized: {} })));

    await fetchCorrelation({
      symbols: ["RELIANCE"],
      timeframe: "daily",
      period: 30,
      period_unit: "days",
    });

    expect(mockFetchWithAuth).toHaveBeenCalledWith(
      expect.stringContaining("/api/correlation"),
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: expect.stringContaining('"symbols":["RELIANCE"]'),
      }),
    );
  });

  it("throws on non-ok response", async () => {
    // Error body is intentionally not a CorrelationResponse; only the partial
    // Response wrapper needs the unknown cast (repo-wide mock pattern).
    mockFetchWithAuth.mockResolvedValue({
      ok: false,
      status: 400,
      json: vi.fn().mockResolvedValue({ detail: "Invalid request" }),
    } as unknown as Response);

    await expect(
      fetchCorrelation({
        symbols: ["RELIANCE"],
        timeframe: "daily",
        period: 30,
        period_unit: "days",
      }),
    ).rejects.toThrow("Invalid request");
  });

  it("returns the full typed contract: matrix, symbols, dropped, pair_counts, method, cached, warning, normalized, meta", async () => {
    const response: CorrelationResponse = fullResponse({
      dropped_symbols: ["INFY"],
      warning: "INFY dropped: insufficient overlapping data",
      meta: { start_date: null, end_date: null, data_points: 0, timeframe: "daily" },
    });
    mockFetchWithAuth.mockResolvedValue(okResponse(response));

    const result = await fetchCorrelation({
      symbols: ["RELIANCE", "TCS", "INFY"],
      timeframe: "daily",
      period: 30,
      period_unit: "days",
    });

    expect(result).toEqual(response);
    expect(result.matrix).toEqual(response.matrix);
    expect(result.symbols).toEqual(response.symbols);
    expect(result.dropped_symbols).toEqual(["INFY"]);
    expect(result.pair_counts).toEqual(response.pair_counts);
    expect(result.method).toBe("log-returns");
    expect(result.cached).toBe(false);
    expect(result.warning).toBe("INFY dropped: insufficient overlapping data");
    expect(result.normalized).toEqual(response.normalized);
    expect(result.meta).toEqual(response.meta);
    expect(result.meta.timeframe).toBe("daily");
  });
});

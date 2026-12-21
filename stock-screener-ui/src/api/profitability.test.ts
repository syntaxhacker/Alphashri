import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../state/auth";
import { API_BASE } from "./config";
import { ApiError } from "./apiError";
import { fetchProfitability } from "./profitability";
import type { ProfitabilityResponse } from "../types/profitability";
import { errorResponse, okResponse } from "./apiTestMocks";

const mockedFetch = vi.mocked(fetchWithAuth);

function profitabilityResponse(): ProfitabilityResponse {
  return {
    weeks: 4,
    universe: "nifty500",
    as_of: "2026-12-19T15:30:00+05:30",
    cached: false,
    strategies: [
      {
        id: "orb",
        label: "ORB",
        trades: 10,
        win_rate: 60,
        net_pnl: 1234.5,
        expectancy: 12.3,
        profit_factor: 1.8,
        max_dd: -200,
        avg_hold_days: 1.5,
      },
    ],
    top_signals: [
      {
        symbol: "RELIANCE",
        strategy: "ORB",
        entry_date: "2026-12-18",
        entry: 100,
        exit: 110,
        net: 500,
      },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("fetchProfitability", () => {
  it("requests the default weeks/universe and returns the parsed report", async () => {
    const payload = profitabilityResponse();
    mockedFetch.mockResolvedValue(okResponse(payload));

    const result = await fetchProfitability();

    const url = new URL(String(mockedFetch.mock.calls[0][0]));
    expect(url.pathname).toBe("/api/reports/profitability");
    expect(url.searchParams.get("weeks")).toBe("4");
    expect(url.searchParams.get("universe")).toBe("nifty500");
    expect(mockedFetch.mock.calls[0][1]).toEqual({ signal: undefined });
    expect(result).toEqual(payload);
    expect(API_BASE).toBeTruthy();
  });

  it("passes custom weeks/universe and the AbortSignal through", async () => {
    const signal = new AbortController().signal;
    mockedFetch.mockResolvedValue(okResponse(profitabilityResponse()));

    await fetchProfitability(12, "nifty50", signal);

    const url = new URL(String(mockedFetch.mock.calls[0][0]));
    expect(url.searchParams.get("weeks")).toBe("12");
    expect(url.searchParams.get("universe")).toBe("nifty50");
    expect(mockedFetch.mock.calls[0][1]).toEqual({ signal });
  });

  it("throws a typed ApiError carrying the backend detail and status", async () => {
    mockedFetch.mockResolvedValue(errorResponse(500, { detail: "profitability down" }));

    const error = await fetchProfitability().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message).toBe("profitability down");
    expect((error as ApiError).status).toBe(500);
    expect((error as ApiError).kind).toBe("server");
  });

  it("falls back to the client message when the error body has no detail", async () => {
    mockedFetch.mockResolvedValue(errorResponse(503, {}));

    await expect(fetchProfitability()).rejects.toThrow(
      "Failed to fetch pattern profitability",
    );
  });

  it("wraps a transport failure in a network ApiError", async () => {
    mockedFetch.mockRejectedValue(new Error("Network down"));

    const error = await fetchProfitability().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message).toBe("Network down");
    expect((error as ApiError).kind).toBe("network");
  });

  it("propagates an abort with its own identity", async () => {
    const abortError = new Error("The operation was aborted");
    abortError.name = "AbortError";
    mockedFetch.mockRejectedValue(abortError);

    await expect(fetchProfitability()).rejects.toBe(abortError);
  });
});

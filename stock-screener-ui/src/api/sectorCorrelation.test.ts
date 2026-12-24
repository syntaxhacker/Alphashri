import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../state/auth";
import { __resetInFlightRequestsForTests } from "./requestDedupe";
import { fetchSectorCorrelation } from "./sectorCorrelation";

const mockedFetch = vi.mocked(fetchWithAuth);

beforeEach(() => {
  vi.clearAllMocks();
  __resetInFlightRequestsForTests();
});

afterEach(() => {
  __resetInFlightRequestsForTests();
});

describe("fetchSectorCorrelation", () => {
  it("fetches with market and lookback_days", async () => {
    const mockData = {
      sectors: [
        { sector: "IT", correlation: 0.8 },
        { sector: "Banks", correlation: 0.6 },
      ],
    };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => mockData,
    } as Response);

    const result = await fetchSectorCorrelation({ market: "india", lookback_days: 30 });

    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("market=india"),
    );
    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("lookback_days=30"),
    );
    expect(result).toEqual(mockData);
  });

  it("joins concurrent identical requests into one flight", async () => {
    const mockData = { sectors: [{ sector: "IT", correlation: 0.8 }] };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => mockData,
    } as Response);

    const [first, second] = await Promise.all([
      fetchSectorCorrelation({ market: "india", lookback_days: 30 }),
      fetchSectorCorrelation({ market: "india", lookback_days: 30 }),
    ]);

    expect(mockedFetch).toHaveBeenCalledTimes(1);
    expect(first).toEqual(mockData);
    expect(second).toEqual(mockData);
  });

  it("does not leak a failed flight into the next request for the same key", async () => {
    mockedFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ detail: "boom" }),
    } as Response);
    await expect(
      fetchSectorCorrelation({ market: "india", lookback_days: 30 }),
    ).rejects.toThrow("boom");

    const mockData = { sectors: [{ sector: "IT", correlation: 0.8 }] };
    mockedFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => mockData,
    } as Response);
    await expect(
      fetchSectorCorrelation({ market: "india", lookback_days: 30 }),
    ).resolves.toEqual(mockData);
    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });

  it("throws on non-ok response", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ detail: "API error" }),
    } as Response);

    await expect(
      fetchSectorCorrelation({ market: "india", lookback_days: 30 }),
    ).rejects.toThrow("API error");
  });

  it("throws with default message when no detail", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({}),
    } as Response);

    await expect(
      fetchSectorCorrelation({ market: "america", lookback_days: 60 }),
    ).rejects.toThrow("Failed to fetch sector correlation data");
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../state/auth";
import { fetchMarketConnections } from "./marketConnections";

const mockedFetch = vi.mocked(fetchWithAuth);

beforeEach(() => {
  vi.clearAllMocks();
});

const payload = { meta: {}, nodes: [], edges: [] };

describe("fetchMarketConnections", () => {
  it("requests the connections endpoint with min_shared=1 by default and no universe param", async () => {
    mockedFetch.mockResolvedValue({ ok: true, json: async () => payload } as Response);

    const result = await fetchMarketConnections();

    const [url, init] = mockedFetch.mock.calls[0]!;
    expect(url).toContain("/api/market/connections?min_shared=1");
    expect(url).not.toContain("universe=");
    expect(init).toEqual({ signal: undefined });
    expect(result).toEqual(payload);
  });

  it("appends universe=us when provided alongside min_shared", async () => {
    mockedFetch.mockResolvedValue({ ok: true, json: async () => payload } as Response);

    await fetchMarketConnections({ universe: "us" });

    const [url] = mockedFetch.mock.calls[0]!;
    expect(url).toContain("min_shared=1");
    expect(url).toContain("universe=us");
  });

  it("appends universe=all_equity when provided", async () => {
    mockedFetch.mockResolvedValue({ ok: true, json: async () => payload } as Response);

    await fetchMarketConnections({ universe: "all_equity", minShared: 3 });

    const [url] = mockedFetch.mock.calls[0]!;
    expect(url).toContain("min_shared=3");
    expect(url).toContain("universe=all_equity");
  });

  it("passes minShared and the abort signal through", async () => {
    const controller = new AbortController();
    mockedFetch.mockResolvedValue({ ok: true, json: async () => payload } as Response);

    await fetchMarketConnections({ minShared: 5, signal: controller.signal });

    const [url, init] = mockedFetch.mock.calls[0]!;
    expect(url).toContain("min_shared=5");
    expect(init).toEqual({ signal: controller.signal });
  });

  it("throws the server detail on a non-ok response", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: "connections unavailable" }),
    } as Response);

    await expect(fetchMarketConnections()).rejects.toThrow("connections unavailable");
  });

  it("falls back to the default message when the body has no detail", async () => {
    mockedFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) } as Response);

    await expect(fetchMarketConnections()).rejects.toThrow("Failed to fetch market connections");
  });
});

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

  it("passes USD cap fields through untouched (mcap_usd_b / shared_usd_b)", async () => {
    const usdPayload = {
      meta: { universe: "us" },
      nodes: [
        {
          id: "SP500",
          label: "S&P 500",
          kind: "index",
          members_count: 1,
          in_snapshot_count: 1,
          mcap_cr: null,
          empty: false,
          members: [{ symbol: "AAA", mcap_cr: null, mcap_usd_b: 40.5, sector: "Energy" }],
        },
      ],
      edges: [
        {
          source: "SP500",
          target: "NASDAQ100",
          pair: "index-index",
          shared_symbols: 1,
          shared_mcap_cr: null,
          shared_usd_b: 40.5,
          top_symbols: ["AAA"],
        },
      ],
    };
    mockedFetch.mockResolvedValue({ ok: true, json: async () => usdPayload } as Response);

    const result = await fetchMarketConnections({ universe: "us" });

    expect(result).toEqual(usdPayload);
    expect(result.nodes[0]!.members[0]!.mcap_usd_b).toBe(40.5);
    expect(result.edges[0]!.shared_usd_b).toBe(40.5);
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

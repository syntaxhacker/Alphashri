import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../state/auth";
import { fetchCatalystsToday, normalizeCatalystToday } from "./catalysts";

const mockedFetch = vi.mocked(fetchWithAuth);

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function americaPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    as_of: "2026-12-10T10:00:00-05:00",
    market_id: "america",
    market: {
      indices: [
        { id: "spx", label: "S&P 500", last: 6000, change_pct: 0.5 },
        { id: "ndx", label: "NASDAQ 100", last: 21000, change_pct: -0.2 },
      ],
      vix: 15.2,
    },
    sector: {
      id: "all",
      label: "MARKET",
      change_pct: 2.0,
      relative_strength_pct: 1.5,
      breadth: { advancing: 2, declining: 0, total: 2 },
    },
    available_sectors: [{ id: "all", label: "MARKET", count: 2 }],
    rows: [
      {
        symbol: "AAPL",
        name: "Apple Inc.",
        sector: "Technology",
        kind: "positioning",
        headline: null,
        source: null,
        source_url: null,
        first_seen: "2026-12-10T09:35:00-05:00",
        event_at: null,
        state: "confirmed",
        score: "medium",
        confidence: 0.5,
        move_pct: 2.5,
        rel_volume: 1.8,
        reasons: ["AAPL +2.50% today"],
        invalidates: ["MARKET gives back >1.5%"],
      },
    ],
    counts: { high: 0, medium: 1, low: 0, total: 1 },
    warnings: [],
    ...overrides,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function marketIdOf(result: any): unknown {
  return (
    result?.market_id ??
    result?.marketId ??
    result?.market?.market_id ??
    result?.market?.id ??
    null
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function indicesOf(result: any): unknown {
  const indices = result?.market?.indices;
  if (indices === null || indices === undefined) return null;
  const entries: Array<[string, unknown]> = Array.isArray(indices)
    ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
      indices.map((entry: any, index: number) => [String(index), entry] as [string, unknown])
    : Object.entries(indices as Record<string, unknown>);
  return entries.map(([, entry]) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const e = entry as any;
    return {
      id: e?.id ?? null,
      label: e?.label ?? null,
      last: e?.last ?? null,
      change_pct: e?.change_pct ?? e?.changePct ?? null,
    };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("normalizeCatalystToday (america)", () => {
  it("preserves market_id america and SPX/NDX indices with labels", () => {
    const result = normalizeCatalystToday(americaPayload());

    expect(marketIdOf(result)).toBe("america");
    expect(indicesOf(result)).toEqual([
      { id: "spx", label: "S&P 500", last: 6000, change_pct: 0.5 },
      { id: "ndx", label: "NASDAQ 100", last: 21000, change_pct: -0.2 },
    ]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((result.market as any)?.vix).toBe(15.2);
    expect(result.rows[0]?.symbol).toBe("AAPL");
    expect(result.sector?.relative_strength_pct).toBe(1.5);
  });
});

describe("fetchCatalystsToday (america)", () => {
  it('requests market=america for fetchCatalystsToday(signal, "all", "america")', async () => {
    mockedFetch.mockResolvedValue(jsonResponse(americaPayload()));
    const controller = new AbortController();

    const result = await fetchCatalystsToday(controller.signal, "all", "america");

    expect(mockedFetch).toHaveBeenCalledTimes(1);
    const url = String(mockedFetch.mock.calls[0][0]);
    expect(url).toContain("/api/catalysts/today?");
    expect(url).toContain("market=america");
    expect(url).toContain("sector=all");
    const options = mockedFetch.mock.calls[0][1] as RequestInit;
    expect(options.signal).toBe(controller.signal);
    expect(marketIdOf(result)).toBe("america");
    expect(indicesOf(result)).toEqual([
      { id: "spx", label: "S&P 500", last: 6000, change_pct: 0.5 },
      { id: "ndx", label: "NASDAQ 100", last: 21000, change_pct: -0.2 },
    ]);
  });

  it("still defaults to market=india when no market is given", async () => {
    mockedFetch.mockResolvedValue(
      jsonResponse({
        ...americaPayload(),
        market_id: "india",
        market: {
          nifty: { last: 25304.2, change_pct: 0.3 },
          sensex: { last: 82300, change_pct: 0.4 },
          vix: 16.31,
        },
      }),
    );

    await fetchCatalystsToday();

    expect(String(mockedFetch.mock.calls[0][0])).toContain("market=india");
  });
});

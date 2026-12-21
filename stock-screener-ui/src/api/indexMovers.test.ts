import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../state/auth";
import { API_BASE } from "./config";
import {
  fetchIndexMovers,
  fetchIndexMoversAll,
  type IndexMoverRow,
  type IndexMoversResponse,
} from "./indexMovers";
import { errorResponse, nonJsonErrorResponse, okResponse } from "./apiTestMocks";

const mockedFetch = vi.mocked(fetchWithAuth);

function mover(symbol: string, changePct: number): IndexMoverRow {
  return { symbol, ltp: 1000 + changePct, change_pct: changePct, volume: 12345 };
}

/** Backend order: gainers best->worst, losers mildest->worst (`losers[-n:]`). */
function moversPayload(): IndexMoversResponse {
  return {
    index: "NIFTY",
    as_of: "2026-12-19T15:30:00+05:30",
    stale: false,
    source: "upstox",
    gainers: [mover("BEST", 5), mover("MID", 3), mover("MILD", 1)],
    losers: [mover("MILD_LOSS", -1), mover("MID_LOSS", -3), mover("WORST", -5)],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("fetchIndexMovers", () => {
  it("requests the default 3 movers and returns the payload untouched", async () => {
    const payload = moversPayload();
    mockedFetch.mockResolvedValue(okResponse(payload));

    const result = await fetchIndexMovers("NIFTY");

    expect(String(mockedFetch.mock.calls[0][0])).toBe(
      `${API_BASE}/api/reports/movers?index=NIFTY&limit=3`,
    );
    expect(mockedFetch.mock.calls[0][1]).toEqual({ signal: undefined });
    expect(result).toEqual(payload);
  });

  it("preserves backend ordering: gainers best->worst, losers mildest->worst", async () => {
    // The UI renders the arrays as received; it must not re-sort or reverse
    // them. Losers are the worst n sliced from a descending list, so the
    // mildest loss comes first and the worst last.
    mockedFetch.mockResolvedValue(okResponse(moversPayload()));

    const result = await fetchIndexMovers("NIFTY", 3);

    expect(result.gainers.map((row) => row.change_pct)).toEqual([5, 3, 1]);
    expect(result.losers.map((row) => row.change_pct)).toEqual([-1, -3, -5]);
  });

  it("passes an explicit limit, index and AbortSignal through", async () => {
    const signal = new AbortController().signal;
    mockedFetch.mockResolvedValue(okResponse(moversPayload()));

    await fetchIndexMovers("SENSEX", 7, signal);

    expect(String(mockedFetch.mock.calls[0][0])).toBe(
      `${API_BASE}/api/reports/movers?index=SENSEX&limit=7`,
    );
    expect(mockedFetch.mock.calls[0][1]).toEqual({ signal });
  });

  it("fetchIndexMoversAll asks for limit=all", async () => {
    mockedFetch.mockResolvedValue(okResponse(moversPayload()));

    await fetchIndexMoversAll("NIFTY");

    expect(String(mockedFetch.mock.calls[0][0])).toBe(
      `${API_BASE}/api/reports/movers?index=NIFTY&limit=all`,
    );
  });

  it("maps the movers_unavailable envelope to the MOVERS_UNAVAILABLE sentinel", async () => {
    mockedFetch.mockResolvedValue(
      errorResponse(503, {
        detail: {
          code: "movers_unavailable",
          message: "Index movers are unavailable right now. Retry shortly.",
        },
      }),
    );

    await expect(fetchIndexMovers("NIFTY")).rejects.toThrow("MOVERS_UNAVAILABLE");
  });

  it("surfaces a string detail verbatim", async () => {
    mockedFetch.mockResolvedValue(errorResponse(500, { detail: "Index feed down" }));

    await expect(fetchIndexMovers("NIFTY")).rejects.toThrow("Index feed down");
  });

  it("does not map an unrelated structured code to the sentinel", async () => {
    mockedFetch.mockResolvedValue(
      errorResponse(500, { detail: { code: "something_else", message: "boom" } }),
    );

    await expect(fetchIndexMovers("NIFTY")).rejects.toThrow(
      "Failed to fetch NIFTY movers: 500",
    );
  });

  it("falls back to the status when the error body has no detail", async () => {
    mockedFetch.mockResolvedValue(errorResponse(503, {}));

    await expect(fetchIndexMovers("SENSEX")).rejects.toThrow(
      "Failed to fetch SENSEX movers: 503",
    );
  });

  it("falls back to the status when the error body is not JSON", async () => {
    mockedFetch.mockResolvedValue(nonJsonErrorResponse(502));

    await expect(fetchIndexMovers("NIFTY")).rejects.toThrow(
      "Failed to fetch NIFTY movers: 502",
    );
  });

  it("propagates a transport failure", async () => {
    mockedFetch.mockRejectedValue(new Error("Network error"));

    await expect(fetchIndexMovers("NIFTY")).rejects.toThrow("Network error");
  });
});

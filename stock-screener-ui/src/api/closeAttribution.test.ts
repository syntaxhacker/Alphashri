import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./config", () => ({
  API_BASE: "http://api.test",
}));

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../state/auth";
import {
  fetchCloseAttribution,
  type CloseAttributionResponse,
} from "./closeAttribution";

const mockedFetch = vi.mocked(fetchWithAuth);

const makeResponse = (
  overrides: Partial<CloseAttributionResponse> = {},
): CloseAttributionResponse => ({
  index: "NIFTY",
  date: "2026-12-18",
  window: "cas",
  window_label: "CAS",
  from_time: "15:29",
  to_time: "15:39",
  as_of: "2026-12-18T15:39:05+05:30",
  status: "available",
  message: null,
  stale: false,
  source: "NSE",
  weights_source: "NIFTY50_WEIGHTS",
  weights_available: true,
  index_ref: 24100,
  index_close: 24150.5,
  index_points: 50.5,
  index_change_pct: 0.21,
  attributed_points: 48.2,
  residual_points: 2.3,
  weight_coverage_pct: 100,
  coverage: { requested: 50, with_data: 50, missing: [] },
  rows: [
    {
      symbol: "HDFCBANK",
      ref_price: 1750,
      close_price: 1765,
      change_pct: 0.86,
      weight_pct: 8.5,
      contribution_points: 14.2,
    },
  ],
  ...overrides,
});

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("fetchCloseAttribution", () => {
  it("builds the URL with index, encoded date and window", async () => {
    mockedFetch.mockResolvedValue(jsonResponse(makeResponse()));

    await fetchCloseAttribution("NIFTY", { date: "2026-12-18", window: "15m" });

    expect(mockedFetch).toHaveBeenCalledWith(
      "http://api.test/api/reports/close-attribution?index=NIFTY&date=2026-12-18&window=15m",
      { signal: undefined },
    );
  });

  it("defaults window to cas and omits an empty date", async () => {
    mockedFetch.mockResolvedValue(jsonResponse(makeResponse({ index: "SENSEX" })));

    await fetchCloseAttribution("SENSEX", { date: "  " });

    expect(mockedFetch).toHaveBeenCalledWith(
      "http://api.test/api/reports/close-attribution?index=SENSEX&window=cas",
      { signal: undefined },
    );
  });

  it("encodes the date query parameter", async () => {
    mockedFetch.mockResolvedValue(jsonResponse(makeResponse()));

    await fetchCloseAttribution("NIFTY", { date: "2026/12/18" });

    const url = mockedFetch.mock.calls[0][0] as string;
    expect(url).toContain("date=2026%2F12%2F18");
  });

  it("passes the abort signal through and returns the parsed response", async () => {
    const response = makeResponse();
    mockedFetch.mockResolvedValue(jsonResponse(response));
    const controller = new AbortController();

    const result = await fetchCloseAttribution("NIFTY", undefined, controller.signal);

    expect(mockedFetch).toHaveBeenCalledWith(
      "http://api.test/api/reports/close-attribution?index=NIFTY&window=cas",
      { signal: controller.signal },
    );
    expect(result).toEqual(response);
  });

  it("maps the structured close_attribution_unavailable code", async () => {
    mockedFetch.mockResolvedValue(
      jsonResponse({ detail: { code: "close_attribution_unavailable", message: "no data" } }, 503),
    );

    await expect(fetchCloseAttribution("NIFTY")).rejects.toThrow("CLOSE_ATTRIBUTION_UNAVAILABLE");
  });

  it("surfaces a string detail from the error body", async () => {
    mockedFetch.mockResolvedValue(jsonResponse({ detail: "Session not found" }, 404));

    await expect(fetchCloseAttribution("NIFTY")).rejects.toThrow("Session not found");
  });

  it("falls back to a generic error when detail is missing or unparseable", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: vi.fn().mockRejectedValue(new Error("not json")),
    } as unknown as Response);

    await expect(fetchCloseAttribution("SENSEX")).rejects.toThrow(
      "Failed to fetch SENSEX close attribution: 500",
    );
  });

  it("falls back to a generic error for an object detail without the known code", async () => {
    mockedFetch.mockResolvedValue(jsonResponse({ detail: { code: "other" } }, 502));

    await expect(fetchCloseAttribution("NIFTY")).rejects.toThrow(
      "Failed to fetch NIFTY close attribution: 502",
    );
  });
});

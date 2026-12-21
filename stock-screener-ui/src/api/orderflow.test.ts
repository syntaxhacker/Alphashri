import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../state/auth";
import { API_BASE } from "./config";
import { ApiError } from "./apiError";
import {
  getOrderFlowSession,
  getOrderFlowStatus,
  isOrderFlowEmpty,
  startOrderFlow,
  stopOrderFlow,
  type OrderFlowEmpty,
  type OrderFlowPayload,
  type OrderFlowStatus,
} from "./orderflow";
import { errorResponse, okResponse } from "./apiTestMocks";

const mockedFetch = vi.mocked(fetchWithAuth);

function status(): OrderFlowStatus {
  return {
    running: true,
    symbol: "NIFTY",
    underlying: "NIFTY",
    contract: "NIFTY26DEC24000CE",
    broker_symbol: "NSE_FO|12345",
    expiry: "2026-12-24",
    feed: "upstox",
    date: "2026-12-19",
    started_at: "2026-12-19T09:15:00+05:30",
    last_tick: "2026-12-19T15:29:59+05:30",
    ticks: 1000,
    records: 500,
    last_error: null,
    file: "/data/orderflow/NIFTY.jsonl",
    market_open: true,
    capabilities: {
      depth_levels: 5,
      has_order_counts: true,
      prints: true,
      side_inferred: false,
      feed: "upstox",
    },
    sessions: [
      {
        date: "2026-12-19",
        symbol: "NIFTY",
        contract: "NIFTY26DEC24000CE",
        bytes: 1024,
        started_at: "2026-12-19T09:15:00+05:30",
      },
    ],
    underlyings: ["NIFTY", "BANKNIFTY"],
    data_root: "/data",
  };
}

function emptySession(): OrderFlowEmpty {
  return {
    live: false,
    session: null,
    symbol: "NIFTY",
    reason: "No live buffer or recorded file for today",
    market_open: false,
    capabilities: {
      depth_levels: 5,
      has_order_counts: false,
      prints: true,
      side_inferred: false,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("orderflow requests", () => {
  it("GETs the status endpoint and returns the payload verbatim", async () => {
    const payload = status();
    mockedFetch.mockResolvedValue(okResponse(payload));

    const result = await getOrderFlowStatus();

    expect(String(mockedFetch.mock.calls[0][0])).toBe(`${API_BASE}/api/orderflow/status`);
    expect(mockedFetch.mock.calls[0][1]).toBeUndefined();
    expect(result).toEqual(payload);
  });

  it("POSTs the start body as JSON", async () => {
    mockedFetch.mockResolvedValue(okResponse({ running: true }));

    const result = await startOrderFlow({
      underlying: "NIFTY",
      feed: "upstox",
      contract: "NIFTY26DEC24000CE",
    });

    expect(result).toEqual({ running: true });
    const [url, init] = mockedFetch.mock.calls[0];
    expect(String(url)).toBe(`${API_BASE}/api/orderflow/start`);
    expect(init).toMatchObject({ method: "POST" });
    expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({
      underlying: "NIFTY",
      feed: "upstox",
      contract: "NIFTY26DEC24000CE",
    });
  });

  it("POSTs stop with no body", async () => {
    mockedFetch.mockResolvedValue(okResponse({ running: false }));

    await stopOrderFlow();

    const [url, init] = mockedFetch.mock.calls[0];
    expect(String(url)).toBe(`${API_BASE}/api/orderflow/stop`);
    expect(init).toMatchObject({ method: "POST" });
    expect(init?.body).toBeUndefined();
  });

  it("sends session filters as query params and the signal as init", async () => {
    const signal = new AbortController().signal;
    const payload = emptySession();
    mockedFetch.mockResolvedValue(okResponse(payload));

    const result = await getOrderFlowSession({
      date: "2026-12-19",
      symbol: "NIFTY",
      include_series: false,
      minutes: 30,
      signal,
    });

    const url = new URL(String(mockedFetch.mock.calls[0][0]));
    expect(url.pathname).toBe("/api/orderflow/session");
    expect(url.searchParams.get("date")).toBe("2026-12-19");
    expect(url.searchParams.get("symbol")).toBe("NIFTY");
    // false is a real filter value, not an omitted one.
    expect(url.searchParams.get("include_series")).toBe("false");
    expect(url.searchParams.get("minutes")).toBe("30");
    expect(url.searchParams.has("signal")).toBe(false);
    expect(mockedFetch.mock.calls[0][1]).toEqual({ signal });
    expect(result).toEqual(payload);
  });

  it("omits init when no signal is given", async () => {
    mockedFetch.mockResolvedValue(okResponse(emptySession()));

    await getOrderFlowSession({ symbol: "NIFTY" });

    expect(mockedFetch.mock.calls[0][1]).toBeUndefined();
  });
});

describe("orderflow response and error handling", () => {
  it("throws a typed ApiError with the backend detail and status", async () => {
    mockedFetch.mockResolvedValue(errorResponse(503, { detail: "orderflow service down" }));

    const error = await getOrderFlowStatus().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message).toBe("orderflow service down");
    expect((error as ApiError).status).toBe(503);
    expect((error as ApiError).kind).toBe("server");
  });

  it("falls back to the status text when the error body has no detail", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 502,
      statusText: "Bad Gateway",
      json: async () => ({}),
    } as unknown as Response);

    await expect(getOrderFlowStatus()).rejects.toThrow("Request failed: Bad Gateway");
  });

  it("propagates a transport failure untouched", async () => {
    mockedFetch.mockRejectedValue(new Error("Network error"));

    await expect(getOrderFlowStatus()).rejects.toThrow("Network error");
  });

  it("reads an empty success body as {}", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => "",
    } as unknown as Response);

    await expect(getOrderFlowStatus()).resolves.toEqual({});
  });

  it("rejects a malformed success body with the endpoint label", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => "<html>bad gateway</html>",
    } as unknown as Response);

    await expect(getOrderFlowStatus()).rejects.toThrow(
      "GET /api/orderflow/status response was not valid JSON",
    );
  });
});

describe("isOrderFlowEmpty", () => {
  it("recognizes the empty envelope by its null session", () => {
    expect(isOrderFlowEmpty(emptySession())).toBe(true);
  });

  it("does not treat a live payload as empty", () => {
    const payload = {
      ...emptySession(),
      live: true,
      session: { last: 24000, volume: 10 },
    } as unknown as OrderFlowPayload;

    expect(isOrderFlowEmpty(payload)).toBe(false);
  });

  it("is false for null or undefined", () => {
    expect(isOrderFlowEmpty(null)).toBe(false);
    expect(isOrderFlowEmpty(undefined)).toBe(false);
  });
});

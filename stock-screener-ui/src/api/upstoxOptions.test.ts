import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../state/auth";
import {
  getUnderlyings,
  getExpiries,
  getOptionChain,
  getSpotPrice,
  getPositions,
  __resetPositionsAuthLatch,
} from "./upstoxOptions";
import { ApiError } from "./apiError";

const mockedFetch = vi.mocked(fetchWithAuth);

beforeEach(() => {
  vi.clearAllMocks();
  __resetPositionsAuthLatch();
});

describe("getUnderlyings", () => {
  it("fetches underlyings and extracts array", async () => {
    const underlyings = [
      { symbol: "NIFTY", name: "Nifty 50", instrument_key: "key1", lot_size: 25, tick_size: 0.05 },
    ];
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ underlyings }),
    } as Response);

    const result = await getUnderlyings();

    expect(result).toEqual(underlyings);
    expect(mockedFetch).toHaveBeenCalledWith(expect.stringContaining("/api/options/underlyings"));
  });

  it("returns empty array when underlyings not present", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({}),
    } as Response);

    const result = await getUnderlyings();

    expect(result).toEqual([]);
  });

  it("throws on non-ok response", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
    } as Response);

    await expect(getUnderlyings()).rejects.toThrow("Failed to fetch underlyings");
  });
});

describe("getExpiries", () => {
  it("includes underlying in URL path", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ expiries: [{ date: "2024-02-29" }] }),
    } as Response);

    await getExpiries("NIFTY");

    expect(mockedFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/options/expiries/NIFTY"),
    );
  });

  it("returns expiries array", async () => {
    const expiries = [
      { date: "2024-02-29", weekly: true, days_to_expiry: 10 },
      { date: "2024-03-28", weekly: false, days_to_expiry: 37 },
    ];
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ expiries }),
    } as Response);

    const result = await getExpiries("NIFTY");

    expect(result).toEqual(expiries);
  });

  it("returns empty array when expiries not present", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({}),
    } as Response);

    const result = await getExpiries("NIFTY");

    expect(result).toEqual([]);
  });

  it("throws on non-ok response", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
    } as Response);

    await expect(getExpiries("BAD")).rejects.toThrow("Failed to fetch expiries");
  });
});

describe("getOptionChain", () => {
  it("builds URL with underlying and expiry params", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ underlying: "NIFTY", chain: [] }),
    } as Response);

    await getOptionChain("NIFTY", "2024-02-29");

    const calledUrl = mockedFetch.mock.calls[0][0] as string;
    expect(calledUrl).toContain("/api/options/chain/NIFTY");
    expect(calledUrl).toContain("expiry=2024-02-29");
  });

  it("joins concurrent identical chain requests into one flight", async () => {
    const response = { underlying: "NIFTY", expiry: "2024-02-29", chain: [] };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => response,
    } as Response);

    const [first, second] = await Promise.all([
      getOptionChain("NIFTY", "2024-02-29"),
      getOptionChain("NIFTY", "2024-02-29"),
    ]);

    expect(mockedFetch).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
  });

  it("returns full option chain response", async () => {
    const response = {
      underlying: "NIFTY",
      expiry: "2024-02-29",
      spot: 22000,
      chain: [{ strike: 22000, ce: null, pe: null }],
    };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => response,
    } as Response);

    const result = await getOptionChain("NIFTY", "2024-02-29");

    expect(result).toEqual(response);
  });

  it("throws on non-ok response", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
    } as Response);

    await expect(getOptionChain("BAD", "2024-01-01")).rejects.toThrow(
      "Failed to fetch option chain",
    );
  });

  it("passes through quote depth, pop, atm_iv and per-strike pcr fields", async () => {
    const response = {
      status: "ok",
      underlying: "NIFTY",
      expiry: "2024-02-29",
      spot: 22000,
      chain: [
        {
          strike: 22000,
          pcr: 1.25,
          ce: {
            instrument_key: "key",
            trading_symbol: "NIFTY24000CE",
            strike_price: 22000,
            expiry: "2024-02-29",
            instrument_type: "CE",
            market_data: {
              ltp: 100, volume: 1000, oi: 5000, bid_price: 99, ask_price: 101,
              prev_oi: 4000, close_price: 98.5, bid_qty: 1125, ask_qty: 2150,
            },
            option_greeks: { delta: 0.5, gamma: 0.01, vega: 10, theta: -2, iv: 15, pop: 40.56 },
          },
          pe: null,
        },
      ],
      summary: {
        pcr: 1.1, max_pain: 22000, expected_move: null,
        total_ce_oi: 5000, total_pe_oi: 5500, dte: 7, atm_iv: 14.2,
      },
    };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => response,
    } as Response);

    const result = await getOptionChain("NIFTY", "2024-02-29");

    expect(result.chain[0].pcr).toBe(1.25);
    expect(result.chain[0].ce?.market_data?.close_price).toBe(98.5);
    expect(result.chain[0].ce?.market_data?.bid_qty).toBe(1125);
    expect(result.chain[0].ce?.market_data?.ask_qty).toBe(2150);
    expect(result.chain[0].ce?.option_greeks?.pop).toBe(40.56);
    expect(result.summary?.atm_iv).toBe(14.2);
  });
});

describe("getOptionChain backend nulls, oi_change and levels", () => {
  it("passes through null summary sentinels, per-leg oi_change and levels walls", async () => {
    const response = {
      status: "ok",
      underlying: "NIFTY",
      expiry: "2024-02-29",
      spot: 22000,
      chain: [
        {
          strike: 22000,
          ce: {
            instrument_key: "key",
            trading_symbol: "NIFTY22000CE",
            strike_price: 22000,
            expiry: "2024-02-29",
            instrument_type: "CE",
            oi_change: 1234,
            oi_change_pct: 12.5,
            market_data: {
              ltp: 100, volume: 1000, oi: 5000, bid_price: 99, ask_price: 101,
              prev_oi: 4000, oi_change: 1234, oi_change_pct: 12.5,
            },
            option_greeks: { delta: 0.5, gamma: 0.01, vega: 10, theta: -2, iv: 15 },
          },
          pe: {
            instrument_key: "key2",
            trading_symbol: "NIFTY22000PE",
            strike_price: 22000,
            expiry: "2024-02-29",
            instrument_type: "PE",
            oi_change: null,
            oi_change_pct: null,
            market_data: {
              ltp: 90, volume: 500, oi: 3000, bid_price: 89, ask_price: 91,
              prev_oi: 0, oi_change: null, oi_change_pct: null,
            },
            option_greeks: null,
          },
        },
      ],
      summary: {
        pcr: null, max_pain: null, expected_move: null,
        total_ce_oi: 5000, total_pe_oi: 3000, dte: 7, atm_iv: null,
      },
      levels: {
        call_walls: [{ strike: 22500, side: "above", strength: 0.4, oi: 9000 }],
        put_walls: [{ strike: 21500, side: "below", strength: 0.3, oi: 7000 }],
        max_pain: null,
      },
    };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => response,
    } as Response);

    const result = await getOptionChain("NIFTY", "2024-02-29");

    expect(result.summary?.pcr).toBeNull();
    expect(result.summary?.max_pain).toBeNull();
    expect(result.summary?.atm_iv).toBeNull();
    expect(result.chain[0].ce?.oi_change).toBe(1234);
    expect(result.chain[0].ce?.market_data?.oi_change_pct).toBe(12.5);
    expect(result.chain[0].pe?.oi_change).toBeNull();
    expect(result.chain[0].pe?.market_data?.oi_change).toBeNull();
    expect(result.levels?.call_walls?.[0]?.strike).toBe(22500);
    expect(result.levels?.put_walls?.[0]?.strike).toBe(21500);
    expect(result.levels?.max_pain).toBeNull();
  });
});

describe("getSpotPrice", () => {
  it("includes underlying in URL path", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ status: "success", underlying: "NIFTY", spot: 22000 }),
    } as Response);

    await getSpotPrice("NIFTY");

    expect(mockedFetch).toHaveBeenCalledWith(expect.stringContaining("/api/options/spot/NIFTY"));
  });

  it("returns spot price response", async () => {
    const response = { status: "success", underlying: "NIFTY", spot: 22000.5 };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => response,
    } as Response);

    const result = await getSpotPrice("NIFTY");

    expect(result).toEqual(response);
  });

  it("throws on non-ok response", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
    } as Response);

    await expect(getSpotPrice("BAD")).rejects.toThrow("Failed to fetch spot price");
  });
});

describe("structured error bodies", () => {
  it("getOptionChain surfaces the 503 credential message as a typed ApiError", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 503,
      headers: { get: () => null },
      json: async () => ({
        detail: {
          code: "upstox_credential_missing",
          detail: "Upstox analytics token is not configured. Set UPSTOX_ANALYTICS_TOKEN.",
        },
      }),
    } as unknown as Response);

    const err = await getOptionChain("NIFTY", "2026-03-26").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 503,
      code: "upstox_credential_missing",
      message: "Market data token not configured — set UPSTOX_ANALYTICS_TOKEN and restart",
    });
    expect((err as Error).message).not.toContain("{");
  });

  it("getUnderlyings surfaces a 404 not_fno body as plain words", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 404,
      headers: { get: () => null },
      json: async () => ({ code: "not_fno", detail: "Unknown underlying: RELIANCE" }),
    } as unknown as Response);

    const err = await getUnderlyings().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404, message: "Not an F&O underlying: RELIANCE" });
  });
});

describe("getPositions", () => {
  it("returns positions response", async () => {
    const response = {
      status: "success",
      positions: [{ instrument_key: "key", trading_symbol: "NIFTY24000CE", quantity: 50 }],
    };
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => response,
    } as Response);

    const result = await getPositions();

    expect(result).toEqual(response);
    expect(mockedFetch).toHaveBeenCalledWith(expect.stringContaining("/api/options/positions"));
  });

  it("throws on non-ok response", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
    } as Response);

    await expect(getPositions()).rejects.toThrow("Failed to fetch positions");
  });

  it("returns quiet empty positions on upstox_auth_required 401, with no console.error", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => null },
      json: async () => ({
        detail: { code: "upstox_auth_required", detail: "Upstox token expired or invalid." },
      }),
    } as unknown as Response);

    await expect(getPositions()).resolves.toEqual({ status: "ok", positions: [] });
    expect(consoleSpy).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("short-circuits repeat positions reads after an auth failure (no repeat 401)", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => null },
      json: async () => ({ detail: { code: "upstox_auth_required", detail: "expired" } }),
    } as unknown as Response);

    await getPositions();
    await getPositions();

    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });
});

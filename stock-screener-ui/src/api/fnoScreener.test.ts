// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, beforeEach } from "vitest";
import {
  buildFnoScreenerUrl,
  fetchFnoScreener,
  fnoIssueCode,
  fnoIssueMessage,
  FNO_PRESETS,
  FNO_PUT_PRESETS,
  type FnoScreenerCallPreset,
  type FnoScreenerPreset,
} from "./fnoScreener";
import { CREDENTIAL_MISSING_MESSAGE } from "./apiError";
import { fetchWithAuth } from "../state/auth";

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

const mockFetchWithAuth = vi.mocked(fetchWithAuth);

function mockResponse(ok: boolean, body: unknown, status = 200): Response {
  return {
    ok,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

const baseBody = {
  status: "ok",
  as_of: "2026-11-10T14:30:00+05:30",
  expiry: "2026-11-20",
  expiries: [],
  preset: "balanced",
  scanned: 0,
  matched: 0,
  stale: false,
  warnings: [],
  errors: [],
  rows: [],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("buildFnoScreenerUrl", () => {
  test("omits empty params and includes only provided values", () => {
    const url = buildFnoScreenerUrl({
      preset: "high_pop",
      expiry: "2026-11-20",
      limit: 25,
      max_cost: 10000,
      min_pop: 60,
    });
    expect(url).toContain("/api/options/screener?");
    expect(url).toContain("preset=high_pop");
    expect(url).toContain("expiry=2026-11-20");
    expect(url).toContain("limit=25");
    expect(url).toContain("max_cost=10000");
    expect(url).toContain("min_pop=60");
    expect(url).not.toContain("min_volume");
    expect(url).not.toContain("otm_min");
    expect(url).not.toContain("otm_max");
    expect(url).not.toContain("refresh");
  });

  test("omits empty values entirely", () => {
    const url = buildFnoScreenerUrl({
      expiry: "",
      preset: "" as unknown as FnoScreenerPreset,
      limit: undefined,
      max_cost: undefined,
      min_pop: undefined,
      min_volume: undefined,
      otm_min: undefined,
      otm_max: undefined,
      refresh: false,
    });
    const search = url.split("?")[1];
    expect(search).toBe("");
    expect(url).not.toContain("expiry");
    expect(url).not.toContain("preset");
    expect(url).not.toContain("limit");
    expect(url).not.toContain("max_cost");
    expect(url).not.toContain("min_pop");
    expect(url).not.toContain("refresh");
  });

  test("omits NaN numbers and empty arrays/lists", () => {
    const url = buildFnoScreenerUrl({ max_cost: Number.NaN, min_pop: Number.NaN });
    expect(url).not.toContain("max_cost");
    expect(url).not.toContain("min_pop");
  });

  test("sends min_cost and max_pop when provided, including 0", () => {
    const url = buildFnoScreenerUrl({ min_cost: 2000, max_pop: 80 });
    expect(url).toContain("min_cost=2000");
    expect(url).toContain("max_pop=80");
    const zeroParams = new URLSearchParams(
      buildFnoScreenerUrl({ min_cost: 0, max_pop: 0 }).split("?")[1],
    );
    expect(zeroParams.get("min_cost")).toBe("0");
    expect(zeroParams.get("max_pop")).toBe("0");
  });

  test("omits min_cost and max_pop when undefined or NaN", () => {
    expect(buildFnoScreenerUrl({})).not.toContain("min_cost");
    expect(buildFnoScreenerUrl({})).not.toContain("max_pop");
    const url = buildFnoScreenerUrl({ min_cost: Number.NaN, max_pop: Number.NaN });
    expect(url).not.toContain("min_cost");
    expect(url).not.toContain("max_pop");
  });

  test("includes side=put when a side is provided", () => {
    expect(buildFnoScreenerUrl({ side: "put" })).toContain("side=put");
    expect(buildFnoScreenerUrl({ side: "call", preset: "put_momentum" })).toContain("side=call");
  });

  test("omits side when it is undefined", () => {
    const url = buildFnoScreenerUrl({ preset: "balanced", side: undefined });
    expect(url).not.toContain("side=");
    expect(url.split("?")[1]).toBe("preset=balanced");
  });

  test("includes symbol only when non-empty after trim", () => {
    expect(buildFnoScreenerUrl({ symbol: "RELIANCE" })).toContain("symbol=RELIANCE");
    const parsed = new URLSearchParams(buildFnoScreenerUrl({ symbol: "  TCS " }).split("?")[1]);
    expect(parsed.get("symbol")).toBe("TCS");
    expect(buildFnoScreenerUrl({})).not.toContain("symbol=");
    expect(buildFnoScreenerUrl({ symbol: "   " })).not.toContain("symbol=");
    expect(buildFnoScreenerUrl({ symbol: "" })).not.toContain("symbol=");
  });

  test("sends refresh=true only when refresh is set", () => {
    expect(buildFnoScreenerUrl({ refresh: true })).toContain("refresh=true");
    expect(buildFnoScreenerUrl({ refresh: false })).not.toContain("refresh");
    expect(buildFnoScreenerUrl({})).not.toContain("refresh");
  });

  test("encodes expiry with special characters", () => {
    const url = buildFnoScreenerUrl({ expiry: "2026-11-20 & weekly" });
    const parsed = new URLSearchParams(url.split("?")[1]);
    expect(parsed.get("expiry")).toBe("2026-11-20 & weekly");
    expect(parsed.get("preset")).toBeNull();
  });
});

describe("FNO_PRESETS", () => {
  test("covers all five presets with label + description", () => {
    const names = [
      "cheap_momentum",
      "max_torque",
      "balanced",
      "high_pop",
      "breakout",
    ] satisfies FnoScreenerCallPreset[];
    for (const name of names) {
      expect(FNO_PRESETS[name].label).toBeTruthy();
      expect(FNO_PRESETS[name].description).toBeTruthy();
    }
  });
});

describe("FNO_PUT_PRESETS", () => {
  test("covers the four put presets with their exact labels", () => {
    const expected = {
      put_momentum: "Put Momentum",
      put_breakdown: "Put Breakdown",
      put_value: "Cheap IV",
      put_high_pop: "High POP",
    } as const;
    expect(Object.keys(FNO_PUT_PRESETS).sort()).toEqual(Object.keys(expected).sort());
    for (const name of Object.keys(expected) as Array<keyof typeof expected>) {
      expect(FNO_PUT_PRESETS[name].label).toBe(expected[name]);
      expect(FNO_PUT_PRESETS[name].description).toBeTruthy();
    }
  });

  test("does not alter the call presets", () => {
    expect(Object.keys(FNO_PRESETS).sort()).toEqual(
      ["balanced", "breakout", "cheap_momentum", "high_pop", "max_torque"].sort(),
    );
  });
});

describe("fetchFnoScreener", () => {
  test("calls fetchWithAuth with the built URL and returns parsed JSON", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(mockResponse(true, baseBody));
    const result = await fetchFnoScreener({ preset: "balanced", max_cost: 5000 });
    expect(result).toEqual(baseBody);
    const calledUrl = mockFetchWithAuth.mock.calls[0][0] as string;
    expect(calledUrl).toContain("/api/options/screener?");
    expect(calledUrl).toContain("preset=balanced");
    expect(calledUrl).toContain("max_cost=5000");
    expect(mockFetchWithAuth.mock.calls[0][1]?.signal).toBeUndefined();
  });

  test("omits empty params in the fetch URL", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(mockResponse(true, baseBody));
    await fetchFnoScreener({});
    const calledUrl = mockFetchWithAuth.mock.calls[0][0] as string;
    expect(calledUrl).not.toContain("expiry");
    expect(calledUrl).not.toContain("preset");
    expect(calledUrl).not.toContain("limit");
  });

  test("throws the server detail on !ok", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(mockResponse(false, { detail: "unknown preset" }, 400));
    await expect(fetchFnoScreener({ preset: "nope" as never })).rejects.toThrow("unknown preset");
  });

  test("throws HTTP status when no detail is present", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(mockResponse(false, {}, 502));
    await expect(fetchFnoScreener({})).rejects.toThrow("502");
  });

  test("forwards AbortSignal via init", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(mockResponse(true, baseBody));
    const controller = new AbortController();
    await fetchFnoScreener({}, { signal: controller.signal });
    expect(mockFetchWithAuth.mock.calls[0][1]).toMatchObject({ signal: controller.signal });
  });

  test("normalizes a single-quoted serialized error and keeps the backend code", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      mockResponse(true, {
        ...baseBody,
        errors: [
          {
            symbol: "",
            stage: "auth",
            error:
              "{'code': 'upstox_credential_missing', 'detail': 'Upstox credential not configured'}",
          },
        ],
      }),
    );

    const result = await fetchFnoScreener({});
    expect(fnoIssueCode(result.errors[0])).toBe("upstox_credential_missing");
    expect(fnoIssueMessage(result.errors[0])).toBe(CREDENTIAL_MISSING_MESSAGE);
    expect(fnoIssueMessage(result.errors[0]).startsWith("{")).toBe(false);
  });

  test("normalizes JSON-serialized warnings and object entries to prose", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      mockResponse(true, {
        ...baseBody,
        warnings: [
          '{"code": "not_fno", "detail": "Unknown underlying: XYZ"}',
          { code: "rate_limited", message: "Slow down" },
        ],
      }),
    );

    const result = await fetchFnoScreener({});
    expect(fnoIssueCode(result.warnings[0])).toBe("not_fno");
    expect(fnoIssueMessage(result.warnings[0])).toBe("Not an F&O underlying: XYZ");
    expect(fnoIssueMessage(result.warnings[1])).toBe("Slow down");
    for (const warning of result.warnings) {
      expect(fnoIssueMessage(warning).startsWith("{")).toBe(false);
    }
  });

  test("never surfaces a raw serialized object when parsing fails", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      mockResponse(true, { ...baseBody, errors: ["{not really an object"] }),
    );

    const result = await fetchFnoScreener({});
    expect(fnoIssueMessage(result.errors[0]).startsWith("{")).toBe(false);
  });

  test("extracts a structured detail object safely on !ok", async () => {
    mockFetchWithAuth.mockResolvedValueOnce(
      mockResponse(
        false,
        { detail: { code: "upstox_credential_missing", detail: "Upstox credential not configured" } },
        401,
      ),
    );
    await expect(fetchFnoScreener({})).rejects.toThrow(CREDENTIAL_MISSING_MESSAGE);
  });
});

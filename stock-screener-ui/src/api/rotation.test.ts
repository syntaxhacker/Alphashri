import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../state/auth";
import { fetchRotationOverview, fetchThemeDetail } from "./rotation";
import type { RotationOverviewResponse, ThemeDetailResponse } from "../types/rotation";
import { errorResponse, okResponse } from "./apiTestMocks";

const mockedFetch = vi.mocked(fetchWithAuth);

function rotationResponse(): RotationOverviewResponse {
  return {
    market: "india",
    kind: "sector",
    period: "1M",
    benchmark: "NIFTY 50",
    last_updated: "2026-12-19T10:00:00+05:30",
    regime: {
      benchmark: "NIFTY 50",
      benchmark_change: 0.4,
      benchmark_1m: 2.1,
      vix: 12.5,
      vix_change: -0.3,
      breadth: 55,
      label: "Risk-on",
    },
    counts: { booming: 1, heating: 2, cooling: 3, dumping: 4, neutral: 5 },
    rows: [],
  };
}

function themeDetail(): ThemeDetailResponse {
  return {
    theme: {
      slug: "defence",
      name: "Defence",
      category: "Sector",
      description: "Defence contractors",
      member_count: 2,
    },
    constituents: ["HAL", "BEL"],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("fetchRotationOverview", () => {
  it("sends the default market/kind/min_members/limit query", async () => {
    const payload = rotationResponse();
    mockedFetch.mockResolvedValue(okResponse(payload));

    const result = await fetchRotationOverview();

    const url = new URL(String(mockedFetch.mock.calls[0][0]));
    expect(url.pathname).toBe("/api/rotation/overview");
    expect(url.searchParams.get("market")).toBe("india");
    expect(url.searchParams.get("kind")).toBe("sector");
    expect(url.searchParams.get("min_members")).toBe("3");
    expect(url.searchParams.get("limit")).toBe("48");
    expect(mockedFetch.mock.calls[0][1]).toEqual({ signal: undefined });
    expect(result).toEqual(payload);
  });

  it("passes every override and the AbortSignal through", async () => {
    const signal = new AbortController().signal;
    mockedFetch.mockResolvedValue(okResponse(rotationResponse()));

    await fetchRotationOverview({
      market: "america",
      kind: "industry",
      minMembers: 7,
      limit: 10,
      signal,
    });

    const url = new URL(String(mockedFetch.mock.calls[0][0]));
    expect(url.searchParams.get("market")).toBe("america");
    expect(url.searchParams.get("kind")).toBe("industry");
    expect(url.searchParams.get("min_members")).toBe("7");
    expect(url.searchParams.get("limit")).toBe("10");
    expect(mockedFetch.mock.calls[0][1]).toEqual({ signal });
  });

  it("throws the server detail on a non-ok response", async () => {
    mockedFetch.mockResolvedValue(errorResponse(500, { detail: "rotation feed exploded" }));

    await expect(fetchRotationOverview()).rejects.toThrow("rotation feed exploded");
  });

  it("falls back to the client message when the error body has no detail", async () => {
    mockedFetch.mockResolvedValue(errorResponse(503, {}));

    await expect(fetchRotationOverview()).rejects.toThrow("Failed to fetch rotation data");
  });

  it("turns an ok but non-JSON body into a typed error", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    } as unknown as Response);

    await expect(fetchRotationOverview()).rejects.toThrow("Failed to fetch rotation data");
  });
});

describe("fetchThemeDetail", () => {
  it("encodes the slug and returns the parsed detail", async () => {
    const signal = new AbortController().signal;
    const payload = themeDetail();
    mockedFetch.mockResolvedValue(okResponse(payload));

    const result = await fetchThemeDetail("defence & aerospace/2026", signal);

    const url = new URL(String(mockedFetch.mock.calls[0][0]));
    expect(url.pathname).toBe("/api/sector/themes/defence%20%26%20aerospace%2F2026");
    expect(url.search).toBe("");
    expect(mockedFetch.mock.calls[0][1]).toEqual({ signal });
    expect(result).toEqual(payload);
  });

  it("throws the server detail on a non-ok response", async () => {
    mockedFetch.mockResolvedValue(errorResponse(404, { detail: "Theme not found" }));

    await expect(fetchThemeDetail("nope")).rejects.toThrow("Theme not found");
  });

  it("falls back to the client message when the error body has no detail", async () => {
    mockedFetch.mockResolvedValue(errorResponse(500, {}));

    await expect(fetchThemeDetail("defence")).rejects.toThrow("Failed to fetch theme members");
  });
});

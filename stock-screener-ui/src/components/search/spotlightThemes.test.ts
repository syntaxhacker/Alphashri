import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

vi.mock("../../api/config", () => ({
  API_BASE: "http://localhost:8765",
  API_ENDPOINTS: { SECTOR: "http://localhost:8765/api/sector" },
}));

import { fetchWithAuth } from "../../state/auth";
import {
  SPOTLIGHT_THEME_MEMBERS_CACHE_TTL_MS,
  SPOTLIGHT_THEMES_CACHE_TTL_MS,
  __resetSpotlightThemeMembersCacheForTests,
  __resetSpotlightThemesCacheForTests,
  fetchSpotlightThemeMembers,
  fetchSpotlightThemes,
  spotlightThemeInputs,
  spotlightThemeMembersFromApi,
  spotlightThemesUniverse,
  type ThemeApiItem,
} from "./spotlightThemes";

const mockedFetchWithAuth = vi.mocked(fetchWithAuth);

function okResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as unknown as Response;
}

function errorResponse(status: number, body: unknown): Response {
  return {
    ok: false,
    status,
    json: async () => body,
  } as unknown as Response;
}

const THEMES_PAYLOAD = {
  themes: [
    {
      slug: "building-materials",
      name: "Building Materials",
      category: "Materials",
      description: "",
      member_count: 17,
    },
    {
      slug: "cdmo-crdmo",
      name: "CDMO / CRDMO",
      category: "Healthcare",
      description: "",
      member_count: 9,
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  __resetSpotlightThemesCacheForTests();
  __resetSpotlightThemeMembersCacheForTests();
});

afterEach(() => {
  __resetSpotlightThemesCacheForTests();
  __resetSpotlightThemeMembersCacheForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("spotlightThemeInputs", () => {
  it("maps the /api/sector/themes shape (member_count) and drops API-only fields", () => {
    expect(spotlightThemeInputs(THEMES_PAYLOAD.themes)).toEqual([
      { name: "Building Materials", memberCount: 17 },
      { name: "CDMO / CRDMO", memberCount: 9 },
    ]);
  });

  it("falls back to stock_count (groups?classify=theme) and then memberCount", () => {
    const groups: ThemeApiItem[] = [
      { name: "QSR & Restaurants", stock_count: 5 },
      { name: "EV & Batteries", memberCount: 11 },
    ];
    expect(spotlightThemeInputs(groups)).toEqual([
      { name: "QSR & Restaurants", memberCount: 5 },
      { name: "EV & Batteries", memberCount: 11 },
    ]);
  });

  it("prefers member_count over stock_count, falling through only on junk counts", () => {
    expect(
      spotlightThemeInputs([
        { name: "Both Counts", member_count: 17, stock_count: 5 },
        { name: "Junk First Count", member_count: "17", stock_count: 5 } as unknown as ThemeApiItem,
      ]),
    ).toEqual([
      { name: "Both Counts", memberCount: 17 },
      { name: "Junk First Count", memberCount: 5 },
    ]);
  });

  it("dedupes by trimmed name, first wins", () => {
    expect(
      spotlightThemeInputs([
        { name: "AI Infrastructure", member_count: 5 },
        { name: "  AI Infrastructure  ", member_count: 99 },
        { name: "AI Infrastructure", member_count: 7 },
        { name: "Defence", member_count: 12 },
      ]),
    ).toEqual([
      { name: "AI Infrastructure", memberCount: 5 },
      { name: "Defence", memberCount: 12 },
    ]);
  });

  it("skips junk entries and entries without a usable string name", () => {
    const junk = [
      null,
      undefined,
      "AI Infrastructure",
      42,
      {},
      { name: 42, member_count: 3 },
      { name: null, member_count: 3 },
      { name: "", member_count: 3 },
      { name: "   ", member_count: 3 },
      { member_count: 3 },
    ] as unknown as ThemeApiItem[];
    expect(spotlightThemeInputs([...junk, { name: "Defence", member_count: 12 }])).toEqual([
      { name: "Defence", memberCount: 12 },
    ]);
    expect(spotlightThemeInputs(null)).toEqual([]);
    expect(spotlightThemeInputs(undefined)).toEqual([]);
    expect(spotlightThemeInputs("nope" as unknown as ThemeApiItem[])).toEqual([]);
  });

  it("coerces missing/null/non-finite counts to null and preserves 0", () => {
    expect(
      spotlightThemeInputs([
        { name: "Missing Count" },
        { name: "Null Count", member_count: null },
        { name: "NaN Count", member_count: Number.NaN },
        { name: "Infinite Count", member_count: Number.POSITIVE_INFINITY },
        { name: "String Count", member_count: "12" } as unknown as ThemeApiItem,
        { name: "Zero Count", member_count: 0 },
      ]),
    ).toEqual([
      { name: "Missing Count", memberCount: null },
      { name: "Null Count", memberCount: null },
      { name: "NaN Count", memberCount: null },
      { name: "Infinite Count", memberCount: null },
      { name: "String Count", memberCount: null },
      { name: "Zero Count", memberCount: 0 },
    ]);
  });
});

describe("fetchSpotlightThemes", () => {
  it("fetches and maps themes via an injected Response fetcher", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn(async (url: string) => {
      urls.push(url);
      return okResponse(THEMES_PAYLOAD);
    });

    const result = await fetchSpotlightThemes(fetcher);

    expect(result).toEqual([
      { name: "Building Materials", memberCount: 17 },
      { name: "CDMO / CRDMO", memberCount: 9 },
    ]);
    expect(urls).toEqual(["http://localhost:8765/api/sector/themes"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("accepts a parsed-payload fetcher and the groups payload shape", async () => {
    const fetcher = vi.fn(async () =>
      Promise.resolve({
        groups: [{ name: "QSR & Restaurants", stock_count: 5, slug: "qsr-restaurants" }],
      }),
    );

    await expect(fetchSpotlightThemes(fetcher)).resolves.toEqual([
      { name: "QSR & Restaurants", memberCount: 5 },
    ]);
  });

  it("uses fetchWithAuth against the sector themes endpoint by default", async () => {
    mockedFetchWithAuth.mockResolvedValue(okResponse(THEMES_PAYLOAD) as Response);

    await expect(fetchSpotlightThemes()).resolves.toEqual([
      { name: "Building Materials", memberCount: 17 },
      { name: "CDMO / CRDMO", memberCount: 9 },
    ]);
    expect(mockedFetchWithAuth).toHaveBeenCalledTimes(1);
    expect(mockedFetchWithAuth).toHaveBeenCalledWith(
      "http://localhost:8765/api/sector/themes",
      undefined,
    );
  });

  it("returns [] and warns instead of throwing when the fetcher rejects, and retries next call", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetcher = vi.fn(async () => {
      throw new Error("Network error");
    });

    await expect(fetchSpotlightThemes(fetcher)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);

    // Failures are not cached: the next call fetches again.
    await expect(fetchSpotlightThemes(fetcher)).resolves.toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("returns [] and warns on a non-ok response", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetcher = vi.fn(async () => errorResponse(500, { detail: "boom" }));

    await expect(fetchSpotlightThemes(fetcher)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toBeInstanceOf(Error);
  });

  it("returns [] and warns on an unexpected payload shape", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetcher = vi.fn(async () => okResponse({ unexpected: true }));

    await expect(fetchSpotlightThemes(fetcher)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("serves memo hits within the 5-minute TTL via the injected clock", async () => {
    let now = 1_000_000;
    const fetcher = vi.fn(async () => okResponse(THEMES_PAYLOAD));
    const options = { now: () => now };

    const first = await fetchSpotlightThemes(fetcher, options);
    now += SPOTLIGHT_THEMES_CACHE_TTL_MS - 1;
    const second = await fetchSpotlightThemes(fetcher, options);

    expect(second).toEqual(first);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("refetches once the injected clock reaches the TTL", async () => {
    let now = 1_000_000;
    let payload: unknown = THEMES_PAYLOAD;
    const fetcher = vi.fn(async () => okResponse(payload));
    const options = { now: () => now };

    await fetchSpotlightThemes(fetcher, options);
    payload = { themes: [{ name: "Defence", member_count: 12 }] };
    now += SPOTLIGHT_THEMES_CACHE_TTL_MS;

    await expect(fetchSpotlightThemes(fetcher, options)).resolves.toEqual([
      { name: "Defence", memberCount: 12 },
    ]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("expires the memo under fake timers (Date.now)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-11T10:00:00Z"));
    const fetcher = vi.fn(async () => okResponse(THEMES_PAYLOAD));

    await fetchSpotlightThemes(fetcher);
    vi.setSystemTime(new Date("2026-12-11T10:04:59Z"));
    await fetchSpotlightThemes(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-12-11T10:05:00Z"));
    await fetchSpotlightThemes(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("shares one in-flight fetch across concurrent calls", async () => {
    const fetcher = vi.fn(async () => okResponse(THEMES_PAYLOAD));

    const results = await Promise.all([
      fetchSpotlightThemes(fetcher),
      fetchSpotlightThemes(fetcher),
      fetchSpotlightThemes(fetcher),
    ]);

    expect(fetcher).toHaveBeenCalledTimes(1);
    for (const result of results) {
      expect(result).toEqual([
        { name: "Building Materials", memberCount: 17 },
        { name: "CDMO / CRDMO", memberCount: 9 },
      ]);
    }
  });

  it("caches a successful empty response within the TTL", async () => {
    const fetcher = vi.fn(async () => okResponse({ themes: [] }));

    await expect(fetchSpotlightThemes(fetcher)).resolves.toEqual([]);
    await expect(fetchSpotlightThemes(fetcher)).resolves.toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("refetches after __resetSpotlightThemesCacheForTests", async () => {
    const fetcher = vi.fn(async () => okResponse(THEMES_PAYLOAD));

    await fetchSpotlightThemes(fetcher);
    __resetSpotlightThemesCacheForTests();
    await fetchSpotlightThemes(fetcher);

    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

// GET /api/sector/themes/{slug} -> { theme, constituents } (api/sector.py:1036-1038, 1071-1090).
const THEME_LIST_PAYLOAD = {
  themes: [
    { slug: "defence", name: "Defence", category: "Industrials", description: "", member_count: 3 },
    {
      slug: "building-materials",
      name: "Building Materials",
      category: "Materials",
      description: "",
      member_count: 2,
    },
  ],
};

const DEFENCE_DETAIL = {
  theme: { slug: "defence", name: "Defence", category: "Industrials", description: "", member_count: 3 },
  constituents: ["BEL", "HAL", "BDL"],
};

const BUILDING_MATERIALS_DETAIL = {
  theme: {
    slug: "building-materials",
    name: "Building Materials",
    category: "Materials",
    description: "",
    member_count: 2,
  },
  constituents: ["GRASIM", "ULTRACEMCO"],
};

function themeMembersFetcher(details: Record<string, unknown>) {
  return vi.fn(async (url: string) => {
    if (url.endsWith("/themes")) return okResponse(THEME_LIST_PAYLOAD);
    const slug = decodeURIComponent(url.split("/themes/").pop() ?? "");
    const detail = details[slug];
    if (detail instanceof Error) throw detail;
    if (detail === undefined) return errorResponse(404, { detail: `Unknown theme: ${slug}` });
    return okResponse(detail);
  });
}

function listCallCount(fetcher: { mock: { calls: unknown[][] } }): number {
  return fetcher.mock.calls.filter(([url]) => String(url).endsWith("/themes")).length;
}

describe("spotlightThemeMembersFromApi", () => {
  it("maps detail payloads keyed by theme display name", () => {
    const members = spotlightThemeMembersFromApi([DEFENCE_DETAIL, BUILDING_MATERIALS_DETAIL]);

    expect([...members.keys()]).toEqual(["Defence", "Building Materials"]);
    expect(members.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
    expect(members.get("Building Materials")).toEqual(new Set(["GRASIM", "ULTRACEMCO"]));
  });

  it("accepts a single detail payload and a top-level name", () => {
    expect([...spotlightThemeMembersFromApi(DEFENCE_DETAIL).keys()]).toEqual(["Defence"]);
    expect(spotlightThemeMembersFromApi({ name: "Railways", constituents: ["RVNL"] }).get("Railways")).toEqual(
      new Set(["RVNL"]),
    );
  });

  it("uppercases, trims and dedupes symbols and drops junk entries", () => {
    const members = spotlightThemeMembersFromApi([
      {
        theme: { name: "  Defence  " },
        constituents: ["bel", " HAL ", "BEL", "", "   ", 42, null, undefined, { symbol: "bdl" }, { name: "NOPE" }],
      },
    ]);

    expect(members.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
  });

  it("skips junk payloads and payloads without a usable name, and keeps an empty set for a named theme with junk constituents", () => {
    const members = spotlightThemeMembersFromApi([
      null,
      undefined,
      42,
      "Defence",
      {},
      { constituents: ["BEL"] },
      { theme: { name: 42 }, constituents: ["BEL"] },
      { theme: { name: "   " }, constituents: ["BEL"] },
      { theme: { name: "Defence" }, constituents: "BEL" },
    ]);

    expect([...members.keys()]).toEqual(["Defence"]);
    expect(members.get("Defence")).toEqual(new Set());
    expect(spotlightThemeMembersFromApi(null).size).toBe(0);
    expect(spotlightThemeMembersFromApi([]).size).toBe(0);
    expect(spotlightThemeMembersFromApi(undefined).size).toBe(0);
  });

  it("dedupes by trimmed theme name, first wins", () => {
    const members = spotlightThemeMembersFromApi([
      DEFENCE_DETAIL,
      { theme: { name: " Defence " }, constituents: ["ZZZZ"] },
    ]);

    expect(members.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
  });
});

describe("fetchSpotlightThemeMembers", () => {
  it("fetches the theme list then each detail concurrently, keyed by display name", async () => {
    const fetcher = themeMembersFetcher({
      defence: DEFENCE_DETAIL,
      "building-materials": BUILDING_MATERIALS_DETAIL,
    });

    const members = await fetchSpotlightThemeMembers(fetcher);

    expect([...members.keys()]).toEqual(["Defence", "Building Materials"]);
    expect(members.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
    expect(members.get("Building Materials")).toEqual(new Set(["GRASIM", "ULTRACEMCO"]));
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls.map(([url]) => url)).toContain(
      "http://localhost:8765/api/sector/themes/defence",
    );
    expect(fetcher.mock.calls.map(([url]) => url)).toContain(
      "http://localhost:8765/api/sector/themes/building-materials",
    );
  });

  it("accepts a parsed-payload fetcher (no Response wrapper)", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith("/themes")) return THEME_LIST_PAYLOAD;
      return url.endsWith("/defence") ? DEFENCE_DETAIL : BUILDING_MATERIALS_DETAIL;
    });

    const members = await fetchSpotlightThemeMembers(fetcher);

    expect(members.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
    expect(members.get("Building Materials")).toEqual(new Set(["GRASIM", "ULTRACEMCO"]));
  });

  it("uses fetchWithAuth against the sector endpoints by default", async () => {
    const inner = themeMembersFetcher({
      defence: DEFENCE_DETAIL,
      "building-materials": BUILDING_MATERIALS_DETAIL,
    });
    mockedFetchWithAuth.mockImplementation(inner as never);

    const members = await fetchSpotlightThemeMembers();

    expect(members.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
    expect(mockedFetchWithAuth).toHaveBeenCalledTimes(3);
    expect(mockedFetchWithAuth).toHaveBeenCalledWith(
      "http://localhost:8765/api/sector/themes",
      undefined,
    );
  });

  it("rejects when a theme detail fetch fails, and does not cache the failure", async () => {
    let defenceFails = true;
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith("/themes")) return okResponse(THEME_LIST_PAYLOAD);
      if (url.endsWith("/defence")) {
        if (defenceFails) throw new Error("Network error");
        return okResponse(DEFENCE_DETAIL);
      }
      return okResponse(BUILDING_MATERIALS_DETAIL);
    });

    await expect(fetchSpotlightThemeMembers(fetcher)).rejects.toThrow(
      /Defence.*Network error/,
    );

    // The failure was not cached as an empty set: the next call refetches
    // the list and can now succeed for every theme.
    defenceFails = false;
    const members = await fetchSpotlightThemeMembers(fetcher);
    expect(members.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
    expect(members.get("Building Materials")).toEqual(new Set(["GRASIM", "ULTRACEMCO"]));
    expect(listCallCount(fetcher)).toBe(2);
  });

  it("rejects on a non-ok detail response instead of mapping that theme to an empty set", async () => {
    const fetcher = themeMembersFetcher({ defence: DEFENCE_DETAIL });

    await expect(fetchSpotlightThemeMembers(fetcher)).rejects.toThrow(/building-materials/);
    // Not cached: a second call refetches the list and rejects again.
    await expect(fetchSpotlightThemeMembers(fetcher)).rejects.toThrow(/building-materials/);
    expect(listCallCount(fetcher)).toBe(2);
  });

  it("rejects when a listed theme has no slug (its members cannot be loaded)", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith("/themes")) {
        return okResponse({ themes: [{ name: "Slugless Theme" }, { slug: "defence", name: "Defence" }] });
      }
      return okResponse(DEFENCE_DETAIL);
    });

    await expect(fetchSpotlightThemeMembers(fetcher)).rejects.toThrow(/Slugless Theme/);
  });

  it("rejects on a malformed theme detail payload shape", async () => {
    const fetcher = themeMembersFetcher({
      defence: 42,
      "building-materials": BUILDING_MATERIALS_DETAIL,
    });

    await expect(fetchSpotlightThemeMembers(fetcher)).rejects.toThrow(
      /Unexpected theme detail payload shape/,
    );
  });

  it("resolves a theme with a valid empty constituents list to an empty set", async () => {
    const fetcher = themeMembersFetcher({
      defence: { theme: { name: "Defence" }, constituents: [] },
      "building-materials": BUILDING_MATERIALS_DETAIL,
    });

    const members = await fetchSpotlightThemeMembers(fetcher);

    expect(members.get("Defence")).toEqual(new Set());
    expect(members.get("Building Materials")).toEqual(new Set(["GRASIM", "ULTRACEMCO"]));
  });

  it("rejects instead of returning an empty Map when the list fetch rejects, and retries next call", async () => {
    let fail = true;
    const fetcher = vi.fn(async (url: string) => {
      if (fail) throw new Error("Network error");
      if (url.endsWith("/themes")) return okResponse(THEME_LIST_PAYLOAD);
      return okResponse(url.endsWith("/defence") ? DEFENCE_DETAIL : BUILDING_MATERIALS_DETAIL);
    });

    await expect(fetchSpotlightThemeMembers(fetcher)).rejects.toThrow(/Network error/);
    // The error carries the list endpoint context, not just the raw throw.
    await expect(fetchSpotlightThemeMembers(fetcher)).rejects.toThrow(/api\/sector\/themes/);
    expect(listCallCount(fetcher)).toBe(2);

    // Failures are not cached: once the fetcher recovers the next call succeeds.
    fail = false;
    const members = await fetchSpotlightThemeMembers(fetcher);
    expect(members.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
    expect(listCallCount(fetcher)).toBe(3);
  });

  it("rejects on a non-ok list response and on an unexpected list shape", async () => {
    const nonOk = vi.fn(async () => errorResponse(500, { detail: "boom" }));
    await expect(fetchSpotlightThemeMembers(nonOk)).rejects.toThrow(/boom/);

    const badShape = vi.fn(async () => okResponse({ unexpected: true }));
    await expect(fetchSpotlightThemeMembers(badShape)).rejects.toThrow(
      /Unexpected themes payload shape/,
    );
  });

  it("rejects on malformed JSON in the list response", async () => {
    const fetcher = vi.fn(async () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError("Unexpected token");
        },
      } as unknown as Response),
    );

    await expect(fetchSpotlightThemeMembers(fetcher)).rejects.toThrow(
      /Failed to fetch spotlight theme members/,
    );
  });

  it("shares one rejected in-flight fetch: concurrent callers all reject, next call refetches", async () => {
    let fail = true;
    const fetcher = vi.fn(async (url: string) => {
      if (fail) throw new Error("Network error");
      if (url.endsWith("/themes")) return okResponse(THEME_LIST_PAYLOAD);
      return okResponse(url.endsWith("/defence") ? DEFENCE_DETAIL : BUILDING_MATERIALS_DETAIL);
    });

    const settled = await Promise.allSettled([
      fetchSpotlightThemeMembers(fetcher),
      fetchSpotlightThemeMembers(fetcher),
      fetchSpotlightThemeMembers(fetcher),
    ]);
    expect(settled.map((result) => result.status)).toEqual([
      "rejected",
      "rejected",
      "rejected",
    ]);
    expect(listCallCount(fetcher)).toBe(1);

    fail = false;
    const members = await fetchSpotlightThemeMembers(fetcher);
    expect(members.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
    expect(listCallCount(fetcher)).toBe(2);
  });

  it("serves memo hits within the 5-minute TTL via the injected clock", async () => {
    let now = 1_000_000;
    const fetcher = themeMembersFetcher({
      defence: DEFENCE_DETAIL,
      "building-materials": BUILDING_MATERIALS_DETAIL,
    });
    const options = { now: () => now };

    const first = await fetchSpotlightThemeMembers(fetcher, options);
    now += SPOTLIGHT_THEME_MEMBERS_CACHE_TTL_MS - 1;
    const second = await fetchSpotlightThemeMembers(fetcher, options);

    expect(second).toEqual(first);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(SPOTLIGHT_THEME_MEMBERS_CACHE_TTL_MS).toBe(SPOTLIGHT_THEMES_CACHE_TTL_MS);
  });

  it("refetches once the injected clock reaches the TTL", async () => {
    let now = 1_000_000;
    const fetcher = themeMembersFetcher({
      defence: DEFENCE_DETAIL,
      "building-materials": BUILDING_MATERIALS_DETAIL,
    });
    const options = { now: () => now };

    await fetchSpotlightThemeMembers(fetcher, options);
    now += SPOTLIGHT_THEME_MEMBERS_CACHE_TTL_MS;

    await fetchSpotlightThemeMembers(fetcher, options);
    expect(fetcher).toHaveBeenCalledTimes(6);
    expect(listCallCount(fetcher)).toBe(2);
  });

  it("expires the memo under fake timers (Date.now)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-11T10:00:00Z"));
    const fetcher = themeMembersFetcher({
      defence: DEFENCE_DETAIL,
      "building-materials": BUILDING_MATERIALS_DETAIL,
    });

    await fetchSpotlightThemeMembers(fetcher);
    vi.setSystemTime(new Date("2026-12-11T10:04:59Z"));
    await fetchSpotlightThemeMembers(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(3);

    vi.setSystemTime(new Date("2026-12-11T10:05:00Z"));
    await fetchSpotlightThemeMembers(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it("shares one in-flight fetch across concurrent calls", async () => {
    const fetcher = themeMembersFetcher({
      defence: DEFENCE_DETAIL,
      "building-materials": BUILDING_MATERIALS_DETAIL,
    });

    const results = await Promise.all([
      fetchSpotlightThemeMembers(fetcher),
      fetchSpotlightThemeMembers(fetcher),
      fetchSpotlightThemeMembers(fetcher),
    ]);

    expect(fetcher).toHaveBeenCalledTimes(3);
    for (const result of results) {
      expect(result.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
    }
  });

  it("does not let caller mutation of a returned map pollute the memo", async () => {
    const fetcher = themeMembersFetcher({
      defence: DEFENCE_DETAIL,
      "building-materials": BUILDING_MATERIALS_DETAIL,
    });

    const first = await fetchSpotlightThemeMembers(fetcher);
    (first.get("Defence") as unknown as Set<string> | undefined)?.clear();
    first.delete("Building Materials");

    const second = await fetchSpotlightThemeMembers(fetcher);
    expect(second.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
    expect(second.get("Building Materials")).toEqual(new Set(["GRASIM", "ULTRACEMCO"]));
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("caches a successful empty list within the TTL", async () => {
    const fetcher = vi.fn(async () => okResponse({ themes: [] }));

    await expect(fetchSpotlightThemeMembers(fetcher)).resolves.toEqual(new Map());
    await expect(fetchSpotlightThemeMembers(fetcher)).resolves.toEqual(new Map());
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("refetches after __resetSpotlightThemeMembersCacheForTests", async () => {
    const fetcher = themeMembersFetcher({
      defence: DEFENCE_DETAIL,
      "building-materials": BUILDING_MATERIALS_DETAIL,
    });

    await fetchSpotlightThemeMembers(fetcher);
    __resetSpotlightThemeMembersCacheForTests();
    await fetchSpotlightThemeMembers(fetcher);

    expect(fetcher).toHaveBeenCalledTimes(6);
  });
});

// The curated themes taxonomy is India-only (api/sector.py:1051-1090 takes no
// market param; constituents are seeded NSE symbols), so a USA universe must
// short-circuit both fetchers without fetching or reading the India cache.
describe("spotlightThemesUniverse", () => {
  it("normalizes the USA aliases (usa/us/america, any case/whitespace)", () => {
    for (const value of ["usa", "USA", "Usa", "  usa  ", "us", "US", "  us  ", "america", "America", "AMERICA"]) {
      expect(spotlightThemesUniverse(value)).toBe("usa");
    }
  });

  it("normalizes india spellings and mirrors homeMarket's default for unknown strings", () => {
    expect(spotlightThemesUniverse("india")).toBe("india");
    expect(spotlightThemesUniverse("INDIA")).toBe("india");
    expect(spotlightThemesUniverse("  India  ")).toBe("india");
    expect(spotlightThemesUniverse("unknown")).toBe("india");
  });

  it("returns null for absent/blank/non-string input (unspecified)", () => {
    for (const value of [undefined, null, "", "   ", 42, {}, []]) {
      expect(spotlightThemesUniverse(value)).toBeNull();
    }
  });
});

describe("universe guard on fetchSpotlightThemes", () => {
  it("returns [] without fetching for universe=usa and its aliases", async () => {
    const fetcher = vi.fn(async () => okResponse(THEMES_PAYLOAD));

    for (const universe of ["usa", "USA", "us", "america", "  America  "]) {
      await expect(fetchSpotlightThemes(fetcher, { universe })).resolves.toEqual([]);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("usa does not read the populated India cache", async () => {
    const fetcher = vi.fn(async () => okResponse(THEMES_PAYLOAD));

    await expect(fetchSpotlightThemes(fetcher)).resolves.toHaveLength(2);
    await expect(fetchSpotlightThemes(fetcher, { universe: "usa" })).resolves.toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("a usa call does not populate the cache: the next default call still fetches", async () => {
    const fetcher = vi.fn(async () => okResponse(THEMES_PAYLOAD));

    await expect(fetchSpotlightThemes(fetcher, { universe: "usa" })).resolves.toEqual([]);
    await expect(fetchSpotlightThemes(fetcher)).resolves.toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("india universe (and unspecified/null) fetches as before", async () => {
    const fetcher = vi.fn(async () => okResponse(THEMES_PAYLOAD));

    await expect(fetchSpotlightThemes(fetcher, { universe: "india" })).resolves.toHaveLength(2);
    __resetSpotlightThemesCacheForTests();
    await expect(fetchSpotlightThemes(fetcher, { universe: "INDIA" })).resolves.toHaveLength(2);
    __resetSpotlightThemesCacheForTests();
    await expect(fetchSpotlightThemes(fetcher, { universe: null })).resolves.toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});

describe("universe guard on fetchSpotlightThemeMembers", () => {
  it("returns an empty Map without fetching for universe=usa and its aliases", async () => {
    const fetcher = themeMembersFetcher({
      defence: DEFENCE_DETAIL,
      "building-materials": BUILDING_MATERIALS_DETAIL,
    });

    for (const universe of ["usa", "US", "america"]) {
      await expect(fetchSpotlightThemeMembers(fetcher, { universe })).resolves.toEqual(new Map());
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("usa does not read the populated India members cache, and does not populate it", async () => {
    const fetcher = themeMembersFetcher({
      defence: DEFENCE_DETAIL,
      "building-materials": BUILDING_MATERIALS_DETAIL,
    });

    const india = await fetchSpotlightThemeMembers(fetcher, { universe: "india" });
    expect(india.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
    expect(fetcher).toHaveBeenCalledTimes(3);

    await expect(fetchSpotlightThemeMembers(fetcher, { universe: "usa" })).resolves.toEqual(new Map());
    expect(fetcher).toHaveBeenCalledTimes(3);

    // India cache still serves the default call without a refetch.
    const again = await fetchSpotlightThemeMembers(fetcher);
    expect(again.get("Defence")).toEqual(new Set(["BEL", "HAL", "BDL"]));
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});

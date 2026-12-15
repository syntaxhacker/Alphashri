import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

vi.mock("../../api/config", () => ({
  API_BASE: "http://localhost:8765",
  API_ENDPOINTS: { SYMBOLS: "http://localhost:8765/api/symbols" },
}));

import { fetchWithAuth } from "../../state/auth";
import type { SpotlightItem } from "./spotlightTypes";
import {
  SPOTLIGHT_SERVER_SEARCH_DEBOUNCE_MS,
  createSpotlightServerSearch,
  fetchSpotlightServerSearch,
  mergeSpotlightItems,
  spotlightItemsFromServerResults,
} from "./spotlightServerSearch";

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

function item(overrides: Partial<SpotlightItem>): SpotlightItem {
  return {
    id: "stock::SYM",
    kind: "stock",
    title: "SYM",
    keywords: "sym",
    ...overrides,
  };
}

const SEARCH_PAYLOAD = {
  results: [
    { symbol: "RELIANCE", name: "Reliance Industries Ltd", isin: "INE002A01018" },
    { symbol: "TATASTEEL", name: "Tata Steel Limited", isin: "INE081A01020" },
  ],
  query: "TATA",
  total: 2,
  source: "local",
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("spotlightItemsFromServerResults", () => {
  it("maps the observed server shape {symbol, name, isin} to stock items", () => {
    expect(spotlightItemsFromServerResults(SEARCH_PAYLOAD.results)).toEqual([
      {
        id: "stock:NSE:RELIANCE",
        kind: "stock",
        title: "Reliance Industries Ltd",
        subtitle: "NSE",
        symbol: "RELIANCE",
        exchange: "NSE",
        keywords: "reliance reliance industries ltd nse",
      },
      {
        id: "stock:NSE:TATASTEEL",
        kind: "stock",
        title: "Tata Steel Limited",
        subtitle: "NSE",
        symbol: "TATASTEEL",
        exchange: "NSE",
        keywords: "tatasteel tata steel limited nse",
      },
    ]);
  });

  it("defaults a missing exchange to NSE for the india universe (endpoint rows are India-only)", () => {
    expect(
      spotlightItemsFromServerResults(
        [{ symbol: "BAJFINANCE", name: "Bajaj Finance Ltd", isin: "INE296A01024" }],
        { universe: "india" },
      ),
    ).toEqual([
      {
        id: "stock:NSE:BAJFINANCE",
        kind: "stock",
        title: "Bajaj Finance Ltd",
        subtitle: "NSE",
        symbol: "BAJFINANCE",
        exchange: "NSE",
        keywords: "bajfinance bajaj finance ltd nse",
      },
    ]);
  });

  it("does not invent an exchange for a usa universe, and never overwrites an explicit exchange", () => {
    expect(
      spotlightItemsFromServerResults([{ symbol: "AAPL", name: "Apple Inc" }], { universe: "usa" }),
    ).toEqual([
      { id: "stock::AAPL", kind: "stock", title: "Apple Inc", symbol: "AAPL", keywords: "aapl apple inc" },
    ]);
    expect(
      spotlightItemsFromServerResults([{ symbol: "RELIANCE", exchange: "BSE" }], { universe: "india" }),
    ).toMatchObject([{ id: "stock:BSE:RELIANCE", exchange: "BSE" }]);
  });

  it("defaults a missing exchange to NSE when no universe is given (the endpoint is India-only)", () => {
    expect(spotlightItemsFromServerResults([{ symbol: "BAJFINANCE", name: "Bajaj Finance Ltd" }])).toMatchObject([
      { id: "stock:NSE:BAJFINANCE", exchange: "NSE" },
    ]);
  });

  it("carries exchange/logoid and marks etf only when type/kind indicates ETF", () => {
    const items = spotlightItemsFromServerResults([
      { symbol: "NIFTYBEES", name: "Nippon India ETF Nifty BeES", exchange: "NSE", type: "ETF", logoid: "niftybees" },
      { symbol: "QQQ", name: "Invesco QQQ Trust", exchange: "NASDAQ", kind: "etf" },
      { symbol: "AAPL", name: "Apple Inc", exchange: "NASDAQ", type: "stock", logoid: "apple" },
      { symbol: "MSFT", name: "Microsoft Corp", exchange: "NASDAQ", kind: "stock" },
    ]);

    expect(items).toEqual([
      {
        id: "stock:NSE:NIFTYBEES",
        kind: "etf",
        title: "Nippon India ETF Nifty BeES",
        subtitle: "NSE",
        symbol: "NIFTYBEES",
        exchange: "NSE",
        logoid: "niftybees",
        keywords: "niftybees nippon india etf nifty bees nse",
      },
      {
        id: "stock:NASDAQ:QQQ",
        kind: "etf",
        title: "Invesco QQQ Trust",
        subtitle: "NASDAQ",
        symbol: "QQQ",
        exchange: "NASDAQ",
        keywords: "qqq invesco qqq trust nasdaq",
      },
      {
        id: "stock:NASDAQ:AAPL",
        kind: "stock",
        title: "Apple Inc",
        subtitle: "NASDAQ",
        symbol: "AAPL",
        exchange: "NASDAQ",
        logoid: "apple",
        keywords: "aapl apple inc nasdaq",
      },
      {
        id: "stock:NASDAQ:MSFT",
        kind: "stock",
        title: "Microsoft Corp",
        subtitle: "NASDAQ",
        symbol: "MSFT",
        exchange: "NASDAQ",
        keywords: "msft microsoft corp nasdaq",
      },
    ]);
  });

  it("accepts trading_symbol/ticker symbol aliases and falls back to the symbol as title", () => {
    expect(
      spotlightItemsFromServerResults([
        { trading_symbol: "IDEA", name: "Vodafone Idea Ltd" },
        { ticker: "BEL" },
        { symbol: "HAL", name: "   " },
      ]),
    ).toEqual([
      {
        id: "stock:NSE:IDEA",
        kind: "stock",
        title: "Vodafone Idea Ltd",
        subtitle: "NSE",
        symbol: "IDEA",
        exchange: "NSE",
        keywords: "idea vodafone idea ltd nse",
      },
      { id: "stock:NSE:BEL", kind: "stock", title: "BEL", subtitle: "NSE", symbol: "BEL", exchange: "NSE", keywords: "bel nse" },
      { id: "stock:NSE:HAL", kind: "stock", title: "HAL", subtitle: "NSE", symbol: "HAL", exchange: "NSE", keywords: "hal nse" },
    ]);
  });

  it("skips junk rows and rows without a usable symbol, and dedupes by id (first wins)", () => {
    const junk = [
      null,
      undefined,
      "RELIANCE",
      42,
      true,
      [],
      {},
      { name: "No Symbol" },
      { symbol: "" },
      { symbol: "   " },
      { symbol: 42 },
      { symbol: null },
    ] as unknown[];
    const items = spotlightItemsFromServerResults([
      ...junk,
      { symbol: " RELIANCE ", name: "Reliance Industries Ltd", exchange: "NSE" },
      { symbol: "RELIANCE", name: "Duplicate Row", exchange: "NSE" },
      { symbol: "RELIANCE", name: "Other Listing", exchange: "BSE" },
    ]);

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ id: "stock:NSE:RELIANCE", title: "Reliance Industries Ltd" });
    expect(items[1]).toMatchObject({ id: "stock:BSE:RELIANCE", title: "Other Listing" });
  });

  it("returns [] for non-array input", () => {
    expect(spotlightItemsFromServerResults(null as unknown as unknown[])).toEqual([]);
    expect(spotlightItemsFromServerResults(undefined as unknown as unknown[])).toEqual([]);
    expect(spotlightItemsFromServerResults({ results: [] } as unknown as unknown[])).toEqual([]);
  });
});

describe("fetchSpotlightServerSearch", () => {
  it("fetches the symbols search endpoint with q, limit and source=auto, and maps results", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn(async (url: string) => {
      urls.push(url);
      return okResponse(SEARCH_PAYLOAD);
    });

    const result = await fetchSpotlightServerSearch("TATA", { fetcher });

    expect(result.map((entry) => entry.symbol)).toEqual(["RELIANCE", "TATASTEEL"]);
    expect(urls).toEqual(["http://localhost:8765/api/symbols/search?q=TATA&limit=10&source=auto"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("trims and encodes the query and honours a custom limit", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn(async (url: string) => {
      urls.push(url);
      return okResponse({ results: [], query: "x", total: 0, source: "auto" });
    });

    await fetchSpotlightServerSearch("  TATA STEEL & CO  ", { fetcher, limit: 25 });

    expect(urls[0]).toContain("/api/symbols/search?q=TATA%20STEEL%20%26%20CO&limit=25&source=auto");
  });

  it("accepts a parsed-payload fetcher (no Response wrapper), including a bare results array", async () => {
    const objectFetcher = vi.fn(async () => SEARCH_PAYLOAD);
    await expect(fetchSpotlightServerSearch("TATA", { fetcher: objectFetcher })).resolves.toHaveLength(2);

    const arrayFetcher = vi.fn(async () => SEARCH_PAYLOAD.results);
    await expect(fetchSpotlightServerSearch("TATA", { fetcher: arrayFetcher })).resolves.toHaveLength(2);
  });

  it("uses fetchWithAuth against the symbols endpoint by default", async () => {
    mockedFetchWithAuth.mockResolvedValue(okResponse(SEARCH_PAYLOAD) as Response);

    await expect(fetchSpotlightServerSearch("TATA")).resolves.toHaveLength(2);
    expect(mockedFetchWithAuth).toHaveBeenCalledTimes(1);
    expect(mockedFetchWithAuth).toHaveBeenCalledWith(
      "http://localhost:8765/api/symbols/search?q=TATA&limit=10&source=auto",
      undefined,
    );
  });

  it("passes the AbortSignal through to the fetcher init", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(async () => okResponse(SEARCH_PAYLOAD));

    await fetchSpotlightServerSearch("TATA", { fetcher, signal: controller.signal });

    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("source=auto"), {
      signal: controller.signal,
    });
  });

  it("returns [] without fetching for a blank query or an already-aborted signal", async () => {
    const fetcher = vi.fn(async () => okResponse(SEARCH_PAYLOAD));
    const controller = new AbortController();
    controller.abort();

    await expect(fetchSpotlightServerSearch("", { fetcher })).resolves.toEqual([]);
    await expect(fetchSpotlightServerSearch("   ", { fetcher })).resolves.toEqual([]);
    await expect(fetchSpotlightServerSearch("TATA", { fetcher, signal: controller.signal })).resolves.toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("short-circuits a USA universe without fetching (endpoint sources are India-only); india still fetches", async () => {
    const fetcher = vi.fn(async () => okResponse(SEARCH_PAYLOAD));

    await expect(fetchSpotlightServerSearch("AAPL", { fetcher, universe: "usa" })).resolves.toEqual([]);
    await expect(fetchSpotlightServerSearch("AAPL", { fetcher, universe: "america" })).resolves.toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();

    await expect(fetchSpotlightServerSearch("TATA", { fetcher, universe: "india" })).resolves.toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toContain("/api/symbols/search?q=TATA&limit=10&source=auto");
  });

  it("threads universe india into the mapper: exchange-less rows get stock:NSE: ids", async () => {
    const fetcher = vi.fn(async () =>
      okResponse({ results: [{ symbol: "BAJFINANCE", name: "Bajaj Finance Ltd", isin: "INE296A01024" }] }),
    );

    const result = await fetchSpotlightServerSearch("BAJFINANCE", { fetcher, universe: "india" });

    expect(result).toMatchObject([{ id: "stock:NSE:BAJFINANCE", symbol: "BAJFINANCE", exchange: "NSE" }]);
  });

  it("returns [] and warns instead of throwing when the fetcher rejects", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetcher = vi.fn(async () => {
      throw new Error("Network error");
    });

    await expect(fetchSpotlightServerSearch("TATA", { fetcher })).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("returns [] and warns on a non-ok response and on an unexpected payload shape", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      fetchSpotlightServerSearch("TATA", { fetcher: async () => errorResponse(500, { detail: "boom" }) }),
    ).resolves.toEqual([]);
    await expect(
      fetchSpotlightServerSearch("TATA", { fetcher: async () => okResponse({ unexpected: true }) }),
    ).resolves.toEqual([]);
    await expect(
      fetchSpotlightServerSearch("TATA", { fetcher: async () => okResponse({ results: null }) }),
    ).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledTimes(3);
  });
});

describe("createSpotlightServerSearch", () => {
  it("trailing-debounces: coalesces rapid calls into one fetch, superseded calls resolve []", async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    const fetcher = vi.fn(async (url: string) => {
      urls.push(url);
      return okResponse(SEARCH_PAYLOAD);
    });
    const search = createSpotlightServerSearch({ fetcher });

    const first = search("T");
    const second = search("TA");
    const third = search("TAT");

    await vi.advanceTimersByTimeAsync(SPOTLIGHT_SERVER_SEARCH_DEBOUNCE_MS - 1);
    expect(fetcher).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await expect(first).resolves.toEqual([]);
    await expect(second).resolves.toEqual([]);
    await expect(third).resolves.toHaveLength(2);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(urls[0]).toContain("q=TAT&limit=10&source=auto");
  });

  it("honours a custom debounceMs", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => okResponse(SEARCH_PAYLOAD));
    const search = createSpotlightServerSearch({ fetcher, debounceMs: 300 });

    const pending = search("TATA");
    await vi.advanceTimersByTimeAsync(299);
    expect(fetcher).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("aborts an in-flight search when a newer call arrives; the superseded promise resolves [] and ignores the late response", async () => {
    vi.useFakeTimers();
    const signals: Array<AbortSignal | undefined> = [];
    let resolveFirst: ((value: Response) => void) | null = null;
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      if (!resolveFirst) {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return okResponse({ results: [{ symbol: "TATAMOTORS", name: "Tata Motors Ltd" }] });
    });
    const search = createSpotlightServerSearch({ fetcher, debounceMs: 10 });

    const first = search("TATA");
    await vi.advanceTimersByTimeAsync(10);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);

    const second = search("TATAMOTORS");
    expect(signals[0]?.aborted).toBe(true);
    await expect(first).resolves.toEqual([]);

    await vi.advanceTimersByTimeAsync(10);
    await expect(second).resolves.toMatchObject([{ symbol: "TATAMOTORS" }]);

    // The aborted request's late response must not resurrect the first call.
    resolveFirst?.(okResponse(SEARCH_PAYLOAD));
    await vi.advanceTimersByTimeAsync(50);
    await expect(first).resolves.toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("a blank query supersedes a pending search without fetching", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => okResponse(SEARCH_PAYLOAD));
    const search = createSpotlightServerSearch({ fetcher, debounceMs: 20 });

    const pending = search("TATA");
    await expect(search("   ")).resolves.toEqual([]);
    await expect(pending).resolves.toEqual([]);

    await vi.advanceTimersByTimeAsync(100);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("passes the per-call universe through: usa resolves [] without fetching, india fetches", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => okResponse(SEARCH_PAYLOAD));
    const search = createSpotlightServerSearch({ fetcher, debounceMs: 5 });

    const usa = search("AAPL", { universe: "usa" });
    await vi.advanceTimersByTimeAsync(5);
    await expect(usa).resolves.toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();

    const india = search("TATA", { universe: "india" });
    await vi.advanceTimersByTimeAsync(5);
    await expect(india).resolves.toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("runs sequential non-overlapping searches independently and never throws on fetch failure", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let fail = false;
    const fetcher = vi.fn(async () => {
      if (fail) throw new Error("Network error");
      return okResponse(SEARCH_PAYLOAD);
    });
    const search = createSpotlightServerSearch({ fetcher, debounceMs: 5 });

    const first = search("TATA");
    await vi.advanceTimersByTimeAsync(5);
    await expect(first).resolves.toHaveLength(2);

    fail = true;
    const second = search("RELIANCE");
    await vi.advanceTimersByTimeAsync(5);
    await expect(second).resolves.toEqual([]);
    expect(warn).toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe("mergeSpotlightItems", () => {
  it("dedupes by id preferring the local object, preserving local order then remote extras", () => {
    const localA = item({ id: "stock:NSE:RELIANCE", symbol: "RELIANCE", exchange: "NSE", title: "Local Reliance" });
    const localB = item({ id: "stock:NSE:TCS", symbol: "TCS", exchange: "NSE" });
    const remoteDup = item({ id: "stock:NSE:RELIANCE", symbol: "RELIANCE", exchange: "NSE", title: "Remote Reliance", logoid: "remote-logo" });
    const remoteExtra = item({ id: "stock:NSE:INFY", symbol: "INFY", exchange: "NSE" });

    const merged = mergeSpotlightItems([localA, localB], [remoteDup, remoteExtra]);

    expect(merged.map((entry) => entry.id)).toEqual(["stock:NSE:RELIANCE", "stock:NSE:TCS", "stock:NSE:INFY"]);
    // Same-id dedupe keeps the local object itself (no field fill across ids).
    expect(merged[0]).toBe(localA);
    expect(merged[2]).toBe(remoteExtra);
  });

  it("dedupes by symbol+exchange across differing ids, filling missing logoid/subtitle from remote without mutating local", () => {
    const local = item({ id: "stock:RELIANCE", symbol: "RELIANCE", exchange: "NSE", title: "Local Title" });
    const remote = item({
      id: "stock:NSE:RELIANCE",
      symbol: "RELIANCE",
      exchange: "NSE",
      title: "Remote Title",
      subtitle: "NSE",
      logoid: "reliance-logo",
    });

    const merged = mergeSpotlightItems([local], [remote]);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toEqual({ ...local, subtitle: "NSE", logoid: "reliance-logo" });
    expect(merged[0]).not.toBe(local);
    expect(local.logoid).toBeUndefined();
    expect(local.subtitle).toBeUndefined();
  });

  it("fills only the missing fields and keeps the local object when both are present", () => {
    const bothPresent = item({
      id: "stock:RELIANCE",
      symbol: "RELIANCE",
      exchange: "NSE",
      subtitle: "Local Sub",
      logoid: "local-logo",
    });
    const remote = item({
      id: "stock:NSE:RELIANCE",
      symbol: "RELIANCE",
      exchange: "NSE",
      subtitle: "Remote Sub",
      logoid: "remote-logo",
    });

    const mergedBoth = mergeSpotlightItems([bothPresent], [remote]);
    expect(mergedBoth).toHaveLength(1);
    expect(mergedBoth[0]).toBe(bothPresent);

    const subtitleOnly = item({ id: "stock:TCS", symbol: "TCS", exchange: "NSE", subtitle: "Local Sub" });
    const mergedFill = mergeSpotlightItems([subtitleOnly], [
      item({ id: "stock:NSE:TCS", symbol: "TCS", exchange: "NSE", subtitle: "Remote Sub", logoid: "tcs-logo" }),
    ]);
    expect(mergedFill[0]).toEqual({ ...subtitleOnly, logoid: "tcs-logo" });
    expect(subtitleOnly.logoid).toBeUndefined();
  });

  it("dedupes an exchange-less remote row against a local NSE row by symbol (empty exchange is a wildcard)", () => {
    const local = item({
      id: "stock:NSE:BAJFINANCE",
      symbol: "BAJFINANCE",
      exchange: "NSE",
      title: "Local Bajaj Finance",
    });
    const remote = item({
      id: "stock::BAJFINANCE",
      symbol: "BAJFINANCE",
      title: "Server Bajaj Finance",
      logoid: "bajaj-logo",
    });

    const merged = mergeSpotlightItems([local], [remote]);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toEqual({ ...local, logoid: "bajaj-logo" });
    expect(merged[0]?.id).toBe("stock:NSE:BAJFINANCE");
    expect(merged[0]).not.toBe(local);
    expect(local.logoid).toBeUndefined();
  });

  it("dedupes an NSE remote row against an exchange-less local row by symbol (wildcard either side)", () => {
    const local = item({ id: "stock::BAJFINANCE", symbol: "BAJFINANCE", title: "Local Bajaj Finance" });
    const remote = item({
      id: "stock:NSE:BAJFINANCE",
      symbol: "BAJFINANCE",
      exchange: "NSE",
      subtitle: "NSE",
      logoid: "bajaj-logo",
    });

    const merged = mergeSpotlightItems([local], [remote]);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toEqual({ ...local, subtitle: "NSE", logoid: "bajaj-logo" });
    expect(local.logoid).toBeUndefined();
    expect(local.subtitle).toBeUndefined();
  });

  it("keeps both local NSE and BSE rows for one symbol; an exchange-less remote row adds no third row", () => {
    const localNse = item({ id: "stock:NSE:RELIANCE", symbol: "RELIANCE", exchange: "NSE" });
    const localBse = item({ id: "stock:BSE:RELIANCE", symbol: "RELIANCE", exchange: "BSE" });
    const remote = item({ id: "stock::RELIANCE", symbol: "RELIANCE", logoid: "reliance-logo" });

    const merged = mergeSpotlightItems([localNse, localBse], [remote]);

    expect(merged.map((entry) => entry.id)).toEqual(["stock:NSE:RELIANCE", "stock:BSE:RELIANCE"]);
    // The ambiguous exchange-less row fills the first wildcard match (NSE).
    expect(merged[0]).toEqual({ ...localNse, logoid: "reliance-logo" });
    expect(merged[1]).toBe(localBse);
  });

  it("keeps same-symbol listings on different exchanges, and symbol-less items distinct", () => {
    const local = item({ id: "stock:NSE:RELIANCE", symbol: "RELIANCE", exchange: "NSE" });
    const remoteOtherExchange = item({ id: "stock:BSE:RELIANCE", symbol: "RELIANCE", exchange: "BSE" });
    const sectorA = item({ id: "sector:Energy", kind: "sector", title: "Energy" });
    const sectorB = item({ id: "sector:Banking", kind: "sector", title: "Banking" });
    const remoteSectorDup = item({ id: "sector:Energy", kind: "sector", title: "Energy (remote)" });

    const merged = mergeSpotlightItems([local, sectorA], [remoteOtherExchange, sectorB, remoteSectorDup]);

    expect(merged.map((entry) => entry.id)).toEqual([
      "stock:NSE:RELIANCE",
      "sector:Energy",
      "stock:BSE:RELIANCE",
      "sector:Banking",
    ]);
    expect(merged[1]).toBe(sectorA);
  });

  it("dedupes duplicates within each list (first wins) and tolerates empty/junk inputs", () => {
    const local = item({ id: "stock:NSE:INFY", symbol: "INFY", exchange: "NSE" });
    const localDup = item({ id: "stock:NSE:INFY", symbol: "INFY", exchange: "NSE", title: "Dup" });
    const remote = item({ id: "stock:NSE:SBIN", symbol: "SBIN", exchange: "NSE" });
    const remoteDup = item({ id: "stock:NSE:SBIN", symbol: "SBIN", exchange: "NSE", title: "Dup" });

    const merged = mergeSpotlightItems([local, localDup], [remote, remoteDup]);
    expect(merged.map((entry) => entry.id)).toEqual(["stock:NSE:INFY", "stock:NSE:SBIN"]);
    expect(merged[0]).toBe(local);
    expect(merged[1]).toBe(remote);

    expect(mergeSpotlightItems([], [])).toEqual([]);
    expect(mergeSpotlightItems(null as unknown as SpotlightItem[], undefined as unknown as SpotlightItem[])).toEqual([]);
  });
});

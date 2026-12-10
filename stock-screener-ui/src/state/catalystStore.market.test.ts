// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "solid-js";

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }));

vi.mock("../api/catalysts", () => ({
  CATALYST_DEFAULT_SECTOR: "all",
  CATALYST_MARKET: "india",
  CATALYST_DEFAULT_MARKET: "india",
  DEFAULT_CATALYST_MARKET: "india",
  fetchCatalystsToday: (...args: unknown[]) => mockFetch(...args),
}));

import type { CatalystToday } from "../api/catalysts";
import { __resetCatalystStore, useCatalystToday } from "./catalystStore";

function payload(marketId: string, asOf: string): CatalystToday {
  return {
    as_of: asOf,
    market_id: marketId,
    market:
      marketId === "america"
        ? {
            indices: [
              { id: "spx", label: "S&P 500", last: 6000, change_pct: 0.5 },
              { id: "ndx", label: "NASDAQ 100", last: 21000, change_pct: -0.2 },
            ],
            vix: 15.2,
          }
        : {
            nifty: { last: 25304.2, change_pct: 0.3 },
            sensex: { last: 82300, change_pct: 0.4 },
            vix: 16.31,
          },
    sector: null,
    available_sectors: [],
    rows: [],
    counts: { high: 0, medium: 0, low: 0, total: 0 },
    warnings: [],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

const INDIA = payload("india", "2026-12-10T10:00:00+05:30");
const AMERICA = payload("america", "2026-12-10T10:00:00-05:00");

type Store = ReturnType<typeof useCatalystToday>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function marketOf(store: Store): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s = store as any;
  const accessor = s.market ?? s.marketId ?? s.currentMarket;
  return typeof accessor === "function" ? accessor() : accessor;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function setMarketOf(store: Store): (market: string) => void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s = store as any;
  return (s.setMarket ?? s.setMarketId) as (market: string) => void;
}

function deferredQueue(): {
  resolvers: Array<(value: CatalystToday) => void>;
  signals: Array<AbortSignal | undefined>;
} {
  const resolvers: Array<(value: CatalystToday) => void> = [];
  const signals: Array<AbortSignal | undefined> = [];
  mockFetch.mockReset();
  mockFetch.mockImplementation((signal?: AbortSignal) => {
    signals.push(signal);
    return new Promise<CatalystToday>((done) => {
      resolvers.push(done);
    });
  });
  return { resolvers, signals };
}

beforeEach(() => {
  vi.useFakeTimers();
  __resetCatalystStore();
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(INDIA);
});

afterEach(() => {
  __resetCatalystStore();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "hidden");
});

describe("useCatalystToday market switching", () => {
  it("setMarket('america') clears india data, resets sector to all, next load requests america", async () => {
    let store!: Store;
    const dispose = createRoot((root) => {
      store = useCatalystToday();
      return root;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.data()).toBe(INDIA);
    expect(marketOf(store)).toBe("india");
    expect(mockFetch.mock.calls[0][2]).toBe("india");

    store.setSector("technology");
    await vi.advanceTimersByTimeAsync(0);
    expect(store.sector()).toBe("technology");
    expect(store.data()).toBe(INDIA);

    mockFetch.mockClear();
    const setMarket = setMarketOf(store);
    expect(typeof setMarket).toBe("function");
    setMarket("america");

    // Synchronous invalidation, before the america payload lands.
    expect(store.data()).toBeNull();
    expect(store.sector()).toBe("all");
    expect(marketOf(store)).toBe("america");

    // Trigger the next load explicitly if setMarket did not already start one;
    // an in-flight america load is single-flight, so this stays one request.
    store.refresh();
    await vi.advanceTimersByTimeAsync(0);

    mockFetch.mockResolvedValueOnce(AMERICA);
    store.refresh();
    await vi.advanceTimersByTimeAsync(0);

    expect(mockFetch).toHaveBeenCalled();
    const americaCalls = mockFetch.mock.calls.filter((call) => call[2] === "america");
    expect(americaCalls.length).toBeGreaterThan(0);
    expect(americaCalls[0][1]).toBe("all");
    await vi.advanceTimersByTimeAsync(0);
    expect(store.data()).toBe(AMERICA);
    dispose();
  });

  it("a late india response resolving before america does not populate data after the switch", async () => {
    const { resolvers } = deferredQueue();
    const store = useCatalystToday();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][2]).toBe("india");

    const setMarket = setMarketOf(store);
    expect(typeof setMarket).toBe("function");
    setMarket("america");
    expect(store.data()).toBeNull();
    expect(store.sector()).toBe("all");

    if (mockFetch.mock.calls.length < 2) store.refresh();
    expect(mockFetch.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(mockFetch.mock.calls[1][2]).toBe("america");

    // The india request resolves late, after the switch.
    resolvers[0](INDIA);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.data()).toBeNull();

    resolvers[1](AMERICA);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.data()).toBe(AMERICA);
    expect(store.sector()).toBe("all");
  });

  it("a late india response resolving after america landed does not overwrite america", async () => {
    const { resolvers } = deferredQueue();
    const store = useCatalystToday();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const setMarket = setMarketOf(store);
    expect(typeof setMarket).toBe("function");
    setMarket("america");
    if (mockFetch.mock.calls.length < 2) store.refresh();
    expect(mockFetch.mock.calls[1][2]).toBe("america");

    resolvers[1](AMERICA);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.data()).toBe(AMERICA);

    resolvers[0](INDIA);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.data()).toBe(AMERICA);
    expect(store.sector()).toBe("all");
    expect(marketOf(store)).toBe("america");
  });
});

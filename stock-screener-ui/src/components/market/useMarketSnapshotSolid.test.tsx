// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { MarketSnapshot, MarketUniverse } from "../../types/marketScreener";
import {
  isLiveUniverse,
  useMarketSnapshotSolid,
  MARKET_CLOSED_POLL_MS,
  MARKET_LIVE_POLL_MS,
  type UseMarketSnapshotResult,
} from "./useMarketSnapshotSolid";

const api = vi.hoisted(() => ({
  fetchMarketSnapshot: vi.fn(),
  readCachedMarketSnapshot: vi.fn(),
  writeCachedMarketSnapshot: vi.fn(),
}));

vi.mock("../../api/marketScreener", async (importOriginal) => {
  // Spread the real module so pure helpers the hook gains (e.g.
  // mergeSnapshotDelta) flow through unmocked; only the IO is stubbed.
  const actual = await importOriginal<typeof import("../../api/marketScreener")>();
  return {
    ...actual,
    fetchMarketSnapshot: api.fetchMarketSnapshot,
    readCachedMarketSnapshot: api.readCachedMarketSnapshot,
    writeCachedMarketSnapshot: api.writeCachedMarketSnapshot,
  };
});

// Session clocks are the gate under test — never let the wall clock decide.
const clock = vi.hoisted(() => ({
  isMarketOpenNow: vi.fn(() => true),
  isUsMarketOpen: vi.fn(() => true),
}));

vi.mock("../../state/holidays", () => ({ isMarketOpenNow: clock.isMarketOpenNow }));
vi.mock("../../utils/marketClock", () => ({ isUsMarketOpen: clock.isUsMarketOpen }));

function snapshot(): MarketSnapshot {
  return {
    asOf: "2026-11-17T10:00:00Z",
    universe: "all_equity",
    total: 0,
    updateMode: "streaming",
    rows: [],
  };
}

/** Flush microtasks (promise continuations), never wall-clock timers. */
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  vi.clearAllMocks();
  api.readCachedMarketSnapshot.mockReturnValue(null);
  api.fetchMarketSnapshot.mockResolvedValue(snapshot());
  clock.isMarketOpenNow.mockReturnValue(true);
  clock.isUsMarketOpen.mockReturnValue(true);
});

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.defineProperty(document, "hidden", { value: false, configurable: true });
});

describe("useMarketSnapshotSolid — enabled gate", () => {
  test("disabled: no fetch and neither loading nor error is surfaced", async () => {
    const [enabled] = createSignal(false);
    let result!: UseMarketSnapshotResult;
    render(() => {
      result = useMarketSnapshotSolid(() => "all_equity", { enabled });
      return <div data-testid="hook-host" />;
    });
    await flush();

    expect(api.fetchMarketSnapshot).not.toHaveBeenCalled();
    expect(result.isLoading()).toBe(false);
    expect(result.error()).toBeNull();
  });

  test("disabled: keeps the cached snapshot for an instant paint", async () => {
    const cached = snapshot();
    api.readCachedMarketSnapshot.mockReturnValue(cached);
    const [enabled] = createSignal(false);
    let result!: UseMarketSnapshotResult;
    render(() => {
      result = useMarketSnapshotSolid(() => "all_equity", { enabled });
      return <div data-testid="hook-host" />;
    });
    await flush();

    expect(result.snapshot()).toBe(cached);
    expect(result.rows()).toBe(cached.rows);
    expect(api.fetchMarketSnapshot).not.toHaveBeenCalled();
  });

  test("deferCacheUntilEnabled: no default-universe cache paint before the gate opens", async () => {
    const cached = snapshot();
    api.readCachedMarketSnapshot.mockReturnValue(cached);
    const [enabled, setEnabled] = createSignal(false);
    let result!: UseMarketSnapshotResult;
    render(() => {
      result = useMarketSnapshotSolid(() => "all_equity", {
        enabled,
        deferCacheUntilEnabled: true,
      });
      return <div data-testid="hook-host" />;
    });
    await flush();

    expect(result.snapshot()).toBeNull();
    expect(api.fetchMarketSnapshot).not.toHaveBeenCalled();

    setEnabled(true);
    await flush();
    expect(result.snapshot()).toEqual(cached);
    expect(api.readCachedMarketSnapshot).toHaveBeenCalled();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
  });

  test("enabling fetches once; disabling stops further fetches; re-enabling fetches again", async () => {
    const [enabled, setEnabled] = createSignal(false);
    let result!: UseMarketSnapshotResult;
    render(() => {
      result = useMarketSnapshotSolid(() => "all_equity", { enabled });
      return <div data-testid="hook-host" />;
    });
    await flush();
    expect(api.fetchMarketSnapshot).not.toHaveBeenCalled();

    setEnabled(true);
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(result.isLoading()).toBe(false);

    setEnabled(false);
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    setEnabled(true);
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
  });

  test("default (no enabled option) still fetches on mount", async () => {
    let result!: UseMarketSnapshotResult;
    render(() => {
      result = useMarketSnapshotSolid(() => "all_equity");
      return <div data-testid="hook-host" />;
    });
    await flush();

    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(api.fetchMarketSnapshot.mock.calls[0][0]).toMatchObject({ universe: "all_equity" });
    expect(result.isLoading()).toBe(false);
  });
});

describe("useMarketSnapshotSolid — live auto-refresh", () => {
  function mount(universe: () => MarketUniverse = () => "all_equity") {
    let result!: UseMarketSnapshotResult;
    render(() => {
      result = useMarketSnapshotSolid(universe);
      return <div data-testid="hook-host" />;
    });
    return result;
  }

  test("live market: every 2s tick issues exactly one fetch", async () => {
    vi.useFakeTimers();
    const calls = api.fetchMarketSnapshot;
    mount();
    await flush();
    expect(calls).toHaveBeenCalledTimes(1); // mount fetch

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(calls).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(calls).toHaveBeenCalledTimes(3);
    expect(MARKET_LIVE_POLL_MS).toBe(2_000);
    expect(clock.isMarketOpenNow).toHaveBeenCalled();
  });

  test("a still-running fetch is skipped, never queued", async () => {
    vi.useFakeTimers();
    let resolveHang!: (value: MarketSnapshot) => void;
    api.fetchMarketSnapshot
      .mockResolvedValueOnce(snapshot())
      .mockImplementationOnce(
        () => new Promise<MarketSnapshot>((resolve) => (resolveHang = resolve)),
      );
    mount();
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2); // in flight now

    // Two more ticks inside the 15s timeout window: both skip instead of
    // stacking a second request behind the hung one.
    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);

    resolveHang(snapshot());
    await flush();
    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(3);
  });

  test("closed market: ticks never fetch", async () => {
    vi.useFakeTimers();
    clock.isMarketOpenNow.mockReturnValue(false);
    mount();
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1); // mount only

    await vi.advanceTimersByTimeAsync(30_000);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
  });

  test("closed market: the re-check never fetches, even across 5 minutes", async () => {
    vi.useFakeTimers();
    clock.isMarketOpenNow.mockReturnValue(false);
    mount();
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1); // mount snapshot
    const checksAtMount = clock.isMarketOpenNow.mock.calls.length;

    // Two live-cadence windows: no request leaves while the session is closed.
    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS * 2);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    // At the re-check boundary the clock is read again, but the snapshot is
    // not: a closed session's cached print cannot have changed.
    await vi.advanceTimersByTimeAsync(MARKET_CLOSED_POLL_MS - MARKET_LIVE_POLL_MS * 2);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(clock.isMarketOpenNow.mock.calls.length).toBeGreaterThan(checksAtMount);

    // Five closed windows later the count is still one.
    await vi.advanceTimersByTimeAsync(MARKET_CLOSED_POLL_MS * 4);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
  });

  test("reopening: re-check only re-arms, polling resumes at MARKET_LIVE_POLL_MS", async () => {
    vi.useFakeTimers();
    clock.isMarketOpenNow.mockReturnValue(false);
    mount();
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    // Stay closed right up to the re-check boundary.
    await vi.advanceTimersByTimeAsync(MARKET_CLOSED_POLL_MS - 1);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    // The session reopens before the re-check fires. The re-check must not
    // fetch; its re-arm adopts the 2s cadence instead.
    clock.isMarketOpenNow.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS - 1);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
  });

  test("refresh(true) forces one fetch; the next auto tick is unforced", async () => {
    vi.useFakeTimers();
    const result = mount();
    await flush();
    expect(api.fetchMarketSnapshot.mock.calls[0][0]).toMatchObject({ force: false });

    result.refresh(true);
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
    expect(api.fetchMarketSnapshot.mock.calls[1][0]).toMatchObject({ force: true });

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(3);
    expect(api.fetchMarketSnapshot.mock.calls[2][0]).toMatchObject({ force: false });
  });

  test("switching universe re-evaluates the live predicate", async () => {
    vi.useFakeTimers();
    clock.isMarketOpenNow.mockReturnValue(true);
    clock.isUsMarketOpen.mockReturnValue(false);
    const [universe, setUniverse] = createSignal<MarketUniverse>("all_equity");
    mount(universe);
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2); // India is live

    setUniverse("us");
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(3); // switch always fetches once

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS * 3);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(3); // US closed → no polls
    expect(clock.isUsMarketOpen).toHaveBeenCalled();

    clock.isUsMarketOpen.mockReturnValue(true);
    // The session re-check detects the reopening without fetching: it only
    // re-arms. The first live fetch is another MARKET_LIVE_POLL_MS away.
    await vi.advanceTimersByTimeAsync(MARKET_CLOSED_POLL_MS - MARKET_LIVE_POLL_MS * 3);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(4);
  });

  test("isLiveUniverse routes US to the ET clock and everything else to IST", () => {
    clock.isUsMarketOpen.mockReturnValue(true);
    clock.isMarketOpenNow.mockReturnValue(false);
    expect(isLiveUniverse("us")).toBe(true);
    // Every USD universe is on the ET clock, not just the literal "us".
    expect(isLiveUniverse("us_sp500")).toBe(true);
    expect(isLiveUniverse("us_nasdaq")).toBe(true);
    expect(isLiveUniverse("us_dow")).toBe(true);
    expect(isLiveUniverse("nifty500")).toBe(false);
    expect(isLiveUniverse("all_equity")).toBe(false);

    clock.isUsMarketOpen.mockReturnValue(false);
    clock.isMarketOpenNow.mockReturnValue(true);
    expect(isLiveUniverse("us")).toBe(false);
    expect(isLiveUniverse("nifty50")).toBe(true);
    expect(isLiveUniverse("nse_fo")).toBe(true);
  });
});

describe("useMarketSnapshotSolid — tab visibility", () => {
  function mount() {
    let result!: UseMarketSnapshotResult;
    render(() => {
      result = useMarketSnapshotSolid(() => "all_equity");
      return <div data-testid="hook-host" />;
    });
    return result;
  }

  test("hidden tab pauses live polling; becoming visible refetches immediately and resumes", async () => {
    vi.useFakeTimers();
    mount();
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    setDocumentHidden(true);
    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS * 3);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    setDocumentHidden(false);
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2); // catch-up, not a full cadence later

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(3);
  });

  test("a tick that wakes while hidden (no visibility event yet) does not fetch", async () => {
    vi.useFakeTimers();
    mount();
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    setDocumentHidden(false);
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
  });

  test("closed market: becoming visible does not fetch", async () => {
    vi.useFakeTimers();
    clock.isMarketOpenNow.mockReturnValue(false);
    mount();
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    setDocumentHidden(true);
    setDocumentHidden(false);
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(MARKET_CLOSED_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
  });
});

describe("useMarketSnapshotSolid — wire format opt-in", () => {
  function mountWithOptions(options: Parameters<typeof useMarketSnapshotSolid>[1]) {
    let result!: UseMarketSnapshotResult;
    render(() => {
      result = useMarketSnapshotSolid(() => "all_equity", options);
      return <div data-testid="hook-host" />;
    });
    return result;
  }

  test("wireFormat: 'columns' reaches every fetch — mount, refresh and auto tick", async () => {
    vi.useFakeTimers();
    const result = mountWithOptions({ wireFormat: "columns" });
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(api.fetchMarketSnapshot.mock.calls[0][0]).toMatchObject({
      universe: "all_equity",
      format: "columns",
    });

    result.refresh(true);
    await flush();
    expect(api.fetchMarketSnapshot.mock.calls[1][0]).toMatchObject({
      format: "columns",
      force: true,
    });

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(3);
    expect(api.fetchMarketSnapshot.mock.calls[2][0]).toMatchObject({
      format: "columns",
      force: false,
    });
  });

  test("default (no wireFormat) sends no format param at all", async () => {
    mountWithOptions({});
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(api.fetchMarketSnapshot.mock.calls[0][0]).toMatchObject({ universe: "all_equity" });
    expect(api.fetchMarketSnapshot.mock.calls[0][0]).not.toHaveProperty("format");
  });
});

describe("useMarketSnapshotSolid — filters accessor", () => {
  function mountWithOptions(options: Parameters<typeof useMarketSnapshotSolid>[1]) {
    let result!: UseMarketSnapshotResult;
    render(() => {
      result = useMarketSnapshotSolid(() => "all_equity", options);
      return <div data-testid="hook-host" />;
    });
    return result;
  }

  test("empty filters omit the param and do not refetch; a change refetches with them", async () => {
    const [filters, setFilters] = createSignal<Record<string, string>>({});
    const result = mountWithOptions({ filters });
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(api.fetchMarketSnapshot.mock.calls[0][0]).not.toHaveProperty("filters");

    // A new empty record is the identical URL — reusing the frame, not refetching.
    setFilters({});
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    setFilters({ q: "rel", above_sma200: "true" });
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
    expect(api.fetchMarketSnapshot.mock.calls[1][0]).toMatchObject({
      filters: { q: "rel", above_sma200: "true" },
    });

    // Same entries in a new record (any key order) are still the identical URL.
    setFilters({ above_sma200: "true", q: "rel" });
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);

    // Clearing the filters refetches once, back on the unfiltered frame.
    setFilters({});
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(3);
    expect(api.fetchMarketSnapshot.mock.calls[2][0]).not.toHaveProperty("filters");

    result.refresh();
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(4);
    expect(api.fetchMarketSnapshot.mock.calls[3][0]).not.toHaveProperty("filters");
  });

  test("active filters reach a manual refresh fetch, not only the change fetch", async () => {
    const [filters, setFilters] = createSignal<Record<string, string>>({ price_min: "100" });
    const result = mountWithOptions({ filters });
    await flush();
    expect(api.fetchMarketSnapshot.mock.calls[0][0]).toMatchObject({
      filters: { price_min: "100" },
    });

    setFilters({ price_min: "200" });
    await flush();
    expect(api.fetchMarketSnapshot.mock.calls[1][0]).toMatchObject({
      filters: { price_min: "200" },
    });

    result.refresh();
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(3);
    expect(api.fetchMarketSnapshot.mock.calls[2][0]).toMatchObject({
      filters: { price_min: "200" },
    });
  });

  test("no filters accessor (hub caller) sends no filters param", async () => {
    mountWithOptions({});
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(api.fetchMarketSnapshot.mock.calls[0][0]).not.toHaveProperty("filters");
  });

  test("filtered fetch does not write the universe paint cache; unfiltered does", async () => {
    const [filters, setFilters] = createSignal<Record<string, string>>({ price_min: "100" });
    mountWithOptions({ filters });
    await flush();
    expect(api.fetchMarketSnapshot.mock.calls[0][0]).toMatchObject({
      filters: { price_min: "100" },
    });
    // The paint cache is keyed by universe alone: a filtered frame written
    // there would be painted by unfiltered hub consumers on their next mount.
    expect(api.writeCachedMarketSnapshot).not.toHaveBeenCalled();

    setFilters({});
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
    expect(api.fetchMarketSnapshot.mock.calls[1][0]).not.toHaveProperty("filters");
    expect(api.writeCachedMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(api.writeCachedMarketSnapshot.mock.calls[0][0]).toBe("all_equity");
    expect(api.writeCachedMarketSnapshot.mock.calls[0][1]).toEqual(snapshot());
  });
});

describe("useMarketSnapshotSolid — stream health, safety poll, external frames", () => {
  const V1 = "2026-11-17T10:00:00Z";
  const V2 = "2026-11-17T10:00:05Z";

  function mountWithOptions(options: Record<string, unknown>) {
    let result!: UseMarketSnapshotResult & Record<string, unknown>;
    render(() => {
      result = useMarketSnapshotSolid(
        () => "all_equity",
        options as never,
      ) as never;
      return <div data-testid="hook-host" />;
    });
    return result;
  }

  function framedSnapshot() {
    return {
      asOf: V1,
      universe: "all_equity",
      total: 2,
      updateMode: "streaming",
      rows: [
        { symbol: "AAA", close: 100 },
        { symbol: "BBB", close: 200 },
      ],
    } as unknown as MarketSnapshot;
  }

  const deltaFrame = (overrides: Record<string, unknown> = {}) => ({
    version: V2,
    sequence: 2,
    base_version: V1,
    as_of: V2,
    total: 2,
    upserts: [{ symbol: "AAA", close: 101 }],
    deletes: [] as string[],
    aggregates: { advancers: 2 },
    facets: {},
    ...overrides,
  });

  test("safety poll: healthy stream stretches the live cadence to safetyPollWhenHealthyMs", async () => {
    vi.useFakeTimers();
    const [healthy] = createSignal(true);
    mountWithOptions({ safetyPollWhenHealthyMs: 60_000, streamHealthy: healthy });
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    // The 2s live cadence must not fire while the stream is healthy.
    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS * 4);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000 - MARKET_LIVE_POLL_MS * 4);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
  });

  test("safety poll: dead stream keeps the 2s live cadence", async () => {
    vi.useFakeTimers();
    const [healthy] = createSignal(false);
    mountWithOptions({ safetyPollWhenHealthyMs: 60_000, streamHealthy: healthy });
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(MARKET_LIVE_POLL_MS);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(2);
  });

  test("closed market: healthy stream does not resurrect polling (60s re-check only)", async () => {
    vi.useFakeTimers();
    clock.isMarketOpenNow.mockReturnValue(false);
    const [healthy] = createSignal(true);
    mountWithOptions({ safetyPollWhenHealthyMs: 60_000, streamHealthy: healthy });
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
  });

  test("snapshotVersion exposes the loaded frame version", async () => {
    api.fetchMarketSnapshot.mockResolvedValue(framedSnapshot());
    const result = mountWithOptions({});
    await flush();
    expect(typeof result.snapshotVersion).toBe("function");
    expect((result.snapshotVersion as () => string | null)()).toBe(V1);
  });

  test("applyExternalFrame: in-sequence delta merges without fetching", async () => {
    api.fetchMarketSnapshot.mockResolvedValue(framedSnapshot());
    const result = mountWithOptions({});
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    expect(typeof result.applyExternalFrame).toBe("function");

    const applied = (result.applyExternalFrame as (f: unknown) => boolean)(deltaFrame());
    await flush();

    expect(applied).toBe(true);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1); // no refetch
    const rows = result.rows() as unknown as Array<{ symbol: string; close: number }>;
    expect(rows.find((r) => r.symbol === "AAA")?.close).toBe(101);
    expect(rows.find((r) => r.symbol === "BBB")?.close).toBe(200);
    expect((result.snapshotVersion as () => string | null)()).toBe(V2);
  });

  test("applyExternalFrame: stale/equal versions are dropped without fetching", async () => {
    api.fetchMarketSnapshot.mockResolvedValue(framedSnapshot());
    const result = mountWithOptions({});
    await flush();
    expect(typeof result.applyExternalFrame).toBe("function");
    const apply = result.applyExternalFrame as (f: unknown) => boolean;

    expect(
      apply(deltaFrame({ version: V1, base_version: "2026-11-17T09:59:55Z", as_of: V1 })),
    ).toBe(false);
    expect(
      apply(deltaFrame({ version: "2026-11-17T09:59:00Z", base_version: V1, as_of: "2026-11-17T09:59:00Z" })),
    ).toBe(false);
    await flush();

    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    const rows = result.rows() as unknown as Array<{ symbol: string; close: number }>;
    expect(rows.find((r) => r.symbol === "AAA")?.close).toBe(100);
    expect((result.snapshotVersion as () => string | null)()).toBe(V1);
  });

  test("applyExternalFrame: base_version gap is rejected (hub resyncs via fetch)", async () => {
    api.fetchMarketSnapshot.mockResolvedValue(framedSnapshot());
    const result = mountWithOptions({});
    await flush();
    expect(typeof result.applyExternalFrame).toBe("function");

    const applied = (result.applyExternalFrame as (f: unknown) => boolean)(
      deltaFrame({ base_version: "gap-version-not-current" }),
    );
    await flush();

    // Contract: the hook refuses the gapped delta (returns false); the hub
    // owns the resync fetch. No merge, no version advance.
    expect(applied).toBe(false);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    const rows = result.rows() as unknown as Array<{ symbol: string; close: number }>;
    expect(rows.find((r) => r.symbol === "AAA")?.close).toBe(100);
    expect((result.snapshotVersion as () => string | null)()).toBe(V1);
  });

  test("applyExternalFrame: a rejected base gap does not wedge deltas after the snapshot refreshes", async () => {
    api.fetchMarketSnapshot.mockResolvedValue(framedSnapshot());
    const result = mountWithOptions({});
    await flush();
    const apply = result.applyExternalFrame as (f: unknown) => boolean;

    // A real delta applies first, so any sequence tracker is seeded.
    expect(apply(deltaFrame())).toBe(true);
    // A gapped delta is rejected. It must not leave a tracker that every
    // later delta has to continue from.
    expect(
      apply(
        deltaFrame({
          version: "2026-11-17T10:00:10Z",
          sequence: 5,
          base_version: "gap-version-not-current",
          as_of: "2026-11-17T10:00:10Z",
        }),
      ),
    ).toBe(false);

    // Hub resync: a fresh REST snapshot becomes the new base.
    const refreshed = "2026-11-17T10:05:00Z";
    api.fetchMarketSnapshot.mockResolvedValue({ ...framedSnapshot(), asOf: refreshed });
    result.refresh();
    await flush();
    expect((result.snapshotVersion as () => string | null)()).toBe(refreshed);

    // The next delta chains from the refreshed base but not from the old
    // sequence (6 !== 2 + 1). It must apply: the base is the invariant.
    const nextVersion = "2026-11-17T10:05:05Z";
    expect(
      apply(
        deltaFrame({
          version: nextVersion,
          sequence: 6,
          base_version: refreshed,
          as_of: nextVersion,
        }),
      ),
    ).toBe(true);
    expect((result.snapshotVersion as () => string | null)()).toBe(nextVersion);
  });

  test("applyExternalFrame: an applied delta clears a cached stale snapshot", async () => {
    const cached = { ...framedSnapshot(), stale: true } as unknown as MarketSnapshot;
    api.readCachedMarketSnapshot.mockReturnValue(cached);
    // Keep the REST fetch pending so the delta lands on the cached paint.
    api.fetchMarketSnapshot.mockReturnValue(new Promise<MarketSnapshot>(() => {}));
    const result = mountWithOptions({});
    await flush();
    expect(result.stale()).toBe(true);

    expect((result.applyExternalFrame as (f: unknown) => boolean)(deltaFrame())).toBe(true);
    await flush();

    expect(result.stale()).toBe(false);
  });

  test("applyExternalFrame: full snapshot frame replaces rows without fetching", async () => {
    api.fetchMarketSnapshot.mockResolvedValue(framedSnapshot());
    const result = mountWithOptions({});
    await flush();
    expect(typeof result.applyExternalFrame).toBe("function");

    const applied = (result.applyExternalFrame as (f: unknown) => boolean)({
      version: V2,
      sequence: 2,
      as_of: V2,
      total: 1,
      rows: [{ symbol: "ZZZ", close: 999 }],
      aggregates: { advancers: 1 },
      facets: {},
    });
    await flush();

    expect(applied).toBe(true);
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    const rows = result.rows() as unknown as Array<{ symbol: string; close: number }>;
    expect(rows.map((r) => r.symbol)).toEqual(["ZZZ"]);
    expect((result.snapshotVersion as () => string | null)()).toBe(V2);
  });

  test("delta persists are throttled to one sessionStorage write per 5s", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-17T10:00:00Z"));
    api.fetchMarketSnapshot.mockResolvedValue(framedSnapshot());
    const result = mountWithOptions({});
    await flush();
    expect(api.fetchMarketSnapshot).toHaveBeenCalledTimes(1);
    api.writeCachedMarketSnapshot.mockClear();

    const apply = result.applyExternalFrame as (f: unknown) => boolean;
    expect(apply(deltaFrame())).toBe(true);
    expect(api.writeCachedMarketSnapshot).toHaveBeenCalledTimes(1);

    // A second delta inside the throttle window merges but does not persist.
    expect(
      apply(
        deltaFrame({
          version: "2026-11-17T10:00:10Z",
          sequence: 3,
          base_version: V2,
          as_of: "2026-11-17T10:00:10Z",
          upserts: [{ symbol: "BBB", close: 201 }],
        }),
      ),
    ).toBe(true);
    expect(api.writeCachedMarketSnapshot).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(
      apply(
        deltaFrame({
          version: "2026-11-17T10:00:15Z",
          sequence: 4,
          base_version: "2026-11-17T10:00:10Z",
          as_of: "2026-11-17T10:00:15Z",
          upserts: [{ symbol: "BBB", close: 202 }],
        }),
      ),
    ).toBe(true);
    expect(api.writeCachedMarketSnapshot).toHaveBeenCalledTimes(2);
  });
});

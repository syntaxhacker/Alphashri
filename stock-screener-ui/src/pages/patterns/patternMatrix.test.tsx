// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createEffect, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, waitFor } from "@solidjs/testing-library";

const fetchPatternMatrix = vi.hoisted(() => vi.fn());
vi.mock("@/api/chartPatterns", () => ({
  fetchPatternMatrix: (...args: unknown[]) => fetchPatternMatrix(...args),
}));

import {
  LIVE_HIT_ANCHOR_GRACE_MS,
  PATTERN_MATRIX_CACHE_MAX,
  PATTERN_MATRIX_CACHE_MS,
  __resetPatternMatrixCacheForTests,
  createPatternMatrixCache,
  evictPatternMatrixCache,
  fetchMatrixAll,
  fetchMatrixForTimeframe,
  mergeLiveHits,
  usePatternMatrix,
  usePatternMatrixAll,
  type LiveHitEntry,
} from "./patternMatrix";
import type { PatternHitDTO, PatternMatrixResponse } from "@/types/chartPatterns";

function liveHit(id: number): PatternHitDTO {
  return {
    id,
    symbol: `S${id}`,
    name: `S${id} Ltd.`,
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 70,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 100,
    end_price: 112.6,
    bars_ago: 1,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
  };
}

function payloadFor(tf: string): PatternMatrixResponse {
  return {
    universe: "nifty500",
    timeframes: [tf],
    rows: [],
    data_through: null,
  } as PatternMatrixResponse;
}

function payloadWithError(tf: string): PatternMatrixResponse {
  return {
    ...payloadFor(tf),
    errors: { [tf]: "unavailable" },
  } as PatternMatrixResponse;
}

function mockPerTf(overrides: Record<string, () => Promise<PatternMatrixResponse>> = {}) {
  fetchPatternMatrix.mockImplementation((_universe: string, opts: { timeframes?: string[] }) => {
    const tf = opts?.timeframes?.[0] ?? "";
    const override = overrides[tf];
    return override ? override() : Promise.resolve(payloadFor(tf));
  });
}

describe("fetchMatrixAll", () => {
  beforeEach(() => fetchPatternMatrix.mockReset());
  afterEach(() => cleanup());

  test("fetches every registry timeframe once, preserving order", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    const out = await fetchMatrixAll(cache, "nifty500", ["5m", "1D", "15m"], "rk1");
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(3);
    expect(fetchPatternMatrix.mock.calls.map((c: unknown[]) => (c[1] as { timeframes: string[] }).timeframes)).toEqual([
      ["5m"],
      ["1D"],
      ["15m"],
    ]);
    expect(out.map((s) => s.timeframe)).toEqual(["5m", "1D", "15m"]);
    expect(out.every((s) => s.error === null && s.data?.timeframes[0] === s.timeframe)).toBe(true);
  });

  test("one timeframe rejecting does not blank the others (allSettled)", async () => {
    mockPerTf({ "5m": () => Promise.reject(new Error("5m boom")) });
    const cache = createPatternMatrixCache();
    const out = await fetchMatrixAll(cache, "nifty500", ["1D", "5m", "15m"], "rk1");
    const failed = out.find((s) => s.timeframe === "5m");
    expect(failed?.data).toBeNull();
    expect(failed?.error).toContain("5m boom");
    expect(out.filter((s) => s.timeframe !== "5m").every((s) => s.data !== null && s.error === null)).toBe(true);
  });

  test("a 200 payload carrying errors[tf] marks only that section errored", async () => {
    mockPerTf({ "5m": () => Promise.resolve(payloadWithError("5m")) });
    const cache = createPatternMatrixCache();
    const out = await fetchMatrixAll(cache, "nifty500", ["1D", "5m", "15m"], "rk1");
    const failed = out.find((s) => s.timeframe === "5m");
    expect(failed?.data).toBeNull();
    expect(failed?.error).toContain("5m");
    expect(failed?.error).toContain("unavailable");
    expect(out.filter((s) => s.timeframe !== "5m").every((s) => s.data !== null && s.error === null)).toBe(true);
  });

  test("payload-error responses are not cached, so a retry re-requests", async () => {
    fetchPatternMatrix
      .mockResolvedValueOnce(payloadWithError("5m"))
      .mockResolvedValue(payloadFor("5m"));
    const cache = createPatternMatrixCache();
    const first = await fetchMatrixAll(cache, "nifty500", ["5m"], "rk1");
    expect(first[0]?.error).toContain("unavailable");
    const second = await fetchMatrixAll(cache, "nifty500", ["5m"], "rk1");
    expect(second[0]?.error).toBeNull();
    expect(second[0]?.data).not.toBeNull();
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
  });

  test("reuses the per-timeframe cache within the same refresh key, refetches for a fresh cache", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    await fetchMatrixAll(cache, "nifty500", ["1D", "5m"], "rk1");
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
    await fetchMatrixAll(cache, "nifty500", ["1D", "5m"], "rk1");
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);

    const fresh = createPatternMatrixCache();
    await fetchMatrixAll(fresh, "nifty500", ["1D", "5m"], "rk1");
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(4);
  });

  test("single-flight: concurrent per-timeframe fetches share one request", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    const [a, b] = await Promise.all([
      fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1"),
      fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1"),
    ]);
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  test("failed fetches are not cached, so a retry re-requests", async () => {
    fetchPatternMatrix.mockRejectedValueOnce(new Error("boom")).mockResolvedValue(payloadFor("1D"));
    const cache = createPatternMatrixCache();
    await expect(fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1")).rejects.toThrow("boom");
    await expect(fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1")).resolves.toEqual(payloadFor("1D"));
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
  });

  test("expired payloads are reclaimed on the next query instead of pinned for the session", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    const nowSpy = vi.spyOn(Date, "now");
    let now = Date.now();
    nowSpy.mockImplementation(() => now);
    try {
      for (let i = 0; i < 500; i += 1) {
        now += PATTERN_MATRIX_CACHE_MS + 1; // every earlier entry is expired
        await fetchMatrixForTimeframe(cache, `U${i % 50}`, `${i % 12}`);
      }
    } finally {
      nowSpy.mockRestore();
    }
    // 500 distinct queries, one live at a time: no expired payload is kept.
    expect(cache.size).toBe(1);
  });

  test("a long session of distinct queries stays at the cache cap", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    for (let i = 0; i < 500; i += 1) {
      await fetchMatrixForTimeframe(cache, `U${i}`, "1D");
    }
    expect(cache.size).toBe(PATTERN_MATRIX_CACHE_MAX);
    // Oldest entries were evicted; the newest is still cached.
    expect(cache.has("U0|1D")).toBe(false);
    expect(cache.has("U499|1D")).toBe(true);
  });
});

describe("mergeLiveHits anchors", () => {
  test("anchors past the grace window are dropped so a long live session stays flat", () => {
    const t0 = Date.UTC(2026, 5, 15, 7, 30);
    let entries: LiveHitEntry[] = [];
    const sizes: number[] = [];
    for (let i = 1; i <= 500; i += 1) {
      entries = mergeLiveHits(entries, [liveHit(i)], t0 + i * 30_000);
      if (i === 100 || i === 500) sizes.push(entries.length);
    }
    // One poll every 30s: the grace window holds a fixed handful of anchors,
    // not one per cell ever seen (100 -> 500 before the bound).
    expect(sizes[0]).toBeLessThanOrEqual(Math.ceil(LIVE_HIT_ANCHOR_GRACE_MS / 30_000) + 1);
    expect(sizes[1]).toBe(sizes[0]);
  });
});

describe("usePatternMatrix", () => {
  beforeEach(() => fetchPatternMatrix.mockReset());
  afterEach(() => cleanup());

  test("an empty timeframe list settles without fetching (no ids=[] wire call)", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    let latest: { loading: boolean; hasData: boolean; error: string | null } | null = null;
    const Probe = () => {
      const { data, loading, error } = usePatternMatrix(
        () => "nifty500",
        () => true,
        () => "rk1",
        () => [],
        cache,
      );
      createEffect(() => {
        latest = { loading: loading(), hasData: data() !== null, error: error() };
      });
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    // Past the 120ms debounce a fetch would have fired if one were queued.
    await new Promise((r) => setTimeout(r, 300));
    expect(fetchPatternMatrix).not.toHaveBeenCalled();
    expect(latest).toEqual({ loading: false, hasData: false, error: null });
  });

  test("a payload error surfaces on the error signal while keeping the data", async () => {
    mockPerTf({ "1D": () => Promise.resolve(payloadWithError("1D")) });
    const cache = createPatternMatrixCache();
    let latest: { loading: boolean; hasData: boolean; error: string | null } | null = null;
    const Probe = () => {
      const { data, loading, error } = usePatternMatrix(
        () => "nifty500",
        () => true,
        () => "rk1",
        () => ["1D"],
        cache,
      );
      createEffect(() => {
        latest = { loading: loading(), hasData: data() !== null, error: error() };
      });
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    await waitFor(() => {
      expect(latest?.error).toContain("1D");
      expect(latest?.error).toContain("unavailable");
    });
    expect(latest).toMatchObject({ loading: false, hasData: true });
  });
});

describe("usePatternMatrixAll", () => {
  beforeEach(() => fetchPatternMatrix.mockReset());
  afterEach(() => cleanup());

  test("marks only the failed section with an error while the others load rows", async () => {
    mockPerTf({ "5m": () => Promise.reject(new Error("5m boom")) });
    const cache = createPatternMatrixCache();
    let latest: Array<{ timeframe: string; error: string | null; loading: boolean; hasData: boolean }> = [];
    const Probe = () => {
      const { sections } = usePatternMatrixAll(
        () => "nifty500",
        () => true,
        () => "rk1",
        () => ["1D", "5m"],
        cache,
      );
      createEffect(() => {
        latest = sections().map((s) => ({
          timeframe: s.timeframe,
          error: s.error,
          loading: s.loading,
          hasData: s.data !== null,
        }));
      });
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    await waitFor(() => {
      expect(latest.find((s) => s.timeframe === "5m")?.error).toContain("5m boom");
    });
    expect(latest.find((s) => s.timeframe === "1D")).toMatchObject({ hasData: true, error: null, loading: false });
    expect(latest.find((s) => s.timeframe === "5m")).toMatchObject({ hasData: false, loading: false });
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
  });

  test("a fulfilled payload error marks only that section errored while the others load rows", async () => {
    mockPerTf({ "5m": () => Promise.resolve(payloadWithError("5m")) });
    const cache = createPatternMatrixCache();
    let latest: Array<{ timeframe: string; error: string | null; loading: boolean; hasData: boolean }> = [];
    const Probe = () => {
      const { sections } = usePatternMatrixAll(
        () => "nifty500",
        () => true,
        () => "rk1",
        () => ["1D", "5m"],
        cache,
      );
      createEffect(() => {
        latest = sections().map((s) => ({
          timeframe: s.timeframe,
          error: s.error,
          loading: s.loading,
          hasData: s.data !== null,
        }));
      });
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    await waitFor(() => {
      expect(latest.find((s) => s.timeframe === "5m")?.error).toContain("unavailable");
    });
    expect(latest.find((s) => s.timeframe === "1D")).toMatchObject({ hasData: true, error: null, loading: false });
    expect(latest.find((s) => s.timeframe === "5m")).toMatchObject({ hasData: false, loading: false });
  });

  test("retrySection resolving after a universe change lands nothing in the new scope and loading settles", async () => {
    const cache = createPatternMatrixCache();
    let resolveRetry!: (value: PatternMatrixResponse) => void;
    let retryGate: Promise<PatternMatrixResponse> | null = null;
    const payload = (universe: string, tf: string): PatternMatrixResponse =>
      ({ ...payloadFor(tf), universe, data_through: universe }) as PatternMatrixResponse;
    fetchPatternMatrix.mockImplementation((universe: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      if (retryGate && universe === "nifty500" && tf === "5m") {
        const gate = retryGate;
        retryGate = null;
        return gate;
      }
      return Promise.resolve(payload(universe, tf));
    });

    const [universeSig, setUniverseSig] = createSignal("nifty500");
    let api: ReturnType<typeof usePatternMatrixAll> | null = null;
    let globalLoading = true;
    let latest: Array<{
      timeframe: string;
      universe: string | null;
      error: string | null;
      loading: boolean;
    }> = [];
    const Probe = () => {
      api = usePatternMatrixAll(
        () => universeSig(),
        () => true,
        () => "rk1",
        () => ["1D", "5m"],
        cache,
      );
      createEffect(() => {
        globalLoading = api!.loading();
        latest = api!.sections().map((s) => ({
          timeframe: s.timeframe,
          universe: s.data?.universe ?? null,
          error: s.error,
          loading: s.loading,
        }));
      });
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    await waitFor(() => {
      expect(globalLoading).toBe(false);
      expect(latest.every((s) => s.universe === "nifty500" && !s.loading)).toBe(true);
    });

    // Start a section retry against the old universe and leave it in flight,
    // then switch universe underneath it.
    retryGate = new Promise<PatternMatrixResponse>((resolve) => {
      resolveRetry = resolve;
    });
    api!.retrySection("5m");
    await waitFor(() => {
      expect(latest.find((s) => s.timeframe === "5m")?.loading).toBe(true);
      expect(globalLoading).toBe(true);
    });

    setUniverseSig("nifty50");
    await waitFor(() => {
      expect(latest.every((s) => s.universe === "nifty50" && s.error === null && !s.loading)).toBe(true);
      expect(globalLoading).toBe(false);
    });

    // The stale retry resolves late with the OLD scope's payload: it must not
    // patch the new scope's sections, and loading must not stick on.
    resolveRetry(payload("nifty500", "5m"));
    await new Promise((r) => setTimeout(r, 100));
    expect(latest.find((s) => s.timeframe === "5m")).toMatchObject({
      universe: "nifty50",
      error: null,
      loading: false,
    });
    expect(latest.every((s) => s.universe === "nifty50")).toBe(true);
    expect(globalLoading).toBe(false);
  });
});

describe("shared matrix cache (fetch-count guards)", () => {
  beforeEach(() => {
    fetchPatternMatrix.mockReset();
    __resetPatternMatrixCacheForTests();
  });
  afterEach(() => {
    cleanup();
    __resetPatternMatrixCacheForTests();
    vi.restoreAllMocks();
  });

  test("two simultaneous hook consumers fetch each timeframe once", async () => {
    mockPerTf();
    const Probe = () => {
      usePatternMatrixAll(() => "nifty500", () => true, () => "rk1", () => ["1D", "5m"]);
      return <div data-testid="probe" />;
    };
    render(() => (
      <>
        <Probe />
        <Probe />
      </>
    ));
    await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalledTimes(2));
    // Let both debounce windows + promises settle; still exactly one per TF.
    await new Promise((r) => setTimeout(r, 300));
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
  });

  test("remount within the TTL issues no new fetches; expiry refetches", async () => {
    mockPerTf();
    const Probe = () => {
      usePatternMatrixAll(() => "nifty500", () => true, () => "rk1", () => ["1D"]);
      return <div data-testid="probe" />;
    };
    const first = render(() => <Probe />);
    await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalledTimes(1));
    first.unmount();

    // Remount (new hook instance, shared module cache): served from cache.
    render(() => <Probe />);
    await new Promise((r) => setTimeout(r, 300));
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(1);
    cleanup();

    // Past the TTL the same scope refetches.
    let now = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const cache = createPatternMatrixCache();
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1");
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1");
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
      now += PATTERN_MATRIX_CACHE_MS + 1;
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1");
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(3);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test("null-stamped entry does not join a later stamp (the reverse still joins)", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    await fetchMatrixForTimeframe(cache, "nifty500", "1D", null);
    // Pre-scan data: a stamp landing later means a scan may have rewritten
    // the stored hits, so the null-stamped entry must be replaced.
    await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1");
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);

    // Reverse direction: a stamped entry still answers the pre-summary race.
    const stampedFirst = createPatternMatrixCache();
    await fetchMatrixForTimeframe(stampedFirst, "nifty500", "5m", "rk1");
    await fetchMatrixForTimeframe(stampedFirst, "nifty500", "5m", null);
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(3);

    // Two distinct non-null stamps still invalidate (completed scan).
    const scanCache = createPatternMatrixCache();
    await fetchMatrixForTimeframe(scanCache, "nifty500", "1D", "rk1");
    await fetchMatrixForTimeframe(scanCache, "nifty500", "1D", "rk2");
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(5);
  });

  test("null-stamped pre-scan entry is refetched once a stamp lands, within TTL", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    let now = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", null);
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(1);

      // Still inside the 60s TTL, but a stamp landed late (slow summary /
      // view return): the pre-scan payload cannot answer the stamped scope.
      now += 30_000;
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1");
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);

      // The entry now carries rk1: explicit eviction (fresh scan) forces the
      // next fetch...
      evictPatternMatrixCache(cache, "nifty500", "1D");
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk2");
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(3);

      // ...after which the same stamp joins and a distinct one replaces.
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk2");
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(3);
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk3");
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(4);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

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
  PATTERN_MATRIX_CACHE_MS,
  __resetPatternMatrixCacheForTests,
  createPatternMatrixCache,
  evictPatternMatrixCache,
  fetchMatrixAll,
  fetchMatrixForTimeframe,
  usePatternMatrix,
  usePatternMatrixAll,
} from "./patternMatrix";
import type { PatternMatrixResponse } from "@/types/chartPatterns";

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

  test("null-stamped entry is reused once the summary stamp lands (and vice versa)", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    await fetchMatrixForTimeframe(cache, "nifty500", "1D", null);
    await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1");
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(1);

    const stampedFirst = createPatternMatrixCache();
    await fetchMatrixForTimeframe(stampedFirst, "nifty500", "5m", "rk1");
    await fetchMatrixForTimeframe(stampedFirst, "nifty500", "5m", null);
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);

    // Two distinct non-null stamps still invalidate (completed scan).
    const scanCache = createPatternMatrixCache();
    await fetchMatrixForTimeframe(scanCache, "nifty500", "1D", "rk1");
    await fetchMatrixForTimeframe(scanCache, "nifty500", "1D", "rk2");
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(4);
  });

  test("null-stamped entry joins a stamped request long after creation, within TTL (RC2)", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    let now = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", null);
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(1);

      // Past the old 5s unstamped grace, still inside the 60s TTL: the
      // stamp landing late (slow summary / view return) must join, not
      // refetch the same TF payload.
      now += 30_000;
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1");
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(1);

      // A null-stamped entry joins any stamp; explicit eviction (fresh
      // scan completion) is what forces the next fetch...
      evictPatternMatrixCache(cache, "nifty500", "1D");
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk2");
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);

      // ...after which the entry carries rk2, so a distinct stamp replaces
      // it while the same stamp joins.
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk2");
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
      await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk3");
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(3);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

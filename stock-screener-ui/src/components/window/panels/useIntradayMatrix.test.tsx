// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { createEffect, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PatternHitDTO,
  PatternMatrixResponse,
  PatternMatrixRow,
} from "@/types/chartPatterns";
import type { MarketRow } from "@/types/marketScreener";

const fetchPatternMatrix = vi.hoisted(() => vi.fn());
const startScan = vi.hoisted(() => vi.fn());
const streamJobStatus = vi.hoisted(() => vi.fn());
const fetchJob = vi.hoisted(() => vi.fn());
const fetchResults = vi.hoisted(() => vi.fn());
const fetchSummary = vi.hoisted(() => vi.fn());
const streamResults = vi.hoisted(() => vi.fn());
// Only the API boundary is mocked: scanNow must work against the real
// chartPatterns store, whose triggerScan never rejects (failures land in
// state.error) and whose pollJob supersedes any previously tracked job.
vi.mock("@/api/chartPatterns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/chartPatterns")>();
  return {
    ...actual,
    fetchPatternMatrix: (...args: unknown[]) => fetchPatternMatrix(...args),
    startScan: (...args: unknown[]) => startScan(...args),
    streamJobStatus: (...args: unknown[]) => streamJobStatus(...args),
    fetchJob: (...args: unknown[]) => fetchJob(...args),
    fetchResults: (...args: unknown[]) => fetchResults(...args),
    fetchSummary: (...args: unknown[]) => fetchSummary(...args),
    streamResults: (...args: unknown[]) => streamResults(...args),
    fetchActiveJobs: vi.fn().mockResolvedValue([]),
    fetchTimeframes: vi.fn().mockResolvedValue([]),
    fetchUniverses: vi.fn().mockResolvedValue({ universes: [], default: "" }),
    fetchPatternCatalog: vi.fn().mockResolvedValue({ families: [], patterns: [] }),
    fetchSymbolDetail: vi.fn(),
    fetchSymbolChart: vi.fn(),
  };
});

import {
  buildIntradayMatrixData,
  INTRADAY_NO_HITS_COPY,
  INTRADAY_SCAN_ERROR_COPY,
  latestHitForTimeframe,
  useIntradayMatrix,
  __resetIntradayMatrixCacheForTests,
  type IntradayMatrixData,
  type IntradayTf,
} from "./useIntradayMatrix";
import {
  createPatternMatrixCache,
  type PatternMatrixSectionState,
} from "@/pages/patterns/patternMatrix";
import { resetChartPatternsState } from "@/state/chartPatterns";

function makeHit(over: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "AAA",
    name: "AAA Ltd",
    timeframe: "5m",
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "forming",
    quality: "strong",
    confidence: 82,
    start_date: "2026-12-12T09:30:00+05:30",
    end_date: "2026-12-12T10:00:00+05:30",
    start_price: 98,
    end_price: 102,
    bars_ago: 2,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...over,
  } as PatternHitDTO;
}

function matrixRow(
  symbol: string,
  tf: IntradayTf,
  hitOver: Partial<PatternHitDTO> = {},
  rowOver: Partial<PatternMatrixRow> = {},
): PatternMatrixRow {
  const hit = makeHit({ id: tf === "5m" ? 11 : 12, symbol, timeframe: tf, ...hitOver });
  return {
    symbol,
    name: `${symbol} Ltd`,
    ltp: 100,
    day_change_pct: 2.3,
    timeframes: {
      [tf]: {
        direction: hit.direction,
        status: hit.status,
        count: 1,
        confidence: hit.confidence,
        patterns: [hit.pattern_id],
        best_id: hit.id,
      },
    },
    hits: [hit],
    best: hit,
    hit_count: 1,
    ...rowOver,
  } as PatternMatrixRow;
}

function payloadFor(
  tf: IntradayTf,
  rows: PatternMatrixRow[],
  universe = "nifty500",
  extra: Record<string, unknown> = {},
): PatternMatrixResponse {
  return {
    universe,
    timeframes: [tf],
    rows,
    data_through: "2026-12-12T10:00:00+05:30",
    ...extra,
  } as PatternMatrixResponse;
}

function mockPerTf(overrides: Record<string, () => Promise<PatternMatrixResponse>> = {}) {
  fetchPatternMatrix.mockImplementation(
    (universe: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      void universe;
      const override = overrides[tf];
      return override ? override() : Promise.resolve(payloadFor(tf as IntradayTf, []));
    },
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const SUMMARY = {
  scanned: 500,
  patterns: 0,
  in_view: 0,
  confirmed: 0,
  forming: 0,
  bullish: 0,
  bearish: 0,
  data_through: "2026-09-30",
};

beforeEach(() => {
  fetchPatternMatrix.mockReset();
  startScan.mockReset();
  streamJobStatus.mockReset();
  fetchJob.mockReset();
  fetchResults.mockReset();
  fetchSummary.mockReset();
  streamResults.mockReset();
  startScan.mockImplementation(async (req: { timeframe: string }) => ({
    job_id: `job-${req.timeframe}`,
    status: "queued",
    queue_position: null,
    queue_size: 1,
  }));
  streamJobStatus.mockImplementation(
    async (
      id: string,
      handlers: { onStatus?: (frame: Record<string, unknown>) => void } = {},
    ) => {
      handlers.onStatus?.({ job_id: id, status: "completed", done: 500, total: 500 });
    },
  );
  fetchJob.mockImplementation(async (id: string) => ({
    job_id: id,
    universe: "nifty500",
    timeframe: "5m",
    status: "completed",
    total: 500,
    done: 500,
    failed: 0,
    skipped: 0,
    queue_position: null,
    started_at: null,
    finished_at: null,
    data_through: null,
    error: null,
  }));
  fetchResults.mockResolvedValue({ items: [], total: 0, summary: SUMMARY, data_through: null });
  fetchSummary.mockResolvedValue(SUMMARY);
  streamResults.mockImplementation(
    async (_query: unknown, handlers: { onError?: (error: Error) => void } = {}) => {
      handlers.onError?.(new Error("stream unavailable"));
    },
  );
  resetChartPatternsState();
  __resetIntradayMatrixCacheForTests();
});

afterEach(() => {
  cleanup();
  resetChartPatternsState();
});

describe("buildIntradayMatrixData — merge semantics", () => {
  const section = (
    tf: IntradayTf,
    rows: PatternMatrixRow[],
    extra: Record<string, unknown> = {},
  ): PatternMatrixSectionState => ({
    timeframe: tf,
    loading: false,
    error: null,
    data: payloadFor(tf, rows, "nifty500", extra),
  });

  it("merges the same symbol across TFs once, with per-TF presence and best hit", () => {
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [
        section("5m", [matrixRow("AAA", "5m", { confidence: 82 })], ),
        section("15m", [matrixRow("AAA", "15m", { confidence: 75 })]),
      ],
    });
    expect(data.poolSize).toBe(1);
    const merged = data.bySymbol.get("AAA")!;
    expect(merged.has5m).toBe(true);
    expect(merged.has15m).toBe(true);
    expect(merged.bestHit?.confidence).toBe(82);
    expect(merged.bestTf).toBe("5m");
    expect(merged.hitCount).toBe(2);
    expect(data.byTf["5m"].status).toBe("ready");
    expect(data.errors).toEqual({ "5m": null, "15m": null });
  });

  it("keeps a single-TF symbol pooled with the other TF absent", () => {
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [section("5m", [matrixRow("AAA", "5m")]), section("15m", [])],
    });
    const merged = data.bySymbol.get("AAA")!;
    expect(merged.has5m).toBe(true);
    expect(merged.has15m).toBe(false);
    expect(merged.byTf["15m"].row).toBeNull();
  });

  it("surfaces the truncated flag and the latest data_through", () => {
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [
        section("5m", [], { truncated: true }),
        section("15m", [], { data_through: "2026-12-12T11:00:00+05:30" }),
      ],
    });
    expect(data.truncated).toBe(true);
    expect(data.truncatedByTf).toEqual({ "5m": true, "15m": false });
    expect(data.dataThrough).toBe("2026-12-12T11:00:00+05:30");
  });

  it("marks an errored TF in error while the other stays ready, and drops stale other-universe rows", () => {
    const failed: PatternMatrixSectionState = {
      timeframe: "5m",
      loading: false,
      error: "5m boom",
      data: null,
    };
    const stale = section("15m", [matrixRow("OLD", "15m")]);
    stale.data = payloadFor("15m", [matrixRow("OLD", "15m")], "nifty100");
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [failed, stale],
    });
    expect(data.byTf["5m"].status).toBe("error");
    expect(data.errors["5m"]).toBe("5m boom");
    expect(data.byTf["15m"].status).toBe("loading");
    expect(data.poolSize).toBe(0);
  });

  it("joins the snapshot by symbol and fails closed on a miss", () => {
    const snapshot: MarketRow = {
      symbol: "AAA",
      name: "AAA Snapshot",
      sector: "Energy",
      exchange: "NSE",
      close: 100,
      change: 4.2,
    } as MarketRow;
    const data = buildIntradayMatrixData({
      universe: "nifty500",
      sections: [
        section("5m", [matrixRow("AAA", "5m"), matrixRow("MISS", "5m")]),
        section("15m", []),
      ],
      snapshotRows: [snapshot],
    });
    expect(data.snapshotBySymbol.get("AAA")?.change).toBe(4.2);
    expect(data.bySymbol.get("AAA")?.snapshot?.sector).toBe("Energy");
    expect(data.bySymbol.get("MISS")?.snapshot).toBeNull();
  });

  it("latestHitForTimeframe prefers the cell best_id, then confidence/bars rank", () => {
    const row = matrixRow("AAA", "5m", { id: 11 });
    row.hits = [
      makeHit({ id: 21, timeframe: "5m", confidence: 99, bars_ago: 0 }),
      makeHit({ id: 11, timeframe: "5m", confidence: 70, bars_ago: 4 }),
      makeHit({ id: 31, timeframe: "15m", confidence: 100 }),
    ];
    // Cell best_id is 11 → that slim hit wins despite the higher-confidence sibling.
    expect(latestHitForTimeframe(row, "5m")?.id).toBe(11);
    row.timeframes["5m"]!.best_id = null;
    expect(latestHitForTimeframe(row, "5m")?.id).toBe(21);
    expect(latestHitForTimeframe(row, "15m")?.id).toBe(31);
  });

  it("exports the one shared no-hits copy", () => {
    expect(INTRADAY_NO_HITS_COPY).toBe("No 5m/15m pattern hits stored for NIFTY 500 yet.");
  });
});

describe("useIntradayMatrix", () => {
  it("two consumers share the module cache: exactly 2 requests for 5m+15m", async () => {
    mockPerTf({
      "5m": () => Promise.resolve(payloadFor("5m", [matrixRow("AAA", "5m")])),
      "15m": () => Promise.resolve(payloadFor("15m", [matrixRow("AAA", "15m")])),
    });
    const snapshots: IntradayMatrixData[] = [];
    const Probe = () => {
      const matrix = useIntradayMatrix(() => "nifty500", () => true);
      createEffect(() => {
        if (matrix.data().poolSize > 0) snapshots.push(matrix.data());
      });
      return <div data-testid="probe" />;
    };
    render(() => (
      <>
        <Probe />
        <Probe />
      </>
    ));
    await waitFor(() => {
      expect(snapshots.length).toBeGreaterThan(0);
    });
    await waitFor(() => {
      expect(snapshots.some((d) => d.byTf["5m"].status === "ready" && d.byTf["15m"].status === "ready")).toBe(true);
    });
    const tfs = fetchPatternMatrix.mock.calls
      .map((c: unknown[]) => (c[1] as { timeframes: string[] }).timeframes[0])
      .sort();
    expect(tfs).toEqual(["15m", "5m"]);
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
    const settled = snapshots.find(
      (d) => d.byTf["5m"].status === "ready" && d.byTf["15m"].status === "ready",
    );
    expect(settled?.bySymbol.get("AAA")?.has15m).toBe(true);
  });

  it("per-TF error isolation: 5m failing does not blank the 15m rows", async () => {
    mockPerTf({
      "5m": () => Promise.reject(new Error("5m boom")),
      "15m": () => Promise.resolve(payloadFor("15m", [matrixRow("AAA", "15m")])),
    });
    let latest: IntradayMatrixData | null = null;
    const Probe = () => {
      const matrix = useIntradayMatrix(() => "nifty500", () => true);
      createEffect(() => {
        latest = matrix.data();
      });
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    await waitFor(() => {
      expect(latest?.byTf["5m"].status).toBe("error");
    });
    expect(latest?.byTf["15m"].status).toBe("ready");
    expect(latest?.errors["5m"]).toContain("5m boom");
    expect(latest?.poolSize).toBe(1);
    expect(latest?.bySymbol.get("AAA")?.has15m).toBe(true);
    expect(latest?.loading).toBe(false);
  });

  it("refresh() bumps the key and refetches both TFs once more", async () => {
    mockPerTf();
    let refreshFn: (() => void) | null = null;
    let latest: IntradayMatrixData | null = null;
    const Probe = () => {
      const matrix = useIntradayMatrix(() => "nifty500", () => true);
      refreshFn = matrix.refresh;
      createEffect(() => {
        latest = matrix.data();
      });
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    await waitFor(() => {
      expect(latest?.byTf["5m"].status).toBe("ready");
    });
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
    // No manual cache clear: refresh() must evict the just-loaded unstamped
    // entry itself, so it refetches even inside the cache grace window.
    refreshFn?.();
    await waitFor(() => {
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(4);
    });
  });

  it("scanNow awaits each TF's job sequentially, then refreshes after both settle (real store)", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    let captured: ReturnType<typeof useIntradayMatrix> | null = null;
    let latest: IntradayMatrixData | null = null;
    const Probe = () => {
      const matrix = useIntradayMatrix(() => "nifty500", () => true, { cache });
      captured = matrix;
      createEffect(() => {
        latest = matrix.data();
      });
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    await waitFor(() => {
      expect(latest?.byTf["5m"].status).toBe("ready");
    });
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
    expect(captured?.scanning()).toBe(false);
    expect(captured?.scanError()).toBeNull();

    // Hold each job's stream open until the test emits its terminal frame.
    const gates: Array<{ id: string; complete: () => void }> = [];
    streamJobStatus.mockImplementation(
      (
        id: string,
        handlers: { onStatus?: (frame: Record<string, unknown>) => void } = {},
      ) =>
        new Promise<void>((resolve) => {
          gates.push({
            id,
            complete: () => {
              handlers.onStatus?.({ job_id: id, status: "completed", done: 500, total: 500 });
              resolve();
            },
          });
        }),
    );

    const scanPromise = captured!.scanNow();
    expect(captured?.scanning()).toBe(true);
    // Only the 5m POST is in flight: the 15m trigger must wait for the 5m
    // job to settle (a parallel trigger would stopPolling-supersede it).
    await waitFor(() => {
      expect(gates.map((gate) => gate.id)).toEqual(["job-5m"]);
    });
    expect(startScan.mock.calls.map((call: unknown[]) => (call[0] as { timeframe: string }).timeframe)).toEqual([
      "5m",
    ]);
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);

    gates[0].complete();
    await waitFor(() => {
      expect(gates.map((gate) => gate.id)).toEqual(["job-5m", "job-15m"]);
    });
    expect(
      startScan.mock.calls.map(
        (call: unknown[]) =>
          ({
            universe: (call[0] as { universe: string }).universe,
            timeframe: (call[0] as { timeframe: string }).timeframe,
            force: (call[0] as { force?: boolean }).force,
          }) as unknown,
      ),
    ).toEqual([
      { universe: "nifty500", timeframe: "5m", force: false },
      { universe: "nifty500", timeframe: "15m", force: false },
    ]);
    // Still no refresh until the 15m job settles.
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
    expect(captured?.scanning()).toBe(true);

    gates[1].complete();
    await scanPromise;
    expect(captured?.scanning()).toBe(false);
    expect(captured?.scanError()).toBeNull();
    await waitFor(() => {
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(4);
    });
  });

  it("scanNow on A broadcasts to B sharing the cache: B refetches, populates, mirrors scanning", async () => {
    const cache = createPatternMatrixCache();
    let matrixCalls = 0;
    fetchPatternMatrix.mockImplementation(
      (_universe: string, opts: { timeframes?: string[] }) => {
        matrixCalls++;
        void _universe;
        const tf = (opts?.timeframes?.[0] ?? "") as IntradayTf;
        // Empty before the scan, hits after it: B populating proves the
        // broadcast refetch, not just a cache replay.
        const rows = matrixCalls > 2 ? [matrixRow("AAA", tf)] : [];
        return Promise.resolve(payloadFor(tf, rows));
      },
    );
    let a: ReturnType<typeof useIntradayMatrix> | null = null;
    let b: ReturnType<typeof useIntradayMatrix> | null = null;
    let latestA: IntradayMatrixData | null = null;
    let latestB: IntradayMatrixData | null = null;
    const ProbeA = () => {
      const matrix = useIntradayMatrix(() => "nifty500", () => true, { cache });
      a = matrix;
      createEffect(() => {
        latestA = matrix.data();
      });
      return <div data-testid="probe-a" />;
    };
    const ProbeB = () => {
      const matrix = useIntradayMatrix(() => "nifty500", () => true, { cache });
      b = matrix;
      createEffect(() => {
        latestB = matrix.data();
      });
      return <div data-testid="probe-b" />;
    };
    render(() => (
      <>
        <ProbeA />
        <ProbeB />
      </>
    ));
    await waitFor(() => {
      expect(latestA?.byTf["5m"].status).toBe("ready");
      expect(latestB?.byTf["5m"].status).toBe("ready");
    });
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
    expect(latestB?.poolSize).toBe(0);
    expect(a?.scanning()).toBe(false);
    expect(b?.scanning()).toBe(false);

    const gates: Array<{ id: string; complete: () => void }> = [];
    streamJobStatus.mockImplementation(
      (
        id: string,
        handlers: { onStatus?: (frame: Record<string, unknown>) => void } = {},
      ) =>
        new Promise<void>((resolve) => {
          gates.push({
            id,
            complete: () => {
              handlers.onStatus?.({ job_id: id, status: "completed", done: 500, total: 500 });
              resolve();
            },
          });
        }),
    );

    const scanPromise = a!.scanNow();
    // Shared scanning: B mirrors A during the scan (its button disables).
    expect(a?.scanning()).toBe(true);
    expect(b?.scanning()).toBe(true);
    // A second trigger from the sibling panel is a no-op while A scans.
    await b!.scanNow();
    await waitFor(() => {
      expect(gates.map((gate) => gate.id)).toEqual(["job-5m"]);
    });
    expect(startScan.mock.calls.map((call: unknown[]) => (call[0] as { timeframe: string }).timeframe)).toEqual([
      "5m",
    ]);
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);

    gates[0].complete();
    await waitFor(() => {
      expect(gates.map((gate) => gate.id)).toEqual(["job-5m", "job-15m"]);
    });
    expect(b?.scanning()).toBe(true);

    gates[1].complete();
    await scanPromise;
    expect(a?.scanning()).toBe(false);
    expect(b?.scanning()).toBe(false);
    // Broadcast: one shared refetch (2 TFs) populates BOTH panels.
    await waitFor(() => {
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(4);
    });
    await waitFor(() => {
      expect(latestA?.poolSize).toBe(1);
      expect(latestB?.poolSize).toBe(1);
    });
    expect(latestB?.bySymbol.get("AAA")?.has5m).toBe(true);
    expect(latestB?.bySymbol.get("AAA")?.has15m).toBe(true);

    // Explicit refresh on B broadcasts the same way (evict + shared bump).
    b!.refresh();
    await waitFor(() => {
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(6);
    });
  });

  it("scanNow surfaces a POST 500 recorded in store state.error and still refreshes (real store)", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    let captured: ReturnType<typeof useIntradayMatrix> | null = null;
    let latest: IntradayMatrixData | null = null;
    const Probe = () => {
      const matrix = useIntradayMatrix(() => "nifty500", () => true, { cache });
      captured = matrix;
      createEffect(() => {
        latest = matrix.data();
      });
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    await waitFor(() => {
      expect(latest?.byTf["5m"].status).toBe("ready");
    });
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);

    // The real store catches the POST failure into state.error and resolves.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    startScan.mockImplementation(async (req: { timeframe: string }) => {
      if (req.timeframe === "5m") throw new Error("Pattern scan failed (500)");
      return { job_id: "job-15m", status: "queued", queue_position: null, queue_size: 1 };
    });
    await captured!.scanNow();
    expect(captured?.scanning()).toBe(false);
    // Raw backend text is console-only; the stored scanError is generic copy.
    expect(INTRADAY_SCAN_ERROR_COPY).toBe("Scan failed — try again.");
    expect(captured?.scanError()).toBe(INTRADAY_SCAN_ERROR_COPY);
    expect(captured?.scanError()).not.toContain("Pattern scan failed (500)");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("[intraday]"), "Pattern scan failed (500)");
    errorSpy.mockRestore();
    expect(startScan.mock.calls.map((call: unknown[]) => (call[0] as { timeframe: string }).timeframe)).toEqual([
      "5m",
      "15m",
    ]);
    await waitFor(() => {
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(4);
    });
  });

  it("scanNow surfaces a terminally failed job's error and still runs the next TF (real store)", async () => {
    mockPerTf();
    const cache = createPatternMatrixCache();
    let captured: ReturnType<typeof useIntradayMatrix> | null = null;
    let latest: IntradayMatrixData | null = null;
    const Probe = () => {
      const matrix = useIntradayMatrix(() => "nifty500", () => true, { cache });
      captured = matrix;
      createEffect(() => {
        latest = matrix.data();
      });
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    await waitFor(() => {
      expect(latest?.byTf["5m"].status).toBe("ready");
    });
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);

    streamJobStatus.mockImplementation(
      async (
        id: string,
        handlers: { onStatus?: (frame: Record<string, unknown>) => void } = {},
      ) => {
        if (id === "job-5m") {
          handlers.onStatus?.({ job_id: id, status: "failed", done: 10, total: 500, error: "detector exploded" });
        } else {
          handlers.onStatus?.({ job_id: id, status: "completed", done: 500, total: 500 });
        }
      },
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await captured!.scanNow();
    expect(captured?.scanning()).toBe(false);
    expect(captured?.scanError()).toBe(INTRADAY_SCAN_ERROR_COPY);
    expect(captured?.scanError()).not.toContain("detector exploded");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("[intraday]"), "detector exploded");
    errorSpy.mockRestore();
    expect(startScan.mock.calls.map((call: unknown[]) => (call[0] as { timeframe: string }).timeframe)).toEqual([
      "5m",
      "15m",
    ]);
    await waitFor(() => {
      expect(fetchPatternMatrix).toHaveBeenCalledTimes(4);
    });
  });

  it("scanNow is a no-op while disabled (USA seam)", async () => {
    mockPerTf();
    let captured: ReturnType<typeof useIntradayMatrix> | null = null;
    const Probe = () => {
      const matrix = useIntradayMatrix(() => "nifty500", () => false);
      captured = matrix;
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    await captured!.scanNow();
    expect(startScan).not.toHaveBeenCalled();
    expect(captured?.scanning()).toBe(false);
    expect(captured?.scanError()).toBeNull();
    expect(fetchPatternMatrix).not.toHaveBeenCalled();
  });

  it("stale race: a late response for the previous universe never overwrites the new one", async () => {
    const oldFlights: Record<string, ReturnType<typeof deferred<PatternMatrixResponse>>> = {
      "5m": deferred<PatternMatrixResponse>(),
      "15m": deferred<PatternMatrixResponse>(),
    };
    fetchPatternMatrix.mockImplementation(
      (universe: string, opts: { timeframes?: string[] }) => {
        const tf = (opts?.timeframes?.[0] ?? "5m") as IntradayTf;
        if (universe === "nifty500") return oldFlights[tf].promise;
        return Promise.resolve(payloadFor(tf, [matrixRow("NEW", tf)], universe));
      },
    );
    const [universe, setUniverse] = createSignal("nifty500");
    let latest: IntradayMatrixData | null = null;
    const Probe = () => {
      const matrix = useIntradayMatrix(universe, () => true);
      createEffect(() => {
        latest = matrix.data();
      });
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    // Switch universe while the nifty500 flights are still pending.
    setUniverse("nifty100");
    await waitFor(() => {
      expect(latest?.poolSize).toBe(1);
    });
    expect(latest?.bySymbol.has("NEW")).toBe(true);
    // Release the stale flights late; their rows must never appear.
    oldFlights["5m"].resolve(payloadFor("5m", [matrixRow("OLD", "5m")]));
    oldFlights["15m"].resolve(payloadFor("15m", [matrixRow("OLD", "15m")]));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(latest?.bySymbol.has("OLD")).toBe(false);
    expect(latest?.bySymbol.has("NEW")).toBe(true);
    expect(latest?.universe).toBe("nifty100");
  });

  it("disabled hook stays idle with an empty pool (USA desk seam)", async () => {
    mockPerTf();
    let latest: IntradayMatrixData | null = null;
    const Probe = () => {
      const matrix = useIntradayMatrix(() => "nifty500", () => false);
      createEffect(() => {
        latest = matrix.data();
      });
      return <div data-testid="probe" />;
    };
    render(() => <Probe />);
    await waitFor(() => {
      expect(latest?.byTf["5m"].status).toBe("idle");
    });
    expect(latest?.poolSize).toBe(0);
    expect(fetchPatternMatrix).not.toHaveBeenCalled();
  });
});

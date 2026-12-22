import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/chartPatterns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/chartPatterns")>();
  return {
    ...actual,
    fetchSymbolDetail: vi.fn(),
    fetchSymbolChart: vi.fn(),
    startScan: vi.fn(),
    streamJobStatus: vi.fn(),
    fetchActiveJobs: vi.fn(),
  };
});
vi.mock("./auth", () => ({ fetchWithAuth: vi.fn() }));

import {
  fetchActiveJobs,
  fetchSymbolChart,
  fetchSymbolDetail,
  startScan,
  streamJobStatus,
} from "../api/chartPatterns";
import {
  getChartPatternsState,
  loadActiveJobs,
  loadSymbolDetail,
  resetChartPatternsState,
  setSelectedSymbol,
  setUniverse,
  triggerScan,
} from "./chartPatterns";

const mockedDetail = vi.mocked(fetchSymbolDetail);
const mockedChart = vi.mocked(fetchSymbolChart);
const mockedStartScan = vi.mocked(startScan);
const mockedStreamJobStatus = vi.mocked(streamJobStatus);
const mockedFetchActiveJobs = vi.mocked(fetchActiveJobs);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const CHART = { symbol: "X", timeframe: "1D", candles: [], overlays: [] };

beforeEach(() => {
  vi.clearAllMocks();
  resetChartPatternsState();
  mockedChart.mockResolvedValue(CHART as never);
});

afterEach(() => {
  resetChartPatternsState();
});

describe("loadSymbolDetail stale-response ordering", () => {
  it("drops an older response that lands after a newer load for the same symbol", async () => {
    const first = deferred<unknown>();
    const other = deferred<unknown>();
    const latest = deferred<unknown>();
    mockedDetail
      .mockReturnValueOnce(first.promise as never)
      .mockReturnValueOnce(other.promise as never)
      .mockReturnValueOnce(latest.promise as never);

    const a = loadSymbolDetail("X");
    const b = loadSymbolDetail("Y");
    const c = loadSymbolDetail("X");

    latest.resolve({ symbol: "X", tag: "new" });
    await c;
    expect(getChartPatternsState().detail).toEqual({ symbol: "X", tag: "new" });

    // The first X request settles late. The selection is X again, so only the
    // request generation can reject it.
    first.resolve({ symbol: "X", tag: "old" });
    await a;
    expect(getChartPatternsState().detail).toEqual({ symbol: "X", tag: "new" });

    other.resolve({ symbol: "Y" });
    await b;
    expect(getChartPatternsState().detail).toEqual({ symbol: "X", tag: "new" });
    expect(getChartPatternsState().loading).toBe(false);
  });

  it("keeps a newer success when an older request fails late", async () => {
    const first = deferred<unknown>();
    const latest = deferred<unknown>();
    mockedDetail
      .mockReturnValueOnce(first.promise as never)
      .mockReturnValueOnce(latest.promise as never);

    const a = loadSymbolDetail("X");
    const c = loadSymbolDetail("X");
    latest.resolve({ symbol: "X", tag: "new" });
    await c;

    first.reject(new Error("old request failed"));
    await a;
    const state = getChartPatternsState();
    expect(state.error).toBeNull();
    expect(state.detail).toEqual({ symbol: "X", tag: "new" });
    expect(state.loading).toBe(false);
  });

  it("a late failure cannot reopen an error after the selection is cleared", async () => {
    const pending = deferred<unknown>();
    mockedDetail.mockReturnValueOnce(pending.promise as never);

    const load = loadSymbolDetail("X");
    setSelectedSymbol(null);
    pending.reject(new Error("late failure"));
    await load;

    const state = getChartPatternsState();
    expect(state.error).toBeNull();
    expect(state.loading).toBe(false);
  });
});

describe("triggerScan superseded-response ordering", () => {
  const JOB_B = { job_id: "job-B", status: "queued", queue_position: null, queue_size: 0 };
  const JOB_A = { job_id: "job-A", status: "queued", queue_position: null, queue_size: 0 };

  function primeTwoScans() {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    mockedStartScan
      .mockReturnValueOnce(first.promise as never)
      .mockReturnValueOnce(second.promise as never);
    mockedStreamJobStatus.mockImplementation(() => new Promise(() => {}));
    setUniverse("nifty500");
    const a = triggerScan(true);
    setUniverse("nifty50");
    const b = triggerScan(true);
    return { first, second, a, b };
  }

  it("a slower earlier scan cannot replace the newer scan's job", async () => {
    const { first, second, a, b } = primeTwoScans();

    second.resolve(JOB_B);
    await b;
    expect(getChartPatternsState().job?.job_id).toBe("job-B");

    first.resolve(JOB_A);
    await a;
    expect(getChartPatternsState().job?.job_id).toBe("job-B");
    expect(getChartPatternsState().scanning).toBe(true);
  });

  it("a slower earlier scan failure cannot clear the newer scan's scanning state", async () => {
    const { first, second, a, b } = primeTwoScans();

    second.resolve(JOB_B);
    await b;
    first.reject(new Error("A failed"));
    await a;

    const state = getChartPatternsState();
    expect(state.error).toBeNull();
    expect(state.scanning).toBe(true);
    expect(state.job?.job_id).toBe("job-B");
  });

  it("does not adopt an active job that resolves after a scan started", async () => {
    const active = deferred<unknown>();
    mockedFetchActiveJobs.mockReturnValueOnce(active.promise as never);
    mockedStartScan.mockResolvedValueOnce(JOB_B as never);
    mockedStreamJobStatus.mockImplementation(() => new Promise(() => {}));

    setUniverse("nifty500");
    const adopting = loadActiveJobs();
    await triggerScan(true);
    expect(getChartPatternsState().job?.job_id).toBe("job-B");

    active.resolve([
      { ...JOB_B, job_id: "job-old", status: "running", universe: "nifty500", timeframe: "1D" },
    ]);
    await adopting;
    expect(getChartPatternsState().job?.job_id).toBe("job-B");
    expect(getChartPatternsState().scanning).toBe(true);
  });
});

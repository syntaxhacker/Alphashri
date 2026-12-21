import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { JobDTO, PatternSummary } from "../types/chartPatterns";

vi.mock("../api/chartPatterns", async () => (await import("./chartPatternsTestFixtures")).chartPatternsApiMock());

import {
  fetchJob,
  fetchResults,
  fetchSummary,
  streamJobStatus,
  streamResults,
} from "../api/chartPatterns";
import type { JobStatusFrame } from "../api/chartPatterns";
import {
  POLL_INTERVAL_MS,
  getChartPatternsState,
  pollJob,
  resetChartPatternsState,
  setJob,
  setScanning,
  setUniverse,
} from "./chartPatterns";

const mockedFetchJob = vi.mocked(fetchJob);
const mockedFetchResults = vi.mocked(fetchResults);
const mockedFetchSummary = vi.mocked(fetchSummary);
const mockedStreamJobStatus = vi.mocked(streamJobStatus);
const mockedStreamResults = vi.mocked(streamResults);

const SUMMARY: PatternSummary = {
  scanned: 500,
  patterns: 12,
  in_view: 8,
  confirmed: 5,
  forming: 0,
  bullish: 4,
  bearish: 1,
  data_through: "2026-09-30",
};

function makeJob(overrides: Partial<JobDTO> = {}): JobDTO {
  return {
    job_id: "cpj_1",
    universe: "nifty500",
    timeframe: "1D",
    status: "running",
    total: 500,
    done: 10,
    failed: 0,
    skipped: 0,
    queue_position: null,
    started_at: null,
    finished_at: null,
    data_through: null,
    error: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetChartPatternsState();
  mockedFetchResults.mockResolvedValue({ items: [], total: 0, summary: SUMMARY, data_through: "2026-09-30" });
  mockedFetchSummary.mockResolvedValue(SUMMARY);
  mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
    handlers.onError?.(new Error("stream unavailable"));
  });
  mockedFetchJob.mockImplementation(() => new Promise(() => {}));
});

afterEach(() => {
  resetChartPatternsState();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("pollJob job stream", () => {
  it("status frames update the job and a terminal frame triggers the results refetch", async () => {
    setUniverse("nifty500");
    setJob(makeJob());
    setScanning(true);
    mockedStreamJobStatus.mockImplementation(async (id, handlers = {}) => {
      expect(id).toBe("cpj_1");
      handlers.onConnected?.({ job_id: "cpj_1", status: "running" });
      handlers.onStatus?.({ job_id: "cpj_1", status: "running", queue_position: 2, done: 120, total: 500 });
      handlers.onStatus?.({ job_id: "cpj_1", status: "completed", done: 500, total: 500 });
    });

    await pollJob("cpj_1");

    const state = getChartPatternsState();
    expect(state.job?.status).toBe("completed");
    expect(state.job?.done).toBe(500);
    expect(state.job?.queue_position).toBe(2);
    expect(state.scanning).toBe(false);
    expect(mockedFetchJob).not.toHaveBeenCalled();
    expect(mockedFetchResults).toHaveBeenCalled();
    expect(mockedFetchSummary).toHaveBeenCalled();
  });

  it("carries error_code and retryable from a failed status frame", async () => {
    setUniverse("nifty500");
    setJob(makeJob());
    setScanning(true);
    const failedFrame = {
      job_id: "cpj_1",
      status: "failed",
      done: 500,
      total: 500,
      error: "Market data was unavailable. Retry in a few minutes.",
      error_code: "market_data_unavailable",
      retryable: true,
    } as JobStatusFrame & { error_code: string; retryable: boolean };
    mockedStreamJobStatus.mockImplementation(async (_id, handlers = {}) => {
      handlers.onStatus?.(failedFrame);
    });

    await pollJob("cpj_1");

    const state = getChartPatternsState();
    expect(state.job?.status).toBe("failed");
    expect(state.job?.error).toBe("Market data was unavailable. Retry in a few minutes.");
    expect(state.job?.error_code).toBe("market_data_unavailable");
    expect(state.job?.retryable).toBe(true);
  });

  it("stream error resumes the poll loop", async () => {
    setUniverse("nifty500");
    setJob(makeJob());
    setScanning(true);
    mockedStreamJobStatus.mockImplementation(async (_id, handlers = {}) => {
      handlers.onStatus?.({ job_id: "cpj_1", status: "running", done: 40, total: 500 });
      handlers.onError?.(new Error("job stream unavailable"));
    });
    mockedFetchJob
      .mockResolvedValueOnce(makeJob({ status: "running", done: 60 }))
      .mockResolvedValueOnce(makeJob({ status: "completed", done: 500 }));

    await pollJob("cpj_1");
    expect(mockedFetchJob).toHaveBeenCalledTimes(1);
    expect(getChartPatternsState().job?.done).toBe(60);
    expect(getChartPatternsState().scanning).toBe(true);

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

    expect(mockedFetchJob).toHaveBeenCalledTimes(2);
    expect(getChartPatternsState().job?.status).toBe("completed");
    expect(getChartPatternsState().scanning).toBe(false);
    expect(mockedFetchResults).toHaveBeenCalled();
  });

  it("resync falls back to polling, which refetches the job once", async () => {
    setUniverse("nifty500");
    setJob(makeJob());
    setScanning(true);
    mockedStreamJobStatus.mockImplementation(async (_id, handlers = {}) => {
      handlers.onStatus?.({ job_id: "cpj_1", status: "running", done: 40, total: 500 });
      handlers.onResync?.();
    });
    mockedFetchJob.mockResolvedValue(makeJob({ status: "completed", done: 500 }));

    await pollJob("cpj_1");

    expect(mockedFetchJob).toHaveBeenCalledTimes(1);
    expect(getChartPatternsState().job?.status).toBe("completed");
    expect(mockedFetchResults).toHaveBeenCalled();
  });
});

/**
 * Structural perf guard: `chartPatterns.patch()` must not fan out to
 * subscribers when a setter re-writes the value the field already holds.
 * Consumers are all field-scoped (`subscribeToFields` / `useStoreSnapshot`),
 * so a suppressed notification for an unchanged field cannot change any
 * rendered value. Counted callbacks, not wall time.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobDTO } from "../types/chartPatterns";
import {
  getChartPatternsState,
  resetChartPatternsState,
  setJob,
  setTimeframe,
  setUniverse,
  subscribe,
  subscribeToFields,
} from "./chartPatterns";

afterEach(() => {
  resetChartPatternsState();
});

describe("chartPatterns patch notification", () => {
  it("does not notify global subscribers for an identical scalar write", () => {
    const cb = vi.fn();
    const unsub = subscribe(cb);
    try {
      setUniverse(getChartPatternsState().universe);
      expect(cb).not.toHaveBeenCalled();
      // A real change still notifies exactly once.
      setUniverse("nifty50");
      expect(cb).toHaveBeenCalledTimes(1);
    } finally {
      unsub();
    }
  });

  it("does not notify field subscribers for an identical write", () => {
    const onUniverse = vi.fn();
    const off = subscribeToFields(["universe"], onUniverse);
    try {
      setUniverse(getChartPatternsState().universe);
      expect(onUniverse).not.toHaveBeenCalled();
      setUniverse("nifty50");
      expect(onUniverse).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });

  it("keeps the state object identity for a no-op write", () => {
    const before = getChartPatternsState();
    setUniverse(getChartPatternsState().universe);
    expect(getChartPatternsState()).toBe(before);
  });

  it("notifies only the changed fields of a mixed patch", () => {
    setTimeframe("1h");
    const onTimeframe = vi.fn();
    const onSelected = vi.fn();
    const offTimeframe = subscribeToFields(["timeframe"], onTimeframe);
    const offSelected = subscribeToFields(["selectedTimeframes"], onSelected);
    try {
      // Re-applying the same primary timeframe patches both fields, but only
      // `selectedTimeframes` gets a new array: the unchanged scalar stays quiet.
      setTimeframe("1h");
      expect(onSelected).toHaveBeenCalledTimes(1);
      expect(onTimeframe).not.toHaveBeenCalled();
    } finally {
      offTimeframe();
      offSelected();
    }
  });

  it("does not notify job subscribers when the poll re-delivers equal content", () => {
    const job: JobDTO = {
      job_id: "job-1",
      universe: "nifty50",
      timeframe: "1D",
      status: "running",
      total: 10,
      done: 2,
      failed: 0,
      skipped: 0,
      queue_position: null,
      started_at: "2026-12-23T10:00:00Z",
      finished_at: null,
      data_through: null,
      error: null,
      provenance: { scan_reused: false, candles_cached: 0, candles_fetched: 0, prefilter_dropped: null, detector_version: 1, data_through: null },
    };
    const onJob = vi.fn();
    const off = subscribeToFields(["job"], onJob);
    try {
      setJob(job);
      expect(onJob).toHaveBeenCalledTimes(1);
      // The 2-10s poll rebuilds the DTO every tick; equal content must stay quiet.
      const reDelivered: JobDTO = {
        ...job,
        provenance: job.provenance ? { ...job.provenance } : job.provenance,
      };
      setJob(reDelivered);
      expect(onJob).toHaveBeenCalledTimes(1);
      // A real progress step still reaches the panel.
      setJob({ ...job, done: 3 });
      expect(onJob).toHaveBeenCalledTimes(2);
    } finally {
      off();
    }
  });
});

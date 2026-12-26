// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render, screen } from "@solidjs/testing-library";
import type { JobDTO } from "@/types/chartPatterns";
import { JobStatus } from "./JobStatus";
import { ScanProgress } from "./ScanProgress";

const JOB: JobDTO = {
  job_id: "cpj_abc",
  universe: "nifty500",
  timeframe: "1D",
  status: "running",
  total: 500,
  done: 210,
  failed: 3,
  skipped: 40,
  queue_position: null,
  started_at: "2026-10-03T09:00:00",
  finished_at: null,
  data_through: null,
  error: null,
};


describe("JobStatus", () => {
  afterEach(() => cleanup());

  test("always renders the contract testid when idle", () => {
    render(() => <JobStatus job={null} queuePosition={null} scanning={false} />);
    expect(screen.getByTestId("patterns-job-status")).toBeInTheDocument();
    expect(screen.getByText(/Idle/i)).toBeInTheDocument();
  });

  test("shows progress and failure/skip counts while running", () => {
    render(() => <JobStatus job={JOB} queuePosition={null} scanning />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Scanning 210/500");
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("3 failed");
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });

  test("groups large scan counts in Indian formatting", () => {
    render(() => (
      <JobStatus
        job={{ ...JOB, done: 1234567, total: 2345678, failed: 1234, skipped: 12345 }}
        queuePosition={null}
        scanning
      />
    ));
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Scanning 12,34,567/23,45,678");
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("1,234 failed");
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("12,345 skipped");
    cleanup();
    render(() => (
      <JobStatus
        job={{ ...JOB, status: "queued", queue_position: 1234, total: 0, done: 0 }}
        queuePosition={1234}
        scanning={false}
      />
    ));
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("position 1,234");
  });

  test("passes an annotated data-through stamp through verbatim", () => {
    render(() => (
      <JobStatus
        job={{ ...JOB, status: "completed", data_through: "2026-10-01 (delayed)" }}
        queuePosition={null}
        scanning={false}
      />
    ));
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("through 2026-10-01 (delayed)");
  });

  test("shows the bounded-queue position when queued", () => {
    render(() =>       <JobStatus
        job={{ ...JOB, status: "queued", queue_position: 2, total: 0, done: 0 }}
        queuePosition={2}
        scanning={false}
      />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("position 2");
  });

  test("reports the last completed scan", () => {
    render(() =>       <JobStatus
        job={{ ...JOB, status: "completed", data_through: "2026-09-30" }}
        queuePosition={null}
        scanning={false}
      />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("through 30 Sep 2026");
  });

  test("reports a completed scan without a data-through stamp", () => {
    render(() =>       <JobStatus
        job={{ ...JOB, status: "completed", data_through: null }}
        queuePosition={null}
        scanning={false}
      />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Last scan complete");
    expect(screen.getByTestId("patterns-job-status")).not.toHaveTextContent("through");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  test("reports a failed scan with the backend's human error", () => {
    render(() =>       <JobStatus
        job={{
          ...JOB,
          status: "failed",
          error: "Market data was unavailable. Retry in a few minutes.",
          error_code: "market_data_unavailable",
          retryable: true,
        }}
        queuePosition={null}
        scanning={false}
      />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent(
      "Market data was unavailable. Retry in a few minutes.",
    );
    expect(screen.getByTestId("patterns-job-status-hint")).toHaveTextContent(
      "Check the market data feed, then retry.",
    );
  });

  test("never renders a raw error code in place of the error", () => {
    render(() =>       <JobStatus
        job={{ ...JOB, status: "failed", error: null, error_code: "hit_cleanup_failed" }}
        queuePosition={null}
        scanning={false}
      />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Scan failed");
    expect(screen.getByTestId("patterns-job-status")).not.toHaveTextContent("hit_cleanup_failed");
    expect(screen.getByTestId("patterns-job-status-hint")).toHaveTextContent(
      "Partial results were discarded",
    );
  });

  test("shows a retry hint for a retryable failure with an unknown code", () => {
    render(() =>       <JobStatus
        job={{ ...JOB, status: "failed", error: "Scan failed upstream.", error_code: "something_new", retryable: true }}
        queuePosition={null}
        scanning={false}
      />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Scan failed upstream.");
    expect(screen.getByTestId("patterns-job-status-hint")).toHaveTextContent("Retry in a few minutes.");
  });

  test("omits the hint when a failure is not retryable", () => {
    render(() =>       <JobStatus
        job={{ ...JOB, status: "failed", error: "Scan failed upstream.", retryable: false }}
        queuePosition={null}
        scanning={false}
      />);
    expect(screen.queryByTestId("patterns-job-status-hint")).not.toBeInTheDocument();
  });

  test("reports a failed scan without an error message", () => {
    render(() =>       <JobStatus
        job={{ ...JOB, status: "failed", error: null }}
        queuePosition={null}
        scanning={false}
      />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Scan failed");
  });

  test("reports a cancelled scan", () => {
    render(() =>       <JobStatus job={{ ...JOB, status: "cancelled" }} queuePosition={null} scanning={false} />,
    );
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Scan cancelled");
  });

  test("shows only the skipped note when nothing failed", () => {
    render(() =>       <JobStatus
        job={{ ...JOB, status: "running", failed: 0, skipped: 40 }}
        queuePosition={null}
        scanning
      />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("40 skipped");
    expect(screen.getByTestId("patterns-job-status")).not.toHaveTextContent("failed");
  });

  test("omits the failure note when nothing failed or skipped", () => {
    render(() =>       <JobStatus
        job={{ ...JOB, status: "running", failed: 0, skipped: 0 }}
        queuePosition={null}
        scanning
      />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Scanning 210/500");
    expect(screen.getByTestId("patterns-job-status")).not.toHaveTextContent("(");
  });

  test("shows a bare Queued label with no position", () => {
    render(() =>       <JobStatus
        job={{ ...JOB, status: "queued", queue_position: null, total: 0, done: 0 }}
        queuePosition={null}
        scanning={false}
      />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Queued");
    expect(screen.getByTestId("patterns-job-status")).not.toHaveTextContent("position");
  });

  test("shows an indeterminate scanning message when total is unknown", () => {
    render(() => <JobStatus job={null} queuePosition={null} scanning />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Scanning…");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  test("marks a reused completed scan inline", () => {
    render(() =>       <JobStatus
        job={{ ...JOB, status: "completed", data_through: "2026-09-30", reused: true }}
        queuePosition={null}
        scanning={false}
      />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("through 30 Sep 2026");
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("reused (data unchanged)");
  });

  test("marks a reused scan inline when only provenance is present", () => {
    render(() =>       <JobStatus
        job={{
          ...JOB,
          status: "completed",
          data_through: "2026-09-30",
          provenance: {
            scan_reused: true,
            candles_cached: 480,
            candles_fetched: 20,
            prefilter_dropped: 12,
            detector_version: 3,
            data_through: "2026-09-30",
          },
        }}
        queuePosition={null}
        scanning={false}
      />);
    // Provenance is a toolbar-chip concern; the status line keeps its contract
    // and must never crash on the extra payload.
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Last scan complete");
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("through 30 Sep 2026");
  });

  test("reports a fresh completed scan with provenance normally", () => {
    render(() =>       <JobStatus
        job={{
          ...JOB,
          status: "completed",
          data_through: "2026-09-30",
          provenance: {
            scan_reused: false,
            candles_cached: 0,
            candles_fetched: 500,
            prefilter_dropped: 0,
            detector_version: 3,
            data_through: "2026-09-30",
          },
        }}
        queuePosition={null}
        scanning={false}
      />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Last scan complete");
    expect(screen.getByTestId("patterns-job-status")).not.toHaveTextContent("reused");
  });

  test("updates when the job prop changes", () => {
    const [job, setJob] = createSignal<JobDTO | null>(JOB);
    render(() => <JobStatus job={job()} queuePosition={null} scanning />);
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Scanning 210/500");

    setJob({ ...JOB, done: 400 });
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Scanning 400/500");
  });

  test("the message is a polite atomic live region that announces status transitions", () => {
    const [job, setJob] = createSignal<JobDTO | null>(null);
    const [scanning, setScanning] = createSignal(false);
    render(() => <JobStatus job={job()} queuePosition={null} scanning={scanning()} />);

    const live = screen.getByRole("status");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live).toHaveAttribute("aria-atomic", "true");
    expect(live).toHaveTextContent("Idle");

    setJob(JOB);
    setScanning(true);
    expect(live).toHaveTextContent("Scanning 210/500");

    setJob({ ...JOB, status: "completed", data_through: "2026-09-30" });
    setScanning(false);
    expect(live).toHaveTextContent("Last scan complete");
    expect(live).toHaveTextContent("through 30 Sep 2026");
  });

  test("while scanning, the progress surface is the only polite status", () => {
    render(() => (
      <>
        <JobStatus job={JOB} queuePosition={null} scanning />
        <ScanProgress job={JOB} scanning universe="nifty500" timeframe="1D" variant="banner" />
      </>
    ));
    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toHaveAttribute("data-testid", "patterns-scan-progress-live");
  });

  test("a failed scan leaves the announcement to the error alert, not a second polite status", () => {
    render(() => (
      <JobStatus
        job={{ ...JOB, status: "failed", error: "Scan broke." }}
        queuePosition={null}
        scanning={false}
      />
    ));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    // The visible text is kept.
    expect(screen.getByTestId("patterns-job-status")).toHaveTextContent("Scan broke.");
  });

  test("a failed job leaves failure logging to PatternsErrorCopy", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    render(() => (
      <JobStatus
        job={{ ...JOB, status: "failed", error: "job-status fixture: upstream exploded" }}
        queuePosition={null}
        scanning={false}
      />
    ));
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });

  test("a credential failure shows fixed copy and an actionable hint, not raw detail", () => {
    render(() => (
      <JobStatus
        job={{
          ...JOB,
          status: "failed",
          error: "503 upstox_credential_missing: Upstox isn't connected, so live data can't load.",
          error_code: "upstox_credential_missing",
          retryable: false,
        }}
        queuePosition={null}
        scanning={false}
      />
    ));
    const status = screen.getByTestId("patterns-job-status");
    expect(status).toHaveTextContent("Upstox isn't connected.");
    expect(status).not.toHaveTextContent("upstox_credential_missing");
    expect(screen.getByTestId("patterns-job-status-hint")).toHaveTextContent(
      "Connect Upstox in Settings → Brokers",
    );
  });
});

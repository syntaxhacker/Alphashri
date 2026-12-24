// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render, screen, fireEvent } from "@solidjs/testing-library";
import type { JobDTO } from "@/types/chartPatterns";
import { SCAN_PROGRESS_BANNER_HEIGHT_PX, ScanProgress, ScanCacheChip, getScanCacheState } from "./ScanProgress";


function makeJob(overrides: Partial<JobDTO> = {}): JobDTO {
  return {
    job_id: "cpj_test",
    universe: "nifty50",
    timeframe: "1h",
    status: "running",
    total: 50,
    done: 23,
    failed: 0,
    skipped: 0,
    queue_position: null,
    started_at: new Date(Date.now() - 46_000).toISOString(),
    finished_at: null,
    data_through: null,
    error: null,
    ...overrides,
  };
}

afterEach(() => cleanup());

describe("ScanProgress", () => {
  test("renders nothing when idle", () => {
    const { container } = render(() => <ScanProgress job={null} scanning={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  test("shows how many stocks are done while scanning", () => {
    render(() => <ScanProgress job={makeJob()} scanning universe="nifty50" timeframe="1h" />);
    expect(screen.getByTestId("patterns-scan-progress-count")).toHaveTextContent("23 / 50 stocks");
    expect(screen.getByTestId("patterns-scan-progress")).toHaveTextContent("Scanning NIFTY 50 · 1h");
  });

  test("labels the all_equity_tradeable universe while scanning", () => {
    render(() => <ScanProgress job={makeJob()} scanning universe="all_equity_tradeable" />);
    expect(screen.getByTestId("patterns-scan-progress")).toHaveTextContent("Scanning All NSE Tradeable Equity ·");
  });

  test("groups large done/total counts in the Indian locale", () => {
    render(() => (
      <ScanProgress
        job={makeJob({ done: 1234, total: 123456 })}
        scanning
        universe="nifty50"
        timeframe="1h"
      />
    ));
    expect(screen.getByTestId("patterns-scan-progress-count")).toHaveTextContent(
      "1,234 / 1,23,456 stocks",
    );
  });

  test("shows a starting state before the total is known", () => {
    render(() => <ScanProgress job={makeJob({ total: 0, done: 0 })} scanning universe="nifty50" timeframe="1h" />);
    expect(screen.getByTestId("patterns-scan-progress-count")).toHaveTextContent("Starting…");
  });

  test("shows the queue position when queued", () => {
    render(() =>       <ScanProgress
        job={makeJob({ status: "queued", done: 0, queue_position: 2 })}
        scanning={false}
        universe="nifty50"
        timeframe="1h"
      />);
    const el = screen.getByTestId("patterns-scan-progress");
    expect(el).toHaveTextContent("Queued");
    expect(el).toHaveTextContent("position 2");
  });

  test("banner variant keeps a queued scan on one fixed-height line", () => {
    render(() => <ScanProgress
      job={makeJob({ status: "queued", done: 0, total: 0, queue_position: 2 })}
      scanning={false}
      variant="banner"
      universe="nifty50"
      timeframe="1h"
    />);
    const el = screen.getByTestId("patterns-scan-progress");
    // Same reserved slot as the running banner: no layout jump on queue → run.
    expect(el.style.height).toBe(`${SCAN_PROGRESS_BANNER_HEIGHT_PX}px`);
    expect(el).toHaveTextContent("Queued NIFTY 50 · 1h (position 2)");
    expect(el).toHaveTextContent("Waiting for a free scan slot…");
    // The polite summary still owns the announcement, not the visible line.
    expect(screen.getByTestId("patterns-scan-progress-live")).toHaveTextContent(
      "Queued — NIFTY 50 · 1h (position 2)",
    );
  });

  test("renders nothing when the last job finished and no scan is active", () => {
    const { container } = render(() =>       <ScanProgress job={makeJob({ status: "completed" })} scanning={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  test("block variant shows the completion percent alongside done/total", () => {
    render(() => <ScanProgress job={makeJob()} scanning variant="block" universe="nifty50" timeframe="1h" />);
    expect(screen.getByTestId("patterns-scan-progress-count")).toHaveTextContent("23 / 50 stocks");
    expect(screen.getByTestId("patterns-scan-progress")).toHaveTextContent("46%");
  });

  test("banner variant shows compact done/total and percent", () => {
    render(() => <ScanProgress job={makeJob()} scanning variant="banner" universe="nifty50" timeframe="1h" />);
    const el = screen.getByTestId("patterns-scan-progress");
    expect(el).toHaveTextContent("Scanning NIFTY 50 · 1h");
    expect(screen.getByTestId("patterns-scan-progress-count")).toHaveTextContent("23/50 stocks · 46%");
    // Fixed height: ResultsSurface reserves exactly this in its scan slot.
    expect(el.style.height).toBe(`${SCAN_PROGRESS_BANNER_HEIGHT_PX}px`);
  });

  test("inline variant shows a one-line count", () => {
    render(() => <ScanProgress job={makeJob()} scanning variant="inline" universe="nifty50" timeframe="1h" />);
    expect(screen.getByTestId("patterns-scan-progress")).toHaveTextContent("23 / 50 stocks");
  });

  test("banner variant shows starting state when total is 0", () => {
    render(() =>       <ScanProgress
        job={makeJob({ total: 0, done: 0 })}
        scanning
        variant="banner"
        universe="nifty50"
        timeframe="1h"
      />);
    expect(screen.getByTestId("patterns-scan-progress-count")).toHaveTextContent("starting…");
  });

  test("inline variant shows starting state when total is 0", () => {
    render(() =>       <ScanProgress
        job={makeJob({ total: 0, done: 0 })}
        scanning
        variant="inline"
        universe="nifty50"
        timeframe="1h"
      />);
    expect(screen.getByTestId("patterns-scan-progress")).toHaveTextContent("starting…");
  });

  test("formats ETA in seconds", () => {
    vi.useFakeTimers();
    try {
      const now = new Date("2026-10-03T10:00:00Z").getTime();
      vi.setSystemTime(now);
      const startedAt = new Date(now - 46_000).toISOString();
      render(() =>         <ScanProgress
          job={makeJob({ started_at: startedAt, done: 23, total: 50 })}
          scanning
          variant="inline"
        />,
      );
      expect(screen.getByTestId("patterns-scan-progress")).toHaveTextContent("~54s left");
    } finally {
      vi.useRealTimers();
    }
  });

  test("formats ETA in minutes", () => {
    vi.useFakeTimers();
    try {
      const now = new Date("2026-10-03T10:00:00Z").getTime();
      vi.setSystemTime(now);
      const startedAt = new Date(now - 60_000).toISOString();
      render(() =>         <ScanProgress
          job={makeJob({ started_at: startedAt, done: 25, total: 50 })}
          scanning
          variant="inline"
        />,
      );
      expect(screen.getByTestId("patterns-scan-progress")).toHaveTextContent("~1 min left");
    } finally {
      vi.useRealTimers();
    }
  });

  test("reads a naive backend started_at as UTC when computing ETA", () => {
    vi.useFakeTimers();
    try {
      // now is 10:00Z; a naive 09:59:00 must be 60s ago (UTC), not 5h30m.
      vi.setSystemTime(new Date("2026-10-03T10:00:00Z").getTime());
      render(() => (
        <ScanProgress
          job={makeJob({ started_at: "2026-10-03 09:59:00", done: 25, total: 50 })}
          scanning
          variant="inline"
        />
      ));
      expect(screen.getByTestId("patterns-scan-progress")).toHaveTextContent("~1 min left");
    } finally {
      vi.useRealTimers();
    }
  });

  test("omits ETA before any stock finishes", () => {
    render(() => <ScanProgress job={makeJob({ total: 0, done: 0 })} scanning variant="inline" />);
    expect(screen.getByTestId("patterns-scan-progress")).not.toHaveTextContent("left");
  });

  // The reused state has one owner: the toolbar ScanCacheChip (with its
  // force re-run). ScanProgress renders only live states, so a finished
  // reused job renders nothing here. (Its page gates only mount it while a
  // scan is active, which made the old reused branch unreachable there.)
  test("renders nothing for a finished reused job (chip owns that state)", () => {
    const { container } = render(() =>       <ScanProgress
        job={makeJob({ status: "completed", reused: true, reused_age_sec: 720 })}
        scanning={false}
      />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId("patterns-scan-reused")).not.toBeInTheDocument();
  });

  test("updates when the job prop changes", () => {
    const [job, setJob] = createSignal(makeJob({ done: 23, total: 50 }));
    render(() => <ScanProgress job={job()} scanning universe="nifty50" timeframe="1h" />);
    expect(screen.getByTestId("patterns-scan-progress-count")).toHaveTextContent("23 / 50 stocks");

    setJob(makeJob({ done: 40, total: 50 }));
    expect(screen.getByTestId("patterns-scan-progress-count")).toHaveTextContent("40 / 50 stocks");
  });

  test("exposes a polite live summary separate from the progressbar", () => {
    render(() => <ScanProgress job={makeJob()} scanning universe="nifty50" timeframe="1h" />);
    const live = screen.getByTestId("patterns-scan-progress-live");
    expect(live).toHaveAttribute("role", "status");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live).toHaveAttribute("aria-atomic", "true");
    expect(live.className).toContain("sr-only");
    expect(live).toHaveTextContent("Scanning NIFTY 50 · 1h");
    expect(live).toHaveTextContent("23 of 50 stocks, 46%");

    // The bar itself must not be the live region — it would announce each tick.
    expect(screen.getByTestId("patterns-scan-progress-bar")).not.toHaveAttribute("aria-live");
  });

  test("the live summary announces progress changes", () => {
    const [job, setJob] = createSignal(makeJob({ done: 23, total: 50 }));
    render(() => <ScanProgress job={job()} scanning universe="nifty50" timeframe="1h" />);
    const live = screen.getByTestId("patterns-scan-progress-live");
    expect(live).toHaveTextContent("23 of 50 stocks");

    setJob(makeJob({ done: 40, total: 50 }));
    expect(live).toHaveTextContent("40 of 50 stocks");
  });

  test("the queued variant announces its queue position", () => {
    render(() => (
      <ScanProgress
        job={makeJob({ status: "queued", done: 0, queue_position: 2 })}
        scanning={false}
        universe="nifty50"
        timeframe="1h"
      />
    ));
    expect(screen.getByTestId("patterns-scan-progress-live")).toHaveTextContent(
      "Queued — NIFTY 50 · 1h (position 2)",
    );
  });
});

describe("getScanCacheState", () => {
  test("fresh when provenance shows a full recompute with no cached candles", () => {
    const job = makeJob({
      status: "completed",
      provenance: {
        scan_reused: false,
        candles_cached: 0,
        candles_fetched: 500,
        prefilter_dropped: 0,
        detector_version: 3,
        data_through: "2026-09-30",
      },
    });
    expect(getScanCacheState(job)).toEqual({ kind: "fresh", pct: null, age: null });
  });

  test("fresh without provenance (older backend, non-reused job)", () => {
    expect(getScanCacheState(makeJob({ status: "completed" }))).toEqual({
      kind: "fresh",
      pct: null,
      age: null,
    });
  });

  test("reused wins over any candle counts", () => {
    const job = makeJob({
      status: "completed",
      reused: true,
      reused_age_sec: 720,
      provenance: {
        scan_reused: true,
        candles_cached: 480,
        candles_fetched: 20,
        prefilter_dropped: 12,
        detector_version: 3,
        data_through: "2026-09-30",
      },
    });
    expect(getScanCacheState(job)).toEqual({ kind: "reused", pct: null, age: "12 min ago" });
  });

  test("reused via provenance alone even when the flag is absent", () => {
    const job = makeJob({
      status: "completed",
      provenance: {
        scan_reused: true,
        candles_cached: 500,
        candles_fetched: 0,
        prefilter_dropped: null,
        detector_version: 3,
        data_through: null,
      },
    });
    const cache = getScanCacheState(job);
    expect(cache.kind).toBe("reused");
    expect(cache.age).toBeNull();
  });

  test("mixed reports the rounded cache-hit share", () => {
    const job = makeJob({
      status: "completed",
      provenance: {
        scan_reused: false,
        candles_cached: 335,
        candles_fetched: 165,
        prefilter_dropped: null,
        detector_version: 3,
        data_through: "2026-09-30",
      },
    });
    expect(getScanCacheState(job)).toEqual({ kind: "mixed", pct: 67, age: null });
  });
});

describe("ScanCacheChip", () => {
  test("renders nothing without a job", () => {
    const { container } = render(() => <ScanCacheChip job={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  test("fresh chip for a fully computed scan", () => {
    render(() =>       <ScanCacheChip
        job={makeJob({
          status: "completed",
          provenance: {
            scan_reused: false,
            candles_cached: 0,
            candles_fetched: 500,
            prefilter_dropped: 0,
            detector_version: 3,
            data_through: "2026-09-30",
          },
        })}
      />);
    expect(screen.getByTestId("patterns-scan-status")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-scan-fresh")).toHaveTextContent("Fresh");
    expect(screen.queryByTestId("patterns-scan-reused")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-scan-reused-force")).not.toBeInTheDocument();
  });

  test("cached chip with age keeps the reused testid when reused", () => {
    render(() => <ScanCacheChip job={makeJob({ status: "completed", reused: true, reused_age_sec: 720 })} />);
    expect(screen.getByTestId("patterns-scan-status")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-scan-reused")).toHaveTextContent("Cached · 12 min ago");
  });

  test("cached chip without an age signal still labels the reuse", () => {
    render(() => <ScanCacheChip job={makeJob({ status: "completed", reused: true })} />);
    expect(screen.getByTestId("patterns-scan-reused")).toHaveTextContent("Cached");
  });

  test("mixed chip shows the cache-hit percent", () => {
    render(() =>       <ScanCacheChip
        job={makeJob({
          status: "completed",
          provenance: {
            scan_reused: false,
            candles_cached: 1,
            candles_fetched: 3,
            prefilter_dropped: null,
            detector_version: 3,
            data_through: null,
          },
        })}
      />);
    expect(screen.getByTestId("patterns-scan-fresh")).toHaveTextContent("Cache 25%");
  });

  test("force re-run action calls the handler when reused", async () => {
    const onForceRefresh = vi.fn();
    render(() =>       <ScanCacheChip
        job={makeJob({ status: "completed", reused: true, reused_age_sec: 60 })}
        onForceRefresh={onForceRefresh}
      />);
    fireEvent.click(screen.getByTestId("patterns-scan-reused-force"));
    expect(onForceRefresh).toHaveBeenCalledTimes(1);
  });

  test("tooltip exposes the cache layers as its accessible label", async () => {
    render(() =>       <ScanCacheChip
        job={makeJob({
          status: "completed",
          reused: true,
          reused_age_sec: 720,
          data_through: "2026-09-30",
          provenance: {
            scan_reused: true,
            candles_cached: 480,
            candles_fetched: 20,
            prefilter_dropped: 12,
            detector_version: 3,
            data_through: "2026-09-30",
          },
        })}
      />);
    fireEvent.mouseOver(screen.getByTestId("patterns-scan-reused"));
    expect(
      await screen.findByText(
        "Scan reused: yes (12 min ago) — data unchanged · Candle cache: 480 cached / 20 fetched · Prefilter dropped: 12 · Detector v3 · Data as of 30 Sep 2026",
      ),
    ).toBeInTheDocument();
  });

  test("tooltip degrades gracefully without provenance", async () => {
    render(() => <ScanCacheChip job={makeJob({ status: "completed", data_through: "2026-09-30" })} />);
    fireEvent.mouseOver(screen.getByTestId("patterns-scan-fresh"));
    expect(
      await screen.findByText("Scan reused: no — freshly computed · Data as of 30 Sep 2026"),
    ).toBeInTheDocument();
  });

  test("appears and updates when the job prop arrives after mount", () => {
    const [job, setJob] = createSignal<JobDTO | null>(null);
    render(() => <ScanCacheChip job={job()} />);
    expect(screen.queryByTestId("patterns-scan-status")).not.toBeInTheDocument();

    setJob(makeJob({ status: "completed" }));
    expect(screen.getByTestId("patterns-scan-fresh")).toHaveTextContent("Fresh");

    setJob(makeJob({ status: "completed", reused: true, reused_age_sec: 60 }));
    expect(screen.getByTestId("patterns-scan-reused")).toHaveTextContent("Cached · 1 min ago");
  });
});

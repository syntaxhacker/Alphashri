// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import type { JobDTO, PatternSummary } from "@/types/chartPatterns";
import {
  PATTERNS_DATA_STALE_DAYS,
  ScanStats,
  dataThroughAgeDays,
  isDataThroughStale,
} from "./ScanStats";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

vi.mock("@/state/chartPatterns", () => ({
  fetchLiveStatus: vi.fn(),
  // Same normalization as the real helper: raw id, registry label, case/trim.
  isLiveUniverse: (value: string | null | undefined) => {
    const v = value?.trim().toLowerCase();
    return v === "live" || v === "live intraday";
  },
}));

import { fetchLiveStatus } from "@/state/chartPatterns";

const mockedFetchLiveStatus = vi.mocked(fetchLiveStatus);

const SUMMARY: PatternSummary = {
  scanned: 500,
  patterns: 12,
  in_view: 8,
  confirmed: 5,
  bullish: 7,
  bearish: 3,
  data_through: "2026-09-30",
};

function makeJob(overrides: Partial<JobDTO> = {}): JobDTO {
  return {
    job_id: "cpj_1",
    universe: "all_equity",
    timeframe: "1D",
    status: "running",
    total: 1081,
    done: 360,
    failed: 0,
    skipped: 0,
    queue_position: null,
    started_at: "2026-10-01T04:00:00Z",
    finished_at: null,
    data_through: null,
    error: null,
    ...overrides,
  };
}

describe("ScanStats", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedFetchLiveStatus.mockResolvedValue(null);
  });
  afterEach(() => cleanup());

  test("renders three counters plus one freshness line", () => {
    render(() => <ScanStats summary={SUMMARY} />);
    const strip = screen.getByTestId("patterns-stats");
    for (const key of ["scanned", "confirmed", "bull_bear"]) {
      expect(within(strip).getByTestId(`patterns-stat-${key}`)).toBeInTheDocument();
    }
    // One muted line owns both freshness values.
    const meta = within(strip).getByTestId("patterns-stat-meta");
    expect(within(meta).getByTestId("patterns-stat-data_through")).toBeInTheDocument();
    expect(within(meta).getByTestId("patterns-stat-last_scan")).toBeInTheDocument();
  });

  test("groups the counters ahead of one freshness divider and keeps the confirmed cell flush", () => {
    render(() => <ScanStats summary={SUMMARY} onSelect={vi.fn()} />);
    const strip = screen.getByTestId("patterns-stats");
    // Three counter cells + one vertical divider + the freshness meta group.
    expect(strip.children).toHaveLength(5);
    expect(
      Array.from(strip.children).filter((el) => el.getAttribute("aria-hidden") === "true"),
    ).toHaveLength(1);
    const confirmed = screen.getByTestId("patterns-stat-confirmed");
    expect(confirmed.className).not.toContain("border-fin-border");
    expect(confirmed.className).toContain("hover:bg-fin-surface-alt");
  });

  test("drops the duplicate row counters owned by the results surface", () => {
    render(() => <ScanStats summary={SUMMARY} />);
    // In view / Patterns duplicated each other and could disagree with the
    // toolbar's "Showing X of Y" and the per-TF matrix headers.
    expect(screen.queryByTestId("patterns-stat-patterns")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-stat-in_view")).not.toBeInTheDocument();
  });

  test("fits the 30px tab row in one non-wrapping line", () => {
    render(() => <ScanStats summary={SUMMARY} />);
    const strip = screen.getByTestId("patterns-stats");
    expect(strip.className).toContain("h-[30px]");
    expect(strip.className).toContain("overflow-x-auto");
    expect(strip.className).not.toContain("flex-wrap");
    expect(strip.className).not.toContain("min-h-");
  });

  test("formats the bull/bear and data-through values", () => {
    render(() => <ScanStats summary={SUMMARY} />);
    expect(screen.getByTestId("patterns-stat-bull_bear")).toHaveTextContent("7 / 3");
    expect(screen.getByTestId("patterns-stat-data_through")).toHaveTextContent("30 Sep 2026 IST");
  });

  test("renders placeholders when summary is null", () => {
    render(() => <ScanStats summary={null} />);
    expect(screen.getByTestId("patterns-stats")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("—");
    expect(screen.getByTestId("patterns-stat-data_through")).toHaveTextContent("—");
    expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("—");
  });

  test("bull/bear counts are real focusable buttons with names that match their visible number", () => {
    const onSelect = vi.fn();
    render(() => <ScanStats summary={SUMMARY} onSelect={onSelect} />);
    const bull = screen.getByTestId("patterns-stat-bullish");
    const bear = screen.getByTestId("patterns-stat-bearish");
    expect(bull.tagName).toBe("BUTTON");
    expect(bear.tagName).toBe("BUTTON");
    expect(bull).toHaveAccessibleName("7 bullish — filter to bullish patterns");
    expect(bear).toHaveAccessibleName("3 bearish — filter to bearish patterns");
    // The cell wrapper stays a plain container: a button container would nest
    // the two direction buttons inside it.
    expect(screen.getByTestId("patterns-stat-bull_bear").tagName).not.toBe("BUTTON");
    bull.click();
    bear.click();
    expect(onSelect).toHaveBeenNthCalledWith(1, "bullish");
    expect(onSelect).toHaveBeenNthCalledWith(2, "bearish");
  });

  test("confirmed is a real button that Enter activates", () => {
    const onSelect = vi.fn();
    render(() => <ScanStats summary={SUMMARY} onSelect={onSelect} />);
    const confirmed = screen.getByTestId("patterns-stat-confirmed");
    expect(confirmed.tagName).toBe("BUTTON");
    expect(confirmed).toHaveAccessibleName("Confirmed 5");

    confirmed.focus();
    expect(confirmed).toHaveFocus();
    // Native <button>: Enter activates via click in browsers (user-event is
    // banned by the no-react guard; NavLink.test.tsx uses the same idiom).
    fireEvent.keyDown(confirmed, { key: "Enter" });
    fireEvent.click(confirmed);
    expect(onSelect).toHaveBeenCalledWith("confirmed");
  });

  test("confirmed stays a plain cell when no filter handler is wired", () => {
    render(() => <ScanStats summary={SUMMARY} />);
    const confirmed = screen.getByTestId("patterns-stat-confirmed");
    expect(confirmed.tagName).toBe("DIV");
    expect(confirmed).not.toHaveAttribute("aria-label");
  });

  test("marks filterable stats with a visible affordance", () => {
    render(() => <ScanStats summary={SUMMARY} onSelect={vi.fn()} />);
    const confirmed = screen.getByTestId("patterns-stat-confirmed");
    expect(confirmed).toHaveAttribute("title", "Filter results: confirmed pattern rows");
    // Chevron is the visible cue that the counter filters rather than sorts.
    expect(confirmed.querySelector("svg")).not.toBeNull();
    const bull = screen.getByTestId("patterns-stat-bullish");
    const bear = screen.getByTestId("patterns-stat-bearish");
    expect(bull).toHaveAttribute("title", "Filter results: bullish patterns");
    expect(bear).toHaveAttribute("title", "Filter results: bearish patterns");
    expect(bull.className).toContain("underline");
    expect(bear.className).toContain("underline");
    // The scope counter is read-only and says so instead.
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveAttribute(
      "title",
      "Symbols scanned in this universe",
    );
  });

  test("shows the relative age of the last scan", () => {
    const twelveMinAgo = new Date(Date.now() - 12 * 60_000).toISOString();
    render(() => <ScanStats summary={{ ...SUMMARY, last_scan_at: twelveMinAgo }} />);
    expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("12 min ago");
  });

  test("reads a naive backend scan stamp as UTC, not local/IST wall time", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-10-03T10:00:00Z").getTime());
      render(() => (
        <ScanStats summary={{ ...SUMMARY, last_scan_at: "2026-10-03 09:48:00" }} />
      ));
      expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("12 min ago");
    } finally {
      vi.useRealTimers();
    }
  });

  test("shows 'just now' for a fresh scan and placeholders for a missing one", () => {
    render(() => <ScanStats summary={{ ...SUMMARY, last_scan_at: new Date().toISOString() }} />);
    expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("just now");
    cleanup();
    render(() => <ScanStats summary={{ ...SUMMARY, last_scan_at: null }} />);
    expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("—");
  });

  test("refreshes the relative age on a 60s interval without store updates", () => {
    vi.useFakeTimers();
    try {
      const base = Date.now();
      vi.setSystemTime(base - 61_000);
      const stamp = new Date().toISOString();
      vi.setSystemTime(base);
      render(() => <ScanStats summary={{ ...SUMMARY, last_scan_at: stamp }} />);
      expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("1 min ago");

      // A minute passes with no prop change — the tick re-renders the age.
      // (advanceTimersByTime also moves the mocked clock forward.)
      vi.advanceTimersByTime(60_000);
      expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("2 min ago");
    } finally {
      vi.useRealTimers();
    }
  });

  test("renders a dash for every stat when summary is null", () => {
    render(() => <ScanStats summary={null} />);
    for (const key of ["scanned", "confirmed", "bull_bear", "data_through", "last_scan"]) {
      expect(screen.getByTestId(`patterns-stat-${key}`)).toHaveTextContent("—");
    }
  });

  test("renders a custom data_through value verbatim without claiming IST", () => {
    render(() => <ScanStats summary={{ ...SUMMARY, data_through: "2026-10-01 (delayed)" }} />);
    const cell = screen.getByTestId("patterns-stat-data_through");
    expect(cell).toHaveTextContent("2026-10-01 (delayed)");
    // Only canonicalised stamps are labelled IST.
    expect(cell).not.toHaveTextContent("IST");
  });

  test("old data_through paints a stale marker with its age, fresh data does not", () => {
    vi.useFakeTimers();
    try {
      // 2026-10-10 11:30 IST.
      vi.setSystemTime(new Date("2026-10-10T06:00:00Z"));
      const { unmount } = render(() => (
        <ScanStats summary={{ ...SUMMARY, data_through: "2026-10-01" }} />
      ));
      const stale = screen.getByTestId("patterns-stat-stale");
      expect(stale).toHaveTextContent("stale");
      expect(stale.getAttribute("title")).toContain("9 days old");
      // The honest timestamp stays visible beside the marker.
      expect(screen.getByTestId("patterns-stat-data_through")).toHaveTextContent(
        "01 Oct 2026 IST",
      );
      unmount();

      render(() => <ScanStats summary={{ ...SUMMARY, data_through: "2026-10-06" }} />);
      expect(screen.queryByTestId("patterns-stat-stale")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  test("unknown data_through is never called stale", () => {
    render(() => <ScanStats summary={{ ...SUMMARY, data_through: null }} />);
    expect(screen.queryByTestId("patterns-stat-stale")).not.toBeInTheDocument();
    render(() => <ScanStats summary={{ ...SUMMARY, data_through: "pending" }} />);
    expect(screen.queryByTestId("patterns-stat-stale")).not.toBeInTheDocument();
  });

  test("data-through staleness uses IST session dates and allows a long weekend", () => {
    // 2026-10-12 10:00 IST (Monday after a Fri-Sun gap).
    const mondayMs = new Date("2026-10-12T04:30:00Z").getTime();
    expect(PATTERNS_DATA_STALE_DAYS).toBe(4);
    expect(dataThroughAgeDays("2026-10-09", mondayMs)).toBe(3);
    expect(isDataThroughStale("2026-10-09", mondayMs)).toBe(false);
    expect(isDataThroughStale("2026-10-07", mondayMs)).toBe(true);
    expect(dataThroughAgeDays("not-a-date", mondayMs)).toBeNull();
  });

  test("formats large counts with en-IN grouping", () => {
    render(() => <ScanStats summary={{ ...SUMMARY, scanned: 9700, confirmed: 123456 }} />);
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("9,700");
    expect(screen.getByTestId("patterns-stat-confirmed")).toHaveTextContent("1,23,456");
  });

  test("renders loaded-item counts when handed a paginated recount", () => {
    // Audit shape: server total 971, first page 200 loaded with 87 confirmed.
    // `summarizeDisplay` hands ScanStats the recount; the strip must show it
    // verbatim rather than any server total.
    render(() => (
      <ScanStats
        summary={{ ...SUMMARY, patterns: 200, in_view: 200, confirmed: 87, bullish: 120, bearish: 80 }}
      />
    ));
    // Displayed-row recounts land on the two filterable counters.
    expect(screen.getByTestId("patterns-stat-confirmed")).toHaveTextContent("87");
    expect(screen.getByTestId("patterns-stat-bull_bear")).toHaveTextContent("120 / 80");
    // Scan-level facts still come from the summary.
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("500");
  });

  test("shows hour and day granularity for the last scan age", () => {
    const threeHoursAgo = new Date(Date.now() - 3 * 3_600_000).toISOString();
    render(() => <ScanStats summary={{ ...SUMMARY, last_scan_at: threeHoursAgo }} />);
    expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("3 h ago");
    cleanup();
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
    render(() => <ScanStats summary={{ ...SUMMARY, last_scan_at: twoDaysAgo }} />);
    expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("2 d ago");
  });

  test("a running job reports live progress instead of the last completed scan", () => {
    render(() => <ScanStats summary={{ ...SUMMARY, last_scan_at: "2026-10-01T00:00:00Z" }} job={makeJob()} />);
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("360 / 1,081");
    expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("running…");
    expect(screen.getByTestId("patterns-stat-confirmed")).toHaveTextContent("5");
  });

  test("a running job with no total falls back to the summary count", () => {
    render(() => <ScanStats summary={SUMMARY} job={makeJob({ total: 0, done: 0 })} />);
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("500");
  });

  test("a queued job shows its queue position", () => {
    render(() =>       <ScanStats
        summary={SUMMARY}
        job={makeJob({ status: "queued", queue_position: 3, done: 0 })}
      />);
    expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("queued #3");
  });

  test("a queued job without a queue position shows plain 'queued'", () => {
    render(() =>       <ScanStats
        summary={SUMMARY}
        job={makeJob({ status: "queued", queue_position: null, done: 0 })}
      />);
    expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("queued");
    expect(screen.getByTestId("patterns-stat-last_scan")).not.toHaveTextContent("#");
  });

  test("a running job prefers its own data_through", () => {
    render(() =>       <ScanStats
        summary={SUMMARY}
        job={makeJob({ data_through: "2026-10-02" })}
      />);
    expect(screen.getByTestId("patterns-stat-data_through")).toHaveTextContent("02 Oct 2026");
    cleanup();
    render(() => <ScanStats summary={SUMMARY} job={makeJob({ data_through: null })} />);
    expect(screen.getByTestId("patterns-stat-data_through")).toHaveTextContent("30 Sep 2026");
  });

  test("a completed job keeps the summary behavior", () => {
    const twelveMinAgo = new Date(Date.now() - 12 * 60_000).toISOString();
    render(() =>       <ScanStats
        summary={{ ...SUMMARY, last_scan_at: twelveMinAgo }}
        job={makeJob({ status: "completed", finished_at: new Date().toISOString() })}
      />);
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("500");
    expect(screen.getByTestId("patterns-stat-last_scan")).toHaveTextContent("12 min ago");
  });

  test("narrow widths give the clickable stat cells the 24px touch floor", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width"),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      render(() => <ScanStats summary={SUMMARY} onSelect={vi.fn()} />);
      // min-h-6 = the xs control step; the cell text alone is ~11px tall.
      expect(screen.getByTestId("patterns-stat-confirmed").className).toContain("min-h-6");
      expect(screen.getByTestId("patterns-stat-bullish").className).toContain("min-h-6");
      expect(screen.getByTestId("patterns-stat-bullish").className).toContain("min-w-6");
      expect(screen.getByTestId("patterns-stat-bearish").className).toContain("min-h-6");
      expect(screen.getByTestId("patterns-stat-bearish").className).toContain("min-w-6");
      // Non-clickable cells stay compact.
      expect(screen.getByTestId("patterns-stat-scanned").className).not.toContain("min-h-6");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("live scope shows SEEDED with seeded/total from fetchLiveStatus", async () => {
    mockedFetchLiveStatus.mockResolvedValue({ seeded_symbols: 1943, total_symbols: 3637 });
    render(() => <ScanStats summary={SUMMARY} universe={() => "live"} />);
    // Re-query inside waitFor: the For list recreates cell nodes when the
    // live status lands, so a captured element would go stale.
    await waitFor(() => expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("1,943 / 3,637"));
    const cell = screen.getByTestId("patterns-stat-scanned");
    expect(cell).toHaveTextContent("Seeded");
    expect(cell).not.toHaveTextContent("Scanned");
    expect(mockedFetchLiveStatus).toHaveBeenCalledTimes(1);
  });

  test("live scope accepts the registry-label universe form", async () => {
    mockedFetchLiveStatus.mockResolvedValue({ seeded_symbols: 10, total_symbols: 20 });
    render(() => <ScanStats summary={SUMMARY} universe={() => "Live Intraday"} />);
    await waitFor(() =>
      expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("10 / 20"),
    );
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("Seeded");
  });

  test("live scope falls back to Scanned when the live status is null", async () => {
    mockedFetchLiveStatus.mockResolvedValue(null);
    render(() => <ScanStats summary={SUMMARY} universe={() => "live"} />);
    await waitFor(() => expect(mockedFetchLiveStatus).toHaveBeenCalledTimes(1));
    const cell = screen.getByTestId("patterns-stat-scanned");
    expect(cell).toHaveTextContent("Scanned");
    expect(cell).toHaveTextContent("500");
    expect(cell).not.toHaveTextContent("Seeded");
  });

  test("live scope falls back to Scanned when fetchLiveStatus rejects", async () => {
    mockedFetchLiveStatus.mockRejectedValue(new Error("network down"));
    render(() => <ScanStats summary={SUMMARY} universe={() => "live"} />);
    await waitFor(() => expect(mockedFetchLiveStatus).toHaveBeenCalledTimes(1));
    const cell = screen.getByTestId("patterns-stat-scanned");
    expect(cell).toHaveTextContent("Scanned");
    expect(cell).toHaveTextContent("500");
  });

  test("non-live scope keeps Scanned and never fetches the live status", async () => {
    render(() => <ScanStats summary={SUMMARY} universe={() => "nifty50"} />);
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("Scanned");
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("500");
    // Let any mount effect settle before asserting the fetch stayed idle.
    await Promise.resolve();
    expect(mockedFetchLiveStatus).not.toHaveBeenCalled();
  });

  test("live scope refetches the seeded counts on the 60s interval", async () => {
    vi.useFakeTimers();
    try {
      mockedFetchLiveStatus.mockResolvedValue({ seeded_symbols: 1, total_symbols: 2 });
      render(() => <ScanStats summary={SUMMARY} universe={() => "live"} />);
      await vi.waitFor(() => expect(mockedFetchLiveStatus).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mockedFetchLiveStatus).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { PatternSummary } from "@/types/chartPatterns";
import { ResultsPlaceholder, type ResultsPlaceholderModel } from "./ResultsPlaceholder";

const noScanSummary: PatternSummary = {
  scanned: 0,
  patterns: 0,
  in_view: 0,
  confirmed: 0,
  forming: 0,
  bullish: 0,
  bearish: 0,
  data_through: null,
  last_scan_at: null,
};

const scannedSummary: PatternSummary = {
  ...noScanSummary,
  scanned: 500,
  last_scan_at: "2026-12-24T10:00:00+05:30",
};

// No `@/ui` mock here: the shared stub drops `disabled` (its FORWARDED list
// omits it), so a disabled Button assertion would be unobservable. The real
// `@/ui` primitives are local and render fine without a provider.

function makeModel(overrides: Partial<ResultsPlaceholderModel> = {}): ResultsPlaceholderModel {
  return {
    scanActive: () => false,
    job: () => null,
    scanning: () => false,
    universe: () => "nifty500",
    timeframe: () => "15m",
    emptyCustom: () => false,
    activeChips: () => [],
    setFilter: vi.fn(),
    resetFilters: vi.fn(),
    scan: vi.fn(),
    refresh: vi.fn(),
    ...overrides,
  };
}

describe("ResultsPlaceholder empty state scan CTA", () => {
  afterEach(() => cleanup());

  test("scan CTA is enabled in a scannable scope and runs the scan", () => {
    const model = makeModel();
    render(() => <ResultsPlaceholder model={model} loading={false} />);
    const cta = screen.getByTestId("patterns-empty-scan");
    expect(cta).toHaveTextContent("Scan 15m now");
    expect(cta).toBeEnabled();
    // Enabled CTA keeps the orange-filled primary treatment.
    expect(cta.className).toContain("ui-button-primary-bg");
    expect(cta.className).not.toContain("ui-button-neutral-surface-alt");
    // First run with no filters: the headline must not blame filters that do
    // not exist, and it must agree with the run-a-scan detail.
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("No scan yet");
    expect(screen.getByTestId("patterns-empty")).not.toHaveTextContent(
      "No patterns match the current filters.",
    );
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent(
      "No results yet for nifty500 · 15m — run a scan.",
    );
    fireEvent.click(cta);
    expect(model.scan).toHaveBeenCalledTimes(1);
  });

  test("restrictive filters name the filter count in the headline", () => {
    const model = makeModel({
      activeChips: () => [
        { id: "direction:bullish", group: "Direction", label: "Bullish", key: "direction", nextValue: [] },
        { id: "quality:strong", group: "Quality", label: "Strong", key: "quality", nextValue: null },
      ],
      restrictiveFilters: () => true,
    });
    render(() => <ResultsPlaceholder model={model} loading={false} />);
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("No matches for 2 filters");
    expect(screen.getByTestId("patterns-empty-detail")).toHaveTextContent(
      "No patterns match the active filters in the current results.",
    );
  });

  test("a restrictive empty set with no chip count still reads as one filter", () => {
    const model = makeModel({ restrictiveFilters: () => true });
    render(() => <ResultsPlaceholder model={model} loading={false} />);
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("No matches for 1 filter");
  });

  test("scan CTA is disabled while scanning (existing semantics)", () => {
    render(() => (
      <ResultsPlaceholder model={makeModel({ scanning: () => true })} loading={false} />
    ));
    expect(screen.getByTestId("patterns-empty-scan")).toBeDisabled();
  });

  // The surface model substitutes the display label for the universe id, so
  // every form `displayUniverse` can take for the live id must gate the CTA.
  test.each([
    ["raw id", "live"],
    ["registry label", "Live Intraday"],
    ["fallback upper-case", "LIVE"],
  ])("scan CTA is disabled in the live scope (%s) and the hint says it auto-updates", (_label, universe) => {
    render(() => (
      <ResultsPlaceholder model={makeModel({ universe: () => universe })} loading={false} />
    ));
    expect(screen.getByTestId("patterns-empty-scan")).toBeDisabled();
    // Live-disabled reads inactive: neutral surface, no orange fill.
    expect(screen.getByTestId("patterns-empty-scan").className).toContain(
      "ui-button-neutral-surface-alt",
    );
    expect(screen.getByTestId("patterns-empty-scan").className).not.toContain(
      "ui-button-primary-bg",
    );
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("Waiting for live hits");
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent(
      "Live Intraday updates automatically during market hours.",
    );
    expect(screen.getByTestId("patterns-empty")).not.toHaveTextContent("run a scan");
    // Refresh only reloads stored hits — it stays available in the live scope.
    expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
  });

  const bullishChip = () => [
    { id: "direction:bullish", group: "Direction", label: "Bullish", key: "direction", nextValue: [] },
  ];

  test("summary.scanned === 0 with restrictive filters blames the missing scan, not the filters", () => {
    const model = makeModel({
      universe: () => "ALL EQUITY TRADEABLE",
      timeframe: () => "5m",
      summary: () => noScanSummary,
      restrictiveFilters: () => true,
      activeChips: bullishChip,
    });
    render(() => <ResultsPlaceholder model={model} loading={false} />);
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("No scan yet");
    expect(screen.getByTestId("patterns-empty")).not.toHaveTextContent("No matches for 1 filter");
    expect(screen.getByTestId("patterns-empty-detail")).toHaveTextContent(
      "No results yet for ALL EQUITY TRADEABLE · 5m — run a scan.",
    );
    expect(screen.getByTestId("patterns-empty-detail")).not.toHaveTextContent(
      "No patterns match the active filters",
    );
    const scan = screen.getByTestId("patterns-empty-scan");
    expect(scan).toHaveTextContent("Scan 5m now");
    expect(scan).toBeEnabled();
    fireEvent.click(scan);
    expect(model.scan).toHaveBeenCalledTimes(1);
    const reset = screen.getByTestId("patterns-empty-reset-filters");
    expect(reset).toHaveTextContent("Reset filters");
    fireEvent.click(reset);
    expect(model.resetFilters).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("patterns-empty-clear-filters")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-empty-reset")).not.toBeInTheDocument();
  });

  test("unknown scanned count with no last_scan_at also reads as no scan", () => {
    render(() => (
      <ResultsPlaceholder
        model={makeModel({
          summary: () => ({ ...noScanSummary, scanned: null }),
          restrictiveFilters: () => true,
          activeChips: bullishChip,
        })}
        loading={false}
      />
    ));
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("No scan yet");
    expect(screen.queryByTestId("patterns-empty-clear-filters")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-empty-scan")).toBeInTheDocument();
  });

  test("scanned > 0 with restrictive filters keeps the filter-match empty state", () => {
    const model = makeModel({
      summary: () => scannedSummary,
      restrictiveFilters: () => true,
      activeChips: bullishChip,
    });
    render(() => <ResultsPlaceholder model={model} loading={false} />);
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("No matches for 1 filter");
    expect(screen.getByTestId("patterns-empty")).not.toHaveTextContent("No scan yet");
    expect(screen.getByTestId("patterns-empty-detail")).toHaveTextContent(
      "No patterns match the active filters in the current results.",
    );
    expect(screen.getByTestId("patterns-empty-clear-filters")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-empty-scan")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-empty-reset-filters")).not.toBeInTheDocument();
  });

  test("a completed job for this scope outranks a stale zero-scan summary", () => {
    render(() => (
      <ResultsPlaceholder
        model={makeModel({
          scopeUniverse: () => "nifty500",
          summary: () => noScanSummary,
          job: () => ({
            job_id: "cpj_done",
            universe: "nifty500",
            timeframe: "15m",
            status: "completed",
            total: 0,
            done: 500,
            failed: 0,
            skipped: 0,
            queue_position: null,
            started_at: null,
            finished_at: "2026-12-24T10:00:00",
            data_through: "2026-12-24",
            error: null,
          }),
        })}
        loading={false}
      />
    ));
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("Scan finished — no matches");
    expect(screen.getByTestId("patterns-empty-detail")).toHaveTextContent(
      "The last scan of nifty500 · 15m found no patterns.",
    );
  });

  test("a completed job from another scope does not block the no-scan copy", () => {
    render(() => (
      <ResultsPlaceholder
        model={makeModel({
          scopeUniverse: () => "all_equity_tradeable",
          summary: () => noScanSummary,
          job: () => ({
            job_id: "cpj_other",
            universe: "nifty500",
            timeframe: "15m",
            status: "completed",
            total: 12,
            done: 500,
            failed: 0,
            skipped: 0,
            queue_position: null,
            started_at: null,
            finished_at: "2026-12-24T10:00:00",
            data_through: "2026-12-24",
            error: null,
          }),
          restrictiveFilters: () => true,
          activeChips: bullishChip,
        })}
        loading={false}
      />
    ));
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("No scan yet");
    expect(screen.getByTestId("patterns-empty-scan")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-empty-reset-filters")).toBeInTheDocument();
  });
});

describe("ResultsPlaceholder loading skeleton matches the view", () => {
  afterEach(() => cleanup());

  test("grid (and the default view) keeps the card-grid skeleton", () => {
    render(() => (
      <ResultsPlaceholder model={makeModel({ view: () => "grid" })} loading />
    ));
    expect(screen.getByTestId("patterns-skeleton-grid")).toBeInTheDocument();
  });

  test("matrix promises the matrix, not a card grid", () => {
    render(() => (
      <ResultsPlaceholder model={makeModel({ view: () => "matrix" })} loading />
    ));
    expect(screen.getByTestId("patterns-skeleton-matrix")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-skeleton-grid")).not.toBeInTheDocument();
  });

  test("list promises rows, not a card grid", () => {
    render(() => (
      <ResultsPlaceholder model={makeModel({ view: () => "list" })} loading />
    ));
    expect(screen.getByTestId("patterns-skeleton-list")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-skeleton-grid")).not.toBeInTheDocument();
  });
});

// @vitest-environment happy-dom
// Render-count probe for the chart-patterns store fan-out into the Patterns
// page. Each "cell" is one reactive JSX expression reading one page prop,
// mirroring a toolbar consumer (UniverseBar pills, JobStatus, TF select,
// search box, results surface…). A store patch wakes a cell exactly when the
// subscription it hangs off is invalidated, so the per-scenario totals are the
// re-render count of the toolbar tree.
//
// Before per-field subscriptions (fields grouped as SHELL/FILTER/RESULTS/JOB):
//   scan tick 42 · search commit 18 · universe switch 12 · timeframe switch 6
//   results flush 9 · summary arrival 7 · error arrival 7 · job+queue 7 (108)
// After (one subscription per field) the asserted counts below hold (35).
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import type { PatternSummary } from "@/types/chartPatterns";
import type { PatternsPageProps } from "./page/types";

const runs = vi.hoisted(() => ({ cells: {} as Record<string, number> }));

// The page's onMount would fetch the catalog; the probe drives the store
// directly, so only that loader is stubbed (every setter stays real).
vi.mock("@/state/chartPatterns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/chartPatterns")>();
  return { ...actual, loadCatalog: vi.fn(async () => {}) };
});

vi.mock("./PatternsPage", () => ({ PatternsPage: (props: PatternsPageProps) => ProbePage(props) }));

import {
  DEFAULT_PATTERN_FILTERS,
  resetChartPatternsState,
  setError,
  setFilters,
  setJob,
  setResults,
  setScanning,
  setSummary,
  setTimeframe,
  setUniverse,
} from "@/state/chartPatterns";
import { PatternsContainer } from "./PatternsContainer";

type Cell = [name: string, read: (props: PatternsPageProps) => unknown];

// One cell per toolbar consumer read, in toolbar order.
const CELLS: Cell[] = [
  ["UniverseBar.scope", (p) => p.universe],
  ["UniverseBar.universes", (p) => p.universes.length],
  ["UniverseBar.customCount", (p) => p.filters.symbols?.length ?? 0],
  ["ScanToolbar.jobStatus", (p) => p.job?.done],
  ["ScanToolbar.scanning", (p) => p.scanning],
  ["ScanToolbar.queue", (p) => p.queuePosition],
  ["PageHeader.summary", (p) => p.summary?.scanned],
  ["ResultsToolbar.tfSource", (p) => p.timeframes.length],
  ["ResultsToolbar.tfValue", (p) => (p.selectedTimeframes ?? [p.timeframe]).join(",")],
  ["ResultsToolbar.lookback", (p) => p.lookbackBars],
  ["ResultsToolbar.searchQ", (p) => p.filters.q],
  ["ResultsToolbar.symbolFilter", (p) => p.filters.symbols?.join(",")],
  ["ResultsToolbar.resultCount", (p) => p.results.length],
  ["ResultsToolbar.total", (p) => p.total],
  ["ResultsSurface.loading", (p) => p.loading],
  ["ResultsSurface.error", (p) => p.error],
  ["ResultsSurface.streaming", (p) => p.streaming],
  ["Replay.asOf", (p) => p.replayAsOf],
  ["FilterModal.patterns", (p) => p.patterns.length],
];

function ProbePage(props: PatternsPageProps) {
  return (
    <div data-testid="probe-page">
      {CELLS.map(([name, read]) => (
        <span data-testid={`cell-${name}`}>
          {(() => {
            runs.cells[name] = (runs.cells[name] ?? 0) + 1;
            return String(read(props) ?? "");
          })()}
        </span>
      ))}
    </div>
  );
}

function renderContainer() {
  const history = createMemoryHistory();
  history.set({ value: "/patterns", replace: true });
  return render(() => (
    <MemoryRouter history={history}>
      <Route path="/patterns" component={PatternsContainer} />
    </MemoryRouter>
  ));
}

/** Runs per cell recorded while `fn` patches the store. */
function measure(fn: () => void): Record<string, number> {
  for (const key of Object.keys(runs.cells)) runs.cells[key] = 0;
  fn();
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(runs.cells)) if (value > 0) out[key] = value;
  return out;
}

function job(done: number) {
  return {
    job_id: "cpj_probe",
    universe: "nifty500",
    timeframe: "1D",
    status: "running" as const,
    total: 500,
    done,
    failed: 0,
    skipped: 0,
    queue_position: null,
    started_at: null,
    finished_at: null,
    data_through: "2026-09-30",
    error: null,
  };
}

const SUMMARY: PatternSummary = {
  scanned: 500,
  patterns: 12,
  in_view: 8,
  confirmed: 5,
  forming: 0,
  bullish: 7,
  bearish: 3,
  data_through: "2026-09-30",
};

describe("Patterns store fan-out into the toolbar", () => {
  beforeEach(() => resetChartPatternsState());
  afterEach(() => cleanup());

  test("a patch wakes only the toolbar readers of the fields it changed", () => {
    renderContainer();

    const scanTick = measure(() => {
      setScanning(true);
      for (let done = 1; done <= 5; done++) setJob(job(done));
    });
    expect(scanTick).toEqual({ "ScanToolbar.jobStatus": 5, "ScanToolbar.scanning": 1 });

    const searchCommit = measure(() => {
      for (const q of ["a", "ab", "abc", "abci", "abcin", "abcinf"]) {
        setFilters({ ...DEFAULT_PATTERN_FILTERS, q });
      }
    });
    // Every reader of the one `filters` field wakes; the commit itself is
    // debounced upstream, so this is one fan-out per pause, not per keystroke.
    expect(searchCommit).toEqual({
      "UniverseBar.customCount": 6,
      "ResultsToolbar.searchQ": 6,
      "ResultsToolbar.symbolFilter": 6,
    });

    const universeSwitch = measure(() => {
      setUniverse("nifty50");
      setUniverse("indices");
    });
    expect(universeSwitch).toEqual({ "UniverseBar.scope": 2 });

    const timeframeSwitch = measure(() => setTimeframe("5m"));
    // selectedTimeframes wins the read in tfValue; timeframe and lookback keep
    // their own cells quiet until something reads them.
    expect(timeframeSwitch).toEqual({ "ResultsToolbar.tfValue": 1 });

    const resultsFlush = measure(() => {
      setResults([], 0);
      setResults([], 10);
      setResults([], 20);
    });
    // The first flush re-writes total=0 (dropped by patch), the other two change it.
    expect(resultsFlush).toEqual({ "ResultsToolbar.resultCount": 3, "ResultsToolbar.total": 2 });

    expect(measure(() => setSummary(SUMMARY))).toEqual({ "PageHeader.summary": 1 });
    expect(measure(() => setError("boom"))).toEqual({ "ResultsSurface.error": 1 });
    expect(measure(() => setJob(job(99)))).toEqual({ "ScanToolbar.jobStatus": 1 });
  });
});

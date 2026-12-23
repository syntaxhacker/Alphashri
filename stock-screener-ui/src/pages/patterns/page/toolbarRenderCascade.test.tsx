// @vitest-environment happy-dom
// Render-count guard for the Patterns toolbar tree: driving the store-shaped
// props the toolbar reads (scan ticks, search commits, matrix loading,
// universe/timeframe switches) must never re-create a toolbar component.
// Counts are component body invocations, not wall time.
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { JobDTO, PatternFilters, TFSpec, Universe } from "@/types/chartPatterns";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize, typeStyle } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize, typeStyle };
});

const counts = vi.hoisted(() => ({
  universeBar: 0,
  resultsToolbar: 0,
  symbolFilter: 0,
  resultsSearch: 0,
  timeframeSelect: 0,
  lookbackSelect: 0,
  scrollRegion: 0,
}));

const drive = vi.hoisted(() => ({
  set: {} as Record<string, (value: any) => void>,
}));

vi.mock("@/components/patterns/UniverseBar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/patterns/UniverseBar")>();
  return {
    ...actual,
    UniverseBar: (props: Parameters<typeof actual.UniverseBar>[0]) => {
      counts.universeBar += 1;
      return actual.UniverseBar(props);
    },
  };
});

vi.mock("@/components/patterns/SymbolFilter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/patterns/SymbolFilter")>();
  return {
    ...actual,
    SymbolFilter: (props: Parameters<typeof actual.SymbolFilter>[0]) => {
      counts.symbolFilter += 1;
      return actual.SymbolFilter(props);
    },
  };
});

vi.mock("@/components/patterns/ResultsSearch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/patterns/ResultsSearch")>();
  return {
    ...actual,
    ResultsSearch: (props: Parameters<typeof actual.ResultsSearch>[0]) => {
      counts.resultsSearch += 1;
      return actual.ResultsSearch(props);
    },
  };
});

vi.mock("@/components/patterns/TimeframeSelect", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/patterns/TimeframeSelect")>();
  return {
    ...actual,
    TimeframeSelect: (props: Parameters<typeof actual.TimeframeSelect>[0]) => {
      counts.timeframeSelect += 1;
      return actual.TimeframeSelect(props);
    },
  };
});

vi.mock("@/components/patterns/LookbackSelect", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/patterns/LookbackSelect")>();
  return {
    ...actual,
    LookbackSelect: (props: Parameters<typeof actual.LookbackSelect>[0]) => {
      counts.lookbackSelect += 1;
      return actual.LookbackSelect(props);
    },
  };
});

vi.mock("@/components/patterns/PatternScrollRegion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/patterns/PatternScrollRegion")>();
  return {
    ...actual,
    PatternScrollRegion: (props: Parameters<typeof actual.PatternScrollRegion>[0]) => {
      counts.scrollRegion += 1;
      return actual.PatternScrollRegion(props);
    },
  };
});

vi.mock("./ResultsToolbar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ResultsToolbar")>();
  return {
    ...actual,
    ResultsToolbar: (props: Parameters<typeof actual.ResultsToolbar>[0]) => {
      counts.resultsToolbar += 1;
      return actual.ResultsToolbar(props);
    },
  };
});

import { ScanToolbar } from "./ScanToolbar";
import { ResultsToolbar } from "./ResultsToolbar";

const UNIVERSES: Universe[] = [
  { id: "nifty500", label: "NIFTY 500", count: 500 },
  { id: "nifty50", label: "NIFTY 50", count: 50 },
  { id: "indices", label: "Indices", count: 0 },
];

const TIMEFRAMES: TFSpec[] = [
  { id: "1D", label: "1D", minutes: 0, native: true, source_tf: null, max_lookback_days: 0, min_bars: 0 },
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 0, min_bars: 0 },
] as TFSpec[];

function runningJob(done: number): JobDTO {
  return {
    job_id: "cpj_probe",
    universe: "nifty500",
    timeframe: "1D",
    status: "running",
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

function resetCounts(): void {
  for (const key of Object.keys(counts) as Array<keyof typeof counts>) counts[key] = 0;
}

function Host() {
  const [universe, setUniverse] = createSignal("nifty500");
  const [filters, setFilters] = createSignal<PatternFilters>({ ...DEFAULT_PATTERN_FILTERS });
  const [job, setJob] = createSignal<JobDTO | null>(runningJob(10));
  const [scanning, setScanning] = createSignal(true);
  const [matrixLoading, setMatrixLoading] = createSignal(true);
  const [matrixRows, setMatrixRows] = createSignal(0);
  const [timeframe, setTimeframe] = createSignal("1D");
  const [tfSelection, setTfSelection] = createSignal(["1D"]);
  const [lookbackBars, setLookbackBars] = createSignal<number | null>(null);

  drive.set = {
    setUniverse: (v) => setUniverse(v),
    setFilters: (v) => setFilters(v),
    setJob: (v) => setJob(v),
    setScanning: (v) => setScanning(v),
    setMatrixLoading: (v) => setMatrixLoading(v),
    setMatrixRows: (v) => setMatrixRows(v),
    setTimeframe: (v) => setTimeframe(v),
    setTfSelection: (v) => setTfSelection(v),
    setLookbackBars: (v) => setLookbackBars(v),
  };

  const noop = () => {};

  return (
    <ScanToolbar
      universes={() => UNIVERSES}
      universe={universe}
      setUniverse={setUniverse}
      customUniverse={() => "custom"}
      customSymbolCount={() => 0}
      selectSymbols={noop}
      scan={noop}
      scanning={scanning}
      scanDisabled={() => false}
      job={job}
      queuePosition={() => null}
      error={() => null}
      forceRefresh={noop}
      showCacheChip={() => false}
      actions={
        <ResultsToolbar
          filters={filters}
          setFilter={(key, value) =>
            setFilters((prev) => ({ ...prev, [key]: value }) as PatternFilters)
          }
          selectSymbols={noop}
          timeframes={() => TIMEFRAMES}
          timeframe={timeframe}
          tfSelection={tfSelection}
          matrixAllTimeframes={() => false}
          setMatrixAllTimeframes={noop}
          setTimeframe={setTimeframe}
          setSelectedTimeframes={setTfSelection}
          lookbackBars={lookbackBars}
          setLookbackBars={setLookbackBars}
          scanReplay={noop}
          replayAsOf={() => null}
          view={() => "matrix"}
          changeView={noop}
          universe={universe}
          indexGroup={() => "all"}
          changeIndexGroup={noop}
          activeFilterCount={() => 0}
          activeFilterGroups={() => []}
          openFilters={noop}
          copyCsv={noop}
          copySymbols={noop}
          resultCount={() => (matrixLoading() ? 0 : matrixRows())}
          rawResultCount={() => 0}
          scanning={scanning}
          emptyCustom={() => false}
          forceRefresh={noop}
          copyMsg={() => null}
          copyFailed={() => false}
          streaming={() => false}
          total={() => 0}
        />
      }
    />
  );
}

describe("Patterns toolbar render counts", () => {
  beforeEach(() => {
    resetCounts();
    drive.set = {};
  });
  afterEach(() => cleanup());

  test("store-shaped updates never re-create a toolbar component", () => {
    render(() => <Host />);
    expect(counts).toEqual({
      universeBar: 1,
      resultsToolbar: 1,
      symbolFilter: 1,
      resultsSearch: 1,
      timeframeSelect: 1,
      lookbackSelect: 1,
      scrollRegion: 1,
    });

    resetCounts();
    // (a) scan-progress ticks
    for (let done = 11; done <= 15; done++) {
      drive.set.setJob(runningJob(done));
      drive.set.setScanning(done % 2 === 0);
    }
    // (b) search commits (the input debounces; the store sees the commit only)
    for (const q of ["a", "ab", "abc"]) {
      drive.set.setFilters({ ...DEFAULT_PATTERN_FILTERS, q });
    }
    // (c) matrix loading: hook-local state feeding the surface/toolbar count
    drive.set.setMatrixLoading(true);
    drive.set.setMatrixRows(0);
    drive.set.setMatrixLoading(false);
    drive.set.setMatrixRows(2);
    drive.set.setMatrixLoading(true);
    drive.set.setMatrixRows(0);
    drive.set.setMatrixLoading(false);
    drive.set.setMatrixRows(3);
    // scope switches
    drive.set.setUniverse("nifty50");
    drive.set.setTimeframe("5m");
    drive.set.setTfSelection(["5m"]);
    drive.set.setLookbackBars(250);

    expect(counts).toEqual({
      universeBar: 0,
      resultsToolbar: 0,
      symbolFilter: 0,
      resultsSearch: 0,
      timeframeSelect: 0,
      lookbackSelect: 0,
      scrollRegion: 0,
    });
  });
});

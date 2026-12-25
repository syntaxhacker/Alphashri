// @vitest-environment happy-dom
// Render-cost pin for the Backtest page while a run streams progress.
//
// Solid has no component re-render, so the honest unit is a DOM write: every
// MutationObserver record below is one attribute/text/node write caused by a
// progress or results event. The page slices the store, so a progress frame
// must only reach the progress surfaces - and a frame that repeats the
// previous values must reach nothing at all (state/backtest.ts:setProgress
// dedupes by content before notifying).
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from "vitest";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";

vi.mock("../common/useTablePrefs", async () => {
  const { createSignal } = await import("solid-js");
  const [prefs, setPrefs] = createSignal({ sorting: [], order: [], hidden: [] });
  return {
    useTablePrefs: () => ({
      prefs,
      hydrated: () => true,
      status: () => "ready",
      error: () => null,
      setSorting: (next: unknown[]) => setPrefs((p) => ({ ...p, sorting: next })),
      setColumnPrefs: () => {},
      retry: () => {},
    }),
  };
});

vi.mock("../../api/backtest", () => ({
  runBacktest: vi.fn(),
  runPortfolioBacktest: vi.fn(),
  portfolioRunParams: vi.fn(),
  isPortfolioAlphaStrategy: vi.fn(() => false),
  fetchStrategies: vi.fn(async () => {}),
  fetchVariations: vi.fn(async () => {}),
  fetchChartData: vi.fn(async () => {}),
  fetchProgress: vi.fn(async () => null),
  getLastBacktestRunCapture: vi.fn(() => null),
  isBacktestJobPolling: vi.fn(() => false),
}));

vi.mock("../../state/holidays", () => ({
  getHolidayState: () => ({ holidays: [] }),
  subscribeToHolidays: () => () => {},
  loadHolidays: vi.fn(),
}));

import { BacktestPage } from "./BacktestPage";
import {
  resetBacktestState,
  setProgress,
  setResults,
  setRunning,
} from "../../state/backtest";

// Warm every lazy() chunk the page can mount before any capture window opens.
// A cold dynamic import resolves asynchronously - under CI load the chart
// chunk resolved >400ms after mount and its single childList insert was
// recorded as the repeated frame's DOM cost, failing the zero-write pin. With
// the chunks loaded, lazy() resolves in a microtask during the mount flush,
// so the windows measure only the frames under test.
beforeAll(async () => {
  await Promise.all([
    import("./BacktestChartTabs"),
    import("./BacktestEquityCurve"),
    import("./BacktestTradeCharts"),
    import("./WalkForwardPanel"),
    import("./TradeHistoryTable"),
    import("./BacktestEdgePanel"),
    import("./BacktestMonteCarloSection"),
    import("./PatternStrategyConfigPanel"),
    import("../chart/TradingViewChart"),
  ]);
});

let observer: MutationObserver | null = null;
let records: MutationRecord[] = [];

function mountPage() {
  render(() => (
    <UIProvider>
      <BacktestPage />
    </UIProvider>
  ));
}

function startCapture() {
  records = [];
  observer = new MutationObserver((batch) => records.push(...batch));
  observer.observe(screen.getByTestId("backtest-view"), {
    childList: true,
    subtree: true,
    attributes: true,
    characterData: true,
  });
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Runs one event and returns its DOM-write records (settled). */
async function writesOf(action: () => void): Promise<MutationRecord[]> {
  records = [];
  action();
  await flush();
  return records;
}

function styleWrites(list: MutationRecord[]): number {
  return list.filter((r) => r.type === "attributes" && r.attributeName === "style").length;
}

function seedResults(rows: number) {
  setResults(
    Array.from({ length: rows }, (_, i) => ({
      symbol: `SYM${i}`,
      net_pnl: i * 100,
      trades: 2,
      win_rate: 50,
      pf: 1.5,
    })) as never,
    { net_pnl: 300, trades: 6, win_rate: 50, gross_pnl: 320, total_costs: 20 } as never,
  );
}

const frame = (current: number, total: number, message: string) => ({ current, total, message });

describe("BacktestPage render cost while a run streams", () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, "", "/backtest");
    resetBacktestState();
  });
  afterEach(() => {
    observer?.disconnect();
    observer = null;
    cleanup();
    vi.clearAllMocks();
  });

  it("writes nothing for a progress frame that repeats the previous values (overlay)", async () => {
    mountPage();
    await flush();
    startCapture();

    setRunning(true);
    await flush();
    setProgress(frame(1, 4, "Loading NETWEB"));
    await flush();

    const repeated = await writesOf(() => setProgress(frame(1, 4, "Loading NETWEB")));
    expect(repeated).toHaveLength(0);

    // A frame that actually moves still reaches the overlay exactly as before.
    const moved = await writesOf(() => setProgress(frame(2, 4, "Loading NETWEB")));
    expect(moved.length).toBeGreaterThan(0);
    expect(moved.length).toBeLessThanOrEqual(20);
    expect(styleWrites(moved)).toBeLessThanOrEqual(8);
    expect(screen.getByTestId("progress-counter")).toHaveTextContent("2/4");
  });

  it("keeps a repeated frame out of the re-run chip and the run card", async () => {
    seedResults(2);
    mountPage();
    await flush();
    startCapture();

    setRunning(true);
    await flush();
    setProgress(frame(1, 4, "Loading NETWEB"));
    await flush();

    const repeated = await writesOf(() => setProgress(frame(1, 4, "Loading NETWEB")));
    expect(repeated).toHaveLength(0);

    const moved = await writesOf(() => setProgress(frame(2, 4, "Loading NETWEB")));
    expect(moved.length).toBeLessThanOrEqual(20);
    expect(styleWrites(moved)).toBeLessThanOrEqual(8);
    expect(screen.getByTestId("run-card-status")).toHaveTextContent("Running 2/4");
  });

  it("updates the results summary and table in place as results arrive", async () => {
    mountPage();
    await flush();
    fireEvent.click(screen.getByTestId("panel-toggle-results"));
    await flush();
    startCapture();

    seedResults(1);
    await flush();
    expect(document.querySelectorAll('[data-testid^="result-row-"]')).toHaveLength(1);

    seedResults(2);
    await flush();
    expect(document.querySelectorAll('[data-testid^="result-row-"]')).toHaveLength(2);
    expect(screen.getByTestId("results-summary")).toBeInTheDocument();
  });
});

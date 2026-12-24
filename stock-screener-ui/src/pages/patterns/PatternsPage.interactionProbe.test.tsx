// @vitest-environment happy-dom
/**
 * INTERACTION LATENCY PROBE (INP-style) — Patterns page.
 *
 * Renders the real page (real grid/list/matrix/filter rail/dock shells, real
 * Watch panel) over a mocked API and a 50-hit result set, then measures the
 * blocking cost of each user interaction: from the dispatched event to the
 * synchronous Solid flush returning. `settleMs` is the remaining time until
 * the interaction's DOM is painted (a deferred lazy chunk included).
 *
 * The numbers are happy-dom proxies, not browser INP: they exist to pin the
 * shape of the work (which part blocks the handler) and to catch
 * order-of-magnitude regressions. The primary assertion for the filter sheet
 * is structural - the ~150-control rail must not mount inside the click.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal, type JSX } from "solid-js";
import { UIProvider } from "@/ui";
import type { PatternHitDTO, PatternSummary } from "@/types/chartPatterns";
import type { PatternsPageProps } from "./PatternsPage";
import { PatternsPage } from "./PatternsPage";
import { LiveHitsFeed } from "./page/LiveHitsFeed";
import { __resetPatternMatrixCacheForTests } from "./patternMatrix";
import { __resetFullscreenChartCacheForTests } from "./patternsFullscreen";

vi.setConfig({ testTimeout: 60_000 });

// Desktop layout (the product's primary target): 1600×1000 ≥ 1200px.
function stubMatchMedia(): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes("min-width: 1200px"),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

// ---- API doubles ---------------------------------------------------------
const api = vi.hoisted(() => ({
  fetchSymbolChart: vi.fn(),
  fetchPatternMatrix: vi.fn(),
  fetchPatternHit: vi.fn(),
  fetchResults: vi.fn(),
  streamResults: vi.fn(),
  fetchMarketStatus: vi.fn(),
  fetchWatch: vi.fn(),
  fetchWatchSetups: vi.fn(),
  streamWatch: vi.fn(),
}));

vi.mock("@/api/chartPatterns", () => ({
  fetchSymbolChart: (...args: unknown[]) => api.fetchSymbolChart(...args),
  fetchPatternMatrix: (...args: unknown[]) => api.fetchPatternMatrix(...args),
  fetchPatternHit: (...args: unknown[]) => api.fetchPatternHit(...args),
  fetchResults: (...args: unknown[]) => api.fetchResults(...args),
  streamResults: (...args: unknown[]) => api.streamResults(...args),
  fetchMarketStatus: (...args: unknown[]) => api.fetchMarketStatus(...args),
  fetchWatch: (...args: unknown[]) => api.fetchWatch(...args),
  fetchWatchSetups: (...args: unknown[]) => api.fetchWatchSetups(...args),
  streamWatch: (...args: unknown[]) => api.streamWatch(...args),
}));

vi.mock("@/api/patternImages", () => ({
  fetchPatternImages: vi.fn().mockResolvedValue({}),
}));

vi.mock("@/api/marketScreener", () => ({
  fetchQuotes: vi.fn().mockResolvedValue([]),
}));

// happy-dom has no canvas: the TV chart engine is a no-op double, the dock and
// toolbar around it stay real.
vi.mock("@/components/patterns/PatternTradingViewChart", () => ({
  PatternTradingViewChart: () => <div data-testid="patterns-tv-chart-stub" />,
}));

vi.mock("@/hooks/useECharts", () => ({
  useECharts: () => ({
    chartRef: { current: null },
    chartInstance: { current: null },
    setChartOption: vi.fn(),
  }),
}));

// ---- Fixtures ------------------------------------------------------------
const PATTERN_NAMES = ["Falling Wedge", "Ascending Triangle", "Head & Shoulders", "Bull Flag"];
const PATTERN_IDS = ["falling_wedge", "ascending_triangle", "head_shoulders", "bull_flag"];

function makeHit(i: number): PatternHitDTO {
  const p = i % PATTERN_NAMES.length;
  return {
    id: i,
    symbol: `SYM${i}`,
    name: `Symbol ${i} Ltd.`,
    timeframe: "1D",
    pattern_id: PATTERN_IDS[p],
    pattern_name: PATTERN_NAMES[p],
    family: "reversal",
    direction: i % 2 === 0 ? "bullish" : "bearish",
    status: "confirmed",
    quality: "strong",
    confidence: 90 - (i % 40) * 0.5,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 100 + i,
    end_price: 112.6 + i,
    breakout_level: 112.6 + i,
    target: 129.6 + i,
    stop: 102.5 + i,
    rr: 1.7,
    bars_ago: i % 20,
    last_close: 115.2 + i,
    day_change_pct: (i % 7) - 3,
    to_52w_high: 13.36,
    range_pos: (i % 100) + 0.5,
    pct_to_trigger: (i % 11) - 4,
    volume_confirmed: i % 2 === 0,
    trendlines: [
      [
        { t: "2026-04-26", price: 129.8 },
        { t: "2026-09-26", price: 112.6 },
      ],
    ],
    notes: "Higher lows into a falling wedge.",
  };
}

const HITS = Array.from({ length: 50 }, (_, i) => makeHit(i + 1));
const SUMMARY: PatternSummary = {
  scanned: 500,
  patterns: 12,
  in_view: 50,
  confirmed: 50,
  forming: 0,
  bullish: 25,
  bearish: 25,
  data_through: "2026-09-30",
};
const DEFAULT_FILTERS: PatternsPageProps["filters"] = {
  family: [],
  pattern_id: [],
  direction: [],
  status: [],
  quality: null,
  formed_within_bars: null,
  volume_confirmed: null,
  min_rr: null,
  symbol: null,
  symbols: [],
  q: "",
  from_date: null,
  to_date: null,
  min_base_days: null,
  max_range_pct: null,
  sort: "confidence",
};

// ---- Reactive host: models the container's signal → prop wiring ------------
// JSX expressions (not a prebuilt props object) so every prop stays a reactive
// getter exactly like the real container.
function Host(props: { initialView?: "grid" | "list" | "matrix" }): JSX.Element {
  const [timeframe, setTimeframe] = createSignal("1D");
  const [selected, setSelected] = createSignal(["1D"]);
  const [view, setView] = createSignal<"grid" | "list" | "matrix">(props.initialView ?? "grid");
  const [tab, setTab] = createSignal<"scan" | "watch">("scan");
  const [filters, setFilters] = createSignal(DEFAULT_FILTERS);
  return (
    <PatternsPage
      timeframes={[
        { id: "1D", label: "1D" },
        { id: "1W", label: "1W" },
      ]}
      universes={[{ id: "nifty500", label: "Nifty 500", count: 500 }]}
      patterns={[
        {
          pattern_id: "falling_wedge",
          name: "Falling Wedge",
          family: "reversal",
          direction: "bullish",
          description: "…",
        },
      ]}
      timeframe={timeframe()}
      setTimeframe={(value) => {
        setTimeframe(value);
        setSelected([value]);
      }}
      selectedTimeframes={selected()}
      setSelectedTimeframes={setSelected}
      matrixAllTimeframes={false}
      setMatrixAllTimeframes={() => {}}
      lookbackBars={null}
      setLookbackBars={() => {}}
      universe="nifty500"
      setUniverse={() => {}}
      filters={filters()}
      setFilter={(key, value) =>
        setFilters((prev) => ({ ...prev, [key]: value }) as typeof prev)
      }
      resetFilters={() => setFilters(DEFAULT_FILTERS)}
      applyFilters={(patch) => setFilters((prev) => ({ ...prev, ...patch }) as typeof prev)}
      customUniverse="custom"
      selectSymbols={() => {}}
      job={null}
      scanning={false}
      queuePosition={null}
      summary={SUMMARY}
      results={HITS}
      total={HITS.length}
      loading={false}
      error={null}
      scan={() => {}}
      refresh={() => {}}
      forceRefresh={() => {}}
      scanReplay={() => {}}
      replayAsOf={null}
      tab={tab()}
      setTab={setTab}
      view={view()}
      setView={setView}
      indexGroup="all"
      setIndexGroup={() => {}}
      members={null}
      setMembers={() => {}}
    />
  );
}

function renderPage(initialView?: "grid" | "list" | "matrix") {
  return render(() => (
    <UIProvider>
      <Host initialView={initialView} />
    </UIProvider>
  ));
}

// ---- Measurement ---------------------------------------------------------
interface Sample {
  /** Time the event dispatch + synchronous Solid flush took. */
  syncMs: number;
  /** Time until the expected DOM was painted (lazy chunk flush included). */
  settleMs: number;
  /** Every measured sync value, for diagnosing variance. */
  syncAll: number[];
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/**
 * Runs one open/close cycle per sample. `fire` performs the interaction and
 * `painted` resolves once its DOM landed; `close` resets the page for the next
 * sample. The first cycle is warm-up (lazy chunks loaded) and discarded.
 */
async function measure(
  fire: () => void,
  painted: () => boolean,
  close: () => void | Promise<void>,
  samples = 5,
): Promise<Sample> {
  const out: Sample[] = [];
  for (let i = 0; i < samples + 1; i += 1) {
    const t0 = performance.now();
    fire();
    const syncMs = performance.now() - t0;
    const t1 = performance.now();
    await waitFor(
      () => {
        if (!painted()) throw new Error("not painted yet");
      },
      { interval: 1, timeout: 5000 },
    );
    const settleMs = performance.now() - t1;
    await close();
    await settle();
    if (i > 0) out.push({ syncMs, settleMs });
  }
  return {
    syncMs: median(out.map((s) => s.syncMs)),
    settleMs: median(out.map((s) => s.settleMs)),
    syncAll: out.map((s) => Math.round(s.syncMs)),
  };
}

const report: Record<string, Sample> = {};
function record(name: string, sample: Sample): void {
  report[name] = sample;
  process.stdout.write(
    `[interaction-probe] ${name}: sync=${sample.syncMs.toFixed(2)}ms settle=${sample.settleMs.toFixed(2)}ms total=${(sample.syncMs + sample.settleMs).toFixed(2)}ms all=[${sample.syncAll.join(",")}]\n`,
  );
}

/**
 * Budgets: happy-dom proxies on this box, ~4-8x the measured baseline. The
 * `sync` ceilings are the INP-proxy (blocking handler work); `total` only
 * guards against a deferred mount ballooning.
 */
const BUDGETS: Record<string, { syncMs: number; totalMs: number }> = {
  "open-card-details": { syncMs: 50, totalMs: 300 },
  // The dock header mounts inside the click; the chart body (chart init,
  // legend, panel) mounts on the next painted frame. Measured after the split:
  // sync ~12-30ms (was ~36-83 with the body inside the click), total ~25-240.
  "open-card-chart": { syncMs: 120, totalMs: 1000 },
  // The one budget this probe exists for: before the two-phase mount the
  // rail mounted inside the click (~200-265ms sync).
  "open-filters-modal": { syncMs: 100, totalMs: 2000 },
  "switch-tab": { syncMs: 300, totalMs: 1200 },
  "change-timeframe": { syncMs: 50, totalMs: 600 },
  // happy-dom has no layout, so the virtualized table cannot window and
  // mounts all 50 rows; a browser mounts the visible window. Loose ceiling,
  // the row bound below is the real assertion.
  "toggle-matrix": { syncMs: 8000, totalMs: 8500 },
  "expand-live-hit": { syncMs: 60, totalMs: 300 },
};

beforeEach(() => {
  stubMatchMedia();
  vi.clearAllMocks();
  __resetPatternMatrixCacheForTests();
  __resetFullscreenChartCacheForTests();
  api.fetchSymbolChart.mockResolvedValue({
    symbol: "SYM1",
    timeframe: "1D",
    candles: [],
    overlays: [],
  });
  api.fetchPatternMatrix.mockResolvedValue({
    rows: HITS.map((hit) => ({
      symbol: hit.symbol,
      name: hit.name,
      ltp: hit.last_close,
      day_change_pct: hit.day_change_pct,
      timeframes: {
        "1D": {
          direction: hit.direction,
          status: hit.status,
          count: 1,
          confidence: hit.confidence,
          patterns: [hit.pattern_name],
          best_id: hit.id,
        },
      },
      hits: [hit],
      best: hit,
      hit_count: 1,
    })),
    timeframes: ["1D"],
    data_through: "2026-09-30",
  });
  api.fetchPatternHit.mockResolvedValue(undefined);
  api.fetchMarketStatus.mockResolvedValue({ open: false, label: "Closed" });
  api.fetchWatch.mockResolvedValue({ rows: [], setups: [] });
  api.fetchWatchSetups.mockResolvedValue([]);
  api.streamWatch.mockReturnValue({ close: () => {} });
});

afterEach(() => cleanup());

describe("INTERACTION LATENCY PROBE — Patterns page", () => {
  test("measures the worst interactions on the real page", async () => {
    // Warm the lazy chunks so the probe measures render cost, not module
    // transform time (the first sample of each measure is warm-up anyway).
    await import("./page/WatchPanel");
    await import("./page/FilterModal");
    renderPage("grid");
    await screen.findByTestId("patterns-grid", {}, { timeout: 20_000 });

    // 1) Card details disclosure (inline detail panel).
    const detailsToggle = screen.getByTestId("patterns-card-details-toggle-SYM1-ascending_triangle");
    record(
      "open-card-details",
      await measure(
        () => fireEvent.click(detailsToggle),
        () => document.querySelector('[data-testid="patterns-card-details-SYM1-ascending_triangle"]') != null,
        async () => {
          fireEvent.click(detailsToggle);
          await settle();
        },
      ),
    );

    // 1b) Open a card's chart (dock or modal depending on viewport). The chart
    // body is deferred to the next painted frame, so the probe waits for it:
    // measuring only the header would let the deferred mount escape the clock.
    const cardOpen = screen.getByTestId("patterns-card-open-SYM1-ascending_triangle");
    const chartBody = () => document.querySelector('[data-testid="patterns-chart-body"]');
    record(
      "open-card-chart",
      await measure(
        () => fireEvent.click(cardOpen),
        () => chartBody() != null,
        async () => {
          const close = document.querySelector<HTMLElement>(
            '[data-testid="patterns-chart-close"], [data-testid="patterns-fullscreen-modal"] [aria-label*="close" i]',
          );
          if (close) fireEvent.click(close);
          await settle();
        },
      ),
    );
    // Structural invariant, not a clock: the click paints the dock header
    // synchronously and must not mount the chart body in the same task.
    fireEvent.click(cardOpen);
    expect(document.querySelector('[data-testid="patterns-chart-dock"]')).not.toBeNull();
    expect(chartBody()).toBeNull();
    await waitFor(() => expect(chartBody()).not.toBeNull(), { interval: 1 });
    fireEvent.click(screen.getByTestId("patterns-chart-close"));
    await settle();

    // 2) Open filters modal. The structural assertion is the point: the
    // dialog shell is painted by the click; the ~150-control rail is not.
    const filtersButton = screen.getByTestId("patterns-open-filters");
    record(
      "open-filters-modal",
      await measure(
        () => fireEvent.click(filtersButton),
        () => document.querySelector('[data-testid="patterns-filter-rail"]') != null,
        async () => {
          const cancel = document.querySelector<HTMLElement>(
            '[data-testid="patterns-filters-cancel"]',
          );
          if (cancel) fireEvent.click(cancel);
          await settle();
        },
      ),
    );
    // Re-open once and assert the two-phase mount explicitly.
    fireEvent.click(filtersButton);
    const shell = document.querySelector('[data-testid="patterns-filter-modal"]');
    const railOnClick = document.querySelector('[data-testid="patterns-filter-rail"]');
    expect(shell).not.toBeNull();
    expect(railOnClick).toBeNull();
    await waitFor(
      () => expect(document.querySelector('[data-testid="patterns-filter-rail"]')).not.toBeNull(),
      { interval: 1 },
    );
    for (const id of ["patterns", "signals", "price-volume", "dates-sort-replay"]) {
      expect(document.querySelector(`[data-testid="patterns-filter-group-${id}"]`)).not.toBeNull();
    }
    fireEvent.click(screen.getByTestId("patterns-filters-cancel"));
    await settle();

    // 3) Switch tab: Scan → Watch → Scan.
    const tab = (name: RegExp) =>
      screen.getAllByRole("tab").find((el) => name.test(el.textContent ?? ""));
    record(
      "switch-tab",
      await measure(
        () => fireEvent.click(tab(/watch/i)!),
        () => {
          const panel = document.querySelector<HTMLElement>('[data-testid="patterns-panel-watch"]');
          return panel != null && !panel.hasAttribute("hidden");
        },
        async () => {
          fireEvent.click(tab(/scan/i)!);
          await settle();
        },
      ),
    );

    // 4) Change timeframe through the toolbar dropdown.
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    await settle();
    const tfOption = screen.getByTestId("patterns-timeframe-option-1W");
    record(
      "change-timeframe",
      await measure(
        () => fireEvent.click(tfOption),
        () => true,
        async () => {
          fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
          await settle();
          const back = screen.queryByTestId("patterns-timeframe-option-1D");
          if (back) fireEvent.click(back);
          await settle();
        },
      ),
    );

    // 5) Toggle matrix: grid → matrix → grid.
    const toggleItem = (label: RegExp) =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="patterns-view-toggle"] button')].find(
        (el) => label.test(el.textContent ?? ""),
      );
    record(
      "toggle-matrix",
      await measure(
        () => fireEvent.click(toggleItem(/matrix/i)!),
        () => document.querySelector('[data-testid="patterns-symbol-matrix"]') != null,
        async () => {
          fireEvent.click(toggleItem(/grid/i)!);
          await settle();
        },
        3,
      ),
    );
    // Windowing invariant (count, not clock): the table never mounts more
    // than its declared row window.
    expect(
      document.querySelectorAll('[data-testid^="patterns-matrix-row-"]').length,
    ).toBeLessThanOrEqual(80);

    for (const [name, sample] of Object.entries(report)) {
      const budget = BUDGETS[name];
      expect(budget, `no budget for ${name}`).toBeDefined();
      expect(sample.syncMs, `${name} sync`).toBeLessThanOrEqual(budget.syncMs);
      expect(sample.syncMs + sample.settleMs, `${name} total`).toBeLessThanOrEqual(budget.totalMs);
    }
  });

  test("measures one live-hit disclosure expand", async () => {
    await import("./page/LiveHitsFeed");
    render(() => (
      <UIProvider>
        <LiveHitsFeed hits={HITS.slice(0, 8)} reducedMotion />
      </UIProvider>
    ));
    const toggle = await screen.findByTestId("live-hit-toggle-SYM1", {}, { timeout: 20_000 });
    record(
      "expand-live-hit",
      await measure(
        () => fireEvent.click(toggle),
        () =>
          document.querySelector(
            '[data-testid="patterns-live-fallback-row"][data-expanded="true"]',
          ) != null,
        async () => {
          fireEvent.click(toggle);
          await settle();
        },
      ),
    );
    const budget = BUDGETS["expand-live-hit"];
    expect(report["expand-live-hit"].syncMs).toBeLessThanOrEqual(budget.syncMs);
    expect(
      report["expand-live-hit"].syncMs + report["expand-live-hit"].settleMs,
    ).toBeLessThanOrEqual(budget.totalMs);
  });
});

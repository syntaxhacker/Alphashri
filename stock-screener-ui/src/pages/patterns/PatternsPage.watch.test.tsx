// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { PatternHitDTO, PatternSummary } from "@/types/chartPatterns";
import { For, Show, createSignal } from "solid-js";
import type { JSX } from "solid-js";
import { PatternsPage, type PatternsPageProps } from "./PatternsPage";

vi.mock("@/hooks/useECharts", () => ({
  useECharts: () => ({
    chartRef: { current: null },
    chartInstance: { current: null },
    setChartOption: vi.fn(),
  }),
}));

const fetchSymbolChart = vi.fn();
const fetchWatchSetups = vi.fn();
const fetchWatch = vi.fn();
const fetchMarketStatus = vi.fn();
const fetchPatternMatrix = vi.fn();
const fetchPatternHit = vi.fn();
vi.mock("@/api/chartPatterns", () => ({
  fetchSymbolChart: (...args: unknown[]) => fetchSymbolChart(...args),
  fetchPatternMatrix: (...args: unknown[]) => fetchPatternMatrix(...args),
  fetchPatternHit: (...args: unknown[]) => fetchPatternHit(...args),
  fetchWatchSetups: (...args: unknown[]) => fetchWatchSetups(...args),
  fetchWatch: (...args: unknown[]) => fetchWatch(...args),
  fetchMarketStatus: (...args: unknown[]) => fetchMarketStatus(...args),
  streamWatch: async (_query: unknown, handlers: { onError?: (e: Error) => void }) => {
    handlers.onError?.(new Error("stream unavailable"));
  },
}));

const fetchPatternImages = vi.fn();
vi.mock("@/api/patternImages", () => ({
  fetchPatternImages: (...args: unknown[]) => fetchPatternImages(...args),
}));

// The watch toolbar polls live-loop health; unit tests keep it offline.
vi.mock("@/components/patterns/useLiveStatus", () => ({
  LIVE_STATUS_POLL_MS: 60000,
  useLiveStatus: () => () => null,
}));

vi.mock("@/components/patterns/PatternGrid", () => ({
  PatternGrid: (props: any) => (
    <div data-testid="patterns-grid">
      <For each={props.hits as any[]}>{(hit: any) => <div>{hit.symbol}</div>}</For>
    </div>
  ),
}));

vi.mock("@/components/patterns/PatternListView", () => ({
  PatternListView: (props: any) => (
    <div data-testid="patterns-list">
      <For each={props.hits as any[]}>{(hit: any) => <div>{hit.symbol}</div>}</For>
    </div>
  ),
}));

vi.mock("@/components/patterns/PatternFullscreenView", () => ({
  PatternFullscreenView: (props: any) => (
    <Show when={props.opened}>
      <div data-testid="patterns-fullscreen-modal">
        <div>{props.hit?.pattern_name ?? "watch-symbol"}</div>
        <Show when={(props.candles?.length ?? 0) === 0}>
          <div>No chart data</div>
        </Show>
        <button type="button" onClick={props.onClose}>
          Close
        </button>
      </div>
    </Show>
  ),
}));

// Warm the lazy WatchPanel chunk before any timed interaction. A cold dynamic
// import can outlast waitFor's poll window under load, failing the Watch-tab
// click on import latency rather than a missing view.
beforeAll(async () => {
  await import("./page/WatchPanel");
});

function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "IRCON",
    name: "IRCON International Ltd.",
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 78.4,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 129.8,
    end_price: 112.6,
    breakout_level: 112.6,
    target: 129.6,
    stop: 102.5,
    rr: 1.7,
    bars_ago: 1,
    volume_confirmed: true,
    trendlines: [],
    notes: "Higher lows into a falling wedge.",
    ...overrides,
  };
}

const SUMMARY: PatternSummary = {
  scanned: 500,
  patterns: 12,
  in_view: 8,
  confirmed: 5,
  bullish: 7,
  bearish: 3,
  data_through: "2026-09-30",
};

function makeProps(overrides: Partial<PatternsPageProps> = {}): PatternsPageProps {
  return {
    timeframes: [],
    universes: [{ id: "nifty500", label: "Nifty 500", count: 500 }],
    patterns: [],
    timeframe: "1D",
    setTimeframe: vi.fn(),
    lookbackBars: null,
    setLookbackBars: vi.fn(),
    universe: "nifty500",
    setUniverse: vi.fn(),
    filters: {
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
      min_base_days: 60,
      max_range_pct: null,
      sort: "confidence",
    },
    setFilter: vi.fn(),
    resetFilters: vi.fn(),
    applyFilters: vi.fn(),
    customUniverse: "custom",
    selectSymbols: vi.fn(),
    job: null,
    scanning: false,
    queuePosition: null,
    summary: SUMMARY,
    results: [makeHit()],
    total: 1,
    loading: false,
    error: null,
    scan: vi.fn(),
    refresh: vi.fn(),
    forceRefresh: vi.fn(),
    defaultView: "list",
    ...overrides,
  };
}

function watchPayload() {
  return {
    setup: "breakout",
    min_rel_volume: 1.5,
    updated_at: "2026-09-30T15:30:00+05:30",
    items: [
      {
        symbol: "RELIANCE",
        setup_id: "breakout",
        trigger_level: 3000,
        invalidate_level: 2800,
        base_days: 90,
        range_pct: 8.5,
        confidence: 78,
        status: "forming",
        end_date: "2026-09-30",
        ltp: 2950,
        rel_volume: 2.1,
        pct_to_trigger: 1.69,
        state: "armed",
      },
    ],
  };
}

function r(jsx: () => JSX.Element) {
  return render(() => <UIProvider>{jsx()}</UIProvider>);
}

describe("PatternsPage watch tab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchPatternImages.mockResolvedValue({});
    fetchPatternHit.mockResolvedValue(undefined as never);
    fetchSymbolChart.mockResolvedValue({
      symbol: "RELIANCE",
      timeframe: "1D",
      candles: [],
      overlays: [],
      hits: [],
    });
    fetchWatchSetups.mockResolvedValue([
      {
        id: "breakout",
        label: "Breakout",
        description: "Base breakout candidates",
        default_min_rel_volume: 1.5,
      },
    ]);
    fetchWatch.mockResolvedValue(watchPayload());
    fetchMarketStatus.mockResolvedValue({
      open: true,
      holiday: false,
      now_ist: "2026-09-30T10:00:00+05:30",
      reason: "open",
    });
  });
  afterEach(() => cleanup());

  test("renders Scan and Watch tabs, defaulting to Scan", () => {
    r(() => <PatternsPage {...makeProps()} />);
    expect(screen.getByTestId("patterns-tab-scan")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tab-watch")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-list")).toBeInTheDocument();
    expect(screen.queryByTestId("watch-view")).not.toBeInTheDocument();
  });

  test("clicking the Watch tab renders the WatchView", async () => {
    r(() => <PatternsPage {...makeProps()} />);
    fireEvent.click(screen.getByTestId("patterns-tab-watch"));
    await waitFor(() => expect(screen.getByTestId("watch-view")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
    // Lane W threads the load's AbortController signal as the second arg.
    await waitFor(() =>
      expect(fetchWatch).toHaveBeenCalledWith(
        expect.objectContaining({
          setup: "breakout",
          universe: "nifty500",
          timeframe: "1D",
          minBaseDays: 60,
          minRelVolume: 1.5,
        }),
        expect.anything(),
      ),
    );
  });

  test("controlled tab=watch renders the WatchView directly", async () => {
    r(() => <PatternsPage {...makeProps({ tab: "watch" })} />);
    await waitFor(() => expect(screen.getByTestId("watch-view")).toBeInTheDocument());
    // The scan panel stays mounted (hidden) so switching back keeps its scroll.
    expect(screen.getByTestId("patterns-panel-scan")).toHaveAttribute("hidden");
    expect(screen.getByTestId("patterns-panel-watch")).not.toHaveAttribute("hidden");
  });

  test("keeps the scan panel mounted across tabs so its scroll survives the round trip", async () => {
    const [tab, setTab] = createSignal<"scan" | "watch">("scan");
    r(() => <PatternsPage {...makeProps({ tab: tab(), setTab })} />);
    const scanPanel = await screen.findByTestId("patterns-panel-scan");
    fireEvent.click(screen.getByTestId("patterns-tab-watch"));
    await waitFor(() => expect(screen.getByTestId("watch-view")).toBeInTheDocument());
    // Same DOM node, hidden - not a remount that would reset the table's scroll.
    expect(screen.getByTestId("patterns-panel-scan")).toBe(scanPanel);
    expect(scanPanel).toHaveAttribute("hidden");
    fireEvent.click(screen.getByTestId("patterns-tab-scan"));
    expect(screen.getByTestId("patterns-panel-scan")).toBe(scanPanel);
    expect(scanPanel).not.toHaveAttribute("hidden");
  });

  test("keeps the watch panel mounted after the first visit so search and scroll survive", async () => {
    const [tab, setTab] = createSignal<"scan" | "watch">("scan");
    r(() => <PatternsPage {...makeProps({ tab: tab(), setTab })} />);
    // Never visited: the lazy mount rule still holds (no watch work on load).
    expect(screen.queryByTestId("watch-view")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("patterns-tab-watch"));
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
    const watchView = screen.getByTestId("watch-view");
    fireEvent.input(screen.getByTestId("watch-search"), { target: { value: "REL" } });
    await waitFor(() =>
      expect(screen.getByTestId("watch-search")).toHaveValue("REL"),
    );

    fireEvent.click(screen.getByTestId("patterns-tab-scan"));
    fireEvent.click(screen.getByTestId("patterns-tab-watch"));

    // Same node, same typed filter - not a rebuild that would reset both.
    expect(screen.getByTestId("watch-view")).toBe(watchView);
    expect(screen.getByTestId("watch-search")).toHaveValue("REL");
  });

  test("watch tab exposes universe and timeframe controls wired to the page scope", async () => {
    const setUniverse = vi.fn();
    const setTimeframe = vi.fn();
    r(() => (
      <PatternsPage
        {...makeProps({
          tab: "watch",
          setUniverse,
          setTimeframe,
          universes: [
            { id: "nifty500", label: "Nifty 500", count: 500 },
            { id: "all_equity", label: "All NSE Equity", count: 2000 },
          ],
          timeframes: [
            { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
            { id: "1W", label: "1W", minutes: 10080, native: false, source_tf: "1D", max_lookback_days: 730, min_bars: 60 },
          ],
        })}
      />
    ));
    await waitFor(() => expect(screen.getByTestId("watch-view")).toBeInTheDocument());

    fireEvent.input(within(screen.getByTestId("watch-universe-select")).getByRole("combobox"), {
      target: { value: "all_equity" },
    });
    expect(setUniverse).toHaveBeenCalledWith("all_equity");

    fireEvent.input(within(screen.getByTestId("watch-timeframe-select")).getByRole("combobox"), {
      target: { value: "1W" },
    });
    expect(setTimeframe).toHaveBeenCalledWith("1W");
  });

  test("scan shortcuts do not fire on the Watch tab", async () => {
    r(() => <PatternsPage {...makeProps({ tab: "watch" })} />);
    await waitFor(() => expect(screen.getByTestId("watch-view")).toBeInTheDocument());
    fireEvent.keyDown(document.body, { key: "f" });
    expect(screen.queryByTestId("patterns-filter-modal")).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "/" });
    const search = document.querySelector('[data-testid="patterns-results-search"]');
    // The scan panel stays mounted for scroll retention but is hidden on
    // Watch, so its search box is unreachable there.
    expect(search).not.toBeVisible();
  });

  test("controlled tab change calls setTab", async () => {
    const setTab = vi.fn();
    r(() => <PatternsPage {...makeProps({ tab: "watch", setTab })} />);
    fireEvent.click(screen.getByTestId("patterns-tab-scan"));
    expect(setTab).toHaveBeenCalledWith("scan");
  });

  test("clicking a watch row opens the fullscreen chart via detectPatterns", async () => {
    r(() => <PatternsPage {...makeProps({ tab: "watch" })} />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-row-RELIANCE"));
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith(
        "RELIANCE",
        "1D",
        expect.objectContaining({ detectPatterns: true }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-modal")).toBeInTheDocument(),
    );
  });

  test("desktop: a watch row renders the chart modal, not an invisible dock", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      r(() => <PatternsPage {...makeProps({ tab: "watch" })} />);
      await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
      fireEvent.click(screen.getByTestId("watch-row-RELIANCE"));
      expect(await screen.findByTestId("patterns-fullscreen-modal")).toBeInTheDocument();
      expect(screen.queryByTestId("patterns-chart-dock")).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("switching from a watch-opened chart to Scan closes the chart", async () => {
    r(() => <PatternsPage {...makeProps()} />);
    fireEvent.click(screen.getByTestId("patterns-tab-watch"));
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-row-RELIANCE"));
    expect(await screen.findByTestId("patterns-fullscreen-modal")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("patterns-tab-scan"));
    await waitFor(() =>
      expect(screen.queryByTestId("patterns-fullscreen-modal")).not.toBeInTheDocument(),
    );
    expect(screen.queryByTestId("patterns-chart-dock")).not.toBeInTheDocument();
  });
});

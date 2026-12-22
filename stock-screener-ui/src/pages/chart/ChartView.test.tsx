// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { UIProvider } from "@/ui";
import type {
  ChartIndicators,
  ChartPayload,
  PatternHitDTO,
  SRZone,
  TFSpec,
} from "@/types/chartPatterns";
import ChartView, { levelBookFreshness } from "./ChartView";
import type { LevelBookLevel } from "@/types/levels";
import { fetchSymbolChart, fetchTimeframes } from "@/api/chartPatterns";
import { fetchLevelBook } from "@/api/levels";
import { resetChartPatternsState, setUniverse } from "@/state/chartPatterns";

vi.mock("@/api/chartPatterns", () => ({
  fetchSymbolChart: vi.fn(),
  fetchTimeframes: vi.fn(),
  fetchPatternHit: vi.fn(),
}));

vi.mock("@/api/levels", () => ({
  fetchLevelBook: vi.fn(async () => null),
  fetchWeek52Range: vi.fn(async () => null),
}));

vi.mock("@/components/patterns/PatternTradingViewChart", () => ({
  PatternTradingViewChart: () => <div data-testid="patterns-tv-chart" />,
}));

// Controllable live quote: the hook itself is covered in
// src/hooks/useChartLiveCandle.test.ts; here only the page wiring matters.
const liveBox = vi.hoisted(() => ({
  setQuote: null as null | ((quote: unknown) => void),
  setNoLiveFeed: null as null | ((value: boolean) => void),
  options: null as null | Record<string, unknown>,
}));
vi.mock("@/hooks/useChartLiveCandle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useChartLiveCandle")>();
  const { createSignal } = await import("solid-js");
  const [quote, setQuote] = createSignal<unknown>(null);
  const [noLiveFeed, setNoLiveFeed] = createSignal(false);
  liveBox.setQuote = setQuote as (quote: unknown) => void;
  liveBox.setNoLiveFeed = setNoLiveFeed;
  return {
    ...actual,
    useChartLiveCandle: (options: Record<string, unknown>) => {
      liveBox.options = options;
      return { quote, active: () => true, noLiveFeed };
    },
  };
});

// Native-select stub so the timeframe wiring is deterministic (the real Select needs popup interaction). Same test id as the real control.
vi.mock("@/components/patterns/ChartTimeframeSelect", () => ({
  ChartTimeframeSelect: (props: any) => {
    const source =
      (props.timeframes as any[]).length > 0
        ? (props.timeframes as any[])
        : [{ id: props.value, label: props.value }];
    return (
      <select
        data-testid="chart-timeframe-select"
        aria-label="Timeframe"
        value={props.value}
        onChange={(e) => props.onChange(e.currentTarget.value)}
      >
        {source.map((tf: any) => (
          <option value={tf.id}>
            {tf.label || tf.id}
          </option>
        ))}
      </select>
    );
  },
}));

// PatternChartBody is still React and cannot mount under Solid. Stub it with
// the same structure the assertions rely on (panel, list item, as-of banner,
// empty state slot). The banner mirrors the real body's applied-frame logic:
// while a fetch is in flight for a different as-of it reads "Loading as-of",
// and only the applied frame earns "Viewing as of".
vi.mock("@/components/patterns/PatternChartBody", async () => {
  const { formatIstDateStamp } = await import("@/components/patterns/datetime");
  return {
  PatternChartBody: (props: any) => {
    const appliedAsOf = () => (props.appliedAsOf === undefined ? props.asOf : props.appliedAsOf);
    const pending = () => props.loading === true && (props.asOf ?? "") !== (appliedAsOf() ?? "");
    const lastCandle = () => {
      const list = props.candles ?? [];
      return list[list.length - 1];
    };
    const labelFor = (v: any) =>
      typeof v === "string" && v !== "" ? formatIstDateStamp(v) : null;
    const banner = () => {
      const requested = labelFor(props.asOf);
      if (pending()) return requested ? `Loading as-of ${requested}` : "Loading live";
      const applied = appliedAsOf();
      return applied ? `Viewing as of ${labelFor(applied)}` : null;
    };
    return (
      <div
        data-testid="patterns-fullscreen-body"
        data-hits={(props.hits ?? []).length}
        data-overlays={(props.overlays ?? []).length}
        data-hit-source={props.hit?.source ?? ""}
        data-timeframe={props.timeframe ?? "unset"}
        data-indicators={props.indicators ? "ready" : "none"}
        data-indicator-timeframe={props.indicators?.timeframe ?? "none"}
        data-sr-zones={(props.srZones ?? []).length}
        data-live-price={props.livePrice ?? ""}
        data-live-change={props.liveChange ?? ""}
        data-source={props.source ?? ""}
        data-latency={props.latencySeconds ?? ""}
        data-feed-label={props.feedLabel ?? ""}
        data-delay-label={props.delayLabel ?? ""}
        data-loading={props.loading ? "true" : "false"}
        data-applied-asof={appliedAsOf() ?? ""}
        data-candle-count={(props.candles ?? []).length}
        data-last-close={lastCandle()?.c ?? ""}
        data-last-high={lastCandle()?.h ?? ""}
        data-last-low={lastCandle()?.l ?? ""}
      >
        {banner() ? <div data-testid="patterns-fullscreen-asof-banner">{banner()}</div> : null}
        {props.hit ? (
          <div data-testid="patterns-fullscreen-panel">
            <div data-testid="patterns-fullscreen-list-item-0">
              {props.hits?.[0]?.pattern_name ?? props.hit.pattern_name}
            </div>
          </div>
        ) : (
          props.emptyState
        )}
      </div>
    );
  },
  };
});

// PatternChartToolbar is Solid-compilable but renders @/ui Box (broken). Stub
// it to expose the same slots/testids the page wires into it.
vi.mock("@/components/patterns/PatternChartToolbar", () => ({
  PatternChartToolbar: (props: any) => (
    <div data-testid="patterns-chart-toolbar">
      {props.leading}
      <div data-testid={props.titleTestId}>{props.title}</div>
      {props.onTimeframeChange && (
        <select
          data-testid="chart-timeframe-select"
          aria-label="Timeframe"
          value={props.timeframe}
          onChange={(e) => props.onTimeframeChange(e.currentTarget.value)}
        >
          {(props.timeframes ?? []).map((tf: any) => (
            <option value={tf.id}>
              {tf.label || tf.id}
            </option>
          ))}
        </select>
      )}
      {props.onAsOfChange ? (
        <>
          <input
            data-testid="test-asof-input"
            aria-label="As of"
            value={props.asOf ?? ""}
            onInput={(e) => props.onAsOfChange(e.currentTarget.value || null, props.fromDate ?? null)}
          />
          <input
            data-testid="test-from-input"
            aria-label="From"
            value={props.fromDate ?? ""}
            onInput={(e) => props.onAsOfChange(props.asOf ?? null, e.currentTarget.value || null)}
          />
        </>
      ) : null}
      {props.asOf ? (
        <div data-testid="patterns-fullscreen-asof-toolbar">{props.asOf}</div>
      ) : null}
    </div>
  ),
}));

const TIMEFRAMES: TFSpec[] = [
  { id: "1D", label: "1D" },
  { id: "1W", label: "1W" },
  { id: "1h", label: "1h" },
  { id: "15m", label: "15m" },
] as TFSpec[];

const HIT: PatternHitDTO = {
  id: 7,
  symbol: "TEST",
  name: "Test Industries",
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
  start_price: 100,
  end_price: 112.6,
  breakout_level: 112.6,
  target: 129.6,
  stop: 102.5,
  rr: 1.7,
  bars_ago: 1,
  volume_confirmed: true,
  trendlines: [],
  notes: "Higher lows into a falling wedge.",
  pivots: [],
};

// The stored table hit and the live-detected hit carry an optional `source`
// marker on newer payloads. Cast: the field is not in the older DTO type.
const STORED_HIT = {
  ...HIT,
  id: 10,
  symbol: "APLAPOLLO",
  pattern_id: "consolidation",
  pattern_name: "Consolidation",
  source: "scan",
} as PatternHitDTO;

const LIVE_HIT = {
  ...HIT,
  id: 11,
  symbol: "APLAPOLLO",
  pattern_id: "ascending_triangle",
  pattern_name: "Ascending Triangle",
  source: "live",
} as PatternHitDTO;

const INDICATORS: ChartIndicators = {
  aligned: "candles",
  timeframe: "1D",
  session: "2026-09-26",
  partial_last: false,
  series: [
    { id: "sma20", values: [100, 111] },
    { id: "sma50", values: [99, 110] },
  ],
  crosses: [],
};

const SR_ZONES: SRZone[] = [
  {
    kind: "support",
    top: 99,
    bottom: 98,
    start_date: "2026-09-01",
    end_date: "2026-09-26",
    touches: 3,
    score: 0.8,
  },
];

function chartPayload(overrides: Partial<ChartPayload> = {}): ChartPayload {
  return {
    symbol: "TEST",
    timeframe: "1D",
    candles: [
      { t: "2026-09-25T00:00:00+05:30", o: 100, h: 105, l: 99, c: 104, v: 1000 },
      { t: "2026-09-26T00:00:00+05:30", o: 104, h: 113, l: 103, c: 112, v: 1200 },
    ],
    overlays: [],
    hits: [HIT],
    ...overrides,
  };
}

function renderPage(initial = "/chart/TEST", container?: HTMLElement) {
  const history = createMemoryHistory();
  history.set({ value: initial });
  const rendered = render(
    () => (
      <UIProvider>
        <MemoryRouter history={history}>
          <Route path="/chart/:symbol?" component={ChartView} />
        </MemoryRouter>
      </UIProvider>
    ),
    container ? { container } : undefined,
  );
  return { ...rendered, history };
}

/** Default option objects used by the stored-first calls. */
const STORED_OPTIONS = { detectPatterns: false };
const LIVE_OPTIONS = { detectPatterns: true };

// The mocked live quote is a module-level signal: every test starts with none.
beforeEach(() => {
  liveBox.setQuote?.(null);
  liveBox.setNoLiveFeed?.(false);
});

describe("ChartView (pattern workspace)", () => {
  beforeEach(() => {
    // resetAllMocks (not clearAllMocks) also drops queued mockResolvedValueOnce
    // values so a test that never reaches its fallback cannot leak into another.
    vi.resetAllMocks();
    resetChartPatternsState();
    vi.mocked(fetchTimeframes).mockResolvedValue(TIMEFRAMES);
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload());
  });

  it("renders the page with the symbol title linked to TradingView", async () => {
    renderPage();
    expect(screen.getByTestId("chart-view")).toBeInTheDocument();
    const shell = screen.getByTestId("chart-view-root");
    expect(shell).toHaveClass("h-full", "min-h-0", "flex", "flex-col", "overflow-hidden");
    const title = screen.getByTestId("chart-title");
    expect(title).toHaveTextContent("TEST");
    expect(title).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=NSE%3ATEST",
    );
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());
  });

  it("decodes a percent-encoded route symbol before requesting the chart", async () => {
    renderPage("/chart/%5EGSPC");
    // ^GSPC must go out once, not double-encoded as %255EGSPC.
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("^GSPC", "1D", STORED_OPTIONS),
    );
  });

  it("shows the LevelBook freshness chip for a live NSE chart", async () => {
    vi.mocked(fetchLevelBook).mockResolvedValue({
      schema_version: 1,
      symbol: "TEST",
      timeframe: "1D",
      as_of: "2026-12-02",
      spot: 112.6,
      sources: ["session"],
      levels: [],
    });
    renderPage();
    const chip = await screen.findByTestId("chart-levels-freshness");
    expect(chip).toHaveTextContent("Levels · 02 Dec");
    expect(chip.getAttribute("title")).toContain("2026-12-02");
  });

  it("opens the fullscreen chart from the header and closes it without refetching", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());
    const fetchCount = vi.mocked(fetchSymbolChart).mock.calls.length;

    fireEvent.click(screen.getByTestId("chart-expand"));

    const modal = screen.getByTestId("patterns-fullscreen-modal");
    expect(within(modal).getByTestId("patterns-fullscreen-body")).toBeInTheDocument();
    expect(within(modal).getByTestId("patterns-fullscreen-panel")).toBeInTheDocument();
    expect(fetchSymbolChart).toHaveBeenCalledTimes(fetchCount);

    fireEvent.click(screen.getByTestId("patterns-fullscreen-modal-close"));

    expect(screen.queryByTestId("patterns-fullscreen-modal")).toBeNull();
    expect(fetchSymbolChart).toHaveBeenCalledTimes(fetchCount);
  });

  it("fullscreen refresh refetches the chart and recomputes the LevelBook live", async () => {
    vi.mocked(fetchLevelBook).mockResolvedValue({
      schema_version: 1,
      symbol: "TEST",
      timeframe: "1D",
      as_of: "2026-12-05",
      spot: 112.6,
      sources: ["session"],
      levels: [],
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());
    await waitFor(() => expect(fetchLevelBook).toHaveBeenCalledTimes(1));
    vi.mocked(fetchLevelBook).mockClear();

    fireEvent.click(screen.getByTestId("chart-expand"));
    const modal = screen.getByTestId("patterns-fullscreen-modal");
    fireEvent.click(within(modal).getByTestId("patterns-dock-refresh"));

    await waitFor(() =>
      expect(fetchLevelBook).toHaveBeenCalledWith(
        "TEST",
        "1D",
        expect.objectContaining({ source: "live" }),
      ),
    );
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenLastCalledWith("TEST", "1D", {
        detectPatterns: false,
        refresh: true,
      }),
    );
  });

  it("loads stored hits first with detection off", async () => {
    renderPage();
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1D", STORED_OPTIONS),
    );
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
  });

  it("patches the last candle from a live tick without refetching the chart", async () => {
    // Today's session key keeps the tick inside the daily bucket.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
      new Date(),
    );
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({
        candles: [{ t: today, o: 100, h: 105, l: 99, c: 104, v: 1000 }],
      }),
    );
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-body")).toHaveAttribute(
        "data-last-close",
        "104",
      ),
    );
    const fetchCount = vi.mocked(fetchSymbolChart).mock.calls.length;

    liveBox.setQuote?.({
      symbol: "TEST",
      ltp: 115.5,
      changePct: 2.1,
      asOf: "2026-12-21T13:30:00+05:30",
      delayLabel: "TV 15m delayed",
    });

    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-body")).toHaveAttribute(
        "data-last-close",
        "115.5",
      ),
    );
    const body = screen.getByTestId("patterns-fullscreen-body");
    // In-bucket patch: high runs up to the LTP, low keeps its floor, one bar.
    expect(body).toHaveAttribute("data-last-high", "115.5");
    expect(body).toHaveAttribute("data-last-low", "99");
    expect(body).toHaveAttribute("data-candle-count", "1");
    expect(body).toHaveAttribute("data-live-price", "115.5");
    expect(fetchSymbolChart).toHaveBeenCalledTimes(fetchCount);

    // Vendor-delayed wording only - the snapshot is never "real-time".
    const badge = screen.getByTestId("chart-live-quote");
    expect(badge).toHaveTextContent("LTP · TV 15m delayed");
    expect(badge.textContent ?? "").not.toMatch(/real-time|· live/i);
  });

  it("tags a BSE index as BSE and says it has no live feed", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({ symbol: "SENSEX", hits: [], overlays: [] }),
    );
    renderPage("/chart/SENSEX");
    await waitFor(() =>
      expect((liveBox.options?.exchange as () => string | null)?.()).toBe("BSE"),
    );
    expect(screen.queryByTestId("chart-no-live-feed")).toBeNull();

    liveBox.setNoLiveFeed?.(true);

    const badge = await screen.findByTestId("chart-no-live-feed");
    expect(badge).toHaveTextContent("BSE · no live feed");
    expect(badge.getAttribute("title")).toMatch(/NSE scan only/);
    expect(screen.queryByTestId("chart-live-quote")).toBeNull();
  });

  it("leaves a bare ticker on the NSE default (never guesses BSE)", async () => {
    renderPage();
    await waitFor(() => expect(liveBox.options).not.toBeNull());
    expect((liveBox.options?.exchange as () => string | null)?.()).toBeNull();
    expect(screen.queryByTestId("chart-no-live-feed")).toBeNull();
  });

  // F1: a chart page reached from a universe-scoped list must read that
  // universe's stored copy, not the newest copy across universes.
  it("sends the route universe on the stored-first fetch", async () => {
    renderPage("/chart/TEST?universe=all_equity");
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1D", {
        detectPatterns: false,
        universe: "all_equity",
      }),
    );
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
  });

  it("falls back to the active patterns-store universe when the route carries none", async () => {
    setUniverse("nifty500");
    renderPage();
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1D", {
        detectPatterns: false,
        universe: "nifty500",
      }),
    );
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
  });

  it("treats a custom route universe as unscoped, matching the list", async () => {
    renderPage("/chart/TEST?universe=custom");
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1D", STORED_OPTIONS),
    );
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
  });

  it("shows a loader while the first fetch is in flight", () => {
    vi.mocked(fetchSymbolChart).mockImplementation(
      () => new Promise(() => {}) as Promise<ChartPayload>,
    );
    renderPage();
    expect(screen.getByTestId("chart-loading")).toBeInTheDocument();
  });

  it("renders the stored pattern in the right-hand panel", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-panel")).toBeInTheDocument());
    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent(
      "Falling Wedge",
    );
  });

  it("switches timeframe and re-runs the stored-first sequence on the new frame", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("chart-timeframe-select")).toBeInTheDocument());

    fireEvent.change(screen.getByTestId("chart-timeframe-select"), { target: { value: "1W" } });

    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1W", STORED_OPTIONS),
    );
  });

  // Regression: a switch clears the candles while the fetch is in flight; the
  // loader Match used to precede the chart Match, so every switch unmounted
  // and recreated the chart (createChart + all series + overlay canvas). The
  // body must survive the switch instead of being torn down.
  it("keeps the chart body mounted across timeframe switches", async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument(),
    );
    const body = screen.getByTestId("patterns-fullscreen-body");

    for (const tf of ["1W", "1h", "15m", "1D"]) {
      fireEvent.change(screen.getByTestId("chart-timeframe-select"), {
        target: { value: tf },
      });
      await waitFor(() =>
        expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", tf, expect.any(Object)),
      );
      // Same DOM node: never disposed by the loading state in between.
      expect(screen.getByTestId("patterns-fullscreen-body")).toBe(body);
      // The pre-first-frame loader must not come back after a paint.
      expect(screen.queryByTestId("chart-loading")).toBeNull();
    }
  });

  it("falls back to exactly one live fetch when there are no stored hits", async () => {
    vi.mocked(fetchSymbolChart)
      .mockResolvedValueOnce(chartPayload({ hits: [] }))
      .mockResolvedValueOnce(chartPayload({ hits: [LIVE_HIT] }));
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent(
        "Ascending Triangle",
      ),
    );
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
    expect(fetchSymbolChart).toHaveBeenNthCalledWith(1, "TEST", "1D", STORED_OPTIONS);
    expect(fetchSymbolChart).toHaveBeenNthCalledWith(2, "TEST", "1D", LIVE_OPTIONS);
  });

  it("APLAPOLLO: stored Consolidation wins over a live Ascending Triangle", async () => {
    vi.mocked(fetchSymbolChart)
      .mockResolvedValueOnce(chartPayload({ symbol: "APLAPOLLO", hits: [STORED_HIT] }))
      .mockResolvedValueOnce(chartPayload({ symbol: "APLAPOLLO", hits: [LIVE_HIT] }));
    renderPage("/chart/APLAPOLLO");
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent(
        "Consolidation",
      ),
    );
    // The live call is never made once stored hits are returned.
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
    expect(fetchSymbolChart).toHaveBeenCalledWith("APLAPOLLO", "1D", STORED_OPTIONS);
  });

  it("as-of replay skips the stored path and uses live detection only", async () => {
    renderPage("/chart/TEST?asof=2026-09-20T15:30");
    await waitFor(() => expect(fetchSymbolChart).toHaveBeenCalled());
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
    expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1D", {
      detectPatterns: true,
      asOf: "2026-09-20T15:30",
    });
    expect(screen.getByTestId("patterns-fullscreen-asof-banner")).toBeInTheDocument();
    expect(screen.getByTestId("test-asof-input")).toBeInTheDocument();
  });

  it("labels the painted frame while a replay fetch is in flight, then promotes the applied as-of", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());
    expect(screen.queryByTestId("patterns-fullscreen-asof-banner")).toBeNull();

    const replay = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockImplementationOnce(() => replay.promise);
    fireEvent.input(screen.getByTestId("test-asof-input"), {
      target: { value: "2026-09-20T15:30" },
    });

    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1D", {
        detectPatterns: true,
        asOf: "2026-09-20T15:30",
      }),
    );
    // The live candles are still painted, so the banner must not claim the
    // requested historical frame yet.
    const body = screen.getByTestId("patterns-fullscreen-body");
    expect(body).toHaveAttribute("data-loading", "true");
    expect(body).toHaveAttribute("data-applied-asof", "");
    expect(screen.getByTestId("patterns-fullscreen-asof-banner")).toHaveTextContent(
      "Loading as-of 20 Sep, 15:30",
    );
    expect(screen.getByTestId("patterns-fullscreen-asof-banner")).not.toHaveTextContent(
      "Viewing as of",
    );

    replay.resolve(chartPayload());
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-asof-banner")).toHaveTextContent(
        "Viewing as of 20 Sep, 15:30",
      ),
    );
    expect(screen.getByTestId("patterns-fullscreen-body")).toHaveAttribute(
      "data-applied-asof",
      "2026-09-20T15:30",
    );
    expect(screen.getByTestId("patterns-fullscreen-body")).toHaveAttribute("data-loading", "false");
  });

  it("shows a SCAN badge when the selected stored hit carries source=scan", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload({ hits: [STORED_HIT] }));
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId("chart-pattern-source")).toHaveTextContent("SCAN"),
    );
  });

  it("shows a LIVE badge when the fallback hit carries source=live", async () => {
    vi.mocked(fetchSymbolChart)
      .mockResolvedValueOnce(chartPayload({ hits: [] }))
      .mockResolvedValueOnce(chartPayload({ hits: [LIVE_HIT] }));
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId("chart-pattern-source")).toHaveTextContent("LIVE"),
    );
  });

  it("omits the source badge when no hit carries a source", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-panel")).toBeInTheDocument());
    expect(screen.queryByTestId("chart-pattern-source")).toBeNull();
  });

  it("shows the empty state when no timeframe has patterns, keeping the chart mounted", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload({ hits: [] }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("chart-no-patterns")).toBeInTheDocument());
    expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-fullscreen-panel")).toBeNull();
    expect(screen.queryByTestId("chart-no-candles")).toBeNull();
    // The quick-switch is a visible outlined button, never a bare text label.
    const quickSwitch = screen.getByTestId("chart-empty-timeframe-1W");
    expect(quickSwitch.tagName).toBe("BUTTON");
    expect(quickSwitch).toHaveClass("border");
    expect(quickSwitch).not.toHaveClass("border-transparent");
  });

  it("offers an alternative timeframe from the empty state", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload({ hits: [] }));
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId("chart-empty-timeframe-1W")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("chart-empty-timeframe-1W"));

    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1W", expect.any(Object)),
    );
  });

  it("shows a complete no-candle empty-state card when the timeframe has no candles", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({ candles: [], hits: [] }),
    );
    renderPage();
    await waitFor(() => expect(screen.getByTestId("chart-no-candles")).toBeInTheDocument());
    expect(screen.getByTestId("chart-empty")).toBeInTheDocument();
    expect(screen.getByTestId("chart-no-candles-title")).toHaveTextContent(
      "No 1D candles for this session",
    );
    expect(screen.getByTestId("chart-no-candles-reason")).toHaveTextContent(
      "No 1D bars were returned for TEST in this session",
    );
    expect(screen.queryByTestId("patterns-fullscreen-body")).toBeNull();
    expect(screen.queryByTestId("chart-no-patterns")).toBeNull();
  });

  it("uses the active timeframe and the endpoint note in the zero-candle panel", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({ candles: [], hits: [], note: "No session data for 15m" } as ChartPayload),
    );
    renderPage("/chart/TEST?tf=15m");
    await waitFor(() => expect(screen.getByTestId("chart-no-candles")).toBeInTheDocument());
    expect(screen.getByTestId("chart-no-candles-title")).toHaveTextContent(
      "No 15m candles for this session",
    );
    expect(screen.getByTestId("chart-no-candles-reason")).toHaveTextContent(
      "No session data for 15m",
    );
  });

  it("offers 1D/1W/1H quick switches from a zero-candle timeframe", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({ candles: [], hits: [] }),
    );
    renderPage("/chart/TEST?tf=15m");
    await waitFor(() => expect(screen.getByTestId("chart-no-candles")).toBeInTheDocument());

    const labels = ["1D", "1W", "1H"];
    for (const id of ["1D", "1W", "1h"]) {
      const button = screen.getByTestId(`chart-empty-timeframe-${id}`);
      expect(button).toHaveTextContent(labels[["1D", "1W", "1h"].indexOf(id)]);
      expect(button).toBeEnabled();
    }

    fireEvent.click(screen.getByTestId("chart-empty-timeframe-1W"));
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1W", expect.any(Object)),
    );
  });

  it("switches to 1D and 1H from the zero-candle empty state", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({ candles: [], hits: [] }),
    );
    const { history } = renderPage("/chart/TEST?tf=15m");
    await waitFor(() => expect(screen.getByTestId("chart-no-candles")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("chart-empty-timeframe-1D"));
    await waitFor(() => expect(history.get()).toContain("tf=1D"));
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1D", expect.any(Object)),
    );

    await waitFor(() => expect(screen.getByTestId("chart-no-candles")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("chart-empty-timeframe-1h"));
    await waitFor(() => expect(history.get()).toContain("tf=1h"));
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1h", expect.any(Object)),
    );
  });

  it("retries the active timeframe from the zero-candle empty state", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({ candles: [], hits: [] }),
    );
    renderPage("/chart/TEST?tf=15m");
    await waitFor(() => expect(screen.getByTestId("chart-no-candles")).toBeInTheDocument());
    vi.mocked(fetchSymbolChart).mockClear();

    fireEvent.click(screen.getByTestId("chart-retry-btn"));

    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "15m", expect.any(Object)),
    );
  });

  it("shows the error state and retries the fetch", async () => {
    vi.mocked(fetchSymbolChart).mockRejectedValueOnce(new Error("Network down"));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("chart-error")).toBeInTheDocument());
    expect(screen.getByText("Network down")).toBeInTheDocument();

    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload());
    fireEvent.click(screen.getByTestId("chart-retry-btn"));

    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());
  });

  it("shows the missing-symbol state on /chart", () => {
    renderPage("/chart");
    expect(screen.getByTestId("chart-view-error")).toBeInTheDocument();
    expect(screen.getByText("Back to Screener")).toBeInTheDocument();
  });

  it("keeps the back button in the page header", () => {
    renderPage();
    expect(screen.getByTestId("chart-back-btn")).toBeInTheDocument();
  });

  it("falls back to 1D when the URL timeframe is unknown", async () => {
    renderPage("/chart/TEST?tf=nope");
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1D", expect.any(Object)),
    );
  });

  // Regression: the ladder used to start as [1D], so a valid deep link was
  // rewritten before `/timeframes` resolved and fetched the wrong frame.
  it("keeps a deep-linked intraday timeframe while /timeframes is in flight", async () => {
    vi.mocked(fetchTimeframes).mockImplementation(() => new Promise(() => {}));
    const { history } = renderPage("/chart/TEST?tf=15m");

    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "15m", STORED_OPTIONS),
    );
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
    expect(fetchSymbolChart).not.toHaveBeenCalledWith("TEST", "1D", expect.any(Object));
    expect(history.get()).toContain("tf=15m");
    expect(history.get()).not.toContain("tf=1D");
  });

  // An admin-registered frame is not in the local ladder; while the catalog is
  // loading it must be trusted rather than rewritten to 1D.
  it("keeps a deep-linked catalog-only timeframe while /timeframes is in flight", async () => {
    vi.mocked(fetchTimeframes).mockImplementation(() => new Promise(() => {}));
    const { history } = renderPage("/chart/TEST?tf=3m");

    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "3m", STORED_OPTIONS),
    );
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
    expect(fetchSymbolChart).not.toHaveBeenCalledWith("TEST", "1D", expect.any(Object));
    expect(history.get()).toContain("tf=3m");
    expect(history.get()).not.toContain("tf=1D");
  });

  it("keeps a deep-linked catalog-only timeframe once the catalog includes it", async () => {
    vi.mocked(fetchTimeframes).mockResolvedValue([
      ...TIMEFRAMES,
      { id: "3m", label: "3m" } as TFSpec,
    ]);
    const { history } = renderPage("/chart/TEST?tf=3m");

    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "3m", STORED_OPTIONS),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("chart-timeframe-select").querySelector('option[value="3m"]'),
      ).toBeInTheDocument(),
    );
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
    expect(fetchSymbolChart).not.toHaveBeenCalledWith("TEST", "1D", expect.any(Object));
    expect(history.get()).toContain("tf=3m");
    expect(history.get()).not.toContain("tf=1D");
  });

  it("rewrites a catalog-only timeframe once the catalog resolves without it", async () => {
    vi.mocked(fetchTimeframes).mockResolvedValue(TIMEFRAMES);
    const { history } = renderPage("/chart/TEST?tf=3m");

    await waitFor(() => expect(history.get()).toContain("tf=1D"));
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1D", STORED_OPTIONS),
    );
    expect(history.get()).not.toContain("tf=3m");
  });

  it("keeps the requested timeframe when the catalog request fails", async () => {
    vi.mocked(fetchTimeframes).mockRejectedValue(new Error("catalog offline"));
    const { history } = renderPage("/chart/TEST?tf=3m");

    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "3m", STORED_OPTIONS),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
    expect(fetchSymbolChart).not.toHaveBeenCalledWith("TEST", "1D", expect.any(Object));
    expect(history.get()).toContain("tf=3m");
    expect(history.get()).not.toContain("tf=1D");
  });

  it("applies indicators/sr_zones and forwards timeframe + payload fields to the body", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({
        indicators: INDICATORS,
        sr_zones: SR_ZONES,
      }),
    );
    renderPage();

    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());
    const body = screen.getByTestId("patterns-fullscreen-body");
    expect(body).toHaveAttribute("data-timeframe", "1D");
    expect(body).toHaveAttribute("data-indicators", "ready");
    expect(body).toHaveAttribute("data-indicator-timeframe", "1D");
    expect(body).toHaveAttribute("data-sr-zones", "1");
  });
});

describe("ChartView freshness contract", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(fetchTimeframes).mockResolvedValue(TIMEFRAMES);
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload());
  });

  it("shows STALE and UPDATING badges for a stale frame while the market is open", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({
        stale: true,
        market_open: true,
        refreshing: true,
        data_source: "cache",
        cache_through: "2026-09-26T10:00:00+05:30",
      }),
    );
    renderPage();

    await waitFor(() =>
      expect(screen.getByTestId("chart-freshness-stale")).toHaveTextContent("STALE"),
    );
    expect(screen.getByTestId("chart-freshness-updating")).toHaveTextContent("UPDATING");
    expect(screen.queryByTestId("chart-freshness-appended")).toBeNull();
  });

  it("shows the appended-bar count and suppresses the UPDATED variant", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({
        data_source: "cache+tail",
        appended: 3,
        updated: 2,
        cache_through: "2026-09-26T10:00:00+05:30",
        latest_bar: "2026-09-26T11:00:00+05:30",
      }),
    );
    renderPage();

    await waitFor(() =>
      expect(screen.getByTestId("chart-freshness-appended")).toHaveTextContent("+3 BARS"),
    );
    expect(screen.queryByTestId("chart-freshness-updated")).toBeNull();
  });

  it("shows UPDATED when the cache was rewritten without appending bars", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({ data_source: "provider", updated: 2, appended: 0 }),
    );
    renderPage();

    await waitFor(() =>
      expect(screen.getByTestId("chart-freshness-updated")).toHaveTextContent("UPDATED"),
    );
    expect(screen.queryByTestId("chart-freshness-appended")).toBeNull();
  });

  it("stores every freshness field from the payload", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({
        data_source: "cache+tail",
        cache_through: "2026-09-26T10:00:00+05:30",
        latest_bar: "2026-09-26T11:00:00+05:30",
        appended: 2,
        updated: 2,
        market_open: true,
        stale: false,
        cache_age_sec: 42,
        refreshing: true,
      }),
    );
    renderPage();
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());

    const view = screen.getByTestId("chart-view");
    expect(view).toHaveAttribute("data-data-source", "cache+tail");
    expect(view).toHaveAttribute("data-cache-through", "2026-09-26T10:00:00+05:30");
    expect(view).toHaveAttribute("data-latest-bar", "2026-09-26T11:00:00+05:30");
    expect(view).toHaveAttribute("data-market-open", "1");
    expect(view).toHaveAttribute("data-appended", "2");
    expect(view).toHaveAttribute("data-updated", "2");
    expect(view).toHaveAttribute("data-refreshing", "1");
    expect(screen.getByTestId("chart-freshness-appended")).toHaveTextContent("+2 BARS");
  });

  it("keeps a payload note with candles and never opens the error panel", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({
        note: "Tail refresh failed; showing cached bars.",
        error: "fetch_timeout",
      }),
    );
    renderPage();

    await waitFor(() =>
      expect(screen.getByTestId("chart-warning-text")).toHaveTextContent(
        "Tail refresh failed; showing cached bars.",
      ),
    );
    expect(screen.queryByTestId("chart-error")).toBeNull();
    expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument();
  });

  it("a successful cache+tail note is not rendered as a warning banner", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({
        data_source: "cache+tail",
        note: "served cached frame through 2026-11-27 + live tail (+3 bars, 1 updated)",
        appended: 3,
        updated: 1,
      }),
    );
    renderPage();

    await waitFor(() =>
      expect(screen.getByTestId("chart-freshness-appended")).toHaveTextContent("+3 BARS"),
    );
    expect(screen.queryByTestId("chart-warning")).toBeNull();
    expect(screen.queryByTestId("chart-warning-text")).toBeNull();
  });

  it("a failure note still warns when the backend omits an error code", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({ note: "Tail refresh failed; showing cached bars." }),
    );
    renderPage();

    await waitFor(() =>
      expect(screen.getByTestId("chart-warning-text")).toHaveTextContent(
        "Tail refresh failed; showing cached bars.",
      ),
    );
  });

  it("humanizes freshness tooltips in IST and as a duration, not raw UTC/seconds", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({
        stale: true,
        market_open: false,
        data_source: "cache",
        cache_through: "2026-11-27T04:00:00Z",
        latest_bar: "2026-11-27T04:15:00Z",
        cache_age_sec: 40944,
      }),
    );
    renderPage("/chart/TEST?tf=15m");

    await waitFor(() =>
      expect(screen.getByTestId("chart-freshness-stale")).toBeInTheDocument(),
    );
    const title = screen.getByTestId("chart-freshness-stale").getAttribute("title") ?? "";
    expect(title).toContain("IST");
    expect(title).toContain("09:45");
    expect(title).toContain("11 h ago");
    expect(title).not.toContain("40944");
    expect(title).not.toContain("04:15");
  });

  it("keeps stored candles when the live-detection fallback fails", async () => {
    vi.mocked(fetchSymbolChart)
      .mockResolvedValueOnce(chartPayload({ hits: [] }))
      .mockRejectedValueOnce(new Error("detect down"));
    renderPage();

    await waitFor(() =>
      expect(screen.getByTestId("chart-warning-text")).toHaveTextContent("detect down"),
    );
    expect(screen.queryByTestId("chart-error")).toBeNull();
    expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-fullscreen-body")).toHaveAttribute("data-hits", "0");
  });

  it("paints phase-1 candles before phase-2 resolves, and keeps them when phase-2 fails", async () => {
    const phase2 = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart)
      .mockResolvedValueOnce(
        chartPayload({ hits: [], indicators: INDICATORS, sr_zones: SR_ZONES }),
      )
      .mockImplementationOnce(() => phase2.promise);
    renderPage();

    // Phase 1 lands painted while detection is still in flight: no loader,
    // candles + indicators on screen, hits still empty.
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());
    expect(screen.queryByTestId("chart-loading")).toBeNull();
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-candle-timeframe", "1D");
    expect(screen.getByTestId("patterns-fullscreen-body")).toHaveAttribute("data-hits", "0");
    expect(screen.getByTestId("patterns-fullscreen-body")).toHaveAttribute("data-indicators", "ready");
    expect(screen.getByTestId("patterns-fullscreen-body")).toHaveAttribute("data-sr-zones", "1");

    phase2.reject(new Error("detect down"));
    await waitFor(() =>
      expect(screen.getByTestId("chart-warning-text")).toHaveTextContent("detect down"),
    );
    expect(screen.queryByTestId("chart-error")).toBeNull();
    expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument();
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-candle-timeframe", "1D");
  });

  it("seeds instantly from the dock chart cache, then revalidates", async () => {
    const { prefetchSymbolChart, __resetFullscreenChartCacheForTests } = await import(
      "@/pages/patterns/patternsFullscreen"
    );
    __resetFullscreenChartCacheForTests();
    const seededHit = { ...HIT, id: 99, pattern_name: "Seeded Wedge" };
    vi.mocked(fetchSymbolChart).mockImplementation(async (_symbol, _tf, opts) =>
      chartPayload({
        hits:
          typeof opts === "object" && (opts as { detectPatterns?: boolean })?.detectPatterns
            ? [seededHit]
            : [],
        stale: true,
        data_source: "cache",
        cache_through: "2026-09-26T10:00:00+05:30",
      }),
    );
    await prefetchSymbolChart("TEST", { timeframe: "1D" });

    const revalidation = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart).mockImplementation(() => revalidation.promise);

    renderPage();
    // Seeded frame paints (with its stale badge facts) before the fetch lands.
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent(
        "Seeded Wedge",
      ),
    );
    expect(screen.queryByTestId("chart-loading")).toBeNull();
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-data-source", "cache");
    expect(screen.getByTestId("chart-view")).toHaveAttribute(
      "data-cache-through",
      "2026-09-26T10:00:00+05:30",
    );
    expect(fetchSymbolChart).toHaveBeenCalled();

    revalidation.resolve(chartPayload({ hits: [HIT] }));
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent(
        "Falling Wedge",
      ),
    );
    __resetFullscreenChartCacheForTests();
  });

  it("never mounts the skeleton when a frame is already seeded", async () => {
    const { prefetchSymbolChart, __resetFullscreenChartCacheForTests } = await import(
      "@/pages/patterns/patternsFullscreen"
    );
    __resetFullscreenChartCacheForTests();
    await prefetchSymbolChart("TEST", { timeframe: "1D", detectPatterns: false });
    // Revalidation never lands inside this test: only the seed can paint.
    vi.mocked(fetchSymbolChart).mockImplementation(() => new Promise(() => {}));

    // The loader is written and removed inside the same task, so polling the
    // DOM after render would miss it; record every node the page ever adds.
    // A pre-attached container is rendered into directly, so the first pass is
    // observable (a freshly created container is mounted after that pass).
    const container = document.createElement("div");
    document.body.appendChild(container);
    const flashed: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        record.addedNodes.forEach((node) => {
          if (!(node instanceof HTMLElement)) return;
          if (
            node.matches('[data-testid="chart-loading"]') ||
            node.querySelector('[data-testid="chart-loading"]')
          ) {
            flashed.push("chart-loading");
          }
        });
      }
    });
    observer.observe(container, { childList: true, subtree: true });

    renderPage("/chart/TEST", container);
    await Promise.resolve();
    observer.disconnect();

    expect(flashed).toEqual([]);
    expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument();
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-candle-timeframe", "1D");
    container.remove();
    __resetFullscreenChartCacheForTests();
  });

  it("a failed timeframe switch clears the old candles instead of showing them under the new frame", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-candle-timeframe", "1D");

    vi.mocked(fetchSymbolChart).mockRejectedValueOnce(new Error("1W unavailable"));
    fireEvent.change(screen.getByTestId("chart-timeframe-select"), { target: { value: "1W" } });

    await waitFor(() => expect(screen.getByTestId("chart-error")).toBeInTheDocument());
    expect(screen.getByText("1W unavailable")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-fullscreen-body")).toBeNull();
    expect(screen.queryByTestId("chart-freshness-stale")).toBeNull();
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-candle-timeframe", "");

    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload({ timeframe: "1W" }));
    fireEvent.click(screen.getByTestId("chart-retry-btn"));
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-candle-timeframe", "1W");
  });

  it("retry after a transport failure requests refresh=1 instead of the cache", async () => {
    vi.mocked(fetchSymbolChart).mockRejectedValueOnce(new Error("Network down"));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("chart-error")).toBeInTheDocument());

    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload());
    fireEvent.click(screen.getByTestId("chart-retry-btn"));

    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenLastCalledWith("TEST", "1D", {
        detectPatterns: false,
        refresh: true,
      }),
    );
  });

  it("retry from the zero-candle state requests refresh=1", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload({ candles: [], hits: [] }));
    renderPage("/chart/TEST?tf=15m");
    await waitFor(() => expect(screen.getByTestId("chart-no-candles")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("chart-retry-btn"));

    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenLastCalledWith("TEST", "15m", {
        detectPatterns: false,
        refresh: true,
      }),
    );
  });

  it("a late response from the previous timeframe cannot overwrite the new chart", async () => {
    const daily = deferred<ChartPayload>();
    const weekly = deferred<ChartPayload>();
    vi.mocked(fetchSymbolChart)
      .mockImplementationOnce(() => daily.promise)
      .mockImplementationOnce(() => weekly.promise);
    renderPage();

    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1D", STORED_OPTIONS),
    );
    fireEvent.change(screen.getByTestId("chart-timeframe-select"), { target: { value: "1W" } });
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", "1W", STORED_OPTIONS),
    );

    weekly.resolve(
      chartPayload({
        timeframe: "1W",
        hits: [{ ...HIT, id: 21, timeframe: "1W", pattern_name: "Weekly Winning" }],
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent(
        "Weekly Winning",
      ),
    );

    daily.resolve(
      chartPayload({
        timeframe: "1D",
        hits: [{ ...HIT, id: 22, pattern_name: "Daily Late" }],
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent(
      "Weekly Winning",
    );
    expect(screen.getByTestId("patterns-fullscreen-body")).toHaveAttribute("data-timeframe", "1W");
  });
});

describe("ChartView stale polling", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Pin the exchange clock closed: this block is about the payload-driven
    // polls, and the slow revalidation now also follows the clock (a test that
    // needs an open clock sets its own time).
    vi.setSystemTime(new Date("2026-12-22T12:00:00Z")); // 17:30 IST
    vi.resetAllMocks();
    vi.mocked(fetchTimeframes).mockResolvedValue(TIMEFRAMES);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("polls a stale open-market frame and stops on unmount", async () => {
    vi.mocked(fetchSymbolChart).mockImplementation(async () =>
      chartPayload({
        stale: true,
        market_open: true,
        refreshing: true,
        data_source: "cache",
      }),
    );
    const { unmount } = renderPage();

    await vi.advanceTimersByTimeAsync(1);
    expect(screen.getByTestId("chart-freshness-stale")).toBeInTheDocument();
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);

    unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
  });

  it("a failed poll keeps the session open and retries on the next 20s tick", async () => {
    const staleFrame = () =>
      chartPayload({
        stale: true,
        market_open: true,
        refreshing: true,
        data_source: "cache",
      });
    vi.mocked(fetchSymbolChart)
      .mockResolvedValueOnce(staleFrame())
      .mockRejectedValueOnce(new Error("poll failed"))
      .mockResolvedValue(staleFrame());
    renderPage();

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-market-open", "1");

    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("chart-warning-text")).toHaveTextContent("poll failed");
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-candle-timeframe", "1D");
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-market-open", "1");
    expect(screen.queryByTestId("chart-error")).toBeNull();

    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(3);
  });

  it("does not run the stale poll on a current frame or a closed market", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({ stale: false, market_open: true, data_source: "cache+tail" }),
    );
    const current = renderPage();

    // Just short of the slow live revalidation; the 20s stale poll never runs.
    await vi.advanceTimersByTimeAsync(59_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
    current.unmount();

    vi.mocked(fetchSymbolChart).mockClear();
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({ stale: true, market_open: false, data_source: "cache" }),
    );
    const closed = renderPage();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1); // first load only
    closed.unmount();
  });

  it("revalidates the full chart every 60s while the market is open, detection off", async () => {
    vi.mocked(fetchSymbolChart)
      .mockResolvedValueOnce(
        chartPayload({ stale: false, market_open: true, data_source: "cache+tail" }),
      )
      .mockResolvedValueOnce(
        chartPayload({
          stale: false,
          market_open: true,
          data_source: "cache+tail",
          candles: [{ t: "2026-09-26T00:00:00+05:30", o: 110, h: 121, l: 109, c: 120, v: 900 }],
          hits: [],
          overlays: [],
        }),
      );
    renderPage();

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("patterns-fullscreen-body")).toHaveAttribute(
      "data-last-close",
      "112",
    );

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
    expect(fetchSymbolChart).toHaveBeenLastCalledWith("TEST", "1D", {
      detectPatterns: false,
      refresh: true,
    });
    await vi.advanceTimersByTimeAsync(1);
    // Fresh candles land, and the painted pattern survives a detection-off frame.
    expect(screen.getByTestId("patterns-fullscreen-body")).toHaveAttribute(
      "data-last-close",
      "120",
    );
    expect(screen.getByTestId("patterns-fullscreen-panel")).toBeInTheDocument();
  });

  it("keeps the 60s revalidation for a BSE chart, which has no tick feed", async () => {
    liveBox.setNoLiveFeed?.(true);
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({
        symbol: "SENSEX",
        stale: false,
        market_open: true,
        data_source: "cache+tail",
      }),
    );
    renderPage("/chart/SENSEX");

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("chart-no-live-feed")).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
    expect(fetchSymbolChart).toHaveBeenLastCalledWith("SENSEX", "1D", {
      detectPatterns: false,
      refresh: true,
    });
  });
});

describe("ChartView session gate (exchange clock)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    liveBox.options = null;
    vi.mocked(fetchTimeframes).mockResolvedValue(TIMEFRAMES);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The session accessor ChartView hands the live-candle hook. */
  const gate = () => liveBox.options?.marketOpen as (() => boolean) | undefined;

  it("opens the live gate and revalidates when the payload says closed but the clock says open", async () => {
    vi.setSystemTime(new Date("2026-12-22T05:40:30Z")); // 11:10 IST, session open
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload({ market_open: false }));
    renderPage();
    await vi.advanceTimersByTimeAsync(1);

    // A payload fetched before 09:15 says closed; the clock reopens the gate.
    expect(gate()?.()).toBe(true);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);

    // ...and the slow revalidation runs so the payload flag can catch up.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
    expect(fetchSymbolChart).toHaveBeenLastCalledWith("TEST", "1D", {
      detectPatterns: false,
      refresh: true,
    });
  });

  it("closes the live gate when the clock says closed even though the payload says open", async () => {
    vi.setSystemTime(new Date("2026-12-22T12:00:00Z")); // 17:30 IST, after the close
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload({ market_open: true }));
    renderPage();
    await vi.advanceTimersByTimeAsync(1);

    expect(gate()?.()).toBe(false);
    // The stale "open" payload is still revalidated so its flag can catch up.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
  });

  it("re-gates on the refreshed payload flag after a revalidation (no deadlock)", async () => {
    vi.setSystemTime(new Date("2026-12-22T05:40:30Z")); // 11:10 IST, session open
    vi.mocked(fetchSymbolChart)
      .mockResolvedValueOnce(chartPayload({ market_open: false }))
      .mockResolvedValue(chartPayload({ market_open: true, stale: true, data_source: "cache" }));
    renderPage();
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-market-open", "0");

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-market-open", "1");

    // The stale poll is gated on the payload flag; the refresh wakes it.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(3);
  });

  it("pauses the slow revalidation while the tab is hidden", async () => {
    vi.setSystemTime(new Date("2026-12-22T05:40:30Z")); // 11:10 IST, session open
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload({ market_open: false }));
    renderPage();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);

    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
    hidden.mockRestore();
  });
});

/** Simple deferred for the request-token race test. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * US payload carries live-detected hits/overlays plus US metadata; the view
 * must apply all of them (single live-detection read, no stored lookup). Cast
 * because those fields are not on the shared (India-first) transport type.
 */
function usChartPayload(): ChartPayload {
  return {
    ...chartPayload({
      symbol: "AAPL",
      hits: [{ ...HIT, source: "live" } as PatternHitDTO],
      overlays: [
        {
          pattern_id: "falling_wedge",
          pattern_name: "Falling Wedge",
          direction: "bullish",
          trendlines: [[{ t: "2026-11-01", price: 100 }, { t: "2026-11-17", price: 110 }]],
        },
      ],
    }),
    market: "usa",
    feed: "yahoo",
    delay_label: "~1 min (forming)",
    session_date: "2026-11-17",
  } as ChartPayload;
}

describe("ChartView (US market)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(fetchTimeframes).mockResolvedValue(TIMEFRAMES);
    vi.mocked(fetchSymbolChart).mockResolvedValue(usChartPayload());
  });

  it("makes exactly one live-detection fetch with market=usa", async () => {
    renderPage("/chart/AAPL?market=usa");
    await waitFor(() => expect(fetchSymbolChart).toHaveBeenCalledTimes(1));
    expect(fetchSymbolChart).toHaveBeenCalledWith("AAPL", "1D", {
      detectPatterns: true,
      market: "usa",
    });
  });

  it("links the header title to a bare-ticker TradingView URL for US charts", async () => {
    renderPage("/chart/AAPL?market=usa");
    const title = screen.getByTestId("chart-title");
    expect(title).toHaveTextContent("AAPL");
    expect(title).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=AAPL",
    );
  });

  it("propagates feed, delay and session date into the chart state", async () => {
    renderPage("/chart/AAPL?market=usa");
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());

    const view = screen.getByTestId("chart-view");
    expect(view).toHaveAttribute("data-market", "usa");
    expect(view).toHaveAttribute("data-feed", "yahoo");
    expect(view).toHaveAttribute("data-delay-label", "~1 min (forming)");
    expect(view).toHaveAttribute("data-session-date", "2026-11-17");
    expect(screen.getByTestId("chart-us-feed")).toHaveTextContent("yahoo · ~1 min (forming)");
    expect(screen.getByTestId("chart-us-session")).toHaveTextContent("2026-11-17");
  });

  it("forwards a nonzero vendor latency as an honest delayed chip, never live", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue({
      ...chartPayload({ symbol: "AAPL" }),
      market: "usa",
      source: "upstox",
      latency_seconds: 20,
      feed: "upstox",
      delay_label: "Upstox · 20s delayed",
    } as ChartPayload);
    renderPage("/chart/AAPL?market=usa");
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());

    const body = screen.getByTestId("patterns-fullscreen-body");
    // 20s must not be promoted to the structured "live" chip (body threshold
    // bug), so the honest name + delay label is forwarded instead.
    expect(body).toHaveAttribute("data-source", "");
    expect(body).toHaveAttribute("data-latency", "");
    expect(body).toHaveAttribute("data-feed-label", "Upstox");
    expect(body).toHaveAttribute("data-delay-label", "20s delayed");
    const feed = screen.getByTestId("chart-us-feed");
    expect(feed).toHaveTextContent("Upstox · 20s delayed");
    expect(feed).not.toHaveTextContent("live");
  });

  it("keeps the structured source chip for a genuinely real-time (0s) feed", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue({
      ...chartPayload({ symbol: "AAPL" }),
      market: "usa",
      source: "upstox",
      latency_seconds: 0,
      feed: "upstox",
      delay_label: "Upstox · live",
    } as ChartPayload);
    renderPage("/chart/AAPL?market=usa");
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());

    const body = screen.getByTestId("patterns-fullscreen-body");
    expect(body).toHaveAttribute("data-source", "upstox");
    expect(body).toHaveAttribute("data-latency", "0");
    expect(body).toHaveAttribute("data-feed-label", "");
    expect(body).toHaveAttribute("data-delay-label", "");
    expect(screen.getByTestId("chart-us-feed")).toHaveTextContent("Upstox · live");
  });

  it("renders no source chip when the payload carries no feed metadata", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue({
      ...chartPayload({ symbol: "AAPL" }),
      market: "usa",
    } as ChartPayload);
    renderPage("/chart/AAPL?market=usa");
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());

    const body = screen.getByTestId("patterns-fullscreen-body");
    expect(body).toHaveAttribute("data-source", "");
    expect(body).toHaveAttribute("data-latency", "");
    expect(body).toHaveAttribute("data-feed-label", "");
    expect(body).toHaveAttribute("data-delay-label", "");
    expect(screen.queryByTestId("chart-us-feed")).toBeNull();
  });

  it("never shows the SCAN/LIVE badge or the no-patterns panel for US", async () => {
    renderPage("/chart/AAPL?market=usa");
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());
    expect(screen.queryByTestId("chart-pattern-source")).toBeNull();
    expect(screen.queryByTestId("chart-no-patterns")).toBeNull();
  });

  it("applies live hits and overlays on the US path", async () => {
    renderPage("/chart/AAPL?market=usa");
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());
    const body = screen.getByTestId("patterns-fullscreen-body");
    expect(body).toHaveAttribute("data-hits", "1");
    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent(
      "Falling Wedge",
    );
  });

  it("regression: a LIVE-sourced US hit is rendered, never dropped", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(usChartPayload());
    renderPage("/chart/AAPL?market=usa");

    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-body")).toHaveAttribute("data-hits", "1"),
    );
    const body = screen.getByTestId("patterns-fullscreen-body");
    expect(body).toHaveAttribute("data-hit-source", "live");
    expect(body).toHaveAttribute("data-overlays", "1");
    expect(screen.getByTestId("patterns-fullscreen-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("chart-no-patterns")).toBeNull();
    expect(screen.queryByTestId("chart-pattern-source")).toBeNull();
  });

  it("offers only US-supported timeframes in the toolbar", async () => {
    renderPage("/chart/AAPL?market=usa");
    await waitFor(() => expect(screen.getByTestId("chart-timeframe-select")).toBeInTheDocument());
    const values = Array.from(
      screen.getByTestId("chart-timeframe-select").querySelectorAll("option"),
    ).map((option) => option.value);
    expect(values).toContain("1D");
    expect(values).not.toContain("1W");
  });

  it("retains market=usa when the timeframe changes", async () => {
    const { history } = renderPage("/chart/AAPL?market=usa");
    await waitFor(() => expect(screen.getByTestId("chart-timeframe-select")).toBeInTheDocument());

    fireEvent.change(screen.getByTestId("chart-timeframe-select"), { target: { value: "15m" } });

    await waitFor(() => expect(history.get()).toContain("tf=15m"));
    expect(history.get()).toContain("market=usa");
    expect(fetchSymbolChart).toHaveBeenCalledWith("AAPL", "15m", {
      detectPatterns: true,
      market: "usa",
    });
  });

  it("retains market=usa when an unknown timeframe falls back to 1D", async () => {
    const { history } = renderPage("/chart/AAPL?market=usa&tf=nope");
    await waitFor(() => expect(history.get()).toContain("tf=1D"));
    expect(history.get()).toContain("market=usa");
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("AAPL", "1D", {
        detectPatterns: true,
        market: "usa",
      }),
    );
  });

  // Regression: the async /timeframes ladder starts as [1D]. A valid US deep
  // link must not be validated against that placeholder — doing so rewrote
  // tf=5m to tf=1D and fired a second, wrong request before options arrived.
  it("keeps a deep-linked valid US timeframe: exactly one 5m request, URL unchanged", async () => {
    const { history } = renderPage("/chart/AAPL?market=usa&tf=5m");
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith("AAPL", "5m", {
        detectPatterns: true,
        market: "usa",
      }),
    );
    expect(fetchSymbolChart).toHaveBeenCalledTimes(1);
    expect(fetchSymbolChart).not.toHaveBeenCalledWith("AAPL", "1D", expect.any(Object));
    expect(history.get()).toContain("tf=5m");
    expect(history.get()).not.toContain("tf=1D");
    expect(history.get()).toContain("market=usa");
  });

  it("hides the as-of/replay control and banner for US", async () => {
    renderPage("/chart/AAPL?market=usa");
    await waitFor(() => expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument());
    expect(screen.queryByTestId("test-asof-input")).toBeNull();
    expect(screen.queryByTestId("test-from-input")).toBeNull();
    expect(screen.queryByTestId("patterns-fullscreen-asof-banner")).toBeNull();
    expect(screen.queryByTestId("patterns-fullscreen-asof-toolbar")).toBeNull();
  });

  it("ignores an as-of URL param on the US path", async () => {
    renderPage("/chart/AAPL?market=usa&asof=2026-11-01T10:00");
    await waitFor(() => expect(fetchSymbolChart).toHaveBeenCalled());
    expect(fetchSymbolChart).toHaveBeenCalledWith("AAPL", "1D", {
      detectPatterns: true,
      market: "usa",
    });
    expect(screen.queryByTestId("patterns-fullscreen-asof-banner")).toBeNull();
  });

  it("shows the active timeframe after the async US ladder loads", async () => {
    vi.mocked(fetchTimeframes).mockResolvedValue([
      { id: "15m", label: "15m" },
      { id: "1h", label: "1h" },
      { id: "1D", label: "1D" },
      { id: "1m", label: "1m" },
    ] as TFSpec[]);
    renderPage("/chart/AAPL?market=usa");
    await waitFor(() =>
      expect(
        screen.getByTestId("chart-timeframe-select").querySelectorAll("option"),
      ).toHaveLength(4),
    );

    const select = screen.getByTestId("chart-timeframe-select");
    expect(select).toHaveValue("1D");
    expect(select.querySelector("option")?.value).toBe("1D");
  });

  it("keeps the India path when ?market is absent or overridden to india", async () => {
    renderPage("/chart/AAPL?market=india");
    await waitFor(() => expect(fetchSymbolChart).toHaveBeenCalled());
    expect(fetchSymbolChart).toHaveBeenCalledWith("AAPL", "1D", STORED_OPTIONS);
    expect(screen.getByTestId("chart-view")).toHaveAttribute("data-market", "india");
    expect(screen.queryByTestId("chart-us-feed")).toBeNull();
  });
});

describe("ChartView fullscreen shortcut", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(fetchTimeframes).mockResolvedValue(TIMEFRAMES);
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload());
  });

  const modal = () => screen.queryByTestId("patterns-fullscreen-modal");

  async function renderLoadedPage() {
    const rendered = renderPage();
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-body")).toBeInTheDocument(),
    );
    return rendered;
  }

  it("F toggles the page fullscreen chart in both directions", async () => {
    await renderLoadedPage();
    expect(modal()).toBeNull();

    fireEvent.keyDown(document, { key: "f" });
    expect(modal()).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "F" });
    expect(modal()).toBeNull();
  });

  it("ignores modifiers, key repeats and typing targets", async () => {
    await renderLoadedPage();

    for (const init of [
      { key: "f", ctrlKey: true },
      { key: "f", metaKey: true },
      { key: "f", altKey: true },
      { key: "f", shiftKey: true },
      { key: "f", repeat: true },
      { key: "Escape" },
    ]) {
      fireEvent.keyDown(document, init);
      expect(modal()).toBeNull();
    }

    for (const tag of ["input", "textarea", "select"]) {
      const element = document.createElement(tag);
      document.body.appendChild(element);
      fireEvent.keyDown(element, { key: "f" });
      expect(modal()).toBeNull();
      element.remove();
    }

    const editable = document.createElement("div");
    editable.contentEditable = "true";
    document.body.appendChild(editable);
    fireEvent.keyDown(editable, { key: "f" });
    expect(modal()).toBeNull();
    editable.remove();

    // The ignored keystrokes did not consume the shortcut itself.
    fireEvent.keyDown(document, { key: "f" });
    expect(modal()).toBeInTheDocument();
  });

  it("removes the shortcut listener when the page unmounts", async () => {
    const { unmount } = await renderLoadedPage();
    unmount();
    expect(() => fireEvent.keyDown(document, { key: "f" })).not.toThrow();
  });
});

describe("ChartView day change (PDC selection)", () => {
  // Default payload closes 104 -> 112: PDC=100 gives +12%, the prev-daily
  // fallback gives ~+7.69%, so the two paths are distinguishable.
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(fetchTimeframes).mockResolvedValue(TIMEFRAMES);
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload());
  });

  const sessionLevel = (extra: Partial<LevelBookLevel> = {}): LevelBookLevel => ({
    id: "s1",
    symbol: "TEST",
    timeframe: "1D",
    as_of: "2026-12-02",
    kind: "pdc",
    source: "session",
    geometry: "horizontal",
    price: 100,
    evidence: {},
    ...extra,
  });

  const mockBook = (levels: LevelBookLevel[]) => {
    vi.mocked(fetchLevelBook).mockResolvedValue({
      schema_version: 1,
      symbol: "TEST",
      timeframe: "1D",
      as_of: "2026-12-02",
      spot: 112,
      sources: ["session"],
      levels,
    });
  };

  const liveChange = () =>
    Number.parseFloat(screen.getByTestId("patterns-fullscreen-body").getAttribute("data-live-change") ?? "");

  it("selects the session level via its top-level role PDC", async () => {
    mockBook([
      sessionLevel({ id: "pdh", kind: "resistance", price: 105, role: "PDH" }),
      sessionLevel({ role: "PDC" }),
    ]);
    renderPage();
    await waitFor(() => expect(liveChange()).toBeCloseTo(12, 6));
  });

  it("falls back to evidence.role PDC for old payloads without top-level role", async () => {
    mockBook([sessionLevel({ evidence: { role: "PDC" } })]);
    renderPage();
    await waitFor(() => expect(liveChange()).toBeCloseTo(12, 6));
  });

  it("without a PDC session level keeps the prev-daily-close fallback unchanged", async () => {
    mockBook([
      sessionLevel({ id: "pdh", kind: "resistance", price: 105, role: "PDH" }),
      sessionLevel({ id: "pdl", kind: "support", price: 95, role: "PDL" }),
    ]);
    renderPage();
    // Book loaded (chip proves it), yet day change still uses prev daily close.
    await screen.findByTestId("chart-levels-freshness");
    await waitFor(() => expect(liveChange()).toBeCloseTo(((112 - 104) / 104) * 100, 6));
  });
});

describe("levelBookFreshness", () => {
  it("labels a session key without timezone math", () => {
    expect(levelBookFreshness("2026-12-02", "2026-12-03")).toEqual({
      key: "2026-12-02",
      label: "02 Dec",
      today: "2026-12-03",
      stale: true,
    });
  });

  it("is fresh on the current IST session", () => {
    expect(levelBookFreshness("2026-12-03T00:00:00+05:30", "2026-12-03")?.stale).toBe(false);
  });

  it("rejects a missing or malformed as_of", () => {
    expect(levelBookFreshness(null, "2026-12-03")).toBeNull();
    expect(levelBookFreshness("not-a-date", "2026-12-03")).toBeNull();
  });
});

describe("ChartView live bar clock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 11:10:30 IST - the forming bar is 11:10.
    vi.setSystemTime(new Date("2026-12-22T05:40:30Z"));
    vi.resetAllMocks();
    vi.mocked(fetchTimeframes).mockResolvedValue([
      ...TIMEFRAMES,
      { id: "1m", label: "1m" } as TFSpec,
    ]);
    vi.mocked(fetchSymbolChart).mockResolvedValue(
      chartPayload({
        market_open: true,
        hits: [],
        overlays: [],
        candles: [
          { t: "2026-12-22T05:40:00+00:00", o: 100, h: 101, l: 99, c: 100, v: 10 },
        ],
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Regression: the rollover used to wait for the next snapshot frame. With a
  // quiet quote stream the 1m bar stayed on the previous minute indefinitely
  // (1D looked fine because its bucket lasts the whole session).
  it("advances the 1m bar at the minute boundary without a new quote", async () => {
    renderPage("/chart/TEST?tf=1m");
    await vi.advanceTimersByTimeAsync(1);

    liveBox.setQuote?.({
      symbol: "TEST",
      ltp: 100.5,
      changePct: 0.5,
      asOf: "2026-12-22T11:10:30+05:30",
      delayLabel: "TV delayed",
    });
    await vi.advanceTimersByTimeAsync(1);

    const body = screen.getByTestId("patterns-fullscreen-body");
    const view = screen.getByTestId("chart-view");
    expect(body).toHaveAttribute("data-last-close", "100.5");
    expect(view).toHaveAttribute("data-last-bar", "2026-12-22T05:40:00+00:00");

    // Cross into 11:11 with the same quote: the wall clock alone must roll it.
    await vi.advanceTimersByTimeAsync(30_100);
    expect(view).toHaveAttribute("data-last-bar", "2026-12-22T05:41:00.000Z");
    expect(body).toHaveAttribute("data-last-close", "100.5");
    expect(body).toHaveAttribute("data-candle-count", "2");
  });
});

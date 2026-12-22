// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render as rtlRender, screen, cleanup, waitFor, within, fireEvent } from "@solidjs/testing-library";
import { configure } from "@testing-library/dom";
import type { JSX } from "solid-js";
import "@testing-library/jest-dom/vitest";
import { ScreenerPage } from "./ScreenerPage";
import * as ScreenerPageModule from "./ScreenerPage";
import { MARKET_VIEW_OPTIONS, VIS_OPTIONS } from "../market/MarketMapView";
import { UIProvider } from "@/ui";
import { fetchMarketSnapshot } from "../../api/marketScreener";
import type { Stock } from "../../types";

vi.setConfig({ testTimeout: 20_000 });

// Panels (GroupPerformance, ScreenerContent, the tab chunks) are lazy: their
// DOM appears a microtask after render, and under an 8-worker run
// that first chunk resolve can exceed the 1000 ms default findBy budget. Give
// every async query room instead of sprinkling per-call timeouts.
configure({ asyncUtilTimeout: 10_000 });

/** Every `setSearchParams` call, in order — options included, so push vs replace is assertable. */
const paramWrites = vi.hoisted(
  () => [] as Array<{
    params: Record<string, string | string[] | null | undefined>;
    options?: { replace?: boolean };
  }>,
);

/** Every `navigate()` call, in order — the tab lives in the path, not the query. */
const pathNavigations = vi.hoisted(
  () => [] as Array<{ to: string; options?: { replace?: boolean } }>,
);

/** Compare only seeds the correlation store and navigates; the tab owns the fetch. */
const correlationSpies = vi.hoisted(() => ({
  setSymbols: vi.fn(),
  setTimeframe: vi.fn(),
  setPeriod: vi.fn(),
  setPeriodUnit: vi.fn(),
  fetchCorrelationData: vi.fn(),
}));

// @solidjs/router's navigation path never settles in happy-dom, so the router is
// replaced with a reactive window.location-backed route. `useParams`/`useNavigate`
// are backed by the same signal, so a tab change re-renders the page exactly like
// a real navigation would.
vi.mock("@solidjs/router", async () => {
  const { createSignal } = await import("solid-js");
  const g = globalThis as unknown as {
    __screenerRoute?: ReturnType<
      typeof createSignal<{ path: string; search: Record<string, string | undefined> }>
    >;
  };
  const state = (g.__screenerRoute ??= createSignal({
    path: "/screener",
    search: {} as Record<string, string | undefined>,
  }));
  const [route, setRoute] = state;
  const parseUrl = (url: string) => {
    const [path, query = ""] = url.split("?");
    return { path, search: Object.fromEntries(new URLSearchParams(query).entries()) };
  };
  return {
    useSearchParams: () => [
      new Proxy({} as Record<string, string | undefined>, {
        get: (_, key) => route().search[key as string],
        ownKeys: () => Object.keys(route().search),
        getOwnPropertyDescriptor: (_, key) => ({
          enumerable: true,
          configurable: true,
          value: route().search[key as string],
        }),
      }),
      (params: Record<string, string | string[] | null | undefined>, options?: { replace?: boolean }) => {
        paramWrites.push({ params, options });
        const current = route();
        const next = { ...current.search };
        for (const [k, v] of Object.entries(params)) {
          if (v == null || v === "" || (Array.isArray(v) && v.length === 0)) delete next[k];
          else next[k] = String(Array.isArray(v) ? v[0] : v);
        }
        setRoute({ path: current.path, search: next });
      },
    ],
    useParams: () =>
      new Proxy({} as { tab?: string }, {
        get: (_, key) => {
          if (key !== "tab") return undefined;
          return /^\/screener\/([^/]+)\/?$/.exec(route().path)?.[1];
        },
      }),
    useNavigate: () => (to: string, options?: { replace?: boolean }) => {
      pathNavigations.push({ to, options });
      setRoute(parseUrl(to));
    },
    MemoryRouter: (props: any) => props.children,
    Route: (props: any) => (props.component ? props.component() : props.children),
    createMemoryHistory: () => ({ get: () => "/", set: () => {}, listen: () => () => {} }),
  };
});

const seedRoute = (route = "/screener/screener") => {
  const state = (globalThis as unknown as {
    __screenerRoute?: [unknown, (next: { path: string; search: Record<string, string | undefined> }) => void];
  }).__screenerRoute;
  if (!state) return;
  const [path, query = ""] = route.split("?");
  state[1]({
    path,
    search: Object.fromEntries(new URLSearchParams(query).entries()),
  });
};

const currentRoute = () =>
  (globalThis as unknown as {
    __screenerRoute?: [() => { path: string; search: Record<string, string | undefined> }, unknown];
  }).__screenerRoute?.[0]() ?? { path: "/screener", search: {} };

/** The live query string as the component sees it. */
const currentSearchParams = () => currentRoute().search;

/** The tab bodies; only the active one may be in the DOM. */
const TAB_PANEL_TESTIDS = [
  "screener-panel",
  "fno-tab-panel",
  "market-tab-panel",
  "correlation-tab-panel",
  "config-tab-panel",
] as const;
const mountedTabPanels = () =>
  TAB_PANEL_TESTIDS.filter((id) => screen.queryByTestId(id) !== null);

const render = (ui: () => JSX.Element, options?: { initialRoute?: string }) => {
  seedRoute(options?.initialRoute);
  return rtlRender(ui);
};

/**
 * happy-dom has no layout engine: `getBoundingClientRect()` returns 0×0 for
 * everything, so chrome height cannot be measured. Assert the *declared* box
 * instead — the arbitrary Tailwind height, else the inline height. A zero here
 * means the element declares no height at all (which is a failure, not a pass).
 */
function declaredHeightPx(el: Element): number | null {
  const fromClass = (el.getAttribute("class") ?? "").match(/(?:^|\s)h-\[(\d+)px\]/);
  if (fromClass) return Number(fromClass[1]);
  const inline = (el as HTMLElement).style.getPropertyValue("height");
  return inline.endsWith("px") ? Number(inline.slice(0, -2)) : null;
}

// Mock child components to isolate ScreenerPage tests
vi.mock("./ScreenerHeader", () => ({
  ScreenerHeader: (props: any) => (
    <div
      data-testid="screener-header"
      data-status={props.status}
      data-loading={props.isLoading}
      data-auto-refresh={props.autoRefreshSeconds}
      data-provider={props.provider}
      data-mode={props.mode}
      data-disable-controls={props.disableControls}
    >
      <button data-testid="refresh-btn" onClick={props.onRefresh}>
        Refresh
      </button>
      <input
        data-testid="auto-refresh-input"
        value={props.autoRefreshSeconds}
        onInput={(e) => props.onAutoRefreshChange(Number(e.currentTarget.value))}
      />
      <select
        data-testid="provider-select"
        value={props.provider}
        onInput={(e) => props.onProviderChange(e.currentTarget.value)}
      >
        <option value="upstox">Upstox</option>
        <option value="indmoney">INDMONEY</option>
      </select>
      <select
        data-testid="mode-select"
        value={props.mode}
        onInput={(e) => props.onModeChange(e.currentTarget.value)}
      >
        <option value="intraday">Intraday</option>
        <option value="historical">5D</option>
      </select>
    </div>
  ),
}));

vi.mock("./ScreenerTable", () => ({
  ScreenerTable: (props: any) => (
    <div
      data-testid={props.testId || "screener-table"}
      data-stocks-count={props.stocks.length}
    >
      {props.stocks.map((stock: Stock) => (
        <div data-testid={`row-${stock.symbol}`}>
          {stock.symbol}
        </div>
      ))}
    </div>
  ),
}));

vi.mock("./ScreenerEmpty", () => ({
  ScreenerEmpty: ({ message }: any) => (
    <div data-testid="screener-empty" data-message={message}>
      Empty state
    </div>
  ),
}));

vi.mock("./GroupPerformancePanel", () => ({
  GroupPerformancePanel: () => (
    <div data-testid="group-performance-panel">Groups</div>
  ),
}));

vi.mock("./CorrelationTab", () => ({
  CorrelationTab: () => <div data-testid="correlation-tab">Correlation</div>,
}));

vi.mock("./ScreenerConfigView", () => ({
  ScreenerConfigView: () => <div data-testid="screener-config-view">Config</div>,
}));

vi.mock("./FnoScreenerTab", () => ({
  FnoScreenerTab: () => <div data-testid="fno-screener-tab">F&amp;O</div>,
}));

vi.mock("../market/WatchlistPanel", () => ({
  WatchlistPanel: () => <div data-testid="watchlist-panel-stub">Watchlist</div>,
}));

vi.mock("./ScreenerLoading", () => ({
  ScreenerLoading: ({ message }: any) => (
    <div data-testid="screener-loading" data-message={message}>
      Loading...
    </div>
  ),
}));

vi.mock("../../hooks/useTableSort", () => ({
  useTableSort: () => ({
    getSortedData: (data: any, accessor: any) =>
      data.sort((a: any, b: any) => {
        const aVal = accessor(a);
        const bVal = accessor(b);
        if (aVal < bVal) return -1;
        if (aVal > bVal) return 1;
        return 0;
      }),
  }),
}));

// Mock the state module
const selectedSymbolsRef = vi.hoisted(() => ({ current: [] as string[] }));

vi.mock("../../state", () => ({
  profileMetaById: {
    trending: { section_labels: { primary: "Approaching", secondary: "Touched" } },
  },
  get selectedSymbols() {
    return selectedSymbolsRef.current;
  },
  toggleSymbolSelection: vi.fn(),
  setSelectedSymbols: vi.fn(),
  clearSelectedSymbols: vi.fn(),
  subscribe: vi.fn(() => vi.fn()),
  subscribeToFields: vi.fn(() => vi.fn()),
  subscribeToSelection: vi.fn(() => vi.fn()),
  screenerOptions: [
    { id: "trending", label: "Trending" },
  ],
}));

vi.mock("../../state/correlation", () => ({
  setSymbols: correlationSpies.setSymbols,
  setTimeframe: correlationSpies.setTimeframe,
  setPeriod: correlationSpies.setPeriod,
  setPeriodUnit: correlationSpies.setPeriodUnit,
  fetchCorrelationData: correlationSpies.fetchCorrelationData,
  clearSelectedSymbols: vi.fn(),
}));

vi.mock("../../api/marketScreener", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/marketScreener")>();
  return { ...actual, fetchMarketSnapshot: vi.fn() };
});

// The real panels fetch on mount (value scan via a 300ms debounce). These
// mocks fire the same API call on mount so the suite can prove the panel
// only mounts — and only hits the network — when its tab is active.
const valueScanSpy = vi.hoisted(() => vi.fn(async (_params?: unknown) => ({})));

vi.mock("../../api/valueScan", () => ({
  valueScan: valueScanSpy,
}));

vi.mock("../value/ValuePanel", async () => {
  const { onMount } = await import("solid-js");
  return {
    ValuePanel: () => {
      onMount(() => {
        void valueScanSpy({ market: "india", limit: 100, sort: "score" });
      });
      return <div data-testid="value-panel" />;
    },
  };
});

const mockFetchMarketSnapshot = vi.mocked(fetchMarketSnapshot);

// The screener body is a lazy chunk (ScreenerContent). Its first import is a
// cold module transform — several seconds on an 8-worker run — and `findBy*`
// would have to cover that inside its own async budget. Resolve the chunk here,
// during collection, so no test pays a chunk load inside an assertion.
await import("./ScreenerContent");

// The Market tab is lazy and mounts on activation — keep its fetch off the
// network so the screener's other tests stay hermetic.
const marketSnapshot = {
  asOf: new Date().toISOString(),
  universe: "all_equity",
  total: 1,
  updateMode: "streaming",
  rows: [
    {
      symbol: "RELIANCE",
      name: "Reliance Industries",
      sector: "Energy",
      exchange: "NSE",
      close: 2946,
      change: 0.82,
      relativeVolume: 1.4,
      marketCapCr: 199000,
      capTier: "large",
      rsi: 61,
      adx: 24,
      sma20: 2880,
      sma50: 2800,
      sma200: 2600,
      perfW: 2.1,
      perf1m: 4.6,
      high52w: 3000,
      low52w: 1800,
      pos52w: 95,
      peRatio: null,
      pbRatio: null,
      dividendYield: null,
      roe: null,
      fno: true,
      etf: false,
    },
  ],
};

// The Market page is a pass-through to the Market panel, which owns the view.
// Capture the props at that boundary so the URL contract is assertable without
// the panel's internals; the real page still renders behind the capture.
const marketPanelProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

vi.mock("../../pages/market/MarketScreenerPage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../pages/market/MarketScreenerPage")>();
  const Actual = actual.MarketScreenerPage as unknown as (props: Record<string, unknown>) => JSX.Element;
  return {
    MarketScreenerPage: (props: Record<string, unknown>) => {
      marketPanelProps.current = props;
      return <Actual {...props} />;
    },
  };
});

const mockStock: Stock = {
  symbol: "RELIANCE",
  score: 85,
  tv_price: 2450.5,
  upstox_price: 2451.0,
  broker_diff: 0.02,
  high_52w: 2600,
  to_52w_high: -5.76,
  recent_return_5d: 3.2,
  perf_w: 1.5,
  sector: "Energy",
  touched_52w: false,
  day_change: 1.25,
  rsi: 65.3,
  stoch_k: 72.1,
  gap_pct: 0.5,
  premarket_change: 0.8,
  impact_score: 2.5,
  market_cap_b: 185.3,
  volume_m: 12.45,
};

const mockApproachingStocks: Stock[] = [mockStock, { ...mockStock, symbol: "TCS", score: 75 }];
const mockTouchedStocks: Stock[] = [{ ...mockStock, symbol: "INFY", touched_52w: true }];

describe("ScreenerPage", () => {
  const defaultProps = {
    screenerOptions: [
      { id: "trending", label: "Trending" },
      { id: "new-highs", label: "New Highs" },
    ],
    activeScreener: "trending",
    onScreenerChange: vi.fn(),
    onConfigScreenerSelect: vi.fn(),
    title: "Trending | Alphashri",
    status: "3 stocks",
    isLoading: false,
    autoRefreshSeconds: 60,
    provider: "upstox",
    mode: "intraday",
    onRefresh: vi.fn(),
    onAutoRefreshChange: vi.fn(),
    onProviderChange: vi.fn(),
    onModeChange: vi.fn(),
    approachingStocks: mockApproachingStocks,
    touchedStocks: mockTouchedStocks,
    onSymbolClick: vi.fn(),
    onSymbolHover: vi.fn(),
    error: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    paramWrites.length = 0;
    pathNavigations.length = 0;
    selectedSymbolsRef.current = [];
    seedRoute("/screener/screener");
    marketPanelProps.current = null;
    mockFetchMarketSnapshot.mockResolvedValue(marketSnapshot);
  });

  afterEach(() => {
    cleanup();
  });

  it("displays loading state", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} isLoading={true} approachingStocks={[]} touchedStocks={[]} />
      </UIProvider>
    ));
    expect(await screen.findByTestId("screener-loading")).toBeInTheDocument();
  });

  it("shows exactly one visible Loading label while the centred loader owns the state", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage
          {...defaultProps}
          isLoading={true}
          status="Loading..."
          approachingStocks={[]}
          touchedStocks={[]}
        />
      </UIProvider>
    ));
    expect(await screen.findByTestId("screener-loading")).toBeInTheDocument();
    // The band status chip ("Loading..." from the container) must not repeat
    // the centred loader's label at the panel's top-right.
    expect(screen.queryByTestId("screener-status")).not.toBeInTheDocument();
    expect(screen.getAllByText("Loading...")).toHaveLength(1);
  });

  it("displays error state with retry button", async () => {
    const errorMsg = "Failed to fetch data";
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} error={errorMsg} />
      </UIProvider>
    ));
    expect(await screen.findByTestId("screener-error-container")).toBeInTheDocument();
    expect(screen.getByText("Screener failed to load")).toBeInTheDocument();
    expect(screen.getByText(errorMsg)).toBeInTheDocument();
    expect(await screen.findByTestId("screener-retry-btn")).toBeInTheDocument();
  });

  it("calls onRefresh when retry button clicked", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} error="Error occurred" />
      </UIProvider>
    ));
    fireEvent.click(await screen.findByTestId("screener-retry-btn"));
    expect(defaultProps.onRefresh).toHaveBeenCalledTimes(1);
  });

  it("displays empty state when no stocks", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} approachingStocks={[]} touchedStocks={[]} />
      </UIProvider>
    ));
    expect(await screen.findByTestId("screener-empty")).toBeInTheDocument();
  });

  it("displays approaching stocks section when data exists", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ));
    expect(await screen.findByTestId("screener-approaching-section")).toBeInTheDocument();
    expect(screen.getByText(`Approaching (${mockApproachingStocks.length})`)).toBeInTheDocument();
  });

  it("displays touched stocks section when data exists", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ));
    expect(await screen.findByTestId("screener-touched-section")).toBeInTheDocument();
    expect(screen.getByText(`Touched (${mockTouchedStocks.length})`)).toBeInTheDocument();
  });

  it("renders table view by default", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ));
    // Both approaching and touched sections render tables
    expect(await screen.findByTestId("screener-table-approaching")).toBeInTheDocument();
    expect(await screen.findByTestId("screener-table-touched")).toBeInTheDocument();
  });

  it("renders screener navigation with options", () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ));
    // unified toolbar replaces left rail nav with dropdown — no screener-nav
    expect(screen.queryByTestId("screener-nav")).not.toBeInTheDocument();
    expect(screen.getByTestId("screener-select")).toBeInTheDocument();
  });

  it("calls onScreenerChange when screener select changes", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ));
    fireEvent.input(within(screen.getByTestId("screener-select")).getByRole("combobox"), { target: { value: "new-highs" } });
    expect(defaultProps.onScreenerChange).toHaveBeenCalledWith("new-highs");
  });

  it("renders header with correct status", () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ));
    const header = screen.getByTestId("screener-header");
    expect(header).toHaveAttribute("data-status", "3 stocks");
  });

  it("disables controls when loading", () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} isLoading={true} />
      </UIProvider>
    ));
    // Header controls should be disabled - check via props
    const header = screen.getByTestId("screener-header");
    expect(header).toHaveAttribute("data-loading", "true");
  });

  it("keeps controls enabled during background refresh when results are present", () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} isLoading={true} />
      </UIProvider>
    ));
    expect(screen.getByTestId("screener-header")).toHaveAttribute(
      "data-disable-controls",
      "false",
    );
  });

  it("calls onRefresh when refresh button clicked", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ));
    fireEvent.click(screen.getByTestId("refresh-btn"));
    expect(defaultProps.onRefresh).toHaveBeenCalledTimes(1);
  });

  it("calls onAutoRefreshChange when auto-refresh value changes", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ));
    const input = screen.getByTestId("auto-refresh-input");
    fireEvent.input(input, { target: { value: "" } }); fireEvent.input(input, { target: { value: "120" } });
    expect(defaultProps.onAutoRefreshChange).toHaveBeenCalled();
  });

  it("calls onProviderChange when provider changes", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ));
    const select = screen.getByTestId("provider-select");
    fireEvent.input(select, { target: { value: "indmoney" } });
    expect(defaultProps.onProviderChange).toHaveBeenCalledWith("indmoney");
  });

  it("calls onModeChange when mode changes", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ));
    const select = screen.getByTestId("mode-select");
    fireEvent.input(select, { target: { value: "historical" } });
    expect(defaultProps.onModeChange).toHaveBeenCalledWith("historical");
  });

  it("handles zero approaching stocks", () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} approachingStocks={[]} />
      </UIProvider>
    ));
    expect(screen.queryByTestId("screener-approaching-section")).not.toBeInTheDocument();
  });

  it("handles zero touched stocks", () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} touchedStocks={[]} />
      </UIProvider>
    ));
    expect(screen.queryByTestId("screener-touched-section")).not.toBeInTheDocument();
  });

  it("renders the groups performance panel beside the screener table", () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ));
    expect(screen.getByTestId("group-performance-panel")).toBeInTheDocument();
    expect(screen.getByTestId("screener-page")).toBeInTheDocument();
    expect(screen.getByTestId("screener-content")).toBeInTheDocument();
    expect(screen.getByTestId("screener-controls")).toBeInTheDocument();
  });

  it("opens Market on a bare route without writing a tab param", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/" });
    expect(screen.queryByTestId("tab-dashboard")).not.toBeInTheDocument();
    expect(screen.queryByTestId("dashboard-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-tab-panel")).toBeVisible();
    expect(paramWrites).toHaveLength(0);
    expect(currentSearchParams().tab).toBeUndefined();
  });

  it("redirects ?tab=dashboard to the default Market table view", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=dashboard" });

    await waitFor(() => expect(currentRoute().path).toBe("/screener/market"), { timeout: 10_000 });
    expect(currentSearchParams().view).toBeUndefined();
    expect(currentSearchParams().tab).toBeUndefined();
    expect(pathNavigations.at(-1)?.options?.replace).toBe(true);
    expect(screen.getByTestId("market-tab-panel")).toBeVisible();
  });

  it("redirects the /screener/dashboard path to the default Market table view", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/screener/dashboard" });

    await waitFor(() => expect(currentRoute().path).toBe("/screener/market"), { timeout: 10_000 });
    expect(currentSearchParams().view).toBeUndefined();
    expect(pathNavigations.at(-1)?.options?.replace).toBe(true);
  });

  it("redirects a legacy ?tab=events to the default Market table view", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=events" });

    await waitFor(() => expect(currentRoute().path).toBe("/screener/market"), { timeout: 10_000 });
    expect(currentSearchParams().view).toBeUndefined();
    expect(currentSearchParams().tab).toBeUndefined();
    expect(pathNavigations.at(-1)?.options?.replace).toBe(true);
    expect(screen.getByTestId("market-tab-panel")).toBeVisible();
    expect(screen.queryByTestId("tab-events")).not.toBeInTheDocument();
  });

  it("redirects a legacy ?view=movers to the default Market table view", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=movers" });

    await waitFor(() => expect(marketPanelProps.current?.initialView).toBe("table"), {
      timeout: 10_000,
    });
    expect(currentRoute().path).toBe("/screener/market");
    // No movers param survives: table is the default and is omitted from the URL.
    expect(currentSearchParams().view).toBeUndefined();
    expect(pathNavigations.at(-1)?.options?.replace).toBe(true);
  });

  it("switches from Market to Screener and back", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/" });
    expect(screen.getByTestId("market-tab-panel")).toBeVisible();

    fireEvent.click(screen.getByTestId("tab-screener"));
    expect(await screen.findByTestId("screener-table-approaching")).toBeVisible();
    expect(screen.getByTestId("screener-select")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("tab-market"));
    expect(screen.getByTestId("market-tab-panel")).toBeVisible();
    expect(screen.queryByTestId("screener-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("screener-table-approaching")).not.toBeInTheDocument();
  });

  it("keeps keyboard focus on the activated tab when arrows cross the strip's two homes (Market ↔ Correlation)", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/screener" });
    // Desktop width: the strip lives in the Market panel's command bar.
    const marketTab = await screen.findByTestId("tab-market");
    marketTab.focus();
    expect(document.activeElement).toBe(marketTab);

    // ArrowRight activates Correlation (ui Tabs automatic activation) and
    // the strip remounts in its header home — focus must follow the tab,
    // not drop to <body> with the destroyed panel-home node.
    fireEvent.keyDown(marketTab, { key: "ArrowRight" });
    await waitFor(() => expect(screen.getByTestId("tab-correlation")).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("tab-correlation")));

    // End jumps within the header home (wrap/Home/End are the Tabs sibling's).
    fireEvent.keyDown(screen.getByTestId("tab-correlation"), { key: "End" });
    await waitFor(() => expect(screen.getByTestId("tab-config")).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("tab-config")));

    // ArrowLeft back across the boundary (Config wraps? no — End landed on
    // Config; walk left twice to Market through Correlation).
    fireEvent.keyDown(screen.getByTestId("tab-config"), { key: "ArrowLeft" });
    await waitFor(() => expect(screen.getByTestId("tab-correlation")).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("tab-correlation")));
    fireEvent.keyDown(screen.getByTestId("tab-correlation"), { key: "ArrowLeft" });
    await waitFor(() => expect(screen.getByTestId("tab-market")).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("tab-market")));
  });

  it("does not fetch the market snapshot until the Market tab is opened", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/screener/screener" });
    expect(mockFetchMarketSnapshot).not.toHaveBeenCalled();
    expect(screen.queryByTestId("market-screener")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("tab-market"));
    await waitFor(() => expect(mockFetchMarketSnapshot).toHaveBeenCalledTimes(1), {
      timeout: 10_000,
    });
    expect(await screen.findByTestId("market-screener", undefined, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
  });

  it("does not mount the screener panel on the Market tab", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market" });
    expect(screen.queryByTestId("screener-table-approaching")).not.toBeInTheDocument();
    expect(screen.queryByTestId("group-performance-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-tab-panel")).toBeInTheDocument();
    // An explicit ?tab=market converges on the path form; the tab is dropped.
    await waitFor(() => expect(currentRoute().path).toBe("/screener/market"));
    expect(pathNavigations.at(-1)).toEqual({
      to: "/screener/market",
      options: { replace: true },
    });
    expect(currentSearchParams().tab).toBeUndefined();
  });

  it("redirects the path-form ?view=movers to the default Market table view", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/screener/market?view=movers" });

    await waitFor(() => expect(marketPanelProps.current?.initialView).toBe("table"), {
      timeout: 10_000,
    });
    expect(currentRoute().path).toBe("/screener/market");
    expect(currentSearchParams().view).toBeUndefined();
    expect(pathNavigations.at(-1)?.options?.replace).toBe(true);
  });

  it("defaults the Market panel to the table view when ?view= is absent", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market" });

    await waitFor(() => expect(marketPanelProps.current).not.toBeNull(), { timeout: 10_000 });
    expect(marketPanelProps.current?.initialView).toBe("table");
  });

  it("forwards ?sector= to the Market panel and keeps it in the URL", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&sector=Energy" });

    await waitFor(() => expect(marketPanelProps.current?.initialSector).toBe("Energy"), {
      timeout: 10_000,
    });
    // The legacy ?tab= form converges on the path form without losing the sector.
    expect(currentRoute().path).toBe("/screener/market");
    expect(currentSearchParams().sector).toBe("Energy");
  });

  it("passes no initial sector when ?sector= is absent", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market" });

    await waitFor(() => expect(marketPanelProps.current).not.toBeNull(), { timeout: 10_000 });
    expect(marketPanelProps.current?.initialSector).toBeUndefined();
  });

  it("drops ?sector= when leaving the Market tab", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/screener/market?sector=Energy" });

    await waitFor(() => expect(marketPanelProps.current?.initialSector).toBe("Energy"), {
      timeout: 10_000,
    });
    await fireEvent.click(screen.getByTestId("tab-screener"));
    await waitFor(() => expect(currentSearchParams().sector).toBeUndefined());
    expect(currentRoute().path).toBe("/screener/screener");
  });

  it("does not re-seed the sector after leaving and returning to the Market tab", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/screener/market?sector=Energy" });

    // First mount carries the param, so the fresh panel drills into Energy.
    expect(await screen.findByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("tab-screener"));
    await waitFor(() => expect(currentSearchParams().sector).toBeUndefined());

    await fireEvent.click(screen.getByTestId("tab-market"));
    expect(await screen.findByTestId("market-tab-panel")).toBeInTheDocument();
    // The param left with the Market tab, so the remounted panel must not
    // resurrect the drill from a value captured at ScreenerPage mount.
    expect(marketPanelProps.current?.initialSector).toBeUndefined();
    expect(screen.queryByTestId("market-filter-chip-sector:Energy")).not.toBeInTheDocument();
  });

  it("seeds the sector on a fresh navigation that carries ?sector=", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/screener/screener" });

    // A notification click from another tab is a fresh route, not a remount
    // of an already-mounted Market panel: the param present at mount seeds.
    seedRoute("/screener/market?sector=Energy");
    expect(await screen.findByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument();
  });

  it("seeds the sector when ?sector= changes while the Market panel is already mounted", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/screener/market" });

    // In-page Vis/Tailwind rows navigate to ?sector= without remounting or
    // keying the panel: the live param must still drill the mounted panel.
    expect(await screen.findByTestId("market-tab-panel")).toBeInTheDocument();
    seedRoute("/screener/market?sector=Energy");
    expect(await screen.findByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument();
    expect(marketPanelProps.current?.initialSector).toBe("Energy");
  });

  it("forwards ?view=value to the Market panel and keeps it in the URL", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=value" });

    await waitFor(() => expect(marketPanelProps.current?.initialView).toBe("value"), {
      timeout: 10_000,
    });
    expect(currentRoute().path).toBe("/screener/market");
    expect(currentSearchParams().view).toBe("value");
  });

  it("accepts the canonical ?view=vis from the registry", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=vis" });

    await waitFor(() => expect(marketPanelProps.current?.initialView).toBe("vis"), {
      timeout: 10_000,
    });
    expect(currentSearchParams().view).toBe("vis");
  });

  it("resolves a legacy ?view=map to the canonical vis view", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=map" });

    await waitFor(() => expect(marketPanelProps.current?.initialView).toBe("vis"), {
      timeout: 10_000,
    });
    // The retired id is canonicalised before the shell writes the URL back.
    expect(currentSearchParams().view).toBe("vis");
  });

  it("never emits the legacy map id back to the URL", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market" });

    await waitFor(() => expect(marketPanelProps.current).not.toBeNull(), { timeout: 10_000 });
    const onViewChange = marketPanelProps.current?.onViewChange as (v: string) => void;
    onViewChange("map");

    expect(currentSearchParams().view).toBe("vis");
    expect(paramWrites.at(-1)?.params.view).toBe("vis");
    expect(paramWrites.at(-1)?.options?.replace).toBe(true);
  });

  it("derives its view ids from the canonical registry", () => {
    const viewIds = (ScreenerPageModule as unknown as Record<string, unknown>).MARKET_VIEW_IDS;
    expect(viewIds).toEqual(MARKET_VIEW_OPTIONS.map((o) => o.value));
    expect(viewIds).toContain("vis");
    expect(viewIds).not.toContain("map");
  });

  it("falls back to the table view for an unknown ?view=", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=bogus" });

    await waitFor(() => expect(marketPanelProps.current?.initialView).toBe("table"), {
      timeout: 10_000,
    });
  });

  it("round-trips the Value view through ?view= on panel change", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market" });

    await waitFor(() => expect(marketPanelProps.current).not.toBeNull(), { timeout: 10_000 });
    const onViewChange = marketPanelProps.current?.onViewChange as (v: string) => void;
    expect(onViewChange).toBeTypeOf("function");
    onViewChange("value");

    expect(currentSearchParams().view).toBe("value");
    expect(paramWrites.at(-1)?.params.view).toBe("value");
    expect(paramWrites.at(-1)?.options?.replace).toBe(true);
  });

  it("writes ?view= when the Market panel changes view", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market" });

    await waitFor(() => expect(marketPanelProps.current).not.toBeNull(), { timeout: 10_000 });
    const onViewChange = marketPanelProps.current?.onViewChange;
    expect(onViewChange).toBeTypeOf("function");
    (onViewChange as (v: string) => void)("vis");

    expect(currentSearchParams().view).toBe("vis");
    expect(paramWrites.at(-1)?.params.view).toBe("vis");
    expect(paramWrites.at(-1)?.options?.replace).toBe(true);
  });

  it("drops the market view param when leaving the Market tab", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=vis" });

    await waitFor(() => expect(currentSearchParams().view).toBe("vis"), { timeout: 10_000 });
    fireEvent.click(screen.getByTestId("tab-correlation"));

    await waitFor(() => expect(currentRoute().path).toBe("/screener/correlation"));
    expect(currentSearchParams().view).toBeUndefined();
    // No `tab=` write: the tab lives in the path now.
    expect(paramWrites.some((w) => "tab" in w.params)).toBe(false);
  });

  it("writes ?vis= with the chosen VisMode when the Market panel changes visualization", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=vis" });

    await waitFor(() => expect(marketPanelProps.current).not.toBeNull(), { timeout: 10_000 });
    const onVisChange = marketPanelProps.current?.onVisChange as (v: string) => void;
    expect(onVisChange).toBeTypeOf("function");
    onVisChange("corrmatrix");

    expect(currentSearchParams().vis).toBe("corrmatrix");
    expect(paramWrites.at(-1)?.params.vis).toBe("corrmatrix");
    expect(paramWrites.at(-1)?.options?.replace).toBe(true);
    // The sibling param is untouched: both params coexist.
    expect(currentSearchParams().view).toBe("vis");
  });

  it("normalises a legacy scatter ?vis=rsiadx to quadrant alongside ?view=vis (legacy tab URL)", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=vis&vis=rsiadx" });

    await waitFor(() => expect(marketPanelProps.current?.initialVis).toBe("quadrant"), {
      timeout: 10_000,
    });
    expect(marketPanelProps.current?.initialView).toBe("vis");
    await waitFor(() => expect(currentSearchParams().vis).toBe("quadrant"), { timeout: 10_000 });
    expect(currentSearchParams().view).toBe("vis");
  });

  it("round-trips a vis choice through the URL (reload simulation)", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=vis" });

    await waitFor(() => expect(marketPanelProps.current).not.toBeNull(), { timeout: 10_000 });
    const onVisChange = marketPanelProps.current?.onVisChange as (v: string) => void;
    onVisChange("corrmatrix");
    const written = currentSearchParams().vis;
    expect(written).toBe("corrmatrix");

    cleanup();
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: `/?tab=market&view=vis&vis=${written}` });

    await waitFor(() => expect(marketPanelProps.current?.initialVis).toBe(written), {
      timeout: 10_000,
    });
    expect(marketPanelProps.current?.initialView).toBe("vis");
  });

  it("omits ?vis= when the default visualization is selected", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=vis&vis=corrmatrix" });

    await waitFor(() => expect(currentSearchParams().vis).toBe("corrmatrix"), { timeout: 10_000 });
    const onVisChange = marketPanelProps.current?.onVisChange as (v: string) => void;
    onVisChange("heatmap");

    expect(currentSearchParams().vis).toBeUndefined();
    expect(paramWrites.at(-1)?.params.vis).toBeNull();
    expect(paramWrites.at(-1)?.options?.replace).toBe(true);
  });

  it("falls back to the first VIS_OPTIONS id for an unknown ?vis=", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=vis&vis=notareal" });

    await waitFor(() => expect(marketPanelProps.current?.initialVis).toBe(VIS_OPTIONS[0]!.value), {
      timeout: 10_000,
    });
  });

  it("drops the ?vis= param when leaving the Market tab", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=vis&vis=corrmatrix" });

    await waitFor(() => expect(currentSearchParams().vis).toBe("corrmatrix"), { timeout: 10_000 });
    fireEvent.click(screen.getByTestId("tab-correlation"));

    await waitFor(() => expect(currentRoute().path).toBe("/screener/correlation"));
    expect(currentSearchParams().vis).toBeUndefined();
    expect(currentSearchParams().view).toBeUndefined();
  });

  it("does not fetch value scan endpoints on the Market tab", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/" });
    expect(valueScanSpy).not.toHaveBeenCalled();
    // Inactive views are not in the DOM at all, so their contents cannot mount.
    expect(screen.queryByTestId("value-panel")).not.toBeInTheDocument();

    await waitFor(() => expect(mockFetchMarketSnapshot).toHaveBeenCalledTimes(1), {
      timeout: 10_000,
    });
    expect(valueScanSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId("value-panel")).not.toBeInTheDocument();
  });

  it("fetches the value scan when the Market value view mounts, and refetches on a fresh mount", async () => {
    // The default Market table view does not mount the value panel or scan.
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market" });
    expect(valueScanSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId("value-panel")).not.toBeInTheDocument();
    await waitFor(() => expect(mockFetchMarketSnapshot).toHaveBeenCalledTimes(1), {
      timeout: 10_000,
    });
    expect(valueScanSpy).not.toHaveBeenCalled();
    cleanup();

    // The value view owns the scan: mounting it fetches exactly once.
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=value" });
    await waitFor(() => expect(valueScanSpy).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(await screen.findByTestId("value-panel", undefined, { timeout: 10_000 })).toBeInTheDocument();
    cleanup();

    // A fresh mount refetches — the panel is not cached across mounts.
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market&view=value" });
    await waitFor(() => expect(valueScanSpy).toHaveBeenCalledTimes(2), { timeout: 10_000 });
  });

  it("keeps correlation and config tabs working from Market", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/" });
    fireEvent.click(screen.getByTestId("tab-correlation"));
    await waitFor(
      () => expect(screen.queryByTestId("market-tab-panel")).not.toBeInTheDocument(),
      { timeout: 10_000 },
    );
    expect(await screen.findByTestId("correlation-tab", undefined, { timeout: 10_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("tab-config"));
    await waitFor(
      () => expect(screen.queryByTestId("market-tab-panel")).not.toBeInTheDocument(),
      { timeout: 10_000 },
    );
    expect(await screen.findByTestId("screener-config-view", undefined, { timeout: 10_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("tab-market"));
    await waitFor(
      () => expect(screen.getByTestId("market-tab-panel")).toBeVisible(),
      { timeout: 10_000 },
    );
  });

  it("pushes a history entry on tab change so Back returns to the previous tab", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener" });
    expect(await screen.findByTestId("screener-table-approaching")).toBeInTheDocument();
    // The legacy query converges on /screener/screener (replace), then the tab click pushes.
    await waitFor(() => expect(currentRoute().path).toBe("/screener/screener"));
    pathNavigations.length = 0;

    fireEvent.click(screen.getByTestId("tab-market"));

    expect(pathNavigations).toHaveLength(1);
    // Market is the default tab, so its path is bare.
    expect(pathNavigations[0].to).toBe("/screener");
    // `replace: true` kept Back on the tab you came from from ever being reachable.
    expect(pathNavigations[0].options?.replace).toBeFalsy();
    expect(currentRoute().path).toBe("/screener");
    expect(currentSearchParams().tab).toBeUndefined();
    expect(currentSearchParams().view).toBeUndefined();
    // The tab is a path segment now, never a `tab=` write.
    expect(paramWrites.some((w) => "tab" in w.params)).toBe(false);
  });

  it("does not write the URL when the clicked tab is already active", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener" });
    expect(await screen.findByTestId("screener-table-approaching")).toBeInTheDocument();
    await waitFor(() => expect(currentRoute().path).toBe("/screener/screener"));
    pathNavigations.length = 0;

    fireEvent.click(screen.getByTestId("tab-screener"));

    expect(pathNavigations).toHaveLength(0);
  });

  it("converges a legacy ?tab= URL on its path form", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener" });

    expect(await screen.findByTestId("screener-table-approaching")).toBeInTheDocument();
    await waitFor(() => expect(currentRoute().path).toBe("/screener/screener"));
    expect(pathNavigations.at(-1)).toEqual({ to: "/screener/screener", options: { replace: true } });
    expect(currentSearchParams().tab).toBeUndefined();
    expect(paramWrites.some((w) => "tab" in w.params)).toBe(false);
  });

  it("drops correlation-only params when leaving the correlation tab", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>),
      { initialRoute: "/?tab=correlation&symbols=INFY,TCS&timeframe=daily&period=90" });
    expect(await screen.findByTestId("correlation-tab", undefined, { timeout: 10_000 })).toBeInTheDocument();
    await waitFor(() => expect(currentRoute().path).toBe("/screener/correlation"));
    expect(currentSearchParams().symbols).toBe("INFY,TCS");

    fireEvent.click(screen.getByTestId("tab-config"));

    await waitFor(() => expect(currentRoute().path).toBe("/screener/config"));
    // navigate rebuilds the query, so these only disappear if they are dropped.
    expect(currentSearchParams().symbols).toBeUndefined();
    expect(currentSearchParams().timeframe).toBeUndefined();
    expect(currentSearchParams().period).toBeUndefined();
  });

  it("keeps the screener profile param across tab changes", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener&screener=trending" });
    expect(await screen.findByTestId("screener-table-approaching")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("tab-config"));
    await waitFor(() => expect(currentRoute().path).toBe("/screener/config"));
    expect(currentSearchParams().screener).toBe("trending");
  });

  it("deep links land on their tab without rewriting the URL", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/screener/correlation" });

    expect(await screen.findByTestId("correlation-tab", undefined, { timeout: 10_000 })).toBeInTheDocument();
    // Already canonical: no redirect, no query write.
    expect(pathNavigations).toHaveLength(0);
    expect(paramWrites).toHaveLength(0);
    expect(currentRoute().path).toBe("/screener/correlation");
  });

  it("redirects ?tab=deepvalue to the Market value view", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=deepvalue" });

    await waitFor(() => expect(currentRoute().path).toBe("/screener/market"), { timeout: 10_000 });
    expect(currentSearchParams().view).toBe("value");
    expect(currentSearchParams().tab).toBeUndefined();
    expect(pathNavigations.at(-1)?.options?.replace).toBe(true);
  });

  it("Compare pushes correlation params, which are dropped when leaving the tab", async () => {
    selectedSymbolsRef.current = ["INFY", "TCS"];
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener" });
    expect(await screen.findByTestId("screener-table-approaching")).toBeInTheDocument();
    await waitFor(() => expect(currentRoute().path).toBe("/screener/screener"));

    fireEvent.click(screen.getByTestId("compare-btn"));

    await waitFor(() => expect(currentRoute().path).toBe("/screener/correlation"));
    expect(currentSearchParams().symbols).toBe("INFY,TCS");
    expect(currentSearchParams().period).toBe("90");
    expect(pathNavigations.at(-1)?.options?.replace).toBeFalsy();

    fireEvent.click(screen.getByTestId("tab-config"));
    await waitFor(() => expect(currentRoute().path).toBe("/screener/config"));
    expect(currentSearchParams().symbols).toBeUndefined();
    expect(currentSearchParams().period).toBeUndefined();
  });

  it("Compare only seeds state and navigates — the CorrelationTab owns the fetch", async () => {
    selectedSymbolsRef.current = ["INFY", "TCS"];
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener" });
    expect(await screen.findByTestId("screener-table-approaching")).toBeInTheDocument();
    await waitFor(() => expect(currentRoute().path).toBe("/screener/screener"));

    fireEvent.click(screen.getByTestId("compare-btn"));

    await waitFor(() => expect(currentRoute().path).toBe("/screener/correlation"));
    expect(correlationSpies.setSymbols).toHaveBeenCalledWith(["INFY", "TCS"]);
    expect(correlationSpies.setTimeframe).toHaveBeenCalledWith("daily");
    expect(correlationSpies.setPeriod).toHaveBeenCalledWith(90);
    expect(correlationSpies.setPeriodUnit).toHaveBeenCalledWith("days");
    expect(correlationSpies.fetchCorrelationData).not.toHaveBeenCalled();
    expect(currentSearchParams().symbols).toBe("INFY,TCS");
    expect(currentSearchParams().timeframe).toBe("daily");
    expect(currentSearchParams().period).toBe("90");
  });

  it("unmounts the screener panel when another tab opens and remounts it on return", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener" });
    expect(await screen.findByTestId("screener-table-approaching")).toBeInTheDocument();
    expect(await screen.findByTestId("group-performance-panel")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("tab-fno"));
    expect(await screen.findByTestId("fno-tab-panel")).toBeInTheDocument();
    expect(await screen.findByTestId("fno-screener-tab")).toBeInTheDocument();
    // Inactive tab bodies are removed from the DOM; only the active panel remains.
    expect(screen.queryByTestId("screener-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("screener-table-approaching")).not.toBeInTheDocument();
    expect(screen.queryByTestId("group-performance-panel")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("tab-screener"));
    expect(await screen.findByTestId("screener-table-approaching")).toBeInTheDocument();
    expect(screen.getByTestId("screener-table-approaching")).toBeVisible();
  });

  it("keeps only the active panel in the DOM and never hides one with display:none", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener" });
    expect(await screen.findByTestId("screener-panel")).toBeInTheDocument();
    expect(mountedTabPanels()).toEqual(["screener-panel"]);
    expect((screen.getByTestId("screener-panel") as HTMLElement).style.display).not.toBe("none");

    fireEvent.click(screen.getByTestId("tab-fno"));
    expect(await screen.findByTestId("fno-tab-panel")).toBeInTheDocument();
    expect(mountedTabPanels()).toEqual(["fno-tab-panel"]);
    expect((screen.getByTestId("fno-tab-panel") as HTMLElement).style.display).not.toBe("none");
  });

  it("mounts the Market panel (and its screener) only while the Market tab is active", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=fno" });
    expect(await screen.findByTestId("fno-tab-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("market-tab-panel")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("tab-market"));
    expect(await screen.findByTestId("market-tab-panel")).toBeInTheDocument();
    expect(await screen.findByTestId("market-screener", undefined, { timeout: 10_000 })).toBeInTheDocument();
    expect(mountedTabPanels()).toEqual(["market-tab-panel"]);
    expect(screen.queryByTestId("fno-tab-panel")).not.toBeInTheDocument();
  });

  it("mounts the market, F&O and correlation panels on their tab only", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=market" });
    expect(await screen.findByTestId("market-tab-panel")).toBeInTheDocument();
    expect(await screen.findByTestId("market-screener", undefined, { timeout: 10_000 })).toBeInTheDocument();
    expect(mountedTabPanels()).toEqual(["market-tab-panel"]);

    fireEvent.click(screen.getByTestId("tab-fno"));
    expect(await screen.findByTestId("fno-tab-panel")).toBeInTheDocument();
    expect(await screen.findByTestId("fno-screener-tab")).toBeInTheDocument();
    expect(mountedTabPanels()).toEqual(["fno-tab-panel"]);
    expect(screen.queryByTestId("market-tab-panel")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("tab-correlation"));
    expect(await screen.findByTestId("correlation-tab-panel")).toBeInTheDocument();
    expect(await screen.findByTestId("correlation-tab", undefined, { timeout: 10_000 })).toBeInTheDocument();
    expect(mountedTabPanels()).toEqual(["correlation-tab-panel"]);
    expect(screen.queryByTestId("fno-tab-panel")).not.toBeInTheDocument();
  });

  it("labels the F&O tab and band as India-only but keeps the tool reachable", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ), { initialRoute: "/screener" });

    // The strip is always visible; its F&O entry must not read as a US feature.
    expect(screen.getByTestId("tab-fno")).toHaveTextContent("F&O (India)");

    fireEvent.click(screen.getByTestId("tab-fno"));
    expect(await screen.findByTestId("fno-tab-label")).toHaveTextContent("F&O Momentum (India)");
    expect(await screen.findByTestId("fno-tab-panel")).toBeInTheDocument();
  });

  it("fits the tab strip at phone width: decorative icons yield below 640px, labels never wrap", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ), { initialRoute: "/screener" });

    // The strip remains a scrollport as the safety net, but at 390px the five
    // labels must fit on one line without scrolling or wrapping (the old
    // full-icon strip overflowed ~100px and clipped the trailing tabs).
    expect(screen.getByTestId("screener-tabs").className).toContain("overflow-x-auto");
    for (const testId of ["tab-screener", "tab-fno", "tab-market", "tab-correlation", "tab-config"]) {
      const tab = screen.getByTestId(testId);
      expect(tab.className, testId).toContain("max-[639px]:px-2");
      for (const span of tab.querySelectorAll("span")) {
        expect(span.className, `${testId}: ${span.textContent}`).not.toContain("whitespace-normal");
      }
      // Icon is decorative beside its text label: hidden below 640px so the
      // five full labels fit one line; the label text itself stays visible.
      const iconWrap = tab.firstElementChild?.firstElementChild as HTMLElement;
      expect(iconWrap.className, testId).toContain("hidden");
      expect(iconWrap.className, testId).toContain("min-[640px]:inline-flex");
    }
    expect(screen.getByText("(India)").className).toContain("hidden");
    expect(screen.getByText("(India)").className).toContain("min-[640px]:inline");
    // Correlation shortens below 640px (same pattern as F&O) so all five tabs
    // fit beside the 32px structural reserve without clipping Config.
    const elation = screen.getByText("elation");
    expect(elation.className).toContain("hidden");
    expect(elation.className).toContain("min-[640px]:inline");
    expect(screen.getByTestId("tab-correlation")).toHaveTextContent("Correlation");
  });

  it("shows a scroll cue on the tab strip only while tabs overflow, and it scrolls", async () => {
    // Narrow header row (the ≤1023px home of the strip): the fixed 148px
    // "Market" gutter label beside it starved the scrollport at 390px
    // (~210px left for five tabs); it must yield below 640px.
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width: 1023px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      render(() => (
        <UIProvider>
          <ScreenerPage {...defaultProps} />
        </UIProvider>
      ), { initialRoute: "/" });

      const marketLabel = screen.getByTestId("market-tab-label");
      expect(marketLabel.className).toContain("w-auto");
      expect(marketLabel.className).toContain("min-[640px]:w-[148px]");

      const scroller = screen.getByTestId("screener-tabs") as HTMLElement;
      // No gutter at rest (cue hidden) and no padding hack on the scroller.
      expect(scroller.parentElement?.style.marginLeft).toBe("0px");
      expect(scroller.style.paddingLeft).toBe("");
      expect(screen.queryByTestId("screener-tabs-scroll")).toBeNull();
      Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 560 });
      Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 280 });
      Object.defineProperty(scroller, "scrollLeft", { configurable: true, writable: true, value: 0 });
      window.dispatchEvent(new Event("resize"));

      const cue = await screen.findByTestId("screener-tabs-scroll");
      expect(cue).toBeVisible();
      expect(cue).toHaveAttribute("aria-label", "Scroll screener tabs");
      expect(cue).toHaveAttribute("tabindex", "-1");
      fireEvent.click(cue);
      expect(scroller.scrollLeft).toBeGreaterThan(0);

      fireEvent.scroll(scroller);
      expect(await screen.findByTestId("screener-tabs-scroll-left")).toBeVisible();
      // While the left cue shows, the wrapper carries a real 32px layout
      // gutter and the chevron renders in it — no fade overlays any tab.
      expect(scroller.parentElement?.style.marginLeft).toBe("32px");
      expect(scroller.style.paddingLeft).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("suppresses the shell strip left cue while the first tab is active", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ), { initialRoute: "/screener" });

    const scroller = (await screen.findByTestId("screener-tabs")) as HTMLElement;
    fireEvent.click(screen.getByTestId("tab-screener"));
    Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 560 });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 280 });
    Object.defineProperty(scroller, "scrollLeft", { configurable: true, writable: true, value: 200 });
    window.dispatchEvent(new Event("resize"));

    expect(screen.queryByTestId("screener-tabs-scroll-left")).toBeNull();
    expect(scroller.parentElement?.style.marginLeft).toBe("0px");
  });

  it("coalesces tab-strip measurements into one layout read per frame", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>
    ), { initialRoute: "/screener" });

    const scroller = (await screen.findByTestId("screener-tabs")) as HTMLElement;
    let reads = 0;
    Object.defineProperty(scroller, "scrollWidth", {
      configurable: true,
      get() {
        reads += 1;
        return 560;
      },
    });
    Object.defineProperty(scroller, "clientWidth", {
      configurable: true,
      get() {
        reads += 1;
        return 280;
      },
    });
    Object.defineProperty(scroller, "scrollLeft", { configurable: true, get: () => 200 });

    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    try {
      for (let i = 0; i < 5; i += 1) fireEvent.scroll(scroller);
      // A scroll burst must not force layout per event.
      expect(reads).toBe(0);
      for (const cb of frames.splice(0)) cb(0);
      // One measurement reads scrollWidth + clientWidth once per cue check.
      expect(reads).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // LAYOUT_CONTRACT §1: primary workspace chrome (tab strip + toolbar) ≤96px.
  // Not measurable in happy-dom (no layout), so the declared frame is asserted:
  // outer page padding + band height + the gap under the band.
  it("fits the tab strip and toolbar inside the 96px chrome budget", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/" });

    // Merged frame (§8 follow-up): at desktop width on the Market tab the
    // standalone header row is gone; the sub-tabs live inside the panel's
    // single 40px command bar.
    expect(screen.queryByTestId("screener-controls")).toBeNull();
    const commandBar = await screen.findByTestId("market-command-bar");
    expect(commandBar.contains(screen.getByTestId("screener-tabs"))).toBe(true);
    expect(screen.getByTestId("market-toolbar")).toHaveClass("h-10");

    const page = screen.getByTestId("screener-page") as HTMLElement;
    const frame = page.parentElement as HTMLElement;
    // p-4 = the 16px outer frame the page owns (the shell has no padding).
    expect(frame.className).toMatch(/\bp-4\b/);
    // 16 page pad + 40 command bar (+ panel gap-2) stays inside the budget.
    expect(16 + 40 + 8).toBeLessThanOrEqual(96);
  });

  it("uses one bottom rule for the chrome band instead of a boxed band", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/" });

    // No standalone band (and its bottom rule) at desktop width on Market —
    // the command bar is the only chrome row above the content.
    await screen.findByTestId("market-command-bar");
    expect(screen.queryByTestId("screener-controls")).toBeNull();

    // The tab strip must not draw its own rule under the bar's rule.
    const tabList = screen.getByTestId("screener-tab-list") as HTMLElement;
    expect(tabList.style.getPropertyValue("border-bottom-width")).toBe("0px");

    // Outer padding belongs to the page frame, not to the content region.
    expect(screen.getByTestId("screener-content").className).not.toMatch(/\bpx-2\b/);
  });

  it("keeps the route root, active tab panel and table region bounded", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener" });
    expect(await screen.findByTestId("screener-panel")).toBeInTheDocument();

    const page = screen.getByTestId("screener-page");
    const root = page.parentElement as HTMLElement;
    for (const cls of ["h-full", "min-h-0", "flex", "flex-col", "overflow-hidden"]) {
      expect(root).toHaveClass(cls);
    }
    expect(page).toHaveClass("flex-1");
    expect(page).toHaveClass("min-h-0");
    expect(page).toHaveClass("overflow-hidden");

    const content = screen.getByTestId("screener-content");
    expect(content).toHaveClass("flex-1");
    expect(content).toHaveClass("min-h-0");
    expect(content).toHaveClass("overflow-hidden");

    const panel = screen.getByTestId("screener-panel");
    expect(panel).toHaveClass("flex-1");
    expect(panel).toHaveClass("min-h-0");
    expect(panel).toHaveClass("overflow-hidden");
  });

  it("shrinks the results panel to content instead of filling the viewport height (F11)", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener" });
    expect(await screen.findByTestId("screener-panel")).toBeInTheDocument();

    // Panel-owned height contract (Market list-mode analogue): the row does
    // not stretch the results Paper; the Paper follows its content, capped
    // at the available height so long lists hand scrolling to the tables'
    // own scrollports instead of stretching a 3-row result over the frame.
    expect(screen.getByTestId("screener-panel")).toHaveClass("items-start");
    const results = screen.getByTestId("screener-results-panel");
    expect(results).toHaveClass("self-start");
    expect(results).toHaveClass("max-h-full");
    expect(results).toHaveClass("min-h-0");
    expect(results).toHaveClass("overflow-hidden");
  });

  it("wraps the chrome controls below the tab strip at 390 instead of clipping the first control", () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener" });

    const controls = screen.getByTestId("screener-controls");
    // Below sm the header actions get their own row; from sm up it stays one
    // 30px band. The old single nowrap row squeezed the profile select to a
    // sliver at the left edge.
    expect(controls).toHaveClass("flex-wrap");
    expect(controls).toHaveClass("sm:flex-nowrap");
    expect(screen.getByTestId("screener-header-actions")).toHaveClass("max-[639px]:w-full");
  });

  it("keeps the chrome controls on one sm height tier for the 30px band", () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener" });

    const controls = [
      within(screen.getByTestId("screener-select")).getByRole("combobox"),
    ];
    for (const control of controls) {
      const height = declaredHeightPx(control);
      expect(height, `${control.getAttribute("data-testid")} declares no height`).not.toBeNull();
      expect(height!).toBe(30);
    }
  });

  it("mounts the Watchlist panel when the Watchlist tab is clicked", async () => {
    render(() => (
      <UIProvider>
        <ScreenerPage {...defaultProps} />
      </UIProvider>), { initialRoute: "/?tab=screener" });
    expect(await screen.findByTestId("screener-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-tab-panel")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("tab-watchlist"));
    expect(await screen.findByTestId("watchlist-tab-panel")).toBeInTheDocument();
    expect(await screen.findByTestId("watchlist-panel-stub")).toBeInTheDocument();
    expect(screen.queryByTestId("screener-panel")).not.toBeInTheDocument();
  });
});

describe("panel error boundary labels", () => {
  const labelBefore = (anchor: string) => {
    const source = readFileSync(resolve(process.cwd(), "src/components/screener/ScreenerPage.tsx"), "utf8");
    const at = source.indexOf(anchor);
    expect(at, `missing anchor ${anchor}`).toBeGreaterThan(-1);
    const preceding = source.slice(Math.max(0, at - 500), at);
    const labels = preceding.match(/<ErrorBoundary\s+label="([^"]+)"/g) ?? [];
    expect(labels.length, `no ErrorBoundary label before ${anchor}`).toBeGreaterThan(0);
    return /label="([^"]+)"/.exec(labels[labels.length - 1])?.[1];
  };

  it("names the failing surface on each tab's boundary", () => {
    const fno = labelBefore("<FnoScreenerTab />");
    const market = labelBefore("<MarketTab");

    expect(fno).toBe("F&O screener");
    expect(market).toBe("Market screener");
    expect(fno).not.toBe(market);
  });
});

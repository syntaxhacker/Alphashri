// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@solidjs/testing-library";
import { batch, createSignal, type JSX } from "solid-js";
import { UIProvider } from "@/ui";

vi.setConfig({ testTimeout: 15000 });

// MarketScreenerPanel calls useNavigate; render has no Router. Mock it at the
// module edge while preserving the rest of the router's exports.
vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useNavigate: () => vi.fn() };
});

import { MarketScreenerPage } from "./MarketScreenerPage";
import { isLiveUniverse, useMarketSnapshotSolid } from "../../components/market/useMarketSnapshotSolid";
import type { MarketRow } from "../../types/marketScreener";
import type { UseMarketSnapshotResult } from "../../components/market/useMarketSnapshotSolid";
import { defaultMarketConfig, serializeMarketConfig } from "../../components/market/useMarketConfig";
import { getUserConfig, putUserConfig, deleteUserConfig } from "../../api/userConfigs";

const marketMocks = vi.hoisted(() => ({
  isLiveUniverse: vi.fn(() => true),
}));

vi.mock("../../components/market/useMarketSnapshotSolid", () => ({
  // Literal mirrors MARKET_LIVE_POLL_MS in useMarketSnapshotSolid.ts (2_000); sync mock factory.
  MARKET_LIVE_POLL_MS: 2_000,
  MARKET_SAFETY_POLL_WHEN_HEALTHY_MS: 60_000,
  useMarketSnapshotSolid: vi.fn(),
  isLiveUniverse: marketMocks.isLiveUniverse,
}));

const mockUseMarketSnapshot = vi.mocked(useMarketSnapshotSolid);
const mockIsLiveUniverse = vi.mocked(isLiveUniverse);

// Extra universes borrow hub entries; the real hub would open a network poll
// (ECONNREFUSED in CI, where no dev API answers). Same inert entry as the
// panel suite.
vi.mock("../../components/window/panels/marketSnapshotHub", () => ({
  acquireMarketSnapshot: vi.fn(() => ({
    hook: {
      snapshot: () => null,
      rows: () => [],
      total: () => 0,
      updateMode: () => null,
      asOf: () => null,
      isLoading: () => false,
      error: () => null,
      refresh: vi.fn(),
      lastUpdated: () => null,
      stale: () => false,
      ageSec: () => null,
      warming: () => false,
      snapshotVersion: () => null,
      applyExternalFrame: () => false,
    },
    refs: 1,
    dispose: vi.fn(),
    streamHealthy: () => false,
    streamVersion: () => null,
  })),
  releaseMarketSnapshot: vi.fn(),
  marketSnapshotStreamState: () => ({ healthy: () => false, version: () => null }),
}));

const mockLookupPatterns = vi.hoisted(() => vi.fn());
vi.mock("../../api/patternLookup", () => ({
  PATTERN_LOOKUP_MAX_SYMBOLS: 500,
  lookupPatterns: mockLookupPatterns,
}));


vi.mock("../../api/userConfigs", () => ({
  getUserConfig: vi.fn(),
  putUserConfig: vi.fn(),
  deleteUserConfig: vi.fn(),
  UserConfigError: class UserConfigError extends Error {
    status = 0;
    code = "";
    payload = undefined;
  },
}));
const mockGetUserConfig = vi.mocked(getUserConfig);
const mockPutUserConfig = vi.mocked(putUserConfig);
const mockDeleteUserConfig = vi.mocked(deleteUserConfig);

vi.mock("../../utils/loadEcharts", () => {
  const chart = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(), on: vi.fn() };
  return { loadEcharts: vi.fn(async () => ({ init: vi.fn(() => chart) })) };
});

function row(symbol: string, overrides: Partial<MarketRow> = {}): MarketRow {
  return {
    symbol,
    name: `${symbol} Ltd`,
    sector: "IT",
    exchange: "NSE",
    close: 100,
    change: 1,
    relativeVolume: 1.0,
    marketCapCr: 1000,
    capTier: "mid",
    rsi: 50,
    adx: 20,
    sma20: 90,
    sma50: 85,
    sma200: 70,
    perfW: 1,
    perf1m: 2,
    high52w: 120,
    low52w: 60,
    pos52w: 66,
    peRatio: null,
    pbRatio: null,
    dividendYield: null,
    roe: null,
    psRatio: null,
    fcfYield: null,
    revenue: null,
    netIncome: null,
    debtToEquity: null,
    currentRatio: null,
    grossMargin: null,
    operatingMargin: null,
    revYoy: null,
    epsYoy: null,
    volume: null,
    avgVolume: null,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: null,
    to52wHighPct: null,
    from52wLowPct: null,
    rangeVsAtr: null,
    fno: false,
    etf: false,
    ...overrides,
  };
}

const ROWS: MarketRow[] = [
  row("RELIANCE", {
    name: "Reliance Industries",
    sector: "Energy",
    close: 2946,
    change: 0.82,
    relativeVolume: 1.4,
    marketCapCr: 199000,
    capTier: "large",
    rsi: 61,
    fno: true,
    pos52w: 95,
  }),
  row("MPHASIS", {
    name: "Mphasis Ltd",
    sector: "IT",
    close: 2450,
    change: -1.2,
    relativeVolume: 0.9,
    marketCapCr: 46500,
    capTier: "mid",
    rsi: 45,
    fno: true,
    pos52w: 40,
  }),
  row("SMALLCO", {
    name: "Smallco Pharma",
    sector: "Pharma",
    close: 80,
    change: -3.1,
    relativeVolume: 3.2,
    marketCapCr: 750,
    capTier: "small",
    rsi: 32,
    sma20: 90,
    sma50: 95,
    sma200: 110,
    pos52w: 12,
  }),
];

/**
 * The mocked snapshot hook emulates the backend: it applies the panel's
 * captured `buildSnapshotFilterParams` output (handed to the hook through
 * its `filters` accessor) to the fixture rows the way the server would
 * (bounds fail closed on missing values), so page tests assert
 * chips/counts/rows against server-filtered rows — there is no
 * client-side row filter left to exercise (MarketScreenerPanel sends
 * every bound as a snapshot param; cf. MarketScreenerPanel.test.tsx).
 */
function latestSnapshotFilterParams(): Record<string, string> | undefined {
  for (let i = mockUseMarketSnapshot.mock.calls.length - 1; i >= 0; i -= 1) {
    const candidate = (
      mockUseMarketSnapshot.mock.calls[i][1] as { filters?: unknown } | undefined
    )?.filters;
    if (typeof candidate === "function") {
      return (candidate as () => Record<string, string>)();
    }
  }
  return undefined;
}

function applySnapshotParams(
  rows: MarketRow[],
  params: Record<string, string>,
): MarketRow[] {
  const num = (key: string): number | null =>
    params[key] != null && Number.isFinite(Number(params[key])) ? Number(params[key]) : null;
  const inRange = (
    value: number | null | undefined,
    lo: number | null,
    hi: number | null,
  ): boolean => {
    if (lo === null && hi === null) return true;
    if (value == null || !Number.isFinite(value)) return false;
    return (lo === null || value >= lo) && (hi === null || value <= hi);
  };
  const q = params.q?.toLowerCase();
  const capTiers = params.cap_tiers?.split(",").filter(Boolean);
  const sectors = params.sectors?.split(",").filter(Boolean);
  const symbols = params.symbols?.split(",").filter(Boolean).map((s) => s.toUpperCase());
  return rows.filter((r) => {
    if (symbols && !symbols.includes(r.symbol.toUpperCase())) return false;
    if (q && !`${r.symbol} ${r.name} ${r.sector ?? ""}`.toLowerCase().includes(q)) return false;
    if (capTiers && !capTiers.includes((r.capTier ?? "").toLowerCase())) return false;
    if (sectors && !sectors.includes(r.sector ?? "")) return false;
    if (!inRange(r.close, num("price_min"), num("price_max"))) return false;
    if (!inRange(r.change, num("change_min"), num("change_max"))) return false;
    if (!inRange(r.marketCapCr, num("mcap_min"), num("mcap_max"))) return false;
    if (!inRange(r.rsi, num("rsi_min"), num("rsi_max"))) return false;
    if (!inRange(r.relativeVolume, num("relvol_min"), num("relvol_max"))) return false;
    if (params.fno_only === "true" && !r.fno) return false;
    return true;
  });
}

function hookResult(overrides: Partial<UseMarketSnapshotResult> = {}): UseMarketSnapshotResult {
  const snapshot = {
    asOf: new Date().toISOString(),
    universe: "all_equity" as const,
    total: ROWS.length,
    updateMode: "streaming" as const,
    rows: ROWS,
  };
  return {
    snapshot: () => snapshot,
    // Server-filtered fixture rows (see applySnapshotParams above); the
    // denominator stays the unfiltered total via `total`/`snapshot.total`.
    rows: () => {
      const params = latestSnapshotFilterParams();
      return params ? applySnapshotParams(ROWS, params) : ROWS;
    },
    total: () => ROWS.length,
    updateMode: () => "streaming",
    asOf: () => new Date().toISOString(),
    isLoading: () => false,
    error: () => null,
    refresh: vi.fn(),
    lastUpdated: () => new Date().toISOString(),
    stale: () => false,
    ageSec: () => null,
    warming: () => false,
    snapshotVersion: () => null,
    applyExternalFrame: () => false,
    ...overrides,
  };
}

function r(jsx: () => JSX.Element) {
  return render(() => <UIProvider>{jsx()}</UIProvider>);
}

const universeRoot = () => screen.getByTestId("market-universe-select");
const universeInput = () => universeRoot().querySelector("input") as HTMLInputElement;
const universeListbox = () =>
  document.getElementById(universeInput().getAttribute("aria-controls") ?? "") as HTMLElement | null;
const universeOptionLabels = () =>
  [...(universeListbox()?.querySelectorAll('[role="option"]') ?? [])].map(
    (option) => option.textContent?.trim() ?? "",
  );
const universeTagLabels = () =>
  [...universeRoot().querySelectorAll('[data-part="multiselect-tag"]')].map(
    (tag) => tag.querySelector("span")?.textContent ?? "",
  );

function fullUniverseLabel(short: string): string {
  const labels = universeOptionLabels();
  return labels.find((label) => label === short) ??
    labels.find((label) => label.split(" · ").pop() === short) ??
    short;
}

function optionFor(label: string): HTMLElement {
  const option = [
    ...(universeListbox()?.querySelectorAll<HTMLElement>('[role="option"]') ?? []),
  ].find((candidate) => (candidate.textContent?.trim() ?? "") === label);
  if (!option) throw new Error(`No universe option ${label}`);
  return option;
}

/** Batches add-then-remove so effects only see the final selection. */
function setUniverses(shorts: string[]) {
  fireEvent.focus(universeInput());
  const wanted = shorts.map(fullUniverseLabel);
  const current = universeTagLabels();
  const toggles = [
    ...wanted.filter((label) => !current.includes(label)),
    ...universeOptionLabels().filter(
      (label) => current.includes(label) && !wanted.includes(label),
    ),
  ];
  batch(() => {
    for (const label of toggles) {
      // The option row is the widget (its inner checkbox was removed for
      // nested-interactive a11y), so click the option itself.
      fireEvent.click(optionFor(label));
    }
  });
  fireEvent.keyDown(universeInput(), { key: "Escape" });
}

function chooseUniverse(label: string) {
  setUniverses([label]);
}

afterEach(cleanup);
afterEach(() => window.history.replaceState({}, "", "/screener"));

beforeEach(() => {
  vi.clearAllMocks();
  mockIsLiveUniverse.mockReturnValue(true);
  mockUseMarketSnapshot.mockReturnValue(hookResult());
  mockLookupPatterns.mockResolvedValue({
    timeframe: "1D",
    session: "2026-11-16",
    source: "stored",
    data_through: "2026-11-14",
    items: [],
  });
  // Pin the rail open: with no saved preference the panel defaults to a
  // collapsed rail (main-column-first), which would unmount the controls
  // the interaction tests drive. The collapse test below overrides this
  // stub with an unset preference to assert that default.
  mockGetUserConfig.mockResolvedValue({
    scope: "market.filters",
    version: 1,
    saved: true,
    updated_at: "2026-11-15T09:41:22.192Z",
    config: serializeMarketConfig({ ...defaultMarketConfig(), railCollapsed: false }),
  });
  mockPutUserConfig.mockImplementation(async (_scope, config) => ({
    scope: "market.filters",
    version: 1,
    saved: true,
    updated_at: "2026-11-15T09:41:22.192Z",
    config,
  }));
  mockDeleteUserConfig.mockResolvedValue({ scope: "market.filters", deleted: true });
});

describe("MarketScreenerPage", () => {
  test("renders the market screener shell with rows", () => {
    r(() => <MarketScreenerPage />);
    expect(screen.getByTestId("market-screener")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-SMALLCO")).toBeInTheDocument();
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("3 / 3");
    expect(screen.getByTestId("market-mode-badge")).toHaveTextContent("Live");
    expect(screen.getByTestId("market-grid")).toHaveAttribute("aria-label", "Market screener results");
  });

  test("loading state shows the skeleton and no rows", () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ isLoading: () => true, rows: () => [], total: () => 0, snapshot: () => null }),
    );
    r(() => <MarketScreenerPage />);
    expect(screen.getByTestId("market-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("market-grid")).not.toBeInTheDocument();
  });

  // Mirror the backend contract in the mock: the snapshot hook receives the
  // panel's filter params as `sectors=<csv>` and returns only matching rows.
  function mockSectorFilteringSnapshot() {
    mockUseMarketSnapshot.mockImplementation((_universe, options) => {
      const rowsFor = () => {
        const csv = options?.filters?.().sectors;
        if (!csv) return ROWS;
        const wanted = csv.split(",").map((s) => s.trim()).filter(Boolean);
        return wanted.length > 0 ? ROWS.filter((row) => wanted.includes(row.sector)) : ROWS;
      };
      // Like the real payload, the `sectors` facet describes the universe
      // before filtering (the default fixture snapshot omits it, which makes
      // the panel derive facets from the already-filtered rows instead).
      return hookResult({
        rows: rowsFor,
        snapshot: () => ({
          asOf: new Date().toISOString(),
          universe: "all_equity",
          total: ROWS.length,
          updateMode: "streaming",
          rows: ROWS,
          sectors: [...new Set(ROWS.map((r) => r.sector).filter(Boolean))],
        }),
      });
    });
  }

  test("initialSector drills the screener into that sector's stocks", async () => {
    mockSectorFilteringSnapshot();
    r(() => <MarketScreenerPage initialSector="Energy" />);
    await waitFor(() => expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument());
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-row-SMALLCO")).not.toBeInTheDocument();
  });

  test("initialSector matches case-insensitively", async () => {
    mockSectorFilteringSnapshot();
    r(() => <MarketScreenerPage initialSector="energy" />);
    await waitFor(() => expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument());
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
  });

  test("unknown initialSector is ignored silently (market view unfiltered)", async () => {
    mockSectorFilteringSnapshot();
    r(() => <MarketScreenerPage initialSector="No Such Sector" />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    expect(screen.queryByTestId("market-active-chips")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-SMALLCO")).toBeInTheDocument();
  });

  // In-page Vis/Tailwind drills change `?sector=` while the panel stays
  // mounted: the page wrapper must forward the new value, not the mount one.
  test("initialSector prop change after mount re-seeds the sector, replacing the previous seed", async () => {
    mockSectorFilteringSnapshot();
    const [sector, setSector] = createSignal<string | undefined>(undefined);
    r(() => <MarketScreenerPage initialSector={sector()} />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    expect(screen.queryByTestId("market-filter-chip-sector:Energy")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();

    setSector("Energy");
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();

    setSector("Pharma");
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Pharma")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("market-filter-chip-sector:Energy")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-row-SMALLCO")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-RELIANCE")).not.toBeInTheDocument();
  });

  // The shell always passes `initialSector` (live router value, `undefined`
  // once `?sector=` is cleared). That explicit `undefined` must win over the
  // raw-URL fallback: falling back would resurrect the just-cleared sector
  // from the pre-navigation URL during the clear flush, so the panel never
  // sees `undefined` and a same-sector re-drill stays dead.
  test("explicitly passed initialSector=undefined wins over the ?sector= URL fallback", async () => {
    mockSectorFilteringSnapshot();
    window.history.replaceState({}, "", "/screener/market?sector=Energy");
    r(() => <MarketScreenerPage initialSector={undefined} />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("market-filter-chip-sector:Energy")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
  });

  test("absent initialSector falls back to the ?sector= URL", async () => {
    mockSectorFilteringSnapshot();
    window.history.replaceState({}, "", "/screener/market?sector=Energy");
    r(() => <MarketScreenerPage />);
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
  });

  test("loading state shows the skeleton and no rows", () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ isLoading: () => true, rows: () => [], total: () => 0, snapshot: () => null }),
    );
    r(() => <MarketScreenerPage />);
    expect(screen.getByTestId("market-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("market-grid")).not.toBeInTheDocument();
  });

  test("error state shows the panel and retry calls refresh", async () => {
    const refresh = vi.fn();
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({
        error: () => new Error("snapshot 503"),
        rows: () => [],
        total: () => 0,
        snapshot: () => null,
        refresh,
      }),
    );
    r(() => <MarketScreenerPage />);
    await waitFor(() => expect(screen.getByTestId("market-error")).toBeInTheDocument());
    expect(screen.getByTestId("market-error-message")).toHaveTextContent("snapshot 503");
    fireEvent.click(screen.getByTestId("market-retry"));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("refresh failure with cached rows shows a banner and keeps the grid", async () => {
    const refresh = vi.fn();
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ error: () => new Error("refresh 503"), refresh }),
    );
    r(() => <MarketScreenerPage />);
    expect(screen.getByTestId("market-error-banner")).toBeInTheDocument();
    expect(screen.getByTestId("market-error-banner-message")).toHaveTextContent("refresh 503");
    expect(screen.getByTestId("market-grid")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-error")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("market-error-banner-retry"));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("switching universe keeps unit-neutral filters but clears search", async () => {
    r(() => <MarketScreenerPage />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    const rsiInput = screen
      .getByTestId("market-filter-rsi-min")
      .querySelector("input") as HTMLInputElement;
    fireEvent.input(rsiInput, { target: { value: "58" } });
    fireEvent.input(screen.getByTestId("market-search"), { target: { value: "reliance" } });
    // Search chip precedes RSI in builder order — first inline (§8.3).
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-search")).toBeInTheDocument(),
    );
    chooseUniverse("F&O");
    await waitFor(() => expect(mockUseMarketSnapshot.mock.calls.at(0)?.[0]()).toBe("nse_fo"));
    expect(screen.getByTestId("market-filter-chip-rsi")).toBeInTheDocument();
    expect(screen.queryByTestId("market-filter-chip-search")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-search")).toHaveValue("");
    expect(
      (screen.getByTestId("market-filter-rsi-min").querySelector("input") as HTMLInputElement).value,
    ).toBe("58");
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 3");
  });

  test("RSI filter reduces the rows and updates the count + chip", async () => {
    r(() => <MarketScreenerPage />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    const input = screen
      .getByTestId("market-filter-rsi-min")
      .querySelector("input") as HTMLInputElement;
    fireEvent.input(input, { target: { value: "58" } });
    await waitFor(() =>
      expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-SMALLCO")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 3");
    expect(screen.getByTestId("market-filter-chip-rsi")).toBeInTheDocument();
  });

  test("cap tier + RSI combined filters narrow to zero rows and reset restores", async () => {
    r(() => <MarketScreenerPage />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    const input = screen
      .getByTestId("market-filter-rsi-min")
      .querySelector("input") as HTMLInputElement;
    fireEvent.input(input, { target: { value: "58" } });
    fireEvent.click(screen.getByTestId("market-cap-mid"));
    await waitFor(() =>
      expect(screen.getByText("No rows match the current filters")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-filter-chip-capTier:mid")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("market-empty-reset"));
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-SMALLCO")).toBeInTheDocument();
    expect(screen.queryByTestId("market-filter-chip-rsi")).not.toBeInTheDocument();
  });

  test("search narrows rows via the deferred query", async () => {
    r(() => <MarketScreenerPage />);
    fireEvent.input(screen.getByTestId("market-search"), { target: { value: "reliance" } });
    await waitFor(() =>
      expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 3");
    expect(screen.getByTestId("market-filter-chip-search")).toBeInTheDocument();
  });

  test("removing the search chip restores the rows", async () => {
    r(() => <MarketScreenerPage />);
    fireEvent.input(screen.getByTestId("market-search"), { target: { value: "reliance" } });
    await waitFor(() =>
      expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("market-filter-chip-search"));
    await waitFor(() => expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument());
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("3 / 3");
  });

  test("reset button clears filters and search", async () => {
    r(() => <MarketScreenerPage />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    const input = screen
      .getByTestId("market-filter-rsi-min")
      .querySelector("input") as HTMLInputElement;
    fireEvent.input(input, { target: { value: "58" } });
    fireEvent.input(screen.getByTestId("market-search"), { target: { value: "reliance" } });
    // Search chip precedes RSI in builder order — first inline (§8.3).
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-search")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("market-reset"));
    await waitFor(() =>
      expect(screen.getByTestId("market-result-count")).toHaveTextContent("3 / 3"),
    );
    expect(screen.queryByTestId("market-filter-chip-rsi")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-filter-chip-search")).not.toBeInTheDocument();
  });

  test("universe select drives useMarketSnapshot", async () => {
    r(() => <MarketScreenerPage />);
    chooseUniverse("F&O");
    const call = mockUseMarketSnapshot.mock.calls.at(0)?.[0];
    expect(typeof call).toBe("function");
    expect((call as unknown as () => string)()).toBe("nse_fo");
  });

  test("?universe= restores a single universe (backward compatible)", async () => {
    window.history.replaceState({}, "", "/screener?universe=nifty50");
    r(() => <MarketScreenerPage />);
    await waitFor(() => expect(universeTagLabels()).toEqual(["India · Nifty 50"]));
    expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("nifty50");
  });

  test("?universe= accepts a comma list, keeps order and drops unknown ids", async () => {
    window.history.replaceState({}, "", "/screener?universe=bogus,us_sp500,nifty50");
    r(() => <MarketScreenerPage />);
    await waitFor(() =>
      expect(universeTagLabels()).toEqual(["USA · S&P 500", "India · Nifty 50"]),
    );
    expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("us_sp500");
  });

  test("an empty ?universe= falls back to the All NSE default", async () => {
    window.history.replaceState({}, "", "/screener?universe=");
    r(() => <MarketScreenerPage />);
    await waitFor(() => expect(universeTagLabels()).toEqual(["India · All NSE"]));
    expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("all_equity");
  });

  test("delayed update mode shows the Delayed badge, not Live", () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ updateMode: () => "delayed_15m" }));
    r(() => <MarketScreenerPage />);
    expect(screen.getByTestId("market-mode-badge")).toHaveTextContent("Delayed");
  });

  test("?view=map (legacy) parses to vis and renders the heatmap", async () => {
    window.history.replaceState({}, "", "/screener?view=map");
    r(() => <MarketScreenerPage />);
    await waitFor(() => expect(screen.getByTestId("market-map-view")).toBeInTheDocument());
    const toggle = screen.getByTestId("market-view-toggle");
    expect(within(toggle).getByText("Vis").closest("button")).toHaveAttribute("aria-pressed", "true");
    expect(within(toggle).queryByText("Map")).not.toBeInTheDocument();
  });

  test("?view=vis works and renders the heatmap", async () => {
    window.history.replaceState({}, "", "/screener?view=vis");
    r(() => <MarketScreenerPage />);
    await waitFor(() => expect(screen.getByTestId("market-map-view")).toBeInTheDocument());
    const toggle = screen.getByTestId("market-view-toggle");
    expect(within(toggle).getByText("Vis").closest("button")).toHaveAttribute("aria-pressed", "true");
  });

  test("row click selects it (selected styling hook fires without crashing)", async () => {
    r(() => <MarketScreenerPage />);
    fireEvent.click(screen.getByTestId("market-row-RELIANCE"));
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
  });

  test("rail collapse hides the rail panel", async () => {
    // No saved preference: the rail starts collapsed by default (main column
    // first) — the toggle is the way in.
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: false,
      updated_at: null,
      config: serializeMarketConfig(defaultMarketConfig()),
    });
    r(() => <MarketScreenerPage />);
    await waitFor(() =>
      expect(screen.getByTestId("market-content-row")).toHaveAttribute(
        "data-rail-state",
        "collapsed",
      ),
    );
    expect(screen.queryByTestId("market-rail-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-rail-toggle")).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(screen.getByTestId("market-rail-toggle"));
    expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("market-rail-collapse"));
    expect(screen.queryByTestId("market-rail-panel")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("market-rail-toggle"));
    expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument();
  });
});

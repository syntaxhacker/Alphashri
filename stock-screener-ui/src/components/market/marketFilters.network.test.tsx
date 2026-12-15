// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, cleanup, waitFor, within } from "@solidjs/testing-library";
import { createComponent, type JSX } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { UIProvider } from "@/ui";
import { MarketScreenerPanel } from "./MarketScreenerPanel";
import { useMarketSnapshotSolid } from "./useMarketSnapshotSolid";
import { valueScan } from "../../api/valueScan";
import { getUserConfig, putUserConfig, deleteUserConfig } from "../../api/userConfigs";
import { defaultMarketConfig, serializeMarketConfig } from "./useMarketConfig";
import { buildSnapshotFilterParams, defaultMarketFilters } from "./marketFilters";
import type { MarketRow } from "../../types/marketScreener";

vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("./useMarketSnapshotSolid", () => ({
  // Literal mirrors MARKET_LIVE_POLL_MS in useMarketSnapshotSolid.ts (2_000); sync mock factory.
  MARKET_LIVE_POLL_MS: 2_000,
  MARKET_SAFETY_POLL_WHEN_HEALTHY_MS: 60_000,
  useMarketSnapshotSolid: vi.fn(),
  isLiveUniverse: () => true,
}));
vi.mock("../../api/valueScan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/valueScan")>();
  return { ...actual, valueScan: vi.fn() };
});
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
const mockLookupPatterns = vi.hoisted(() => vi.fn());
vi.mock("../../api/patternLookup", () => ({
  PATTERN_LOOKUP_MAX_SYMBOLS: 500,
  lookupPatterns: mockLookupPatterns,
}));
vi.mock("../../utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({
    init: vi.fn(() => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(), on: vi.fn() })),
  })),
}));

const mockUseMarketSnapshot = vi.mocked(useMarketSnapshotSolid);
const mockValueScan = vi.mocked(valueScan);
const mockGetUserConfig = vi.mocked(getUserConfig);
const mockPutUserConfig = vi.mocked(putUserConfig);
const mockDeleteUserConfig = vi.mocked(deleteUserConfig);

function row(symbol: string, overrides: Partial<MarketRow> = {}): MarketRow {
  return {
    symbol,
    name: `${symbol} Ltd`,
    sector: "IT",
    exchange: "NSE",
    close: 100,
    change: 1,
    relativeVolume: 1,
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
  row("CHEAP", {
    close: 80,
    marketCapCr: 1000,
    capTier: "mid",
    sector: "IT",
    peRatio: 12,
    pct: { pe: 0.2, roe: 0.8, de: 0.25 },
  }),
  row("PRICEY", {
    close: 300,
    marketCapCr: 9000,
    capTier: "large",
    sector: "Energy",
    peRatio: 40,
    pct: { pe: 0.9, roe: 0.1, de: 0.8 },
  }),
];

/**
 * Server emulation for the mocked hook: the panel hands its
 * `buildSnapshotFilterParams` output to the hook through the filters
 * accessor, and the rows it returns are the fixture frame filtered by those
 * params — the way the backend snapshot answers. Bounds fail closed on a
 * missing value. Facets (sectors, cap-tier counts, total-before-filter) and
 * `aggregates.breadth` always describe the full pre-filter frame.
 */
function applySnapshotParams(
  rows: MarketRow[],
  params: Record<string, string>,
): MarketRow[] {
  if (Object.keys(params).length === 0) return rows;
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
  const pctGate = (
    r: MarketRow,
    key: "pe" | "roe" | "de",
    bound: number | null,
    direction: "min" | "max",
  ): boolean => {
    if (bound === null) return true;
    if (r.pctAvail?.[key] === false) return true;
    const v = r.pct?.[key];
    if (v === undefined || !Number.isFinite(v)) return false;
    return direction === "max" ? v <= bound : v >= bound;
  };
  const q = params.q?.toLowerCase();
  const capTiers = params.cap_tiers?.split(",").filter(Boolean);
  const sectors = params.sectors?.split(",").filter(Boolean);
  return rows.filter((r) => {
    if (q && !`${r.symbol} ${r.name} ${r.sector ?? ""}`.toLowerCase().includes(q)) return false;
    if (capTiers && !capTiers.includes((r.capTier ?? "").toLowerCase())) return false;
    if (sectors && !sectors.includes(r.sector ?? "")) return false;
    if (!inRange(r.close, num("price_min"), num("price_max"))) return false;
    if (!inRange(r.change, num("change_min"), num("change_max"))) return false;
    if (!inRange(r.marketCapCr, num("mcap_min"), num("mcap_max"))) return false;
    if (!inRange(r.peRatio, null, num("pe_max"))) return false;
    if (!pctGate(r, "pe", num("pe_pct_max"), "max")) return false;
    if (!pctGate(r, "roe", num("roe_pct_min"), "min")) return false;
    if (!pctGate(r, "de", num("de_pct_max"), "max")) return false;
    return true;
  });
}

/** Backend-style `aggregates.breadth` payload over the full fixture frame. */
function fixtureBreadth(rows: MarketRow[]): Record<string, unknown> {
  const counted = rows.filter((r) => !r.etf);
  const finite = counted.filter((r) => r.change != null && Number.isFinite(r.change));
  const changes = finite.map((r) => r.change as number).sort((a, b) => a - b);
  const coverage = { covered: counted.length, total: counted.length };
  return {
    total: counted.length,
    loadedRows: rows.length,
    etfsExcluded: rows.length - counted.length,
    advances: finite.filter((r) => (r.change as number) > 0).length,
    declines: finite.filter((r) => (r.change as number) < 0).length,
    unchanged: finite.filter((r) => r.change === 0).length,
    newHighs: counted.filter(
      (r) => r.close != null && r.high52w != null && r.close >= r.high52w,
    ).length,
    newLows: counted.filter(
      (r) => r.close != null && r.low52w != null && r.close <= r.low52w,
    ).length,
    avgChange: changes.length
      ? changes.reduce((sum, v) => sum + v, 0) / changes.length
      : null,
    medianChange: changes.length ? changes[Math.floor(changes.length / 2)] : null,
    upVolumeCount: 0,
    downVolumeCount: 0,
    coverages: { change: coverage, high52: coverage, low52: coverage, volume: coverage },
  };
}

/** The params the panel most recently handed the hook through its accessor. */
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

function r(jsx: () => JSX.Element) {
  return render(() => createComponent(UIProvider, { children: jsx() }));
}

async function mountPanel() {
  r(() => <MarketScreenerPanel />);
  await waitFor(() => expect(mockLookupPatterns).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument(), {
    timeout: 5000,
  });
}

function setRangeNumber(testId: string, value: string) {
  const input = within(screen.getByTestId(testId)).getByRole("spinbutton") as HTMLInputElement;
  input.value = value;
  fireEvent.input(input);
}

function openValueGallery() {
  fireEvent.click(screen.getByTestId("market-value-toggle"));
}

function setGalleryBound(key: string, value: string) {
  fireEvent.input(screen.getByTestId(`market-filter-${key}-input`), {
    target: { value },
  });
}

async function selectSector(sector: string) {
  fireEvent.click(screen.getByTestId("market-filter-sector-trigger"));
  fireEvent.click(await screen.findByTestId(`market-filter-sector-leaf-${sector}`));
}

function visibleRowOrder(): string[] {
  return screen
    .getAllByTestId(/^market-row-/)
    .map((el) => el.getAttribute("data-testid") ?? "");
}

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState({}, "", "/");
  const asOf = "2026-11-17T10:00:00+05:30";
  mockUseMarketSnapshot.mockImplementation((_universe, options) => {
    const filtersAccessor = (
      options as { filters?: () => Record<string, string> } | undefined
    )?.filters;
    const filteredRows = () => applySnapshotParams(ROWS, filtersAccessor?.() ?? {});
    return {
      snapshot: () => ({
        asOf,
        universe: "all_equity",
        total: filteredRows().length,
        updateMode: "streaming",
        rows: filteredRows(),
        totalBeforeFilter: ROWS.length,
        sectors: ["Energy", "IT"],
        capTierCounts: { large: 1, mid: 1 },
        aggregates: { breadth: fixtureBreadth(ROWS) },
      }),
      rows: filteredRows,
      total: () => filteredRows().length,
      updateMode: () => "streaming",
      asOf: () => asOf,
      isLoading: () => false,
      error: () => null,
      refresh: vi.fn(),
      lastUpdated: () => asOf,
      stale: () => false,
      ageSec: () => null,
      warming: () => false,
      snapshotVersion: () => null,
      applyExternalFrame: () => false,
    } as never;
  });
  mockValueScan.mockResolvedValue({
    market: "india",
    currency: "INR",
    as_of: "2026-11-17T10:00:00+05:30",
    scanned: 500,
    matched: 0,
    fields_complete: true,
    filters_applied: {},
    warnings: [],
    rows: [],
    sectors: [],
  } as never);
  mockLookupPatterns.mockResolvedValue({
    timeframe: "1D",
    session: "2026-11-16",
    source: "stored",
    data_through: "2026-11-14",
    items: [],
  });
  // Pin the rail open: with no saved preference the panel defaults to a
  // collapsed rail (main-column-first), which would unmount the controls
  // these tests drive.
  mockGetUserConfig.mockResolvedValue({
    scope: "market.filters",
    version: 1,
    saved: true,
    updated_at: "2026-11-15T09:41:22.192Z",
    config: serializeMarketConfig({ ...defaultMarketConfig(), railCollapsed: false }),
  } as never);
  mockPutUserConfig.mockImplementation(async (_scope, config) => ({
    scope: "market.filters",
    version: 1,
    saved: true,
    updated_at: "2026-11-15T09:41:22.192Z",
    config,
  }) as never);
  mockDeleteUserConfig.mockResolvedValue({ scope: "market.filters", deleted: true } as never);
});

describe("snapshot filter params at the hook boundary", () => {
  test("a PE bound typed in the value gallery reaches the hook as pe_max", async () => {
    await mountPanel();
    expect(latestSnapshotFilterParams()).toEqual({});

    openValueGallery();
    setGalleryBound("peMax", "18");

    await waitFor(() => expect(latestSnapshotFilterParams()).toEqual({ pe_max: "18" }));
    expect(latestSnapshotFilterParams()).toEqual(
      buildSnapshotFilterParams({ ...defaultMarketFilters(), peMax: 18 }, "all_equity"),
    );
    // The server-filtered frame the hook returns narrows to the cheap row.
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 2");
    expect(screen.getByTestId("market-row-CHEAP")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-PRICEY")).toBeNull();
  });

  test("price and day-change rail bounds reach the hook as price_min/change_min", async () => {
    await mountPanel();

    setRangeNumber("market-filter-price-min", "100");
    setRangeNumber("market-filter-day-min", "-2");

    await waitFor(() =>
      expect(latestSnapshotFilterParams()).toEqual({ price_min: "100", change_min: "-2" }),
    );
    expect(latestSnapshotFilterParams()).toEqual(
      buildSnapshotFilterParams(
        { ...defaultMarketFilters(), priceMin: 100, dayChangeMin: -2 },
        "all_equity",
      ),
    );
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 2");
    expect(screen.getByTestId("market-row-PRICEY")).toBeInTheDocument();
  });

  test("a sector-percentile bound reaches the hook as pe_pct_max", async () => {
    await mountPanel();

    openValueGallery();
    setGalleryBound("pePctMax", "0.35");

    await waitFor(() => expect(latestSnapshotFilterParams()).toEqual({ pe_pct_max: "0.35" }));
    expect(latestSnapshotFilterParams()).toEqual(
      buildSnapshotFilterParams({ ...defaultMarketFilters(), pePctMax: 0.35 }, "all_equity"),
    );
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 2");
    expect(screen.getByTestId("market-row-CHEAP")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-PRICEY")).toBeNull();
  });

  test("a cap-tier checkbox reaches the hook as cap_tiers", async () => {
    await mountPanel();

    fireEvent.click(screen.getByTestId("market-cap-mid"));

    await waitFor(() => expect(latestSnapshotFilterParams()).toEqual({ cap_tiers: "mid" }));
    expect(latestSnapshotFilterParams()).toEqual(
      buildSnapshotFilterParams(
        { ...defaultMarketFilters(), capTiers: new Set(["mid"]) },
        "all_equity",
      ),
    );
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 2");
    expect(screen.getByTestId("market-row-CHEAP")).toBeInTheDocument();
  });

  test("a sector pick reaches the hook as sectors, from the facet list", async () => {
    await mountPanel();

    await selectSector("Energy");

    await waitFor(() => expect(latestSnapshotFilterParams()).toEqual({ sectors: "Energy" }));
    expect(latestSnapshotFilterParams()).toEqual(
      buildSnapshotFilterParams({ ...defaultMarketFilters(), sectors: ["Energy"] }, "all_equity"),
    );
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 2");
    expect(screen.getByTestId("market-row-PRICEY")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-CHEAP")).toBeNull();
  });

  test("search text reaches the hook as q", async () => {
    await mountPanel();

    fireEvent.input(screen.getByTestId("market-search"), { target: { value: "cheap" } });

    await waitFor(() => expect(latestSnapshotFilterParams()).toEqual({ q: "cheap" }));
    expect(latestSnapshotFilterParams()).toEqual(
      buildSnapshotFilterParams({ ...defaultMarketFilters(), search: "cheap" }, "all_equity"),
    );
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 2");
    expect(screen.getByTestId("market-row-CHEAP")).toBeInTheDocument();
  });

  test("Reset returns the hook to the empty-params hub path and the full frame", async () => {
    await mountPanel();

    setRangeNumber("market-filter-price-min", "100");
    fireEvent.input(screen.getByTestId("market-search"), { target: { value: "cheap" } });
    await waitFor(() =>
      expect(latestSnapshotFilterParams()).toEqual({ price_min: "100", q: "cheap" }),
    );

    fireEvent.click(screen.getByTestId("market-reset"));

    await waitFor(() => expect(latestSnapshotFilterParams()).toEqual({}));
    expect(latestSnapshotFilterParams()).toEqual(
      buildSnapshotFilterParams(defaultMarketFilters(), "all_equity"),
    );
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("2 / 2");
    expect(screen.getByTestId("market-row-CHEAP")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-PRICEY")).toBeInTheDocument();
  });

  test("a sort-only header change leaves the hook params entry-equal while rows reorder", async () => {
    await mountPanel();
    const paramsBefore = latestSnapshotFilterParams();
    expect(paramsBefore).toEqual({});
    // Default order is market-cap desc: PRICEY (9000) ahead of CHEAP (1000).
    expect(visibleRowOrder()).toEqual(["market-row-PRICEY", "market-row-CHEAP"]);

    fireEvent.click(screen.getByText("NAME").closest("th")!);

    await waitFor(() =>
      expect(visibleRowOrder()).toEqual(["market-row-CHEAP", "market-row-PRICEY"]),
    );
    // The panel memo rebuilds on the sort write, but the builder excludes
    // sort, so the record at the hook boundary keeps identical entries —
    // the identical-request shape the hook's entry equality keys on.
    expect(latestSnapshotFilterParams()).toEqual(paramsBefore);
    expect(latestSnapshotFilterParams()).toEqual(
      buildSnapshotFilterParams(
        { ...defaultMarketFilters(), sort: "symbol_asc" },
        "all_equity",
      ),
    );
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("2 / 2");
  });

  test("breadth renders aggregates.breadth and is unchanged when a bound narrows the rows", async () => {
    await mountPanel();

    // Both fixture rows advance; the aggregate is pre-filter, so it says 2.
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("2▲");

    openValueGallery();
    setGalleryBound("peMax", "18");

    await waitFor(() => expect(latestSnapshotFilterParams()).toEqual({ pe_max: "18" }));
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 2");
    // The narrowed frame has one advancer, but breadth is the passthrough
    // aggregate over the full snapshot — still 2.
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("2▲");
  });
});

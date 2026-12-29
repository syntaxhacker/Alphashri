// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, cleanup, within, waitFor } from "@solidjs/testing-library";
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { batch, createMemo, createSignal, type Accessor, type JSX } from "solid-js";
import { UIProvider } from "@/ui";
import { MarketScreenerPanel, marketSortToSortEntry, sortEntryToMarketSort } from "./MarketScreenerPanel";
import { valueScan } from "../../api/valueScan";
import { isLiveUniverse, useMarketSnapshotSolid } from "./useMarketSnapshotSolid";
import { getUserConfig, putUserConfig, deleteUserConfig } from "../../api/userConfigs";
import { defaultMarketConfig, serializeMarketConfig, parseMarketConfig } from "./useMarketConfig";
import { buildSnapshotFilterParams, defaultMarketFilters } from "./marketFilters";
import { marketCapOf, marketUniverseOptions } from "../../config/marketUniverses";
import type { MarketRow } from "../../types/marketScreener";
import { ApiError } from "../../api/apiError";
import {
  DEFAULT_MARKET_SIZE_METRIC,
  marketMetricOptions,
} from "./marketTreemap";
import { getPanelSpec } from "../window/panelRegistry";
import { acquireMarketSnapshot } from "../window/panels/marketSnapshotHub";
import type { DockPanelContext } from "../dock/types";
import type { ValueRow, ValueScanResponse } from "../../api/valueScan";
import { SymbolDockContext, type SymbolDockApi } from "../common/symbolDockContext";
import {
  SPOTLIGHT_PENDING_PATCH_KEY,
  storePendingSpotlightPatch,
  type MarketSpotlightOpener,
} from "@/components/search/GlobalSpotlightHost";
import type { SpotlightItem } from "@/components/search/spotlightTypes";

// useNavigate needs a Router; the converted suites mock it at the module edge.
const routerMocks = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useNavigate: () => routerMocks.navigate };
});

const marketMocks = vi.hoisted(() => ({
  isLiveUniverse: vi.fn(() => true),
}));

vi.mock("./useMarketSnapshotSolid", () => ({
  // Literal mirrors MARKET_LIVE_POLL_MS in useMarketSnapshotSolid.ts (2_000); sync mock factory.
  MARKET_LIVE_POLL_MS: 2_000,
  MARKET_SAFETY_POLL_WHEN_HEALTHY_MS: 60_000,
  useMarketSnapshotSolid: vi.fn(),
  isLiveUniverse: marketMocks.isLiveUniverse,
}));

// The panel acquires hub entries for stream lifetime (and one data entry per
// extra universe); the real hub would open live SSE connections + reconnect
// timers that leak across tests and kill the worker. Fake the lifetime surface
// with an inert hook that carries no rows.
vi.mock("../window/panels/marketSnapshotHub", () => ({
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

// The embedded Value view runs its own scan; keep it offline in this suite.
vi.mock("../../api/valueScan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/valueScan")>();
  return { ...actual, valueScan: vi.fn() };
});

// The panel hydrates saved filters on mount; the real client would hit the
// network. Tests that care about the config path override these.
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

const mockValueScan = vi.mocked(valueScan);
const mockGetUserConfig = vi.mocked(getUserConfig);
const mockPutUserConfig = vi.mocked(putUserConfig);
const mockDeleteUserConfig = vi.mocked(deleteUserConfig);

const mockUseMarketSnapshot = vi.mocked(useMarketSnapshotSolid);
const mockIsLiveUniverse = vi.mocked(isLiveUniverse);
const mockAcquireMarketSnapshot = vi.mocked(acquireMarketSnapshot);

const watchlistMocks = vi.hoisted(() => ({ bulkAdd: vi.fn() }));

vi.mock("../../state/watchlistStore", () => ({
  useWatchlistStore: () => ({
    bulkAdd: watchlistMocks.bulkAdd,
    store: { error: null, items: [] },
  }),
}));

const mockLookupPatterns = vi.hoisted(() => vi.fn());
vi.mock("../../api/patternLookup", () => ({
  PATTERN_LOOKUP_MAX_SYMBOLS: 500,
  lookupPatterns: mockLookupPatterns,
}));

// The search box's autocomplete source; tests override the resolved value.
const mockSearchSymbols = vi.hoisted(() => vi.fn());
vi.mock("../../api/symbols", () => ({
  searchSymbols: mockSearchSymbols,
}));

// Spotlight boundary: the palette is stubbed (it renders four fixed apply
// buttons + a close button, each mimicking the real applyAndClose contract of
// onApply-then-onClose), and the data modules are spies with faithful
// defaults. `useSpotlightHotkey`, `spotlightApply` and `spotlightIndex` stay
// real (pure / listener-only) so the wiring under test is the panel's.
const spotlightMocks = vi.hoisted(() => ({
  loadSpotlightCache: vi.fn(() => null),
  saveSpotlightCache: vi.fn(() => true),
  loadRecents: vi.fn(() => [] as Array<Record<string, unknown>>),
  pushRecent: vi.fn((item: Record<string, unknown>) => [item]),
  // Mirrors the real fetchers' USA short-circuit (options.universe === "usa"
  // resolves []/empty Map without fetching).
  fetchSpotlightThemes: vi.fn(
    async (_fetcher?: unknown, options?: { universe?: string | null }) =>
      options?.universe === "usa" ? [] : [{ name: "Defence", memberCount: 1 }],
  ),
  fetchSpotlightThemeMembers: vi.fn(
    async (_fetcher?: unknown, options?: { universe?: string | null }) =>
      options?.universe === "usa"
        ? new Map<string, Set<string>>()
        : new Map<string, Set<string>>([["Defence", new Set(["RELIANCE"])]]),
  ),
  // Per-id members so index A (nifty50 → RELIANCE) and B (sensex → MPHASIS)
  // surface disjoint fixture rows.
  loadSpotlightIndexMembers: vi.fn(async (id: string) =>
    id === "sensex" ? ["MPHASIS"] : ["RELIANCE"],
  ),
  paletteProps: null as null | {
    open: boolean;
    universe: string;
    index: { universe?: string; items?: Array<{ symbol?: string }> } | null;
    recents: Array<{ id?: string }>;
  },
}));

vi.mock("@/components/search/SpotlightPalette", async () => {
  const { Show, createEffect } = await import("solid-js");
  type MockItem = {
    id: string;
    kind: string;
    title: string;
    symbol?: string;
    exchange?: string;
    sector?: string;
    keywords: string;
  };
  const applyButton = (
    props: { onApply: (item: MockItem) => void; onClose: () => void },
    testId: string,
    label: string,
    item: MockItem,
  ) => (
    <button
      type="button"
      data-testid={testId}
      onClick={() => {
        props.onApply(item);
        props.onClose();
      }}
    >
      {label}
    </button>
  );
  return {
    SpotlightPalette: (props: {
      open: boolean;
      universe: "india" | "usa";
      index: { universe?: string; items?: Array<{ symbol?: string }> } | null;
      recents?: Array<{ id?: string }>;
      onClose: () => void;
      onApply: (item: MockItem) => void;
    }) => {
      createEffect(() => {
        spotlightMocks.paletteProps = {
          open: props.open,
          universe: props.universe,
          index: props.index,
          recents: props.recents ?? [],
        };
      });
      return (
        <Show when={props.open}>
          <div data-testid="spotlight-palette-mock">
            {applyButton(props, "spotlight-mock-apply-symbol", "Apply symbol", {
              id: "stock:NSE:RELIANCE",
              kind: "stock",
              title: "Reliance Ltd",
              symbol: "RELIANCE",
              exchange: "NSE",
              keywords: "reliance",
            })}
            {applyButton(props, "spotlight-mock-apply-sector", "Apply sector", {
              id: "sector:IT",
              kind: "sector",
              title: "IT",
              sector: "IT",
              keywords: "it",
            })}
            {applyButton(props, "spotlight-mock-apply-theme", "Apply theme", {
              id: "theme:Defence",
              kind: "theme",
              title: "Defence",
              keywords: "defence",
            })}
            {applyButton(props, "spotlight-mock-apply-index", "Apply index", {
              id: "index:nifty50",
              kind: "index",
              title: "Nifty 50",
              keywords: "nifty 50",
            })}
            {applyButton(props, "spotlight-mock-apply-index-b", "Apply index B", {
              id: "index:sensex",
              kind: "index",
              title: "Sensex",
              keywords: "sensex",
            })}
            <button type="button" data-testid="spotlight-mock-close" onClick={() => props.onClose()}>
              Close
            </button>
          </div>
        </Show>
      );
    },
  };
});

vi.mock("@/components/search/spotlightCache", () => ({
  loadSpotlightCache: spotlightMocks.loadSpotlightCache,
  saveSpotlightCache: spotlightMocks.saveSpotlightCache,
}));

vi.mock("@/components/search/spotlightRecents", () => ({
  loadRecents: spotlightMocks.loadRecents,
  pushRecent: spotlightMocks.pushRecent,
}));

vi.mock("@/components/search/spotlightThemes", () => ({
  fetchSpotlightThemes: spotlightMocks.fetchSpotlightThemes,
  fetchSpotlightThemeMembers: spotlightMocks.fetchSpotlightThemeMembers,
}));

vi.mock("@/config/spotlightIndices", () => ({
  SPOTLIGHT_INDICES: [{ id: "nifty50", title: "Nifty 50", universe: "india", memberCount: 50 }],
  loadSpotlightIndexMembers: spotlightMocks.loadSpotlightIndexMembers,
}));

// Faithful stand-in for the I2 predicate: exact sector match, symbol/name/
// sector substring for the query (mirroring the emulated backend `q` above),
// and exact theme/index membership sets — fail-closed when an active bound's
// membership is still pending (null map/set), matching `surfacedRows`.
vi.mock("@/components/market/surfacedRows", () => ({
  surfacedRows: (
    rows: MarketRow[],
    filters: {
      sectors?: string[];
      themes?: string[];
      indexId?: string | null;
      symbolQuery?: string;
      breadthKind?: "newHighs" | "newLows" | "upVolume" | "downVolume" | null;
    },
    themeMembers?: ReadonlyMap<string, ReadonlySet<string>> | null,
    indexMembers?: ReadonlySet<string> | null,
  ) => {
    let out = rows;
    if (filters.sectors && filters.sectors.length > 0) {
      out = out.filter((r) => filters.sectors!.includes(r.sector ?? ""));
    }
    const q = filters.symbolQuery?.trim().toLowerCase();
    if (q) {
      out = out.filter((r) =>
        `${r.symbol} ${r.name} ${r.sector ?? ""}`.toLowerCase().includes(q),
      );
    }
    if (filters.themes && filters.themes.length > 0) {
      if (!themeMembers) return [];
      const allowed = new Set<string>();
      for (const theme of filters.themes) {
        for (const symbol of themeMembers.get(theme) ?? []) allowed.add(symbol);
      }
      out = out.filter((r) => allowed.has(r.symbol));
    }
    if (filters.indexId) {
      if (!indexMembers) return [];
      out = out.filter((r) => indexMembers.has(r.symbol));
    }
    // Breadth-kind stand-in mirroring the real predicate (backend `_breadth`
    // semantics: close vs the 52W level, signed change + volume >= average).
    if (filters.breadthKind) {
      const kind = filters.breadthKind;
      out = out.filter((r) => {
        const inverted =
          r.high52w != null && r.low52w != null && r.high52w <= r.low52w;
        switch (kind) {
          case "newHighs":
            return (
              (!inverted && r.close != null && r.high52w != null && r.high52w > 0 && r.close >= r.high52w) ||
              (r.to52wHighPct != null && r.to52wHighPct >= 0)
            );
          case "newLows":
            return (
              (!inverted && r.close != null && r.low52w != null && r.low52w > 0 && r.close <= r.low52w) ||
              (r.from52wLowPct != null && r.from52wLowPct <= 0)
            );
          case "upVolume":
            return (
              r.change != null && r.change > 0 &&
              r.volume != null && r.avgVolume != null && r.volume >= r.avgVolume
            );
          case "downVolume":
            return (
              r.change != null && r.change < 0 &&
              r.volume != null && r.avgVolume != null && r.volume >= r.avgVolume
            );
        }
      });
    }
    return out;
  },
}));

// happy-dom has no 2D canvas context: the real treemap's async init can land
// after an unmount and then throws from zrender's dispose. The map's DOM is what
// these tests assert, so the renderer is stubbed out.
const echartsStub = vi.hoisted(() => ({
  chart: { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(), on: vi.fn() },
}));
vi.mock("../../utils/loadEcharts", () => {
  const load = vi.fn(async () => ({ init: vi.fn(() => echartsStub.chart) }));
  return { loadEcharts: load, loadEchartsMini: load };
});

// V1 owns the real ThemeBoard. Stub it here so this suite asserts the wiring
// (option registered, renderer mounted, props/controls handed over) without
// depending on the board's implementation or its own data path.
const themeBoardStub = vi.hoisted(() => ({
  latestProps: null as null | {
    rows?: readonly { symbol: string }[];
    overallRows?: readonly { symbol: string }[];
    onSymbolClick?: (symbol: string) => void;
  },
}));
vi.mock("./ThemeBoard", () => ({
  ThemeBoard: (props: {
    rows?: readonly { symbol: string }[];
    overallRows?: readonly { symbol: string }[];
    onSymbolClick?: (symbol: string) => void;
  }) => {
    themeBoardStub.latestProps = props;
    return <div data-testid="theme-board" />;
  },
}));

// The scatter owns an ECharts instance and the matrix fires a network request.
// This suite asserts registry wiring, so both render as their identity node.
vi.mock("./RsiAdxScatterView", () => ({
  RsiAdxScatterView: () => <div data-testid="rsi-adx-view" />,
}));
vi.mock("./CorrelationMatrixView", () => ({
  CorrelationMatrixView: () => <div data-testid="correlation-matrix-view" />,
}));
vi.mock("./QuadrantView", () => ({
  QuadrantView: (props: any) => <div data-testid="market-quadrant-view" data-preset={props.quadrantPreset ?? "momentum"} />,
}));
// The radar fetches sector groups per period; registry wiring is what this
// suite asserts, so the view renders as its identity node.
vi.mock("./RadarView", () => ({
  RadarView: () => <div data-testid="radar-view" />,
}));

const VIS_TEST_IDS: Record<string, string> = {
  Heatmap: "market-map-view",
  Themes: "theme-board",
  "Money flow": "market-flow-view",
  "52W range": "range52-view",
  "Sector 52W": "sector-52w-breadth-view",
  "Quadrant": "market-quadrant-view",
  "Relative volume": "relvol-view",
  "Sector × period": "sector-period-view",
  Radar: "radar-view",
  Correlation: "correlation-matrix-view",
};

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

const ROWS: MarketRow[] = [row("RELIANCE"), row("MPHASIS")];

/**
 * The mocked snapshot hook emulates the backend: it applies the panel's
 * captured `buildSnapshotFilterParams` output to the fixture rows the way
 * the server would (bounds fail closed on missing values), so panel tests
 * assert chips/counts/order against server-filtered rows — there is no
 * client-side row filter left to exercise.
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
  const symbols = params.symbols?.split(",").filter(Boolean).map((s) => s.toUpperCase());
  return rows.filter((r) => {
    if (symbols && !symbols.includes(r.symbol.toUpperCase())) return false;
    if (q && !`${r.symbol} ${r.name} ${r.sector ?? ""}`.toLowerCase().includes(q)) return false;
    if (capTiers && !capTiers.includes((r.capTier ?? "").toLowerCase())) return false;
    if (sectors && !sectors.includes(r.sector ?? "")) return false;
    if (!inRange(r.close, num("price_min"), num("price_max"))) return false;
    if (!inRange(r.change, num("change_min"), num("change_max"))) return false;
    if (!inRange(marketCapOf(r), num("mcap_min"), num("mcap_max"))) return false;
    if (!inRange(r.rsi, num("rsi_min"), num("rsi_max"))) return false;
    if (!inRange(r.relativeVolume, num("relvol_min"), num("relvol_max"))) return false;
    if (!inRange(r.gap, num("gap_min"), num("gap_max"))) return false;
    if (!inRange(r.rangeVsAtr, num("range_vs_atr_min"), null)) return false;
    if (!inRange(r.to52wHighPct, num("to_52w_high_min"), num("to_52w_high_max"))) return false;
    if (!inRange(r.from52wLowPct, num("from_52w_low_min"), num("from_52w_low_max"))) return false;
    if (!inRange(r.volume, num("volume_min"), null)) return false;
    if (!inRange(r.valueTraded, num("value_traded_min"), null)) return false;
    if (!inRange(r.peRatio, null, num("pe_max"))) return false;
    if (!inRange(r.psRatio, null, num("ps_max"))) return false;
    if (!inRange(r.pbRatio, null, num("pb_max"))) return false;
    if (!inRange(r.roe, num("roe_min"), null)) return false;
    if (!inRange(r.dividendYield, num("div_yield_min"), null)) return false;
    if (!inRange(r.fcfYield, num("fcf_yield_min"), null)) return false;
    if (!inRange(r.debtToEquity, null, num("debt_to_equity_max"))) return false;
    if (!inRange(r.revYoy, num("rev_yoy_min"), null)) return false;
    if (!inRange(r.epsYoy, num("eps_yoy_min"), null)) return false;
    if (!pctGate(r, "pe", num("pe_pct_max"), "max")) return false;
    if (!pctGate(r, "roe", num("roe_pct_min"), "min")) return false;
    if (!pctGate(r, "de", num("de_pct_max"), "max")) return false;
    if (params.above_sma20 === "true" && !(r.close != null && r.sma20 != null && r.close > r.sma20)) return false;
    if (params.above_sma50 === "true" && !(r.close != null && r.sma50 != null && r.close > r.sma50)) return false;
    if (params.above_sma200 === "true" && !(r.close != null && r.sma200 != null && r.close > r.sma200)) return false;
    if (params.fno_only === "true" && !r.fno) return false;
    return true;
  });
}

type HookOverrides = {
  snapshot?: unknown;
  rows?: MarketRow[];
  total?: number;
  updateMode?: string | null;
  asOf?: string | null;
  isLoading?: boolean;
  error?: Error | null;
  refresh?: (force?: boolean) => void;
  lastUpdated?: string | null;
  stale?: boolean;
  ageSec?: number | null;
  warming?: boolean;
  snapshotVersion?: string | null;
  applyExternalFrame?: (frame: unknown) => boolean;
};

/** Backend-style aggregates.breadth payload derived from a fixture frame. */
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
    medianChange: changes.length
      ? changes[Math.floor(changes.length / 2)]
      : null,
    upVolumeCount: finite.filter(
      (r) => (r.change as number) > 0 && r.volume != null && r.avgVolume != null && r.volume >= r.avgVolume,
    ).length,
    downVolumeCount: finite.filter(
      (r) => (r.change as number) < 0 && r.volume != null && r.avgVolume != null && r.volume >= r.avgVolume,
    ).length,
    coverages: { change: coverage, high52: coverage, low52: coverage, volume: coverage },
  };
}

function hookResult(overrides: HookOverrides = {}) {
  const o = {
    snapshot: {
      asOf: new Date().toISOString(),
      universe: "all_equity",
      total: ROWS.length,
      updateMode: "streaming",
      rows: ROWS,
      sectors: [...new Set(ROWS.map((r) => r.sector).filter(Boolean))].sort(),
      aggregates: { breadth: fixtureBreadth(ROWS) },
    } as unknown,
    rows: ROWS,
    total: ROWS.length,
    updateMode: "streaming" as string | null,
    asOf: new Date().toISOString() as string | null,
    isLoading: false,
    error: null as Error | null,
    refresh: vi.fn(),
    lastUpdated: new Date().toISOString() as string | null,
    stale: false,
    warming: false,
    snapshotVersion: null as string | null,
    applyExternalFrame: vi.fn(() => false) as (frame: unknown) => boolean,
    ...overrides,
  };
  // Unless a test supplies its own snapshot, facets/aggregates describe the
  // overridden fixture frame (pre-filter), like the real backend payload.
  if (overrides.snapshot === undefined) {
    const snap = o.snapshot as {
      sectors: string[];
      aggregates: { breadth: Record<string, unknown> };
      rows: MarketRow[];
    };
    snap.sectors = [...new Set(o.rows.map((r) => r.sector).filter(Boolean))].sort() as string[];
    snap.aggregates = { breadth: fixtureBreadth(o.rows) };
    snap.rows = o.rows;
  }
  return {
    snapshot: () => o.snapshot as never,
    // Server-filtered fixture rows (see applySnapshotParams above).
    rows: () => {
      const params = latestSnapshotFilterParams();
      return params ? applySnapshotParams(o.rows, params) : o.rows;
    },
    total: () => o.total,
    updateMode: () => o.updateMode,
    asOf: () => o.asOf,
    isLoading: () => o.isLoading,
    error: () => o.error,
    refresh: o.refresh,
    lastUpdated: () => o.lastUpdated,
    stale: () => o.stale,
    ageSec: () => o.ageSec ?? null,
    warming: () => o.warming,
    snapshotVersion: () => o.snapshotVersion ?? o.asOf,
    applyExternalFrame: o.applyExternalFrame,
  };
}

/** Inert hub entry: one hook per universe whose rows a test can stub. */
function hubEntry(rows: MarketRow[] = []) {
  return {
    hook: hookResult({ rows, total: rows.length }),
    refs: 1,
    dispose: vi.fn(),
    streamHealthy: () => false,
    streamVersion: () => null,
  };
}

// Build the panel inside render's root so component onCleanup runs on cleanup.
// Passing an already-created JSX element leaves it ownerless, which keeps the
// ref-counted `useTablePrefs` store alive and leaks its debounced PUT across tests.
function r(jsx: () => JSX.Element) {
  return render(() => (<UIProvider>{jsx()}</UIProvider>));
}

// Shared mount fixture: the panel always renders inside render's root (so
// onCleanup runs) and with the same mocked boundary. Tests that need a
// different snapshot or saved config set the mock before calling this.
type PanelProps = NonNullable<Parameters<typeof MarketScreenerPanel>[0]>;
function renderPanel(props: Partial<PanelProps> = {}) {
  return r(() => <MarketScreenerPanel {...props} />);
}

/** Unchecks the Vis heatmap's "Group by sector" checkbox and waits for the flat canvas. */
async function ungroupMap() {
  const box = screen.getByTestId("market-map-group") as HTMLInputElement;
  if (box.checked) fireEvent.click(box);
  await waitFor(() =>
    expect(screen.queryByTestId("market-map-grouped-canvas")).not.toBeInTheDocument(),
  );
}

const universeRoot = () => screen.getByTestId("market-universe-select");
const universeInput = () => universeRoot().querySelector("input") as HTMLInputElement;
const universeListbox = () =>
  document.getElementById(universeInput().getAttribute("aria-controls") ?? "") as HTMLElement | null;
const universeOptionLabels = () =>
  [...(universeListbox()?.querySelectorAll('[role="option"]') ?? [])].map(
    (option) => option.textContent?.trim() ?? "",
  );
/** Tags are the selected values; the inner span is the label (the button is ×). */
const universeTagLabels = () =>
  [...universeRoot().querySelectorAll('[data-part="multiselect-tag"]')].map(
    (tag) => tag.querySelector("span")?.textContent ?? "",
  );

/** happy-dom has no layout: give the universe tags row and its tags a box model. */
function stubUniverseTagGeometry(boxWidth = 320, tagWidth = 120) {
  const box = universeRoot().querySelector<HTMLElement>(
    '[data-part="multiselect-tag"]',
  )!.parentElement!;
  Object.defineProperty(box, "clientWidth", { configurable: true, value: boxWidth });
  for (const tag of box.querySelectorAll<HTMLElement>('[data-part="multiselect-tag"]')) {
    Object.defineProperty(tag, "getBoundingClientRect", {
      configurable: true,
      value: () =>
        ({
          width: tagWidth,
          height: 18,
          top: 0,
          left: 0,
          right: tagWidth,
          bottom: 18,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect,
    });
  }
  return box;
}

/** Short descriptor label -> grouped option label ("Nifty 50" -> "India · Nifty 50"). */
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

/**
 * Makes the picker hold exactly `shorts`. Both clicks run in one batch so the
 * panel's effects see the final set, never the transient default+new pair.
 */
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

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps implementations, so restore the hub's inert entry
  // after a test that stubbed per-universe rows.
  mockAcquireMarketSnapshot.mockImplementation(() => hubEntry());
  spotlightMocks.paletteProps = null;
  // Recents mocks keep custom implementations across tests; reset the two
  // inflow spies to their faithful defaults so seeds cannot leak.
  spotlightMocks.loadRecents.mockReturnValue([]);
  spotlightMocks.pushRecent.mockImplementation((item: Record<string, unknown>) => [item]);
  mockIsLiveUniverse.mockReturnValue(true);
  // Default to a wide desktop viewport (dock outlet / vis-toolbar queries).
  // The rail itself now starts collapsed when no preference is saved, so the
  // saved-config stub below pins `railCollapsed: false` to keep the rail
  // open for the interaction tests. Suites that need narrow/phone viewports
  // stub matchMedia again before rendering.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width: 1400px"),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  // The panel reads `?wire=` once at setup; a leftover value would leak.
  window.history.replaceState({}, "", "/");
  mockUseMarketSnapshot.mockReturnValue(hookResult());
  mockLookupPatterns.mockResolvedValue({
    timeframe: "1D",
    session: "2026-11-16",
    source: "stored",
    data_through: "2026-11-14",
    items: [],
  });
  mockSearchSymbols.mockResolvedValue([]);
  mockValueScan.mockImplementation(async (filters) => ({
    market: filters?.market ?? "india",
    currency: filters?.market === "usa" ? "USD" : "INR",
    as_of: "2026-11-17T10:00:00+05:30",
    scanned: 500,
    matched: 0,
    fields_complete: true,
    filters_applied: {},
    warnings: [],
    rows: [],
    sectors: [],
  }));

  // Default: a saved config pinning the rail open. With no saved preference
  // the panel now defaults to a collapsed rail (main-column-first), which
  // would unmount the controls most of this suite interacts with; tests for
  // the unset/collapsed states override this stub explicitly.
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

describe("MarketScreenerPanel — universe multi-select", () => {
  test("renders the market-prefixed grouped options, including every US index", () => {
    r(() => <MarketScreenerPanel />);
    const field = screen.getByTestId("market-universe-select");
    expect(field.querySelector("select")).toBeNull();
    expect(universeInput()).toHaveAttribute("aria-label", "Market universe");
    expect(universeTagLabels()).toEqual(["India · All NSE"]);

    fireEvent.focus(universeInput());
    // Derived from the descriptors (not hardcoded) so a new universe appears
    // automatically instead of drifting from MARKET_UNIVERSE_DESCRIPTORS.
    expect(universeOptionLabels()).toEqual(
      marketUniverseOptions().map((option) => option.label),
    );
    // The menu is not a filtered echo of the current pick: USA stays visible.
    expect(universeOptionLabels()).toContain("USA");
  });

  test("selecting a second universe merges rows deduped by symbol (first universe wins)", async () => {
    const DUP_PRIMARY = row("DUP", { name: "Primary Dup" });
    const DUP_US = row("DUP", { name: "US Dup", currency: "USD" });
    const AAPL = row("AAPL", { name: "Apple", currency: "USD", exchange: "NASDAQ" });
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: [row("RELIANCE"), DUP_PRIMARY], total: 2 }),
    );
    mockAcquireMarketSnapshot.mockImplementation((u) =>
      hubEntry(u === "us_sp500" ? [AAPL, DUP_US] : []),
    );

    r(() => <MarketScreenerPanel />);
    setUniverses(["All NSE", "S&P 500"]);

    expect(universeTagLabels()).toEqual(["India · All NSE", "USA · S&P 500"]);
    await waitFor(() => expect(screen.getByTestId("market-row-AAPL")).toBeInTheDocument());
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    // The duplicate symbol renders once and keeps the first universe's row.
    expect(screen.getAllByTestId("market-row-DUP")).toHaveLength(1);
    expect(screen.getByTestId("market-row-DUP")).toHaveTextContent("Primary Dup");
    // Honest merged unique count (2 + 2 - 1), never the sum of totals (4).
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("3 / 3");
    expect(screen.getByTestId("market-result-count").getAttribute("title")).toContain(
      "merged unique rows across 2 universes",
    );
  });

  test("unchecking the last universe restores the All NSE default", () => {
    r(() => <MarketScreenerPanel />);
    fireEvent.focus(universeInput());
    // The option row is the widget (the inner checkbox was removed for
    // nested-interactive a11y).
    fireEvent.click(optionFor("India · All NSE"));

    expect(universeTagLabels()).toEqual(["India · All NSE"]);
    expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("all_equity");
  });

  test("is keyboard operable: ArrowDown highlights, Enter toggles", () => {
    r(() => <MarketScreenerPanel />);
    const input = universeInput();
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: "ArrowDown" }); // All NSE
    fireEvent.keyDown(input, { key: "ArrowDown" }); // Nifty 500
    fireEvent.keyDown(input, { key: "Enter" });

    expect(universeTagLabels()).toEqual(["India · All NSE", "India · Nifty 500"]);
  });

  test("writes the comma-separated ?universe= param in pick order", () => {
    r(() => <MarketScreenerPanel />);
    setUniverses(["All NSE", "S&P 500"]);
    expect(routerMocks.navigate).toHaveBeenLastCalledWith(
      "/?universe=all_equity,us_sp500",
      { replace: true },
    );
  });

  test("initialUniverses seeds the picker (first entry is primary)", () => {
    renderPanel({ initialUniverses: ["nifty50", "us_sp500"] });
    expect(universeTagLabels()).toEqual(["India · Nifty 50", "USA · S&P 500"]);
    expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("nifty50");
  });

  test("h=28 keeps two selected universes on one visible tag row", async () => {
    renderPanel({ initialUniverses: ["all_equity", "nifty50"] });
    const box = stubUniverseTagGeometry();
    fireEvent.focus(universeInput());

    await waitFor(() =>
      expect(universeRoot().querySelectorAll('[data-part="multiselect-tag"]')).toHaveLength(2),
    );
    // The fixed 28px field fits exactly one 18px tag row; never a clipped second.
    expect(box.style.maxHeight).toBe("18px");
    expect(universeRoot().querySelector('[data-part="multiselect-overflow"]')).toBeNull();
  });

  test("h=28 folds twelve selected universes into +N instead of hiding them", async () => {
    renderPanel({
      initialUniverses: [
        "all_equity",
        "nifty500",
        "nifty50",
        "nifty100",
        "nifty200",
        "nifty_midcap_150",
        "nifty_midcap_100",
        "nifty_smallcap_250",
        "nifty_smallcap_100",
        "banknifty",
        "sensex",
        "nse_fo",
      ],
    });
    stubUniverseTagGeometry();
    fireEvent.focus(universeInput());

    // 320px holds two 120px tags plus the chip; ten fold and stay reachable.
    await waitFor(() =>
      expect(
        universeRoot().querySelector('[data-part="multiselect-overflow"]'),
      ).toHaveTextContent("+10"),
    );
    expect(universeRoot().querySelectorAll('[data-part="multiselect-tag"]')).toHaveLength(2);
  });

  test("saved config restores its single universe and the primary round-trips", async () => {
    const savedNifty = serializeMarketConfig({
      ...defaultMarketConfig(),
      universe: "nifty500",
      railCollapsed: false,
    });
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: savedNifty,
    });
    renderPanel();
    await waitFor(() => expect(universeTagLabels()).toEqual(["India · Nifty 500"]));
    expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("nifty500");

    // Switching the primary to a US index writes a different v1 payload (the
    // saved-config wire owns one universe; the URL owns the full list).
    setUniverses(["S&P 500"]);
    await waitFor(() => expect(mockPutUserConfig).toHaveBeenCalled(), { timeout: 4000 });
    const saved = mockPutUserConfig.mock.calls.at(-1)![1] as Record<string, unknown>;
    expect(saved.universe).toBe("us_sp500");

    cleanup();
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: saved,
    });
    renderPanel();
    await waitFor(() => expect(universeTagLabels()).toEqual(["USA · S&P 500"]));
  }, 10000);

  test("a ?universe= list wins over the saved config", async () => {
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: serializeMarketConfig({ ...defaultMarketConfig(), universe: "nifty500" }),
    });
    renderPanel({ initialUniverses: ["us_sp500"] });
    await waitFor(() =>
      expect(mockUseMarketSnapshot.mock.calls[0]?.[1]?.enabled?.()).toBe(true),
    );
    expect(universeTagLabels()).toEqual(["USA · S&P 500"]);
    expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("us_sp500");
  });
});

describe("MarketScreenerPanel — feed mode badge", () => {
  test("a closed India universe reads Closed, never Live, even on a streaming snapshot", () => {
    mockIsLiveUniverse.mockReturnValue(false);
    mockUseMarketSnapshot.mockReturnValue(hookResult({ updateMode: "streaming" }));
    r(() => <MarketScreenerPanel />);

    const badge = screen.getByTestId("market-mode-badge");
    expect(badge).toHaveTextContent("Closed");
    expect(badge).not.toHaveTextContent("Live");
    // Tooltip names its wrapper with the hint; no hover needed.
    expect(badge.parentElement).toHaveAttribute(
      "aria-label",
      "Market closed · showing last snapshot",
    );
    expect(mockIsLiveUniverse).toHaveBeenCalledWith("all_equity");
  });

  test("an open India universe with a streaming snapshot reads Live", () => {
    mockIsLiveUniverse.mockReturnValue(true);
    mockUseMarketSnapshot.mockReturnValue(hookResult({ updateMode: "streaming" }));
    r(() => <MarketScreenerPanel />);

    const badge = screen.getByTestId("market-mode-badge");
    expect(badge).toHaveTextContent("Live");
    expect(badge).not.toHaveTextContent("Closed");
  });
});

describe("MarketScreenerPanel — stale cache, warming hint, timeout", () => {
  test("shows rows with a Stale badge while serving the cached snapshot", () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ stale: true, isLoading: true }),
    );
    r(() => <MarketScreenerPanel />);
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("market-stale-badge")).toBeInTheDocument();
    expect(screen.queryByTestId("market-warming-hint")).not.toBeInTheDocument();
  });

  test("a fresh snapshot clears the Stale badge", () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ stale: false }));
    r(() => <MarketScreenerPanel />);
    expect(screen.queryByTestId("market-stale-badge")).not.toBeInTheDocument();
  });

  test("warming hint is shown for All NSE while the skeleton is up", () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: [], total: 0, snapshot: null, isLoading: true, warming: true }),
    );
    r(() => <MarketScreenerPanel />);
    expect(screen.getByTestId("market-skeleton")).toBeInTheDocument();
    expect(screen.getByTestId("market-warming-hint")).toBeInTheDocument();
    expect(screen.getByTestId("market-warming-hint-text")).toHaveTextContent(
      "Still warming All NSE — switch to Nifty 500 for instant data",
    );
  });

  test("warming hint is hidden for Nifty 500", async () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: [], total: 0, snapshot: null, isLoading: true, warming: true }),
    );
    r(() => <MarketScreenerPanel />);
    expect(screen.getByTestId("market-warming-hint")).toBeInTheDocument();
    chooseUniverse("Nifty 500");
    expect(screen.queryByTestId("market-warming-hint")).not.toBeInTheDocument();
    expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("nifty500");
  });

  test("warming-hint switch button jumps to Nifty 500", async () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: [], total: 0, snapshot: null, isLoading: true, warming: true }),
    );
    r(() => <MarketScreenerPanel />);
        await fireEvent.click(screen.getByTestId("market-warming-switch"));
    expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("nifty500");
  });

  test("timeout error with no rows shows the error panel", async () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: [], total: 0, snapshot: null, isLoading: false, error: new Error("Market snapshot timed out") }),
    );
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(screen.getByTestId("market-error")).toBeInTheDocument());
    expect(screen.getByTestId("market-error-message")).toHaveTextContent("Market snapshot timed out");
    expect(screen.queryByTestId("market-skeleton")).not.toBeInTheDocument();
  });

  test("timeout error with cached rows keeps the grid and shows a retry banner", () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ error: new Error("Market snapshot timed out"), isLoading: false }),
    );
    r(() => <MarketScreenerPanel />);
    expect(screen.getByTestId("market-grid")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("market-error-banner-message")).toHaveTextContent(
      "Market snapshot timed out",
    );
  });

  test("a structured tradingview_unavailable 503 names the dependency and holds Retry", async () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({
        rows: [],
        total: 0,
        snapshot: null,
        isLoading: false,
        error: new ApiError(
          "TradingView data source unavailable — retry shortly",
          503,
          60_000,
          "upstream",
          "tradingview_unavailable",
        ),
      }),
    );
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(screen.getByTestId("market-error")).toBeInTheDocument());
    expect(screen.getByTestId("market-error-message")).toHaveTextContent(
      "The TradingView data source is temporarily unavailable",
    );
    const retry = screen.getByTestId("market-retry");
    expect(retry).toBeDisabled();
    expect(retry).toHaveTextContent("Retry in 60s");
  });

  test("a structured 503 over cached rows keeps the grid and the banner retry", async () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({
        isLoading: false,
        error: new ApiError(
          "Database unavailable right now — retry shortly",
          503,
          5_000,
          "server",
          "database_unavailable",
        ),
      }),
    );
    r(() => <MarketScreenerPanel />);
    await waitFor(() =>
      expect(screen.getByTestId("market-error-banner")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-grid")).toBeInTheDocument();
    expect(screen.getByTestId("market-error-banner-message")).toHaveTextContent(
      "The database is unavailable right now",
    );
    expect(screen.getByTestId("market-error-banner-retry")).toBeDisabled();
  });
});

describe("MarketScreenerPanel — updating overlay on refetch", () => {
  test("shows the Updating overlay over stale rows while refetching", () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ isLoading: true }));
    r(() => <MarketScreenerPanel />);

    const overlay = screen.getByTestId("market-updating-overlay");
    expect(overlay).toHaveAttribute("role", "status");
    expect(overlay).toHaveTextContent("Updating…");
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-skeleton")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-content-region")).toHaveAttribute("aria-busy", "true");
  });

  test("hides the overlay (and aria-busy) when not loading", () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ isLoading: false }));
    r(() => <MarketScreenerPanel />);

    expect(screen.queryByTestId("market-updating-overlay")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-content-region").getAttribute("aria-busy")).toBeNull();
  });

  test("initial load still shows the skeleton, not the updating overlay", () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: [], total: 0, snapshot: null, isLoading: true }),
    );
    r(() => <MarketScreenerPanel />);

    expect(screen.getByTestId("market-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("market-updating-overlay")).not.toBeInTheDocument();
  });

  test("shows the overlay in Vis mode while refetching with rows", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ isLoading: true }));
    r(() => <MarketScreenerPanel initialView="vis" />);
    await screen.findByTestId("market-vis-region");

    expect(screen.getByTestId("market-updating-overlay")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("market-content-region")).toHaveAttribute("aria-busy", "true");
  });
});

describe("MarketScreenerPanel — stale badge decays with time", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a snapshot ages past 15 minutes while the tab sits open", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-16T09:30:00.000Z"));
    const asOf = new Date(Date.now()).toISOString();
    mockUseMarketSnapshot.mockReturnValue(hookResult({ asOf, stale: false }));

    r(() => <MarketScreenerPanel />);
    expect(screen.queryByTestId("market-stale-badge")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();

    vi.advanceTimersByTime(16 * 60 * 1000);
    expect(screen.getByTestId("market-stale-badge")).toBeInTheDocument();
  });

  test("a fresh snapshot never shows a badge, however long the tab stays open", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-16T09:30:00.000Z"));
    const asOf = new Date(Date.now()).toISOString();
    mockUseMarketSnapshot.mockReturnValue(hookResult({ asOf, stale: false }));

    r(() => <MarketScreenerPanel />);
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(screen.queryByTestId("market-stale-badge")).not.toBeInTheDocument();
  });
});

describe("MarketScreenerPanel — non-blocking filters", () => {
  function buildBenchRows(count: number): MarketRow[] {
    const rows: MarketRow[] = [];
    for (let i = 0; i < count; i += 1) {
      rows.push(
        row(`SYM${String(i).padStart(3, "0")}`, {
          close: i % 2 === 0 ? 100 : 50,
          sma200: 70,
        }),
      );
    }
    return rows;
  }

  test("chips update immediately and the bound travels in the snapshot params, not a client filter", async () => {
    const rows = buildBenchRows(496);
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows, total: rows.length }));
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    expect(screen.getByTestId("market-grid")).toBeInTheDocument();
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("496 / 496");
    // Zero active filters: the Indicator wrapper stays mounted (committed
    // @/ui contract), but the dot is absent.
    expect(screen.getByTestId("market-filter-count").querySelector(".absolute")).toBeNull();
    expect(latestSnapshotFilterParams()).toEqual({});

    fireEvent.click(screen.getByTestId("market-filter-above-sma200"));

    // Immediate path: chip and active-filter count reflect the click within the
    // same synchronous render. (RTL flushes pending scheduler work at the end of
    // `act`, so commit timing is asserted in the browser, not here.)
    expect(screen.getByTestId("market-filter-chip-sma200")).toBeInTheDocument();
    const badge = screen.getByTestId("market-filter-count");
    expect(badge.querySelector(".absolute")).not.toBeNull();
    expect(badge).toHaveTextContent("1");
    // The bound now reaches the backend as builder params at the hook
    // boundary; the emulated server returns the matching subset.
    // Alternating close=100/50 vs sma200=70 → even indices pass → 248 match.
    expect(latestSnapshotFilterParams()).toEqual({ above_sma200: "true" });
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("248 / 496");
    expect(screen.getByTestId("market-grid")).toBeInTheDocument();

    // A non-filter interaction (rail toggle) changes neither the params nor
    // the returned rows — no refetch-worthy state moved.
    const paramsAfterFilter = latestSnapshotFilterParams();
    fireEvent.click(screen.getByTestId("market-rail-toggle"));
    expect(latestSnapshotFilterParams()).toEqual(paramsAfterFilter);
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("248 / 496");
  });
});

describe("MarketScreenerPanel — server-filtered snapshot params & facets", () => {
  test("filter and search changes reach the hook as buildSnapshotFilterParams output (q from search)", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    expect(latestSnapshotFilterParams()).toEqual({});

    fireEvent.click(screen.getByTestId("market-filter-above-sma200"));
    fireEvent.input(screen.getByTestId("market-search"), { target: { value: "rel" } });

    await waitFor(() =>
      expect(latestSnapshotFilterParams()).toEqual(
        buildSnapshotFilterParams(
          { ...defaultMarketFilters(), aboveSma200: true, search: "rel" },
          "all_equity",
        ),
      ),
    );
    expect(latestSnapshotFilterParams()).toMatchObject({ above_sma200: "true", q: "rel" });
  });

  test("FCF yield rail bound (percent) filters ratio rows on the wire", async () => {
    const fcfRows = [
      row("RELIANCE", { fcfYield: 0.05 }),
      row("MPHASIS", { fcfYield: 0.01 }),
      row("ONGC", { fcfYield: null }),
    ];
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: fcfRows, total: fcfRows.length }));
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-ONGC")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("market-value-toggle"));
    fireEvent.input(screen.getByTestId("market-filter-fcfYieldMin-input"), {
      target: { value: "2" },
    });

    // State is percent (2 = 2%); the builder ships the snapshot ratio.
    await waitFor(() => expect(latestSnapshotFilterParams()).toEqual({ fcf_yield_min: "0.02" }));
    expect(screen.getByTestId("market-filter-chip-fcfYield")).toHaveTextContent("FCF yield ≥ 2%");
    // Emulated server: ratio >= 0.02 only; 0.01 and null (missing) fail the active bound.
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-MPHASIS")).toBeNull();
    expect(screen.queryByTestId("market-row-ONGC")).toBeNull();
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 3");
  });

  test("facet sectors, cap-tier counts and totalBeforeFilter win over the filtered rows", async () => {
    const facetRows = [
      row("RELIANCE", { sector: "IT", capTier: "mid" }),
      row("ONGC", { sector: "Energy", capTier: "large" }),
    ];
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({
        rows: facetRows,
        total: facetRows.length,
        snapshot: {
          asOf: new Date().toISOString(),
          universe: "all_equity",
          total: facetRows.length,
          updateMode: "streaming",
          rows: facetRows,
          totalBeforeFilter: 7,
          sectors: ["Energy", "IT", "Pharma"],
          capTierCounts: { mid: 11, large: 22 },
        },
      }),
    );
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    // Counts come from the pre-filter facet, not the two loaded rows.
    expect(screen.getByText("Mid (11)")).toBeInTheDocument();
    expect(screen.getByText("Large (22)")).toBeInTheDocument();
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("2 / 7");

    // "Pharma" exists only in the facet — the rows never carry it.
    fireEvent.click(screen.getByTestId("market-filter-sector-trigger"));
    expect(await screen.findByTestId("market-filter-sector-leaf-Pharma")).toBeInTheDocument();
    expect(screen.getByTestId("market-filter-sector-group-sectors")).toHaveTextContent("Sectors");
  });
});

describe("MarketScreenerPanel — the table owns sorting, the map only sizes", () => {
  test("the rail and the map both have no sort control; the Vis toolbar owns Size by", async () => {
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    const rail = screen.getByTestId("market-filter-rail");
    expect(within(rail).queryByTestId("market-filter-sort")).toBeNull();
    expect(within(rail).getByTestId("market-filter-sector")).toBeInTheDocument();

    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));
    expect(screen.queryByTestId("market-map-sort")).toBeNull();
    // The heatmap toolbar carries Group by/Logos only — Size by stays solely
    // in the Vis pill toolbar (one select there, none inside the map toolbar).
    expect(screen.getByTestId("market-map-toolbar")).toBeInTheDocument();
    expect(within(screen.getByTestId("market-map-toolbar")).queryByTestId("market-map-metric")).toBeNull();
    expect(screen.getByTestId("market-vis-toolbar").querySelectorAll("select")).toHaveLength(1);
    expect(within(screen.getByTestId("market-vis-toolbar")).queryByText("Size by")).not.toBeInTheDocument();
    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Table"));
  });

  test("changing the size metric never writes into the table's sort", async () => {
    const rows = [
      row("RELIANCE", { marketCapCr: 1_000_000, rsi: 20 }),
      row("MPHASIS", { marketCapCr: 10_000, rsi: 80 }),
    ];
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows, total: rows.length }));
    renderPanel();
    const toggle = screen.getByTestId("market-view-toggle");
    await fireEvent.click(within(toggle).getByText("Vis"));

    const metric = () =>
      (screen.getByTestId("market-map-metric").querySelector("select") as HTMLSelectElement).value;
    expect(metric()).toBe(DEFAULT_MARKET_SIZE_METRIC);
    // The map owns no sort control that could write back into the table.
    expect(screen.queryByTestId("market-map-sort")).toBeNull();

    fireEvent.input(screen.getByTestId("market-map-metric").querySelector("select")!, {
      target: { value: "rsi" },
    });
    expect(metric()).toBe("rsi");

    await fireEvent.click(within(toggle).getByText("Table"));
    // The table keeps its own persisted sort (market cap desc); the map's
    // single dropdown is local to the map and has no reverse bridge.
    expect(document.getElementById("paper-tanstack-header-market_cap_cr")).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    expect(document.getElementById("paper-tanstack-header-day_change")).not.toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    const order = Array.from(document.querySelectorAll('[data-testid^="market-row-"]')).map(
      (el) => el.getAttribute("data-testid"),
    );
    expect(order[0]).toBe("market-row-RELIANCE");
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
  });
});

describe("MarketScreenerPanel ↔ market heatmap — one metric control", () => {
  function HeatmapWindow() {
    const spec = getPanelSpec("market.heatmap")!;
    const ctx: Accessor<DockPanelContext> = () => ({ market: "india" });
    const data = createMemo(() => spec.data?.(ctx));
    return <>{spec.mount(ctx, { data, commands: spec.commands ?? {} })}</>;
  }

  const optionsOf = (select: HTMLSelectElement) =>
    Array.from(select.querySelectorAll("option")).map((o) => {
      const option = o as HTMLOptionElement;
      return { value: option.value, label: option.textContent, disabled: option.disabled };
    });

  it("both surfaces expose exactly one Size by control with the same shared-registry options", async () => {
    r(() => (
      <>
        <MarketScreenerPanel />
        <HeatmapWindow />
      </>
    ));
    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));

    const pageToolbar = screen.getByTestId("market-vis-toolbar");
    // The desk panel is lazy: its component graph resolves after mount.
    // The lazy desk panel resolves after the host's much larger module graph;
    // under a loaded CI box its chunk can take several seconds.
    const panel = await screen.findByTestId("market-heatmap-panel", {}, { timeout: 8000 });
    // The page owns one dropdown; the desk panel owns its own two. The Market
    // universe picker is a MultiSelect now, so it contributes no native select.
    expect(pageToolbar.querySelectorAll("select")).toHaveLength(1);
    expect(panel.querySelectorAll("select")).toHaveLength(2);
    expect(screen.queryByTestId("market-heatmap-color-metric")).toBeNull();

    const pageSelect = screen
      .getByTestId("market-map-metric")
      .querySelector("select") as HTMLSelectElement;
    const panelSelect = screen
      .getByTestId("market-heatmap-metric")
      .querySelector("select") as HTMLSelectElement;
    const expected = marketMetricOptions("INR").map((option) => ({
      value: option.value,
      label: option.label,
      disabled: false,
    }));
    expect(optionsOf(pageSelect)).toEqual(expected);
    expect(optionsOf(panelSelect)).toEqual(expected);
  });
});

describe("MarketScreenerPanel — selected row affordance", () => {
  test("click and ArrowDown both tint the selected row", async () => {
    r(() => <MarketScreenerPanel />);
    const reliance = screen.getByTestId("market-row-RELIANCE");
    const mphasis = screen.getByTestId("market-row-MPHASIS");
    const base = reliance.style.backgroundColor;

    await fireEvent.click(reliance);
    expect(reliance.style.backgroundColor).not.toBe(base);

    await fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(mphasis.style.backgroundColor).not.toBe(base);
  });
});

describe("MarketScreenerPanel — keyboard follows the table sort", () => {
  test("ArrowDown steps the header-sorted order, not filters.sort", async () => {
    r(() => <MarketScreenerPanel />);
    // NAME asc is MPHASIS → RELIANCE; the pre-table mcap order is RELIANCE →
    // MPHASIS, which is what the old stepping code used.
    await fireEvent.click(screen.getByText("NAME").closest("th")!);
    const first = await screen.findByTestId("market-row-MPHASIS");
    await fireEvent.click(first);
    const base = screen.getByTestId("market-row-RELIANCE").style.backgroundColor;

    await fireEvent.keyDown(document, { key: "ArrowDown" });

    expect(screen.getByTestId("market-row-RELIANCE").style.backgroundColor).not.toBe(base);
  });
});

describe("MarketScreenerPanel — views & presets", () => {
  test("a legacy initialView=movers falls back to the table with no Movers tab", async () => {
    r(() => <MarketScreenerPanel initialView={"movers" as never} />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    expect(screen.queryByTestId("screener-dashboard")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-search")).toBeInTheDocument();
    expect(screen.getByTestId("market-filter-rail")).toBeInTheDocument();
    expect(screen.getByTestId("market-table-region")).not.toHaveClass("hidden");
    expect(screen.queryByRole("button", { name: "Movers" })).not.toBeInTheDocument();
  });

  test("applying a mover preset switches to the table, applies its bounds and owns the order", async () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({
        rows: [
          row("RELIANCE", { change: 1, marketCapCr: 1000 }),
          row("MPHASIS", { change: 3, marketCapCr: 1000 }),
        ],
      }),
    );
    renderPanel({ initialView: "vis" });
    fireEvent.click(await screen.findByTestId("market-movers-toggle"));
    fireEvent.click(await screen.findByTestId("market-mover-gainers"));
    await waitFor(() =>
      expect(screen.getByTestId("market-table-region")).not.toHaveClass("hidden"),
    );
    expect(screen.queryByTestId("market-preset-gallery")).toBeNull();

    // Bounds reach the chip row AND the snapshot params (the server applies
    // the floor now); the preset's sort reaches the grid, so the visible
    // order is the returned rows' day-desc order.
    expect(screen.getByTestId("market-filter-chip-mcap")).toHaveTextContent(
      "MCap ≥ 500 Cr",
    );
    expect(latestSnapshotFilterParams()).toMatchObject({ mcap_min: "500" });
    expect(screen.queryByTestId("market-filter-chip-gap")).toBeNull();
    const order = screen
      .getAllByTestId(/^market-row-/)
      .map((el) => el.getAttribute("data-testid"));
    expect(order).toEqual(["market-row-MPHASIS", "market-row-RELIANCE"]);
  });

  test("the Vis tab renders the registry default heatmap", async () => {
    r(() => <MarketScreenerPanel />);
    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));
    expect(await screen.findByTestId("market-map-view")).toBeInTheDocument();
    // The Vis heatmap opens grouped by sector.
    expect(screen.getByTestId("market-map-grouped-canvas")).toBeInTheDocument();
  });

  test("the Vis selector cycles all twelve registered visualizations", async () => {
    // Warm every lazy view chunk first: under load a cold dynamic import can
    // outlast find*'s poll window, which would fail the cycle for latency
    // rather than for a missing view.
    await Promise.all([
      import("./ThemeBoard"),
      import("./MarketFlowView"),
      import("./Range52View"),
      import("./Sector52BreadthView"),
      import("./QuadrantView"),
      import("./RelVolView"),
      import("./SectorPeriodView"),
      import("./RadarView"),
      import("./CorrelationMatrixView"),
      import("./BarRaceView"),
    ]);
    r(() => <MarketScreenerPanel />);
    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));
    expect(await screen.findByTestId("market-vis-selector")).toBeInTheDocument();

    const selector = () => screen.getByTestId("market-vis-selector");
    expect(within(selector()).getByText("Heatmap")).toHaveAttribute("aria-pressed", "true");
    for (const label of Object.keys(VIS_TEST_IDS)) {
      expect(within(selector()).getByText(label)).toBeInTheDocument();
    }

    for (const [label, testId] of Object.entries(VIS_TEST_IDS)) {
      fireEvent.click(within(selector()).getByText(label));
      expect(await screen.findByTestId(testId)).toBeInTheDocument();
      expect(within(selector()).getByText(label)).toHaveAttribute("aria-pressed", "true");
    }

    fireEvent.click(within(selector()).getByText("Heatmap"));
    expect(await screen.findByTestId("market-map-view")).toBeInTheDocument();
    expect(within(selector()).getByText("Heatmap")).toHaveAttribute("aria-pressed", "true");
  });

  test("seeds the Vis selector from initialVis and reports the chosen VisMode", async () => {
    const onVisChange = vi.fn();
    renderPanel({ initialView: "vis", initialVis: "rsiadx", onVisChange });

    expect(await screen.findByTestId("market-quadrant-view")).toBeInTheDocument();
    expect(screen.getByTestId("market-quadrant-view").getAttribute("data-preset")).toBe("momentum");
    const selector = () => screen.getByTestId("market-vis-selector");
    expect(within(selector()).getByText("Quadrant")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(within(selector()).getByText("Relative volume"));
    expect(await screen.findByTestId("relvol-view")).toBeInTheDocument();
    expect(onVisChange).toHaveBeenCalledTimes(1);
    expect(onVisChange).toHaveBeenCalledWith("relvol");
  });

  test("a vis choice survives reload when fed back in as initialVis", async () => {
    const onVisChange = vi.fn();
    renderPanel({ initialView: "vis", initialVis: "rsiadx", onVisChange });
    await screen.findByTestId("market-quadrant-view");

    fireEvent.click(within(screen.getByTestId("market-vis-selector")).getByText("Themes"));
    expect(onVisChange).toHaveBeenCalledWith("themes");
    const reloaded = onVisChange.mock.calls.at(-1)![0];

    cleanup();
    renderPanel({ initialView: "vis", initialVis: reloaded });

    expect(await screen.findByTestId("theme-board")).toBeInTheDocument();
    expect(within(screen.getByTestId("market-vis-selector")).getByText("Themes")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });


  test("an unknown initialVis falls back to the first VIS_OPTIONS id", async () => {
    renderPanel({ initialView: "vis", initialVis: "notareal" as never });

    expect(await screen.findByTestId("market-map-view")).toBeInTheDocument();
    expect(within(screen.getByTestId("market-vis-selector")).getByText("Heatmap")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  test("a saved sector vis normalises to the heatmap on read", async () => {
    renderPanel({ initialView: "vis", initialVis: "sector" as never });

    expect(await screen.findByTestId("market-map-view")).toBeInTheDocument();
    const selector = screen.getByTestId("market-vis-selector");
    expect(within(selector).queryByText("Sector treemap")).not.toBeInTheDocument();
    expect(within(selector).getByText("Heatmap")).toHaveAttribute("aria-pressed", "true");
    // Grouping is session-local, not a saved mode: the "sector" vis hydrates as
    // the heatmap's default sector grouping, not as a restored sector tab.
    expect(screen.getByTestId("market-map-grouped-canvas")).toBeInTheDocument();
  });

  test("Size by is present only in heatmap mode, not Money flow; the selector stays mounted", async () => {
    r(() => <MarketScreenerPanel />);
    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));
    const toolbar = screen.getByTestId("market-vis-toolbar");
    const sizeControl = () => within(toolbar).queryByTestId("market-map-metric");
    const selector = () => screen.getByTestId("market-vis-selector");

    expect(within(toolbar).queryByText("Size by")).not.toBeInTheDocument();
    expect(sizeControl()).toBeInTheDocument();
    expect(toolbar.querySelectorAll("select")).toHaveLength(1);

    for (const label of [
      "Themes",
      "Money flow",
      "52W range",
      "Sector 52W",
      "Quadrant",
      "Relative volume",
      "Sector × period",
      "Radar",
      "Correlation",
    ]) {
      fireEvent.click(within(selector()).getByText(label));
      expect(await screen.findByTestId(VIS_TEST_IDS[label]!)).toBeInTheDocument();
      expect(selector()).toBeInTheDocument();
      expect(within(toolbar).queryByText("Size by")).toBeNull();
      expect(sizeControl()).toBeNull();
      expect(toolbar.querySelectorAll("select")).toHaveLength(0);
    }

    fireEvent.click(within(selector()).getByText("Heatmap"));
    expect(await screen.findByTestId("market-map-view")).toBeInTheDocument();
    expect(sizeControl()).toBeInTheDocument();
  });

  test("a rail filter narrows rows but Themes still gets the all-equity snapshot", async () => {
    const UNIVERSE_ROWS: MarketRow[] = [
      row("DEFENCE1", { capTier: "mid" }),
      row("HEAVY1", { capTier: "large" }),
      row("TINY1", { capTier: "small" }),
    ];
    // Out-of-universe members the board must still be able to quote.
    const ALL_EQUITY_ROWS: MarketRow[] = [
      ...UNIVERSE_ROWS,
      row("ASTRAMICRO", { capTier: "mid" }),
      row("IDEAFORGE", { capTier: "mid" }),
      row("PARAS", { capTier: "small" }),
    ];
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: serializeMarketConfig({
        ...defaultMarketConfig({ universe: "nifty500" }),
        railCollapsed: false,
      }),
    });
    mockUseMarketSnapshot.mockImplementation((universe, options) => {
      const base = hookResult();
      const filterParams = (
        options as { filters?: () => Record<string, string> } | undefined
      )?.filters;
      return {
        ...base,
        // The primary snapshot is server-filtered; the overall (Themes)
        // snapshot carries no filter params and stays unfiltered.
        rows: () =>
          universe() === "all_equity"
            ? ALL_EQUITY_ROWS
            : applySnapshotParams(UNIVERSE_ROWS, filterParams?.() ?? {}),
        total: () => (universe() === "all_equity" ? ALL_EQUITY_ROWS.length : UNIVERSE_ROWS.length),
      };
    });
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("nifty500"));

    // Cap: Mid is the filter from the 390 capture: it drops most constituents.
    fireEvent.click(screen.getByTestId("market-cap-mid"));
    expect(screen.getByTestId("market-filter-chip-capTier:mid")).toBeInTheDocument();
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 3");

    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));
    const selector = () => screen.getByTestId("market-vis-selector");
    fireEvent.click(within(selector()).getByText("Themes"));
    await screen.findByTestId("theme-board");

    // `enabled()` is the hook's fetch boundary; no other vis may open it.
    const overallEnabled = () =>
      mockUseMarketSnapshot.mock.calls.find(([u]) => u() === "all_equity")?.[1]?.enabled?.() as boolean;
    await waitFor(() => expect(overallEnabled()).toBe(true));

    const props = themeBoardStub.latestProps!;
    expect(props.rows?.map((item) => item.symbol)).toEqual(["DEFENCE1"]);
    expect(props.overallRows?.map((item) => item.symbol)).toEqual(
      ALL_EQUITY_ROWS.map((item) => item.symbol),
    );
    expect(props.overallRows?.map((item) => item.symbol)).toEqual(
      expect.arrayContaining(["ASTRAMICRO", "IDEAFORGE", "PARAS"]),
    );

    fireEvent.click(within(selector()).getByText("Heatmap"));
    await screen.findByTestId("market-map-view");
    expect(overallEnabled()).toBe(false);
  });

  test("fullscreen grouped heatmap survives a data refresh (rows change does not remount the viz)", async () => {
    const [liveRows, setLiveRows] = createSignal<MarketRow[]>([row("AAA"), row("BBB")]);
    mockUseMarketSnapshot.mockReturnValue({ ...hookResult(), rows: liveRows });
    r(() => <MarketScreenerPanel />);
    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));
    expect(await screen.findByTestId("market-vis-selector")).toBeInTheDocument();

    expect(await screen.findByTestId("market-map-view")).toBeInTheDocument();
    // Sector grouping is the Vis heatmap default.
    expect(await screen.findByTestId("market-map-grouped-canvas")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("market-map-grouped-expand"));
    expect(await screen.findByTestId("market-map-grouped-fullscreen-modal")).toBeInTheDocument();

    // A local polling refresh swaps in a new rows array. The inline renderer
    // call used to re-invoke the viz as a plain function, creating a fresh
    // `expanded = false` signal and closing the modal on its own.
    setLiveRows([row("CCC"), row("DDD")]);
    await Promise.resolve();
    expect(screen.getByTestId("market-map-grouped-fullscreen-modal")).toBeInTheDocument();
  });

});

describe("MarketScreenerPanel — active-filter row layout stability", () => {
  async function applySectorFilter() {
    fireEvent.click(screen.getByTestId("market-filter-sector-trigger"));
    fireEvent.click(await screen.findByTestId("market-filter-sector-leaf-IT"));
  }

  test("chips render inline in the command bar; empty renders nothing", async () => {
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    // §8.3 contract: no placeholder band at desktop width — the inline slot
    // is unmounted while no filter is active (bar height never changes).
    expect(screen.queryByTestId("market-active-chips")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-active-chips-empty")).not.toBeInTheDocument();

    await applySectorFilter();
    const chip = screen.getByTestId("market-filter-chip-sector:IT");
    expect(chip).toBeInTheDocument();
    expect(screen.getByTestId("market-toolbar").contains(chip)).toBe(true);

    await fireEvent.click(chip);
    expect(screen.queryByTestId("market-active-chips")).not.toBeInTheDocument();
  });

  test("the table region keeps flex-1 min-h-0 and is not remounted by filters", async () => {
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    const table = screen.getByTestId("market-table-region");
    const tableClasses = table.className;
    expect(tableClasses).toContain("flex-1");
    expect(tableClasses).toContain("min-h-0");

    await applySectorFilter();
    expect(screen.getByTestId("market-table-region")).toBe(table);
    expect(screen.getByTestId("market-table-region").className).toBe(tableClasses);

    await fireEvent.click(screen.getByTestId("market-filter-chip-sector:IT"));
    expect(screen.getByTestId("market-table-region")).toBe(table);
    expect(screen.getByTestId("market-table-region").className).toBe(tableClasses);
  });

  test("keeps the route root bounded and the wide table inside its own scroll region", () => {
    r(() => <MarketScreenerPanel />);

    const root = screen.getByTestId("market-screener");
    for (const cls of ["flex-1", "h-full", "min-h-0", "flex-col", "overflow-hidden"]) {
      expect(root).toHaveClass(cls);
    }

    // The table scroller stays inside the bounded table region, not #app-main.
    const tableRegion = screen.getByTestId("market-table-region");
    expect(tableRegion).toContainElement(screen.getByTestId("market-grid"));
    expect(tableRegion.querySelector(".paper-tanstack-scroll")).toBeInTheDocument();
  });
});

describe("MarketScreenerPanel — table mount & sector chips", () => {

  test("keeps the table mounted across a Map round-trip", async () => {
    r(() => <MarketScreenerPanel />);
    const before = screen.getByTestId("market-grid");
    const toggle = screen.getByTestId("market-view-toggle");

    await fireEvent.click(within(toggle).getByText("Vis"));
    // Mounted but hidden: losing the node would reset TanStack's sort state.
    expect(screen.getByTestId("market-grid")).toBe(before);

    await fireEvent.click(within(toggle).getByText("Table"));
    expect(screen.getByTestId("market-grid")).toBe(before);
  });

  test("pinning a sector hides the SECTOR column; removing the chip restores it", async () => {
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    expect(screen.getByText("SECTOR")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("market-filter-sector-trigger"));
    fireEvent.click(await screen.findByTestId("market-filter-sector-leaf-IT"));

    // Every visible row is now IT, so the column carries no information.
    await waitFor(() => expect(screen.queryByText("SECTOR")).toBeNull());
    expect(screen.getByTestId("market-filter-chip-sector:IT")).toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("market-filter-chip-sector:IT"));
    await waitFor(() => expect(screen.getByText("SECTOR")).toBeInTheDocument());
  });

  test("two sectors keep their own chips and survive removing one", async () => {
    const sectorRows = [row("RELIANCE", { sector: "IT" }), row("ONGC", { sector: "Energy" })];
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({
        rows: sectorRows,
        total: sectorRows.length,
        // Pre-filter facets keep both options available after the first
        // sector narrows the returned rows.
        snapshot: {
          asOf: new Date().toISOString(),
          universe: "all_equity",
          total: sectorRows.length,
          updateMode: "streaming",
          rows: sectorRows,
          totalBeforeFilter: sectorRows.length,
          sectors: ["Energy", "IT"],
          capTierCounts: { mid: 2 },
        },
      }),
    );
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("market-filter-sector-trigger"));
    fireEvent.click(await screen.findByTestId("market-filter-sector-leaf-IT"));
    fireEvent.click(await screen.findByTestId("market-filter-sector-leaf-Energy"));

    // Inline contract (§8.3): first sector chip + overflow; the second
    // sector lives behind the overflow until the first is removed.
    expect(screen.getByTestId("market-filter-chip-sector:IT")).toBeInTheDocument();
    expect(screen.queryByTestId("market-filter-chip-sector:Energy")).toBeNull();
    expect(screen.getByTestId("market-chips-overflow")).toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("market-filter-chip-sector:IT"));
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("market-filter-chip-sector:IT")).toBeNull();
    expect(screen.queryByText("SECTOR")).toBeNull();
  });
});

describe("MarketScreenerPanel — PATTERNS column", () => {
  function storedLookup(symbols: string[]) {
    return {
      timeframe: "1D",
      session: "2026-11-16",
      source: "stored",
      data_through: "2026-11-14",
      items: symbols.map((symbol) => ({
        symbol,
        count: 1,
        patterns: [
          {
            pattern_id: "bull_flag",
            name: "Bull Flag",
            direction: "bullish",
            status: "confirmed",
            quality: "strong",
            confidence: 80,
            bars_ago: 2,
          },
        ],
      })),
    };
  }

  test("the column renders badges from the batched lookup", async () => {
    mockLookupPatterns.mockResolvedValue(storedLookup(["RELIANCE"]));

    r(() => <MarketScreenerPanel />);

    const badge = await screen.findByTestId("market-patterns-RELIANCE", {}, { timeout: 3000 });
    expect(badge).toHaveTextContent("1▲");
    // The symbol with no stored hit keeps the shared dash, not a "0" badge.
    expect(screen.getByTestId("market-dash-MPHASIS-patterns")).toHaveTextContent("–");
  });

  test("one request covers the whole visible window, never one per row", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(`SYM${i}`));
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows, total: rows.length }));
    mockLookupPatterns.mockResolvedValue(storedLookup([]));

    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(mockLookupPatterns).toHaveBeenCalled(), { timeout: 3000 });

    expect(mockLookupPatterns).toHaveBeenCalledTimes(1);
    const body = mockLookupPatterns.mock.calls[0][0] as { symbols: string[] };
    expect(body.symbols).toHaveLength(rows.length);
    expect(body.symbols).toContain("SYM0");
    expect(body.symbols).toContain("SYM11");
  });

  test("Table → Map → Table does not refetch while the window is unchanged", async () => {
    mockLookupPatterns.mockResolvedValue(storedLookup(["RELIANCE"]));
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(mockLookupPatterns).toHaveBeenCalledTimes(1), { timeout: 3000 });

    const toggle = screen.getByTestId("market-view-toggle");
    await fireEvent.click(within(toggle).getByText("Vis"));
    await fireEvent.click(within(toggle).getByText("Table"));

    // The window is identical, so the cached answers are still current.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(mockLookupPatterns).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("market-patterns-RELIANCE")).toBeInTheDocument();
  });

  test("the loading flag is exposed once for the table, never per row", async () => {
    let release: (value: unknown) => void = () => {};
    mockLookupPatterns.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );

    r(() => <MarketScreenerPanel />);

    // While the batch lookup is in flight the container is marked busy, but no
    // row-level spinner appears (a per-row spinner would be 80 spinners).
    await waitFor(
      () =>
        expect(
          screen
            .getByTestId("market-grid")
            .closest('[data-patterns-loading="true"]'),
        ).not.toBeNull(),
      { timeout: 3000 },
    );
    expect(screen.queryByTestId("market-patterns-RELIANCE")).toBeNull();

    release({
      timeframe: "1D",
      session: "2026-11-16",
      source: "stored",
      data_through: "2026-11-14",
      items: [],
    });
    await waitFor(
      () =>
        expect(
          screen
            .getByTestId("market-grid")
            .closest('[data-patterns-loading="true"]'),
        ).toBeNull(),
      { timeout: 3000 },
    );
  });

  test("a failed lookup leaves dashes and never blanks the table", async () => {
    mockLookupPatterns.mockRejectedValue(new Error("HTTP 503"));
    r(() => <MarketScreenerPanel />);

    await waitFor(() => expect(mockLookupPatterns).toHaveBeenCalled(), { timeout: 3000 });
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("market-dash-RELIANCE-patterns")).toBeInTheDocument();
    expect(screen.queryByTestId("market-error-banner")).toBeNull();
  });
});

describe("MarketScreenerPanel — saved filters", () => {
  const SAVED_ROWS: MarketRow[] = [
    row("RELIANCE", { sector: "IT", rsi: 62, relativeVolume: 2.4 }),
    row("MPHASIS", { sector: "IT", rsi: 44, relativeVolume: 0.8 }),
    row("ONGC", { sector: "Energy", rsi: 71, relativeVolume: 1.6 }),
  ];

  function savedPayload(overrides: Record<string, unknown> = {}) {
    return {
      ...serializeMarketConfig({
        ...defaultMarketConfig({ universe: "nifty500" }),
        // Pin the rail open: unset now defaults to collapsed, and these
        // tests interact with rail controls.
        railCollapsed: false,
        filters: {
          ...defaultMarketConfig().filters,
          sectors: ["IT"],
          rsiMin: 50,
          sort: "relvol_desc",
        },
      }),
      ...overrides,
    };
  }

  function withSaved(config: Record<string, unknown>, saved = true) {
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved,
      updated_at: saved ? "2026-11-15T09:41:22.192Z" : null,
      config,
    });
  }

  test("restores saved filters without letting the universe write reset them", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: SAVED_ROWS, total: SAVED_ROWS.length }));
    withSaved(savedPayload());

    r(() => <MarketScreenerPanel />);

    // The reset effect (:194-205) must not fire for the hydration write: with
    // a saved universe of nifty500 both restored filters survive.
    // RSI chip is first inline; the sector chip sits behind the overflow.
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-rsi")).toHaveTextContent("RSI ≥ 50"),
    );
    expect(screen.getByTestId("market-chips-overflow")).toBeInTheDocument();
    expect(screen.getByTestId("market-filter-count")).toHaveTextContent("2");
    // Only RELIANCE clears RSI 50 within IT, and it sorts first by rel-vol.
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-MPHASIS")).toBeNull();
    expect(screen.queryByTestId("market-row-ONGC")).toBeNull();
    // A restored sector still hides the constant SECTOR column.
    expect(screen.queryByText("SECTOR")).toBeNull();
    expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("nifty500");

    // Reading a config is not an edit: no echoing PUT, no new revision.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(mockPutUserConfig).not.toHaveBeenCalled();
  }, 10000);

  test("hydrates the layout from the saved view when the URL says nothing", async () => {
    withSaved(savedPayload({ view: "map" }));

    r(() => <MarketScreenerPanel />);

    await screen.findByTestId("market-map-view");
    // First inline chip (RSI) proves the saved filters hydrated in Vis too.
    expect(screen.getByTestId("market-filter-chip-rsi")).toBeInTheDocument();
    expect(screen.getByTestId("market-chips-overflow")).toBeInTheDocument();
    // Back to Table before cleanup: happy-dom has no 2D canvas context, and the
    // treemap's animation frame errors on unmount if it is still mounted.
    const toggle = screen.getByTestId("market-view-toggle");
    await fireEvent.click(within(toggle).getByText("Table"));
  });

  test("a ?view= from the URL beats the saved view; the saved filters still apply", async () => {
    withSaved(savedPayload({ view: "table" }));

    r(() => <MarketScreenerPanel initialView="vis" />);

    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-rsi")).toBeInTheDocument(),
    );
    // `table` renders too (hidden), so assert the toggle's pressed state.
    const toggle = screen.getByTestId("market-view-toggle");
    expect(within(toggle).getByText("Vis").closest("button")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  test("a cleared filter does not resurrect when a delayed GET lands", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: SAVED_ROWS, total: SAVED_ROWS.length }));
    let resolveGet: ((value: unknown) => void) | null = null;
    mockGetUserConfig.mockReturnValue(
      new Promise((resolve) => {
        resolveGet = resolve;
      }) as never,
    );

    r(() => <MarketScreenerPanel />);

    // User mutates before the config GET answers: the latch closes. The rail
    // starts collapsed with no saved preference, so open it first — that
    // click is itself a pre-GET mutation.
    fireEvent.click(screen.getByTestId("market-rail-toggle"));
    fireEvent.click(screen.getByTestId("market-filter-sector-trigger"));
    fireEvent.click(await screen.findByTestId("market-filter-sector-leaf-Energy"));
    expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument();

    resolveGet!({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: savedPayload(),
    });
    await waitFor(() => expect(mockPutUserConfig).not.toHaveBeenCalled());

    expect(screen.queryByTestId("market-filter-chip-sector:IT")).toBeNull();
    expect(screen.queryByTestId("market-filter-chip-rsi")).toBeNull();
    expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument();
  });

  test("a failed save shows a toolbar error chip and leaves the table intact", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: SAVED_ROWS, total: SAVED_ROWS.length }));
    mockPutUserConfig.mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }));

    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("market-filter-sector-trigger"));
    fireEvent.click(await screen.findByTestId("market-filter-sector-leaf-IT"));

    // The debounce is real time here (800ms); the chip is the only new chrome.
    const chip = await screen.findByTestId("saved-config-error", {}, { timeout: 4000 });
    expect(chip).toHaveTextContent(/^Filters not saved/);
    expect(screen.getByTestId("saved-config-retry")).toBeInTheDocument();
    const toolbar = screen.getByTestId("market-toolbar");
    expect(toolbar).toContainElement(chip as HTMLElement);
    expect(toolbar).toContainElement(screen.getByTestId("market-filter-count"));
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
    expect(screen.getByTestId("market-filter-chip-sector:IT")).toBeInTheDocument();
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("2 / 3");
  }, 10000);

  test("a reload restores what the previous mount saved", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: SAVED_ROWS, total: SAVED_ROWS.length }));

    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("market-filter-sector-trigger"));
    fireEvent.click(await screen.findByTestId("market-filter-sector-leaf-IT"));

    // Wait for the debounce to reach the API, then make the GET answer with
    // exactly what the PUT carried — that is what a page reload sees.
    await waitFor(() => expect(mockPutUserConfig).toHaveBeenCalled(), { timeout: 4000 });
    const savedByPut = mockPutUserConfig.mock.calls.at(-1)![1] as Record<string, unknown>;

    cleanup();
    withSaved(savedByPut);
    r(() => <MarketScreenerPanel />);

    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:IT")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-ONGC")).toBeNull();
    expect(screen.queryByText("SECTOR")).toBeNull();
  }, 15000);

  /**
   * The table-prefs GET and the market.filters GET race on every mount. A saved
   * non-default table sort makes the map-sort mirror patch filters before the
   * saved market config lands; that write closes the store latch, so the saved
   * universe/filters are discarded and overwritten with mount defaults.
   */
  describe("with a saved non-default table sort (table prefs GET wins the race)", () => {
    const RACE_ROWS: MarketRow[] = [row("RELIANCE", { sector: "IT", rsi: 62 })];
    let resolveMarketGet: (value: unknown) => void;

    function savedConfig() {
      return {
        scope: "market.filters",
        version: 1,
        saved: true,
        updated_at: "2026-11-15T09:41:22.192Z",
        config: serializeMarketConfig({
          universe: "nifty50",
          filters: {
            ...defaultMarketConfig().filters,
            rsiMin: 60,
            aboveSma20: true,
            sort: "rsi_desc",
          },
          view: "table",
          colorBy: "change_pct",
        }),
      };
    }

    beforeEach(() => {
      mockUseMarketSnapshot.mockReturnValue(
        hookResult({ rows: RACE_ROWS, total: RACE_ROWS.length }),
      );
      let resolve!: (value: unknown) => void;
      const marketGet = new Promise((res) => {
        resolve = res;
      });
      resolveMarketGet = resolve;
      mockGetUserConfig.mockImplementation(async (scope: string) => {
        if (scope === "table.market.grid") {
          return {
            scope,
            version: 1,
            saved: true,
            updated_at: "2026-11-15T09:42:00.192Z",
            config: { sorting: [{ id: "rsi", desc: true }], order: [], hidden: [] },
          } as never;
        }
        return marketGet as never;
      });
    });

    /** Render, let the table-prefs mirror run, then let the saved GET land. */
    async function hydrateWithRace() {
      r(() => <MarketScreenerPanel />);
      await waitFor(() =>
        expect(document.getElementById("paper-tanstack-header-rsi")).toHaveAttribute(
          "aria-sort",
          "descending",
        ),
      );
      // One macrotask is enough for the mirror's `patchFilters` + autosave.
      await new Promise((resolve) => setTimeout(resolve, 10));
      resolveMarketGet(savedConfig());
      // Let the GET settle and the hydration batch flush into the panel.
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    test("saved universe, numeric bounds and SMA toggles survive the pre-hydration mirror write", async () => {
      await hydrateWithRace();

      // Fails on the buggy code: the mirror's pre-hydration write closes the
      // latch, so nifty50 and its persisted filters are discarded.
      expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("nifty50");
      expect(universeTagLabels()).toEqual(["India · Nifty 50"]);
      expect(screen.getByTestId("market-filter-chip-rsi")).toHaveTextContent("RSI ≥ 60");
      // SMA 20 is the second chip — behind the inline overflow (§8.3).
      expect(screen.getByTestId("market-chips-overflow")).toBeInTheDocument();
      expect(screen.getByTestId("market-filter-count")).toHaveTextContent("2");
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(
        mockPutUserConfig.mock.calls.some(
          ([scope, config]) =>
            scope === "market.filters" &&
            (config as Record<string, unknown>).universe === "all_equity",
        ),
      ).toBe(false);
    }, 10000);
  });

  test("a 401 disables the feature silently: no chip, defaults applied", async () => {
    mockGetUserConfig.mockRejectedValue(Object.assign(new Error("unauthorized"), { status: 401 }));

    r(() => <MarketScreenerPanel />);

    await waitFor(() => expect(mockGetUserConfig).toHaveBeenCalled());
    // A 401 applies defaults, which carry no rail preference — the rail
    // starts collapsed, so open it before using its controls.
    fireEvent.click(screen.getByTestId("market-rail-toggle"));
    fireEvent.click(screen.getByTestId("market-filter-sector-trigger"));
    fireEvent.click(await screen.findByTestId("market-filter-sector-leaf-IT"));

    expect(screen.queryByTestId("saved-config-error")).toBeNull();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
  });
});

describe("MarketScreenerPanel — persisted table sort (table.market.grid)", () => {
  const SORT_ROWS: MarketRow[] = [
    row("SMALLCAP", { marketCapCr: 100, change: 9, rsi: 80 }),
    row("MIDCAP", { marketCapCr: 900, change: 4, rsi: 50 }),
    row("BIGCAP", { marketCapCr: 9000, change: -3, rsi: 20 }),
  ];

  const rowOrder = () =>
    Array.from(document.querySelectorAll('[data-testid^="market-row-"]')).map((el) =>
      el.getAttribute("data-testid"),
    );
  const header = (id: string) => document.getElementById(`paper-tanstack-header-${id}`);

  beforeEach(() => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: SORT_ROWS, total: SORT_ROWS.length }));
  });

  function withSavedTableSorting(sorting: { id: string; desc: boolean }[]) {
    mockGetUserConfig.mockImplementation(async (scope: string) => {
      if (scope === "table.market.grid") {
        return {
          scope,
          version: 1,
          saved: true,
          updated_at: "2026-11-15T09:41:22.192Z",
          config: { sorting, order: [], hidden: [] },
        } as never;
      }
      return {
        scope: "market.filters",
        version: 1,
        saved: false,
        updated_at: null,
        config: serializeMarketConfig(defaultMarketConfig()),
      } as never;
    });
  }

  test("the bridge maps every supported metric and ignores unsupported directions", () => {
    expect(sortEntryToMarketSort([{ id: "market_cap_cr", desc: true }])).toBe("mcap_desc");
    expect(sortEntryToMarketSort([{ id: "day_change", desc: true }])).toBe("day_desc");
    expect(sortEntryToMarketSort([{ id: "day_change", desc: false }])).toBe("day_asc");
    expect(sortEntryToMarketSort([{ id: "rsi", desc: true }])).toBe("rsi_desc");
    expect(sortEntryToMarketSort([{ id: "relative_volume", desc: true }])).toBe("relvol_desc");
    expect(sortEntryToMarketSort([{ id: "perf_w", desc: true }])).toBe("perf_w_desc");
    expect(sortEntryToMarketSort([{ id: "perf_1m", desc: true }])).toBe("perf_1m_desc");
    expect(sortEntryToMarketSort([{ id: "pos_52w", desc: true }])).toBe("pos_52w_desc");
    expect(sortEntryToMarketSort([{ id: "symbol", desc: false }])).toBe("symbol_asc");
    // Ascending is only expressible for day %/symbol — the map keeps its last
    // choice rather than pretending the table said something it cannot.
    expect(sortEntryToMarketSort([{ id: "rsi", desc: false }])).toBeNull();
    expect(sortEntryToMarketSort([])).toBeNull();

    expect(marketSortToSortEntry("mcap_desc")).toEqual({ id: "market_cap_cr", desc: true });
    expect(marketSortToSortEntry("day_asc")).toEqual({ id: "day_change", desc: false });
    expect(marketSortToSortEntry("symbol_asc")).toEqual({ id: "symbol", desc: false });
  });

  test("a saved day-change desc renders the biggest gainers first with aria-sort", async () => {
    withSavedTableSorting([{ id: "day_change", desc: true }]);
    r(() => <MarketScreenerPanel />);

    await waitFor(() =>
      expect(rowOrder()).toEqual(["market-row-SMALLCAP", "market-row-MIDCAP", "market-row-BIGCAP"]),
    );
    expect(header("day_change")).toHaveAttribute("aria-sort", "descending");
  });

  test("empty saved prefs fall back to mcap desc and write nothing", async () => {
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(rowOrder()[0]).toBe("market-row-BIGCAP"));

    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(mockPutUserConfig.mock.calls.map(([scope]) => scope)).not.toContain("table.market.grid");
  }, 10000);

  test("a saved table sort survives hydration; the map has no sort to mirror", async () => {
    // The table owns the sort. On reload its saved TanStack sort must drive the
    // grid; the map no longer carries a second, competing sort control.
    withSavedTableSorting([{ id: "rsi", desc: true }]);
    r(() => <MarketScreenerPanel />);

    await waitFor(() => expect(header("rsi")).toHaveAttribute("aria-sort", "descending"));
    await waitFor(() =>
      expect(rowOrder()).toEqual(["market-row-SMALLCAP", "market-row-MIDCAP", "market-row-BIGCAP"]),
    );
    const toggle = screen.getByTestId("market-view-toggle");
    await fireEvent.click(within(toggle).getByText("Vis"));
    expect(screen.queryByTestId("market-map-sort")).toBeNull();
    expect(screen.getByTestId("market-vis-toolbar").querySelectorAll("select")).toHaveLength(1);
    await fireEvent.click(within(toggle).getByText("Table"));
  });

  test("ascending RSI still sorts the table and the map keeps its single control", async () => {
    r(() => <MarketScreenerPanel />);
    // RSI is numeric: first click descends, second ascends. The table keeps
    // that direction without needing a map enum for it.
    fireEvent.click(header("rsi")!);
    fireEvent.click(header("rsi")!);
    expect(header("rsi")).toHaveAttribute("aria-sort", "ascending");
    // Ascending RSI has no MarketSortKey enum; the footer still names the
    // grid's actual sort instead of the last mappable one.
    expect(screen.getByTestId("market-status-bar")).toHaveTextContent("Sorted by RSI ↑");
    expect(screen.getByTestId("market-status-bar")).not.toHaveTextContent("Sorted by Market Cap");

    const toggle = screen.getByTestId("market-view-toggle");
    await fireEvent.click(within(toggle).getByText("Vis"));
    expect(screen.queryByTestId("market-map-sort")).toBeNull();
    expect(screen.getByTestId("market-vis-toolbar").querySelectorAll("select")).toHaveLength(1);
    await fireEvent.click(within(toggle).getByText("Table"));
  });

  test("a header click persists the table sort", async () => {
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(rowOrder()[0]).toBe("market-row-BIGCAP"));

    fireEvent.click(header("day_change")!);
    expect(rowOrder()[0]).toBe("market-row-SMALLCAP");
    expect(header("day_change")).toHaveAttribute("aria-sort", "descending");

    const toggle = screen.getByTestId("market-view-toggle");
    await fireEvent.click(within(toggle).getByText("Vis"));
    expect(screen.queryByTestId("market-map-sort")).toBeNull();
    await fireEvent.click(within(toggle).getByText("Table"));

    await waitFor(
      () =>
        expect(
          mockPutUserConfig.mock.calls.some(([scope]) => scope === "table.market.grid"),
        ).toBe(true),
      { timeout: 4000 },
    );
    const put = mockPutUserConfig.mock.calls.find(([scope]) => scope === "table.market.grid")!;
    // The clicked column becomes primary; the previous sorter stays as a
    // secondary, which is exactly what `setSorting` must persist.
    expect(((put[1] as Record<string, unknown>).sorting as unknown[])[0]).toEqual({
      id: "day_change",
      desc: true,
    });
  }, 10000);

  // Windowing QA: sorted Day asc via headers, pressed Reset, and the grid
  // showed DAY % ascending PLUS stale descending 52W/MCAP marks while the
  // footer claimed Market Cap. Rows, the one marked header and the footer
  // must all derive from the same sorting state.
  const QA_ROWS: MarketRow[] = [
    row("AAA", { change: -15, marketCapCr: 500, pos52w: 10 }),
    row("BBB", { change: -2, marketCapCr: 9000, pos52w: 90 }),
    row("CCC", { change: 5, marketCapCr: 100, pos52w: 50 }),
  ];
  const markedHeaders = () =>
    screen
      .getByTestId("market-grid")
      .querySelectorAll('th[aria-sort="ascending"], th[aria-sort="descending"]');
  const footerSort = () => screen.getByTestId("market-status-bar").textContent ?? "";

  test("Day asc via header clicks then Reset: rows, single marked header and footer return to mcap desc", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: QA_ROWS, total: QA_ROWS.length }));
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(rowOrder()[0]).toBe("market-row-BBB"));

    // 52W first (as in the QA session), then Day % desc → asc. Neither click
    // may leave the other column — or the synthesized mcap default — marked.
    fireEvent.click(header("pos_52w")!);
    fireEvent.click(header("day_change")!);
    fireEvent.click(header("day_change")!);
    expect(rowOrder()).toEqual(["market-row-AAA", "market-row-BBB", "market-row-CCC"]);
    expect(header("day_change")).toHaveAttribute("aria-sort", "ascending");
    expect(header("pos_52w")).toHaveAttribute("aria-sort", "none");
    expect(header("market_cap_cr")).toHaveAttribute("aria-sort", "none");
    expect(markedHeaders()).toHaveLength(1);
    expect(footerSort()).toContain("Sorted by Day % ↑");

    fireEvent.click(screen.getByTestId("market-reset"));

    // Reset's contract is defaultMarketFilters(): sort back to mcap desc —
    // in the rows, the one marked header and the footer alike.
    await waitFor(() =>
      expect(rowOrder()).toEqual(["market-row-BBB", "market-row-AAA", "market-row-CCC"]),
    );
    expect(header("market_cap_cr")).toHaveAttribute("aria-sort", "descending");
    expect(header("day_change")).toHaveAttribute("aria-sort", "none");
    expect(header("pos_52w")).toHaveAttribute("aria-sort", "none");
    expect(markedHeaders()).toHaveLength(1);
    expect(footerSort()).toContain("Sorted by Market Cap ↓");
    expect(footerSort()).not.toContain("Sorted by Day");
  });

  test("restore from a saved multi-entry grid sort marks only the primary and the footer agrees", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: QA_ROWS, total: QA_ROWS.length }));
    withSavedTableSorting([
      { id: "day_change", desc: false },
      { id: "market_cap_cr", desc: true },
      { id: "pos_52w", desc: true },
    ]);
    r(() => <MarketScreenerPanel />);

    await waitFor(() =>
      expect(rowOrder()).toEqual(["market-row-AAA", "market-row-BBB", "market-row-CCC"]),
    );
    expect(header("day_change")).toHaveAttribute("aria-sort", "ascending");
    expect(header("market_cap_cr")).toHaveAttribute("aria-sort", "none");
    expect(header("pos_52w")).toHaveAttribute("aria-sort", "none");
    expect(markedHeaders()).toHaveLength(1);
    await waitFor(() => expect(footerSort()).toContain("Sorted by Day % ↑"));
  });

  test("restore from a saved mcap grid sort wins over a stale saved filters sort in the footer", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: QA_ROWS, total: QA_ROWS.length }));
    const base = defaultMarketConfig();
    mockGetUserConfig.mockImplementation(async (scope: string) => {
      if (scope === "table.market.grid") {
        return {
          scope,
          version: 1,
          saved: true,
          updated_at: "2026-11-15T09:41:22.192Z",
          config: { sorting: [{ id: "market_cap_cr", desc: true }], order: [], hidden: [] },
        } as never;
      }
      return {
        scope: "market.filters",
        version: 1,
        saved: true,
        updated_at: "2026-11-15T09:41:22.192Z",
        config: serializeMarketConfig({
          ...base,
          railCollapsed: false,
          filters: { ...base.filters, sort: "day_desc" as const },
        }),
      } as never;
    });
    r(() => <MarketScreenerPanel />);

    await waitFor(() =>
      expect(rowOrder()).toEqual(["market-row-BBB", "market-row-AAA", "market-row-CCC"]),
    );
    expect(header("market_cap_cr")).toHaveAttribute("aria-sort", "descending");
    expect(header("day_change")).toHaveAttribute("aria-sort", "none");
    expect(markedHeaders()).toHaveLength(1);
    await waitFor(() => expect(footerSort()).toContain("Sorted by Market Cap ↓"));
    expect(footerSort()).not.toContain("Sorted by Day");
  });
});

describe("MarketScreenerPanel — persisted column prefs (table.market.grid)", () => {
  const COL_ROWS: MarketRow[] = [
    row("RELIANCE", { marketCapCr: 100, rsi: 80 }),
    row("MPHASIS", { marketCapCr: 900, rsi: 50 }),
  ];
  const headerIds = () =>
    Array.from(document.querySelectorAll(".paper-tanstack-header-cell")).map(
      (el) => el.id.replace("paper-tanstack-header-", ""),
    );

  beforeEach(() => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: COL_ROWS, total: COL_ROWS.length }));
  });

  function withSavedTablePrefs(prefs: {
    sorting?: { id: string; desc: boolean }[];
    order?: string[];
    hidden?: string[];
  }) {
    mockGetUserConfig.mockImplementation(async (scope: string) => {
      if (scope === "table.market.grid") {
        return {
          scope,
          version: 1,
          saved: true,
          updated_at: "2026-11-15T09:41:22.192Z",
          config: {
            sorting: prefs.sorting ?? [],
            order: prefs.order ?? [],
            hidden: prefs.hidden ?? [],
          },
        } as never;
      }
      return {
        scope: "market.filters",
        version: 1,
        saved: false,
        updated_at: null,
        config: serializeMarketConfig(defaultMarketConfig()),
      } as never;
    });
  }

  test("saved hidden/order reach TanStackTable as columnPrefs on hydration", async () => {
    // Fails on the current code: column controls are never enabled, so neither
    // the picker nor the hidden/order prefs ever reach the table.
    withSavedTablePrefs({
      hidden: ["rsi"],
      order: [
        "name", "symbol", "sector", "close", "day_change", "perf_w", "perf_1m",
        "pos_52w", "adx", "relative_volume", "market_cap_cr", "cap_tier", "patterns",
      ],
    });
    r(() => <MarketScreenerPanel />);

    expect(screen.getByTestId("table-column-controls")).toBeInTheDocument();
    expect(screen.getByTestId("table-column-picker-trigger")).toBeInTheDocument();
    // RSI is hidden by the saved prefs, and NAME leads the reordered layout.
    await waitFor(() => expect(document.getElementById("paper-tanstack-header-rsi")).toBeNull());
    expect(document.getElementById("paper-tanstack-header-name")).toBeInTheDocument();
    expect(headerIds()[0]).toBe("name");
    // SYMBOL is the row identity: locked in the picker, so it cannot be hidden.
    fireEvent.click(screen.getByTestId("table-column-picker-trigger"));
    expect(screen.getByTestId("table-column-picker-toggle-symbol")).toBeDisabled();
  });

  test("hiding a column in the picker persists hidden to table.market.grid", async () => {
    r(() => <MarketScreenerPanel />);
    fireEvent.click(screen.getByTestId("table-column-picker-trigger"));
    fireEvent.click(screen.getByTestId("table-column-picker-toggle-adx"));

    await waitFor(
      () =>
        expect(
          mockPutUserConfig.mock.calls.some(([scope]) => scope === "table.market.grid"),
        ).toBe(true),
      { timeout: 4000 },
    );
    const put = mockPutUserConfig.mock.calls.find(([scope]) => scope === "table.market.grid")!;
    expect((put[1] as Record<string, unknown>).hidden).toContain("adx");
  }, 10000);

  test("sort and column changes never write filter/sort/column params to the URL", async () => {
    window.history.replaceState({}, "", "/screener?view=table");
    r(() => <MarketScreenerPanel />);

    fireEvent.click(document.getElementById("paper-tanstack-header-day_change")!);
    const params = new URLSearchParams(window.location.search);
    // Only the shell's `?view=` survives; no filter/sort/column param is added.
    expect([...params.keys()].sort()).toEqual(["view"]);
    expect(params.get("view")).toBe("table");
  });
});

describe("MarketScreenerPanel — chart dock outlet layout", () => {
  beforeEach(() => {
    // Wide enough for the inline outlet; the bottom-sheet/fixed-rail fallbacks
    // depend on the other media queries, which must stay false here.
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("1400px") || query.includes("1200px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("the row keeps a flex-1 table container and a collapsed outlet while the dock is closed", () => {
    r(() => <MarketScreenerPanel />);

    const grid = screen.getByTestId("market-grid");
    const outlet = screen.getByTestId("chart-dock-outlet");
    const row = outlet.parentElement as HTMLElement;

    const tableContainer = Array.from(row.children).find(
      (child) => child.contains(grid) && (child as HTMLElement).className.includes("flex-1"),
    ) as HTMLElement | undefined;
    expect(tableContainer).toBeDefined();
    expect(tableContainer!.className).toContain("flex-1");

    // The outlet owns its own 38% basis and starts hidden; it must never claim
    // the table's flex-1 space, and the broken :empty utility is gone.
    expect(outlet.className).toContain("basis-[38%]");
    expect(outlet.className).not.toContain("flex-1");
    expect(outlet.className).not.toContain("empty:hidden");
    expect(outlet).toHaveAttribute("data-dock-open", "false");
  });
});

describe("MarketScreenerPanel — universe-aware columns, rail and reset", () => {
  const US_ROWS: MarketRow[] = [
    row("AAPL", {
      exchange: "NASDAQ",
      currency: "USD",
      marketCapCr: null,
      marketCapUsdB: 3200,
    }),
    row("MSFT", {
      exchange: "NASDAQ",
      currency: "USD",
      marketCapCr: null,
      marketCapUsdB: 2800,
    }),
  ];

  const mcapHeader = () =>
    document.getElementById("paper-tanstack-header-market_cap_cr")?.textContent ?? "";

  function selectUniverse(name: string) {
    chooseUniverse(name);
  }

  function setNumber(testId: string, value: string) {
    const input = within(screen.getByTestId(testId)).getByRole("spinbutton") as HTMLInputElement;
    input.value = value;
    fireEvent.input(input);
  }

  async function selectSector(sector: string) {
    fireEvent.click(screen.getByTestId("market-filter-sector-trigger"));
    fireEvent.click(await screen.findByTestId(`market-filter-sector-leaf-${sector}`));
  }

  test("ticking the ETF tier filters the grid to ETFs", async () => {
    const ETF_ROWS: MarketRow[] = [
      row("NIFTYBEES", {
        name: "Nifty BeES",
        capTier: "etf",
        etf: true,
        marketCapCr: null,
        sector: null,
      }),
      row("GOLDBEES", {
        name: "Gold BeES",
        capTier: "etf",
        etf: true,
        marketCapCr: null,
        sector: null,
      }),
      row("RELIANCE", { capTier: "large", etf: false, marketCapCr: 900000 }),
    ];
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: ETF_ROWS, total: ETF_ROWS.length }));
    r(() => <MarketScreenerPanel />);

    expect(screen.getByTestId("market-row-NIFTYBEES")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("market-cap-etf"));

    expect(screen.getByTestId("market-filter-chip-capTier:etf")).toHaveTextContent("Cap: ETF");
    expect(screen.getByTestId("market-row-NIFTYBEES")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-GOLDBEES")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-RELIANCE")).toBeNull();
  });

  test("USA switches the MCAP header to $B and rows to $", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: US_ROWS, total: US_ROWS.length }));
    r(() => <MarketScreenerPanel />);
    expect(mcapHeader()).toContain("MCAP ₹Cr");

    await selectUniverse("USA");

    expect(mcapHeader()).toContain("MCAP $B");
    expect(screen.getByTestId("market-close-AAPL")).toHaveTextContent("$");
    expect(screen.getByTestId("market-mcap-AAPL")).toHaveTextContent("$");
    // The universe switch raced hydration (autosave closed the latch), so
    // open the rail explicitly before reading its currency label.
    fireEvent.click(screen.getByTestId("market-rail-toggle"));
    expect(screen.getByTestId("market-filter-price")).toHaveTextContent("Price $");
  });

  test("USA → All NSE clears unit-bound filters, keeps neutral ones, restores ₹Cr", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: US_ROWS, total: US_ROWS.length }));
    r(() => <MarketScreenerPanel />);

    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    // F&O is India-only: set it while the toggle exists so entering USA must clear it.
    fireEvent.click(screen.getByTestId("market-filter-fno"));
    expect(screen.getByTestId("market-filter-chip-fno")).toBeInTheDocument();

    await selectUniverse("USA");

    // The US rail has no F&O affordance and no ETF tier — US scan is stock-only.
    expect(screen.queryByTestId("market-filter-fno")).toBeNull();
    expect(screen.queryByTestId("market-cap-etf")).toBeNull();
    expect(screen.queryByTestId("market-filter-chip-fno")).toBeNull();

    fireEvent.click(screen.getByTestId("market-cap-large"));
    setNumber("market-filter-price-min", "100");
    setNumber("market-filter-mcap-min", "100");
    await selectSector("IT");

    // Unit-neutral conditions that must survive the switch.
    setNumber("market-filter-day-min", "-5");
    setNumber("market-filter-rsi-min", "50");
    fireEvent.click(screen.getByTestId("market-filter-above-sma20"));
    const toggle = screen.getByTestId("market-view-toggle");
    await fireEvent.click(within(toggle).getByText("Vis"));
    fireEvent.input(screen.getByTestId("market-map-metric").querySelector("select")!, {
      target: { value: "rsi" },
    });
    await fireEvent.click(within(toggle).getByText("Table"));

    expect(screen.getByTestId("market-filter-chip-capTier:large")).toBeInTheDocument();
    // Price/MCap chips sit behind the inline overflow (§8.3).
    expect(screen.getByTestId("market-chips-overflow")).toBeInTheDocument();

    await selectUniverse("All NSE");

    expect(mcapHeader()).toContain("MCAP ₹Cr");
    expect(screen.getByTestId("market-filter-fno")).toBeInTheDocument();
    // Unit-bound chips are gone: Day % is now first inline (cap/price
    // precede it in chip order), and exactly the three unit-neutral
    // conditions survive (day + rsi + sma20 behind the overflow).
    // The rail commits typed range bounds on a short trailing debounce.
    await waitFor(() => expect(screen.getByTestId("market-filter-chip-day")).toBeInTheDocument());
    expect(screen.getByTestId("market-chips-overflow")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-count")).toHaveTextContent("3"),
    );
    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));
    expect(
      (screen.getByTestId("market-map-metric").querySelector("select") as HTMLSelectElement).value,
    ).toBe("rsi");
  });

  test("a saved us config restores its filters without a reset", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: US_ROWS, total: US_ROWS.length }));
    const base = defaultMarketConfig({ universe: "us" });
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: serializeMarketConfig({
        ...base,
        filters: {
          ...base.filters,
          sectors: ["IT"],
          mcapMinCr: 100,
          capTiers: new Set(["large"]),
          rsiMin: 50,
          sort: "relvol_desc",
        },
      }),
    });

    r(() => <MarketScreenerPanel />);

    // Cap-tier chip is first inline — the positive hydration signal.
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-capTier:large")).toBeInTheDocument(),
    );
    expect(mcapHeader()).toContain("MCAP $B");
    expect(screen.getByTestId("market-filter-chip-capTier:large")).toBeInTheDocument();
    // RSI/sector chips sit behind the inline overflow (§8.3). The saved ₹ Cr
    // cap bound is deliberately not chipped for USD: the snapshot drops it.
    expect(screen.getByTestId("market-chips-overflow")).toBeInTheDocument();
    expect(screen.queryByTestId("market-filter-chip-mcap")).toBeNull();
    expect(mockUseMarketSnapshot.mock.calls[0]?.[0]()).toBe("us");
    // The reset effect must not fire on a later tick either: all three
    // restorable filters still count after settling.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTestId("market-filter-count")).toHaveTextContent("3");
  });

  test("USA keeps $B tier chips and never claims the India-only cap range; India chips stay byte-identical", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: US_ROWS, total: US_ROWS.length }));
    r(() => <MarketScreenerPanel />);
    await selectUniverse("USA");
    // The universe switch raced hydration (autosave closed the latch), so
    // open the rail explicitly before driving its controls.
    fireEvent.click(screen.getByTestId("market-rail-toggle"));

    // The cap range is a ₹ Cr bound and mcap_min/max are dropped for USD, so
    // the rail disables it with a reason and no MCap chip may claim it.
    expect(screen.getByTestId("market-filter-mcap-min-input")).toBeDisabled();
    expect(screen.getByTestId("market-filter-mcap-unavailable")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("market-cap-large"));

    // Cap chip is first inline; the rail's tier labels carry the $B unit.
    expect(screen.getByTestId("market-filter-chip-capTier:large")).toHaveTextContent(
      /^Cap: Large 10–200B$/,
    );
    expect(screen.queryByTestId("market-filter-chip-mcap")).toBeNull();
    expect(screen.getByTestId("market-filter-count")).toHaveTextContent("1");

    await selectUniverse("All NSE");
    setNumber("market-filter-mcap-min", "10");
    fireEvent.click(screen.getByTestId("market-cap-large"));

    expect(screen.getByTestId("market-filter-chip-capTier:large")).toHaveTextContent(/^Cap: Large$/);
    // The typed mcap bound commits on the rail's trailing debounce.
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-count")).toHaveTextContent("2"),
    );
    expect(screen.getByTestId("market-chips-overflow")).toBeInTheDocument();
  });

  test("USA map reads caps in $B, not zero from the India descriptor", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: US_ROWS, total: US_ROWS.length }));
    r(() => <MarketScreenerPanel />);
    await selectUniverse("USA");

    const toggle = screen.getByTestId("market-view-toggle");
    await fireEvent.click(within(toggle).getByText("Vis"));
    // Flat tiles carry the per-row label: uncheck the default grouping.
    await ungroupMap();
    // Size by Market Cap: the tile's own label must price a USD row in $B.
    // An INR descriptor reads marketCapCr (null on USD rows) → "0".
    fireEvent.input(screen.getByTestId("market-map-metric").querySelector("select")!, {
      target: { value: "market_cap" },
    });
    await waitFor(() => {
      const option = echartsStub.chart.setOption.mock.calls.at(-1)?.[0] as
        | { series?: Array<{ data?: Array<{ metricValue?: string }> }> }
        | undefined;
      const values = (option?.series?.[0]?.data ?? []).map((d) => d.metricValue ?? "");
      expect(values.some((v) => /\$[\d,.]+B/.test(v))).toBe(true);
    });
    await fireEvent.click(within(toggle).getByText("Table"));
  });
});

describe("MarketScreenerPanel — cap-tier counts follow the loaded rows", () => {
  const INDIA_TIER_ROWS: MarketRow[] = [
    row("RELIANCE", { capTier: "large" }),
    row("MPHASIS", { capTier: "large" }),
    row("TCS", { capTier: "mid" }),
    row("ONGC", { capTier: "small" }),
    row("SMALLCO", { capTier: "micro" }),
  ];
  const US_TIER_ROWS: MarketRow[] = [
    row("AAPL", { exchange: "NASDAQ", currency: "USD", capTier: "mega", marketCapCr: null, marketCapUsdB: 3000 }),
    row("MSFT", { exchange: "NASDAQ", currency: "USD", capTier: "large", marketCapCr: null, marketCapUsdB: 300 }),
    row("NVDA", { exchange: "NASDAQ", currency: "USD", capTier: "large", marketCapCr: null, marketCapUsdB: 100 }),
    row("AVGO", { exchange: "NASDAQ", currency: "USD", capTier: "large", marketCapCr: null, marketCapUsdB: 50 }),
    row("LLY", { exchange: "NYSE", currency: "USD", capTier: "mid", marketCapCr: null, marketCapUsdB: 5 }),
    row("SMALL", { exchange: "NASDAQ", currency: "USD", capTier: "small", marketCapCr: null, marketCapUsdB: 1 }),
  ];

  function selectUniverse(name: string) {
    chooseUniverse(name);
  }

  const rail = () => within(screen.getByTestId("market-filter-rail"));

  test("US rail labels use countByCapTier(US rows), not stale India ranks", async () => {
    const [rows, setRows] = createSignal<MarketRow[]>(INDIA_TIER_ROWS);
    mockUseMarketSnapshot.mockImplementation(() => ({
      ...hookResult(),
      rows: () => rows(),
      total: () => rows().length,
    }));
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    expect(rail().getByText("Large (2)")).toBeInTheDocument();
    expect(rail().getByText("Mid (1)")).toBeInTheDocument();

    await selectUniverse("USA");
    // The US snapshot lands after the tier options switched — exactly the
    // reload path where the rail used to keep printing India's counts.
    setRows(US_TIER_ROWS);

    expect(rail().getByText("Mega ≥$200B (1)")).toBeInTheDocument();
    expect(rail().getByText("Large $10–$200B (3)")).toBeInTheDocument();
    expect(rail().getByText("Mid $2–$10B (1)")).toBeInTheDocument();
    expect(rail().getByText("Small $0.3–$2B (1)")).toBeInTheDocument();
    expect(rail().queryByText(/\(100\)|\(150\)|\(250\)|\(2728\)/)).toBeNull();
  });

  test("switching USA → India recomputes the counts from the India rows", async () => {
    const [rows, setRows] = createSignal<MarketRow[]>(US_TIER_ROWS);
    mockUseMarketSnapshot.mockImplementation(() => ({
      ...hookResult(),
      rows: () => rows(),
      total: () => rows().length,
    }));
    r(() => <MarketScreenerPanel />);

    await selectUniverse("USA");
    // The universe switch raced hydration (autosave closed the latch), so
    // open the rail explicitly before reading its tier counts.
    fireEvent.click(screen.getByTestId("market-rail-toggle"));
    setRows(US_TIER_ROWS);
    expect(rail().getByText("Large $10–$200B (3)")).toBeInTheDocument();

    await selectUniverse("All NSE");
    setRows(INDIA_TIER_ROWS);
    expect(rail().getByText("Large (2)")).toBeInTheDocument();
    expect(rail().queryByText("Mega ≥$200B (1)")).toBeNull();
  });
});

describe("MarketScreenerPanel — F&O chip follows the universe's affordance", () => {
  function savedConfig(universe: "us" | "all_equity") {
    const base = defaultMarketConfig({ universe });
    return {
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: serializeMarketConfig({
        ...base,
        // Pin the rail open so the F&O toggle assertion below can render.
        railCollapsed: false,
        filters: { ...base.filters, fnoOnly: true, sectors: ["IT"] },
      }),
    };
  }

  const US_ROWS: MarketRow[] = [
    row("AAPL", { exchange: "NASDAQ", currency: "USD", sector: "IT", marketCapCr: null, marketCapUsdB: 3000 }),
    row("MSFT", { exchange: "NASDAQ", currency: "USD", sector: "IT", marketCapCr: null, marketCapUsdB: 2800 }),
  ];
  const INDIA_ROWS: MarketRow[] = [
    row("RELIANCE", { sector: "IT", fno: true }),
    row("MPHASIS", { sector: "IT", fno: false }),
  ];

  test("a saved US config with fnoOnly:true keeps every US row and shows no F&O chip or toggle", async () => {
    // US rows carry `fno:false` from the backend, so an inherited fnoOnly used
    // to empty the table as well as leave a dead chip in the toolbar.
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: US_ROWS, total: US_ROWS.length }));
    mockGetUserConfig.mockResolvedValue(savedConfig("us") as never);

    r(() => <MarketScreenerPanel />);

    // Wait for hydration: the sector chip is the positive signal the saved
    // config landed (so this is not a pass-before-hydration false positive).
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:IT")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("market-filter-chip-fno")).toBeNull();
    expect(screen.queryByTestId("market-filter-fno")).toBeNull();
    expect(screen.getByTestId("market-filter-count")).toHaveTextContent("1");
    expect(screen.getByTestId("market-row-AAPL")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-MSFT")).toBeInTheDocument();
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("2 / 2");
  });

  test("an India config keeps its F&O chip, toggle and filtering", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: INDIA_ROWS, total: INDIA_ROWS.length }));
    mockGetUserConfig.mockResolvedValue(savedConfig("all_equity") as never);

    r(() => <MarketScreenerPanel />);

    // F&O chip precedes the sector chip in builder order — first inline.
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-fno")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-filter-chip-fno")).toBeInTheDocument();
    expect(screen.getByTestId("market-filter-fno")).toBeInTheDocument();
    expect(screen.getByTestId("market-filter-count")).toHaveTextContent("2");
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-MPHASIS")).toBeNull();
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 2");
  });
});

describe("MarketScreenerPanel — chart icon routes by exchange", () => {
  const US_CHART_ROWS: MarketRow[] = [
    row("AAPL", { exchange: "NASDAQ", currency: "USD" }),
    row("MSFT", { exchange: "NYSE", currency: "USD" }),
    row("BRK.B", { exchange: "AMEX", currency: "USD" }),
  ];

  beforeEach(() => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: US_CHART_ROWS, total: US_CHART_ROWS.length }),
    );
  });

  test("US rows on NASDAQ, NYSE and AMEX all navigate to the in-app chart", () => {
    renderPanel();
    fireEvent.click(screen.getByTestId("market-chart-AAPL"));
    fireEvent.click(screen.getByTestId("market-chart-MSFT"));
    fireEvent.click(screen.getByTestId("market-chart-BRK.B"));

    expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/AAPL?market=usa");
    expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/MSFT?market=usa");
    // Dots in a symbol survive unchanged.
    expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/BRK.B?market=usa");
    expect(routerMocks.navigate).not.toHaveBeenCalledWith("/chart/BRK-B?market=usa");
  });

  test("an India row keeps the dock path and never navigates", () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult());
    const open = vi.fn();
    const dockValue: SymbolDockApi = {
      preview: () => {},
      endPreview: () => {},
      open,
      close: () => {},
      pinned: false,
      setOutlet: () => {},
      symbol: () => null,
      mode: () => "chart",
    };
    render(() => (
      <UIProvider>
        <SymbolDockContext.Provider value={dockValue}>
          <MarketScreenerPanel />
        </SymbolDockContext.Provider>
      </UIProvider>
    ));

    fireEvent.click(screen.getByTestId("market-chart-RELIANCE"));
    expect(open).toHaveBeenCalledWith("RELIANCE");
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  function renderWithMockDock(
    open: SymbolDockApi["open"],
    initial?: { initialView?: "vis"; initialVis?: string },
  ) {
    const dockValue: SymbolDockApi = {
      preview: () => {},
      endPreview: () => {},
      open,
      close: () => {},
      pinned: false,
      setOutlet: () => {},
      symbol: () => null,
      mode: () => "chart",
    };
    render(() => (
      <UIProvider>
        <SymbolDockContext.Provider value={dockValue}>
          <MarketScreenerPanel {...initial} />
        </SymbolDockContext.Provider>
      </UIProvider>
    ));
  }

  test("row-body click forwards the US exchange to the dock", () => {
    const open = vi.fn();
    renderWithMockDock(open);
    fireEvent.click(screen.getByTestId("market-row-AAPL"));
    expect(open).toHaveBeenCalledWith("AAPL", "chart", "NASDAQ");
  });

  test("USA theme member click forwards the usa market so yfinance is used instead of Upstox", async () => {
    const open = vi.fn();
    renderWithMockDock(open, { initialView: "vis", initialVis: "themes" });
    expect(await screen.findByTestId("theme-board")).toBeInTheDocument();
    chooseUniverse("USA");
    await waitFor(() => expect(themeBoardStub.latestProps.currency).toBe("USD"));
    themeBoardStub.latestProps.onSymbolClick?.("NET");
    expect(open).toHaveBeenCalledWith("NET", "chart", "usa");
  });

  test("symbol-text click forwards the US exchange to the dock", () => {
    const open = vi.fn();
    renderWithMockDock(open);
    fireEvent.click(screen.getByTestId("market-symbol-AAPL"));
    expect(open).toHaveBeenCalledWith("AAPL", "chart", "NASDAQ");
  });

  test("row click below the 1200px dock gate still forwards exchange to dock.open", () => {
    // Provider navigates instead of docking below 1200px (pinned in
    // SymbolDockProvider.test.tsx); the panel contract is forwarding.
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const open = vi.fn();
    renderWithMockDock(open);
    fireEvent.click(screen.getByTestId("market-row-AAPL"));
    expect(open).toHaveBeenCalledWith("AAPL", "chart", "NASDAQ");
  });

  test("a vis onSymbolClick carries the row exchange to the dock", async () => {
    const open = vi.fn();
    renderWithMockDock(open);
    fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));
    fireEvent.click(within(screen.getByTestId("market-vis-selector")).getByText("Themes"));
    expect(await screen.findByTestId("theme-board")).toBeInTheDocument();

    themeBoardStub.latestProps?.onSymbolClick?.("AAPL");

    expect(open).toHaveBeenCalledWith("AAPL", "chart", "NASDAQ");
  });

  test("an India row-body click keeps the dock path with its NSE exchange", () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult());
    const open = vi.fn();
    renderWithMockDock(open);
    fireEvent.click(screen.getByTestId("market-row-RELIANCE"));
    expect(open).toHaveBeenCalledWith("RELIANCE", "chart", "NSE");
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });
});

describe("MarketScreenerPanel — embedded Value view", () => {
  const toggle = () => screen.getByTestId("market-view-toggle");
  const choose = (label: string) => fireEvent.click(within(toggle()).getByText(label));

  const valueRow = (symbol: string, exchange: string): ValueRow => ({
    symbol,
    name: `${symbol} Ltd`,
    exchange,
    currency: "INR",
    price: 100,
    change: 0.5,
    mcap_bn: 10,
    rev_bn: 5,
    pe: 9,
    ps: 1,
    pb: 1,
    fcf_yield: 4,
    div_yield: 1,
    roe: 12,
    gross_margin: 30,
    op_margin: 15,
    rev_yoy: 5,
    eps_yoy: 4,
    debt_to_equity: 0.2,
    current_ratio: 1.5,
    rsi: 45,
    vs_200dma: 1,
    off_52w_high: -10,
    score: 70,
    subscores: { value: 70, quality: 70, growth: 70, health: 70 },
    peer: { bucket: "Banks", pe_median: 11, roe_median: 10, fcf_yield_median: 3 },
    flags: [],
    derived: {
      fcf_yield: 4,
      earnings_yield: 10,
      vs_200dma: 1,
      off_52w_high: -10,
      distorted_pe: false,
    },
  });

  const valueResponse = (rows: ValueRow[]): ValueScanResponse => ({
    market: "india",
    currency: "INR",
    as_of: "2026-11-17T10:00:00+05:30",
    scanned: rows.length,
    matched: rows.length,
    fields_complete: true,
    filters_applied: {},
    warnings: [],
    rows,
    sectors: [],
  });

  const renderWithDock = (open: SymbolDockApi["open"], jsx: () => JSX.Element) => {
    const dockValue: SymbolDockApi = {
      preview: () => {},
      endPreview: () => {},
      open,
      close: () => {},
      pinned: false,
      setOutlet: () => {},
      symbol: () => null,
      mode: () => "chart",
    };
    render(() => (
      <UIProvider>
        <SymbolDockContext.Provider value={dockValue}>{jsx()}</SymbolDockContext.Provider>
      </UIProvider>
    ));
  };

  test("clicking a chart-eligible Value row opens the same symbol dock as the table", async () => {
    const open = vi.fn();
    mockValueScan.mockResolvedValue(valueResponse([valueRow("RELIANCE", "NSE")]));
    renderWithDock(open, () => <MarketScreenerPanel initialView="value" />);
    await screen.findByTestId("value-row-RELIANCE", {}, { timeout: 3000 });

    fireEvent.click(screen.getByTestId("value-row-RELIANCE"));

    expect(open).toHaveBeenCalledTimes(1);
    // The row's exchange travels into selectAndOpen so the dock routes by market.
    expect(open).toHaveBeenCalledWith("RELIANCE", "chart", "NSE");
    expect(routerMocks.navigate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("value-detail-RELIANCE")).not.toBeInTheDocument();
  });

  test("clicking a US Value row forwards its exchange to the dock", async () => {
    const open = vi.fn();
    mockValueScan.mockResolvedValue(valueResponse([valueRow("AAPL", "NASDAQ")]));
    renderWithDock(open, () => <MarketScreenerPanel initialView="value" />);
    await screen.findByTestId("value-row-AAPL", {}, { timeout: 3000 });

    fireEvent.click(screen.getByTestId("value-row-AAPL"));

    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("AAPL", "chart", "NASDAQ");
    expect(routerMocks.navigate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("value-detail-AAPL")).not.toBeInTheDocument();
  });

  test("a Value row with no in-app chart keeps its detail drawer and never opens the dock", async () => {
    const open = vi.fn();
    mockValueScan.mockResolvedValue(valueResponse([valueRow("VOD", "LSE")]));
    renderWithDock(open, () => <MarketScreenerPanel initialView="value" />);
    await screen.findByTestId("value-row-VOD", {}, { timeout: 3000 });

    fireEvent.click(screen.getByTestId("value-row-VOD"));

    expect(open).not.toHaveBeenCalled();
    expect(screen.getByTestId("value-detail-VOD")).toBeInTheDocument();
  });

  test("initialView=value starts in the Value view", async () => {
    r(() => <MarketScreenerPanel initialView="value" />);
    expect(await screen.findByTestId("value-panel", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByTestId("market-search")).not.toBeInTheDocument();
  });

  test("the Value host applies the real DEEP preset and shows it in the selector", async () => {
    mockValueScan.mockResolvedValue(valueResponse([valueRow("RELIANCE", "NSE")]));
    r(() => <MarketScreenerPanel initialView="value" />);
    await screen.findByTestId("value-row-RELIANCE", {}, { timeout: 3000 });

    fireEvent.click(screen.getByTestId("value-preset-gallery"));
    expect(screen.queryByTestId("market-value-preset")).toBeNull();
    fireEvent.click(screen.getByTestId("value-preset-apply-DEEP"));

    await waitFor(
      () =>
        expect(mockValueScan).toHaveBeenLastCalledWith(
          expect.objectContaining({ preset: "DEEP" }),
          expect.anything(),
        ),
      { timeout: 3000 },
    );
    const select = within(screen.getByTestId("value-preset-select")).getByRole(
      "combobox",
    ) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("DEEP"));
    expect(screen.getByTestId("value-preset-current")).toHaveTextContent("Deep");
    expect(screen.queryByTestId("market-preset-gallery")).toBeNull();
  });

  test("manual bounds in the Value gallery reach the scan, not a dead market state", async () => {
    mockValueScan.mockResolvedValue(valueResponse([valueRow("RELIANCE", "NSE")]));
    r(() => <MarketScreenerPanel initialView="value" />);
    await screen.findByTestId("value-row-RELIANCE", {}, { timeout: 3000 });
    fireEvent.click(screen.getByTestId("value-preset-gallery"));

    expect(screen.queryByTestId("market-filter-peMax-input")).toBeNull();
    fireEvent.input(screen.getByTestId("value-filter-max_pe-input"), {
      target: { value: "12" },
    });
    await waitFor(
      () => expect(mockValueScan.mock.calls.at(-1)?.[0]?.max_pe).toBe(12),
      { timeout: 3000 },
    );
  });

  test("a mover preset from the Value gallery applies to the Market table", async () => {
    mockValueScan.mockResolvedValue(valueResponse([valueRow("RELIANCE", "NSE")]));
    r(() => <MarketScreenerPanel initialView="value" />);
    await screen.findByTestId("value-row-RELIANCE", {}, { timeout: 3000 });
    fireEvent.click(screen.getByTestId("value-preset-gallery"));
    fireEvent.click(screen.getByTestId("preset-movers-toggle"));
    fireEvent.click(screen.getByTestId("market-mover-gainers"));

    await waitFor(() =>
      expect(screen.getByTestId("market-table-region")).not.toHaveClass("hidden"),
    );
    expect(screen.queryByTestId("value-panel")).toBeNull();
    expect(screen.getByTestId("market-filter-chip-mcap")).toHaveTextContent(
      "MCap ≥ 500 Cr",
    );
  });

  test("the Value button renders the panel and hides the Market-only chrome", async () => {
    r(() => <MarketScreenerPanel />);
    expect(screen.getByTestId("market-search")).toBeInTheDocument();

    await choose("Deep Value");

    expect(await screen.findByTestId("value-panel", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByTestId("market-value-region")).toBeInTheDocument();
    // The embedded panel has no second market selector: the Market universe
    // select stays as the single source of truth.
    expect(screen.getByTestId("market-universe-select")).toBeInTheDocument();
    expect(screen.queryByTestId("value-market-tabs")).not.toBeInTheDocument();
    for (const id of [
      "market-search",
      "market-filter-rail",
      "market-rail-toggle",
      "market-grid",
      "market-refresh",
      "market-mode-badge",
      "market-active-chips",
    ]) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
    expect(within(toggle()).getByText("Deep Value").closest("button")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  test("the active Market universe drives the value scan market", async () => {
    r(() => <MarketScreenerPanel />);
    await choose("Deep Value");
    await screen.findByTestId("value-panel", {}, { timeout: 3000 });
    await waitFor(() =>
      expect(mockValueScan).toHaveBeenCalledWith(
        expect.objectContaining({ market: "india" }),
        expect.anything(),
      ),
    );

    chooseUniverse("USA");

    await waitFor(
      () =>
        expect(mockValueScan).toHaveBeenCalledWith(
          expect.objectContaining({ market: "usa" }),
          expect.anything(),
        ),
      { timeout: 3000 },
    );
  });

  test("switching back restores the Market table with its filters intact", async () => {
    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("market-filter-above-sma200"));
    expect(screen.getByTestId("market-filter-chip-sma200")).toBeInTheDocument();
    const grid = screen.getByTestId("market-grid");

    await choose("Deep Value");
    await screen.findByTestId("value-panel", {}, { timeout: 3000 });
    expect(screen.queryByTestId("market-grid")).not.toBeInTheDocument();

    await choose("Table");
    expect(screen.getByTestId("market-search")).toBeInTheDocument();
    expect(screen.getByTestId("market-filter-chip-sma200")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    // The Market grid itself is remounted after the Value detour, so identity
    // is not asserted here — only that its data and filters came back.
    expect(grid.isConnected).toBe(false);
  });

  test("the Value view uses the shared view contract and restores search on return", async () => {
    const onViewChange = vi.fn();
    r(() => <MarketScreenerPanel onViewChange={onViewChange} />);
    const search = screen.getByTestId("market-search") as HTMLInputElement;
    fireEvent.input(search, { target: { value: "reliance" } });

    await choose("Deep Value");
    await screen.findByTestId("value-panel", {}, { timeout: 3000 });
    expect(onViewChange).toHaveBeenCalledWith("value");

    await choose("Table");
    expect(onViewChange).toHaveBeenLastCalledWith("table");
    expect((screen.getByTestId("market-search") as HTMLInputElement).value).toBe("reliance");
  });
});

describe("MarketScreenerPanel — market snapshot gating in Value view", () => {
  // The real hook fetches only while `enabled()` is true (proved in
  // useMarketSnapshotSolid.test.tsx), so this getter is the 0-vs-1 request boundary.
  const enabledForFirstCall = () =>
    mockUseMarketSnapshot.mock.calls[0]?.[1]?.enabled?.() as boolean | undefined;

  test("Value view gates the market snapshot: off in Value, off after a universe switch, on at Table", async () => {
    renderPanel({ initialView: "value" });
    await screen.findByTestId("value-panel", {}, { timeout: 3000 });

    expect(enabledForFirstCall()).toBe(false);
    expect(screen.getByTestId("market-value-region")).toBeInTheDocument();

    chooseUniverse("USA");
    await waitFor(() =>
      expect(mockValueScan).toHaveBeenCalledWith(
        expect.objectContaining({ market: "usa" }),
        expect.anything(),
      ),
    );
    expect(enabledForFirstCall()).toBe(false);

    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Table"));
    expect(screen.getByTestId("market-search")).toBeInTheDocument();
    expect(enabledForFirstCall()).toBe(true);
  });
});

describe("MarketScreenerPanel — wire format", () => {
  const wireOption = () =>
    mockUseMarketSnapshot.mock.calls[0]?.[1] as { wireFormat?: string } | undefined;

  test("defaults to the columnar layout", () => {
    r(() => <MarketScreenerPanel />);
    expect(wireOption()?.wireFormat).toBe("columns");
  });

  test("?wire=json requests the legacy JSON envelope instead", () => {
    window.history.replaceState({}, "", "/?tab=market&wire=json");
    r(() => <MarketScreenerPanel />);
    expect(wireOption()?.wireFormat).toBeUndefined();
  });

  test("an explicit prop wins over the query string", () => {
    window.history.replaceState({}, "", "/?wire=json");
    r(() => <MarketScreenerPanel wireFormat="columns" />);
    expect(wireOption()?.wireFormat).toBe("columns");
  });

  test("wireFormat='json' forces the legacy envelope", () => {
    r(() => <MarketScreenerPanel wireFormat="json" />);
    expect(wireOption()?.wireFormat).toBeUndefined();
  });
});

describe("MarketScreenerPanel — wait for saved config before the first snapshot", () => {
  test("does not enable the table fetch until market.filters settles", async () => {
    let resolveConfig: (value: unknown) => void = () => {};
    mockGetUserConfig.mockReturnValue(
      new Promise((resolve) => {
        resolveConfig = resolve;
      }) as never,
    );
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: [], total: 0, snapshot: null, isLoading: false }),
    );

    r(() => <MarketScreenerPanel />);

    const options = mockUseMarketSnapshot.mock.calls[0]?.[1] as
      | { enabled?: () => boolean }
      | undefined;
    expect(options?.enabled?.()).toBe(false);
    expect(screen.getByTestId("market-skeleton")).toBeInTheDocument();
    // Two hook instances: the selected universe and the idle all-equity one.
    expect(mockUseMarketSnapshot).toHaveBeenCalledTimes(2);

    resolveConfig({
      scope: "market.filters",
      version: 1,
      saved: false,
      updated_at: null,
      config: serializeMarketConfig(defaultMarketConfig()),
    });

    await waitFor(() => expect(options?.enabled?.()).toBe(true));
    expect(mockUseMarketSnapshot).toHaveBeenCalledTimes(2);
  });
});

describe("MarketScreenerPanel — manual refresh is a forced scan", () => {
  test("the refresh button asks the hook to bypass the server cache", async () => {
    const refresh = vi.fn();
    mockUseMarketSnapshot.mockReturnValue(hookResult({ refresh }));
    r(() => <MarketScreenerPanel />);

    await waitFor(() => expect(screen.getByTestId("market-refresh")).not.toBeDisabled());
    fireEvent.click(screen.getByTestId("market-refresh"));

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith(true);
  });

  test("the refresh button stays disabled while a fetch is in flight", () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ isLoading: true }));
    r(() => <MarketScreenerPanel />);

    expect(screen.getByTestId("market-refresh")).toBeDisabled();
  });

  test("the error retries stay unforced so they reuse the server cache", async () => {
    const refresh = vi.fn();
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: [], total: 0, snapshot: null, error: new Error("boom"), refresh }),
    );
    r(() => <MarketScreenerPanel />);

    await waitFor(() => expect(screen.getByTestId("market-retry")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("market-retry"));

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh.mock.calls[0][0]).not.toBe(true);
  });
});

describe("MarketScreenerPanel — map sizing metric (colorBy wire field)", () => {
  const metricValue = () =>
    (screen.getByTestId("market-map-metric").querySelector("select") as HTMLSelectElement).value;
  const savedColorByIs = (value: string): boolean =>
    mockPutUserConfig.mock.calls.some(
      ([scope, config]) =>
        scope === "market.filters" && (config as Record<string, unknown>).colorBy === value,
    );
  const backToTable = () =>
    fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Table"));

  test("a saved colorBy restores into the map's metric select after hydration", async () => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows: ROWS, total: ROWS.length }));
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: serializeMarketConfig({
        ...defaultMarketConfig({ universe: "nifty500" }),
        view: "vis",
        sizeBy: "rsi",
      }),
    });

    r(() => <MarketScreenerPanel />);
    await screen.findByTestId("market-map-view");

    // The restored size metric wins over the sort-derived seed (mcap_desc ->
    // market_cap). A select still on market_cap means sizeBy never reached the
    // map.
    await waitFor(() => expect(metricValue()).toBe("rsi"));
    await backToTable();
  });

  test("changing the colour metric persists it without refetching the snapshot", async () => {
    const refresh = vi.fn();
    mockUseMarketSnapshot.mockReturnValue(hookResult({ refresh }));
    renderPanel();

    const snapshotOptions = mockUseMarketSnapshot.mock.calls[0]?.[1] as
      | { enabled?: () => boolean }
      | undefined;
    await waitFor(() => expect(snapshotOptions?.enabled?.()).toBe(true));
    const callsAfterHydration = mockUseMarketSnapshot.mock.calls.length;

    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));
    const metric = screen.getByTestId("market-map-metric").querySelector("select")!;
    fireEvent.input(metric, { target: { value: "rsi" } });
    await waitFor(() => expect(savedColorByIs("rsi")).toBe(true), { timeout: 4000 });

    fireEvent.input(metric, { target: { value: "relative_volume" } });
    // Wiring proof first: the choice must actually reach the panel (fails on
    // unwired code), otherwise a no-refetch assertion passes trivially.
    await waitFor(() => expect(savedColorByIs("relative_volume")).toBe(true), { timeout: 4000 });

    // Colour is a pure paint change: the enabled gate and the hook subscription
    // stay put, and no forced refresh is issued.
    expect(snapshotOptions?.enabled?.()).toBe(true);
    expect(mockUseMarketSnapshot).toHaveBeenCalledTimes(callsAfterHydration);
    expect(refresh).not.toHaveBeenCalled();
    await backToTable();
  }, 10000);

  test("legacy payload with colorBy: 'market_cap' (no sizeBy) migrates to Day Change", () => {
    const parsed = parseMarketConfig({
      universe: "all_equity",
      filters: defaultMarketFilters("all_equity"),
      view: "vis",
      colorBy: "market_cap",
    });
    expect(parsed).not.toBeNull();
    // Old market_cap default is treated as legacy → resets to Day Change
    expect(parsed!.sizeBy).toBe(DEFAULT_MARKET_SIZE_METRIC);
    expect(parsed!.colorBy).toBe(DEFAULT_MARKET_SIZE_METRIC);
  });

  test("explicit sizeBy: 'market_cap' in payload persists and restores Market Cap", () => {
    const serialized = serializeMarketConfig({
      ...defaultMarketConfig({ universe: "all_equity" }),
      sizeBy: "market_cap",
    });
    expect(serialized.sizeBy).toBe("market_cap");
    expect(serialized.colorBy).toBe("market_cap");

    const parsed = parseMarketConfig(serialized);
    expect(parsed).not.toBeNull();
    expect(parsed!.sizeBy).toBe("market_cap");
    expect(parsed!.colorBy).toBe("market_cap");
  });

  test("legacy non-default colorBy (e.g., 'rsi') is preserved in sizeBy", () => {
    const parsed = parseMarketConfig({
      universe: "all_equity",
      filters: defaultMarketFilters("all_equity"),
      view: "vis",
      colorBy: "rsi",
    });
    expect(parsed).not.toBeNull();
    // Non-default intentional choice is preserved
    expect(parsed!.sizeBy).toBe("rsi");
    expect(parsed!.colorBy).toBe("rsi");
  });
});

describe("MarketScreenerPanel — one hoisted Size by control in Vis mode", () => {
  const openVis = async () => {
    r(() => <MarketScreenerPanel />);
    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));
  };
  const sizeSelect = () =>
    screen.getByTestId("market-map-metric").querySelector("select") as HTMLSelectElement;
  const lastOption = () =>
    echartsStub.chart.setOption.mock.calls.at(-1)?.[0] as
      | { series?: Array<{ data?: Array<{ metricLabel?: string; children?: Array<{ metricLabel?: string }> }> }> }
      | undefined;
  test("one Size by control in the Vis toolbar drives flat and grouped heatmaps, and survives a group switch", async () => {
    await openVis();
    expect(screen.getAllByTestId("market-map-metric")).toHaveLength(1);
    expect(
      within(screen.getByTestId("market-vis-toolbar")).getByTestId("market-map-metric"),
    ).toBeInTheDocument();
    // The heatmap's own toolbar carries Group by here — no second Size by.
    expect(screen.getByTestId("market-map-toolbar")).toBeInTheDocument();
    expect(within(screen.getByTestId("market-map-toolbar")).queryByTestId("market-map-metric")).toBeNull();
    expect(screen.getByTestId("market-map-group")).toBeInTheDocument();

    const groupBox = () => screen.getByTestId("market-map-group") as HTMLInputElement;
    expect(groupBox().checked).toBe(true);
    expect(await screen.findByTestId("market-map-grouped-canvas")).toBeInTheDocument();

    fireEvent.input(sizeSelect(), { target: { value: "rsi" } });
    expect(sizeSelect().value).toBe("rsi");
    await waitFor(() =>
      expect(lastOption()?.series?.[0]?.data?.[0]?.children?.[0]?.metricLabel).toBe("RSI"),
    );

    fireEvent.click(groupBox());
    expect(await screen.findByTestId("market-map-canvas")).toBeInTheDocument();
    expect(screen.getAllByTestId("market-map-metric")).toHaveLength(1);
    expect(sizeSelect().value).toBe("rsi");
    await waitFor(() => expect(lastOption()?.series?.[0]?.data?.[0]?.metricLabel).toBe("RSI"));

    fireEvent.input(sizeSelect(), { target: { value: "market_cap" } });
    fireEvent.click(groupBox());
    expect(await screen.findByTestId("market-map-grouped-canvas")).toBeInTheDocument();
    expect(sizeSelect().value).toBe("market_cap");
  });
});

describe("MarketScreenerPanel — Vis heatmap default size and toolbar row height", () => {
  const sizeSelect = () =>
    screen.getByTestId("market-map-metric").querySelector("select") as HTMLSelectElement;

  test("starts sized by day change and the config store's default echo does not reset it", async () => {
    r(() => <MarketScreenerPanel initialView="vis" />);
    await screen.findByTestId("market-vis-toolbar");
    // The metric default is about sizing, not grouping: read the flat series.
    await ungroupMap();
    expect(sizeSelect().value).toBe(DEFAULT_MARKET_SIZE_METRIC);

    await waitFor(() => expect(mockGetUserConfig).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The store hydrates defaults (colorBy=change_pct) even with no saved row.
    // That legacy default is not a user choice and must not undo this one.
    expect(mockGetUserConfig).toHaveBeenCalled();
    expect(sizeSelect().value).toBe(DEFAULT_MARKET_SIZE_METRIC);
    expect(
      (
        echartsStub.chart.setOption.mock.calls.at(-1)?.[0] as
          | { series?: Array<{ data?: Array<{ metricLabel?: string }> }> }
          | undefined
      )?.series?.[0]?.data?.[0]?.metricLabel,
    ).toBe("Day Change");
  });

  test("a persisted size metric still wins over the default", async () => {
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: serializeMarketConfig(
        defaultMarketConfig({ sizeBy: "rsi", view: "vis" }),
      ),
    });

    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(sizeSelect().value).toBe("rsi"));
    expect(sizeSelect().value).not.toBe(DEFAULT_MARKET_SIZE_METRIC);
  });

  test("the vis controls sit in the fixed-height pill, not a flow band", async () => {
    r(() => <MarketScreenerPanel initialView="vis" />);
    await screen.findByTestId("market-vis-toolbar");

    // §8.3 pill contract: the vis segment lives inside the 32px floating
    // pill overlaid in main — zero layout height, never a band.
    const pill = screen.getByTestId("market-view-pill");
    expect(pill).toHaveClass("h-8");
    expect(pill.contains(screen.getByTestId("market-vis-toolbar"))).toBe(true);
    expect(sizeSelect().value).toBe(DEFAULT_MARKET_SIZE_METRIC);
  });

  test("the size band shares the pill row with the selector", async () => {
    r(() => <MarketScreenerPanel initialView="vis" />);
    await screen.findByTestId("market-vis-toolbar");

    // Pill contract (§8.3): selector cell and Size-by band are siblings in
    // one scrollable row — no wrap-to-second-line basis machinery.
    const cell = screen.getByTestId("market-vis-selector-cell");
    const band = screen.getByTestId("market-vis-size-band");
    expect(cell.parentElement).toBe(band.parentElement);
    expect(band.classList.contains("basis-full")).toBe(false);
    expect(within(band).getByTestId("market-map-metric")).toBeInTheDocument();
  });

  test("F11: a hovered vis tab stays visibly distinct from the selected pill", async () => {
    r(() => <MarketScreenerPanel initialView="vis" />);
    await screen.findByTestId("market-vis-toolbar");
    const selector = screen.getByTestId("market-vis-selector");
    const selected = within(selector).getByText("Heatmap");
    const hovered = within(selector).getByText("Sector 52W");

    expect(selected).toHaveAttribute("aria-pressed", "true");
    // The selection primitive's current selected paint (ui/selection.ts).
    expect(selected.className).toContain("bg-fin-primary/12");
    expect(selected.className).toContain("text-fin-primary");
    expect(hovered).toHaveAttribute("aria-pressed", "false");
    expect(hovered.className).toContain("text-fin-text-muted");
    expect(hovered.className).toContain("hover:bg-fin-surface-alt/60");
    expect(hovered.className).not.toContain("hover:text-fin-text");
  });

  test("F11 residual: vis region height follows content for list modes, fills for canvas modes", async () => {
    r(() => <MarketScreenerPanel initialView="vis" />);
    await screen.findByTestId("market-vis-selector");
    const region = () => screen.getByTestId("market-vis-region");
    const switchViz = async (label: string) => {
      await fireEvent.click(within(screen.getByTestId("market-vis-selector")).getByText(label));
    };

    // Heatmap is an ECharts canvas fill view: the region takes the full
    // main-column height so the canvas keeps a definite, tall box.
    expect(region()).toHaveClass("flex-1");
    expect(region().className).not.toContain("max-h-full");
    expect(region().contains(screen.getByTestId("market-map-view"))).toBe(true);

    // Themes is a short list view: the region sizes to its content (no
    // full-frame empty tail), capped at the available height so the
    // board's own overflow list keeps bounded internal scrolling.
    await switchViz("Themes");
    expect(screen.getByTestId("theme-board")).toBeInTheDocument();
    expect(region()).toHaveClass("flex-none");
    expect(region()).toHaveClass("max-h-full");
    expect(region().className).not.toContain("flex-1");
    // The content-region wrapper (flex-1 under the main column) carries the
    // height contract the vis region sizes against.
    expect(region().parentElement).toBe(screen.getByTestId("market-content-region"));
    expect(screen.getByTestId("market-content-region").parentElement).toBe(
      screen.getByTestId("market-main-column"),
    );

    // Money flow is chart-only (flex-1 ECharts host, no scrolling body), so
    // it takes the canvas fill contract instead of sizing to content.
    await switchViz("Money flow");
    expect(region()).toHaveClass("flex-1");
    expect(region().className).not.toContain("max-h-full");

    // Quadrant scatter canvases (e.g. Swing preset) use the same fill-height
    // contract so the chart does not collapse to its min-height floor.
    await switchViz("Quadrant");
    expect(await screen.findByTestId("market-quadrant-view")).toBeInTheDocument();
    expect(region()).toHaveClass("flex-1");
    expect(region().className).not.toContain("max-h-full");

    await switchViz("Heatmap");
    expect(region()).toHaveClass("flex-1");
  });
});

describe("MarketScreenerPanel — Vis toolbar (desktop pill)", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("the wide pill keeps its single row, labelled selector and one Size by control", async () => {
    r(() => <MarketScreenerPanel />);
    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));
    const toolbar = screen.getByTestId("market-vis-toolbar");
    expect(within(toolbar).getByTestId("market-vis-selector")).toHaveAccessibleName("Visualization");
    expect(screen.getByTestId("market-view-pill")).toHaveClass("h-8");
    expect(within(toolbar).getAllByTestId("market-map-metric")).toHaveLength(1);
    expect(within(toolbar).getAllByTestId("market-vis-selector")).toHaveLength(1);
  });
});

describe("MarketScreenerPanel — Vis selector bounded cell", () => {
  async function openVis() {
    r(() => <MarketScreenerPanel />);
    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Vis"));
    return screen.getByTestId("market-vis-toolbar");
  }

  test("the selector lives in a bounded cell, not as a direct flex child of the toolbar row", async () => {
    const toolbar = await openVis();
    const selector = screen.getByTestId("market-vis-selector");
    const cell = screen.getByTestId("market-vis-selector-cell");

    expect(cell.parentElement).toBe(toolbar);
    // The primitive owns one wrapper between its track and the bounded cell.
    expect(selector.parentElement?.parentElement).toBe(cell);
    expect(selector.parentElement).not.toBe(toolbar);
    expect(cell).toHaveClass("min-w-0");
    // Pins the primitive's inline-flex wrapper to the cell instead of letting
    // its w-full track resolve to the sum of the min-w-max items.
    expect(cell).toHaveClass("[&>div]:w-full");
    expect(cell).toHaveClass("[&>div]:max-w-full");
  });

  test("Size by is a separate band beside the selector inside the pill", async () => {
    const toolbar = await openVis();
    const cell = within(toolbar).getByTestId("market-vis-selector-cell");
    const band = within(toolbar).getByTestId("market-vis-size-band");

    expect(band).not.toBe(cell);
    expect(band.contains(cell)).toBe(false);
    expect(within(band).getByTestId("market-map-metric")).toBeInTheDocument();
    // Pill contract (§8.3): cell and band share one scrollable row — the old
    // basis-full second-line machinery is gone with the band.
    expect(cell.classList.contains("basis-full")).toBe(false);
    expect(band.classList.contains("basis-full")).toBe(false);
  });

  test("the bounded cell carries no fixed width or nowrap hack", async () => {
    await openVis();
    const cell = screen.getByTestId("market-vis-selector-cell") as HTMLElement;

    expect(cell.className).not.toMatch(/w-\[\d+px\]/);
    expect(cell.className).not.toContain("whitespace-nowrap");
    expect(cell.style.width).toBe("100%");
    expect(cell.style.maxWidth).toBe("100%");
  });
});

describe("MarketScreenerPanel — market breadth strip", () => {
  const BREADTH_ROWS: MarketRow[] = [
    row("UP", { change: 2, close: 130, volume: 2000 }),
    row("DOWN", { change: -1, close: 75, low52w: 75, volume: 1500 }),
    row("FLAT", { change: 0 }),
    row("ETF1", { etf: true, change: 9, close: 200 }),
  ];

  beforeEach(() => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({
        rows: BREADTH_ROWS,
        total: BREADTH_ROWS.length,
        asOf: "2026-11-22T09:41:00+05:30",
      }),
    );
  });

  test("the breadth cluster sits inside the command bar; no standalone band at desktop width", () => {
    r(() => <MarketScreenerPanel />);
    const toolbar = screen.getByTestId("market-toolbar");
    const breadth = screen.getByTestId("market-breadth");
    const toggle = screen.getByTestId("market-view-toggle");
    // §8.3: breadth is an inline cluster in the 40px command bar; the view
    // toggle moved to the floating pill inside main.
    expect(screen.getByTestId("market-command-bar").contains(breadth)).toBe(true);
    expect(toolbar.contains(breadth)).toBe(true);
    // The cluster wrapper keeps its full width in the command bar; the tab
    // strip and search absorb shrinkage instead of truncating the cluster.
    expect(breadth.parentElement).toHaveAttribute("data-testid", "market-breadth-cluster-slot");
    expect(breadth.parentElement?.className).toContain("flex-shrink-0");
    // At ≥1400px the search box caps at 120px (not 210px) so the shell tab
    // strip beside it fits the command bar instead of clipping Config.
    const searchSlot = screen.getByTestId("market-search").closest('[style*="max-width"]') as HTMLElement;
    expect(searchSlot.style.maxWidth).toBe("120px");
    expect(screen.getByTestId("market-view-pill").contains(toggle)).toBe(true);
    expect(breadth).toHaveAttribute("role", "region");
    // Below 1700px the cluster uses the compact form so the shell tabs fit
    // the command bar without clipping (full form returns at ≥1700px).
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("1▲ 1▼");
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("NH 1");
    // One canonical as-of: the mock stamp is +05:30, so the cluster shows
    // its IST wall time on any browser zone (ThemeBoard's asOfTime agrees).
    expect(screen.getByTestId("market-breadth-cluster-text").textContent).toContain("09:41");
    // Full detail stays one hover away (M15).
    expect(breadth.title).toContain("Unchanged");
    expect(breadth.title).toContain("Rows 4");
    expect(breadth.title).toContain("1 ETFs excluded");
  });

  test("breadth is computed from the full snapshot even after a filter narrows the table", async () => {
    // Breadth comes from the pre-filter aggregates payload, so narrowing
    // the returned rows (search "UP") leaves the cluster untouched while
    // the count pill keeps the pre-filter denominator.
    r(() => <MarketScreenerPanel />);
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("1▲ 1▼");

    fireEvent.input(screen.getByTestId("market-search"), { target: { value: "UP" } });
    // The rows predicate rides the 250ms search debounce.
    await waitFor(() =>
      expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 4"),
    );
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("1▲ 1▼");
  });

  test("at ≥1700px the breadth cluster returns to the full form", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("min-width: 1700px") || query.includes("min-width: 1400px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    r(() => <MarketScreenerPanel />);
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("Adv 1");
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("Dec 1");
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("Med");
  });

  // DEFECT B (click-all QA): the form is layout-derived from the live
  // viewport via `useMediaQuery("(min-width: 1700px)")`, so crossing the
  // cutoff by resizing must swap full <-> compact without a reload. The
  // stub below is a faithful matchMedia: one MQL per query, `matches`
  // recomputed from the simulated width, change listeners fired on resize.
  test("breadth cluster form follows a live resize across the 1700px cutoff (full -> compact -> full)", async () => {
    let width = 1750;
    const matchesFor = (query: string): boolean => {
      const min = /min-width:\s*(\d+)px/.exec(query);
      if (min) return width >= Number(min[1]);
      const max = /max-width:\s*(\d+)px/.exec(query);
      if (max) return width <= Number(max[1]);
      return false;
    };
    type MqlListener = (event: { matches: boolean; media: string }) => void;
    const mqls = new Map<
      string,
      {
        matches: boolean;
        media: string;
        onchange: null;
        listeners: Set<MqlListener>;
        addEventListener: (_type: string, handler: MqlListener) => void;
        removeEventListener: (_type: string, handler: MqlListener) => void;
        addListener: (handler: MqlListener) => void;
        removeListener: (handler: MqlListener) => void;
        dispatchEvent: () => boolean;
      }
    >();
    vi.stubGlobal("matchMedia", (query: string) => {
      let mql = mqls.get(query);
      if (!mql) {
        const listeners = new Set<MqlListener>();
        mql = {
          matches: matchesFor(query),
          media: query,
          onchange: null,
          listeners,
          addEventListener: (_type, handler) => listeners.add(handler),
          removeEventListener: (_type, handler) => listeners.delete(handler),
          addListener: (handler) => listeners.add(handler),
          removeListener: (handler) => listeners.delete(handler),
          dispatchEvent: () => true,
        };
        mqls.set(query, mql);
      }
      return mql;
    });
    const setWidth = (next: number) => {
      width = next;
      for (const mql of mqls.values()) {
        const matches = matchesFor(mql.media);
        if (matches !== mql.matches) {
          mql.matches = matches;
          for (const handler of mql.listeners) handler({ matches, media: mql.media });
        }
      }
    };

    r(() => <MarketScreenerPanel />);
    const clusterText = () => screen.getByTestId("market-breadth-cluster-text");
    await waitFor(() => expect(clusterText()).toHaveTextContent("Adv 1"));
    expect(clusterText()).toHaveTextContent("Med");
    expect(screen.getByTestId("market-breadth-filter-medianSort")).toBeInTheDocument();

    // 1750 -> 1600 crosses below 1700: full form must shed to compact.
    setWidth(1600);
    await waitFor(() => expect(clusterText()).toHaveTextContent("NH 1"));
    expect(clusterText().textContent).not.toContain("Adv 1");
    expect(screen.queryByTestId("market-breadth-filter-medianSort")).toBeNull();

    // ...and back up across the cutoff without a reload.
    setWidth(1750);
    await waitFor(() => expect(clusterText()).toHaveTextContent("Adv 1"));
    expect(clusterText()).toHaveTextContent("Med");
    expect(screen.getByTestId("market-breadth-filter-medianSort")).toBeInTheDocument();
  });

  test("hidden in Deep Value like the chips row", async () => {
    r(() => <MarketScreenerPanel />);
    expect(screen.getByTestId("market-breadth")).toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "Deep Value" }));
    await screen.findByTestId("market-value-region");
    expect(screen.queryByTestId("market-breadth")).not.toBeInTheDocument();
  });

  test("hidden for the US universe but replaced by dimmed cluster text", async () => {
    r(() => <MarketScreenerPanel />);
    expect(screen.getByTestId("market-breadth")).toBeInTheDocument();
    chooseUniverse("USA");
    expect(screen.queryByTestId("market-breadth")).not.toBeInTheDocument();
    // Inside the command bar, no band whose height needs protecting (§8.3).
    const unavailable = screen.getByTestId("market-breadth-unavailable");
    expect(unavailable).toHaveTextContent("Breadth —");
    expect(screen.getByTestId("market-command-bar").contains(unavailable)).toBe(true);
  });

  test("loading and empty states come from the snapshot hook", async () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: [], total: 0, snapshot: null, isLoading: true }),
    );
    r(() => <MarketScreenerPanel />);
    expect(screen.getByTestId("market-breadth-loading")).toBeInTheDocument();
    cleanup();

    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: [], total: 0, snapshot: null, isLoading: false }),
    );
    r(() => <MarketScreenerPanel />);
    // The empty state appears once config hydration releases the loading gate.
    await waitFor(() =>
      expect(screen.getByTestId("market-breadth-empty-text")).toHaveTextContent("Breadth —"),
    );
  });

  test("clicking Adv sets the advancer day bound (change_min=0.01); clicking again clears it", async () => {
    r(() => <MarketScreenerPanel />);
    await waitFor(() =>
      expect(screen.getByTestId("market-breadth-filter-advancers")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("market-breadth-filter-advancers"));
    // Backend bounds are inclusive, so advancers (change > 0) ride the
    // smallest positive tick instead of change_min=0 (which admits flats).
    expect(latestSnapshotFilterParams()?.change_min).toBe("0.01");
    expect(latestSnapshotFilterParams()?.change_max).toBeUndefined();
    expect(screen.getByTestId("market-filter-chip-day")).toBeInTheDocument();
    expect(screen.getByTestId("market-breadth-filter-advancers")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByTestId("market-breadth-filter-advancers"));
    expect(latestSnapshotFilterParams()?.change_min).toBeUndefined();
    expect(latestSnapshotFilterParams()?.change_max).toBeUndefined();
    expect(screen.queryByTestId("market-filter-chip-day")).toBeNull();
    expect(screen.getByTestId("market-breadth-filter-advancers")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  test("clicking NewH narrows to close-at-52W-high rows behind a removable session chip", async () => {
    r(() => <MarketScreenerPanel />);
    await waitFor(() =>
      expect(screen.getByTestId("market-breadth-filter-newHighs")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("market-breadth-filter-newHighs"));
    // Session-local: nothing goes to the snapshot endpoint for this kind.
    expect(latestSnapshotFilterParams()?.change_min).toBeUndefined();
    expect(latestSnapshotFilterParams()?.change_max).toBeUndefined();
    const chip = screen.getByTestId("market-breadth-chip");
    expect(chip).toHaveTextContent("At 52W high");
    expect(screen.getByTestId("market-breadth-filter-newHighs")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Touch-only: every day-dimension button stays unpressed.
    expect(screen.getByTestId("market-breadth-filter-advancers")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByTestId("market-breadth-filter-decliners")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    // UP closes at 130 >= its 120 high52w; DOWN (75/60) and FLAT (100/120) do not.
    expect(screen.getByTestId("market-row-UP")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-DOWN")).toBeNull();
    expect(screen.queryByTestId("market-row-FLAT")).toBeNull();

    fireEvent.click(chip);
    expect(screen.queryByTestId("market-breadth-chip")).toBeNull();
    expect(screen.getByTestId("market-row-DOWN")).toBeInTheDocument();
    expect(screen.getByTestId("market-breadth-filter-newHighs")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  test("clicking Med cycles the sort day-desc -> day-asc -> default", async () => {
    // Full cluster form (the only one carrying the Med segment) at >=1700px.
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("min-width: 1700px") || query.includes("min-width: 1400px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const rowOrder = () =>
      Array.from(document.querySelectorAll('[data-testid^="market-row-"]')).map((el) =>
        el.getAttribute("data-testid"),
      );
    const dayHeader = () => document.getElementById("paper-tanstack-header-day_change");
    const medButton = () => screen.getByTestId("market-breadth-filter-medianSort");

    r(() => <MarketScreenerPanel />);
    await waitFor(() => expect(medButton()).toBeInTheDocument());

    fireEvent.click(medButton());
    expect(medButton()).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(rowOrder()[0]).toBe("market-row-ETF1"));
    expect(dayHeader()).toHaveAttribute("aria-sort", "descending");

    fireEvent.click(medButton());
    expect(medButton()).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(rowOrder()[0]).toBe("market-row-DOWN"));
    expect(dayHeader()).toHaveAttribute("aria-sort", "ascending");

    fireEvent.click(medButton());
    expect(medButton()).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(dayHeader()?.getAttribute("aria-sort")).not.toBe("descending"));
    await waitFor(() => expect(dayHeader()?.getAttribute("aria-sort")).not.toBe("ascending"));
  });

  test("Adv -> Dec direct switch replaces the day bounds cleanly (no min>max stuck)", async () => {
    r(() => <MarketScreenerPanel />);
    await waitFor(() =>
      expect(screen.getByTestId("market-breadth-filter-advancers")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("market-breadth-filter-advancers"));
    expect(latestSnapshotFilterParams()?.change_min).toBe("0.01");

    fireEvent.click(screen.getByTestId("market-breadth-filter-decliners"));
    expect(latestSnapshotFilterParams()?.change_min).toBeUndefined();
    expect(latestSnapshotFilterParams()?.change_max).toBe("-0.01");
    expect(screen.getByTestId("market-breadth-filter-decliners")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("market-breadth-filter-advancers")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByTestId("market-row-DOWN")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-UP")).toBeNull();
    expect(screen.queryByTestId("market-row-FLAT")).toBeNull();
  });

  test("NewH -> NewL switch replaces the session touch (old predicate does not linger)", async () => {
    r(() => <MarketScreenerPanel />);
    await waitFor(() =>
      expect(screen.getByTestId("market-breadth-filter-newHighs")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("market-breadth-filter-newHighs"));
    expect(screen.getByTestId("market-breadth-chip")).toHaveTextContent("At 52W high");
    expect(screen.getByTestId("market-row-UP")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("market-breadth-filter-newLows"));
    expect(screen.getByTestId("market-breadth-chip")).toHaveTextContent("At 52W low");
    expect(latestSnapshotFilterParams()?.change_min).toBeUndefined();
    expect(latestSnapshotFilterParams()?.change_max).toBeUndefined();
    expect(screen.getByTestId("market-row-DOWN")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-UP")).toBeNull();
  });

  test("Adv + NewH combine with AND semantics (only rows satisfying both survive)", async () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({
        rows: [
          row("BOTH", { change: 2, close: 130, high52w: 120 }),
          row("ADVONLY", { change: 3, close: 100, high52w: 120 }),
          row("HIGHDECLINER", { change: -2, close: 130, high52w: 120 }),
          row("NEITHER", { change: -1, close: 90, high52w: 120 }),
        ],
        total: 4,
        asOf: "2026-11-22T09:41:00+05:30",
      }),
    );
    r(() => <MarketScreenerPanel />);
    await waitFor(() =>
      expect(screen.getByTestId("market-breadth-filter-advancers")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("market-breadth-filter-advancers"));
    expect(screen.getByTestId("market-row-BOTH")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-ADVONLY")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("market-breadth-filter-newHighs"));
    expect(latestSnapshotFilterParams()?.change_min).toBe("0.01");
    expect(screen.getByTestId("market-breadth-chip")).toHaveTextContent("At 52W high");
    // DEFECT A: combined day+touch must report both pressed — previously the
    // single-valued active prop let the day bound win and NewH read "false".
    expect(screen.getByTestId("market-breadth-filter-advancers")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("market-breadth-filter-newHighs")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("market-breadth-filter-decliners")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByTestId("market-row-BOTH")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-ADVONLY")).toBeNull();
    expect(screen.queryByTestId("market-row-HIGHDECLINER")).toBeNull();
    expect(screen.queryByTestId("market-row-NEITHER")).toBeNull();

    // Toggling the touch dimension off leaves the day dimension pressed.
    fireEvent.click(screen.getByTestId("market-breadth-filter-newHighs"));
    expect(screen.getByTestId("market-breadth-filter-advancers")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("market-breadth-filter-newHighs")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.queryByTestId("market-breadth-chip")).toBeNull();
  });

  test("Med sort cycle then Adv click: sort persists while rows filter", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("min-width: 1700px") || query.includes("min-width: 1400px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    r(() => <MarketScreenerPanel />);
    await waitFor(() =>
      expect(screen.getByTestId("market-breadth-filter-medianSort")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("market-breadth-filter-medianSort"));
    const dayHeader = () => document.getElementById("paper-tanstack-header-day_change");
    await waitFor(() => expect(dayHeader()).toHaveAttribute("aria-sort", "descending"));

    fireEvent.click(screen.getByTestId("market-breadth-filter-advancers"));
    expect(latestSnapshotFilterParams()?.change_min).toBe("0.01");
    expect(latestSnapshotFilterParams()?.change_max).toBeUndefined();
    expect(dayHeader()).toHaveAttribute("aria-sort", "descending");
    // DEFECT A: the median sort dimension and the day dimension are both
    // active here, so both buttons must read pressed.
    expect(screen.getByTestId("market-breadth-filter-medianSort")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("market-breadth-filter-advancers")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const firstRow = document.querySelector('[data-testid^="market-row-"]');
    expect(firstRow?.getAttribute("data-testid")).toBe("market-row-ETF1");
  });

  test("Reset clears both the day bounds and the session breadth touch", async () => {
    r(() => <MarketScreenerPanel />);
    await waitFor(() =>
      expect(screen.getByTestId("market-breadth-filter-advancers")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("market-breadth-filter-advancers"));
    fireEvent.click(screen.getByTestId("market-breadth-filter-newHighs"));
    expect(screen.getByTestId("market-filter-chip-day")).toBeInTheDocument();
    expect(screen.getByTestId("market-breadth-chip")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("market-reset"));
    expect(latestSnapshotFilterParams()?.change_min).toBeUndefined();
    expect(latestSnapshotFilterParams()?.change_max).toBeUndefined();
    expect(screen.queryByTestId("market-filter-chip-day")).toBeNull();
    expect(screen.queryByTestId("market-breadth-chip")).toBeNull();
    expect(screen.getByTestId("market-breadth-filter-advancers")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByTestId("market-row-UP")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-DOWN")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-FLAT")).toBeInTheDocument();
  });

  test("null breadth stats render disabled cluster buttons; clicking them filters nothing", async () => {
    const thinBreadth = {
      total: 3,
      loadedRows: 4,
      etfsExcluded: 1,
      advances: null,
      declines: null,
      unchanged: null,
      newHighs: null,
      newLows: null,
      avgChange: null,
      medianChange: null,
      upVolumeCount: null,
      downVolumeCount: null,
      coverages: {
        change: { covered: 0, total: 3 },
        high52: { covered: 0, total: 3 },
        low52: { covered: 0, total: 3 },
        volume: { covered: 0, total: 3 },
      },
    };
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({
        rows: BREADTH_ROWS,
        total: BREADTH_ROWS.length,
        asOf: "2026-11-22T09:41:00+05:30",
        snapshot: {
          asOf: "2026-11-22T09:41:00+05:30",
          universe: "all_equity",
          total: BREADTH_ROWS.length,
          rows: BREADTH_ROWS,
          sectors: ["IT"],
          aggregates: { breadth: thinBreadth },
        } as unknown,
      }),
    );
    r(() => <MarketScreenerPanel />);
    await waitFor(() =>
      expect(screen.getByTestId("market-breadth-filter-newHighs")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("NH —");
    for (const kind of ["advancers", "decliners", "newHighs", "newLows"]) {
      const button = screen.getByTestId(`market-breadth-filter-${kind}`);
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(button);
    }
    expect(screen.queryByTestId("market-breadth-chip")).toBeNull();
    expect(screen.queryByTestId("market-filter-chip-day")).toBeNull();
    expect(latestSnapshotFilterParams()?.change_min).toBeUndefined();
    expect(latestSnapshotFilterParams()?.change_max).toBeUndefined();
    expect(screen.getByTestId("market-row-UP")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-DOWN")).toBeInTheDocument();
  });
});

describe("MarketScreenerPanel — US index strip", () => {
  const asOf = "2026-12-19T20:00:00+05:30";
  const usSnapshot = (indices?: unknown) => ({
    asOf,
    universe: "us",
    total: ROWS.length,
    updateMode: "streaming",
    rows: ROWS,
    ...(indices === undefined ? {} : { indices }),
  });

  const mountUs = (indices?: unknown) => {
    mockUseMarketSnapshot.mockReturnValue(hookResult({ snapshot: usSnapshot(indices) }));
    r(() => <MarketScreenerPanel />);
    chooseUniverse("USA");
  };

  test("renders name, level, change and source chip from payload.indices", () => {
    mountUs([
      {
        symbol: "SPX",
        name: "S&P 500",
        close: 6001.25,
        change: 0.42,
        source: "upstox_global",
        as_of: asOf,
        latency_seconds: 120,
        delayed: true,
      },
      {
        symbol: "DJI",
        name: "Dow Jones",
        close: 44000.5,
        change: -0.12,
        source: "tradingview",
        as_of: asOf,
        latency_seconds: 0,
        delayed: false,
      },
    ]);

    const strip = screen.getByTestId("market-index-strip");
    expect(within(strip).getByText("S&P 500")).toBeInTheDocument();
    expect(screen.getByTestId("market-index-value-SPX")).toHaveTextContent("6,001.25");
    expect(screen.getByTestId("market-index-change-SPX")).toHaveTextContent("+0.42%");
    expect(screen.getByTestId("market-index-source-SPX")).toHaveTextContent(
      "Upstox · delayed",
    );
    expect(screen.getByTestId("market-index-source-DJI")).toHaveTextContent("TradingView");
  });

  test("hides the strip when payload.indices is absent or empty", () => {
    mountUs();
    expect(screen.queryByTestId("market-index-strip")).toBeNull();
    cleanup();
    mountUs([]);
    expect(screen.queryByTestId("market-index-strip")).toBeNull();
  });

  test("stays US-only even when another universe's snapshot carries indices", () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({
        snapshot: usSnapshot([
          {
            symbol: "SPX",
            name: "S&P 500",
            close: 6000,
            change: 0.1,
            source: "tradingview",
            delayed: true,
          },
        ]),
      }),
    );
    r(() => <MarketScreenerPanel />);
    expect(screen.queryByTestId("market-index-strip")).toBeNull();
  });

  test("source chips never claim live for a delayed row", () => {
    mountUs([
      // Upstox global is delayed by rule, however small the reported latency.
      {
        symbol: "DJI",
        name: "Dow Jones",
        close: 44000,
        change: 0.1,
        source: "upstox_global",
        latency_seconds: 0,
        delayed: true,
      },
      // TV with its own declared delay.
      {
        symbol: "NDX",
        name: "US Tech 100",
        close: 21000,
        change: null,
        source: "tradingview",
        latency_seconds: 900,
        delayed: true,
      },
      // TV streaming: the source alone is honest, no "live" claim.
      {
        symbol: "US30",
        name: "US 30",
        close: 44001,
        change: 0.2,
        source: "tradingview",
        latency_seconds: 0,
        delayed: false,
      },
      // Missing delay/delayed flag counts as delayed, never live.
      {
        symbol: "SPX",
        name: "S&P 500",
        close: 6000,
        change: 0.3,
        source: "upstox_global",
      },
      // No source: no chip at all.
      { symbol: "IXIC", name: "Nasdaq Composite", close: 15000, change: null },
    ]);

    expect(screen.getByTestId("market-index-source-DJI")).toHaveTextContent(
      "Upstox · delayed",
    );
    expect(screen.getByTestId("market-index-source-DJI")).not.toHaveTextContent("live");
    expect(screen.getByTestId("market-index-source-NDX")).toHaveTextContent(
      "TradingView · delayed",
    );
    expect(screen.getByTestId("market-index-source-NDX")).not.toHaveTextContent("live");
    expect(screen.getByTestId("market-index-source-US30")).toHaveTextContent("TradingView");
    expect(screen.getByTestId("market-index-source-US30")).not.toHaveTextContent("delayed");
    expect(screen.getByTestId("market-index-source-SPX")).toHaveTextContent(
      "Upstox · delayed",
    );
    expect(screen.queryByTestId("market-index-source-IXIC")).toBeNull();
  });

  test("drops rows without a usable level instead of rendering placeholders", () => {
    mountUs([
      { symbol: "BAD", name: "Broken", close: 0, source: "tradingview", delayed: true },
      {
        symbol: "SPX",
        name: "S&P 500",
        close: 6000,
        change: 0.1,
        source: "tradingview",
        delayed: true,
      },
    ]);
    expect(screen.queryByTestId("market-index-BAD")).toBeNull();
    expect(screen.getByTestId("market-index-SPX")).toBeInTheDocument();
  });
});

describe("MarketScreenerPanel — rail collapse persistence & collapsed-by-default", () => {
  // Band stubs installed before render: `useMediaQuery` reads matchMedia at
  // hook init. Wide = min-width:1400 matches; mid = neither query matches
  // (the 1024-1399px band); both keep max-width:1023 false (desktop paths).
  // The unset default is now collapsed at every desktop width; the bands
  // here prove a saved preference still wins at both.
  function viewport(band: "wide" | "mid") {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: band === "wide" && query.includes("min-width: 1400px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  }

  function savedWithRail(pref: boolean | undefined) {
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: pref !== undefined,
      updated_at: pref !== undefined ? "2026-11-15T09:41:22.192Z" : null,
      config: serializeMarketConfig({
        ...defaultMarketConfig(),
        ...(pref !== undefined ? { railCollapsed: pref } : {}),
      }),
    });
  }

  const toggle = () => screen.getByTestId("market-rail-toggle");
  const contentRowState = () =>
    screen.getByTestId("market-content-row").getAttribute("data-rail-state");

  function marketPuts(): Record<string, unknown>[] {
    return mockPutUserConfig.mock.calls
      .filter(([scope]) => scope === "market.filters")
      .map(([, config]) => config as Record<string, unknown>);
  }

  test("a saved collapsed preference hides the rail on load at wide width", async () => {
    viewport("wide");
    savedWithRail(true);
    renderPanel();

    await waitFor(() => expect(toggle()).toHaveAttribute("aria-expanded", "false"));
    expect(screen.queryByTestId("market-rail-panel")).not.toBeInTheDocument();
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(contentRowState()).toBe("collapsed");
  });

  test("pref unset at 1280px (mid band) starts collapsed and never persists the default", async () => {
    viewport("mid");
    savedWithRail(undefined);
    renderPanel();

    await waitFor(() => expect(screen.getByTestId("market-breadth")).toBeInTheDocument());
    expect(screen.queryByTestId("market-rail-panel")).not.toBeInTheDocument();
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(contentRowState()).toBe("collapsed");

    // Let any debounced autosave from hydration fire: the collapsed-by-default
    // must not be written back as if it were a user preference.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    for (const put of marketPuts()) expect(put).not.toHaveProperty("railCollapsed");
  }, 10000);

  test("pref unset at 1600px (wide) starts collapsed — main column first by default", async () => {
    viewport("wide");
    savedWithRail(undefined);
    renderPanel();

    await waitFor(() => expect(screen.getByTestId("market-breadth")).toBeInTheDocument());
    expect(screen.queryByTestId("market-rail-panel")).not.toBeInTheDocument();
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(contentRowState()).toBe("collapsed");
  });

  test("a saved pinned-open preference wins over the collapsed-by-default at mid width", async () => {
    viewport("mid");
    savedWithRail(false);
    renderPanel();

    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(contentRowState()).toBe("open");
  });

  test("toggling open from the default persists railCollapsed:false and survives a remount", async () => {
    viewport("wide");
    savedWithRail(undefined);
    renderPanel();
    await waitFor(() => expect(toggle()).toHaveAttribute("aria-expanded", "false"));
    expect(screen.queryByTestId("market-rail-panel")).not.toBeInTheDocument();

    fireEvent.click(toggle());
    expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument();
    expect(toggle()).toHaveAttribute("aria-expanded", "true");

    await waitFor(
      () =>
        expect(marketPuts().some((put) => put.railCollapsed === false)).toBe(true),
      { timeout: 4000 },
    );
    const persisted = marketPuts().find((put) => put.railCollapsed === false)!;

    // Reload simulation: a fresh mount hydrates from the payload the PUT sent.
    cleanup();
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: persisted,
    });
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(contentRowState()).toBe("open");
  }, 10000);

  test("toggling open from the collapsed-by-default at mid width pins the preference open", async () => {
    viewport("mid");
    savedWithRail(undefined);
    renderPanel();
    await waitFor(() => expect(toggle()).toHaveAttribute("aria-expanded", "false"));

    fireEvent.click(toggle());
    expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument();
    expect(contentRowState()).toBe("open");

    await waitFor(
      () =>
        expect(marketPuts().some((put) => put.railCollapsed === false)).toBe(true),
      { timeout: 4000 },
    );
  }, 10000);

  test("a toggle made before the saved config arrives is not clobbered by hydration", async () => {
    viewport("wide");
    let releaseConfig: (value: unknown) => void = () => {};
    mockGetUserConfig.mockReturnValue(
      new Promise((resolve) => {
        releaseConfig = resolve;
      }),
    );
    renderPanel();

    // The rail starts collapsed (pref unset); the user opens it while the
    // GET is still in flight. The stale saved pref (collapsed) must not win.
    await waitFor(() => expect(toggle()).toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(toggle());
    expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument();

    releaseConfig({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: serializeMarketConfig({ ...defaultMarketConfig(), railCollapsed: true }),
    });
    // Give hydration every chance to (incorrectly) apply, then re-assert.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument();
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(contentRowState()).toBe("open");
  }, 10000);

  test("the in-rail collapse button pins collapsed and returns focus to the toolbar toggle", async () => {
    viewport("wide");
    savedWithRail(false);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("market-rail-collapse"));
    expect(screen.queryByTestId("market-rail-panel")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(toggle());

    await waitFor(
      () =>
        expect(marketPuts().some((put) => put.railCollapsed === true)).toBe(true),
      { timeout: 4000 },
    );
  }, 10000);
});

describe("MarketScreenerPanel — command/status frame (§8.3)", () => {
  test("desktop frame: command bar, pill and status bar testids and context", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    const commandBar = screen.getByTestId("market-command-bar");
    expect(commandBar.contains(screen.getByTestId("market-toolbar"))).toBe(true);
    expect(commandBar.contains(screen.getByTestId("market-breadth"))).toBe(true);
    // View switching lives in the floating pill inside main.
    expect(screen.getByTestId("market-view-pill").contains(screen.getByTestId("market-view-toggle"))).toBe(true);
    expect(screen.getByTestId("market-main-column").contains(screen.getByTestId("market-view-pill"))).toBe(true);
    // Reserved band: main content is padded clear of the pill overlay so no
    // renderer toolbar/control/data ever renders underneath it.
    expect(screen.getByTestId("market-main-column")).toHaveClass("pt-11");
    expect(screen.getByTestId("market-view-pill")).toHaveClass("absolute");

    expect(screen.getByTestId("market-status-bar")).toBeInTheDocument();
    expect(screen.getByTestId("market-status-context")).toHaveTextContent("Table");
    expect(screen.getByTestId("market-status-context")).toHaveTextContent("rows");
    expect(screen.getByTestId("market-status-legend")).toBeInTheDocument();
    // No standalone breadth band at desktop width: the strip root sits in the bar.
    expect(screen.getByTestId("market-breadth").closest('[data-testid="market-command-bar"]')).not.toBeNull();
  });

  test("chips reachable with rail closed: first chip + overflow, overflow opens the rail", async () => {
    // Unset preference → collapsed by default; open only to set filters.
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: false,
      updated_at: null,
      config: serializeMarketConfig(defaultMarketConfig()),
    });
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-toggle")).toHaveAttribute("aria-expanded", "false"));

    fireEvent.click(screen.getByTestId("market-rail-toggle"));
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("market-cap-mid"));
    fireEvent.click(screen.getByTestId("market-filter-above-sma200"));
    fireEvent.click(screen.getByTestId("market-rail-toggle"));
    await waitFor(() => expect(screen.getByTestId("market-rail-toggle")).toHaveAttribute("aria-expanded", "false"));

    // First chip (cap tier precedes SMA in builder order) + overflow, in the bar.
    const firstChip = screen.getByTestId("market-filter-chip-capTier:mid");
    expect(screen.getByTestId("market-toolbar").contains(firstChip)).toBe(true);
    expect(screen.getByTestId("market-chips-overflow")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("market-chips-overflow"));
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    expect(screen.getByTestId("market-rail-toggle")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("market-content-row")).toHaveAttribute("data-rail-state", "open");
  });

  test("heatmap legend registers into the status-bar slot, not a footer band", async () => {
    renderPanel({ initialView: "vis" });
    // Moved node: the legend lives under market-status-legend (§8.3), and
    // nowhere else (no inline footer band remains).
    await waitFor(() =>
      expect(
        screen.getByTestId("market-status-legend").querySelector('[data-testid="market-map-legend"]'),
      ).not.toBeNull(),
    );
    expect(screen.getAllByTestId("market-map-legend")).toHaveLength(1);
    expect(screen.getByTestId("market-status-context")).toHaveTextContent("Heatmap");
  });

  test("headerTabs render inside the command bar at desktop width, absent in the narrow layout", async () => {
    const wide = renderPanel({ headerTabs: <div data-testid="probe-tabs" /> });
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    expect(screen.getByTestId("market-command-bar").contains(screen.getByTestId("probe-tabs"))).toBe(true);
    wide.unmount();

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
    renderPanel({ headerTabs: <div data-testid="probe-tabs" /> });
    expect(screen.queryByTestId("probe-tabs")).toBeNull();
  });

  function renderWithDockSymbol(symbol: string | null, props: Partial<PanelProps> = {}) {
    const dockValue: SymbolDockApi = {
      preview: () => {},
      endPreview: () => {},
      open: vi.fn(),
      close: () => {},
      pinned: false,
      setOutlet: () => {},
      symbol: () => symbol,
      mode: () => "chart",
    };
    return render(() => (
      <UIProvider>
        <SymbolDockContext.Provider value={dockValue}>
          <MarketScreenerPanel {...props} />
        </SymbolDockContext.Provider>
      </UIProvider>
    ));
  }

  test("dock open at wide width: count pill hides and cluster drops to compact (never mid-number truncation)", async () => {
    renderWithDockSymbol("RELIANCE");
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    expect(screen.getByTestId("market-result-count")).toHaveClass("hidden");
    const cluster = screen.getByTestId("market-breadth-cluster-text");
    expect(cluster.textContent).not.toContain("Med");
    expect(cluster.textContent).toContain("▲");
  });

  test("dock open below 1400px: counts-only cluster, stale badge and status legend hidden (compact ladder)", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    mockUseMarketSnapshot.mockReturnValue(hookResult({ stale: true }));
    renderWithDockSymbol("RELIANCE", { initialView: "vis" });
    await waitFor(() => expect(screen.getByTestId("market-map-view")).toBeInTheDocument());

    const cluster = screen.getByTestId("market-breadth-cluster-text");
    expect(cluster.textContent).toContain("▲");
    expect(cluster.textContent).not.toContain("NH");
    expect(screen.queryByTestId("market-stale-badge")).toBeNull();
    expect(screen.getByTestId("market-status-legend")).toHaveClass("hidden");
    // Universe select stays pinned full-width in compact mode.
    expect(screen.getByTestId("market-universe-select").closest("[class]")).toBeTruthy();
    // Search placeholder goes empty in compact (120px input would clip it
    // mid-word); the icon + aria-label carry the affordance.
    const search = screen.getByTestId("market-search");
    expect(search).toHaveAttribute("placeholder", "");
    expect(search).toHaveAttribute("aria-label", "Search symbols");
  });

  test("dock closed below 1400px keeps the short search placeholder", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    renderWithDockSymbol(null);
    await waitFor(() => expect(screen.getByTestId("market-search")).toBeInTheDocument());
    expect(screen.getByTestId("market-search")).toHaveAttribute("placeholder", "Search symbol…");
  });

  test("below 1024px the stacked bands stay: breadth strip + chips row + status context", async () => {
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
    renderPanel();

    // Compact cluster form in the band (one line at 390px; no stat testids).
    await waitFor(() => expect(screen.getByTestId("market-breadth-cluster-text")).toBeInTheDocument());
    expect(screen.queryByTestId("market-breadth-advances")).toBeNull();
    // Toolbar count pill hides below 640px (never ellipsis-clips a number);
    // the count lives in the status-bar breadth string instead.
    expect(screen.getByTestId("market-result-count")).toHaveClass("max-[639px]:hidden");
    // Chips band with its empty placeholder.
    expect(screen.getByTestId("market-active-chips-empty")).toHaveTextContent("No filters");
    // Status bar carries the breadth string + loaded-row count below 1024px.
    expect(screen.getByTestId("market-status-bar")).toBeInTheDocument();
    expect(screen.getByTestId("market-status-context")).toHaveTextContent("▲");
    expect(screen.getByTestId("market-status-context").textContent).toMatch(/· 2 rows · \d{2}:\d{2}/);
  });

  test("below 1024px the toolbar wraps instead of shrinking the fixed-width universe/search controls", async () => {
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
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-toolbar")).toBeInTheDocument());
    // At 390px the fixed 120px universe select + 210px search + badges/actions
    // exceed one row; wrapping keeps every control at readable width instead
    // of flex-shrinking the select to a clipped "A".
    expect(screen.getByTestId("market-toolbar")).toHaveClass("flex-wrap");
  });
});

describe("MarketScreenerPanel — search tokens & autocomplete", () => {
  const searchInput = () => screen.getByTestId("market-search") as HTMLInputElement;

  function commitViaEnter(value: string) {
    fireEvent.input(searchInput(), { target: { value } });
    fireEvent.keyDown(searchInput(), { key: "Enter" });
  }

  test("Enter commits an uppercased token; params carry symbols= and no q", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    commitViaEnter("reliance");

    expect(screen.getByTestId("market-search-token-RELIANCE")).toBeInTheDocument();
    expect(searchInput().value).toBe("");
    expect(latestSnapshotFilterParams()).toEqual({ symbols: "RELIANCE" });
    // The emulated backend applies the exact-symbol filter to the rows.
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
  });

  test("comma commits the token and keeps the tail as free text (dropped from q while tokens active)", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    fireEvent.input(searchInput(), { target: { value: "tcs," } });

    expect(screen.getByTestId("market-search-token-TCS")).toBeInTheDocument();
    expect(searchInput().value).toBe("");
    expect(latestSnapshotFilterParams()).toEqual({ symbols: "TCS" });

    fireEvent.input(searchInput(), { target: { value: "mp,sb" } });
    expect(screen.getByTestId("market-search-token-MP")).toBeInTheDocument();
    expect(searchInput().value).toBe("sb");
    // Tokens own the search semantics: the residual tail never becomes q.
    expect(latestSnapshotFilterParams()).toEqual({ symbols: "TCS,MP" });
  });

  test("duplicate tokens are deduped case-insensitively", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    commitViaEnter("reliance");
    commitViaEnter("RELIANCE");
    commitViaEnter(" Reliance ");

    expect(
      within(screen.getByTestId("market-search-tokens")).getAllByRole("button"),
    ).toHaveLength(1);
    expect(latestSnapshotFilterParams()).toEqual({ symbols: "RELIANCE" });
  });

  test("Backspace on an empty input removes the last token", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    commitViaEnter("reliance");
    commitViaEnter("tcs");
    fireEvent.keyDown(searchInput(), { key: "Backspace" });

    expect(screen.queryByTestId("market-search-token-TCS")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-search-token-RELIANCE")).toBeInTheDocument();
    expect(latestSnapshotFilterParams()).toEqual({ symbols: "RELIANCE" });
  });

  test("a token chip's X removes just that token", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    commitViaEnter("reliance");
    commitViaEnter("tcs");
    fireEvent.click(screen.getByTestId("market-search-token-RELIANCE"));

    expect(screen.queryByTestId("market-search-token-RELIANCE")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-search-token-TCS")).toBeInTheDocument();
    expect(latestSnapshotFilterParams()).toEqual({ symbols: "TCS" });
  });

  test("tokens are capped at 20; further commits are ignored with the cap hint shown", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    for (let i = 1; i <= 20; i += 1) commitViaEnter(`SYM${i}`);
    commitViaEnter("EXTRA");

    expect(screen.queryByTestId("market-search-token-EXTRA")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-search-token-cap")).toBeInTheDocument();
    const symbols = latestSnapshotFilterParams()?.symbols ?? "";
    expect(symbols.split(",")).toHaveLength(20);
    expect(symbols.split(",")[19]).toBe("SYM20");
  });

  test("free text without a committed token still travels as q", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    fireEvent.input(searchInput(), { target: { value: "rel" } });

    // q travels through the 250ms search debounce, so it lands after settling.
    await waitFor(() => expect(latestSnapshotFilterParams()).toEqual({ q: "rel" }));
    expect(screen.queryByTestId("market-search-tokens")).not.toBeInTheDocument();
  });

  test("autocomplete fetches debounced at >=2 chars (never on a single char, never synchronously)", async () => {
    mockSearchSymbols.mockResolvedValue([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    fireEvent.input(searchInput(), { target: { value: "r" } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(mockSearchSymbols).not.toHaveBeenCalled();

    fireEvent.input(searchInput(), { target: { value: "rel" } });
    // Debounce: nothing fires inside the same tick as the keystroke.
    expect(mockSearchSymbols).not.toHaveBeenCalled();
    expect(
      await screen.findByTestId("market-search-suggestion-RELIANCE", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(mockSearchSymbols).toHaveBeenCalledWith("rel", 10);
  });

  test("Enter selects the first suggestion as a token", async () => {
    mockSearchSymbols.mockResolvedValue([
      { symbol: "RELIANCE", name: "Reliance Industries" },
      { symbol: "RELX", name: "Relx Ltd" },
    ]);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    fireEvent.input(searchInput(), { target: { value: "rel" } });
    await screen.findByTestId("market-search-suggestion-RELIANCE", {}, { timeout: 3000 });
    fireEvent.keyDown(searchInput(), { key: "Enter" });

    expect(screen.getByTestId("market-search-token-RELIANCE")).toBeInTheDocument();
    expect(searchInput().value).toBe("");
    expect(latestSnapshotFilterParams()).toEqual({ symbols: "RELIANCE" });
  });

  test("Enter within the debounce after further typing commits typed text, not the previous query's first suggestion", async () => {
    mockSearchSymbols.mockResolvedValue([
      { symbol: "RELIANCE", name: "Reliance Industries" },
      { symbol: "RELX", name: "Relx Ltd" },
    ]);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    fireEvent.input(searchInput(), { target: { value: "rel" } });
    await screen.findByTestId("market-search-suggestion-RELIANCE", {}, { timeout: 3000 });

    // Type more and press Enter before the debounced fetch for the new query
    // resolves: the stale "rel" suggestions are still on screen, but Enter
    // must commit the typed text, not the previous query's first suggestion.
    fireEvent.input(searchInput(), { target: { value: "reli" } });
    fireEvent.keyDown(searchInput(), { key: "Enter" });

    expect(screen.getByTestId("market-search-token-RELI")).toBeInTheDocument();
    expect(screen.queryByTestId("market-search-token-RELIANCE")).not.toBeInTheDocument();
    expect(searchInput().value).toBe("");
    expect(latestSnapshotFilterParams()).toEqual({ symbols: "RELI" });
  });

  test("clicking a suggestion selects that symbol as a token", async () => {
    mockSearchSymbols.mockResolvedValue([
      { symbol: "RELIANCE", name: "Reliance Industries" },
      { symbol: "RELX", name: "Relx Ltd" },
    ]);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    fireEvent.input(searchInput(), { target: { value: "rel" } });
    const suggestion = await screen.findByTestId("market-search-suggestion-RELX", {}, { timeout: 3000 });
    expect(suggestion).toHaveTextContent("Relx Ltd");
    fireEvent.click(suggestion);

    expect(screen.getByTestId("market-search-token-RELX")).toBeInTheDocument();
    expect(latestSnapshotFilterParams()).toEqual({ symbols: "RELX" });
  });

  test("a universe switch clears committed tokens", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    commitViaEnter("reliance");
    expect(screen.getByTestId("market-search-token-RELIANCE")).toBeInTheDocument();

    chooseUniverse("Nifty 50");

    expect(screen.queryByTestId("market-search-tokens")).not.toBeInTheDocument();
    expect(searchInput().value).toBe("");
    expect(latestSnapshotFilterParams()).not.toHaveProperty("symbols");
  });

  test("Reset clears committed tokens along with the search text", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    commitViaEnter("reliance");
    fireEvent.click(screen.getByTestId("market-reset"));

    expect(screen.queryByTestId("market-search-tokens")).not.toBeInTheDocument();
    expect(latestSnapshotFilterParams()).toEqual({});
  });

  test("tokens coexist with mover preset bounds at the hook boundary (0 matched stays honest)", async () => {
    // RELIANCE sits below the gainers preset's ₹500 Cr floor, so the
    // emulated backend returns zero rows for symbols=RELIANCE + mcap_min=500.
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({
        rows: [
          row("RELIANCE", { marketCapCr: 100 }),
          row("MPHASIS", { marketCapCr: 1000 }),
        ],
      }),
    );
    renderPanel({ initialView: "vis" });
    await waitFor(() => expect(screen.getByTestId("market-search")).toBeInTheDocument());

    commitViaEnter("reliance");
    fireEvent.click(await screen.findByTestId("market-movers-toggle"));
    fireEvent.click(await screen.findByTestId("market-mover-gainers"));
    await waitFor(() =>
      expect(screen.getByTestId("market-table-region")).not.toHaveClass("hidden"),
    );

    expect(latestSnapshotFilterParams()).toMatchObject({ symbols: "RELIANCE", mcap_min: "500" });
    expect(latestSnapshotFilterParams()).not.toHaveProperty("q");
    expect(screen.queryByTestId("market-row-RELIANCE")).not.toBeInTheDocument();
    expect(await screen.findByText("No rows match the current filters")).toBeInTheDocument();
  });
});

describe("MarketScreenerPanel — bulk add to watchlist", () => {
  test("selecting 3 rows and confirming with the 1m alert calls bulkAdd once, clears selection, shows the count", async () => {
    watchlistMocks.bulkAdd.mockResolvedValue({ added: 3, skipped: 0, saved: true, error: null });
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: [row("RELIANCE"), row("MPHASIS"), row("ONGC")] }),
    );
    renderPanel();

    fireEvent.click(await screen.findByTestId("market-bulk-select-RELIANCE"));
    fireEvent.click(screen.getByTestId("market-bulk-select-MPHASIS"));
    fireEvent.click(screen.getByTestId("market-bulk-select-ONGC"));
    expect(screen.getByTestId("market-bulk-add-watchlist")).toHaveTextContent("Add to watchlist (3)");

    fireEvent.click(screen.getByTestId("market-bulk-add-watchlist"));
    expect(await screen.findByTestId("market-bulk-add-dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("market-bulk-add-1m-alert"));
    fireEvent.input(screen.getByTestId("market-bulk-add-threshold"), { target: { value: "0.8" } });
    fireEvent.change(screen.getByTestId("market-bulk-add-direction"), { target: { value: "up" } });
    fireEvent.click(screen.getByTestId("market-bulk-add-confirm"));

    await waitFor(() => expect(watchlistMocks.bulkAdd).toHaveBeenCalledTimes(1));
    expect(watchlistMocks.bulkAdd).toHaveBeenCalledWith([
      {
        symbol: "RELIANCE",
        market: "india",
        alerts: [{ kind: "pct_move_1m", params: { threshold_pct: 0.8, direction: "up" } }],
      },
      {
        symbol: "MPHASIS",
        market: "india",
        alerts: [{ kind: "pct_move_1m", params: { threshold_pct: 0.8, direction: "up" } }],
      },
      {
        symbol: "ONGC",
        market: "india",
        alerts: [{ kind: "pct_move_1m", params: { threshold_pct: 0.8, direction: "up" } }],
      },
    ]);
    await waitFor(() =>
      expect(screen.queryByTestId("market-bulk-add-watchlist")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-bulk-add-result")).toHaveTextContent("Added 3 to watchlist");
    expect(screen.queryByTestId("market-bulk-add-dialog")).not.toBeInTheDocument();
  });

  test("without the 1m opt-in, bulk items carry no alerts; ESC cancels the dialog", async () => {
    watchlistMocks.bulkAdd.mockResolvedValue({ added: 1, skipped: 0, saved: true, error: null });
    renderPanel();

    fireEvent.click(await screen.findByTestId("market-bulk-select-RELIANCE"));
    fireEvent.click(screen.getByTestId("market-bulk-add-watchlist"));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("market-bulk-add-dialog")).not.toBeInTheDocument(),
    );
    expect(watchlistMocks.bulkAdd).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("market-bulk-add-watchlist"));
    expect(await screen.findByTestId("market-bulk-add-dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("market-bulk-add-confirm"));
    await waitFor(() => expect(watchlistMocks.bulkAdd).toHaveBeenCalledTimes(1));
    expect(watchlistMocks.bulkAdd).toHaveBeenCalledWith([{ symbol: "RELIANCE", market: "india" }]);
  });

  test("select-all header tracks row selections: indeterminate, then checked, then back", async () => {
    mockUseMarketSnapshot.mockReturnValue(
      hookResult({ rows: [row("RELIANCE"), row("MPHASIS"), row("ONGC")] }),
    );
    renderPanel();
    const header = () => screen.getByTestId("market-bulk-select-all") as HTMLInputElement;

    expect((await screen.findByTestId("market-bulk-select-RELIANCE"))).toBeInTheDocument();
    expect(header().checked).toBe(false);
    expect(header().indeterminate).toBe(false);

    fireEvent.click(screen.getByTestId("market-bulk-select-RELIANCE"));
    expect((screen.getByTestId("market-bulk-select-RELIANCE") as HTMLInputElement).checked).toBe(true);
    expect(header().indeterminate).toBe(true);
    expect(header().checked).toBe(false);

    fireEvent.click(screen.getByTestId("market-bulk-select-MPHASIS"));
    expect(header().indeterminate).toBe(true);
    expect(header().checked).toBe(false);

    fireEvent.click(screen.getByTestId("market-bulk-select-ONGC"));
    expect(header().checked).toBe(true);
    expect(header().indeterminate).toBe(false);

    fireEvent.click(screen.getByTestId("market-bulk-select-ONGC"));
    expect(header().checked).toBe(false);
    expect(header().indeterminate).toBe(true);

    fireEvent.click(header());
    expect(header().checked).toBe(true);
    expect(header().indeterminate).toBe(false);
    expect((screen.getByTestId("market-bulk-select-MPHASIS") as HTMLInputElement).checked).toBe(true);
  });
});

describe("MarketScreenerPanel — stream-health wiring", () => {
  test("both snapshot hooks receive the safety-poll contract (healthy=60s accessor)", async () => {
    renderPanel();
    await screen.findByTestId("market-universe-select");

    const optionSets = mockUseMarketSnapshot.mock.calls
      .map((c) => c[1] as Record<string, unknown> | undefined)
      .filter((o) => o && "safetyPollWhenHealthyMs" in o);
    expect(optionSets.length).toBeGreaterThanOrEqual(1);
    for (const options of optionSets) {
      expect(options.safetyPollWhenHealthyMs).toBe(60_000);
      expect(typeof options.streamHealthy).toBe("function");
      expect(typeof (options.streamHealthy as () => unknown)()).toBe("boolean");
    }
  });

  test("snapshotVersion from the hook result is readable", async () => {
    const version = "2026-11-17T10:00:05Z";
    mockUseMarketSnapshot.mockReturnValue(hookResult({ snapshotVersion: version }));
    renderPanel();
    await screen.findByTestId("market-universe-select");
    const result = mockUseMarketSnapshot.mock.results[0].value as {
      snapshotVersion?: () => string | null;
      applyExternalFrame?: unknown;
    };
    expect(typeof result.snapshotVersion).toBe("function");
    expect(result.snapshotVersion?.()).toBe(version);
    expect(typeof result.applyExternalFrame).toBe("function");
  });
});

describe("MarketScreenerPanel — spotlight palette wiring", () => {
  const openPalette = async () => {
    fireEvent.click(screen.getByTestId("spotlight-trigger"));
    expect(await screen.findByTestId("spotlight-palette-mock")).toBeInTheDocument();
  };

  test("toolbar trigger opens the palette and the debounced index is built from snapshot rows + saved", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    const trigger = screen.getByTestId("spotlight-trigger");
    expect(trigger).toHaveTextContent("Spotlight");
    expect(trigger).toHaveTextContent("⌘K");
    // Axe label-content-name-mismatch: the accessible name is the visible
    // text, keycap included, so no part of it is hidden from the name.
    expect(trigger).toHaveAccessibleName(/Spotlight/);
    expect(trigger).toHaveAccessibleName(/⌘K/);
    expect(trigger.querySelector("[aria-hidden='true']")).toBeNull();
    // Existing symbol search box keeps working alongside the trigger.
    expect(screen.getByTestId("market-search")).toBeInTheDocument();

    await openPalette();
    await waitFor(() => expect(spotlightMocks.paletteProps?.open).toBe(true));
    expect(spotlightMocks.paletteProps?.universe).toBe("india");

    // Rows settle -> debounced rebuild -> cache save with the fixture symbols.
    await waitFor(() => expect(spotlightMocks.saveSpotlightCache).toHaveBeenCalled(), {
      timeout: 3000,
    });
    const savedIndex = spotlightMocks.saveSpotlightCache.mock.calls.at(-1)?.[0] as unknown as {
      universe: string;
      items: Array<{ symbol?: string }>;
    };
    expect(savedIndex.universe).toBe("india");
    expect(savedIndex.items.map((item) => item.symbol)).toEqual(
      expect.arrayContaining(["RELIANCE", "MPHASIS"]),
    );
    await waitFor(() =>
      expect(
        spotlightMocks.paletteProps?.index?.items?.map((item) => item.symbol),
      ).toEqual(expect.arrayContaining(["RELIANCE", "MPHASIS"])),
    );

    fireEvent.click(screen.getByTestId("spotlight-mock-close"));
    await waitFor(() => expect(screen.queryByTestId("spotlight-palette-mock")).toBeNull());
    expect(spotlightMocks.paletteProps?.open).toBe(false);
  });

  const marketOpener = (): MarketSpotlightOpener | undefined =>
    (window as unknown as { __alphashriMarketSpotlightOpener?: MarketSpotlightOpener })
      .__alphashriMarketSpotlightOpener;

  test("panel registers the host opener: raw Cmd+K alone no longer opens, opener() toggles", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await waitFor(() => expect(marketOpener()).toBeTypeOf("function"));
    expect(screen.queryByTestId("spotlight-palette-mock")).toBeNull();

    // The host owns ⌘K now; in a panel-only mount (no host) the chord is inert.
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("spotlight-palette-mock")).toBeNull();

    expect(marketOpener()?.()).toBe(true);
    expect(await screen.findByTestId("spotlight-palette-mock")).toBeInTheDocument();

    expect(marketOpener()?.()).toBe(true);
    await waitFor(() => expect(screen.queryByTestId("spotlight-palette-mock")).toBeNull());
  });

  test("window opener is removed on unmount", async () => {
    renderPanel();
    await waitFor(() => expect(marketOpener()).toBeTypeOf("function"));

    cleanup();
    expect(marketOpener()).toBeUndefined();
  });

  test("opener(item) applies a sector pick through the shared patch path", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await waitFor(() => expect(marketOpener()).toBeTypeOf("function"));

    const handled = marketOpener()?.({
      id: "sector:Finance",
      kind: "sector",
      title: "Finance",
      sector: "Finance",
      keywords: "finance",
    });
    expect(handled).toBe(true);
    expect(spotlightMocks.pushRecent).toHaveBeenCalledWith(
      expect.objectContaining({ id: "sector:Finance" }),
      "india",
    );
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Finance")).toHaveTextContent(
        "Sector: Finance",
      ),
    );
    expect(latestSnapshotFilterParams()).toEqual({ sectors: "Finance" });
  });

  test("opener declines a cross-universe item: returns false and applies nothing", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await waitFor(() => expect(marketOpener()).toBeTypeOf("function"));

    const handled = marketOpener()?.(
      {
        id: "sector:Finance",
        kind: "sector",
        title: "Finance",
        sector: "Finance",
        keywords: "finance",
      },
      "usa",
    );
    expect(handled).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("market-filter-chip-sector:Finance")).toBeNull();
    expect(spotlightMocks.pushRecent).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: "sector:Finance" }),
      expect.anything(),
    );
    expect(latestSnapshotFilterParams()).toEqual({});
  });

  test("pending spotlight patch is consumed once after configReady and not reapplied on remount", async () => {
    sessionStorage.removeItem(SPOTLIGHT_PENDING_PATCH_KEY);
    storePendingSpotlightPatch({ type: "sectors", sectors: ["Finance"] });

    renderPanel();
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Finance")).toBeInTheDocument(),
    );
    expect(latestSnapshotFilterParams()).toEqual({ sectors: "Finance" });
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();

    cleanup();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("market-filter-chip-sector:Finance")).toBeNull();
    expect(latestSnapshotFilterParams()).toEqual({});
  });

  test("pending patch stamped for this universe applies on consumption", async () => {
    sessionStorage.removeItem(SPOTLIGHT_PENDING_PATCH_KEY);
    storePendingSpotlightPatch({ type: "sectors", sectors: ["Finance"], universe: "india" });

    renderPanel();
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Finance")).toBeInTheDocument(),
    );
    expect(latestSnapshotFilterParams()).toEqual({ sectors: "Finance" });
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();
  });

  test("pending patch stamped for the other universe is dropped on consumption, not applied verbatim", async () => {
    sessionStorage.removeItem(SPOTLIGHT_PENDING_PATCH_KEY);
    storePendingSpotlightPatch({ type: "sectors", sectors: ["Finance"], universe: "usa" });

    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("market-filter-chip-sector:Finance")).toBeNull();
    expect(latestSnapshotFilterParams()).toEqual({});
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();
  });

  // In-page Vis/Tailwind rows navigate to `?sector=<name>` while this panel
  // stays mounted, so the seed must follow prop *changes*, not just mount.
  test("initialSector prop change after mount re-seeds the sector, replacing the previous seed", async () => {
    const rows = [row("RELIANCE", { sector: "Energy" }), row("MPHASIS", { sector: "IT" })];
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows, total: rows.length }));
    const [sector, setSector] = createSignal<string | undefined>(undefined);

    r(() => <MarketScreenerPanel initialSector={sector()} />);
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    expect(screen.queryByTestId("market-filter-chip-sector:Energy")).toBeNull();
    expect(latestSnapshotFilterParams()).toEqual({});

    setSector("Energy");
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument(),
    );
    expect(latestSnapshotFilterParams()).toEqual({ sectors: "Energy" });
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();

    // A second drill to a different sector REPLACEs the seed, never merges.
    setSector("IT");
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:IT")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("market-filter-chip-sector:Energy")).toBeNull();
    expect(latestSnapshotFilterParams()).toEqual({ sectors: "IT" });
  });

  test("re-setting the same initialSector value does not resurrect a removed sector chip", async () => {
    const rows = [row("RELIANCE", { sector: "Energy" }), row("MPHASIS", { sector: "IT" })];
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows, total: rows.length }));
    // equals:false so re-setting the same value still notifies subscribers —
    // the panel's last-applied latch, not signal equality, must no-op it.
    const [sector, setSector] = createSignal<string | undefined>("Energy", { equals: false });

    r(() => <MarketScreenerPanel initialSector={sector()} />);
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("market-filter-chip-sector:Energy"));
    await waitFor(() =>
      expect(screen.queryByTestId("market-filter-chip-sector:Energy")).toBeNull(),
    );
    expect(latestSnapshotFilterParams()).toEqual({});

    setSector("Energy");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("market-filter-chip-sector:Energy")).toBeNull();
    expect(latestSnapshotFilterParams()).toEqual({});
  });

  // Chip-remove must drop `?sector=` (replace, other params kept): leaving
  // it means a same-sector re-drill navigates to the identical URL, the prop
  // never changes, and the seed latch blocks the re-apply.
  test("removing the drilled sector chip clears ?sector= (preserving other params) and a same-sector re-drill reapplies", async () => {
    const rows = [row("RELIANCE", { sector: "Energy" }), row("MPHASIS", { sector: "IT" })];
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows, total: rows.length }));
    window.history.replaceState({}, "", "/screener/market?sector=Energy&view=vis&vis=sector&tf=1D");
    const [sector, setSector] = createSignal<string | undefined>("Energy");

    r(() => <MarketScreenerPanel initialSector={sector()} />);
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument(),
    );
    expect(latestSnapshotFilterParams()).toEqual({ sectors: "Energy" });

    fireEvent.click(screen.getByTestId("market-filter-chip-sector:Energy"));
    await waitFor(() =>
      expect(screen.queryByTestId("market-filter-chip-sector:Energy")).toBeNull(),
    );
    expect(latestSnapshotFilterParams()).toEqual({});
    expect(routerMocks.navigate).toHaveBeenCalledWith(
      "/screener/market?view=vis&vis=sector&tf=1D",
      { replace: true },
    );

    // The mocked navigate cannot change the prop, so simulate the router
    // echo (`?sector=` gone) before the same-sector re-drill.
    setSector(undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("market-filter-chip-sector:Energy")).toBeNull();

    setSector("Energy");
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument(),
    );
    expect(latestSnapshotFilterParams()).toEqual({ sectors: "Energy" });
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
  });

  test("Reset clears ?sector= too (replace, preserving other params)", async () => {
    const rows = [row("RELIANCE", { sector: "Energy" }), row("MPHASIS", { sector: "IT" })];
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows, total: rows.length }));
    window.history.replaceState({}, "", "/screener/market?sector=Energy&view=vis&vis=sector");

    r(() => <MarketScreenerPanel initialSector="Energy" />);
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("market-reset"));
    await waitFor(() =>
      expect(screen.queryByTestId("market-filter-chip-sector:Energy")).toBeNull(),
    );
    expect(latestSnapshotFilterParams()).toEqual({});
    expect(routerMocks.navigate).toHaveBeenCalledWith("/screener/market?view=vis&vis=sector", {
      replace: true,
    });
  });

  // G05e: a `?sector=` change that lands before the pending spotlight take
  // (config still hydrating) must keep the ruling — the pending patch is
  // consumed/cleared, then the URL seed REPLACEs its sectors.
  test("initialSector change before the pending patch is consumed still replaces its sectors (G05e)", async () => {
    const rows = [row("RELIANCE", { sector: "Energy" }), row("MPHASIS", { sector: "IT" })];
    mockUseMarketSnapshot.mockReturnValue(hookResult({ rows, total: rows.length }));
    sessionStorage.removeItem(SPOTLIGHT_PENDING_PATCH_KEY);
    storePendingSpotlightPatch({ type: "sectors", sectors: ["Finance"] });
    let resolveGet: ((value: unknown) => void) | null = null;
    mockGetUserConfig.mockReturnValue(
      new Promise((resolve) => {
        resolveGet = resolve;
      }) as never,
    );
    const [sector, setSector] = createSignal<string | undefined>(undefined);

    r(() => <MarketScreenerPanel initialSector={sector()} />);
    setSector("Energy");
    resolveGet!({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: serializeMarketConfig({ ...defaultMarketConfig(), railCollapsed: false }),
    });

    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-sector:Energy")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("market-filter-chip-sector:Finance")).toBeNull();
    expect(latestSnapshotFilterParams()).toEqual({ sectors: "Energy" });
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();
  });

  test("applying a symbol sets the existing search query, pushes a recent and closes", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await openPalette();

    fireEvent.click(screen.getByTestId("spotlight-mock-apply-symbol"));

    expect(spotlightMocks.pushRecent).toHaveBeenCalledWith(
      expect.objectContaining({ id: "stock:NSE:RELIANCE", symbol: "RELIANCE" }),
      "india",
    );
    expect((screen.getByTestId("market-search") as HTMLInputElement).value).toBe("RELIANCE");
    await waitFor(() => expect(latestSnapshotFilterParams()).toEqual({ q: "RELIANCE" }));
    expect(screen.queryByTestId("spotlight-palette-mock")).toBeNull();

    // The pushed recent is refreshed into the palette props on the next open.
    await openPalette();
    expect(spotlightMocks.paletteProps?.recents.map((recent) => recent.id)).toEqual([
      "stock:NSE:RELIANCE",
    ]);
  });

  // D1: storage is shared with the global palette, so page/action recents
  // seeded there must never enter the market palette (dead rows: the market
  // apply patch is null for those kinds). This suite mocks the recents
  // boundary, so `loadRecents` returns the parsed snapshot of the stored
  // list seeded below; the storage parse itself is covered in
  // spotlightRecents.test.ts.
  const d1StockRecent: SpotlightItem = {
    id: "stock:NSE:RELIANCE",
    kind: "stock",
    title: "Reliance Industries",
    symbol: "RELIANCE",
    exchange: "NSE",
    keywords: "reliance",
  };
  const d1SectorRecent: SpotlightItem = {
    id: "sector:IT",
    kind: "sector",
    title: "IT",
    sector: "IT",
    keywords: "it",
  };
  const d1PageRecent: SpotlightItem = {
    id: "page:market",
    kind: "page",
    title: "Market",
    path: "/screener/market",
    keywords: "market",
  };
  const d1ActionRecent: SpotlightItem = {
    id: "action:switch-universe-usa",
    kind: "action",
    title: "Switch search universe to USA",
    actionId: "switch-universe-usa",
    keywords: "switch universe usa",
  };
  const seedStoredRecents = (stored: SpotlightItem[]) => {
    localStorage.setItem("spotlight.recents.v1.india", JSON.stringify(stored));
    spotlightMocks.loadRecents.mockReturnValue(
      stored as unknown as Array<Record<string, unknown>>,
    );
  };

  test("market palette recents exclude page/action kinds, preserving market-kind order", async () => {
    seedStoredRecents([d1ActionRecent, d1StockRecent, d1PageRecent, d1SectorRecent]);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await openPalette();

    await waitFor(() =>
      expect(spotlightMocks.paletteProps?.recents.map((recent) => recent.id)).toEqual([
        "stock:NSE:RELIANCE",
        "sector:IT",
      ]),
    );
    // The first filtered recent heads the Recent group, which is the flat
    // list's first group — so it is the empty-query default-active pick.
    expect(spotlightMocks.paletteProps?.recents[0]?.id).toBe("stock:NSE:RELIANCE");

    // Applying that first recent (the Enter path) reaches the panel handler.
    expect(marketOpener()?.(d1StockRecent)).toBe(true);
    expect((screen.getByTestId("market-search") as HTMLInputElement).value).toBe("RELIANCE");
    await waitFor(() => expect(latestSnapshotFilterParams()).toEqual({ q: "RELIANCE" }));
  });

  test("page/action-only stored recents leave the market palette with no recents", async () => {
    seedStoredRecents([d1PageRecent, d1ActionRecent]);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await openPalette();

    // Empty here means no Recent group downstream (the ranking only emits
    // the bucket for a non-empty projected list), so the default-active
    // pick falls through to the first stock row instead of a dead row.
    await waitFor(() => expect(spotlightMocks.paletteProps?.recents).toEqual([]));
  });

  test("recents refreshed after an apply are filtered before the next open", async () => {
    // pushRecent returns the full stored list, page/action rows included.
    spotlightMocks.pushRecent.mockImplementation(
      (item: Record<string, unknown>) =>
        [item, d1PageRecent, d1ActionRecent] as Array<Record<string, unknown>>,
    );
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-symbol"));
    expect((screen.getByTestId("market-search") as HTMLInputElement).value).toBe("RELIANCE");

    await openPalette();
    await waitFor(() =>
      expect(spotlightMocks.paletteProps?.recents.map((recent) => recent.id)).toEqual([
        "stock:NSE:RELIANCE",
      ]),
    );
  });

  test("applying a sector merges it into the sectors filter", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await openPalette();

    fireEvent.click(screen.getByTestId("spotlight-mock-apply-sector"));

    expect(spotlightMocks.pushRecent).toHaveBeenCalledWith(
      expect.objectContaining({ id: "sector:IT" }),
      "india",
    );
    expect(latestSnapshotFilterParams()).toEqual({ sectors: "IT" });
    expect(screen.getByTestId("market-filter-chip-sector:IT")).toHaveTextContent("Sector: IT");
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-palette-mock")).toBeNull();
  });

  test("applying a theme sets the themes filter and surfacedRows narrows the grid", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await openPalette();

    fireEvent.click(screen.getByTestId("spotlight-mock-apply-theme"));

    expect(spotlightMocks.pushRecent).toHaveBeenCalledWith(
      expect.objectContaining({ id: "theme:Defence" }),
      "india",
    );
    // Defence members (mocked loader) are {RELIANCE} only: MPHASIS surfaces out.
    // (Fail-closed while members are pending, so wait for RELIANCE to surface.)
    await waitFor(() => {
      expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
      expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 2");
  });

  test("applying an index loads members, then sets the index filter", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await openPalette();

    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index"));

    expect(spotlightMocks.pushRecent).toHaveBeenCalledWith(
      expect.objectContaining({ id: "index:nifty50" }),
      "india",
    );
    await waitFor(() => expect(spotlightMocks.loadSpotlightIndexMembers).toHaveBeenCalledWith("nifty50"));
    // Members {RELIANCE} land with the filter: only RELIANCE surfaces.
    await waitFor(() => {
      expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
      expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("market-result-count")).toHaveTextContent("1 / 2");
    expect(screen.queryByTestId("spotlight-palette-mock")).toBeNull();
  });

  test("a restored saved indexId loads its members instead of staying fail-closed empty", async () => {
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: serializeMarketConfig({
        ...defaultMarketConfig(),
        filters: { ...defaultMarketFilters(), indexId: "nifty50" },
        railCollapsed: false,
      }),
    });
    renderPanel();

    await waitFor(() => expect(spotlightMocks.loadSpotlightIndexMembers).toHaveBeenCalledWith("nifty50"));
    await waitFor(() => {
      expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
      expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
    });
  });

  test("USA universe passes universe:\"usa\" to both theme fetchers and the built index has no themes", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    await waitFor(() =>
      expect(spotlightMocks.fetchSpotlightThemes).toHaveBeenCalledWith(undefined, {
        universe: "india",
      }),
    );

    chooseUniverse("USA");

    await waitFor(() =>
      expect(spotlightMocks.fetchSpotlightThemes).toHaveBeenCalledWith(undefined, {
        universe: "usa",
      }),
    );
    expect(spotlightMocks.fetchSpotlightThemeMembers).toHaveBeenCalledWith(undefined, {
      universe: "usa",
    });

    await openPalette();
    expect(spotlightMocks.paletteProps?.universe).toBe("usa");
    // Debounced USA rebuild: themes cleared by the short-circuit, so the
    // index carries no theme items for the palette to group.
    await waitFor(
      () => {
        const saved = spotlightMocks.saveSpotlightCache.mock.calls.at(-1)?.[0] as unknown as {
          universe: string;
          items: Array<{ kind: string }>;
        };
        expect(saved.universe).toBe("usa");
        expect(saved.items.map((item) => item.kind)).not.toContain("theme");
      },
      { timeout: 3000 },
    );
  });

  // Regression: applying a second spotlight index must replace, not keep, the
  // first (chip + surfaced rows both follow the newest indexId).
  test("applying a second index replaces the first (chip and rows follow B, not A)", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index"));
    await waitFor(() => {
      expect(screen.getByTestId("market-filter-chip-index:nifty50")).toHaveTextContent(
        "Index: nifty50",
      );
      expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
      expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
    });

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index-b"));

    await waitFor(() => {
      expect(screen.getByTestId("market-filter-chip-index:sensex")).toHaveTextContent(
        "Index: sensex",
      );
      expect(screen.queryByTestId("market-filter-chip-index:nifty50")).toBeNull();
      expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
      expect(screen.queryByTestId("market-row-RELIANCE")).not.toBeInTheDocument();
    });
  });

  test("applying index B after a chip-X removal of A surfaces B", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index"));
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-index:nifty50")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("market-filter-chip-index:nifty50"));
    await waitFor(() => {
      expect(screen.queryByTestId("market-filter-chip-index:nifty50")).toBeNull();
      expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
    });

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index-b"));
    await waitFor(() => {
      expect(screen.getByTestId("market-filter-chip-index:sensex")).toBeInTheDocument();
      expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
      expect(screen.queryByTestId("market-row-RELIANCE")).not.toBeInTheDocument();
    });
  });

  test("a restored saved index A is replaced by applying index B", async () => {
    mockGetUserConfig.mockResolvedValue({
      scope: "market.filters",
      version: 1,
      saved: true,
      updated_at: "2026-11-15T09:41:22.192Z",
      config: serializeMarketConfig({
        ...defaultMarketConfig(),
        filters: { ...defaultMarketFilters(), indexId: "nifty50" },
        railCollapsed: false,
      }),
    });
    renderPanel();
    await waitFor(() => {
      expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
      expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
    });

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index-b"));
    await waitFor(() => {
      expect(screen.getByTestId("market-filter-chip-index:sensex")).toBeInTheDocument();
      expect(screen.queryByTestId("market-filter-chip-index:nifty50")).toBeNull();
      expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
      expect(screen.queryByTestId("market-row-RELIANCE")).not.toBeInTheDocument();
    });
  });

  test("index B applied after a universe switch replaces index A from the prior universe", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index"));
    await waitFor(() =>
      expect(screen.getByTestId("market-filter-chip-index:nifty50")).toBeInTheDocument(),
    );

    chooseUniverse("USA");
    await waitFor(() =>
      expect(screen.queryByTestId("market-filter-chip-index:nifty50")).toBeNull(),
    );

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index-b"));
    await waitFor(() => {
      expect(screen.getByTestId("market-filter-chip-index:sensex")).toBeInTheDocument();
      expect(screen.queryByTestId("market-filter-chip-index:nifty50")).toBeNull();
      expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
      expect(screen.queryByTestId("market-row-RELIANCE")).not.toBeInTheDocument();
    });
  });

  // Deferred-per-id loader: handler + loader-effect calls for the same id
  // share one pending promise, mirroring the real loader's memoisation.
  // Installed last in this describe — its implementation must not leak into
  // the instant-loader tests above.
  const deferredIndexLoader = () => {
    const pending = new Map<
      string,
      { promise: Promise<string[]>; resolve: (members: string[]) => void }
    >();
    spotlightMocks.loadSpotlightIndexMembers.mockImplementation((id: string) => {
      const existing = pending.get(id);
      if (existing) return existing.promise;
      let resolve!: (members: string[]) => void;
      const promise = new Promise<string[]>((res) => {
        resolve = res;
      });
      pending.set(id, { promise, resolve });
      return promise;
    });
    return pending;
  };

  test("index pick patches optimistically: chip swaps and rows pend empty before members resolve; rapid B wins", async () => {
    const pending = deferredIndexLoader();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index"));
    // Chip is B-side already (A here) and rows are fail-closed pending — the
    // previous (here: no) index never lingers as the active filter.
    expect(screen.getByTestId("market-filter-chip-index:nifty50")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-RELIANCE")).toBeNull();
    expect(screen.queryByTestId("market-row-MPHASIS")).toBeNull();

    // Rapid second pick before A resolves.
    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index-b"));
    expect(screen.getByTestId("market-filter-chip-index:sensex")).toBeInTheDocument();
    expect(screen.queryByTestId("market-filter-chip-index:nifty50")).toBeNull();
    expect(screen.queryByTestId("market-row-RELIANCE")).toBeNull();
    expect(screen.queryByTestId("market-row-MPHASIS")).toBeNull();

    pending.get("sensex")!.resolve(["MPHASIS"]);
    await waitFor(() => {
      expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
      expect(screen.queryByTestId("market-row-RELIANCE")).not.toBeInTheDocument();
    });

    // A's late resolution must not resurrect A.
    pending.get("nifty50")!.resolve(["RELIANCE"]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTestId("market-filter-chip-index:sensex")).toBeInTheDocument();
    expect(screen.queryByTestId("market-filter-chip-index:nifty50")).toBeNull();
    expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-RELIANCE")).not.toBeInTheDocument();
  });

  test("clearing the index chip (or Reset) during the members flight never resurrects the index", async () => {
    const pending = deferredIndexLoader();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index-b"));
    expect(screen.getByTestId("market-filter-chip-index:sensex")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("market-filter-chip-index:sensex"));
    await waitFor(() => {
      expect(screen.queryByTestId("market-filter-chip-index:sensex")).toBeNull();
      expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
      expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
    });

    pending.get("sensex")!.resolve(["MPHASIS"]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("market-filter-chip-index:sensex")).toBeNull();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();

    // Same guard via Reset, with the other index id.
    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index"));
    expect(screen.getByTestId("market-filter-chip-index:nifty50")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("market-reset"));
    await waitFor(() => {
      expect(screen.queryByTestId("market-filter-chip-index:nifty50")).toBeNull();
      expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    });

    pending.get("nifty50")!.resolve(["RELIANCE"]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("market-filter-chip-index:nifty50")).toBeNull();
    expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
  });

  // G06: a rejected members load must read as a failure, not as an empty
  // result. Each test below pins its mock implementations explicitly —
  // `vi.clearAllMocks` in the shared beforeEach clears calls, not impls,
  // and this block runs last in the file.
  const GENERIC_EMPTY = "No rows match the current filters";
  const rejectIndexMembers = () =>
    spotlightMocks.loadSpotlightIndexMembers.mockRejectedValue(new Error("index members down"));
  const resolveIndexMembers = (symbols: string[] = ["RELIANCE"]) =>
    spotlightMocks.loadSpotlightIndexMembers.mockResolvedValue(symbols);
  const rejectThemeMembers = () =>
    spotlightMocks.fetchSpotlightThemeMembers.mockRejectedValue(new Error("theme members down"));
  const resolveThemeMembers = (symbols: string[] = ["RELIANCE"]) =>
    spotlightMocks.fetchSpotlightThemeMembers.mockImplementation(async () =>
      symbols.length > 0
        ? new Map<string, Set<string>>([["Defence", new Set(symbols)]])
        : new Map<string, Set<string>>([["Defence", new Set<string>()]]),
    );

  test("members load failure (G06): rejected index members show the failure copy + Retry, not generic no-match; retry failure persists without looping, retry success renders rows", async () => {
    rejectIndexMembers();
    resolveThemeMembers();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index"));

    await waitFor(() =>
      expect(screen.getByText("Couldn’t load Index members")).toBeInTheDocument(),
    );
    expect(screen.queryByText(GENERIC_EMPTY)).toBeNull();
    expect(screen.getByTestId("market-members-retry")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-RELIANCE")).toBeNull();

    // Retry while still failing: error returns and no automatic re-load loops.
    const callsBeforeRetry = spotlightMocks.loadSpotlightIndexMembers.mock.calls.length;
    fireEvent.click(screen.getByTestId("market-members-retry"));
    await waitFor(() =>
      expect(screen.getByText("Couldn’t load Index members")).toBeInTheDocument(),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText("Couldn’t load Index members")).toBeInTheDocument();
    expect(spotlightMocks.loadSpotlightIndexMembers.mock.calls.length).toBe(callsBeforeRetry + 1);

    // Retry now succeeding renders the normal filtered grid.
    resolveIndexMembers(["RELIANCE"]);
    fireEvent.click(screen.getByTestId("market-members-retry"));
    await waitFor(() => {
      expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
      expect(screen.queryByText(/Couldn’t load/)).toBeNull();
    });
    expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
    expect(screen.queryByText(GENERIC_EMPTY)).toBeNull();
  });

  test("members load failure (G06): rejected theme members show the Theme failure copy + Retry; retry success renders rows", async () => {
    resolveIndexMembers();
    rejectThemeMembers();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-theme"));

    await waitFor(() =>
      expect(screen.getByText("Couldn’t load Theme members")).toBeInTheDocument(),
    );
    expect(screen.queryByText(GENERIC_EMPTY)).toBeNull();
    expect(screen.getByTestId("market-members-retry")).toBeInTheDocument();

    resolveThemeMembers(["RELIANCE"]);
    fireEvent.click(screen.getByTestId("market-members-retry"));
    await waitFor(() => {
      expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
      expect(screen.queryByText(/Couldn’t load/)).toBeNull();
    });
    expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
  });

  test("members load failure (G06): while index members are loading there is no error and no generic no-match flash", async () => {
    const pending = deferredIndexLoader();
    resolveThemeMembers();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index"));
    expect(screen.getByTestId("market-filter-chip-index:nifty50")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-RELIANCE")).toBeNull();
    expect(screen.queryByText(/Couldn’t load/)).toBeNull();
    expect(screen.queryByText(GENERIC_EMPTY)).toBeNull();
    expect(screen.getByTestId("table-loading-state")).toBeInTheDocument();

    pending.get("nifty50")!.resolve(["RELIANCE"]);
    await waitFor(() => expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument());
  });

  test("members load failure (G06): while theme members are loading there is no error and no generic no-match flash", async () => {
    resolveIndexMembers();
    let resolveMembers!: (members: Map<string, Set<string>>) => void;
    spotlightMocks.fetchSpotlightThemeMembers.mockImplementation(
      () =>
        new Promise<Map<string, Set<string>>>((res) => {
          resolveMembers = res;
        }),
    );
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-theme"));
    expect(screen.getByTestId("market-filter-chip-theme:Defence")).toBeInTheDocument();
    expect(screen.queryByTestId("market-row-RELIANCE")).toBeNull();
    expect(screen.queryByText(/Couldn’t load/)).toBeNull();
    expect(screen.queryByText(GENERIC_EMPTY)).toBeNull();
    expect(screen.getByTestId("table-loading-state")).toBeInTheDocument();

    resolveMembers(new Map([["Defence", new Set(["RELIANCE"])]]));
    await waitFor(() => {
      expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
      expect(screen.queryByTestId("market-row-MPHASIS")).not.toBeInTheDocument();
    });
  });

  test("members load failure (G06): removing the index chip from the error state recovers the full grid", async () => {
    rejectIndexMembers();
    resolveThemeMembers();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index"));
    await waitFor(() =>
      expect(screen.getByText("Couldn’t load Index members")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("market-filter-chip-index:nifty50"));
    await waitFor(() => {
      expect(screen.queryByTestId("market-filter-chip-index:nifty50")).toBeNull();
      expect(screen.queryByText(/Couldn’t load/)).toBeNull();
      expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
      expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
    });
    expect(screen.queryByText(GENERIC_EMPTY)).toBeNull();
  });

  test("members load failure (G06): removing the theme chip from the error state recovers the full grid", async () => {
    resolveIndexMembers();
    rejectThemeMembers();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-theme"));
    await waitFor(() =>
      expect(screen.getByText("Couldn’t load Theme members")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("market-filter-chip-theme:Defence"));
    await waitFor(() => {
      expect(screen.queryByTestId("market-filter-chip-theme:Defence")).toBeNull();
      expect(screen.queryByText(/Couldn’t load/)).toBeNull();
      expect(screen.getByTestId("market-row-RELIANCE")).toBeInTheDocument();
      expect(screen.getByTestId("market-row-MPHASIS")).toBeInTheDocument();
    });
  });

  test("members load failure (G06): loaded index members with zero intersection keep the generic no-match copy", async () => {
    // ONGC is not among the fixture rows, so the loaded set intersects nothing.
    resolveIndexMembers(["ONGC"]);
    resolveThemeMembers();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index"));

    await waitFor(() => expect(screen.getByText(GENERIC_EMPTY)).toBeInTheDocument());
    expect(screen.queryByText(/Couldn’t load/)).toBeNull();
    expect(screen.queryByTestId("market-members-retry")).toBeNull();
    expect(screen.getByTestId("market-empty-reset")).toBeInTheDocument();
  });

  test("members load failure (G06): loaded theme members with zero intersection keep the generic no-match copy", async () => {
    resolveIndexMembers();
    resolveThemeMembers(["ONGC"]);
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-theme"));

    await waitFor(() => expect(screen.getByText(GENERIC_EMPTY)).toBeInTheDocument());
    expect(screen.queryByText(/Couldn’t load/)).toBeNull();
    expect(screen.queryByTestId("market-members-retry")).toBeNull();
  });

  test("members load failure (G06): when index and theme members both fail the copy names both dimensions", async () => {
    rejectIndexMembers();
    rejectThemeMembers();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("market-rail-panel")).toBeInTheDocument());
    // No index/theme filter is active yet, so a background theme failure alone
    // must not surface the copy.
    expect(screen.queryByText(/Couldn’t load/)).toBeNull();

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-theme"));
    await waitFor(() =>
      expect(screen.getByText("Couldn’t load Theme members")).toBeInTheDocument(),
    );

    await openPalette();
    fireEvent.click(screen.getByTestId("spotlight-mock-apply-index"));
    await waitFor(() =>
      expect(screen.getByText("Couldn’t load Index and theme members")).toBeInTheDocument(),
    );
    expect(screen.queryByText(GENERIC_EMPTY)).toBeNull();
    expect(screen.getByTestId("market-members-retry")).toBeInTheDocument();
  });
});

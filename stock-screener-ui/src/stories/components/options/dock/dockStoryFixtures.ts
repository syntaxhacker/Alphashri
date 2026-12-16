import { onCleanup, type JSX } from "solid-js";
import { solidStory } from "@/stories/solidStory";
import type { ChainRow, DockExpiry, OptionChainLevels, OptionDockChain, UnderlyingInfo } from "@/api/optionsDock";
import type { AnalyticsLegInput, AnalyticsProbability, OptionsAnalytics } from "@/api/optionsAnalytics";
import { fullFixture } from "@/components/options-dashboard/fixtures";
import { __analyticsCache, analyticsCacheKey, setOptionsAnalyticsState } from "@/state/optionsAnalytics";
import { __dashboardCache } from "@/state/optionsDashboard";
import {
  __resetOptionsDock,
  setOptionsDockState,
  setStrategy,
  type DockLeg,
} from "@/state/optionsDock";
import {
  analyticsFixture,
  dockChainRows,
  dockLegs,
  primeAnalytics as primeWorkspaceAnalytics,
  WS_EXPIRY,
  WS_LOT,
  WS_NEXT_EXPIRY,
  WS_SPOT,
  WS_SYMBOL,
} from "../workspace/workspaceStoryFixtures";

/** Forward to the workspace priming seam, including its legs-aware cache key when legs are passed. */
export function primeAnalytics(
  legs?: readonly AnalyticsLegInput[] | null,
  expiriesCount?: number,
): void {
  primeWorkspaceAnalytics(legs, expiriesCount);
}

/** Frozen NIFTY specimen: spot 24,150 as of 2026-11-20 09:15 IST (workspace fixture). */
export const DOCK_SYMBOL = WS_SYMBOL;
export const DOCK_SPOT = WS_SPOT;
export const DOCK_LOT = WS_LOT;
export const DOCK_AS_OF = "2026-11-20T09:45:00+05:30";
export const DOCK_DTE_YEARS = 6 / 365;
/**
 * The dock panel derives its expiry label and T from the wall clock, so its
 * seeded expiry is the later fixture contract (2026-12-24) rather than the
 * 2026-11-26 front contract the sub-panels are frozen against.
 */
export const DOCK_EXPIRY = WS_NEXT_EXPIRY;

/** Backend canonical ATM IV (vol points) for the frozen chain/analytics specimens. */
export const DOCK_ATM_IV = 15;
/**
 * Frozen backend ±1σ for the front expiry (6d), in points. The chain's
 * `summary.expected_move.range` and the front expiry's
 * `probability.sigma` are this same number, deliberately different from
 * the local flat-vol σ at spot/IV/T (~464) so backend-wins precedence is
 * legible in the payoff/analytics stories.
 */
export const DOCK_BACKEND_SIGMA = 320;
/** Frozen backend ±1σ for the back expiry (34d, ATM IV 15.8), same definition. */
export const DOCK_BACKEND_SIGMA_NEXT = 800;

/** Backend expected-move range for the front chain specimen (spot ±1σ). */
export const DOCK_EXPECTED_MOVE = {
  lower: DOCK_SPOT - DOCK_BACKEND_SIGMA,
  upper: DOCK_SPOT + DOCK_BACKEND_SIGMA,
  range: DOCK_BACKEND_SIGMA,
} as const;

/**
 * Backend-populated dock analytics payload: the workspace specimen with a
 * per-expiry `probability` block on every expiry. The front block mirrors
 * the top-level probability (sigma = the chain expected-move range); the
 * back block carries its own pops/expected P&L at its wider sigma. This is
 * the legs-aware shape ProbPanel reads via its `expiry` prop.
 */
export function dockAnalyticsFixture(): OptionsAnalytics {
  const base = analyticsFixture();
  const front: AnalyticsProbability = { ...base.probability, sigma: DOCK_BACKEND_SIGMA };
  const back: AnalyticsProbability = {
    model: front.model,
    flatPop: 0.52,
    skewPop: 0.49,
    expectedPnl: 180,
    sigma: DOCK_BACKEND_SIGMA_NEXT,
    density: [],
    quantiles: { p05: null, p25: null, p50: null, p75: null, p95: null },
    cone: [],
  };
  return {
    ...base,
    probability: front,
    expiries: base.expiries.map((expiry) =>
      expiry.date === WS_EXPIRY
        ? { ...expiry, probability: { ...front } }
        : expiry.date === WS_NEXT_EXPIRY
          ? { ...expiry, probability: back }
          : expiry,
    ),
  };
}

/**
 * Leg-free (legacy) variant of `dockAnalyticsFixture`: every probability
 * block — per-expiry and the top-level mirror — carries null pops/P&L/sigma,
 * so panels fall back to the local flat-vol snapshot. Reserved for the one
 * explicitly labelled legacy-fallback story; all other dock stories use the
 * backend-populated payload above.
 */
export function dockAnalyticsFixtureLegacy(): OptionsAnalytics {
  const base = dockAnalyticsFixture();
  const nulled = (block: AnalyticsProbability | null | undefined): AnalyticsProbability | null | undefined =>
    block ? { ...block, flatPop: null, skewPop: null, expectedPnl: null, sigma: null } : block;
  return {
    ...base,
    probability: nulled(base.probability) as AnalyticsProbability,
    expiries: base.expiries.map((expiry) => ({ ...expiry, probability: nulled(expiry.probability) })),
  };
}

export const DOCK_EXPIRIES: DockExpiry[] = [
  { date: WS_EXPIRY, weekly: true, dteDays: 6, lotSize: WS_LOT, tickSize: 0.05 },
  { date: WS_NEXT_EXPIRY, weekly: true, dteDays: 34, lotSize: WS_LOT, tickSize: 0.05 },
];

/** Chain rows for one expiry: the workspace ladder with its instrument keys repointed. */
export function dockRowsForExpiry(expiry: string = DOCK_EXPIRY): ChainRow[] {
  return dockChainRows().map((row) => ({
    strike: row.strike,
    ce: { ...row.ce, instrumentKey: row.ce.instrumentKey.replace(WS_EXPIRY, expiry) },
    pe: { ...row.pe, instrumentKey: row.pe.instrumentKey.replace(WS_EXPIRY, expiry) },
  }));
}

/** The bear-put legs (buy PE 24,200 @168, sell PE 24,000 @72) on one expiry, store key format. */
export function dockLegsForExpiry(expiry: string = DOCK_EXPIRY): DockLeg[] {
  return dockLegs().map((leg) => ({
    ...leg,
    expiry,
    key: `${expiry}|${leg.type}|${leg.strike}`,
  }));
}

/** Basket the dock Analytics stories load with (`dockLegsForExpiry(WS_EXPIRY)`). */
export const DOCK_ANALYTICS_LEGS: DockLeg[] = dockLegsForExpiry(WS_EXPIRY);
/** Basket PanelWithLegs / LoadedWithLegs load with (`dockLegsForExpiry()` at DOCK_EXPIRY). */
export const DOCK_STORY_LEGS: DockLeg[] = dockLegsForExpiry();

/** Strike levels around the 24,150 spot, matching the dock chain test fixture shape. */
export function dockLevels(overrides: Partial<OptionChainLevels> = {}): OptionChainLevels {
  return {
    spot: DOCK_SPOT,
    step: 50,
    thin: false,
    callWall: { strike: 24500, side: "above", strength: 0.82, oi: 210_000, payout: null, netGex: null },
    putWall: { strike: 23800, side: "below", strength: 0.74, oi: 190_000, payout: null, netGex: null },
    callWalls: [],
    putWalls: [],
    maxPain: { strike: 24150, side: null, strength: null, oi: null, payout: 4_200, netGex: null },
    gex: {
      support: { strike: 23900, side: "below", strength: 0.6, oi: null, payout: null, netGex: 1.8 },
      resistance: { strike: 24300, side: "above", strength: 0.7, oi: null, payout: null, netGex: -1.4 },
      fuelUp: { strike: 24600, side: "above", strength: 0.4, oi: null, payout: null, netGex: -0.6 },
      fuelDown: { strike: 23750, side: "below", strength: 0.5, oi: null, payout: null, netGex: 0.9 },
      flip: 24150,
      regime: "long",
      degraded: false,
    },
    ...overrides,
  };
}

export function dockChainFixture(rows: ChainRow[] = dockRowsForExpiry()): OptionDockChain {
  return {
    expiry: DOCK_EXPIRY,
    spot: DOCK_SPOT,
    pcr: 1.14,
    // Canonical backend summary fields: `summary.atm_iv` (vol points) and
    // `summary.expected_move` (range feeding SummaryStrip/PayoffPanel
    // `expectedMove`), the same backend sigma the analytics blocks carry.
    atmIv: DOCK_ATM_IV,
    expectedMove: { ...DOCK_EXPECTED_MOVE },
    spotChangePct: 0.42,
    asOf: DOCK_AS_OF,
    rows,
    levels: dockLevels(),
  };
}

function dockUnderlying(): UnderlyingInfo {
  return {
    symbol: DOCK_SYMBOL,
    exchange: "NSE",
    fno: true,
    instrumentKey: "NSE_INDEX|Nifty 50",
    spot: DOCK_SPOT,
    expiries: DOCK_EXPIRIES,
    defaultExpiry: DOCK_EXPIRY,
    // A stated market state is authoritative in the panel, so "closed" keeps
    // the header off the wall clock.
    marketState: "closed",
  };
}

export interface DockSeed {
  status?: "idle" | "loading" | "ready" | "error" | "empty";
  legs?: DockLeg[];
  rows?: ChainRow[];
  withChain?: boolean;
  error?: { kind: string; message: string } | null;
  activePreset?: string | null;
  presetUnavailable?: boolean;
}

/**
 * Seed the real dock store the way the dock tests do after `open()`, but
 * without the listing/chain flights: the frame is written straight into
 * `optionsDockState` and no request is issued. Call before `solidStory`.
 */
export function seedDock(seed: DockSeed = {}): void {
  __resetOptionsDock();
  const withChain = seed.withChain ?? seed.status == null;
  const chain = withChain ? dockChainFixture(seed.rows) : null;
  setOptionsDockState({
    symbol: DOCK_SYMBOL,
    mode: "options",
    expiries: withChain ? DOCK_EXPIRIES : [],
    expiry: withChain ? DOCK_EXPIRY : null,
    chain,
    legs: seed.legs ?? [],
    status: seed.status ?? (chain ? "ready" : "idle"),
    error: seed.error ?? null,
    asOf: chain ? DOCK_AS_OF : null,
    underlying: withChain ? dockUnderlying() : null,
    paused: null,
    refreshing: false,
    activePreset: seed.activePreset ?? null,
    presetUnavailable: seed.presetUnavailable ?? false,
  });
}

/**
 * Seed a loaded chain, then apply a real preset through the store's own
 * `setStrategy`, which is how the dock builds legs in the app. A rows fixture
 * too narrow for the preset leaves `presetUnavailable` set and no legs.
 */
export function seedDockWithPreset(presetId: string, rows?: ChainRow[]): void {
  seedDock({ rows });
  setStrategy(presetId);
}

/**
 * Prime both single-flight caches so `loadAnalytics`/`loadDashboard` are
 * cache hits on mount (zero requests), the same seam the workspace stories use.
 * Optional legs/expiries prime one extra legs-aware key; the two story
 * baskets above are always primed so existing no-arg callsites hit.
 */
export function primeDockCaches(
  legs?: readonly AnalyticsLegInput[] | null,
  expiriesCount?: number,
): void {
  // Prime the backend-populated dock payload (per-expiry probability),
  // not the bare workspace specimen whose expiries carry no probability.
  const data = dockAnalyticsFixture();
  __analyticsCache.set(DOCK_SYMBOL, data);
  __analyticsCache.set(analyticsCacheKey(DOCK_SYMBOL, DOCK_ANALYTICS_LEGS, expiriesCount), data);
  __analyticsCache.set(analyticsCacheKey(DOCK_SYMBOL, DOCK_STORY_LEGS, expiriesCount), data);
  if (legs) {
    __analyticsCache.set(analyticsCacheKey(DOCK_SYMBOL, legs, expiriesCount), data);
  }
  setOptionsAnalyticsState({ symbol: DOCK_SYMBOL, status: "ready", error: null, data, refreshing: false });
  __dashboardCache.set("NIFTY", { ...fullFixture(), symbol: "NIFTY" });
  __dashboardCache.set("AAPL", { ...fullFixture(), symbol: "AAPL" });
}

/** Prime the dashboard LRU for one symbol (the DockPillarsView fixture symbol). */
export function primePillars(symbol: string): void {
  __dashboardCache.set(symbol.toUpperCase(), { ...fullFixture(), symbol: symbol.toUpperCase() });
}

const DOCK_UNDERLYINGS_PAYLOAD = {
  underlyings: [
    { symbol: "NIFTY", name: "Nifty 50", instrument_key: "NSE_INDEX|Nifty 50", lot_size: WS_LOT, tick_size: 0.05 },
    { symbol: "BANKNIFTY", name: "Nifty Bank", instrument_key: "NSE_INDEX|Nifty Bank", lot_size: 35, tick_size: 0.05 },
    { symbol: "FINNIFTY", name: "Nifty Financial Services", instrument_key: "NSE_INDEX|Nifty Financial Services", lot_size: 65, tick_size: 0.05 },
  ],
};

/**
 * Scope a `window.fetch` stub to the underlyings catalogue GET: the dock
 * panel fetches it once per session for the header switcher even when the
 * store is seeded, and the built catalog's API base is absolute — without
 * the stub that request leaves the page. Every other `/api/*` path answers
 * an empty 404; non-API requests delegate. Restored on root disposal.
 */
export function stubDockUnderlyings(): () => void {
  const original = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/options/underlyings")) {
      return new Response(JSON.stringify(DOCK_UNDERLYINGS_PAYLOAD), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/api/")) {
      return new Response(JSON.stringify({ detail: "No API in stories — fetch stubbed" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    return original.call(window, input, init);
  }) as typeof fetch;
  return () => {
    window.fetch = original;
  };
}

/** Mount a dock specimen with the underlyings stub installed (see above). */
export function renderWithDockStub(render: () => JSX.Element): HTMLElement {
  const restore = stubDockUnderlyings();
  return solidStory(() => {
    onCleanup(restore);
    return render();
  });
}

/**
 * Render under a forced `<640px` matchMedia so the chain's narrow branch is
 * exercised at any Storybook canvas size; the real `matchMedia` is restored
 * as soon as the synchronous Solid render has read it.
 */
export function withNarrowMatchMedia<T>(render: () => T): T {
  const original = window.matchMedia;
  const stub = (query: string): MediaQueryList =>
    ({
      matches: query.includes("max-width: 639px"),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
  window.matchMedia = stub as typeof window.matchMedia;
  try {
    return render();
  } finally {
    window.matchMedia = original;
  }
}

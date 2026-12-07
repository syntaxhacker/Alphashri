import type { ChainRow, DockExpiry, OptionChainLevels, OptionDockChain, UnderlyingInfo } from "@/api/optionsDock";
import { fullFixture } from "@/components/options-dashboard/fixtures";
import { __dashboardCache } from "@/state/optionsDashboard";
import {
  __resetOptionsDock,
  setOptionsDockState,
  setStrategy,
  type DockLeg,
} from "@/state/optionsDock";
import {
  dockChainRows,
  dockLegs,
  primeAnalytics,
  WS_EXPIRY,
  WS_LOT,
  WS_NEXT_EXPIRY,
  WS_SPOT,
  WS_SYMBOL,
} from "../workspace/workspaceStoryFixtures";

export { primeAnalytics };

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
    atmIv: 15,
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
 */
export function primeDockCaches(): void {
  primeAnalytics();
  __dashboardCache.set("NIFTY", { ...fullFixture(), symbol: "NIFTY" });
  __dashboardCache.set("AAPL", { ...fullFixture(), symbol: "AAPL" });
}

/** Prime the dashboard LRU for one symbol (the DockPillarsView fixture symbol). */
export function primePillars(symbol: string): void {
  __dashboardCache.set(symbol.toUpperCase(), { ...fullFixture(), symbol: symbol.toUpperCase() });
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

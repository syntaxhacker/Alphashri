/**
 * Additive network fixtures for the `/screener/screener` evidence capture.
 *
 * The shared `setupApiMocks` covers `/api/screener(s)` and `/api/sector`, but
 * the Screener tab also calls `/api/sector/groups` (the lazy
 * GroupPerformancePanel) and `/api/user-configs/table.screener.trending.*`
 * (per-table sort/order prefs). Without those two and a snapshot mock the route
 * logs "Failed to fetch" and renders an error shell instead of the real table.
 * The shell's global Spotlight host also fetches the `/api/sector/themes`
 * list on every route mount; without a list handler here that fail-soft
 * fetch logs "Failed to fetch themes" (unmocked URL falls through to the
 * preview server's non-API response).
 *
 * The snapshot is served by the shared `setupMarketSnapshotMocks` (F45): its
 * canonical 9 rows are the same core rows previously copied here from
 * `market-screener.spec.ts`, plus facets/aggregates/above_sma*.
 * Registration order matters: Playwright
 * gives later handlers priority, so the specific `/api/sector/groups` handler
 * is registered after `setupSectorMocks`' broad `/api/sector` handler.
 */
import type { Page } from "@playwright/test";
import {
  mockTrendingResponse,
  setupMarketSnapshotMocks,
  setupSectorMocks,
  setupUserConfigMocks,
} from "./apiResponses";
import { apiRoute, json } from "./routeHelper";

export const SCREENER_EVIDENCE_PATH = "/screener/screener";

/** `SectorGroupsPayload` — mirrors `GroupPerformancePanel.test.tsx`'s fixture shape. */
export const SCREENER_EVIDENCE_GROUPS = {
  classify: "sector",
  period: "1D",
  market: "india",
  last_updated: new Date().toISOString(),
  groups: [
    { name: "IT", change: 2.45, stock_count: 20, advances: 14, declines: 6 },
    { name: "Banks", change: 1.2, stock_count: 18, advances: 12, declines: 6 },
    { name: "Energy", change: -0.85, stock_count: 12, advances: 5, declines: 7 },
    { name: "Pharma", change: 0.64, stock_count: 9, advances: 6, declines: 3 },
    { name: "Auto", change: -1.35, stock_count: 11, advances: 3, declines: 8 },
    { name: "FMCG", change: 0.28, stock_count: 8, advances: 5, declines: 3 },
  ],
};

// Evidence-only labels for the trending tab. The shared fixture's MOCK1/MOCK2/MOCK3
// symbols are asserted by controls.spec.ts and buyer-interest.spec.ts, so relabel a
// copy here instead of changing the shared fixture. Prices match the RELIANCE / INFY
// / TCS rows in `mockDashboardResponse`.
const EVIDENCE_TICKERS = {
  MOCK1: {
    symbol: "RELIANCE",
    // Real sector (Energy) — the shared fixture's "Finance" must not survive
    // into evidence captures, where RELIANCE is the labelled Energy row.
    sector: "Energy",
    tv_price: 2940.0,
    upstox_price: 2940.15,
    broker_diff: 0.15,
    high_52w: 3020.25,
    day_change: 1.2,
  },
  MOCK2: {
    symbol: "TCS",
    sector: "Technology",
    tv_price: 4120.0,
    upstox_price: 4120.05,
    broker_diff: 0.05,
    high_52w: 4136.5,
    day_change: -0.5,
  },
  MOCK3: {
    symbol: "INFY",
    // Real sector (Technology) — not the shared fixture's "Healthcare".
    sector: "Technology",
    tv_price: 1850.0,
    upstox_price: 1850.08,
    broker_diff: 0.08,
    high_52w: 1850.0,
    day_change: 0.9,
  },
} as const;

export function evidenceTrendingResponse() {
  const relabel = (row: (typeof mockTrendingResponse.approaching)[number]) => {
    const replacement =
      EVIDENCE_TICKERS[row.symbol as keyof typeof EVIDENCE_TICKERS] ?? undefined;
    return replacement ? { ...row, ...replacement } : row;
  };
  return {
    ...mockTrendingResponse,
    approaching: mockTrendingResponse.approaching.map(relabel),
    touched: mockTrendingResponse.touched.map(relabel),
  };
}

/** Call after `setupApiMocks` + `loginAsTestUser`, before `page.goto()`. */
export async function setupScreenerEvidenceMocks(page: Page): Promise<void> {
  await setupSectorMocks(page);
  await setupUserConfigMocks(page);
  await page.route(apiRoute("sector/groups"), (route) =>
    route.fulfill(json(SCREENER_EVIDENCE_GROUPS)),
  );
  // Themes LIST only (detail paths fall through to earlier handlers).
  await page.route(apiRoute("sector/themes"), (route) => {
    const url = route.request().url();
    if (!/\/api\/sector\/themes(\?|$)/.test(url)) return route.fallback();
    return route.fulfill(json({ themes: [] }));
  });
  await setupMarketSnapshotMocks(page);
  // Registered after setupApiMocks so this handler wins for the trending tab only.
  await page.route(apiRoute("screener"), (route) => {
    const url = route.request().url();
    if (
      url.includes("/api/screeners") ||
      url.includes("/api/screener/dashboard") ||
      url.includes("screener=buyer_interest_enhanced")
    ) {
      return route.fallback();
    }
    return route.fulfill(json(evidenceTrendingResponse()));
  });
}

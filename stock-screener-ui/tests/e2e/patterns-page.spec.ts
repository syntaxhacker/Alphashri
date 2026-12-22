import { test, expect, type Page } from "@playwright/test";
import {
  setupApiMocks,
  loginAsTestUser,
  mockOptionDockUnderlying,
} from "../mocks/apiResponses";
import { apiRoute, json } from "../mocks/routeHelper";

/**
 * Hermetic page-level E2E for `/patterns` (List / Grid / Matrix views).
 *
 * `patterns.spec.ts` already owns the filter-rail, card and fullscreen flows;
 * this spec owns the page-level flows it does not cover: the default landing
 * view, Matrix single-TF and Matrix "All timeframes" (via the TF dropdown and
 * via deep link), a TF-dropdown switch that changes both rows and URL, search
 * narrowing to the empty state, the error state with Retry recovery, the
 * chart-dock open/close lifecycle, and tf/view URL restoration.
 *
 * Default-view note: the container's default view with no query params is the
 * symbol Matrix (`usePatternUrlSync` documents "defaults to matrix", and
 * `patterns-evidence.spec.ts` asserts the matrix at `/patterns`), so test 1
 * asserts that contract and then switches to List — it does not assert a
 * List default the shipped page does not have.
 *
 * Every `/api/**` call is intercepted (a `{}` catch-all registered first, then
 * the shared auth mocks, then the chart-patterns specifics below), so the
 * spec is deterministic offline. No `waitForTimeout` — web-first assertions.
 */

// The 11-rung fallback/registry ladder (`src/config/patterns.ts`).
const TF_IDS = ["1m", "5m", "10m", "15m", "30m", "1h", "3h", "4h", "1D", "1W", "1M"] as const;

const mockTimeframes = {
  timeframes: TF_IDS.map((id, i) => ({
    id,
    label: id,
    minutes: [1, 5, 10, 15, 30, 60, 180, 240, 1440, 10080, 43200][i],
    native: `minutes/${[1, 5, 10, 15, 30, 60, 180, 240, 1440, 10080, 43200][i]}`,
    source_tf: null,
    max_lookback_days: 730,
    min_bars: 60,
  })),
};

const mockUniverses = {
  universes: [
    { id: "nifty500", label: "Nifty 500", count: 500 },
    { id: "nifty50", label: "Nifty 50", count: 50 },
    { id: "nse_eq", label: "NSE EQ", count: 2670 },
  ],
  default: "nifty500",
};

const mockPatterns = {
  families: [
    { id: "reversal", label: "Reversal" },
    { id: "continuation", label: "Continuation" },
    { id: "curve_cup", label: "Curve & Cup" },
  ],
  patterns: [
    { pattern_id: "falling_wedge", name: "Falling Wedge", family: "reversal", direction: "bullish", description: "Converging down trendlines." },
    { pattern_id: "cup_handle", name: "Cup & Handle", family: "curve_cup", direction: "bullish", description: "Cup + handle breakout." },
    { pattern_id: "head_shoulders", name: "Head & Shoulders", family: "reversal", direction: "bearish", description: "Three peaks, lower highs." },
    { pattern_id: "ascending_triangle", name: "Ascending Triangle", family: "continuation", direction: "bullish", description: "Flat top, rising lows." },
    { pattern_id: "double_bottom", name: "Double Bottom", family: "reversal", direction: "bullish", description: "W shape." },
  ],
};

const DATA_THROUGH = "2026-11-14";
// Recent stamp so the fresh-scan guard never auto-scans over the fixtures
// (an auto-scan would mask rows with the scanning state).
const LAST_SCAN_AT = new Date().toISOString();

type Hit = {
  id: number;
  symbol: string;
  name: string;
  timeframe: string;
  pattern_id: string;
  pattern_name: string;
  family: string;
  direction: string;
  status: string;
  quality: string;
  confidence: number;
  breakout_score: number;
  start_date: string;
  end_date: string;
  start_price: number;
  end_price: number;
  breakout_level: number;
  target: number;
  stop: number;
  rr: number;
  bars_ago: number;
  volume_confirmed: boolean;
  trendlines: Array<Array<{ t: string; price: number }>>;
  notes: string;
  last_close: number;
  day_change_pct: number;
  range_pos: number;
  to_52w_high: number;
};

function makeHit(overrides: Partial<Hit> & Pick<Hit, "id" | "symbol" | "timeframe" | "pattern_id" | "pattern_name" | "family" | "direction">): Hit {
  return {
    name: `${overrides.symbol} Ltd.`,
    status: "confirmed",
    quality: "strong",
    confidence: 75,
    breakout_score: 60,
    start_date: "2026-06-01",
    end_date: "2026-11-13",
    start_price: 100,
    end_price: 110,
    breakout_level: 112,
    target: 130,
    stop: 95,
    rr: 1.8,
    bars_ago: 1,
    volume_confirmed: true,
    trendlines: [[{ t: "2026-06-01", price: 100 }, { t: "2026-11-13", price: 110 }]],
    notes: "Mock pattern.",
    last_close: 111,
    day_change_pct: 1.1,
    range_pos: 62,
    to_52w_high: 8.4,
    ...overrides,
  };
}

// Symbols deliberately overlap across TFs: the page joins matrix payloads to
// the primary-TF results feed by symbol, so a TF with disjoint symbols would
// (correctly) render empty sections in All mode.
const HITS_BY_TF: Record<string, Hit[]> = {
  "1D": [
    makeHit({
      id: 101, symbol: "IRCON", name: "IRCON International Ltd.", timeframe: "1D",
      pattern_id: "falling_wedge", pattern_name: "Falling Wedge", family: "reversal",
      direction: "bullish", confidence: 78.4, start_price: 129.8, end_price: 112.6,
      breakout_level: 112.6, target: 129.6, stop: 102.5, last_close: 114.2, day_change_pct: 1.42,
      notes: "Converging wedge with volume on breakout.",
    }),
    makeHit({
      id: 102, symbol: "TCS", name: "Tata Consultancy Services Ltd.", timeframe: "1D",
      pattern_id: "cup_handle", pattern_name: "Cup & Handle", family: "curve_cup",
      direction: "bullish", status: "forming", quality: "fair", confidence: 60.2,
      start_price: 3800, end_price: 4120, breakout_level: 4150, target: 4600, stop: 3950,
      volume_confirmed: false, last_close: 4136.5, day_change_pct: 0.4,
      notes: "Handle forming below the rim.",
    }),
    makeHit({
      id: 103, symbol: "INFY", name: "Infosys Ltd.", timeframe: "1D",
      pattern_id: "head_shoulders", pattern_name: "Head & Shoulders", family: "reversal",
      direction: "bearish", confidence: 66, start_price: 1900, end_price: 1820,
      breakout_level: 1815, target: 1680, stop: 1885, last_close: 1811.4, day_change_pct: -0.86,
      notes: "Neckline break confirmed with volume.",
    }),
  ],
  "5m": [
    makeHit({
      id: 201, symbol: "IRCON", name: "IRCON International Ltd.", timeframe: "5m",
      pattern_id: "ascending_triangle", pattern_name: "Ascending Triangle", family: "continuation",
      direction: "bullish", confidence: 71.5, last_close: 112.9, day_change_pct: 0.8,
      notes: "Flat top, rising lows on 5m.",
    }),
    makeHit({
      id: 202, symbol: "TCS", name: "Tata Consultancy Services Ltd.", timeframe: "5m",
      pattern_id: "double_bottom", pattern_name: "Double Bottom", family: "reversal",
      direction: "bullish", status: "forming", confidence: 64.1, last_close: 4102.3, day_change_pct: -0.3,
      notes: "Second bottom holding on 5m.",
    }),
  ],
};

const ALL_HITS: Hit[] = Object.values(HITS_BY_TF).flat();

const completedJob = {
  job_id: "cpj_page0001",
  universe: "nifty500",
  timeframe: "1D",
  status: "completed",
  total: 500,
  done: 500,
  failed: 0,
  skipped: 0,
  queue_position: null,
  started_at: "2026-11-14T09:15:00",
  finished_at: "2026-11-14T09:16:00",
  data_through: DATA_THROUGH,
  error: null,
};

function summaryFor(items: Hit[]) {
  return {
    scanned: 500,
    patterns: items.length,
    in_view: items.length,
    confirmed: items.filter((h) => h.status === "confirmed").length,
    bullish: items.filter((h) => h.direction === "bullish").length,
    bearish: items.filter((h) => h.direction === "bearish").length,
    data_through: DATA_THROUGH,
    last_scan_at: LAST_SCAN_AT,
  };
}

/** Mirror the request: primary TF + q/direction/family/status/symbol filters. */
function filteredHits(url: URL): Hit[] {
  const tf = url.searchParams.get("timeframe") || "1D";
  let hits = [...(HITS_BY_TF[tf] ?? [])];
  const dirs = url.searchParams.getAll("direction");
  if (dirs.length) hits = hits.filter((h) => dirs.includes(h.direction));
  const families = url.searchParams.getAll("family");
  if (families.length) hits = hits.filter((h) => families.includes(h.family));
  const statuses = url.searchParams.getAll("status");
  if (statuses.length) hits = hits.filter((h) => statuses.includes(h.status));
  const symbols = url.searchParams.getAll("symbol");
  if (symbols.length) hits = hits.filter((h) => symbols.includes(h.symbol));
  const q = url.searchParams.get("q");
  if (q) {
    const needle = q.toLowerCase();
    hits = hits.filter(
      (h) => h.symbol.toLowerCase().includes(needle) || h.name.toLowerCase().includes(needle),
    );
  }
  return hits;
}

function parseTfParams(url: URL): string[] {
  const out: string[] = [];
  for (const raw of url.searchParams.getAll("timeframes")) {
    for (const part of raw.split(",")) {
      const tf = part.trim();
      if (tf && tf !== "all" && !out.includes(tf)) out.push(tf);
    }
  }
  return out.length > 0 ? out : ["1D"];
}

function matrixPayload(url: URL) {
  const requested = parseTfParams(url);
  const bySymbol = new Map<string, Hit[]>();
  for (const tf of requested) {
    for (const hit of HITS_BY_TF[tf] ?? []) {
      const group = bySymbol.get(hit.symbol) ?? [];
      group.push(hit);
      bySymbol.set(hit.symbol, group);
    }
  }
  return {
    universe: url.searchParams.get("universe") || "nifty500",
    timeframes: requested,
    data_through: DATA_THROUGH,
    rows: [...bySymbol.entries()].map(([symbol, hits]) => {
      const timeframes: Record<string, unknown> = {};
      for (const tf of requested) {
        const tfHits = hits.filter((h) => h.timeframe === tf);
        if (tfHits.length === 0) continue;
        timeframes[tf] = {
          direction: tfHits[0].direction,
          status: tfHits[0].status,
          count: tfHits.length,
          confidence: tfHits[0].confidence,
          patterns: tfHits.map((h) => h.pattern_name),
          best_id: tfHits[0].id,
        };
      }
      return {
        symbol,
        name: hits[0].name,
        ltp: hits[0].last_close,
        day_change_pct: hits[0].day_change_pct,
        timeframes,
        hits,
        best: hits[0],
        hit_count: hits.length,
      };
    }),
  };
}

function candlesFor(symbol: string) {
  const base = symbol === "INFY" ? 1820 : symbol === "TCS" ? 4120 : 112;
  return Array.from({ length: 40 }, (_, i) => {
    const c = base + Math.sin(i / 4) * base * 0.02;
    return {
      t: `2026-08-${String((i % 28) + 1).padStart(2, "0")}T00:00:00`,
      o: c - base * 0.005,
      h: c + base * 0.01,
      l: c - base * 0.01,
      c,
      v: 100000 + i * 1000,
    };
  });
}

interface MockState {
  matrixRequests: string[][];
  scanAttempts: number;
  /** Remaining `/results(+/stream)` requests to fail with 500 (error test). */
  resultsFailuresRemaining: number;
  /** When true every scan POST fails, so only a Retry refetch can recover. */
  scanAlwaysFails: boolean;
}

function resultsStreamBody(items: Hit[]): string {
  const summary = summaryFor(items);
  return [
    `event: meta\ndata: ${JSON.stringify({ total: items.length, summary, data_through: DATA_THROUGH })}\n\n`,
    ...items.map((hit) => `event: item\ndata: ${JSON.stringify(hit)}\n\n`),
    "event: done\ndata: {}\n\n",
  ].join("");
}

const failBody = { detail: "Patterns unavailable (mock)" };

async function setupPatternsPageMocks(page: Page, state: MockState): Promise<void> {
  // Broad first (lowest priority); specifics registered later win.
  await page.route(apiRoute("chart-patterns"), (route) => route.fulfill(json({})));
  await page.route(apiRoute("chart-patterns/timeframes"), (route) =>
    route.fulfill(json(mockTimeframes)),
  );
  await page.route(apiRoute("chart-patterns/universes"), (route) =>
    route.fulfill(json(mockUniverses)),
  );
  await page.route(apiRoute("chart-patterns/patterns"), (route) =>
    route.fulfill(json(mockPatterns)),
  );
  await page.route(apiRoute("chart-patterns/summary"), (route) => {
    const items = filteredHits(new URL(route.request().url()));
    return route.fulfill(json(summaryFor(items)));
  });
  await page.route(apiRoute("chart-patterns/matrix"), (route) => {
    const url = new URL(route.request().url());
    state.matrixRequests.push(parseTfParams(url));
    return route.fulfill(json(matrixPayload(url)));
  });
  await page.route(apiRoute("chart-patterns/market-status"), (route) =>
    route.fulfill(json({ open: false, holiday: false })),
  );
  // One handler for the plain fetch and its SSE sibling, branched by pathname.
  await page.route(apiRoute("chart-patterns/results"), async (route) => {
    if (state.resultsFailuresRemaining > 0) {
      state.resultsFailuresRemaining -= 1;
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify(failBody) });
      return;
    }
    const url = new URL(route.request().url());
    const items = filteredHits(url);
    if (url.pathname.endsWith("/stream")) {
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: resultsStreamBody(items),
      });
      return;
    }
    await route.fulfill(
      json({ items, total: items.length, summary: summaryFor(items), data_through: DATA_THROUGH }),
    );
  });
  await page.route(apiRoute("chart-patterns/scan"), async (route) => {
    if (route.request().method() !== "POST") {
      await route.fulfill(json(completedJob));
      return;
    }
    state.scanAttempts += 1;
    if (state.scanAlwaysFails) {
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "Scan unavailable (mock)" }) });
      return;
    }
    await route.fulfill(
      json({ job_id: completedJob.job_id, status: "running", queue_position: 0, queue_size: 1 }),
    );
  });
  await page.route(apiRoute("chart-patterns/jobs"), (route) => route.fulfill(json({ jobs: [] })));
  // Registered after `jobs/[^/]+` would shadow it: the concrete-id handler
  // below is registered first so the literal `stream` segment wins.
  await page.route(apiRoute("chart-patterns/jobs/[^/]+"), (route) =>
    route.fulfill(json(completedJob)),
  );
  await page.route(apiRoute("chart-patterns/jobs/stream"), (route) =>
    route.fulfill({ status: 200, contentType: "text/event-stream", body: "" }),
  );
  await page.route(apiRoute("chart-patterns/watch"), async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/setups")) {
      await route.fulfill(json({ setups: [] }));
    } else if (url.pathname.endsWith("/stream")) {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "" });
    } else {
      await route.fulfill(json({ items: [], total: 0 }));
    }
  });
  await page.route(apiRoute("chart-patterns/patterns/lookup"), (route) =>
    route.fulfill(json({ timeframe: "1D", session: DATA_THROUGH, source: "stored", items: [] })),
  );
  // Detail before chart would shadow it, so chart is registered last.
  await page.route(apiRoute("chart-patterns/symbol/[^/]+"), (route) => {
    const url = new URL(route.request().url());
    const symbol = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    const tf = url.searchParams.get("timeframe") || "1D";
    const hits = ALL_HITS.filter((h) => h.symbol === symbol);
    const detail = hits.find((h) => h.timeframe === tf) ?? hits[0] ?? ALL_HITS[0];
    return route.fulfill(
      json({
        symbol: detail.symbol,
        name: detail.name,
        last_close: detail.last_close,
        day_change_pct: detail.day_change_pct,
        history_bars: 250,
        timeframes: mockTimeframes.timeframes,
        counts: {
          confirmed: hits.filter((h) => h.status === "confirmed").length,
          forming: hits.filter((h) => h.status === "forming").length,
        },
        patterns: hits,
      }),
    );
  });
  await page.route(apiRoute("chart-patterns/symbol/[^/]+/chart"), (route) => {
    const url = new URL(route.request().url());
    const parts = url.pathname.split("/");
    const symbol = decodeURIComponent(parts[parts.indexOf("symbol") + 1]);
    const tf = url.searchParams.get("timeframe") || "1D";
    const hits = ALL_HITS.filter((h) => h.symbol === symbol && h.timeframe === tf);
    return route.fulfill(
      json({
        symbol,
        timeframe: tf,
        candles: candlesFor(symbol),
        overlays: hits.map((h) => ({ pattern_id: h.pattern_id, trendlines: h.trendlines })),
        hits,
        indicators: null,
        sr_zones: [],
      }),
    );
  });
  await page.route(apiRoute("chart-patterns/hit/[^/]+"), (route) => {
    const url = new URL(route.request().url());
    const id = Number(url.pathname.split("/").pop());
    return route.fulfill(json(ALL_HITS.find((h) => h.id === id) ?? ALL_HITS[0]));
  });
  await page.route(apiRoute("chart-patterns/index/[^/]+/members"), (route) =>
    route.fulfill(json({ index: "NIFTY", label: "NIFTY 50", count: 0, symbols: [] })),
  );
  await page.route(apiRoute("symbols/search"), (route) => {
    const url = new URL(route.request().url());
    const q = (url.searchParams.get("q") || "").toUpperCase();
    const seen = new Map<string, Hit>();
    for (const hit of ALL_HITS) if (!seen.has(hit.symbol)) seen.set(hit.symbol, hit);
    const results = [...seen.values()]
      .filter((h) => h.symbol.includes(q) || h.name.toUpperCase().includes(q))
      .map((h) => ({ symbol: h.symbol, name: h.name }));
    return route.fulfill(json({ results, query: q, total: results.length }));
  });
  // Dock reads: LevelBook (empty is the proven minimal payload) and the
  // implied-move underlying answered non-F&O so no chain fetch follows.
  await page.route(apiRoute("levels/bulk/week52"), (route) => route.fulfill(json({ rows: {} })));
  await page.route(apiRoute("levels/[^/]+"), (route) => {
    const url = new URL(route.request().url());
    const symbol = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    return route.fulfill(
      json({
        schema_version: 1,
        symbol,
        timeframe: url.searchParams.get("timeframe") || "1D",
        as_of: DATA_THROUGH,
        spot: null,
        sources: [],
        levels: [],
      }),
    );
  });
  await page.route(apiRoute("options/underlying/[^/]+"), (route) => {
    const url = new URL(route.request().url());
    const symbol = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    return route.fulfill(
      json({ ...mockOptionDockUnderlying, symbol, fno: false, expiries: [], default_expiry: null }),
    );
  });
}

/**
 * Toggle a timeframe in the TF menu (multi-select semantics: a concrete pick
 * adds/removes that TF; `all` is the matrix-only sentinel option).
 */
async function toggleTimeframeOption(page: Page, tfId: string): Promise<void> {
  const select = page.getByTestId("patterns-timeframe-select");
  await expect(select).toBeVisible();
  await select.click();
  const option = page.getByTestId(`patterns-timeframe-option-${tfId}`);
  await expect(option).toBeVisible();
  await option.click();
  await page.keyboard.press("Escape");
}

test.describe("Patterns page (hermetic page-level flows)", () => {
  const state: MockState = {
    matrixRequests: [],
    scanAttempts: 0,
    resultsFailuresRemaining: 0,
    scanAlwaysFails: false,
  };

  test.beforeEach(async ({ page }) => {
    state.matrixRequests = [];
    state.scanAttempts = 0;
    state.resultsFailuresRemaining = 0;
    state.scanAlwaysFails = false;
    // Catch-all first (lowest priority), then the shared mocks override it.
    // Anchored to the API origin (same shape as `apiRoute`): a bare
    // `**` /api glob also matches Vite source modules under `/src/api/…`
    // and fulfils them with `{}` instead of JS, black-screening the app.
    await page.route(
      new RegExp(String.raw`(?:localhost|127\.0\.0\.1):(?:5173|8765|5197)/api/`),
      (route) => route.fulfill(json({})),
    );
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await setupPatternsPageMocks(page, state);
    await page.setViewportSize({ width: 1600, height: 1000 });
  });

  test("1. default landing renders Matrix rows; List switch renders list rows and syncs URL @smoke", async ({ page }) => {
    await page.goto("/patterns");

    const matrix = page.getByTestId("patterns-symbol-matrix");
    await expect(matrix).toBeVisible();
    await expect(page.getByTestId("patterns-matrix-row-IRCON")).toBeVisible();
    await expect(page.getByTestId("patterns-matrix-row-TCS")).toBeVisible();
    await expect(page.getByTestId("patterns-matrix-row-INFY")).toBeVisible();
    await expect(page.locator('[data-testid^="patterns-matrix-row-"]')).toHaveCount(3);
    await expect(page.getByTestId("patterns-list")).toHaveCount(0);

    await page.getByRole("button", { name: "List", exact: true }).click();
    await expect(page.getByTestId("patterns-list")).toBeVisible();
    await expect(page.getByTestId("patterns-list-row-IRCON-falling_wedge-101")).toBeVisible();
    await expect(page.locator('[data-testid^="patterns-list-row-"]')).toHaveCount(3);
    await expect(page.getByTestId("patterns-symbol-matrix")).toHaveCount(0);
    await expect(page).toHaveURL(/view=list/);
  });

  test("2. Grid switch replaces the matrix with pattern cards and syncs URL", async ({ page }) => {
    await page.goto("/patterns");
    await expect(page.getByTestId("patterns-symbol-matrix")).toBeVisible();

    await page.getByRole("button", { name: "Grid" }).click();

    await expect(page.getByTestId("patterns-grid")).toBeVisible();
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(3);
    await expect(page.getByTestId("patterns-card-IRCON-falling_wedge")).toBeVisible();
    await expect(page.getByTestId("patterns-card-INFY-head_shoulders")).toBeVisible();
    await expect(page.getByTestId("patterns-symbol-matrix")).toHaveCount(0);
    await expect(page).toHaveURL(/view=grid/);
  });

  test("3. Matrix single-TF shows only the primary timeframe column for the requested TF", async ({ page }) => {
    await page.goto("/patterns");

    const matrix = page.getByTestId("patterns-symbol-matrix");
    await expect(matrix).toBeVisible();
    await expect(matrix.getByRole("columnheader", { name: "1D" })).toBeVisible();
    await expect(matrix.getByRole("columnheader", { name: "5m" })).toHaveCount(0);
    await expect(page.locator('[data-testid^="patterns-matrix-row-"]')).toHaveCount(3);
    await expect
      .poll(() => state.matrixRequests.some((tfs) => tfs.length === 1 && tfs[0] === "1D"))
      .toBe(true);
  });

  test("4. Matrix All timeframes via the TF dropdown renders one TF-columns matrix @smoke", async ({ page }) => {
    await page.goto("/patterns");
    await expect(page.getByTestId("patterns-symbol-matrix")).toBeVisible();

    await toggleTimeframeOption(page, "all");

    await expect(page).toHaveURL(/tf=all/);
    await expect(page.getByTestId("patterns-timeframe-select")).toContainText("All timeframes");
    await expect(page.getByTestId("patterns-matrix-all")).toBeVisible();

    // Only 1D+5m carry hits in the mocks: zero-hit TF columns are hidden by
    // default behind the toggle (9 hidden), visible order stays reverse
    // registry (higher first: 1D before 5m); no stacked sections. Fetches
    // below stay in registry order (data layer unchanged).
    await expect(page.getByTestId("patterns-tfcol-1D")).toBeVisible();
    await expect(page.getByTestId("patterns-tfcol-5m")).toBeVisible();
    await expect(page.getByTestId("patterns-tfcolumns-toggle-empty")).toContainText("Show empty TFs (9)");
    for (const tf of TF_IDS.filter((tf) => tf !== "1D" && tf !== "5m")) {
      await expect(page.getByTestId(`patterns-tfcol-${tf}`), tf).toHaveCount(0);
    }
    await expect
      .poll(() =>
        page.locator('th[data-testid^="patterns-tfcol-"]').evaluateAll((els) =>
          els.map((el) => el.getAttribute("data-testid")),
        ),
      )
      .toEqual(["patterns-tfcol-1D", "patterns-tfcol-5m"]);
    await expect(page.locator('[data-testid^="patterns-matrix-all-section-"]')).toHaveCount(0);

    // Union rows: IRCON/TCS appear on 1D+5m, INFY only on 1D.
    await expect(page.locator('[data-testid^="patterns-tfcol-row-"]')).toHaveCount(3);
    await expect(page.getByTestId("patterns-tfcell-IRCON-5m")).toContainText("Ascending Triangle");
    await expect(page.getByTestId("patterns-tfcell-IRCON-1D")).toContainText("Falling Wedge");
    await expect(page.getByTestId("patterns-tfcell-TCS-5m")).toContainText("Double Bottom");
    // A visible timeframe with no hits for the symbol shows the empty dash.
    await expect(page.getByTestId("patterns-tfcell-INFY-5m")).toContainText("·");

    // Toggle reveals all 11 columns in reverse registry order (1M first).
    await page.getByTestId("patterns-tfcolumns-toggle-empty").click();
    await expect(page.getByTestId("patterns-tfcolumns-toggle-empty")).toContainText("Hide empty TFs");
    for (const tf of TF_IDS) {
      await expect(page.getByTestId(`patterns-tfcol-${tf}`), tf).toBeVisible();
    }
    await expect
      .poll(() =>
        page.locator('th[data-testid^="patterns-tfcol-"]').evaluateAll((els) =>
          els.map((el) => el.getAttribute("data-testid")),
        ),
      )
      .toEqual([...TF_IDS].reverse().map((tf) => `patterns-tfcol-${tf}`));
    await expect(page.locator('[data-testid^="patterns-tfcol-"]:not([data-testid^="patterns-tfcol-row-"]):not([data-testid^="patterns-tfcell-"])')).toHaveCount(TF_IDS.length);
    // Hidden-TF cell now renders its empty dash, not a chip.
    await expect(page.getByTestId("patterns-tfcell-IRCON-15m")).toContainText("·");

    // All mode fetches each registry TF separately (single-TF requests).
    await expect
      .poll(() => {
        const singles = state.matrixRequests.filter((tfs) => tfs.length === 1).map((tfs) => tfs[0]);
        return TF_IDS.every((tf) => singles.includes(tf));
      })
      .toBe(true);
    await expect(page.getByTestId("patterns-matrix-error")).toHaveCount(0);
  });

  test("4b. List → All stays in List: TF-columns in place, List toggle pressed, URL view=list; concrete pick returns List rows", async ({ page }) => {
    await page.goto("/patterns?view=list");
    await expect(page.getByTestId("patterns-list-row-IRCON-falling_wedge-101")).toBeVisible();
    await expect(page.getByRole("button", { name: "List", exact: true })).toHaveAttribute("aria-pressed", "true");

    await toggleTimeframeOption(page, "all");

    // All renders in place: the view signal and its URL param are untouched.
    await expect(page).toHaveURL(/tf=all/);
    await expect(page).toHaveURL(/view=list/);
    await expect(page.getByRole("button", { name: "List", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "Matrix", exact: true })).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("patterns-timeframe-select")).toContainText("All timeframes");
    await expect(page.getByTestId("patterns-matrix-all")).toBeVisible();
    await expect(page.getByTestId("patterns-tfcol-1D")).toBeVisible();
    await expect(page.getByTestId("patterns-tfcol-5m")).toBeVisible();
    await expect(page.getByTestId("patterns-tfcell-IRCON-5m")).toContainText("Ascending Triangle");
    await expect(page.locator('[data-testid^="patterns-list-row-"]')).toHaveCount(0);

    // A concrete pick exits All and returns to the List surface.
    await toggleTimeframeOption(page, "1D");

    await expect(page).not.toHaveURL(/tf=all/);
    await expect(page).toHaveURL(/view=list/);
    await expect(page.getByRole("button", { name: "List", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("patterns-tfcol-1D")).toHaveCount(0);
    await expect(page.getByTestId("patterns-list-row-IRCON-falling_wedge-101")).toBeVisible();
    await expect(page.locator('[data-testid^="patterns-list-row-"]')).toHaveCount(3);
  });

  test("5. TF dropdown switch updates rows and URL (add 5m, then remove the 1D primary)", async ({ page }) => {
    await page.goto("/patterns?view=list");
    const listRow1d = page.getByTestId("patterns-list-row-IRCON-falling_wedge-101");
    await expect(listRow1d).toBeVisible();
    await expect(page.getByTestId("patterns-list-row-IRCON-ascending_triangle-201")).toHaveCount(0);

    // Add 5m: multi-select keeps 1D as primary, URL gains both TFs, and the
    // summary leads with the primary ("1D, 5m") even though the URL lists
    // registry order — List/Grid scan the 1D primary.
    await toggleTimeframeOption(page, "5m");
    await expect(page).toHaveURL(/tf=5m%2C1D|tf=5m,1D/);
    await expect(page.getByTestId("patterns-timeframe-select")).toContainText(/1D,\s*5m/);
    await expect(listRow1d).toBeVisible();

    // Remove 1D: the primary switches to 5m, rows reload for 5m, URL is tf=5m.
    await toggleTimeframeOption(page, "1D");
    await expect(page).toHaveURL(/tf=5m(?:&|$)/);
    await expect(page.getByTestId("patterns-list-row-IRCON-ascending_triangle-201")).toBeVisible();
    await expect(page.getByTestId("patterns-list-row-TCS-double_bottom-202")).toBeVisible();
    await expect(listRow1d).toHaveCount(0);
    await expect(page.locator('[data-testid^="patterns-list-row-"]')).toHaveCount(2);
    await expect(page.getByTestId("patterns-timeframe-select")).toContainText("5m");
    await expect(page.getByTestId("patterns-timeframe-select")).not.toContainText("1D");
  });

  test("6. results search filters rows by symbol and syncs q into the URL", async ({ page }) => {
    await page.goto("/patterns?view=list");
    await expect(page.locator('[data-testid^="patterns-list-row-"]')).toHaveCount(3);

    await page.getByTestId("patterns-results-search").fill("infy");

    await expect(page.locator('[data-testid^="patterns-list-row-"]')).toHaveCount(1);
    await expect(page.getByTestId("patterns-list-row-INFY-head_shoulders-103")).toBeVisible();
    await expect(page).toHaveURL(/q=infy/);
  });

  test("7. a search with no matches shows the empty state", async ({ page }) => {
    await page.goto("/patterns?view=list");
    await expect(page.getByTestId("patterns-list-row-IRCON-falling_wedge-101")).toBeVisible();

    await page.getByTestId("patterns-results-search").fill("zzzznope");

    await expect(page.getByTestId("patterns-empty")).toBeVisible();
    // Search-aware headline: the cause and the active-filter count, not the
    // old generic copy (patternFormat.ts owns it; its unit test pins the
    // singular/plural forms).
    await expect(page.getByTestId("patterns-empty")).toContainText("No matches for 1 filter");
    // Search-caused empty: the query, not a missing scan, is the cause — a
    // re-scan cannot widen a search, so Clear search is the primary action
    // and no Scan CTA is offered (the no-filter empty keeps the Scan CTA;
    // pinned in PatternsPage.emptyChips.test.tsx).
    await expect(page.getByTestId("patterns-empty-detail")).toContainText(
      'No patterns match "zzzznope" in the current results.',
    );
    await expect(page.getByTestId("patterns-empty-clear-search")).toBeVisible();
    await expect(page.getByTestId("patterns-empty-scan")).toHaveCount(0);
    await expect(page.locator('[data-testid^="patterns-list-row-"]')).toHaveCount(0);

    // Clearing the search restores the rows without any scan.
    await page.getByTestId("patterns-empty-clear-search").click();
    await expect(page.getByTestId("patterns-list-row-IRCON-falling_wedge-101")).toBeVisible();
    await expect(page).not.toHaveURL(/q=zzzznope/);
  });

  test("8. results failure shows the error state and Retry recovers rows", async ({ page }) => {
    // Fail the first load cycle only (stream + plain fallback = 2 requests).
    // A failed load owns the error surface: maybeAutoScan must not auto-scan
    // over it (a scan start patches `error: null` and would erase the error
    // + Retry before they can be seen — pinned in chartPatterns.test.ts,
    // "a failed results load does not auto-scan over the error surface").
    // Recovery is the Retry button's refetch (results + summary) succeeding.
    // scanAlwaysFails stays as a tripwire: any scan POST that did fire over
    // the error surface would be counted below and fail the test.
    state.resultsFailuresRemaining = 2;
    state.scanAlwaysFails = true;
    await page.goto("/patterns?view=list");

    await expect(page.getByTestId("patterns-error-state")).toBeVisible();
    await expect(page.getByTestId("patterns-error")).toBeVisible();
    await expect(page.getByTestId("patterns-error-retry")).toBeVisible();
    await expect(page.locator('[data-testid^="patterns-list-row-"]')).toHaveCount(0);

    // No auto-scan fired over the error surface. The error state being
    // painted means the failed load — and the maybeAutoScan check trailing
    // it — already settled, so the count is stable here.
    expect(state.scanAttempts).toBe(0);

    await page.getByTestId("patterns-error-retry").click();

    await expect(page.getByTestId("patterns-list-row-IRCON-falling_wedge-101")).toBeVisible();
    await expect(page.locator('[data-testid^="patterns-list-row-"]')).toHaveCount(3);
    await expect(page.getByTestId("patterns-error-state")).toHaveCount(0);
  });

  test("9. clicking a card opens the chart dock and the dock close button dismisses it", async ({ page }) => {
    await page.goto("/patterns?view=grid");
    const card = page.getByTestId("patterns-card-IRCON-falling_wedge");
    await expect(card).toBeVisible();

    await card.click();

    const dock = page.getByTestId("patterns-chart-dock");
    await expect(dock).toBeVisible();
    await expect(dock).toContainText("IRCON");
    await expect(page.getByTestId("patterns-chart-close")).toBeVisible();

    await page.getByTestId("patterns-chart-close").click();

    await expect(dock).toHaveCount(0);
    await expect(page.getByTestId("patterns-grid")).toBeVisible();
    await expect(card).toBeVisible();
  });

  test("10. URL deep links restore tf and view (grid+5m, then tf=all matrix)", async ({ page }) => {
    await page.goto("/patterns?view=grid&tf=5m");

    await expect(page.getByTestId("patterns-grid")).toBeVisible();
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(2);
    await expect(page.getByTestId("patterns-card-IRCON-ascending_triangle")).toBeVisible();
    await expect(page.getByTestId("patterns-card-TCS-double_bottom")).toBeVisible();
    await expect(page.getByTestId("patterns-timeframe-select")).toContainText("5m");
    await expect(page).toHaveURL(/view=grid/);
    await expect(page).toHaveURL(/tf=5m(?:&|$)/);

    await page.goto("/patterns?tf=all");

    await expect(page).toHaveURL(/tf=all/);
    await expect(page.getByTestId("patterns-timeframe-select")).toContainText("All timeframes");
    await expect(page.getByTestId("patterns-tfcol-1D")).toBeVisible();
    await expect(page.getByTestId("patterns-tfcol-5m")).toContainText("5m");
    await expect(page.getByTestId("patterns-tfcell-IRCON-5m")).toContainText("Ascending Triangle");
    // Visible-set default (only 1D+5m populated); reveal shows all 11.
    await expect(page.getByTestId("patterns-tfcolumns-toggle-empty")).toContainText("Show empty TFs (9)");
    await expect(page.locator('th[data-testid^="patterns-tfcol-"]')).toHaveCount(2);
    await page.getByTestId("patterns-tfcolumns-toggle-empty").click();
    await expect(page.locator('[data-testid^="patterns-tfcol-"]:not([data-testid^="patterns-tfcol-row-"]):not([data-testid^="patterns-tfcell-"])')).toHaveCount(TF_IDS.length);
    await expect(page.locator('[data-testid^="patterns-matrix-all-section-"]')).toHaveCount(0);
  });
});

/**
 * Probe-r2 conversions (audit b7 + e2e gaps): scenarios first exercised by the
 * transient `patterns-r2-probe.spec.ts`, now as asserting tests. The probe's
 * error/hang/empty/USA/intraday scenarios stay out — those surfaces are owned
 * by tests 7-8 above and patterns.spec.ts / patterns-freshness.spec.ts.
 */
async function selectAllTimeframesNoEscape(page: Page): Promise<void> {
  const select = page.getByTestId("patterns-timeframe-select");
  await expect(select).toBeVisible();
  await select.click();
  const option = page.getByTestId("patterns-timeframe-option-all");
  await expect(option).toBeVisible();
  await option.click();
  // Deliberately no Escape: entering All must close the menu by itself
  // (`toggleAll` sets menuOpen false) instead of the test masking a leak.
}

test.describe("Patterns page TF-columns probe gaps", () => {
  const state: MockState = {
    matrixRequests: [],
    scanAttempts: 0,
    resultsFailuresRemaining: 0,
    scanAlwaysFails: false,
  };

  test.beforeEach(async ({ page }) => {
    state.matrixRequests = [];
    state.scanAttempts = 0;
    state.resultsFailuresRemaining = 0;
    state.scanAlwaysFails = false;
    await page.route(
      new RegExp(String.raw`(?:localhost|127\.0\.0\.1):(?:5173|8765|5197)/api/`),
      (route) => route.fulfill(json({})),
    );
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await setupPatternsPageMocks(page, state);
    await page.setViewportSize({ width: 1600, height: 1000 });
  });

  test("11. Grid -> All stays in Grid: TF-columns in place, Grid toggle pressed, URL view=grid&tf=all", async ({ page }) => {
    await page.goto("/patterns?view=grid");
    await expect(page.getByTestId("patterns-card-IRCON-falling_wedge")).toBeVisible();
    await expect(page.getByRole("button", { name: "Grid", exact: true })).toHaveAttribute("aria-pressed", "true");

    await toggleTimeframeOption(page, "all");

    await expect(page.getByTestId("patterns-tfcolumns-scroll")).toBeVisible();
    await expect(page.getByTestId("patterns-tfcol-1D")).toBeVisible();
    await expect(page.getByTestId("patterns-tfcol-5m")).toBeVisible();
    await expect(page.getByTestId("patterns-tfcell-IRCON-5m")).toContainText("Ascending Triangle");
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Grid", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page).toHaveURL(/view=grid/);
    await expect(page).toHaveURL(/tf=all/);
  });

  test("12. Deep link view=list&tf=all,5m renders TF-columns; concrete 5m pick exits to List rows with 5m primary", async ({ page }) => {
    await page.goto("/patterns?view=list&tf=all,5m");

    await expect(page.getByTestId("patterns-matrix-all")).toBeVisible();
    await expect(page.getByTestId("patterns-tfcolumns-scroll")).toBeVisible();
    await expect(page.getByTestId("patterns-tfcol-5m")).toBeVisible();
    await expect(page.getByTestId("patterns-timeframe-select")).toContainText("All timeframes");
    await expect(page.getByRole("button", { name: "List", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page).toHaveURL(/view=list/);
    await expect(page).toHaveURL(/tf=all/);
    await expect(page.locator('[data-testid^="patterns-list-row-"]')).toHaveCount(0);

    await toggleTimeframeOption(page, "5m");

    await expect(page).not.toHaveURL(/tf=all/);
    await expect(page).toHaveURL(/tf=5m(?:&|$)/);
    await expect(page).toHaveURL(/view=list/);
    await expect(page.getByTestId("patterns-timeframe-select")).not.toContainText("All timeframes");
    await expect(page.getByTestId("patterns-tfcol-5m")).toHaveCount(0);
    await expect(page.getByTestId("patterns-list-row-IRCON-ascending_triangle-201")).toBeVisible();
    await expect(page.getByTestId("patterns-list-row-TCS-double_bottom-202")).toBeVisible();
    await expect(page.locator('[data-testid^="patterns-list-row-"]')).toHaveCount(2);
  });

  test("13. All pick closes the TF menu without Escape and leaves the TF-columns unobscured", async ({ page }) => {
    await page.goto("/patterns?view=list");
    await expect(page.getByTestId("patterns-list-row-IRCON-falling_wedge-101")).toBeVisible();

    await selectAllTimeframesNoEscape(page);

    await expect(page.getByTestId("patterns-tfcolumns-scroll")).toBeVisible();
    await expect(page.getByTestId("patterns-tfcol-1D")).toBeVisible();
    await expect(page.getByTestId("patterns-timeframe-dropdown")).toHaveCount(0);
    const chip = page.getByTestId("patterns-tfcell-IRCON-5m").getByRole("button").first();
    await expect(chip).toBeVisible();
    // Topmost-hit proof: the cell centre must resolve to the cell itself,
    // not to a leaked dropdown element covering it.
    await expect.poll(() =>
      page.evaluate(() => {
        const cell = document.querySelector('[data-testid="patterns-tfcell-IRCON-5m"]');
        if (!cell) return false;
        const rect = cell.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return hit === cell || cell.contains(hit);
      }),
    ).toBe(true);
  });

  test("14. Chip click on a secondary TF (List+All) opens the dock on that TF with a position label", async ({ page }) => {
    await page.goto("/patterns?view=list");
    await expect(page.getByTestId("patterns-list-row-IRCON-falling_wedge-101")).toBeVisible();

    await toggleTimeframeOption(page, "all");
    await expect(page.getByTestId("patterns-tfcell-IRCON-5m")).toContainText("Ascending Triangle");

    await page.getByTestId("patterns-tfcell-IRCON-5m").getByRole("button").first().click();

    const dock = page.getByTestId("patterns-chart-dock");
    await expect(dock).toBeVisible();
    await expect(dock).toContainText("IRCON");
    await expect(dock).toContainText("Ascending Triangle");
    // The dock identity line carries the clicked hit's own timeframe, not the
    // List primary (1D).
    await expect(dock.getByTestId("patterns-panel-age")).toHaveText(/^5m ·/);
    await expect(dock.getByTestId("patterns-chart-position")).toBeVisible();
    await expect(dock.getByTestId("patterns-chart-position")).toContainText(/\d+\s*\/\s*\d+/);
  });

  test("15. Hide-empty re-hide: show reveals 11 columns, hide restores the visible set; divider and header counts track each phase", async ({ page }) => {
    await page.goto("/patterns?view=list&tf=all");

    const headerCell = (tf: string) => page.getByTestId(`patterns-tfcol-${tf}`);
    const headers = page.locator('th[data-testid^="patterns-tfcol-"]');
    await expect(page.getByTestId("patterns-tfcolumns-toggle-empty")).toContainText("Show empty TFs (9)");
    await expect(headers).toHaveCount(2);
    await expect(headerCell("1D")).toHaveText("1D · 3");
    await expect(headerCell("5m")).toHaveText("5m · 2");
    await expect
      .poll(() =>
        headers.evaluateAll((els) =>
          els.filter((el) => /· \d+$/.test(el.textContent?.trim() ?? "")).length,
        ),
      )
      .toBe(2);
    // Visible sequence is [1D, 5m]: the divider sits on the first intraday
    // column (5m), never on the daily 1D.
    await expect(headerCell("5m")).toHaveAttribute("data-tf-group-start", "true");
    await expect
      .poll(() => headerCell("1D").evaluate((el) => el.getAttribute("data-tf-group-start")))
      .toBeNull();

    // Show empty: all 11 registry columns appear, every header carries its
    // `label · count` text, and the divider moves to 4h (first intraday in
    // the reversed full sequence 1M, 1W, 1D-daily, 4h, ...).
    await page.getByTestId("patterns-tfcolumns-toggle-empty").click();
    await expect(page.getByTestId("patterns-tfcolumns-toggle-empty")).toContainText("Hide empty TFs");
    await expect(headers).toHaveCount(TF_IDS.length);
    await expect
      .poll(() =>
        headers.evaluateAll((els) =>
          els.filter((el) => /· \d+$/.test(el.textContent?.trim() ?? "")).length,
        ),
      )
      .toBe(TF_IDS.length);
    await expect(headerCell("1D")).toHaveText("1D · 3");
    await expect(headerCell("4h")).toHaveAttribute("data-tf-group-start", "true");

    // Re-hide: back to the populated visible set and the 5m divider.
    await page.getByTestId("patterns-tfcolumns-toggle-empty").click();
    await expect(page.getByTestId("patterns-tfcolumns-toggle-empty")).toContainText("Show empty TFs (9)");
    await expect(headers).toHaveCount(2);
    await expect(headerCell("5m")).toHaveAttribute("data-tf-group-start", "true");
    await expect(headerCell("4h")).toHaveCount(0);
  });

  test("16. Append window: >80 union rows mount 80, Show more rows reveals the rest", async ({ page }) => {
    // Registered after setupPatternsPageMocks, so these handlers win for this
    // test only: the same 95 symbols on every TF (results feed joined by
    // symbol, so the union is exactly 95).
    const symbols = Array.from({ length: 95 }, (_, i) => `BIG${String(i + 1).padStart(3, "0")}`);
    const hitsFor = (tf: string, baseId: number): Hit[] =>
      symbols.map((symbol, i) =>
        makeHit({
          id: baseId + i,
          symbol,
          timeframe: tf,
          pattern_id: "falling_wedge",
          pattern_name: "Falling Wedge",
          family: "reversal",
          direction: "bullish",
        }),
      );
    await page.route(apiRoute("chart-patterns/results"), async (route) => {
      const url = new URL(route.request().url());
      const items = hitsFor(url.searchParams.get("timeframe") || "1D", 9000);
      if (url.pathname.endsWith("/stream")) {
        await route.fulfill({ status: 200, contentType: "text/event-stream", body: resultsStreamBody(items) });
        return;
      }
      await route.fulfill(json({ items, total: items.length, summary: summaryFor(items), data_through: DATA_THROUGH }));
    });
    await page.route(apiRoute("chart-patterns/summary"), (route) => {
      const url = new URL(route.request().url());
      return route.fulfill(json(summaryFor(hitsFor(url.searchParams.get("timeframe") || "1D", 9000))));
    });
    await page.route(apiRoute("chart-patterns/matrix"), (route) => {
      const url = new URL(route.request().url());
      const requested = parseTfParams(url);
      const rows = requested.flatMap((tf) =>
        hitsFor(tf, 9000).map((hit) => ({
          symbol: hit.symbol,
          name: hit.name,
          ltp: hit.last_close,
          day_change_pct: hit.day_change_pct,
          timeframes: {
            [tf]: {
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
      );
      return route.fulfill(json({ universe: "nifty500", timeframes: requested, data_through: DATA_THROUGH, rows }));
    });

    await page.goto("/patterns?view=list&tf=all");

    const unionRows = page.locator('[data-testid^="patterns-tfcol-row-"]');
    await expect(unionRows).toHaveCount(80);
    await expect(page.getByTestId("patterns-tfcol-show-more")).toContainText("Show more rows (15 more)");

    await page.getByTestId("patterns-tfcol-show-more").click();

    await expect(unionRows).toHaveCount(symbols.length);
    await expect(page.getByTestId("patterns-tfcol-show-more")).toHaveCount(0);
  });

  test("17. Copy CSV from List+All exports every section with Timeframe first", async ({ page }) => {
    // exportHits checks matrixAllActive() before the view gate, so List+All
    // flattens every TF-columns section (matrix columns) instead of exporting
    // only the primary-TF list feed.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/patterns?view=list&tf=all");
    await expect(page.getByTestId("patterns-tfcell-IRCON-5m")).toContainText("Ascending Triangle");
    await expect(page.getByTestId("patterns-tfcell-TCS-5m")).toContainText("Double Bottom");

    await page.getByTestId("patterns-overflow").click();
    await expect(page.getByTestId("patterns-copy-csv")).toBeVisible();
    await page.getByTestId("patterns-copy-csv").click();

    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 10000 })
      .toContain("Ascending Triangle");
    const csv = await page.evaluate(() => navigator.clipboard.readText());
    const lines = csv.split("\n").filter(Boolean);
    expect(lines[0].split(",")[0]).toBe("Timeframe");
    expect(lines).toHaveLength(6);
    expect(csv).toContain("Double Bottom");
    expect(csv).toContain("Falling Wedge");
    await expect(page.getByTestId("patterns-copy-toast")).toContainText("Copied 5 rows");
  });
});

/**
 * Audit C9/C12/C14: the scan-again full loop over the jobs/stream SSE, the
 * lazy PatternFullscreenView chunk, and null bars_ago freshness rendering.
 * Contracts pinned to the shipped code: ScanCacheChip testids
 * `patterns-scan-fresh` ("Fresh") / `patterns-scan-reused` ("Cached · …")
 * (ScanProgress.tsx, shown only for a completed, non-scanning job), and
 * PatternFreshnessDot's `data-freshness` bucket plus its sr-only sentence
 * (patternFormat.ts: null bars_ago → "unknown" / "formation time unknown"
 * and the "—" age label).
 */
test.describe("Audit C9 C12 C14 patterns scan loop lazy dock null freshness", () => {
  const state: MockState = {
    matrixRequests: [],
    scanAttempts: 0,
    resultsFailuresRemaining: 0,
    scanAlwaysFails: false,
  };

  test.beforeEach(async ({ page }) => {
    state.matrixRequests = [];
    state.scanAttempts = 0;
    state.resultsFailuresRemaining = 0;
    state.scanAlwaysFails = false;
    await page.route(
      new RegExp(String.raw`(?:localhost|127\.0\.0\.1):(?:5173|8765|5197)/api/`),
      (route) => route.fulfill(json({})),
    );
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await setupPatternsPageMocks(page, state);
    await page.setViewportSize({ width: 1600, height: 1000 });
  });

  test("C9. Scan again full loop: fresh completion refetches results and shows Fresh; reused completion shows Cached without a duplicate reload", async ({ page }) => {
    let resultsRequests = 0;
    let scanPosts = 0;
    let streamCalls = 0;
    // Both the plain `/results` fetch and its `/results/stream` sibling
    // count as a results reload.
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.includes("/chart-patterns/results")) {
        resultsRequests += 1;
      }
    });
    // Registered after the harness handlers, so these win for this test.
    await page.route(apiRoute("chart-patterns/scan"), async (route) => {
      if (route.request().method() !== "POST") {
        await route.fulfill(json(completedJob));
        return;
      }
      scanPosts += 1;
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({
          job_id: `cpj_audit${scanPosts}`,
          status: "running",
          queue_position: 0,
          queue_size: 1,
        }),
      });
    });
    await page.route(apiRoute("chart-patterns/jobs/stream"), async (route) => {
      streamCalls += 1;
      const jobId = new URL(route.request().url()).searchParams.get("job_id") ?? "";
      // First streamed job completes fresh (no `reused` marker); the second
      // reuses the first job's results (`reused: true`, 720s old).
      const frame =
        streamCalls === 1
          ? { job_id: jobId, status: "completed", queue_position: null, done: 500, total: 500 }
          : {
              job_id: jobId,
              status: "completed",
              queue_position: null,
              done: 500,
              total: 500,
              reused: true,
              reused_from: "cpj_audit1",
              reused_age_sec: 720,
              reused_finished_at: null,
            };
      const body = [
        `event: connected\ndata: ${JSON.stringify({ job_id: jobId, status: "running" })}\n\n`,
        `event: status\ndata: ${JSON.stringify(frame)}\n\n`,
      ].join("");
      await route.fulfill({ status: 200, contentType: "text/event-stream", body });
    });

    await page.goto("/patterns?view=list");
    await expect(page.getByTestId("patterns-list-row-IRCON-falling_wedge-101")).toBeVisible();
    // No completed job is known yet (the jobs list mock is empty), so the
    // cache chip is not rendered before the first scan.
    await expect(page.getByTestId("patterns-scan-status")).toHaveCount(0);
    const initialResults = resultsRequests;

    await page.getByTestId("patterns-scan-again").click();
    await expect.poll(() => scanPosts).toBe(1);
    await expect(page.getByTestId("patterns-scan-fresh")).toHaveText("Fresh");
    await expect.poll(() => resultsRequests).toBeGreaterThan(initialResults);
    const afterFreshResults = resultsRequests;

    await page.getByTestId("patterns-scan-again").click();
    await expect.poll(() => scanPosts).toBe(2);
    await expect(page.getByTestId("patterns-scan-reused")).toHaveText("Cached · 12 min ago");
    await expect(page.getByTestId("patterns-scan-fresh")).toHaveCount(0);
    // The Cached chip only mounts once the reused terminal job is patched,
    // which is after the reload decision, so the count must be stable here.
    await expect.poll(() => resultsRequests).toBe(afterFreshResults);
    expect(streamCalls).toBe(2);
  });

  test("C14. Lazy dock chunk: PatternFullscreenView is not requested before the first chip click and is requested on click", async ({ page }) => {
    const requestedUrls: string[] = [];
    page.on("request", (request) => requestedUrls.push(request.url()));

    await page.goto("/patterns?view=list&tf=all");
    await expect(page.getByTestId("patterns-tfcell-IRCON-5m")).toContainText("Ascending Triangle");
    await expect(page.getByTestId("patterns-chart-dock")).toHaveCount(0);
    // In the dev server the lazy module is served under its source path, so
    // the request URL carries the component name (the built chunk name does
    // too). Neither dock surface mounts it before a hit is opened.
    expect(requestedUrls.filter((url) => url.includes("PatternFullscreenView"))).toHaveLength(0);

    await page.getByTestId("patterns-tfcell-IRCON-5m").getByRole("button").first().click();

    await expect(page.getByTestId("patterns-chart-dock")).toBeVisible();
    await expect(page.getByTestId("patterns-chart-dock")).toContainText("IRCON");
    await expect.poll(() => requestedUrls.some((url) => url.includes("PatternFullscreenView"))).toBe(true);
  });

  test("C12. Null bars_ago: List row shows unknown freshness, em-dash age and formation-time-unknown sr text", async ({ page }) => {
    const nullAgeHit = {
      ...makeHit({
        id: 101, symbol: "IRCON", name: "IRCON International Ltd.", timeframe: "1D",
        pattern_id: "falling_wedge", pattern_name: "Falling Wedge", family: "reversal",
        direction: "bullish", confidence: 55,
      }),
      bars_ago: null as unknown as number,
    };
    // Same override-after-harness shape as test 16: both the plain fetch
    // and its SSE sibling serve the single null-bars_ago hit.
    await page.route(apiRoute("chart-patterns/results"), async (route) => {
      const items = [nullAgeHit];
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/stream")) {
        await route.fulfill({ status: 200, contentType: "text/event-stream", body: resultsStreamBody(items) });
        return;
      }
      await route.fulfill(json({ items, total: items.length, summary: summaryFor(items), data_through: DATA_THROUGH }));
    });

    await page.goto("/patterns?view=list");

    const row = page.getByTestId("patterns-list-row-IRCON-falling_wedge-101");
    await expect(row).toBeVisible();
    const dot = page.getByTestId("patterns-list-freshness-IRCON");
    await expect(dot).toHaveAttribute("data-freshness", "unknown");
    await expect(dot).toContainText("formation time unknown");
    await expect(dot.locator(".sr-only")).toHaveText("formation time unknown");
    // The Age cell is the em-dash label with the unavailable tooltip.
    await expect(row.locator('[title="Pattern age unavailable"]')).toHaveText("—");
  });
});

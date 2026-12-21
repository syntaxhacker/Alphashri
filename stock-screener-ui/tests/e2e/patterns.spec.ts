import { test, expect, type Locator, type Page } from "@playwright/test";
import { setupApiMocks, loginAsTestUser, testUser } from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";

/**
 * E2E spec for the Chart Patterns page (`/patterns`).
 *
 * The feature talks to a real backend (`/api/chart-patterns/*`), so this spec
 * mocks those responses with realistic DTOs matching CONTRACT.md §5. Auth uses
 * the shared `setupApiMocks` + `loginAsTestUser` helpers.
 *
 * No `waitForTimeout` — web-first assertions only.
 */


const mockTimeframes = {
  timeframes: [
    { id: "1m", label: "1m", minutes: 1, native: "minutes/1", source_tf: null, max_lookback_days: 30, min_bars: 60 },
    { id: "5m", label: "5m", minutes: 5, native: "minutes/5", source_tf: null, max_lookback_days: 90, min_bars: 60 },
    { id: "15m", label: "15m", minutes: 15, native: "minutes/15", source_tf: null, max_lookback_days: 90, min_bars: 60 },
    { id: "1h", label: "1h", minutes: 60, native: "hours/1", source_tf: null, max_lookback_days: 365, min_bars: 60 },
    { id: "1D", label: "1D", minutes: 1440, native: "days/1", source_tf: null, max_lookback_days: 730, min_bars: 60 },
  ],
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
    { pattern_id: "falling_wedge", name: "Falling Wedge", family: "reversal", direction: "bullish", description: "Converging down trendlines, bullish resolution." },
    { pattern_id: "rising_wedge", name: "Rising Wedge", family: "reversal", direction: "bearish", description: "Converging up trendlines, bearish resolution." },
    { pattern_id: "head_shoulders", name: "Head & Shoulders", family: "reversal", direction: "bearish", description: "Three peaks, lower highs." },
    { pattern_id: "inverse_head_shoulders", name: "Inverse H&S", family: "reversal", direction: "bullish", description: "Three troughs, higher lows." },
    { pattern_id: "double_bottom", name: "Double Bottom", family: "reversal", direction: "bullish", description: "W shape." },
    { pattern_id: "triple_bottom", name: "Triple Bottom", family: "reversal", direction: "bullish", description: "Three equal lows." },
    { pattern_id: "rounding_bottom", name: "Rounding Bottom", family: "reversal", direction: "bullish", description: "Saucer base." },
    { pattern_id: "diamond_bottom", name: "Diamond Bottom", family: "reversal", direction: "bullish", description: "Diamond reversal." },
    { pattern_id: "ascending_channel", name: "Ascending Channel", family: "continuation", direction: "bullish", description: "Parallel rising channel." },
    { pattern_id: "descending_channel", name: "Descending Channel", family: "continuation", direction: "bearish", description: "Parallel falling channel." },
    { pattern_id: "bull_flag", name: "Bull Flag", family: "continuation", direction: "bullish", description: "Pole + consolidation." },
    { pattern_id: "bear_flag", name: "Bear Flag", family: "continuation", direction: "bearish", description: "Inverse pole + consolidation." },
    { pattern_id: "pennant", name: "Pennant", family: "continuation", direction: "bullish", description: "Small symmetrical flag." },
    { pattern_id: "rectangle", name: "Rectangle (unresolved range)", family: "continuation", direction: "neutral", description: "Horizontal range." },
    { pattern_id: "ascending_triangle", name: "Ascending Triangle", family: "continuation", direction: "bullish", description: "Flat top, rising lows." },
    { pattern_id: "descending_triangle", name: "Descending Triangle", family: "continuation", direction: "bearish", description: "Flat bottom, falling highs." },
    { pattern_id: "curve_bearish", name: "Curve Pattern (Bearish)", family: "curve_cup", direction: "bearish", description: "Inverted saucer." },
    { pattern_id: "cup_handle", name: "Cup & Handle", family: "curve_cup", direction: "bullish", description: "Cup + handle breakout." },
  ],
};

const summary = {
  scanned: 500,
  patterns: 42,
  in_view: 8,
  confirmed: 5,
  bullish: 6,
  bearish: 2,
  data_through: "2026-10-02",
  // Recent timestamp so the fresh-scan guard (`isScanStale`) does not trigger an
  // unwanted auto-scan that would mask the cards with the loading state.
  last_scan_at: new Date().toISOString(),
};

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
  base_days?: number;
  // Backend-owned setup fields (see patternDisplayStatus.ts); fixtures must
  // supply them — the FE no longer derives them from price vs the box.
  display_status?: string | null;
  pct_to_trigger?: number | null;
  last_close?: number | null;
  day_change_pct?: number | null;
  range_pos?: number | null;
  to_52w_high?: number | null;
};

const allHits: Hit[] = [
  {
    id: 101,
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
    trendlines: [
      [{ t: "2026-04-26", price: 129.8 }, { t: "2026-09-26", price: 112.6 }],
      [{ t: "2026-04-26", price: 118.2 }, { t: "2026-09-26", price: 108.9 }],
    ],
    notes: "Converging wedge with volume on breakout (Rs112.6).",
  },
  {
    id: 102,
    symbol: "TCS",
    name: "Tata Consultancy Services Ltd.",
    timeframe: "1D",
    pattern_id: "cup_handle",
    pattern_name: "Cup & Handle",
    family: "curve_cup",
    direction: "bullish",
    status: "forming",
    quality: "fair",
    confidence: 60.2,
    start_date: "2026-03-10",
    end_date: "2026-09-28",
    start_price: 3800.0,
    end_price: 4120.0,
    breakout_level: 4150.0,
    target: 4600.0,
    stop: 3950.0,
    rr: 2.1,
    bars_ago: 2,
    volume_confirmed: false,
    trendlines: [[{ t: "2026-03-10", price: 3800.0 }, { t: "2026-09-28", price: 4120.0 }]],
    notes: "Handle forming 2% below rim.",
  },
  {
    id: 103,
    symbol: "INFY",
    name: "Infosys Ltd.",
    timeframe: "1D",
    pattern_id: "head_shoulders",
    pattern_name: "Head & Shoulders",
    family: "reversal",
    direction: "bearish",
    status: "confirmed",
    quality: "fair",
    confidence: 66.0,
    start_date: "2026-05-02",
    end_date: "2026-09-25",
    start_price: 1900.0,
    end_price: 1820.0,
    breakout_level: 1815.0,
    target: 1680.0,
    stop: 1885.0,
    rr: 1.4,
    bars_ago: 3,
    volume_confirmed: true,
    trendlines: [[{ t: "2026-05-02", price: 1900.0 }, { t: "2026-09-25", price: 1820.0 }]],
    notes: "Neckline break confirmed with volume.",
  },
];

const jobDto = {
  job_id: "cpj_test0001",
  universe: "nifty500",
  timeframe: "1D",
  status: "completed",
  total: 500,
  done: 500,
  failed: 3,
  skipped: 40,
  queue_position: null,
  started_at: "2026-10-03T09:15:00",
  finished_at: "2026-10-03T09:16:00",
  data_through: "2026-10-02",
  error: null,
};

function filteredHits(url: URL): Hit[] {
  let hits = [...allHits];
  const dirs = url.searchParams.getAll("direction");
  const families = url.searchParams.getAll("family");
  const statuses = url.searchParams.getAll("status");
  const symbols = url.searchParams.getAll("symbol");
  if (dirs.length) hits = hits.filter((h) => dirs.map((d) => d.toLowerCase()).includes(h.direction));
  if (families.length) hits = hits.filter((h) => families.includes(h.family));
  if (statuses.length) hits = hits.filter((h) => statuses.includes(h.status));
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

function candlesFor(symbol: string) {
  const base = symbol === "INFY" ? 1820 : symbol === "TCS" ? 4120 : 112;
  const out: Array<{ t: string; o: number; h: number; l: number; c: number; v: number }> = [];
  for (let i = 0; i < 40; i++) {
    const drift = Math.sin(i / 4) * base * 0.02;
    const c = base + drift;
    out.push({
      t: `2026-08-${String((i % 28) + 1).padStart(2, "0")}T00:00:00`,
      o: c - base * 0.005,
      h: c + base * 0.01,
      l: c - base * 0.01,
      c,
      v: 100000 + i * 1000,
    });
  }
  return out;
}

/**
 * Override the `/results` mock (registered after `setupChartPatternsMocks`, so
 * it wins) with a fixed hit set. `/results/stream` is aborted so `loadResults`
 * falls back to the mocked `GET /results` instead of hanging on the real dev
 * server.
 */
async function mockResults(page: Page, items: Hit[]): Promise<void> {
  await page.route(apiRoute("chart-patterns/results"), async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/stream")) {
      await route.abort();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items, total: summary.patterns, summary, data_through: summary.data_through }),
    });
  });
}

async function setupChartPatternsMocks(page: Page) {
  // Register broad → specific (Playwright: last registered handler wins).
  await page.route(apiRoute("chart-patterns"), async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });

  await page.route(apiRoute("chart-patterns/timeframes"), async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mockTimeframes) });
  });

  await page.route(apiRoute("chart-patterns/universes"), async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mockUniverses) });
  });

  await page.route(apiRoute("chart-patterns/patterns"), async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mockPatterns) });
  });

  await page.route(apiRoute("chart-patterns/jobs"), async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ jobs: [jobDto] }) });
  });

  await page.route(apiRoute("chart-patterns/jobs/[^/]+"), async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(jobDto) });
  });

  await page.route(apiRoute("chart-patterns/scan"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ job_id: "cpj_test0002", status: "running", queue_position: 0, queue_size: 1 }),
    });
  });

  await page.route(apiRoute("chart-patterns/results"), async (route) => {
    const url = new URL(route.request().url());
    const items = filteredHits(url);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items, total: summary.patterns, summary, data_through: summary.data_through }),
    });
  });

  await page.route(apiRoute("chart-patterns/summary"), async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(summary) });
  });

  // Symbol search backs the multi-symbol picker.
  await page.route(apiRoute("symbols/search"), async (route) => {
    const url = new URL(route.request().url());
    const q = (url.searchParams.get("q") || "").toUpperCase();
    const allSymbols = [
      { symbol: "IRCON", name: "IRCON International Ltd." },
      { symbol: "TCS", name: "Tata Consultancy Services Ltd." },
      { symbol: "INFY", name: "Infosys Ltd." },
    ];
    const results = allSymbols.filter(
      (s) => s.symbol.includes(q) || s.name.toUpperCase().includes(q),
    );
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ results, query: q, total: results.length }),
    });
  });

  // The detail regex is unanchored, so it also matches `/symbol/X/chart`.
  // Register it FIRST so the more specific chart handler (registered last) wins.
  await page.route(apiRoute("chart-patterns/symbol/[^/]+"), async (route) => {
    const url = new URL(route.request().url());
    const parts = url.pathname.split("/");
    const symbol = decodeURIComponent(parts[parts.indexOf("symbol") + 1]);
    const hits = allHits.filter((h) => h.symbol === symbol);
    const detail = hits[0] ?? allHits[0];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        symbol: detail.symbol,
        name: detail.name,
        last_close: detail.end_price,
        day_change_pct: 1.2,
        history_bars: 250,
        timeframes: mockTimeframes.timeframes,
        counts: { confirmed: hits.filter((h) => h.status === "confirmed").length, forming: hits.filter((h) => h.status === "forming").length },
        patterns: hits,
      }),
    });
  });

  await page.route(apiRoute("chart-patterns/symbol/[^/]+/chart"), async (route) => {
    const url = new URL(route.request().url());
    const parts = url.pathname.split("/");
    const symbol = decodeURIComponent(parts[parts.indexOf("symbol") + 1]);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        symbol,
        timeframe: url.searchParams.get("timeframe") || "1D",
        candles: candlesFor(symbol),
        overlays: [{ pattern_id: "falling_wedge", trendlines: allHits[0].trendlines }],
      }),
    });
  });

  // Opening a stored hit fetches GET /hit/{id} to hydrate the fullscreen view.
  // Without this the broad `chart-patterns` mock returns `{}` and the modal
  // renders empty "Unknown" hits instead of the clicked pattern.
  await page.route(apiRoute("chart-patterns/hit/[^/]+"), async (route) => {
    const url = new URL(route.request().url());
    const id = Number(url.pathname.split("/").pop());
    const hit = allHits.find((h) => h.id === id) ?? allHits[0];
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(hit) });
  });
}

/**
 * Change the timeframe select. Handles both a native <select> and an MUI Select
 * (contract mandates the testid; either implementation is accepted).
 */
async function chooseTimeframe(page: Page, label: string) {
  const select = page.locator('[data-testid="patterns-timeframe-select"]');
  await expect(select).toBeVisible();
  await select.click();
  const option = page.locator(`[data-testid="patterns-timeframe-option-${label}"]`);
  await expect(option).toBeVisible();
  await option.click();
  await page.keyboard.press("Escape");
  await expect(select).toContainText(label);
}

/** Open the Filters modal (the rail now lives inside it). */
async function openFilters(page: Page) {
  await page.locator('[data-testid="patterns-open-filters"]').click();
  await expect(page.locator('[data-testid="patterns-filter-rail"]')).toBeVisible();
}

/**
 * The dense list is the default view; switch to the card grid. View state is
 * local (not in the URL), so this must be re-applied after every navigation.
 */
async function showGrid(page: Page) {
  await page.getByRole("button", { name: "Grid" }).click();
  await expect(page.locator('[data-testid="patterns-card"]').first()).toBeVisible({ timeout: 15000 });
}

/** Apply the staged filter draft (edits sit in a draft until Filter is clicked). */
async function applyFilters(page: Page) {
  await page.locator('[data-testid="patterns-filters-done"]').click();
  await expect(page.locator('[data-testid="patterns-filter-modal"]')).toBeHidden();
}

/**
 * Open a MultiSelect and return its combobox and listbox. The listbox is
 * portalled into <body>, so it is found through the combobox's aria-controls
 * rather than as a descendant of the control's testid root. Option lookups
 * must be scoped to that listbox: the presets <select> also exposes a
 * "Bearish" option, so a page-global getByRole("option") is ambiguous.
 */
async function openMultiListbox(page: Page, root: Locator) {
  await expect(root).toBeVisible();
  const combo = root.getByRole("combobox");
  await expect(combo).toBeVisible();
  await combo.click();
  const listboxId = await combo.getAttribute("aria-controls");
  expect(listboxId, "combobox must expose aria-controls for its listbox").not.toBeNull();
  const listbox = page.locator(`#${listboxId}`);
  await expect(listbox).toBeVisible();
  return { combo, listbox };
}

/** Apply a bearish direction filter through the Direction MultiSelect. */
async function pickDirectionBearish(page: Page) {
  const { listbox } = await openMultiListbox(
    page,
    page.locator('[data-testid="patterns-direction-select"]'),
  );
  await listbox.getByRole("option", { name: "Bearish" }).click();
  await page.keyboard.press("Tab");
}

async function applyBearishFilter(page: Page): Promise<string | null> {
  await openFilters(page);
  const rail = page.locator('[data-testid="patterns-filter-rail"]');
  await expect(rail).toBeVisible();
  await pickDirectionBearish(page);
  await applyFilters(page);
  return "direction";
}

/**
 * Pick an option from a `Select` by testid. The local Select renders a native
 * <select> inside the testid wrapper; the searchable variant renders a
 * combobox with a portalled listbox. In both cases the option is scoped to the
 * control so a same-named option elsewhere on the page cannot win the match.
 */
async function chooseSelectOption(page: Page, testId: string, label: string) {
  const root = page.locator(`[data-testid="${testId}"]`);
  await expect(root).toBeVisible();
  const native = root.locator("select");
  if (await native.count()) {
    await native.selectOption({ label });
    await expect(native.locator("option:checked")).toHaveText(label);
    return;
  }
  const { listbox } = await openMultiListbox(page, root);
  const option = listbox.getByRole("option", { name: label, exact: true });
  await expect(option).toBeVisible();
  await option.click();
  await expect(root).toContainText(label);
}

/**
 * Read the lightweight-charts legend entries of the fullscreen pattern chart.
 * The chart paints to canvas (no DOM series), but `PatternChartLegend` mirrors
 * every drawn line/level/marker as an HTML entry, so the legend is the
 * DOM-observable source of truth for what the chart draws (replaces the
 * ECharts-instance reader used before the lightweight-charts migration).
 */
async function fullscreenLegendNames(page: Page): Promise<string[]> {
  const items = page.locator(
    '[data-testid="patterns-chart-legend"] [data-testid^="patterns-chart-legend-item-"]',
  );
  return (await items.allTextContents()).map((t) => t.trim()).filter((t) => t !== "");
}

test.describe("Chart Patterns page", () => {
  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await setupChartPatternsMocks(page);
    await page.goto("/patterns");
    // The dense list is the default view; this spec covers the card grid.
    await page.getByRole("button", { name: "Grid" }).click();
  });

  test("renders the patterns page", async ({ page }) => {
    await expect(page.locator('[data-testid="patterns-page"]')).toBeVisible();
  });

  test("list view is the default and a row opens the fullscreen chart", async ({ page }) => {
    await page.getByRole("button", { name: "List" }).click();
    await expect(page.locator('[data-testid="patterns-list"]')).toBeVisible();
    await page.setViewportSize({ width: 900, height: 900 });
    await page.locator('[data-testid="patterns-list-row-IRCON-falling_wedge-101"]').click();
    await expect(page.locator('[data-testid="patterns-fullscreen-modal"]')).toBeVisible();
  });

  test("shows the universe bar and scan-again control", async ({ page }) => {
    await expect(page.locator('[data-testid="patterns-universe-bar"]')).toBeVisible();
    await expect(page.locator('[data-testid="patterns-scan-again"]')).toBeVisible();
  });

  test("shows the stat strip with summary values", async ({ page }) => {
    await expect(page.locator('[data-testid="patterns-stats"]')).toBeVisible();
    await expect(page.locator('[data-testid="patterns-stat-scanned"]')).toContainText("500");
    // The strip no longer duplicates row counts: the active surface's live
    // region owns the 3 shown hits, while the strip keeps the summary's
    // decision counters and one freshness line.
    await expect(page.locator('[data-testid="patterns-stat-patterns"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="patterns-stat-in_view"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="patterns-result-count-live"]')).toContainText(
      "3 patterns in view",
    );
    await expect(page.locator('[data-testid="patterns-stat-confirmed"]')).toContainText("2");
    await expect(page.locator('[data-testid="patterns-stat-bull_bear"]')).toContainText("2 / 1");
    await expect(page.locator('[data-testid="patterns-stat-data_through"]')).toContainText("02 Oct 2026");
    await expect(page.locator('[data-testid="patterns-stat-last_scan"]')).toBeVisible();
  });

  test("switching the timeframe select updates the value", async ({ page }) => {
    await expect(page.locator('[data-testid="patterns-timeframe-select"]')).toBeVisible();
    await chooseTimeframe(page, "5m");
  });

  test("filter rail filters the cards", async ({ page }) => {
    await expect(page.locator('[data-testid="patterns-card"]').first()).toBeVisible();
    const before = await page.locator('[data-testid="patterns-card"]').count();

    const strategy = await applyBearishFilter(page);
    expect(strategy, "filter rail exposes no recognisable filter control (see CONTRACT testids)").not.toBeNull();

    await expect
      .poll(async () => page.locator('[data-testid="patterns-card"]').count(), { timeout: 10000 })
      .toBeLessThan(before);
  });

  test("renders at least one pattern card", async ({ page }) => {
    await expect(page.locator('[data-testid="patterns-card"]').first()).toBeVisible();
    await expect(page.locator('[data-testid="patterns-card-IRCON-falling_wedge"]')).toBeVisible();
  });

  test("clicking a card opens the fullscreen chart", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    const card = page.locator('[data-testid="patterns-card"]').first();
    await expect(card).toBeVisible();
    await card.click();
    await expect(page.locator('[data-testid="patterns-fullscreen-modal"]')).toBeVisible();
    await expect(page.locator('[data-testid="patterns-tv-chart"]')).toBeVisible();
  });

  test("clicking a specific card opens its fullscreen chart", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    const card = page.locator('[data-testid="patterns-card-IRCON-falling_wedge"]');
    await expect(card).toBeVisible();
    await card.click();
    const modal = page.locator('[data-testid="patterns-fullscreen-modal"]');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText("IRCON");
    await expect(page.locator('[data-testid="patterns-tv-chart"]')).toBeVisible();
  });

  test("clicking the expand icon opens the fullscreen chart", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    const expand = page.locator('[data-testid="patterns-card-expand-IRCON-falling_wedge"]');
    await expect(expand).toBeVisible();
    await expand.click();
    await expect(page.locator('[data-testid="patterns-fullscreen-modal"]')).toBeVisible();
    await expect(page.locator('[data-testid="patterns-tv-chart"]')).toBeVisible();
  });

  test("shows the last completed scan time", async ({ page }) => {
    const cell = page.locator('[data-testid="patterns-stat-last_scan"]');
    await expect(cell).toBeVisible();
    await expect(cell).not.toContainText("—");
  });

  test("deep-linking restores filters from the URL", async ({ page }) => {
    await page.goto("/patterns?direction=bearish");
    await showGrid(page);
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="patterns-card-INFY-head_shoulders"]')).toBeVisible();
  });

  test("mirrors a filter change into the URL", async ({ page }) => {
    await openFilters(page);
    await pickDirectionBearish(page);
    await applyFilters(page);
    await expect(page).toHaveURL(/direction=bearish/);
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(1);
  });

  test("a filter survives navigation away and back", async ({ page }) => {
    await openFilters(page);
    await pickDirectionBearish(page);
    await applyFilters(page);
    await expect(page).toHaveURL(/direction=bearish/);
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(1);
    const filteredUrl = page.url();

    await page.goto("/patterns");
    await showGrid(page);
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(3);

    // Back to the filtered URL: the grid restores the filtered set.
    await page.goto(filteredUrl);
    await showGrid(page);
    await expect(page).toHaveURL(/direction=bearish/);
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="patterns-card-INFY-head_shoulders"]')).toBeVisible();
  });

  test("browser back restores the filtered URL and grid", async ({ page }) => {
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(3);

    // Real navigations push real history entries for two distinct filtered
    // URLs. The router's reactive search cannot adopt a synthetic pushState +
    // PopStateEvent (the URL-sync write effect rewrites it back to defaults), so
    // traverse the stack with a genuine browser back instead.
    await page.goto("/patterns?direction=bearish");
    await showGrid(page);
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(1);

    await page.goto("/patterns?direction=bullish");
    await showGrid(page);
    await page.goBack();

    await showGrid(page);
    await expect(page).toHaveURL(/direction=bearish/);
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="patterns-card-INFY-head_shoulders"]')).toBeVisible();
  });

  test("volume_confirmed and min_rr round-trip through the URL", async ({ page }) => {
    await page.goto("/patterns?volume_confirmed=true&min_rr=1.5");
    await showGrid(page);
    await expect(page.locator('[data-testid="patterns-card"]').first()).toBeVisible();
    // The hook adopts the params and writes them back (nothing dropped).
    await expect(page).toHaveURL(/volume_confirmed=true/);
    await expect(page).toHaveURL(/min_rr=1\.5/);
  });

  test("multi-symbol search keeps the typed text while results load", async ({ page }) => {
    const { combo: input, listbox } = await openMultiListbox(
      page,
      page.locator('[data-testid="patterns-symbol-filter"]'),
    );
    await input.pressSequentially("IRCON", { delay: 30 });

    await expect(listbox.getByRole("option", { name: /IRCON/ })).toBeVisible();
    // ...then assert the text survived the async options load (regression: it
    // used to be wiped by MUI's uncontrolled reset).
    await expect(input).toHaveValue("IRCON");

    // A further keystroke survives the next options load too.
    await input.pressSequentially("X", { delay: 30 });
    await expect(input).toHaveValue("IRCONX");
  });

  test("multi-symbol picker narrows the cards to the chosen symbol", async ({ page }) => {
    const { combo: input, listbox } = await openMultiListbox(
      page,
      page.locator('[data-testid="patterns-symbol-filter"]'),
    );
    await input.pressSequentially("IRCON", { delay: 30 });
    const option = listbox.getByRole("option", { name: /IRCON/ });
    await expect(option).toBeVisible();
    await option.click();

    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="patterns-card-IRCON-falling_wedge"]')).toBeVisible();
  });

  test("results search keeps the typed text across a reload", async ({ page }) => {
    const input = page.getByTestId("patterns-results-search");
    await input.click();
    await input.pressSequentially("inf", { delay: 40 });
    await input.pressSequentially("y", { delay: 40 });
    // Text must survive the debounced reload (and the q echo back from the store).
    await expect(input).toHaveValue("infy");
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(1);
  });

  test("results search filters the cards by symbol or company name", async ({ page }) => {
    await page.getByTestId("patterns-results-search").fill("infy");
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="patterns-card-INFY-head_shoulders"]')).toBeVisible();
  });

  test("results search matches company names", async ({ page }) => {
    await page.getByTestId("patterns-results-search").fill("Tata Consultancy");
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="patterns-card-TCS-cup_handle"]')).toBeVisible();
    await expect(page).toHaveURL(/q=Tata/);
  });

  test("changing the lookback re-scans and syncs the URL", async ({ page }) => {
    const resultsWithLookback = page.waitForResponse(
      (resp) =>
        resp.url().includes("/api/chart-patterns/results") &&
        resp.url().includes("lookback_bars=250"),
    );
    const scanWithLookback = page.waitForRequest(
      (req) => req.url().includes("/api/chart-patterns/scan") && req.method() === "POST",
    );

    await chooseSelectOption(page, "patterns-lookback-select", "250");

    await resultsWithLookback;
    const scanRequest = await scanWithLookback;
    expect(JSON.parse(scanRequest.postData() ?? "{}").lookback_bars).toBe(250);
    await expect(page).toHaveURL(/lookback=250/);
    await expect(page.locator('[data-testid="patterns-lookback-select"]')).toContainText("250");
  });

  test("custom symbol scope drives a Scan N symbols action", async ({ page }) => {
    const scope = page.locator('[data-testid="patterns-scan-scope"] [data-testid="patterns-symbol-filter"]');
    const scanButton = page.locator('[data-testid="patterns-scan-again"]');
    const { combo: input, listbox } = await openMultiListbox(page, scope);

    await input.pressSequentially("IRCON", { delay: 30 });
    const irconOption = listbox.getByRole("option", { name: /IRCON/ });
    await expect(irconOption).toBeVisible();
    await irconOption.click();
    await expect(page.getByTestId("patterns-symbol-chip-IRCON")).toBeVisible();
    await expect(scanButton).toContainText("Scan 1 symbol");

    await input.click();
    await input.pressSequentially("TCS", { delay: 30 });
    const tcsOption = listbox.getByRole("option", { name: /TCS/ });
    await expect(tcsOption).toBeVisible();
    await tcsOption.click();
    await expect(scanButton).toContainText("Scan 2 symbols");
    await expect(page).toHaveURL(/symbol=IRCON/);
    await expect(page).toHaveURL(/symbol=TCS/);
    // The custom scope narrows the grid to the picked symbols.
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(2);

    const scanPost = page.waitForRequest(
      (req) => req.url().includes("/api/chart-patterns/scan") && req.method() === "POST",
    );
    await scanButton.click();
    const body = JSON.parse((await scanPost).postData() ?? "{}") as { symbols?: string[] };
    expect(body.symbols ?? []).toEqual(expect.arrayContaining(["IRCON", "TCS"]));
  });

  test("applied-filter chips reflect the active filters and remove one at a time", async ({ page }) => {
    // NOTE: the default 10d-avg-volume floor (150K) always renders its own
    // chip, so only the direction chip is asserted here.
    await expect(page.getByTestId("patterns-applied-filter-direction:bearish")).toHaveCount(0);

    await openFilters(page);
    await pickDirectionBearish(page);
    await applyFilters(page);

    await expect(page.locator('[data-testid="patterns-open-filters"]')).toContainText("Filters (1)");
    const applied = page.getByTestId("patterns-applied-filters");
    await expect(applied).toBeVisible();
    const chip = page.getByTestId("patterns-applied-filter-direction:bearish");
    await expect(chip).toContainText("Direction: Bearish");
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(1);

    await page.getByTestId("patterns-applied-filter-direction:bearish-remove").click();
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(3);
    await expect(page.getByTestId("patterns-applied-filter-direction:bearish")).toHaveCount(0);
  });

  test("applied-filter Clear all resets the grid", async ({ page }) => {
    await openFilters(page);
    await pickDirectionBearish(page);
    await applyFilters(page);
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(1);

    await page.locator('[data-testid="patterns-applied-clear-all"]').click();
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(3);
    await expect(page.getByTestId("patterns-applied-filter-direction:bearish")).toHaveCount(0);
    await expect(page.locator('[data-testid="patterns-open-filters"]')).toHaveText("Filters");
  });

  test("fullscreen draws the selected instance once with no duplicate sibling", async ({ page }) => {
    // Last-registered handler wins: the payload echoes the selected instance
    // (same symbol/timeframe/pattern_id/start_date/end_date, id null as live
    // detection returns) plus one genuinely different hit. The fullscreen
    // draws a single pattern (no dashed siblings), and instance-aware merging
    // must collapse the echo, so the legend shows "Falling Wedge" once and the
    // pattern list shows two rows (never a duplicate "Falling Wedge").
    // NOTE: `overlays` are intentionally never drawn (single-pattern design);
    // the sibling-skip mapper itself is covered by unit tests.
    await page.route(apiRoute("chart-patterns/symbol/[^/]+/chart"), async (route) => {
      const url = new URL(route.request().url());
      const parts = url.pathname.split("/");
      const symbol = decodeURIComponent(parts[parts.indexOf("symbol") + 1]);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          symbol,
          timeframe: url.searchParams.get("timeframe") || "1D",
          candles: candlesFor(symbol),
          overlays: [],
          hits: [
            { ...allHits[0], id: null },
            {
              ...allHits[0],
              id: 201,
              pattern_id: "ascending_channel",
              pattern_name: "Ascending Channel",
              family: "continuation",
              direction: "bullish",
              status: "forming",
              start_date: "2026-06-01",
              end_date: "2026-06-20",
            },
          ],
        }),
      });
    });

    const card = page.locator('[data-testid="patterns-card-IRCON-falling_wedge"]');
    await expect(card).toBeVisible();
    await card.click();
    await expect(page.locator('[data-testid="patterns-chart-dock"]')).toBeVisible();

    // The chart draws the selected instance at most once (the legend may be
    // empty when the chart has no levels; the list below is the merge check).
    const names = await fullscreenLegendNames(page);
    expect(names.filter((name) => name === "Falling Wedge").length).toBeLessThanOrEqual(1);
    expect(names).not.toContain("Falling Wedge (2)");

    // The pattern list is only mounted in the fullscreen modal; the dock shows
    // a compact single-pattern chip. Promote the dock before checking the list.
    await page.locator('[data-testid="patterns-chart-expand"]').click();
    await expect(page.locator('[data-testid="patterns-fullscreen-modal"]')).toBeVisible();

    // A stored hit opens exactly one row (no duplicate sibling from the echo).
    const list = page.locator('[data-testid="patterns-fullscreen-list"]');
    await expect(list.locator('[data-testid^="patterns-fullscreen-list-item-"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="patterns-fullscreen-list-item-0"]')).toContainText("Falling Wedge");
  });

  // --------------------------------------------------------------------------- //
  // PR #158 coverage: hist per-symbol views, derived status pills, to-trigger
  // column + sort, dock lifecycle, in-progress scan stats
  // --------------------------------------------------------------------------- //

  test("hist=3 shows up to three patterns per symbol; history=1 collapses back to one", async ({ page }) => {
    const consolidation: Hit = {
      ...allHits[0],
      id: 501,
      symbol: "DLF",
      name: "DLF Ltd.",
      pattern_id: "consolidation",
      pattern_name: "Consolidation",
      family: "continuation",
      direction: "bullish",
      status: "confirmed",
      quality: "strong",
      confidence: 82.0,
      start_date: "2026-08-01",
      end_date: "2026-09-28",
      start_price: 105.0,
      end_price: 110.0,
      breakout_level: 110.0,
      target: 125.0,
      stop: 100.0,
      rr: 2.0,
      bars_ago: 1,
      volume_confirmed: true,
      base_days: 22,
      last_close: 109.0,
      trendlines: [
        [{ t: "2026-08-01", price: 110 }],
        [{ t: "2026-08-01", price: 100 }],
      ],
      notes: "Consolidation box 100–110.",
    };
    const ascendingTriangle: Hit = {
      ...consolidation,
      id: 502,
      pattern_id: "ascending_triangle",
      pattern_name: "Ascending Triangle",
      end_date: "2026-09-25",
    };
    const ascendingChannel: Hit = {
      ...consolidation,
      id: 503,
      pattern_id: "ascending_channel",
      pattern_name: "Ascending Channel",
      end_date: "2026-09-20",
    };
    await mockResults(page, [consolidation, ascendingTriangle, ascendingChannel, allHits[0]]);

    await page.goto("/patterns?hist=3");
    await showGrid(page);

    await expect(page).toHaveURL(/hist=3/);
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(4);
    await expect(page.locator('[data-testid="patterns-card-DLF-consolidation"]')).toBeVisible();
    await expect(page.locator('[data-testid="patterns-card-DLF-ascending_triangle"]')).toBeVisible();
    await expect(page.locator('[data-testid="patterns-card-DLF-ascending_channel"]')).toBeVisible();
    await expect(page.locator('[data-testid="patterns-card-IRCON-falling_wedge"]')).toBeVisible();

    await openFilters(page);
    await page.locator('[data-testid="patterns-filter-history-1"]').click();
    await applyFilters(page);

    // The URL sync writes the applied filters back after the modal closes.
    // Wait for it before counting cards: with a stale `hist=3` still on the
    // URL, the readback can restore the old history and keep all four cards.
    await page.waitForURL((url) => !url.searchParams.has("hist"), { timeout: 15_000 });
    await expect(page).not.toHaveURL(/hist/);

    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(2);
    await expect(page.locator('[data-testid="patterns-card-DLF-consolidation"]')).toBeVisible();
    await expect(page.locator('[data-testid="patterns-card-IRCON-falling_wedge"]')).toBeVisible();
    await expect(page.locator('[data-testid="patterns-card-DLF-ascending_triangle"]')).toBeHidden();
    await expect(page.locator('[data-testid="patterns-card-DLF-ascending_channel"]')).toBeHidden();
  });

  test("status pills derive BREAKOUT / EXTENDED / FORMED · WAITING from price vs the box", async ({ page }) => {
    const box = [
      [{ t: "2026-01-01", price: 110 }],
      [{ t: "2026-01-01", price: 100 }],
    ];
    const consolidation = (
      id: number,
      symbol: string,
      lastClose: number,
      displayStatus: string,
      pctToTrigger: number,
    ): Hit => ({
      ...allHits[0],
      id,
      symbol,
      name: `${symbol} Ltd.`,
      pattern_id: "consolidation",
      pattern_name: "Consolidation",
      family: "continuation",
      direction: "bullish",
      status: "confirmed",
      quality: "strong",
      confidence: 80.0,
      start_date: "2026-01-01",
      end_date: "2026-09-28",
      start_price: 100.0,
      end_price: 110.0,
      breakout_level: 110.0,
      target: 125.0,
      stop: 100.0,
      rr: 2.0,
      bars_ago: 1,
      volume_confirmed: true,
      base_days: 30,
      display_status: displayStatus,
      pct_to_trigger: pctToTrigger,
      last_close: lastClose,
      trendlines: box,
      notes: "Base 100–110, trigger 110.",
    });
    await mockResults(page, [
      consolidation(601, "DLF", 112.2, "breakout", 2.0), // +2.0% above trigger → BREAKOUT
      consolidation(602, "TCS", 116.0, "extended", 5.5), // +5.5% above trigger → EXTENDED
      consolidation(603, "INFY", 105.0, "armed", -4.5), // below trigger, inside box → FORMED · WAITING
      {
        ...allHits[0],
        id: 604,
        symbol: "RELIANCE",
        name: "Reliance Industries Ltd.",
        pattern_id: "falling_wedge",
        pattern_name: "Falling Wedge",
        family: "reversal",
        direction: "bearish",
        status: "confirmed",
        display_status: null,
        pct_to_trigger: null,
        last_close: 2500.0,
        trendlines: [],
      }, // non-base → raw status CONFIRMED
    ]);

    await page.goto("/patterns?direction=bullish");
    await showGrid(page);

    const pill = (cardTestId: string) =>
      page.locator(`[data-testid="${cardTestId}"]`).locator('[data-testid^="patterns-status-"]');

    await expect(page.locator('[data-testid="patterns-card-DLF-consolidation"]')).toBeVisible();
    await expect(pill("patterns-card-DLF-consolidation")).toHaveText("BREAKOUT");
    await expect(pill("patterns-card-TCS-consolidation")).toHaveText("EXTENDED");
    await expect(pill("patterns-card-INFY-consolidation")).toHaveText("FORMED · WAITING");
    await expect(page.locator('[data-testid="patterns-card-RELIANCE-falling_wedge"]')).toBeVisible();
    await expect(
      page.locator('[data-testid="patterns-card-RELIANCE-falling_wedge"]').locator('[data-testid^="patterns-status-"]'),
    ).toHaveText("CONFIRMED");
  });

  test("To trigger column in list view, then Closest-to-trigger sort", async ({ page }) => {
    const box = [
      [{ t: "2026-01-01", price: 100 }],
      [{ t: "2026-01-01", price: 90 }],
    ];
    const consolidation = (
      id: number,
      symbol: string,
      lastClose: number,
      change: number,
      pctToTrigger: number,
    ): Hit => ({
      ...allHits[0],
      id,
      symbol,
      name: `${symbol} Ltd.`,
      pattern_id: "consolidation",
      pattern_name: "Consolidation",
      family: "continuation",
      direction: "bullish",
      status: "confirmed",
      quality: "strong",
      confidence: 75.0,
      start_date: "2026-01-01",
      end_date: "2026-09-28",
      start_price: 100.0,
      end_price: 100.0 + change,
      breakout_level: 100.0,
      target: 115.0,
      stop: 95.0,
      rr: 1.5,
      bars_ago: 1,
      volume_confirmed: true,
      base_days: 40,
      pct_to_trigger: pctToTrigger,
      last_close: lastClose,
      day_change_pct: change,
      trendlines: box,
      notes: "Box 90–100, trigger 100.",
    });
    await mockResults(page, [
      consolidation(701, "DLF", 101.0, 1.0, 1.0), // +1.0% to trigger
      consolidation(702, "TCS", 97.0, -2.0, -3.0), // −3.0% to trigger
      {
        ...allHits[0],
        id: 703,
        symbol: "INFY",
        name: "Infosys Ltd.",
        pattern_id: "falling_wedge",
        pattern_name: "Falling Wedge",
        family: "reversal",
        direction: "bearish",
        status: "forming",
        display_status: null,
        pct_to_trigger: null,
        last_close: 4120.0,
        end_price: 4120.0,
        day_change_pct: 1.0,
        range_pos: 50,
        to_52w_high: 5.0,
        trendlines: [],
        notes: "Falling wedge.",
      }, // non-base → no trigger box
    ]);

    // The view is URL-synced: land directly in List view with results loaded.
    await page.goto("/patterns?view=list&direction=bullish");
    await expect(page.locator('[data-testid="patterns-list"]')).toBeVisible();

    const dlfRow = page.locator('[data-testid="patterns-list-row-DLF-consolidation-701"]');
    const tcsRow = page.locator('[data-testid="patterns-list-row-TCS-consolidation-702"]');
    const infyRow = page.locator('[data-testid="patterns-list-row-INFY-falling_wedge-703"]');
    await expect(dlfRow).toBeVisible();
    await expect(tcsRow).toBeVisible();
    await expect(infyRow).toBeVisible();
    await expect(dlfRow.getByText("+1.0%")).toBeVisible();
    await expect(tcsRow.getByText("−3.0%")).toBeVisible();
    // A non-base pattern has no trigger distance; assert the exact To trigger
    // cell (other cells in this row legitimately render the same dash).
    await expect(
      infyRow.locator('[id^="paper-tanstack-cell-to_trigger-"]').getByText("—"),
    ).toBeVisible();

    await openFilters(page);
    await chooseSelectOption(page, "patterns-filter-sort-select", "Closest to trigger");
    await applyFilters(page);

    const rows = page.locator('[data-testid^="patterns-list-row-"]');
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toHaveAttribute("data-testid", "patterns-list-row-DLF-consolidation-701");
    await expect(rows.nth(1)).toHaveAttribute("data-testid", "patterns-list-row-TCS-consolidation-702");
    await expect(rows.last()).toHaveAttribute("data-testid", "patterns-list-row-INFY-falling_wedge-703");
  });

  test("a scan-scope switch closes the docked chart without reloading the page", async ({ page }) => {
    await expect(page.locator('[data-testid="patterns-card-IRCON-falling_wedge"]')).toBeVisible();
    await page.locator('[data-testid="patterns-card-IRCON-falling_wedge"]').click();
    // Desktop viewport opens the docked chart, not the modal.
    await expect(page.locator('[data-testid="patterns-chart-dock"]')).toBeVisible();

    // Scope identity changed, so the open hit belongs to the previous universe (the only close paths are scope/tab changes).
    await page.locator('[data-testid="patterns-universe-nifty50"]').click();
    await expect(page.locator('[data-testid="patterns-chart-dock"]')).toBeHidden();
    await expect(page.locator('[data-testid="patterns-page"]')).toBeVisible();
    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(3);
    await expect(page).toHaveURL(/universe=nifty50/);
  });

  test("stats strip shows job progress while a scan is running", async ({ page }) => {
    // `loadActiveJobs` at mount attached a completed job. Kick off a scan (POST /scan
    // is mocked by the setup helper to return a running job) and override
    // `/jobs/{id}` so `pollJob` reports an in-progress job with progress.
    const runningJob = {
      ...jobDto,
      job_id: "cpj_test0002",
      status: "running",
      done: 12,
      total: 49,
      queue_position: null,
      started_at: "2026-10-03T09:15:00",
      finished_at: null,
    };
    await page.route(apiRoute("chart-patterns/jobs/[^/]+"), async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(runningJob),
      });
    });

    await expect(page.locator('[data-testid="patterns-card"]')).toHaveCount(3);
    await page.locator('[data-testid="patterns-scan-again"]').click();

    await expect(page.locator('[data-testid="patterns-stat-scanned"]')).toHaveText(/12 \/ 49/);
    await expect(page.locator('[data-testid="patterns-stat-last_scan"]')).toHaveText(/running…/);
  });
});

/**
 * The desktop results surface must own vertical scrolling for every view. The
 * table used to render past the viewport with `document.scrollHeight ===
 * clientHeight`, so rows below the fold were unreachable.
 */
const SCROLL_RESULT_COUNT = 48;
const SCROLL_TF_IDS = ["1m", "5m", "10m", "15m", "30m", "1h", "3h", "4h", "1D", "1W", "1M"];
const SCROLL_TF_QS = SCROLL_TF_IDS.map((tf) => `tf=${tf}`).join("&");

function scrollHits(): Hit[] {
  const base = allHits[0];
  return Array.from({ length: SCROLL_RESULT_COUNT }, (_, i) => {
    const price = 100 + i * 7.5;
    return {
      ...base,
      id: 9000 + i,
      symbol: i === SCROLL_RESULT_COUNT - 1 ? "JIOFIN" : `SCROLL${String(i + 1).padStart(2, "0")}`,
      name: `Scroll Fixture ${i + 1}`,
      confidence: 95 - (i % 40),
      last_close: price + 4,
      day_change_pct: i % 2 === 0 ? 1.25 : -0.75,
      start_price: price,
      end_price: price + 4,
      breakout_level: price + 5,
      target: price + 12,
      stop: price - 3,
    };
  });
}

const scrollSummary = {
  ...summary,
  patterns: SCROLL_RESULT_COUNT,
  in_view: SCROLL_RESULT_COUNT,
  confirmed: SCROLL_RESULT_COUNT,
  bullish: SCROLL_RESULT_COUNT,
  bearish: 0,
};

function scrollJson(body: unknown) {
  return {
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(body),
  };
}

/**
 * Host-agnostic chart-pattern mocks (the dev server may proxy `/api` from
 * localhost:5173 or point at localhost:8765). Registered after the shared
 * helpers so they win for this describe.
 */
async function setupScrollPatternMocks(page: Page): Promise<void> {
  const items = scrollHits();
  await page.route(/\/api\/auth\/me(\?|$)/, (route) => route.fulfill(scrollJson(testUser)));
  await page.route(/\/api\/chart-patterns\/timeframes/, (route) =>
    route.fulfill(
      scrollJson({
        timeframes: SCROLL_TF_IDS.map((id, index) => ({
          id,
          label: id,
          minutes: (index + 1) * 5,
          native: `minutes/${(index + 1) * 5}`,
          source_tf: null,
          max_lookback_days: 730,
          min_bars: 60,
        })),
      }),
    ),
  );
  await page.route(/\/api\/chart-patterns\/universes/, (route) =>
    route.fulfill(scrollJson(mockUniverses)),
  );
  await page.route(/\/api\/chart-patterns\/patterns/, (route) =>
    route.fulfill(scrollJson(mockPatterns)),
  );
  await page.route(/\/api\/chart-patterns\/summary/, (route) =>
    route.fulfill(scrollJson(scrollSummary)),
  );
  await page.route(/\/api\/chart-patterns\/jobs/, (route) =>
    route.fulfill(scrollJson({ jobs: [] })),
  );
  await page.route(/\/api\/chart-patterns\/results/, (route) => {
    if (new URL(route.request().url()).pathname.endsWith("/stream")) {
      return route.abort();
    }
    return route.fulfill(
      scrollJson({
        items,
        total: items.length,
        summary: scrollSummary,
        data_through: scrollSummary.data_through,
      }),
    );
  });
  await page.route(/\/api\/chart-patterns\/matrix/, (route) =>
    route.fulfill(
      scrollJson({
        universe: "nifty500",
        timeframes: SCROLL_TF_IDS,
        data_through: scrollSummary.data_through,
        rows: items.map((hit) => ({
          symbol: hit.symbol,
          name: hit.name,
          ltp: hit.last_close,
          day_change_pct: hit.day_change_pct,
          timeframes: Object.fromEntries(
            SCROLL_TF_IDS.map((tf) => [
              tf,
              {
                direction: hit.direction,
                status: hit.status,
                count: 1,
                confidence: hit.confidence,
                patterns: [hit.pattern_name],
                best_id: hit.id,
              },
            ]),
          ),
          hits: [hit],
          best: hit,
          hit_count: 1,
        })),
      }),
    ),
  );
  await page.route(/\/api\/chart-patterns\/market-status/, (route) =>
    route.fulfill(scrollJson({ open: false, holiday: false })),
  );
  await page.route(/\/api\/chart-patterns\/watch\/setups/, (route) =>
    route.fulfill(scrollJson({ setups: [] })),
  );
  await page.route(/\/api\/chart-patterns\/watch/, (route) =>
    route.fulfill(scrollJson({ items: [], total: 0 })),
  );
}

async function expectVerticalOverflow(region: Locator): Promise<void> {
  await expect(region).toBeVisible();
  expect(
    await region.evaluate((el) => getComputedStyle(el).overflowY),
  ).toBe("auto");
  await expect
    .poll(
      async () =>
        region.evaluate((el) => el.scrollHeight > el.clientHeight + 1),
      { message: "region must expose vertical overflow", timeout: 10_000 },
    )
    .toBe(true);
}

async function scrollToLastRow(region: Locator, rows: Locator): Promise<void> {
  await region.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect
    .poll(async () => region.evaluate((el) => el.scrollTop), { timeout: 10_000 })
    .toBeGreaterThan(0);
  await expect(rows.last()).toBeInViewport();
}

async function expectNoPageScroll(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    viewport: window.innerHeight,
    document: document.scrollingElement?.scrollHeight ?? 0,
  }));
  expect(metrics.document).toBeLessThanOrEqual(metrics.viewport + 1);
}

async function expectHeaderPinned(region: Locator): Promise<void> {
  expect(
    await region.evaluate((el) => {
      const header = el.querySelector("thead th");
      if (!header) return false;
      return Math.abs(header.getBoundingClientRect().top - el.getBoundingClientRect().top) <= 2;
    }),
  ).toBe(true);
}

test.describe("Patterns results scrolling", () => {
  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await setupScrollPatternMocks(page);
  });

  test("desktop matrix and list scroll vertically to the last row", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto("/patterns");

    const matrix = page.getByTestId("patterns-matrix-scroll-region");
    await expect(matrix).toHaveAttribute("role", "region");
    await expect(matrix).toHaveAttribute("tabindex", "0");
    await expect(matrix).toHaveAttribute("data-scroll", "vertical");
    await expect(matrix).toHaveAttribute("aria-label", /scroll vertically/i);
    await expect(page.locator('[data-testid^="patterns-matrix-row-"]')).toHaveCount(
      SCROLL_RESULT_COUNT,
    );
    await expectVerticalOverflow(matrix);
    await scrollToLastRow(matrix, page.locator('[data-testid^="patterns-matrix-row-"]'));
    await expectHeaderPinned(matrix);
    await expectNoPageScroll(page);

    await page.getByRole("button", { name: "List" }).click();
    const list = page.getByTestId("patterns-list-scroll-region");
    await expect(list).toHaveAttribute("role", "region");
    await expect(list).toHaveAttribute("data-scroll", "vertical");
    await expect(list).toHaveAttribute("aria-label", /scroll vertically/i);
    await expect(page.locator('[data-testid^="patterns-list-row-"]')).toHaveCount(
      SCROLL_RESULT_COUNT,
    );
    await expectVerticalOverflow(list);
    await scrollToLastRow(list, page.locator('[data-testid^="patterns-list-row-"]'));
    await expectHeaderPinned(list);
    await expectNoPageScroll(page);
  });

    test("a wide matrix still scrolls sideways without widening the page", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.goto(`/patterns?${SCROLL_TF_QS}`);

    const matrix = page.getByTestId("patterns-matrix-scroll-region");
    await expect(page.locator('[data-testid^="patterns-matrix-row-"]')).toHaveCount(
      SCROLL_RESULT_COUNT,
    );
    const widths = await matrix.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(widths.scrollWidth).toBeGreaterThan(widths.clientWidth + 1);

    await matrix.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await expect
      .poll(async () => matrix.evaluate((el) => el.scrollLeft), { timeout: 10_000 })
      .toBeGreaterThan(0);
    expect(
      await matrix.evaluate((el) => {
        const first = el.querySelector("thead th");
        return first
          ? Math.abs(first.getBoundingClientRect().left - el.getBoundingClientRect().left) <= 2
          : false;
      }),
    ).toBe(true);
    expect(
      await page.evaluate(() => document.scrollingElement?.scrollWidth ?? 0),
    ).toBeLessThanOrEqual(1000 + 1);
  });
});

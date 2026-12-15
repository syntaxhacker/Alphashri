import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  setupApiMocks,
  setupMarketSnapshotMocks,
  setupUserConfigMocks,
  setupHomeConfigMocks,
  loginAsTestUser,
  mockOptionDockUnderlying,
} from "../mocks/apiResponses";
import { setupHomeNetworkMocks, setupHomePatternMocks } from "../mocks/homeDeskFixtures";
import { apiRoute } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";
import { setupNewsMocks } from "./helpers/newsHelpers";

/**
 * Global Spotlight (app-shell Cmd/Ctrl+K), mounted by `GlobalSpotlightHost`
 * above the routed page. Hotkey only in v1 — there is no trigger button.
 *
 * Contract testids (shared with the Market panel palette):
 * `spotlight-palette`, `spotlight-input`, `spotlight-result-list`,
 * `spotlight-row` (+ `data-kind=page|action|stock|sector|theme|...` and
 * `aria-selected`), `spotlight-footer` (carries the universe label),
 * `spotlight-row-title`, `spotlight-kind-chip`.
 *
 * The host builds its index from the hub snapshot (India rows for the
 * default universe, USA rows after the universe action) plus static
 * page/action items, so pages need no network mock.
 *
 * Both shared-testid behaviours are asserted specifically, not probed:
 *  - On the Market route the host defers the chord to the panel's registered
 *    opener, so the palette that opens is the market palette: its index has
 *    no page/action rows, its empty query shows the Recent/Stocks/Sectors/
 *    Themes/Indices groups, and a Finance pick applies in place (URL
 *    unchanged).
 *  - A stock pick from the global palette opens the chart dock in place
 *    (`symbol-dock` + `patterns-chart-dock` + painted chart canvas) and
 *    never navigates to `/chart/<symbol>` at desktop width.
 *
 * Pending-patch transport (tests 7-10): a market-kind pick made from Home
 * (no panel mounted) is stamped with the host universe and stored in
 * sessionStorage by `handleMarketItem`, then consumed exactly once by the
 * panel after navigation (`takePendingSpotlightPatch`). Test 10 pins the
 * G05e precedence ruling: an explicit `?sector=` URL replaces sectors and
 * the stamped pending patch is dropped (still consumed/cleared).
 *
 * Mock stacks mirror spotlight-search.spec.ts (snapshot rows, themes,
 * pattern lookup) and home-desk.spec.ts (Home network/config/news mocks),
 * with the snapshot mock registered last so its per-universe rows win over
 * the Home desk fixture handler.
 */
const INDIA_SYMBOLS = ["HDFCBANK", "SBIN", "BAJFINANCE", "RELIANCE", "ONGC", "TATAPOWER"];
const FINANCE_SYMBOLS = ["HDFCBANK", "SBIN", "BAJFINANCE"];
const ENERGY_SYMBOLS = ["RELIANCE", "ONGC", "TATAPOWER"];

const INDIA_ROWS = [
  { symbol: "HDFCBANK", name: "HDFC Bank", sector: "Finance", exchange: "NSE", close: 1680.5, change: 0.8, relative_volume: 1.3, market_cap_cr: 1250000, cap_tier: "large", rsi: 55, adx: 24, pos_52w: 0.68, fno: true, etf: false, sma20: 1640, sma50: 1600, sma200: 1520, above_sma20: true, above_sma50: true, above_sma200: true, sma_count: 3 },
  { symbol: "SBIN", name: "State Bank of India", sector: "Finance", exchange: "NSE", close: 812.3, change: 1.1, relative_volume: 1.6, market_cap_cr: 725000, cap_tier: "large", rsi: 58, adx: 26, pos_52w: 0.74, fno: true, etf: false, sma20: 790, sma50: 770, sma200: 720, above_sma20: true, above_sma50: true, above_sma200: true, sma_count: 3 },
  { symbol: "BAJFINANCE", name: "Bajaj Finance Ltd", sector: "Finance", exchange: "NSE", close: 6850.0, change: -0.6, relative_volume: 0.9, market_cap_cr: 425000, cap_tier: "large", rsi: 49, adx: 21, pos_52w: 0.55, fno: true, etf: false, sma20: 6950, sma50: 6700, sma200: 6400, above_sma20: false, above_sma50: true, above_sma200: true, sma_count: 2 },
  { symbol: "RELIANCE", name: "Reliance Industries", sector: "Energy", exchange: "NSE", close: 1412.5, change: 1.2, relative_volume: 1.8, market_cap_cr: 1900000, cap_tier: "large", rsi: 62, adx: 28, pos_52w: 0.82, fno: true, etf: false, sma20: 1380, sma50: 1450, sma200: 1320, above_sma20: true, above_sma50: false, above_sma200: true, sma_count: 2 },
  { symbol: "ONGC", name: "Oil and Natural Gas Corporation", sector: "Energy", exchange: "NSE", close: 268.4, change: 0.5, relative_volume: 1.1, market_cap_cr: 338000, cap_tier: "large", rsi: 52, adx: 22, pos_52w: 0.61, fno: true, etf: false, sma20: 262, sma50: 258, sma200: 250, above_sma20: true, above_sma50: true, above_sma200: true, sma_count: 3 },
  { symbol: "TATAPOWER", name: "Tata Power Company", sector: "Energy", exchange: "NSE", close: 432.8, change: -1.4, relative_volume: 1.4, market_cap_cr: 138000, cap_tier: "large", rsi: 44, adx: 19, pos_52w: 0.48, fno: true, etf: false, sma20: 445, sma50: 430, sma200: 410, above_sma20: false, above_sma50: true, above_sma200: true, sma_count: 2 },
];

const USA_ROWS = [
  { symbol: "AAPL", name: "Apple Inc", sector: "Technology", exchange: "NASDAQ", close: 189.5, change: 0.8, relative_volume: 1.4, marketCapUsdB: 2950, cap_tier: "large", rsi: 61, adx: 26, sma20: 185, sma50: 180, sma200: 175, above_sma20: true, above_sma50: true, above_sma200: true, sma_count: 3, pos_52w: 0.87, fno: false, etf: false, currency: "USD" },
  { symbol: "MSFT", name: "Microsoft Corp", sector: "Technology", exchange: "NASDAQ", close: 415.2, change: -0.3, relative_volume: 1.0, marketCapUsdB: 3080, cap_tier: "large", rsi: 57, adx: 24, sma20: 420, sma50: 410, sma200: 400, above_sma20: false, above_sma50: true, above_sma200: true, sma_count: 2, pos_52w: 0.79, fno: false, etf: false, currency: "USD" },
  { symbol: "JPM", name: "JPMorgan Chase", sector: "Financials", exchange: "NYSE", close: 212.7, change: 1.1, relative_volume: 1.2, marketCapUsdB: 610, cap_tier: "large", rsi: 64, adx: 29, sma20: 210, sma50: 215, sma200: 200, above_sma20: true, above_sma50: false, above_sma200: true, sma_count: 2, pos_52w: 0.9, fno: false, etf: false, currency: "USD" },
  { symbol: "SPY", name: "SPDR S&P 500 ETF", sector: "ETF", exchange: "AMEX", close: 558.4, change: 0.4, relative_volume: 1.6, marketCapUsdB: 580, cap_tier: "large", rsi: 59, adx: 21, sma20: 550, sma50: 560, sma200: 540, above_sma20: true, above_sma50: false, above_sma200: true, sma_count: 2, pos_52w: 0.93, fno: false, etf: true, currency: "USD" },
];

const THEME_NAME = "PSU Majors";
const THEME_SLUG = "psu-majors";
const THEME_MEMBERS = ["ONGC", "SBIN"];

// The NIFTY 50 def: registry id/title are both "NIFTY" (indianMarketTree
// labels index leaves by id; the backend members payload labels it
// "NIFTY 50"). The chip carries the verbatim indexId.
const INDEX_ID = "NIFTY";
const INDEX_MEMBERS = ["HDFCBANK", "SBIN", "RELIANCE"];

// The Recent group renders only when at least one recent exists, so the
// market-route test seeds one prior stock pick (the exact snapshot shape
// `loadRecents` rebuilds) instead of asserting a group a fresh profile
// never shows.
const SEEDED_RECENT = {
  id: "stock:NSE:RELIANCE",
  kind: "stock",
  title: "Reliance Industries",
  symbol: "RELIANCE",
  exchange: "NSE",
  sector: "Energy",
  subtitle: "NSE · Energy",
  keywords: "reliance reliance industries nse energy",
};

// Daily candles for the dock chart endpoint (30 sessions ending 2026-12-01).
const DOCK_CANDLES = Array.from({ length: 30 }, (_, i) => {
  const day = new Date(Date.UTC(2026, 10, 2 + i)).toISOString().slice(0, 10);
  const base = 1400 + i * 3;
  return { t: `${day}T15:30:00+05:30`, o: base, h: base + 12, l: base - 9, c: base + 6, v: 100000 + i * 1000 };
});

/** India themes for the spotlight index (same shapes as spotlight-search.spec). */
async function mockSpotlightThemes(page: Page) {
  await page.route(apiRoute("sector/themes"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        themes: [
          {
            slug: THEME_SLUG,
            name: THEME_NAME,
            category: "PSU",
            description: "Public-sector majors",
            member_count: THEME_MEMBERS.length,
          },
        ],
      }),
    });
  });
  await page.route(apiRoute(`sector/themes/${THEME_SLUG}`), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        theme: { slug: THEME_SLUG, name: THEME_NAME, category: "PSU", member_count: THEME_MEMBERS.length },
        constituents: THEME_MEMBERS,
      }),
    });
  });
}

/**
 * Server long-tail search (`useSpotlightSearch` debounces ≥2-char queries to
 * GET /api/symbols/search). Unmocked, this leaks the real backend's full
 * instrument cache into the hermetic 6-row universe above: q=Finance returns
 * 10 real stocks that append ahead of the Sectors group and push the Finance
 * row past any fixed keyboard-step budget (and a backend outage would log
 * the searcher's console.warn into the strict console guard). Mirror the
 * backend contract over the mocked universe instead — substring match on
 * symbol/name/sector, exchange included so the merge dedupes by
 * symbol+exchange exactly as shipped.
 */
async function mockSpotlightServerSearch(page: Page) {
  await page.route(apiRoute("symbols/search"), async (route) => {
    const url = new URL(route.request().url());
    const rawQuery = url.searchParams.get("q") ?? "";
    const q = rawQuery.trim().toLowerCase();
    const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 10;
    const results = (
      q
        ? INDIA_ROWS.filter((row) =>
            `${row.symbol} ${row.name} ${row.sector}`.toLowerCase().includes(q),
          )
        : []
    )
      .slice(0, limit)
      .map((row) => ({
        symbol: row.symbol,
        name: row.name,
        exchange: row.exchange,
        sector: row.sector,
      }));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ results, query: rawQuery, total: results.length, source: "local" }),
    });
  });
}

/** PATTERNS column lookup — without this the Market grid logs a 401 per page. */
async function mockPatternLookup(page: Page) {
  await page.route(apiRoute("chart-patterns/patterns/lookup"), async (route) => {
    const raw = route.request().postData();
    const body = raw ? (JSON.parse(raw) as { symbols?: string[] }) : { symbols: [] };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        timeframe: "1D",
        session: "2026-11-16",
        source: "stored",
        data_through: "2026-11-14",
        items: (body.symbols ?? []).map((symbol) => ({ symbol, count: 0, patterns: [] })),
      }),
    });
  });
}

/**
 * Index members for the NIFTY def — the panel's loader calls
 * GET /api/chart-patterns/index/{id}/members (`fetchIndexMembers`, shape
 * `{index,label,count,symbols}`); without it the applied indexId fails
 * closed to zero rows.
 */
async function mockIndexMembers(page: Page) {
  await page.route(apiRoute(`chart-patterns/index/${INDEX_ID}/members`), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        index: INDEX_ID,
        label: "NIFTY 50",
        count: INDEX_MEMBERS.length,
        symbols: INDEX_MEMBERS,
      }),
    });
  });
}

/**
 * Dock data so the RELIANCE dock paints a real canvas under the strict
 * console guard instead of erroring on unmocked endpoints:
 *  - chart candles (`fetchSymbolChart` → GET /symbol/{symbol}/chart);
 *  - the LevelBook read (`useLevelBook` → GET /levels/{symbol}; an empty
 *    levels array is the proven minimal payload — ui-a-plus-matrix.spec);
 *  - the implied-move underlying read (`useImpliedMove` →
 *    GET /options/underlying/{symbol}) answered non-F&O so it resolves to
 *    "no implied move" without a chain fetch.
 */
async function mockDockChartData(page: Page) {
  await page.route(apiRoute("chart-patterns/symbol/RELIANCE/chart**"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        symbol: "RELIANCE",
        timeframe: "1D",
        candles: DOCK_CANDLES,
        overlays: [],
        hits: [],
        indicators: null,
        sr_zones: [],
      }),
    });
  });
  await page.route(apiRoute("levels/[^/]+"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        schema_version: 1,
        symbol: "RELIANCE",
        timeframe: "1D",
        as_of: "2026-12-01",
        spot: 1412.5,
        sources: ["session"],
        levels: [],
      }),
    });
  });
  await page.route(apiRoute("options/underlying/RELIANCE"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...mockOptionDockUnderlying,
        symbol: "RELIANCE",
        fno: false,
        expiries: [],
        default_expiry: null,
      }),
    });
  });
}

async function setupMocks(page: Page) {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupUserConfigMocks(page);
  await setupNewsMocks(page);
  await setupHomeConfigMocks(page);
  await setupHomeNetworkMocks(page);
  await setupHomePatternMocks(page);
  // Registered after the Home desk network mocks so this per-universe
  // snapshot handler wins for `market/snapshot` (later routes take priority).
  await setupMarketSnapshotMocks(page, {
    rows: INDIA_ROWS,
    universeRows: { us: USA_ROWS, usa: USA_ROWS },
    recomputeFacets: true,
    recomputeAggregates: true,
  });
  await mockSpotlightThemes(page);
  await mockSpotlightServerSearch(page);
  await mockPatternLookup(page);
  await mockIndexMembers(page);
  await mockDockChartData(page);
}

const palette = (page: Page) => page.getByTestId("spotlight-palette");
const paletteInput = (page: Page) => page.getByTestId("spotlight-input");
const spotlightRows = (page: Page) => page.getByTestId("spotlight-row");
const rowByKind = (page: Page, kind: string) =>
  page.locator(`[data-testid="spotlight-row"][data-kind="${kind}"]`);
const marketRow = (page: Page, symbol: string) => page.getByTestId(`market-row-${symbol}`);

async function openPaletteViaHotkey(page: Page) {
  await page.keyboard.press("ControlOrMeta+K");
  await expect(palette(page), "exactly one palette").toHaveCount(1);
  await expect(paletteInput(page)).toBeVisible();
  await expect(paletteInput(page)).toBeFocused();
}

async function gotoHome(page: Page) {
  await page.goto("/home");
  await expect(page.getByTestId("home-page")).toBeVisible();
  await expect(page.getByTestId("home-view-monitor")).toBeVisible();
}

async function gotoMarket(page: Page) {
  await page.goto("/screener/market");
  await expect(page.getByTestId("market-screener")).toBeVisible();
  await expect(marketRow(page, "RELIANCE")).toBeVisible();
  await expect(page.getByTestId("market-result-count")).toContainText(`6 / ${INDIA_SYMBOLS.length}`);
}


/**
 * Step the flat selection forward until `row` carries aria-selected=true.
 * Each press is confirmed by the selected row actually moving (not by a
 * fixed wait for the target), and the step budget covers legitimate flat
 * positions: the server long tail can append up to 10 stock/etf rows ahead
 * of the sector/theme/index groups on top of the per-group local caps, so
 * a small fixed step count under-counts by design.
 */
async function selectRowByKeyboard(input: Locator, row: Locator) {
  const selectedRowId = () =>
    input
      .page()
      .locator('[data-testid="spotlight-row"][aria-selected="true"]')
      .first()
      .getAttribute("id")
      .catch(() => null);
  for (let step = 0; step < 40; step += 1) {
    if ((await row.getAttribute("aria-selected")) === "true") return;
    const before = await selectedRowId();
    await input.press("ArrowDown");
    try {
      await expect
        .poll(
          async () => {
            if ((await row.getAttribute("aria-selected")) === "true") return true;
            return (await selectedRowId()) !== before;
          },
          { timeout: 2000 },
        )
        .toBe(true);
    } catch {
      // Selection did not visibly move yet — loop top rechecks the target
      // before pressing again, so a slow frame cannot skip past it unseen.
    }
  }
  await expect(row).toHaveAttribute("aria-selected", "true");
}

test.describe("Global Spotlight (app-shell Cmd/Ctrl+K)", () => {
  let consoleErrors: string[];

  test.beforeEach(async ({ page }) => {
    consoleErrors = collectConsoleErrors(page);
    await setupMocks(page);
  });

  test.afterEach(() => {
    expect(consoleErrors).toEqual([]);
  });

  test("1. on Home, Cmd/Ctrl+K opens the palette once, Pages group visible, input focused", async ({ page }) => {
    await gotoHome(page);
    // v1 contract: hotkey only, no trigger button anywhere in the shell.
    await expect(page.getByTestId("spotlight-trigger")).toHaveCount(0);
    await expect(palette(page)).toHaveCount(0);

    await openPaletteViaHotkey(page);

    await expect(page.getByTestId("spotlight-result-list")).toBeVisible();
    await expect(palette(page).getByText("Pages", { exact: true })).toBeVisible();

    const pageRows = rowByKind(page, "page");
    const homeRow = pageRows.filter({ hasText: "Home" });
    await expect(homeRow).toBeVisible();
    await expect(homeRow.getByTestId("spotlight-row-title")).toHaveText("Home");
    await expect(homeRow.getByTestId("spotlight-kind-chip")).toHaveText("Page");

    const marketPageRow = pageRows.filter({ hasText: "Market" });
    await expect(marketPageRow).toBeVisible();
    await expect(marketPageRow.getByTestId("spotlight-row-title")).toHaveText("Market");
    await expect(marketPageRow.getByTestId("spotlight-kind-chip")).toHaveText("Page");

    // Empty query pre-selects exactly the first flat item.
    await expect
      .poll(() => page.locator('[data-testid="spotlight-row"][aria-selected="true"]').count())
      .toBe(1);
  });

  test("2. typing 'market' selects the Market page row and Enter lands on /screener/market", async ({ page }) => {
    await gotoHome(page);
    await openPaletteViaHotkey(page);

    const input = paletteInput(page);
    await input.fill("market");

    const firstRow = spotlightRows(page).first();
    await expect(firstRow).toHaveAttribute("data-kind", "page");
    await expect(firstRow).toHaveAttribute("aria-selected", "true");
    await expect(firstRow.getByTestId("spotlight-row-title")).toHaveText("Market");

    await input.press("Enter");

    await expect(palette(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/screener\/market(?:\?.*)?$/);
    await expect(page.getByTestId("market-screener")).toBeVisible();
    await expect(marketRow(page, "RELIANCE")).toBeVisible();
  });

  test("3. on the Market route Cmd/Ctrl+K opens the market palette specifically and applies Finance in place (URL unchanged)", async ({ page }) => {
    // Seed one prior pick so the Recent group exists (see SEEDED_RECENT).
    await page.addInitScript((recent) => {
      localStorage.setItem("spotlight.recents.v1.india", JSON.stringify([recent]));
    }, SEEDED_RECENT);
    await gotoMarket(page);
    const urlBefore = page.url();

    // The market palette owns a trigger (the global host has none in v1 —
    // test 1 asserts its absence on Home); the chord must delegate to it.
    const trigger = page.getByTestId("spotlight-trigger");
    await expect(trigger).toBeVisible();
    await expect(trigger).toContainText("⌘K");

    await page.keyboard.press("ControlOrMeta+K");
    await expect(palette(page), "exactly one palette on the Market route").toHaveCount(1);
    await expect(paletteInput(page)).toBeFocused();

    // Specifically the market palette: no page/action rows in its index,
    // and the empty query shows its five groups once the index builds.
    for (const group of ["Recent", "Stocks", "Sectors", "Themes", "Indices"]) {
      await expect(palette(page).getByText(group, { exact: true }), group).toBeVisible();
    }
    await expect(rowByKind(page, "page"), "no page rows in the market index").toHaveCount(0);
    await expect(rowByKind(page, "action"), "no action rows in the market index").toHaveCount(0);
    await expect(rowByKind(page, "stock").filter({ hasText: "Reliance Industries" })).toBeVisible();

    const input = paletteInput(page);
    await input.fill("Finance");
    const sectorRow = rowByKind(page, "sector").filter({ hasText: "Finance" });
    await expect(sectorRow).toBeVisible();
    await expect(sectorRow.getByTestId("spotlight-row-title")).toHaveText("Finance");

    await selectRowByKeyboard(input, sectorRow);
    await input.press("Enter");

    await expect(palette(page)).toHaveCount(0);
    // Sector apply happens in place: byte-identical URL, chip shown, grid
    // narrowed to the Finance members.
    expect(page.url()).toBe(urlBefore);
    const chip = page.getByTestId("market-filter-chip-sector:Finance");
    await expect(chip.first()).toBeVisible();
    await expect(chip.first()).toContainText("Sector: Finance");
    for (const symbol of FINANCE_SYMBOLS) {
      await expect(marketRow(page, symbol), symbol).toBeVisible();
    }
    for (const symbol of INDIA_SYMBOLS.filter((s) => !FINANCE_SYMBOLS.includes(s))) {
      await expect(marketRow(page, symbol), symbol).toHaveCount(0);
    }
    await expect(page.getByTestId("market-result-count")).toContainText(
      `${FINANCE_SYMBOLS.length} / ${INDIA_SYMBOLS.length}`,
    );
  });

  test("4. typing RELIANCE and Enter opens the chart dock in place, canvas painted (no /chart navigation)", async ({ page }) => {
    await gotoHome(page);
    await openPaletteViaHotkey(page);

    const input = paletteInput(page);
    await input.fill("RELIANCE");

    const firstRow = spotlightRows(page).first();
    await expect(firstRow).toHaveAttribute("data-kind", "stock");
    await expect(firstRow).toHaveAttribute("aria-selected", "true");
    await expect(firstRow.getByTestId("spotlight-row-title")).toHaveText("Reliance Industries");

    await input.press("Enter");

    await expect(palette(page)).toHaveCount(0);
    // Specifically the dock: still on Home, dock + chart dock visible with
    // the symbol, and the chart canvas actually painted (non-zero box).
    await expect(page).toHaveURL(/\/home$/);
    const dock = page.getByTestId("symbol-dock");
    await expect(dock).toBeVisible();
    await expect(dock).toContainText("RELIANCE");
    await expect(dock.getByTestId("patterns-chart-dock")).toBeVisible();
    const canvas = page.getByTestId("patterns-tv-chart").locator("canvas").first();
    await expect
      .poll(
        async () => {
          const box = await canvas.boundingBox().catch(() => null);
          return box && box.width > 0 && box.height > 0 ? 1 : 0;
        },
        { timeout: 15000 },
      )
      .toBe(1);
  });

  test("5. Esc closes without applying and focus returns to the invoker, no navigation", async ({ page }) => {
    await gotoHome(page);

    const invoker = page.getByTestId("home-view-monitor");
    await invoker.focus();
    await expect(invoker).toBeFocused();

    await page.keyboard.press("ControlOrMeta+K");
    await expect(palette(page)).toHaveCount(1);
    await expect(paletteInput(page)).toBeFocused();

    const input = paletteInput(page);
    await input.fill("RELIANCE");
    await expect(rowByKind(page, "stock").filter({ hasText: "Reliance Industries" })).toBeVisible();

    await input.press("Escape");

    await expect(palette(page)).toHaveCount(0);
    await expect(invoker).toBeFocused();
    await expect(page).toHaveURL(/\/home$/);
    await expect(page.getByTestId("symbol-dock")).toHaveCount(0);
  });

  test("6. 'Switch search universe to USA' action switches the footer and index to USA (no Themes group)", async ({ page }) => {
    await gotoHome(page);
    await openPaletteViaHotkey(page);

    const footer = page.getByTestId("spotlight-footer");
    await expect(footer).toContainText("India");

    const input = paletteInput(page);
    await input.fill("universe");

    const actionRow = rowByKind(page, "action").filter({
      hasText: "Switch search universe to USA",
    });
    await expect(actionRow).toBeVisible();
    await expect(actionRow.getByTestId("spotlight-row-title")).toHaveText(
      "Switch search universe to USA",
    );
    await expect(actionRow).toHaveAttribute("aria-selected", "true");

    await input.press("Enter");

    // Applying may close the palette or keep it open on the rebuilt index;
    // either way the footer must read USA once the switch lands.
    try {
      await expect(footer).toContainText("USA", { timeout: 3000 });
    } catch {
      await page.keyboard.press("ControlOrMeta+K");
      await expect(palette(page)).toHaveCount(1);
      await expect(paletteInput(page)).toBeFocused();
      await expect(footer).toContainText("USA");
    }

    // Empty query on the USA index: no Themes group, no India theme/stock rows.
    await paletteInput(page).fill("");
    await expect(palette(page).getByText("Themes", { exact: true })).toHaveCount(0);
    await expect(rowByKind(page, "theme")).toHaveCount(0);
    await expect(palette(page)).not.toContainText(THEME_NAME);
    await expect(rowByKind(page, "stock").filter({ hasText: "Reliance Industries" })).toHaveCount(0);

    await paletteInput(page).fill("apple");
    const aaplRow = rowByKind(page, "stock").filter({ hasText: "Apple" });
    await expect(aaplRow).toBeVisible();
    await expect(aaplRow.getByTestId("spotlight-row-title")).toHaveText("Apple Inc");
    await expect(aaplRow).toHaveAttribute("aria-label", /AAPL/);
    await expect(rowByKind(page, "theme")).toHaveCount(0);
  });

  test("7. G05 pending patch: Finance sector picked on Home lands on /screener/market applied, patch consumed", async ({ page }) => {
    await gotoHome(page);
    await openPaletteViaHotkey(page);

    const input = paletteInput(page);
    await input.fill("Finance");
    const sectorRow = rowByKind(page, "sector").filter({ hasText: "Finance" });
    await expect(sectorRow).toBeVisible();
    await expect(sectorRow.getByTestId("spotlight-row-title")).toHaveText("Finance");

    await selectRowByKeyboard(input, sectorRow);
    await input.press("Enter");

    // No panel was mounted on Home, so the host stores the stamped pending
    // patch and navigates; the panel consumes it exactly once on mount.
    await expect(page).toHaveURL(/\/screener\/market$/);
    await expect(page.getByTestId("market-screener")).toBeVisible();
    const chip = page.getByTestId("market-filter-chip-sector:Finance");
    await expect(chip.first()).toBeVisible();
    await expect(chip.first()).toContainText("Sector: Finance");
    for (const symbol of FINANCE_SYMBOLS) {
      await expect(marketRow(page, symbol), symbol).toBeVisible();
    }
    for (const symbol of INDIA_SYMBOLS.filter((s) => !FINANCE_SYMBOLS.includes(s))) {
      await expect(marketRow(page, symbol), symbol).toHaveCount(0);
    }
    await expect(page.getByTestId("market-result-count")).toContainText(
      `${FINANCE_SYMBOLS.length} / ${INDIA_SYMBOLS.length}`,
    );
    // One-shot: the stored patch is cleared on take (key from the host).
    const pending = await page.evaluate(() =>
      sessionStorage.getItem("spotlight.pendingPatch.v1"),
    );
    expect(pending).toBeNull();
  });

  test("8. G05 pending patch: PSU Majors theme picked on Home lands on /screener/market with the theme applied", async ({ page }) => {
    // Narrow width (900px, as in the edge spec): below 1024px the panel
    // renders the full chip band, so the theme chip is assertable by
    // testid; the Home palette is unaffected.
    await page.setViewportSize({ width: 900, height: 900 });
    await gotoHome(page);
    await openPaletteViaHotkey(page);

    const input = paletteInput(page);
    await input.fill(THEME_NAME);
    const themeRow = rowByKind(page, "theme").filter({ hasText: THEME_NAME });
    await expect(themeRow).toBeVisible();
    await expect(themeRow.getByTestId("spotlight-row-title")).toHaveText(THEME_NAME);

    await selectRowByKeyboard(input, themeRow);
    await input.press("Enter");

    await expect(page).toHaveURL(/\/screener\/market$/);
    await expect(page.getByTestId("market-screener")).toBeVisible();
    const chip = page.getByTestId(`market-filter-chip-theme:${THEME_NAME}`);
    await expect(chip).toBeVisible();
    await expect(chip).toContainText(`Theme: ${THEME_NAME}`);
    for (const symbol of THEME_MEMBERS) {
      await expect(marketRow(page, symbol), symbol).toBeVisible();
    }
    for (const symbol of INDIA_SYMBOLS.filter((s) => !THEME_MEMBERS.includes(s))) {
      await expect(marketRow(page, symbol), symbol).toHaveCount(0);
    }
    await expect(page.getByTestId("market-result-count")).toContainText(
      `${THEME_MEMBERS.length} / ${INDIA_SYMBOLS.length}`,
    );
  });

  test("9. G05 pending patch: NIFTY index picked on Home lands on /screener/market with the index applied", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await gotoHome(page);
    await openPaletteViaHotkey(page);

    const input = paletteInput(page);
    await input.fill("NIFTY");
    // The NIFTY 50 def row, addressed by its stable option id (the registry
    // title is the bare id "NIFTY" — see INDEX_ID above).
    const indexRow = page.locator('[data-testid="spotlight-row"][id="spotlight-option-index:NIFTY"]');
    await expect(indexRow).toBeVisible();
    await expect(indexRow).toHaveAttribute("data-kind", "index");
    await expect(indexRow.getByTestId("spotlight-row-title")).toHaveText("NIFTY");

    await selectRowByKeyboard(input, indexRow);
    await input.press("Enter");

    await expect(page).toHaveURL(/\/screener\/market$/);
    await expect(page.getByTestId("market-screener")).toBeVisible();
    const chip = page.getByTestId(`market-filter-chip-index:${INDEX_ID}`);
    await expect(chip).toBeVisible();
    await expect(chip).toContainText(`Index: ${INDEX_ID}`);
    for (const symbol of INDEX_MEMBERS) {
      await expect(marketRow(page, symbol), symbol).toBeVisible();
    }
    for (const symbol of INDIA_SYMBOLS.filter((s) => !INDEX_MEMBERS.includes(s))) {
      await expect(marketRow(page, symbol), symbol).toHaveCount(0);
    }
    await expect(page.getByTestId("market-result-count")).toContainText(
      `${INDEX_MEMBERS.length} / ${INDIA_SYMBOLS.length}`,
    );
  });

  test("10. G05e precedence: ?sector=Energy URL wins over stamped Finance pending patch (patch still cleared); without ?sector= the same seed applies Finance (control)", async ({ page }) => {
    // Seed the exact stored shape `storePendingSpotlightPatch` writes for a
    // Finance sector pick stamped india in GlobalSpotlightHost:
    // {type:"sectors",sectors:["Finance"],universe:"india"} under
    // "spotlight.pendingPatch.v1". Registered ONCE via addInitScript, so it
    // re-runs on EVERY navigation: the panel's one-shot take clears the key
    // after the first goto, and the init script re-seeds it for the second.
    // That is why the order below is control (no ?sector=) FIRST, then the
    // URL case — one registration serves both legibly.
    const seededPatch = JSON.stringify({
      type: "sectors",
      sectors: ["Finance"],
      universe: "india",
    });
    await page.addInitScript((patchJson) => {
      sessionStorage.setItem("spotlight.pendingPatch.v1", patchJson);
    }, seededPatch);

    // Control (proves the seed shape is valid, non-vacuous): without
    // ?sector=, the stamped Finance patch DOES apply — chip, grid, and
    // one-shot clear exactly as in test 7.
    await page.goto("/screener/market");
    await expect(page.getByTestId("market-screener")).toBeVisible();
    const financeChip = page.getByTestId("market-filter-chip-sector:Finance");
    await expect(financeChip.first()).toBeVisible();
    await expect(financeChip.first()).toContainText("Sector: Finance");
    for (const symbol of FINANCE_SYMBOLS) {
      await expect(marketRow(page, symbol), symbol).toBeVisible();
    }
    for (const symbol of ENERGY_SYMBOLS) {
      await expect(marketRow(page, symbol), symbol).toHaveCount(0);
    }
    await expect(page.getByTestId("market-result-count")).toContainText(
      `${FINANCE_SYMBOLS.length} / ${INDIA_SYMBOLS.length}`,
    );
    expect(
      await page.evaluate(() => sessionStorage.getItem("spotlight.pendingPatch.v1")),
    ).toBeNull();

    // G05e case: the init script has re-seeded the same stamped Finance
    // patch for this navigation, but the explicit ?sector=Energy URL
    // replaces sectors — Energy only, Finance chip/grid absent, and the
    // patch is still consumed/cleared by the one-shot take.
    await page.goto("/screener/market?sector=Energy");
    await expect(page).toHaveURL(/\/screener\/market\?sector=Energy$/);
    await expect(page.getByTestId("market-screener")).toBeVisible();
    const energyChip = page.getByTestId("market-filter-chip-sector:Energy");
    await expect(energyChip.first()).toBeVisible();
    await expect(energyChip.first()).toContainText("Sector: Energy");
    await expect(page.getByTestId("market-filter-chip-sector:Finance")).toHaveCount(0);
    for (const symbol of ENERGY_SYMBOLS) {
      await expect(marketRow(page, symbol), symbol).toBeVisible();
    }
    for (const symbol of FINANCE_SYMBOLS) {
      await expect(marketRow(page, symbol), symbol).toHaveCount(0);
    }
    await expect(page.getByTestId("market-result-count")).toContainText(
      `${ENERGY_SYMBOLS.length} / ${INDIA_SYMBOLS.length}`,
    );
    expect(
      await page.evaluate(() => sessionStorage.getItem("spotlight.pendingPatch.v1")),
    ).toBeNull();
  });
});

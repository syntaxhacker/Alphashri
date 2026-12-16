import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  setupApiMocks,
  setupMarketSnapshotMocks,
  setupUserConfigMocks,
  loginAsTestUser,
} from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";

/**
 * Integrated Spotlight (Cmd/Ctrl+K) on the Market screener (`/?tab=market`).
 *
 * Contract testids: `spotlight-trigger`, `spotlight-palette`,
 * `spotlight-input`, `spotlight-result-list`, `spotlight-row` (+
 * `aria-selected`, `data-kind`). Panel effects are asserted through the
 * panel's own surfaces: `market-search` (symbol apply sets the panel search
 * query), `market-filter-chip-sector:<name>` (sector apply; themes get no
 * chip in `buildMarketFilterChips`, so a theme apply is asserted through the
 * narrowed grid + `market-result-count`), and `market-row-<symbol>`.
 *
 * Mock universe is minimal and deterministic: 6 stocks over 2 sectors
 * (Finance x3, Energy x3) served through the shared snapshot mock helper,
 * plus 1 theme (`PSU Majors`, members ONGC + SBIN) served from the real
 * `/api/sector/themes` + `/api/sector/themes/{slug}` shapes the panel's
 * spotlight theme loader reads.
 */
const MARKET_PATH = "/?tab=market";
const FINANCE_SYMBOLS = ["HDFCBANK", "SBIN", "BAJFINANCE"];
const ENERGY_SYMBOLS = ["RELIANCE", "ONGC", "TATAPOWER"];
const ALL_SYMBOLS = [...FINANCE_SYMBOLS, ...ENERGY_SYMBOLS];
const THEME_NAME = "PSU Majors";
const THEME_SLUG = "psu-majors";
const THEME_MEMBERS = ["ONGC", "SBIN"];

// Snapshot rows mirror the home-desk fixture shape (same fields the shared
// mock helper filters on); `exchange` feeds the spotlight row subtitle.
const SNAPSHOT_ROWS = [
  { symbol: "HDFCBANK", name: "HDFC Bank", sector: "Finance", exchange: "NSE", close: 1680.5, change: 0.8, relative_volume: 1.3, market_cap_cr: 1250000, cap_tier: "large", rsi: 55, adx: 24, pos_52w: 0.68, fno: true, etf: false, sma20: 1640, sma50: 1600, sma200: 1520, above_sma20: true, above_sma50: true, above_sma200: true, sma_count: 3 },
  { symbol: "SBIN", name: "State Bank of India", sector: "Finance", exchange: "NSE", close: 812.3, change: 1.1, relative_volume: 1.6, market_cap_cr: 725000, cap_tier: "large", rsi: 58, adx: 26, pos_52w: 0.74, fno: true, etf: false, sma20: 790, sma50: 770, sma200: 720, above_sma20: true, above_sma50: true, above_sma200: true, sma_count: 3 },
  { symbol: "BAJFINANCE", name: "Bajaj Finance Ltd", sector: "Finance", exchange: "NSE", close: 6850.0, change: -0.6, relative_volume: 0.9, market_cap_cr: 425000, cap_tier: "large", rsi: 49, adx: 21, pos_52w: 0.55, fno: true, etf: false, sma20: 6950, sma50: 6700, sma200: 6400, above_sma20: false, above_sma50: true, above_sma200: true, sma_count: 2 },
  { symbol: "RELIANCE", name: "Reliance Industries", sector: "Energy", exchange: "NSE", close: 1412.5, change: 1.2, relative_volume: 1.8, market_cap_cr: 1900000, cap_tier: "large", rsi: 62, adx: 28, pos_52w: 0.82, fno: true, etf: false, sma20: 1380, sma50: 1450, sma200: 1320, above_sma20: true, above_sma50: false, above_sma200: true, sma_count: 2 },
  { symbol: "ONGC", name: "Oil and Natural Gas Corporation", sector: "Energy", exchange: "NSE", close: 268.4, change: 0.5, relative_volume: 1.1, market_cap_cr: 338000, cap_tier: "large", rsi: 52, adx: 22, pos_52w: 0.61, fno: true, etf: false, sma20: 262, sma50: 258, sma200: 250, above_sma20: true, above_sma50: true, above_sma200: true, sma_count: 3 },
  { symbol: "TATAPOWER", name: "Tata Power Company", sector: "Energy", exchange: "NSE", close: 432.8, change: -1.4, relative_volume: 1.4, market_cap_cr: 138000, cap_tier: "large", rsi: 44, adx: 19, pos_52w: 0.48, fno: true, etf: false, sma20: 445, sma50: 430, sma200: 410, above_sma20: false, above_sma50: true, above_sma200: true, sma_count: 2 },
];

/**
 * Theme list + detail for the panel's spotlight loaders
 * (`fetchSpotlightThemes` reads `/api/sector/themes`; the member map adds
 * one `/api/sector/themes/{slug}` call per theme). List route registers
 * first so the detail route, registered later, wins for detail URLs.
 */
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

/** PATTERNS column lookup — without this the grid logs a 401 per page (see market-screener.spec). */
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

const palette = (page: Page) => page.getByTestId("spotlight-palette");
const paletteInput = (page: Page) => page.getByTestId("spotlight-input");
const spotlightRows = (page: Page) => page.getByTestId("spotlight-row");
const spotlightRowByKind = (page: Page, kind: string) =>
  page.locator(`[data-testid="spotlight-row"][data-kind="${kind}"]`);
const marketRow = (page: Page, symbol: string) => page.getByTestId(`market-row-${symbol}`);

async function openPaletteViaHotkey(page: Page) {
  await page.keyboard.press("ControlOrMeta+K");
  await expect(palette(page)).toBeVisible();
  await expect(paletteInput(page)).toBeFocused();
}

async function expectOnlyRows(page: Page, visible: string[]) {
  for (const symbol of visible) {
    await expect(marketRow(page, symbol), symbol).toBeVisible();
  }
  for (const symbol of ALL_SYMBOLS.filter((s) => !visible.includes(s))) {
    await expect(marketRow(page, symbol), symbol).toHaveCount(0);
  }
  await expect(page.getByTestId("market-result-count")).toContainText(`${visible.length} / ${ALL_SYMBOLS.length}`);
}

test.describe("Market screener Spotlight (Cmd/Ctrl+K)", () => {
  let consoleErrors: string[];

  test.beforeEach(async ({ page }) => {
    consoleErrors = collectConsoleErrors(page);
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await setupUserConfigMocks(page);
    await setupMarketSnapshotMocks(page, { rows: SNAPSHOT_ROWS, recomputeFacets: true });
    await mockSpotlightThemes(page);
    await mockPatternLookup(page);
    await page.goto(MARKET_PATH);
    await expect(page.getByTestId("market-screener")).toBeVisible();
    await expect(marketRow(page, "RELIANCE")).toBeVisible();
    await expect(page.getByTestId("market-result-count")).toContainText(`6 / ${ALL_SYMBOLS.length}`);
  });

  test.afterEach(() => {
    expect(consoleErrors).toEqual([]);
  });

  test("Cmd/Ctrl+K opens the palette on Market screener, input focused, groups present", async ({ page }) => {
    const trigger = page.getByTestId("spotlight-trigger");
    await expect(trigger).toBeVisible();
    await expect(trigger).toContainText("⌘K");
    await expect(palette(page)).toHaveCount(0);

    await openPaletteViaHotkey(page);

    await expect(page.getByTestId("spotlight-result-list")).toBeVisible();
    await expect(palette(page).getByText("Stocks", { exact: true })).toBeVisible();
    await expect(palette(page).getByText("Sectors", { exact: true })).toBeVisible();
    await expect(spotlightRowByKind(page, "stock").first()).toBeVisible();
    await expect(spotlightRowByKind(page, "sector").filter({ hasText: "Finance" })).toBeVisible();
    // Empty query pre-selects the first flat item.
    await expect
      .poll(() => page.locator('[data-testid="spotlight-row"][aria-selected="true"]').count())
      .toBe(1);
  });

  test("typing 'bank' filters stocks, ArrowDown moves selection, Enter on the Finance sector applies the sectors filter", async ({ page }) => {
    await openPaletteViaHotkey(page);
    const input = paletteInput(page);

    await input.fill("bank");
    await expect(palette(page).getByText("Stocks", { exact: true })).toBeVisible();
    const bankStocks = spotlightRowByKind(page, "stock");
    await expect(bankStocks.filter({ hasText: "HDFC Bank" })).toBeVisible();
    await expect(bankStocks.filter({ hasText: "State Bank of India" })).toBeVisible();
    await expect(bankStocks.filter({ hasText: "Reliance Industries" })).toHaveCount(0);
    await expect(bankStocks.filter({ hasText: "Bajaj Finance" })).toHaveCount(0);

    // Ranking for "bank": HDFCBANK (600, symbol contains) then SBIN (500, title word).
    const hdfcRow = bankStocks.filter({ hasText: "HDFC Bank" });
    const sbinRow = bankStocks.filter({ hasText: "State Bank of India" });
    await expect(hdfcRow).toHaveAttribute("aria-selected", "true");
    await input.press("ArrowDown");
    await expect(sbinRow).toHaveAttribute("aria-selected", "true");
    await expect(hdfcRow).toHaveAttribute("aria-selected", "false");

    // "bank" cannot match the Finance sector item (its keywords are just its
    // name), so retarget the query at the sector name to keyboard onto it.
    await input.fill("finan");
    const sectorRow = spotlightRowByKind(page, "sector").filter({ hasText: "Finance" });
    await expect(sectorRow).toBeVisible();
    await expect(sectorRow.getByTestId("spotlight-kind-chip")).toHaveText("Sector");

    // The SBIN selection from the "bank" query stays active under "finan"
    // (it is still in the flat list), so step forward until the sector row —
    // first item of the Sectors group, after the Finance stocks — is selected.
    for (let step = 0; step < 10; step += 1) {
      if ((await sectorRow.getAttribute("aria-selected")) === "true") break;
      await input.press("ArrowDown");
      try {
        await expect.poll(() => sectorRow.getAttribute("aria-selected"), { timeout: 1500 }).toBe("true");
        break;
      } catch {
        // not on the sector row yet — keep stepping
      }
    }
    await expect(sectorRow).toHaveAttribute("aria-selected", "true");

    await input.press("Enter");

    await expect(palette(page)).toHaveCount(0);
    const chip = page.getByTestId("market-filter-chip-sector:Finance");
    await expect(chip.first()).toBeVisible();
    await expect(chip.first()).toContainText("Sector: Finance");
    await expectOnlyRows(page, FINANCE_SYMBOLS);
  });

  test("exact symbol RELIANCE is the first row and Enter sets the panel search query", async ({ page }) => {
    await openPaletteViaHotkey(page);
    const input = paletteInput(page);

    await input.fill("RELIANCE");
    const firstRow = spotlightRows(page).first();
    await expect(firstRow).toHaveAttribute("data-kind", "stock");
    await expect(firstRow).toHaveAttribute("aria-selected", "true");
    await expect(firstRow.getByTestId("spotlight-row-title")).toHaveText("Reliance Industries");

    await input.press("Enter");

    await expect(palette(page)).toHaveCount(0);
    // Symbol apply is `setSearch(symbol)` in the panel: the existing Market
    // search box owns the query and the grid narrows to the one row.
    await expect(page.getByTestId("market-search")).toHaveValue("RELIANCE");
    await expect(page.getByTestId("market-filter-chip-search").first()).toContainText("Search: RELIANCE");
    await expectOnlyRows(page, ["RELIANCE"]);
  });

  test("Esc closes without applying (filters and search unchanged)", async ({ page }) => {
    await expect(page.getByTestId("market-search")).toHaveValue("");
    await expect(page.getByTestId("market-active-chips")).toHaveCount(0);

    await openPaletteViaHotkey(page);
    await paletteInput(page).fill("RELIANCE");
    await expect(spotlightRows(page).first()).toHaveAttribute("aria-selected", "true");

    await paletteInput(page).press("Escape");

    await expect(palette(page)).toHaveCount(0);
    await expect(page.getByTestId("market-search")).toHaveValue("");
    await expect(page.getByTestId("market-active-chips")).toHaveCount(0);
    await expect(page.getByTestId("market-filter-chip-sector:Finance")).toHaveCount(0);
    await expectOnlyRows(page, ALL_SYMBOLS);
  });

  test("theme apply narrows the grid to theme members", async ({ page }) => {
    await openPaletteViaHotkey(page);
    const input = paletteInput(page);

    await input.fill("psu");
    const themeRow: Locator = spotlightRowByKind(page, "theme").filter({ hasText: THEME_NAME });
    await expect(themeRow).toBeVisible();
    await expect(themeRow).toHaveAttribute("aria-selected", "true");
    await expect(themeRow.getByTestId("spotlight-kind-chip")).toHaveText("Theme");
    await expect(themeRow.getByTestId("spotlight-member-count")).toHaveText(String(THEME_MEMBERS.length));

    await input.press("Enter");

    await expect(palette(page)).toHaveCount(0);
    // Themes have no filter chip (buildMarketFilterChips has no theme key);
    // the surfacedRows membership predicate is the observable effect.
    await expectOnlyRows(page, THEME_MEMBERS);
  });

  test("gibberish query shows the palette-owned No matches state", async ({ page }) => {
    await openPaletteViaHotkey(page);

    await paletteInput(page).fill("zxqwv");

    await expect(palette(page)).toContainText(/No matches/);
    await expect(spotlightRows(page)).toHaveCount(0);
    await expect(page.getByTestId("spotlight-result-list")).toHaveCount(0);
    // Palette is still open and the grid behind it is untouched.
    await expect(paletteInput(page)).toBeFocused();
    await expectOnlyRows(page, ALL_SYMBOLS);
  });
});

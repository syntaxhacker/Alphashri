import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import {
  setupApiMocks,
  setupMarketSnapshotMocks,
  setupUserConfigMocks,
  seedUserConfig,
  setupHomeConfigMocks,
  loginAsTestUser,
} from "../mocks/apiResponses";
import { setupHomeNetworkMocks, setupHomePatternMocks } from "../mocks/homeDeskFixtures";
import { apiRoute } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";
import { setupNewsMocks } from "./helpers/newsHelpers";

/**
 * Global Spotlight edge scenarios (PR658 lane) — complements
 * global-spotlight.spec.ts, which is the happy-path contract. This spec
 * probes the failure-shaped edges: rapid chord spam, a slow snapshot racing
 * a universe switch, corrupt spotlight localStorage, a saved config that
 * restores an index+theme filter pair, a universe switch with that index
 * filter active, and an IME-composing chord.
 *
 * Integration gate (verified in source before writing): App.tsx mounts
 * `<GlobalSpotlightHost />` in the shell (src/App.tsx:95) and the Market
 * panel registers its window opener (`__alphashriMarketSpotlightOpener`,
 * src/components/market/MarketScreenerPanel.tsx), which the host defers to
 * on the Market route. global-spotlight.spec.ts exports no helpers, so the
 * mock stack and rows below mirror it (same snapshot rows, themes and
 * pattern lookup) rather than importing from a spec file.
 *
 * No fixed sleeps anywhere: every wait is a web-first assertion or a
 * route-layer delay inside the mock handler.
 */
const INDIA_SYMBOLS = ["HDFCBANK", "SBIN", "BAJFINANCE", "RELIANCE", "ONGC", "TATAPOWER"];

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

// Saved-config index (scenario 4/5): the flat `market.filters` wire shape
// emitted by serializeMarketConfig carries `indexId` + `themes` at top level
// (useMarketConfig.ts) — the seed mirrors exactly that. Members are chosen
// so index ∩ theme = {SBIN} only: ONGC is theme-only, HDFCBANK/RELIANCE/
// TATAPOWER are index-only, which proves a real intersection, not one set
// silently overriding the other.
const INDEX_ID = "NIFTY500";
const INDEX_MEMBERS = ["HDFCBANK", "SBIN", "RELIANCE", "TATAPOWER"];

/** India themes for the spotlight index (same shapes as global-spotlight.spec). */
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
 * Index members for the saved-config `indexId` — the panel's loader calls
 * GET /api/chart-patterns/index/{id}/members (`fetchIndexMembers`, shape
 * `{index,label,count,symbols}`). Without this the restored indexId fails
 * closed to zero rows and scenario 4/5 would assert the loading wedge
 * instead of the intersection.
 */
async function mockIndexMembers(page: Page) {
  await page.route(apiRoute(`chart-patterns/index/${INDEX_ID}/members`), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        index: INDEX_ID,
        label: "NIFTY 500",
        count: INDEX_MEMBERS.length,
        symbols: INDEX_MEMBERS,
      }),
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
  await mockPatternLookup(page);
  await mockIndexMembers(page);
}

const palette = (page: Page) => page.getByTestId("spotlight-palette");
const paletteInput = (page: Page) => page.getByTestId("spotlight-input");
const rowByKind = (page: Page, kind: string) =>
  page.locator(`[data-testid="spotlight-row"][data-kind="${kind}"]`);
const marketRow = (page: Page, symbol: string) => page.getByTestId(`market-row-${symbol}`);
const indexChip = (page: Page) => page.getByTestId(`market-filter-chip-index:${INDEX_ID}`);
const themeChip = (page: Page) => page.getByTestId(`market-filter-chip-theme:${THEME_NAME}`);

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

/**
 * Market route at a narrow width: below 1024px the panel renders the full
 * chip band (FilterStatusRow) instead of the desktop first-chip+overflow,
 * so both the Index and Theme chips are assertable by testid.
 */
async function gotoMarketNarrow(page: Page) {
  await page.setViewportSize({ width: 900, height: 900 });
  await page.goto("/screener/market");
  await expect(page.getByTestId("market-screener")).toBeVisible();
}

async function seedIndexThemeConfig(page: Page) {
  await seedUserConfig(page, "market.filters", {
    universe: "all_equity",
    indexId: INDEX_ID,
    themes: [THEME_NAME],
  });
}

// G07 axe-with-palette-open audit, mirroring app-a11y.spec.ts: there is no
// @axe-core/playwright dependency, so the installed axe-core browser bundle
// is injected and run scoped to the palette element (the background is
// inert/aria-hidden by design while open, which a whole-document run would
// flag as aria-hidden-focus). Only serious/critical violations block, the
// same gate as app-a11y; incomplete results are attached for triage.
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const HERE = path.dirname(fileURLToPath(import.meta.url));
const AXE_PATH = path.resolve(HERE, "../../node_modules/axe-core/axe.min.js");

type AxeRuleResult = {
  id: string;
  impact: string | null;
  help: string;
  helpUrl: string;
  nodes: number;
  targets: string[];
};

type AxeSummary = {
  counts: { passes: number; violations: number; incomplete: number; inapplicable: number };
  violations: AxeRuleResult[];
  incomplete: AxeRuleResult[];
};

async function auditPalette(page: Page): Promise<AxeSummary> {
  const axeSource = readFileSync(AXE_PATH, "utf8");
  await page.addScriptTag({ content: axeSource });
  return page.getByTestId("spotlight-palette").evaluate(async (el, tags) => {
    type RuleResult = {
      id: string;
      impact: string | null;
      help: string;
      helpUrl: string;
      nodes: Array<{ target: unknown[] }>;
    };
    type Results = {
      passes: RuleResult[];
      violations: RuleResult[];
      incomplete: RuleResult[];
      inapplicable: RuleResult[];
    };
    type AxeLike = {
      run: (
        context: Element,
        options: { runOnly: { type: string; values: string[] } },
      ) => Promise<Results>;
    };
    const axe = (window as unknown as { axe?: AxeLike }).axe;
    if (!axe || typeof axe.run !== "function") {
      throw new Error("axe-core did not initialise inside the app page");
    }
    const results = await axe.run(el, { runOnly: { type: "tag", values: tags } });
    const format = (rule: RuleResult) => ({
      id: rule.id,
      impact: rule.impact ?? null,
      help: rule.help,
      helpUrl: rule.helpUrl,
      nodes: rule.nodes.length,
      targets: rule.nodes.map((node) => node.target.map(String).join(" ")),
    });
    return {
      counts: {
        passes: results.passes.length,
        violations: results.violations.length,
        incomplete: results.incomplete.length,
        inapplicable: results.inapplicable.length,
      },
      violations: results.violations.map(format),
      incomplete: results.incomplete.map(format),
    };
  }, AXE_TAGS);
}

test.describe("Global Spotlight — edge scenarios", () => {
  let consoleErrors: string[];

  test.beforeEach(async ({ page }) => {
    consoleErrors = collectConsoleErrors(page);
    await setupMocks(page);
  });

  test.afterEach(() => {
    expect(consoleErrors).toEqual([]);
  });

  test("1. rapid Meta+K spam x5 leaves exactly one open palette, next press closes once", async ({ page }) => {
    await gotoHome(page);
    await expect(palette(page)).toHaveCount(0);

    // Five rapid sequential chord presses with no interleaved assertions:
    // toggle parity (odd) must land on exactly one open palette in the DOM,
    // focused — not zero, not duplicates, not a wedged toggle.
    for (let press = 0; press < 5; press += 1) {
      await page.keyboard.press("Meta+K");
    }
    await expect(palette(page), "exactly one palette after 5 rapid presses").toHaveCount(1);
    await expect(paletteInput(page)).toBeVisible();
    await expect(paletteInput(page)).toBeFocused();

    // The toggle is still alive and singular: one more press closes it.
    await page.keyboard.press("Meta+K");
    await expect(palette(page)).toHaveCount(0);
  });

  test("2. slow snapshot: indexing visible, universe switch mid-load, groups settle on final universe", async ({ page }) => {
    // Hold the snapshot at the route layer with a gate promise so the
    // indexing state is deterministic (no sleep): the latest-registered
    // handler wins over the beforeEach snapshot mock for every request.
    let releaseSnapshot!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSnapshot = resolve;
    });
    await setupMarketSnapshotMocks(page, {
      rows: INDIA_ROWS,
      universeRows: { us: USA_ROWS, usa: USA_ROWS },
      recomputeFacets: true,
      recomputeAggregates: true,
      gate,
    });

    await gotoHome(page);
    await page.keyboard.press("ControlOrMeta+K");
    await expect(palette(page)).toHaveCount(1);
    await expect(palette(page)).toContainText("Indexing market…");

    // Release: the India index builds and the palette gains its groups.
    releaseSnapshot();
    await expect(rowByKind(page, "page").filter({ hasText: "Home" })).toBeVisible();

    // Slow the NEXT snapshot (the USA fetch the universe switch triggers)
    // by 1500ms inside the route handler (setTimeout in the mock helper's
    // delayMs) — the switch now happens while that load is in flight.
    await setupMarketSnapshotMocks(page, {
      rows: INDIA_ROWS,
      universeRows: { us: USA_ROWS, usa: USA_ROWS },
      recomputeFacets: true,
      recomputeAggregates: true,
      delayMs: 1500,
    });

    const input = paletteInput(page);
    await input.fill("universe");
    const actionRow = rowByKind(page, "action").filter({
      hasText: "Switch search universe to USA",
    });
    await expect(actionRow).toBeVisible();
    await expect(actionRow).toHaveAttribute("aria-selected", "true");
    await input.press("Enter");

    // Applying the switch closes the palette; reopening shows the USA
    // footer with the index still building (delayed snapshot in flight).
    await page.keyboard.press("ControlOrMeta+K");
    await expect(palette(page)).toHaveCount(1);
    await expect(page.getByTestId("spotlight-footer")).toContainText("USA");
    await expect(palette(page)).toContainText("Indexing market…");

    // Eventually consistent for the final universe: indexing clears, USA
    // stocks resolve, and no India stock/theme groups leak through.
    await expect(palette(page)).not.toContainText("Indexing market…", { timeout: 20000 });
    await paletteInput(page).fill("apple");
    await expect(rowByKind(page, "stock").filter({ hasText: "Apple" })).toBeVisible();
    await paletteInput(page).fill("RELIANCE");
    await expect(rowByKind(page, "stock").filter({ hasText: "Reliance Industries" })).toHaveCount(0);
    await expect(palette(page).getByText("Themes", { exact: true })).toHaveCount(0);
  });

  test("3. corrupt spotlight localStorage: palette opens, recents empty, search works after build", async ({ page }) => {
    // Seed garbage under the exact cache/recents keys (spotlightCacheKey /
    // recentsStorageKey) before any app script runs on the first load.
    await page.addInitScript(() => {
      localStorage.setItem("spotlight.index.v1.india", "{corrupt-json");
      localStorage.setItem("spotlight.index.v1.usa", "[[[broken");
      localStorage.setItem("spotlight.recents.v1.india", "{also-broken");
      localStorage.setItem("spotlight.recents.v1.usa", "not json at all");
    });

    await gotoHome(page);
    await openPaletteViaHotkey(page);

    // No crash: the corrupt cache reads as no index, the snapshot rebuild
    // lands, and the empty-query groups arrive with no Recent group
    // (corrupt recents parse to []).
    await expect(rowByKind(page, "page").filter({ hasText: "Home" })).toBeVisible();
    await expect(palette(page).getByText("Recent", { exact: true })).toHaveCount(0);

    // Search still works against the rebuilt index.
    const input = paletteInput(page);
    await input.fill("RELIANCE");
    await expect(rowByKind(page, "stock").filter({ hasText: "Reliance Industries" })).toBeVisible();

    await input.press("Escape");
    await expect(palette(page)).toHaveCount(0);
    await expect(page.getByTestId("home-page")).toBeVisible();
  });

  test("4. saved config with indexId+theme loads narrowed to their intersection, chips show both", async ({ page }) => {
    await seedIndexThemeConfig(page);
    await gotoMarketNarrow(page);

    // Fail-closed while members load ("0 / 6"), then the intersection:
    // theme {ONGC, SBIN} ∩ index {HDFCBANK, SBIN, RELIANCE, TATAPOWER}.
    await expect(page.getByTestId("market-result-count")).toContainText("1 / 6");
    await expect(themeChip(page)).toBeVisible();
    await expect(themeChip(page)).toContainText(`Theme: ${THEME_NAME}`);
    await expect(indexChip(page)).toBeVisible();
    await expect(indexChip(page)).toContainText(`Index: ${INDEX_ID}`);

    await expect.poll(() => marketRow(page, "SBIN").count()).toBe(1);
    // Theme-only and index-only members are both excluded by the AND.
    for (const symbol of ["ONGC", "HDFCBANK", "RELIANCE", "TATAPOWER", "BAJFINANCE"]) {
      await expect.poll(() => marketRow(page, symbol).count(), `${symbol} excluded`).toBe(0);
    }
    expect(INDIA_SYMBOLS).toContain("SBIN");
  });

  test("5. universe switch with active index filter clears it — USA rows, no empty-table deadlock", async ({ page }) => {
    await seedIndexThemeConfig(page);
    await gotoMarketNarrow(page);

    // India NIFTY500 (+ theme) applied from the saved config first, so the
    // clear below is proven against a live filter, not an absent one.
    await expect(page.getByTestId("market-result-count")).toContainText("1 / 6");
    await expect(indexChip(page)).toBeVisible();
    await expect.poll(() => marketRow(page, "SBIN").count()).toBe(1);

    await page
      .locator('[data-testid="market-universe-select"] select')
      .selectOption({ label: "USA" });
    await expect(
      page.locator('[data-testid="market-universe-select"] select option:checked'),
    ).toHaveText("USA");

    // resetUniverseSpecificFilters drops the index (and theme) on switch:
    // both chips gone, USA snapshot rows surface instead of a stale
    // fail-closed empty table.
    await expect(indexChip(page)).toHaveCount(0);
    await expect(themeChip(page)).toHaveCount(0);
    await expect(page.getByTestId("market-result-count")).toContainText("4 / 4");
    await expect.poll(() => marketRow(page, "AAPL").count()).toBe(1);
    await expect.poll(() => marketRow(page, "MSFT").count()).toBe(1);
    await expect.poll(() => marketRow(page, "SBIN").count()).toBe(0);
  });

  test("6. IME composition: isComposing chord does not toggle (closed stays closed, open stays open)", async ({ page }) => {
    await gotoHome(page);
    await expect(palette(page)).toHaveCount(0);

    // Closed: a composing Meta+K dispatched on window must not open.
    await page.evaluate(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          metaKey: true,
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(palette(page)).toHaveCount(0);

    // Open for real, then dispatch the composing chord on the palette
    // input itself — it must not toggle the palette closed.
    await openPaletteViaHotkey(page);
    const input = paletteInput(page);
    await input.evaluate((el) => {
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          metaKey: true,
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(palette(page)).toHaveCount(1);
    await expect(input).toBeVisible();

    // Control: the identical dispatch without composition DOES toggle
    // closed exactly once, proving the evaluate path reaches the handlers
    // (so the two composing assertions above are not vacuous).
    await input.evaluate((el) => {
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(palette(page)).toHaveCount(0);
  });

  test("7. axe + Tab trap with palette open: Tab cycles inside only, live region announces, no serious/critical axe violations", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await gotoHome(page);
    await openPaletteViaHotkey(page);

    const input = paletteInput(page);
    await input.fill("RELIANCE");
    await expect(rowByKind(page, "stock").filter({ hasText: "Reliance Industries" })).toBeVisible();
    await expect(page.getByTestId("spotlight-live-region")).toContainText(/results? available/);

    // Real-browser Tab walk: input -> clear -> (wrap) input -> (Shift+Tab
    // wrap) clear, and focus never lands on the background page while open.
    const clear = page.getByTestId("spotlight-clear");
    await expect(clear).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(clear).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(input).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(clear).toBeFocused();
    const activeTestId = await page.evaluate(() =>
      document.activeElement?.getAttribute("data-testid"),
    );
    expect(["spotlight-input", "spotlight-clear"]).toContain(activeTestId);

    const summary = await auditPalette(page);
    await test.info().attach("spotlight-palette-axe", {
      body: JSON.stringify(summary, null, 2),
      contentType: "application/json",
    });
    expect(summary.counts.passes).toBeGreaterThan(10);
    const blocking = summary.violations.filter(
      (violation) => violation.impact === "serious" || violation.impact === "critical",
    );
    expect(blocking, JSON.stringify(summary, null, 2)).toEqual([]);
  });
});

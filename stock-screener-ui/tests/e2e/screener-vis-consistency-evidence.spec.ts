/**
 * Native-viewport evidence for the screener Vis consistency branch: normalised
 * symbols, collapsed Vis empties, focus rings, `?vis=` persistence, a loaded
 * correlation matrix/chart from the app's own mock, the closed 90d Select with
 * its DOM-only options/title, and the Trending header with untruncated LTP.
 *
 * Every frame is the real app with route-mocked API payloads. The snapshot
 * deliberately sends exchange-qualified symbols (`NSE:RELIANCE`) so the
 * captured labels prove `displaySymbol()` is applied while the raw identity in
 * `data-symbol` / row test ids is preserved.
 *
 * Motion is frozen, scroll is pinned and the pointer is parked off-viewport;
 * two consecutive runs produce byte-identical PNGs. A native `<select>` popup
 * is browser chrome and is never claimed as a pixel state.
 *
 * Run:
 *   EVIDENCE_BASE_URL=http://127.0.0.1:5198 \
 *   SCREENSHOT_EVIDENCE_DIR=/workspaces/test-rag/.agent-artifacts/screener-vis-consistency/run1 \
 *     npx playwright test tests/e2e/screener-vis-consistency-evidence.spec.ts \
 *     -c playwright.screener-vis-consistency.config.ts --workers=2
 */
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  loginAsTestUser,
  mockTrendingResponse,
  setupApiMocks,
  setupCorrelationMocks,
  setupMarketSnapshotMocks,
  setupUserConfigMocks,
} from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";
import { blockCaptureNoise, freezeMotion, waitForSettled } from "./helpers/evidenceFast";

const SHOT_DIR = path.resolve(
  process.env.SCREENSHOT_EVIDENCE_DIR ?? "docs/screenshots/screener-vis-consistency",
);
const FIXED_AS_OF = "2026-11-28T09:15:00+05:30";
const VIEWPORTS = [{ width: 1600, height: 1000 }] as const;

const VIS_PATH = "/screener?tab=market&view=vis&vis=rsiadx";
const CORRELATION_PATH = "/screener/correlation";
const TRENDING_PATH = "/screener/screener?screener=trending";
const CORRELATION_ERROR_DETAIL = "E2E correlation snapshot failure";

type CorrelationApiMode = "loaded" | "loading" | "error";

type SnapshotFixture = "full" | "no-ma";

interface Row {
  symbol: string;
  name: string;
  sector: string;
  close: number;
  change: number;
  high: number;
  low: number;
  pos: number;
  toHigh: number;
  fromLow: number;
  rsi: number;
  adx: number;
  relVol: number;
  cap: number;
  sma20: number;
  sma50: number;
  sma200: number;
}

/** Real NSE large caps, exchange-qualified on the wire and ordered by cap. */
const NSE_ROWS: readonly Row[] = [
  { symbol: "NSE:RELIANCE", name: "Reliance Industries Ltd", sector: "Energy", close: 2956.4, change: 1.82, high: 3100, low: 2201, pos: 84.1, toHigh: -4.6, fromLow: 34.4, rsi: 62.4, adx: 31.2, relVol: 2.8, cap: 1994300, sma20: 2921, sma50: 2860, sma200: 2610 },
  { symbol: "NSE:TCS", name: "Tata Consultancy Services Ltd", sector: "Technology", close: 4128.6, change: 0.93, high: 4295, low: 3350, pos: 81.8, toHigh: -3.9, fromLow: 23.2, rsi: 58.7, adx: 28.4, relVol: 1.3, cap: 1496000, sma20: 4088, sma50: 4010, sma200: 3720 },
  { symbol: "NSE:HDFCBANK", name: "HDFC Bank Ltd", sector: "Financials", close: 1712.3, change: -0.74, high: 1792, low: 1421, pos: 76.8, toHigh: -4.5, fromLow: 20.5, rsi: 55.1, adx: 24.8, relVol: 1.7, cap: 1301200, sma20: 1724, sma50: 1690, sma200: 1580 },
  { symbol: "NSE:INFY", name: "Infosys Ltd", sector: "Technology", close: 1876.5, change: 2.41, high: 1923, low: 1412, pos: 91.3, toHigh: -1.4, fromLow: 9.1, rsi: 71.2, adx: 38.6, relVol: 3.9, cap: 778400, sma20: 1832, sma50: 1775, sma200: 1620 },
  { symbol: "NSE:SBIN", name: "State Bank of India", sector: "Financials", close: 812.45, change: -1.26, high: 921, low: 566, pos: 70.1, toHigh: -11.8, fromLow: 43.4, rsi: 47.8, adx: 19.6, relVol: 2.2, cap: 724600, sma20: 821, sma50: 833, sma200: 764 },
  { symbol: "NSE:ICICIBANK", name: "ICICI Bank Ltd", sector: "Financials", close: 1284.7, change: 0.58, high: 1326, low: 938, pos: 90.1, toHigh: -3.1, fromLow: 11.9, rsi: 66.3, adx: 33.5, relVol: 1.9, cap: 913200, sma20: 1261, sma50: 1230, sma200: 1120 },
  { symbol: "NSE:KOTAKBANK", name: "Kotak Mahindra Bank Ltd", sector: "Financials", close: 1782.9, change: -2.08, high: 1988, low: 1544, pos: 53.9, toHigh: -10.3, fromLow: 17.7, rsi: 41.6, adx: 26.1, relVol: 3.2, cap: 354200, sma20: 1811, sma50: 1846, sma200: 1763 },
  { symbol: "NSE:HINDUNILVR", name: "Hindustan Unilever Ltd", sector: "FMCG", close: 2418.1, change: 0.34, high: 2589, low: 2103, pos: 65.4, toHigh: -6.6, fromLow: 15.0, rsi: 52.4, adx: 17.8, relVol: 0.9, cap: 568100, sma20: 2402, sma50: 2391, sma200: 2340 },
  { symbol: "NSE:ITC", name: "ITC Ltd", sector: "FMCG", close: 462.85, change: 1.12, high: 484, low: 392, pos: 77.0, toHigh: -4.4, fromLow: 18.0, rsi: 59.8, adx: 22.3, relVol: 2.5, cap: 578400, sma20: 457, sma50: 450, sma200: 438 },
  { symbol: "NSE:LT", name: "Larsen & Toubro Ltd", sector: "Construction", close: 3642.5, change: -0.45, high: 3910, low: 2778, pos: 76.4, toHigh: -6.8, fromLow: 31.1, rsi: 54.2, adx: 20.7, relVol: 1.4, cap: 499700, sma20: 3660, sma50: 3612, sma200: 3325 },
  { symbol: "NSE:ASIANPAINT", name: "Asian Paints Ltd", sector: "FMCG", close: 2874.2, change: -3.17, high: 3420, low: 2615, pos: 32.5, toHigh: -15.9, fromLow: 9.9, rsi: 36.9, adx: 29.8, relVol: 4.3, cap: 275300, sma20: 2952, sma50: 3021, sma200: 3106 },
  { symbol: "NSE:MARUTI", name: "Maruti Suzuki India Ltd", sector: "Automobile", close: 12486.0, change: 1.76, high: 13130, low: 10112, pos: 78.9, toHigh: -4.9, fromLow: 23.5, rsi: 63.5, adx: 27.2, relVol: 1.6, cap: 392800, sma20: 12284, sma50: 12010, sma200: 11420 },
];

function snapshotRows(fixture: SnapshotFixture) {
  return NSE_ROWS.map((stock, index) => ({
    symbol: stock.symbol,
    name: stock.name,
    sector: stock.sector,
    exchange: "NSE",
    currency: "INR",
    close: stock.close,
    change: stock.change,
    high_52w: stock.high,
    low_52w: stock.low,
    pos_52w: stock.pos,
    to_52w_high_pct: stock.toHigh,
    from_52w_low_pct: stock.fromLow,
    rsi: stock.rsi,
    adx: stock.adx,
    relative_volume: stock.relVol,
    market_cap_cr: stock.cap,
    cap_tier: "large",
    perf_w: 2.4,
    perf_1m: 6.1,
    sma20: fixture === "no-ma" ? null : stock.sma20,
    sma50: fixture === "no-ma" ? null : stock.sma50,
    sma200: fixture === "no-ma" ? null : stock.sma200,
    // Strict close > sma, omitted when the sma itself is null (no-ma variant
    // keeps the parser's null verdict, as before).
    ...(fixture === "no-ma"
      ? {}
      : {
          above_sma20: stock.close > stock.sma20,
          above_sma50: stock.close > stock.sma50,
          above_sma200: stock.close > stock.sma200,
          sma_count: [stock.sma20, stock.sma50, stock.sma200].filter(
            (sma) => stock.close > sma,
          ).length,
        }),
    volume: 18_400_000,
    avg_volume: Math.round(18_400_000 / stock.relVol),
    value_traded: 54_300_000_000,
    gap: index % 3 === 0 ? 0.4 : -0.2,
    atr: Number((stock.close * 0.018).toFixed(2)),
    high: Number((stock.close * 1.008).toFixed(2)),
    low: Number((stock.close * 0.991).toFixed(2)),
    fno: true,
    etf: false,
  }));
}

/**
 * aggregates:null drops the shared fixture's domains/breadth — its pos_52w
 * domain is 0.18–0.88 fraction scale against these rows' 32–91 percent
 * scale, which would clamp every vis colour domain. The FE mapper maps
 * null and absent alike, so vis scales still derive from the rows.
 * recomputeFacets derives sectors/cap_tier_counts/total from the same rows.
 * The helper serves rows verbatim (it only reads above_sma* to answer an
 * explicit sma filter param, which the default filter state never sends),
 * so the no-ma variant keeps its omitted above_sma and sma_count keys.
 */
async function setupSnapshot(page: Page, fixture: SnapshotFixture): Promise<void> {
  await setupMarketSnapshotMocks(page, {
    rows: snapshotRows(fixture),
    asOf: FIXED_AS_OF,
    updateMode: "intraday",
    aggregates: null,
    recomputeFacets: true,
  });
}

/** Pin glyph rasterisation before first paint; antialiasing drift breaks reruns. */
async function pinTextRendering(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const css =
      "*,*::before,*::after{-webkit-font-smoothing:antialiased!important;-moz-osx-font-smoothing:grayscale!important;text-rendering:geometricPrecision!important;animation-play-state:paused!important;transition:none!important;}";
    const install = () => {
      // An init script runs before `head` exists. Wait for `head` and the first
      // paint can rasterise a glyph with the default hinting; that variant then
      // wins the font cache and drifts between browser processes. Append to the
      // root element immediately so every glyph is rasterised with these rules.
      const target = document.head ?? document.documentElement;
      if (!target) return false;
      const style = document.createElement("style");
      style.textContent = css;
      target.appendChild(style);
      return true;
    };
    if (!install()) {
      const observer = new MutationObserver(() => {
        if (install()) observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    }
  });
}

async function setupVisPage(page: Page, fixture: SnapshotFixture): Promise<void> {
  await pinTextRendering(page);
  await blockCaptureNoise(page);
  await setupApiMocks(page);
  await setupUserConfigMocks(page);
  await loginAsTestUser(page);
  await setupSnapshot(page, fixture);
}

async function enterVis(page: Page, fixture: SnapshotFixture = "full"): Promise<void> {
  await setupVisPage(page, fixture);
  await page.goto(VIS_PATH);
  await expect(page.getByTestId("market-vis-selector")).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => (await page.getByTestId("market-result-count").textContent()) ?? "", {
      timeout: 30_000,
      message: `mocked NSE snapshot never reached the Market panel (${fixture})`,
    })
    .toMatch(/^\s*12\s*\/\s*12\s*$/);
}

async function selectVis(page: Page, value: string, rootTestId: string): Promise<void> {
  const tab = page.getByTestId("market-vis-selector").locator(`[data-value="${value}"]`);
  await expect(tab).toBeVisible();
  await tab.click();
  await expect(tab).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId(rootTestId)).toBeVisible();
  await waitForSettled(page, `[data-testid="${rootTestId}"]`);
}

/** The scatter paints on its own canvas, outside the DOM animations. */
async function assertScatterPainted(page: Page): Promise<void> {
  await assertChartPainted(page, "rsi-adx-canvas");
}

async function assertChartPainted(page: Page, testId: string): Promise<void> {
  const canvas = page.getByTestId(testId).locator("canvas").first();
  await expect(canvas).toBeVisible();
  await expect
    .poll(
      async () =>
        await canvas.evaluate((element: HTMLCanvasElement) => {
          const ctx = element.getContext("2d", { willReadFrequently: true });
          if (!ctx) return 0;
          const { data } = ctx.getImageData(0, 0, element.width, element.height);
          if (!data.length) return 0;
          const bg = [data[0], data[1], data[2], data[3]];
          let painted = 0;
          for (let i = 0; i < data.length; i += 4) {
            const alphaDiff = Math.abs(data[i + 3]! - bg[3]!);
            const rgbDiff =
              Math.abs(data[i]! - bg[0]!) +
              Math.abs(data[i + 1]! - bg[1]!) +
              Math.abs(data[i + 2]! - bg[2]!);
            if (alphaDiff > 8 || rgbDiff > 24) painted += 1;
          }
          return painted;
        }),
      { timeout: 20_000 },
    )
    .toBeGreaterThan(150);
}

/** Leave document scroll at the origin; keep only the Vis rail's intentional offset. */
async function settleScroll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const nodes: HTMLElement[] = [
      document.documentElement,
      document.body,
      ...Array.from(document.querySelectorAll<HTMLElement>("*")),
    ];
    const pinSegmented = (el: HTMLElement) => {
      const active = el.querySelector<HTMLElement>(
        '[aria-pressed="true"],[aria-checked="true"],[aria-selected="true"]',
      );
      const max = Math.max(0, el.scrollWidth - el.clientWidth);
      const target = active
        ? Math.min(max, Math.max(0, active.offsetLeft - (el.clientWidth - active.offsetWidth) / 2))
        : 0;
      el.scrollTop = 0;
      el.scrollLeft = Math.round(target);
    };
    for (const el of nodes) {
      if (el.hasAttribute("data-segmented-scroll-track")) {
        pinSegmented(el);
        continue;
      }
      el.scrollTop = 0;
      el.scrollLeft = 0;
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    for (const el of nodes) {
      if (el.hasAttribute("data-segmented-scroll-track")) {
        pinSegmented(el);
        continue;
      }
      el.scrollTop = Math.round(el.scrollTop);
      el.scrollLeft = Math.round(el.scrollLeft);
    }
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  });
}

async function parkPointer(page: Page): Promise<void> {
  await page.mouse.move(-10, -10);
  await page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && typeof active.blur === "function") active.blur();
  });
}

async function capture(page: Page, id: string, reveal?: () => Promise<void>): Promise<void> {
  await parkPointer(page);
  await waitForSettled(page, "body");
  await freezeMotion(page);
  // The shared helper promotes the root to its own layer to stabilise borders;
  // on this host that promotion shifts native-select border antialiasing by one
  // LSB between browser processes. Flatten it before the screenshot instead.
  await page.addStyleTag({ content: "html{will-change:auto!important;}" });
  await settleScroll(page);
  if (reveal) await reveal();
  // A glyph rasterised lazily on the first paint can differ by a few pixels
  // from the same glyph rasterised after the font cache warms. Keep only a
  // frame that repeats byte-for-byte on the next animation frame.
  let previous: Buffer | null = null;
  let stable: Buffer | null = null;
  let identical = 0;
  // A pair can match while late glyph rasterisation is still warming the font
  // cache; the third paint then drifts by one antialiasing LSB in a different
  // browser process. Require three consecutive identical frames instead.
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const current = await page.screenshot({
      fullPage: false,
      animations: "disabled",
      caret: "hide",
    });
    identical = previous && current.equals(previous) ? identical + 1 : 0;
    if (identical >= 2) {
      stable = current;
      break;
    }
    previous = current;
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  }
  expect(stable, `${id}: no byte-identical frame after 16 paints`).not.toBeNull();
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const width = page.viewportSize()?.width ?? 1600;
  fs.writeFileSync(path.join(SHOT_DIR, `${id}-${width}.png`), stable!);
}

/**
 * The matrix overlays are absolutely positioned siblings of the chart div.
 * Without a positioned ancestor they escape to the page root, so their real
 * bounding box must be measured against the matrix panel — not inferred from
 * the message merely being visible.
 */
async function assertMatrixOverlayContained(page: Page, message: string): Promise<void> {
  const geometry = await page.getByText(message).first().evaluate((node) => {
    const rect = (el: Element | null) => {
      if (!el) return null;
      const box = el.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    };
    let overlay: HTMLElement | null = node as HTMLElement;
    while (overlay && getComputedStyle(overlay).position !== "absolute") {
      overlay = overlay.parentElement;
    }
    const panel = document.querySelector<HTMLElement>('[data-testid="correlation-matrix"]')?.parentElement ?? null;
    return {
      overlay: rect(overlay),
      panel: rect(panel),
      position: panel ? getComputedStyle(panel).position : "missing",
    };
  });
  expect(geometry.overlay, `${message}: no absolutely positioned overlay`).not.toBeNull();
  expect(geometry.panel, `${message}: no matrix panel`).not.toBeNull();
  const overlay = geometry.overlay!;
  const panel = geometry.panel!;
  expect(
    overlay.x,
    `${message}: overlay x ${overlay.x} is outside panel x ${panel.x}`,
  ).toBeGreaterThanOrEqual(panel.x - 1);
  expect(
    overlay.y,
    `${message}: overlay y ${overlay.y} is outside panel y ${panel.y}`,
  ).toBeGreaterThanOrEqual(panel.y - 1);
  expect(
    overlay.x + overlay.width,
    `${message}: overlay right ${overlay.x + overlay.width} exceeds panel right ${panel.x + panel.width}`,
  ).toBeLessThanOrEqual(panel.x + panel.width + 1);
  expect(
    overlay.y + overlay.height,
    `${message}: overlay bottom ${overlay.y + overlay.height} exceeds panel bottom ${panel.y + panel.height}`,
  ).toBeLessThanOrEqual(panel.y + panel.height + 1);
  expect(
    Math.abs(overlay.x + overlay.width / 2 - (panel.x + panel.width / 2)),
    `${message}: overlay is not horizontally centred in the matrix panel`,
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(overlay.y + overlay.height / 2 - (panel.y + panel.height / 2)),
    `${message}: overlay is not vertically centred in the matrix panel`,
  ).toBeLessThanOrEqual(1);
  expect(geometry.position, "matrix panel must establish the overlay's containing block").toBe(
    "relative",
  );
}

async function setupCorrelationPage(
  page: Page,
  path: string = CORRELATION_PATH,
  apiMode: CorrelationApiMode = "loaded",
): Promise<void> {
  await pinTextRendering(page);
  await blockCaptureNoise(page);
  await setupApiMocks(page);
  await setupCorrelationMocks(page);
  await setupUserConfigMocks(page);
  await loginAsTestUser(page);
  if (apiMode === "loading") {
    // Last registered route wins: hold the app's own correlation request open
    // so the real pending state stays on screen without a harness sleep.
    await page.route(apiRoute("correlation"), async () => {});
  } else if (apiMode === "error") {
    await page.route(apiRoute("correlation"), (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ detail: CORRELATION_ERROR_DETAIL }),
      }),
    );
  }
  await setupSnapshot(page, "full");
  await page.goto(path);
  await expect(page.getByTestId("correlation-tab")).toBeVisible({ timeout: 30_000 });
}

async function setupTrendingPage(page: Page): Promise<void> {
  await pinTextRendering(page);
  await blockCaptureNoise(page);
  await setupApiMocks(page);
  await setupUserConfigMocks(page);
  await loginAsTestUser(page);
  await page.route(apiRoute("sector/groups"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        classify: "sector",
        period: "1D",
        market: "india",
        last_updated: FIXED_AS_OF,
        groups: [],
      }),
    }),
  );
  const relabel = (row: (typeof mockTrendingResponse.approaching)[number]) => {
    const real: Record<
      string,
      { symbol: string; tv: number; ltp: number; diff: number; high: number; gap: number }
    > = {
      MOCK1: { symbol: "RELIANCE", tv: 2940.0, ltp: 2940.15, diff: 0.15, high: 3020.25, gap: -2.66 },
      MOCK2: { symbol: "TCS", tv: 4120.0, ltp: 4120.05, diff: 0.05, high: 4136.5, gap: -0.4 },
      MOCK3: { symbol: "INFY", tv: 1850.0, ltp: 1850.08, diff: 0.08, high: 1850.0, gap: 0 },
    };
    const hit = real[row.symbol];
    return hit
      ? {
          ...row,
          symbol: hit.symbol,
          tv_price: hit.tv,
          upstox_price: hit.ltp,
          broker_diff: hit.diff,
          high_52w: hit.high,
          to_52w_high: hit.gap,
        }
      : row;
  };
  await page.route(apiRoute("screener"), (route) => {
    if (
      route.request().url().includes("/api/screeners") ||
      route.request().url().includes("/api/screener/dashboard")
    ) {
      return route.fallback();
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...mockTrendingResponse,
        approaching: mockTrendingResponse.approaching.map(relabel),
        touched: mockTrendingResponse.touched.map(relabel),
        last_updated: FIXED_AS_OF,
      }),
    });
  });
  await page.goto(TRENDING_PATH);
  await expect(page.locator('[data-testid="screener-table"] tbody tr').first()).toBeVisible({
    timeout: 30_000,
  });
}

for (const viewport of VIEWPORTS) {
  test.describe(`screener Vis consistency evidence ${viewport.width}`, () => {
    test.use({ viewport });

    test("vis-url-rsiadx", async ({ page }) => {
      const consoleErrors = collectConsoleErrors(page, ["Failed to load resource", "status of 500"]);
      await enterVis(page);
      await expect(page).toHaveURL(/[?&]vis=rsiadx(?:&|$)/);
      const tab = page.getByTestId("market-vis-selector").locator('[data-value="rsiadx"]');
      await expect(tab).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("rsi-adx-view")).toBeVisible();
      await expect(page.getByTestId("rsi-adx-count")).toHaveAttribute(
        "title",
        /12 of 12 eligible rows plotted/,
      );
      await assertScatterPainted(page);
      await page.reload();
      await expect(page).toHaveURL(/[?&]vis=rsiadx(?:&|$)/);
      await expect(tab).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("rsi-adx-count")).toHaveAttribute(
        "title",
        /12 of 12 eligible rows plotted/,
      );
      await assertScatterPainted(page);
      await waitForSettled(page, '[data-testid="rsi-adx-view"]');
      const rank = page.getByTestId("rsi-adx-rank-0");
      await expect(rank).toBeVisible();
      // Trending first: INFY carries the fixture's highest ADX (38.6).
      await expect(rank).toContainText("INFY");
      await expect(rank).not.toContainText("NSE:INFY");
      await expect(rank).toHaveAttribute("title", /INFY · Infosys Ltd/);
      await expect(page.getByTestId("rsi-adx-ranks")).toBeVisible();
      await capture(page, "vis-url-rsiadx");
      expect(consoleErrors).toEqual([]);
    });

    test("trend-symbols", async ({ page }) => {
      const consoleErrors = collectConsoleErrors(page, ["Failed to load resource", "status of 500"]);
      await enterVis(page);
      await selectVis(page, "trend", "trend-alignment-view");
      // #779: Trend Alignment defaults to Chart; trend-row exists only in Table.
      const tableToggle = page.getByTestId("trend-view-toggle").getByRole("button", { name: "Table" });
      await tableToggle.click();
      await expect(tableToggle).toHaveAttribute("aria-pressed", "true");
      const row = page.locator('[data-testid="trend-row"][data-symbol="NSE:RELIANCE"]');
      await expect(row).toBeVisible();
      await expect(row).toHaveAttribute("data-symbol", "NSE:RELIANCE");
      await expect(row.getByTestId("trend-symbol")).toHaveText("RELIANCE");
      await expect(row.getByTestId("trend-symbol")).toHaveAttribute("title", "RELIANCE");
      await expect(page.getByTestId("trend-row")).toHaveCount(12);
      await capture(page, "trend-symbols");
      expect(consoleErrors).toEqual([]);
    });

    test("range-symbols", async ({ page }) => {
      const consoleErrors = collectConsoleErrors(page, ["Failed to load resource", "status of 500"]);
      await enterVis(page);
      await selectVis(page, "range52", "range52-view");
      const row = page.locator('[data-testid="range52-row-NSE:RELIANCE"]');
      await expect(row).toBeVisible();
      await expect(row.locator('span[title="RELIANCE · Reliance Industries Ltd"]')).toHaveText("RELIANCE");
      await expect(row.locator('span[title="RELIANCE · Reliance Industries Ltd"]')).toHaveAttribute(
        "title",
        "RELIANCE · Reliance Industries Ltd",
      );
      await expect(page.locator('[data-testid^="range52-row-"]')).toHaveCount(12);
      await capture(page, "range-symbols");
      expect(consoleErrors).toEqual([]);
    });

    test("relvol-symbols", async ({ page }) => {
      const consoleErrors = collectConsoleErrors(page, ["Failed to load resource", "status of 500"]);
      await enterVis(page);
      await selectVis(page, "relvol", "relvol-view");
      const row = page.locator('[data-testid="relvol-row-NSE:RELIANCE"]');
      await expect(row).toBeVisible();
      await expect(row).toHaveAttribute("data-symbol", "NSE:RELIANCE");
      // First span is the aria-hidden logo-avatar wrapper; the symbol text is
      // the next element — assert by exact text, not position.
      await expect(row.getByText("RELIANCE", { exact: true })).toHaveText("RELIANCE");
      await expect(page.locator('[data-testid^="relvol-row-"]')).toHaveCount(12);
      await capture(page, "relvol-symbols");
      expect(consoleErrors).toEqual([]);
    });

    test("trend-empty", async ({ page }) => {
      const consoleErrors = collectConsoleErrors(page, ["Failed to load resource", "status of 500"]);
      await enterVis(page, "no-ma");
      await selectVis(page, "trend", "trend-alignment-view");
      const empty = page.getByTestId("trend-empty");
      await expect(empty).toBeVisible();
      await expect(empty).toHaveText("No moving-average data.");
      await expect(page.getByTestId("trend-row")).toHaveCount(0);
      const geometry = await page.evaluate(() => {
        const view = document.querySelector<HTMLElement>('[data-testid="trend-alignment-view"]')!;
        const message = document.querySelector<HTMLElement>('[data-testid="trend-empty"]')!;
        return {
          viewHeight: view.getBoundingClientRect().height,
          emptyHeight: message.getBoundingClientRect().height,
        };
      });
      // VIS_EMPTY_CLASS is flex-none with 24px vertical padding: the message
      // is a collapsed band, not a full-height plot. The old relative bound
      // (<25% of view) assumed the view stretches the full frame; list-mode
      // vis regions now shrink to content under the F11 height contract
      // (MarketScreenerPanel VIS_FILL_HEIGHT_MODES), so the view is barely
      // taller than the empty band itself. The absolute <80px bound (24px
      // padding ×2 + ≤2 text lines) is the collapsed proof that survives.
      expect(geometry.emptyHeight, "empty state must be collapsed").toBeLessThan(80);
      expect(geometry.emptyHeight).toBeLessThan(geometry.viewHeight);
      await capture(page, "trend-empty");
      expect(consoleErrors).toEqual([]);
    });

    test("correlation-loaded", async ({ page }) => {
      const consoleErrors = collectConsoleErrors(page, ["Failed to load resource", "status of 500"]);
      // A deep link with three real symbols makes the tab fetch the app's own
      // correlation mock; no data is invented for this capture.
      await setupCorrelationPage(
        page,
        `${CORRELATION_PATH}?symbols=TCS,INFY,RELIANCE&timeframe=daily&period=90`,
      );
      await expect(page.getByText("No correlation data available")).toHaveCount(0);
      await expect(page.getByText("No chart data available")).toHaveCount(0);
      await expect(page.locator("[data-compact-stat]").filter({ hasText: "Symbols" })).toContainText("3");
      await assertChartPainted(page, "correlation-matrix");
      await assertChartPainted(page, "correlation-chart");
      await capture(page, "correlation-loaded");
      expect(consoleErrors).toEqual([]);
    });

    test("correlation-period", async ({ page }) => {
      const consoleErrors = collectConsoleErrors(page, ["Failed to load resource", "status of 500"]);
      await setupCorrelationPage(page);
      await expect(page.getByText("No correlation data available")).toBeVisible();
      const control = page.getByTestId("correlation-period");
      await expect(control).toBeVisible();
      await expect(control.locator("select")).toBeVisible();
      const labels = await control
        .locator("option")
        .evaluateAll((options) => options.map((option) => option.textContent?.trim() ?? ""));
      // The first option is the disabled placeholder, not a period.
      expect(labels.slice(1)).toEqual(["30d", "90d", "180d", "1Y"]);
      await expect(control.locator("select")).toHaveValue("90");
      // The tooltip is native browser chrome, never painted in a PNG: assert
      // the DOM title that produces it, then photograph the closed control.
      await expect(control.locator("..")).toHaveAttribute("title", "90 days of daily bars");
      await assertMatrixOverlayContained(page, "No correlation data available");
      await capture(page, "correlation-period");
      expect(consoleErrors).toEqual([]);
    });

    test("correlation-loading", async ({ page }) => {
      const consoleErrors = collectConsoleErrors(page, ["Failed to load resource", "status of 500"]);
      await setupCorrelationPage(
        page,
        `${CORRELATION_PATH}?symbols=TCS,INFY,RELIANCE&timeframe=daily&period=90`,
        "loading",
      );
      // The held-open request leaves the app in its genuine pending state:
      // both panels show their own spinner/label, never invented component state.
      await expect(page.getByText("Loading correlation data...")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText("Loading chart data...")).toBeVisible();
      await assertMatrixOverlayContained(page, "Loading correlation data...");
      await expect(page.getByText("No correlation data available")).toHaveCount(0);
      // The chart's canvas mounts after loadEcharts resolves. Without waiting
      // for it explicitly, the narrow frame can catch the pre-canvas paint.
      await expect(page.getByTestId("correlation-chart").locator("canvas").first()).toBeVisible();
      await waitForSettled(page, '[data-testid="correlation-chart"] canvas');
      await capture(page, "correlation-loading");
      expect(consoleErrors).toEqual([]);
    });

    test("correlation-error", async ({ page }) => {
      // Chromium logs its own resource line for the deliberate HTTP 500; the
      // app's console/page errors still fail the capture.
      const consoleErrors = collectConsoleErrors(page, ["Failed to load resource", "status of 500"]);
      let requests = 0;
      await pinTextRendering(page);
      await blockCaptureNoise(page);
      await setupApiMocks(page);
      await setupCorrelationMocks(page);
      await setupUserConfigMocks(page);
      await loginAsTestUser(page);
      await page.route(apiRoute("correlation"), (route) => {
        requests += 1;
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ detail: CORRELATION_ERROR_DETAIL }),
        });
      });
      await setupSnapshot(page, "full");
      await page.goto(
        `${CORRELATION_PATH}?symbols=TCS,INFY,RELIANCE&timeframe=daily&period=90`,
      );
      const alert = page.locator('[data-testid="correlation-tab"] [role="alert"]');
      await expect(alert).toBeVisible({ timeout: 30_000 });
      await expect(alert).toHaveText(CORRELATION_ERROR_DETAIL);
      // The correlation panel has no dedicated "Retry" control: Calculate is
      // the retry affordance. Assert it is usable and actually re-issues POST.
      const retry = page.getByRole("button", { name: "Calculate" });
      await expect(retry).toBeVisible();
      await expect(retry).toBeEnabled();
      await expect(page.getByText("No correlation data available")).toBeVisible();
      await assertMatrixOverlayContained(page, "No correlation data available");
      await expect(page.getByTestId("correlation-chart").locator("canvas").first()).toBeVisible();
      await waitForSettled(page, '[data-testid="correlation-chart"] canvas');
      const requestsBeforeCapture = requests;
      await capture(page, "correlation-error");
      await retry.click();
      await expect.poll(() => requests).toBe(requestsBeforeCapture + 1);
      expect(consoleErrors).toEqual([]);
    });

    test("trending-gap-header", async ({ page }) => {
      const consoleErrors = collectConsoleErrors(page, ["Failed to load resource", "status of 500"]);
      await setupTrendingPage(page);
      const header = page
        .locator('[data-testid="screener-table"] thead th')
        .filter({ hasText: "52W Gap %" });
      await expect(header.first()).toHaveText(/52W Gap %/);
      const reveal = async () => {
        // The header lives in the table's own horizontal scrollers
        // (.paper-tanstack-scroll inside screener-table-scroll-wrapper), so
        // scroll those only, minimally. scrollIntoView({inline:"center"})
        // also scrolls the document when the container cannot centre the
        // header, pushing the sidebar and SYMBOL column out of frame.
        await header.first().evaluate((node) => {
          const scrollNearest = (scroller: HTMLElement | null) => {
            if (!scroller) return;
            const rect = node.getBoundingClientRect();
            const box = scroller.getBoundingClientRect();
            const viewLeft = box.left + scroller.clientLeft;
            const viewTop = box.top + scroller.clientTop;
            if (rect.left < viewLeft) scroller.scrollLeft -= viewLeft - rect.left;
            else if (rect.right > viewLeft + scroller.clientWidth) {
              scroller.scrollLeft += rect.right - (viewLeft + scroller.clientWidth);
            }
            if (rect.top < viewTop) scroller.scrollTop -= viewTop - rect.top;
            else if (rect.bottom > viewTop + scroller.clientHeight) {
              scroller.scrollTop += rect.bottom - (viewTop + scroller.clientHeight);
            }
          };
          scrollNearest(node.closest(".paper-tanstack-scroll") as HTMLElement | null);
          scrollNearest(
            node.closest('[data-testid="screener-table-scroll-wrapper"]') as HTMLElement | null,
          );
          window.scrollTo({ top: 0, left: 0, behavior: "instant" });
        });
        await expect
          .poll(
            async () => {
              const box = await header.first().boundingBox();
              if (!box) return false;
              const size = page.viewportSize()!;
              return (
                box.x >= 0 &&
                box.y >= 0 &&
                box.x + box.width <= size.width &&
                box.y + box.height <= size.height
              );
            },
            { timeout: 10_000 },
          )
          .toBe(true);
      };
      await capture(page, "trending-gap-header", reveal);
      expect(consoleErrors).toEqual([]);
    });
  });
}

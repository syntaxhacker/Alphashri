/**
 * Route-level screenshot evidence for the F&O screener put mode
 * (`/screener/fno`). One fixture, two sides, three states.
 *
 * The live scanner needs an Upstox chain and a market session, so this spec
 * answers `/api/options/screener` from a frozen, deterministic payload with
 * real NSE symbols. `side` in the request selects the Call or Put book; the
 * put rows carry the put-only columns (PCR, PE OI Δ, PUT VOL%).
 *
 * Captures:
 *   fno-calls-default      · Calls / Cheap Momentum              · 1600×1000, 390×844
 *   fno-puts-default       · Puts / Put Momentum                 · 1600×1000, 390×844
 *   fno-puts-metrics-mobile· Puts scrolled to PCR/PE OI Δ/VOL%   · 390×844
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import {
  loginAsTestUser,
  setupApiMocks,
  setupFnoScreenerMocks,
  setupOptionDockMocks,
} from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";

const EVIDENCE = process.env.SCREENSHOT_EVIDENCE === "1";
const REPO_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const EVIDENCE_DIR = process.env.FNO_EVIDENCE_DIR
  ? path.resolve(process.env.FNO_EVIDENCE_DIR)
  : path.join(REPO_ROOT, "docs", "screenshots", "fno-put-mode");

const AS_OF = "2026-11-26T10:34:00+05:30";
const EXPIRY = "2026-12-29";
const VIEWPORTS = [
  { width: 1600, height: 1000 },
  { width: 390, height: 844 },
] as const;

interface Row {
  symbol: string;
  spot: number;
  d1: number;
  d5: number;
  vol: number;
  otm: number;
  setup: "WEAK" | "BASE" | "NEAR" | "WATCH";
  strike: number;
  premium: number;
  cost: number;
  pop: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  iv: number;
  oi: number;
  spread: number;
  est: number;
  pcr?: number;
  oiDelta?: number;
  volShare?: number;
}

const PUT_ROWS: Row[] = [
  { symbol: "NESTLEIND", spot: 1291.2, d1: 0.6, d5: -0.25, vol: 1.12, otm: 7.06, setup: "WEAK", strike: 1200, premium: 4.7, cost: 2350, pop: 11.2, delta: -0.11, gamma: 0, theta: -0.29, vega: 0.67, iv: 23.9, oi: 110000, spread: 4.2, est: 76.5, pcr: 0.63, oiDelta: 28500, volShare: 0.341 },
  { symbol: "M&M", spot: 3401.0, d1: 0.23, d5: -1.88, vol: 1.03, otm: 8.85, setup: "BASE", strike: 3100, premium: 12.0, cost: 2400, pop: 10.0, delta: -0.1, gamma: 0, theta: -0.81, vega: 1.58, iv: 27.8, oi: 110000, spread: 1.7, est: 67.7, pcr: 0.67, oiDelta: 123800, volShare: 0.403 },
  { symbol: "ICICIGI", spot: 1707.1, d1: 0.74, d5: -0.7, vol: 1.1, otm: 6.27, setup: "BASE", strike: 1600, premium: 9.3, cost: 3023, pop: 14.3, delta: -0.15, gamma: 0, theta: -0.51, vega: 1.07, iv: 25.6, oi: 67000, spread: 3.3, est: 65.5, pcr: 0.47, oiDelta: 13000, volShare: 0.272 },
  { symbol: "TVSMOTOR", spot: 4443.0, d1: 0.26, d5: -3.47, vol: 1.95, otm: 9.97, setup: "WEAK", strike: 4000, premium: 16.4, cost: 2870, pop: 9.6, delta: -0.09, gamma: 0, theta: -1.14, vega: 1.97, iv: 31.3, oi: 94000, spread: 1.2, est: 58.1, pcr: 0.76, oiDelta: 134575, volShare: 0.293 },
  { symbol: "INDIANB", spot: 922.95, d1: -3.53, d5: -0.62, vol: 1.63, otm: 7.9, setup: "WEAK", strike: 850, premium: 4.9, cost: 4900, pop: 13.0, delta: -0.13, gamma: 0, theta: -0.29, vega: 0.53, iv: 29.3, oi: 53000, spread: 3.1, est: 58.0, pcr: 0.62, oiDelta: 41000, volShare: 0.329 },
  { symbol: "HEROMOTOCO", spot: 5394.0, d1: 0.92, d5: -1.54, vol: 1.37, otm: 7.3, setup: "WEAK", strike: 5000, premium: 34.0, cost: 5100, pop: 14.5, delta: -0.15, gamma: 0, theta: -1.83, vega: 3.39, iv: 29.4, oi: 110000, spread: 1.8, est: 54.9, pcr: 0.64, oiDelta: 119700, volShare: 0.433 },
  { symbol: "GMRAIRPORT", spot: 98.59, d1: -2.85, d5: -2.25, vol: 1.38, otm: 8.71, setup: "WEAK", strike: 90, premium: 0.52, cost: 3627, pop: 12.1, delta: -0.12, gamma: 0.02, theta: -0.03, vega: 0.05, iv: 31.2, oi: 1820000, spread: 7.7, est: 53.3, pcr: 0.67, oiDelta: 146475, volShare: 0.234 },
  { symbol: "BAJAJ-AUTO", spot: 10252.0, d1: 0, d5: -3.84, vol: 1.64, otm: 2.46, setup: "WEAK", strike: 10000, premium: 163.45, cost: 12259, pop: 27.7, delta: -0.34, gamma: 0, theta: -4.72, vega: 10.24, iv: 25.1, oi: 74200, spread: 0.7, est: 48.7, pcr: 0.47, oiDelta: 27300, volShare: 0.294 },
  { symbol: "HYUNDAI", spot: 1981.1, d1: 0.3, d5: -8.12, vol: 1.28, otm: 9.14, setup: "WEAK", strike: 1800, premium: 14.0, cost: 3850, pop: 14.6, delta: -0.14, gamma: 0, theta: -0.76, vega: 1.23, iv: 33.7, oi: 120000, spread: 1.6, est: 48.2, pcr: 0.5, oiDelta: 7700, volShare: 0.205 },
  { symbol: "ADANIENT", spot: 2604.4, d1: 0.8, d5: -2.24, vol: 1.95, otm: 9.77, setup: "WEAK", strike: 2350, premium: 16.8, cost: 5191, pop: 13.1, delta: -0.13, gamma: 0, theta: -0.98, vega: 1.48, iv: 36.0, oi: 66700, spread: 1.2, est: 45.6, pcr: 0.64, oiDelta: 34608, volShare: 0.24 },
  { symbol: "ADANIPOWER", spot: 199.11, d1: -0.32, d5: -3.54, vol: 1.46, otm: 9.6, setup: "WEAK", strike: 180, premium: 1.6, cost: 5680, pop: 14.8, delta: -0.14, gamma: 0.01, theta: -0.09, vega: 0.12, iv: 38.1, oi: 1030000, spread: 2.5, est: 41.1, pcr: 0.66, oiDelta: 315950, volShare: 0.22 },
  { symbol: "SHIRAMFIN", spot: 911.3, d1: -2.0, d5: -7.56, vol: 1.13, otm: 7.82, setup: "WEAK", strike: 840, premium: 9.25, cost: 7631, pop: 17.5, delta: -0.18, gamma: 0, theta: -0.44, vega: 0.65, iv: 36.5, oi: 830000, spread: 1.6, est: 40.3, pcr: 0.53, oiDelta: 716925, volShare: 0.421 },
  { symbol: "ASHOKLEY", spot: 150.12, d1: -2.71, d5: -6.68, vol: 1.13, otm: 8.41, setup: "WEAK", strike: 137.5, premium: 1.49, cost: 7450, pop: 17.2, delta: -0.17, gamma: 0.02, theta: -0.07, vega: 0.1, iv: 38.1, oi: 1380000, spread: 2.0, est: 39.6, pcr: 0.55, oiDelta: 1370000, volShare: 0.259 },
  { symbol: "KEI", spot: 3810.2, d1: 0.38, d5: -1.18, vol: 1.44, otm: 8.14, setup: "WEAK", strike: 3500, premium: 40.9, cost: 7158, pop: 17.9, delta: -0.18, gamma: 0, theta: -1.91, vega: 2.76, iv: 37.7, oi: 62100, spread: 1.1, est: 38.9, pcr: 0.56, oiDelta: 38150, volShare: 0.202 },
  { symbol: "ADANIGREEN", spot: 1226.1, d1: 0.69, d5: -12.65, vol: 2.86, otm: 8.65, setup: "WEAK", strike: 1120, premium: 14.7, cost: 8820, pop: 18.2, delta: -0.18, gamma: 0, theta: -0.68, vega: 0.89, iv: 41.6, oi: 160000, spread: 1.4, est: 34.4, pcr: 0.53, oiDelta: 411600, volShare: 0.197 },
];

const CALL_ROWS: Row[] = [
  { symbol: "BEL", spot: 414.15, d1: 2.17, d5: 6.0, vol: 1.2, otm: 9.86, setup: "NEAR", strike: 455, premium: 1.95, cost: 2779, pop: 10.2, delta: 0.13, gamma: 0.01, theta: -0.12, vega: 0.24, iv: 27.3, oi: 400000, spread: 2.7, est: 66.2 },
  { symbol: "PIND", spot: 1640.0, d1: 2.52, d5: 6.3, vol: 1.17, otm: 9.76, setup: "WATCH", strike: 1800, premium: 16.75, cost: 2931, pop: 14.9, delta: 0.2, gamma: 0, theta: -0.81, vega: 1.25, iv: 35.2, oi: 370000, spread: 1.8, est: 44.6 },
];

function response(side: "call" | "put") {
  const rows = side === "put" ? PUT_ROWS : CALL_ROWS;
  return {
    status: "ok",
    side,
    as_of: AS_OF,
    expiry: EXPIRY,
    expiries: [
      { date: EXPIRY, days_to_expiry: 27 },
      { date: "2027-01-26", days_to_expiry: 55 },
    ],
    preset: side === "put" ? "put_momentum" : "cheap_momentum",
    scanned: 120,
    matched: rows.length,
    stale: false,
    warnings: [],
    errors: [],
    rows: rows.map((row) => ({
      symbol: row.symbol,
      spot: row.spot,
      d1: row.d1,
      d5: row.d5,
      vol_ratio: row.vol,
      above20: row.setup === "WEAK" ? 0 : 1,
      setup: row.setup,
      call: `${row.symbol}${EXPIRY.replace(/-/g, "")}${row.strike}${side === "put" ? "PE" : "CE"}`,
      contract: `${row.strike} ${side === "put" ? "PE" : "CE"}`,
      strike: row.strike,
      otm_pct: row.otm,
      premium: row.premium,
      cost_lot: row.cost,
      breakeven: side === "put" ? row.strike - row.premium : row.strike + row.premium,
      pop: row.pop,
      delta: row.delta,
      gamma: row.gamma,
      theta: row.theta,
      vega: row.vega,
      iv: row.iv,
      oi: row.oi,
      volume: Math.round(row.oi * 0.3),
      spread_pct: row.spread,
      move_2pct_est: row.est,
      ...(side === "put"
        ? {
            side: "put" as const,
            pcr: row.pcr,
            pe_oi_doi: row.oiDelta,
            pe_vol_share: row.volShare,
          }
        : { side: "call" as const }),
    })),
  };
}

async function setup(page: Page): Promise<void> {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupFnoScreenerMocks(page);
  await setupOptionDockMocks(page);
  await page.route(apiRoute("options/screener"), async (route) => {
    const url = new URL(route.request().url());
    const side = url.searchParams.get("side") === "put" ? "put" : "call";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(response(side)),
    });
  });
}

async function capture(page: Page, name: string): Promise<void> {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  for (const { width, height } of VIEWPORTS) {
    await page.setViewportSize({ width, height });
    await page.goto("/screener/fno", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("fno-table")).toBeVisible({ timeout: 20000 });
    if (name.includes("puts")) {
      await expect(page.getByTestId("fno-row-BEL")).toBeVisible({ timeout: 20000 });
      await page.getByTestId("fno-side").getByText("Puts", { exact: true }).click();
      await expect(page.getByTestId("fno-row-NESTLEIND")).toContainText("PE");      await expect(page.getByTestId("fno-preset-put_momentum")).toHaveAttribute("aria-selected", "true");
      await expect(page.getByTestId("fno-cell-pcr-NESTLEIND")).toHaveText("0.63");
      const table = page.getByTestId("fno-table");
      const box = await table.boundingBox();
      expect(box, "fno table has a box").not.toBeNull();
      const viewport = page.viewportSize()!;
      // The table is wider than the phone; its scroll container must be inside
      // the viewport and own the overflow, not the document.
      const scroller = await table.evaluate((el) => {
        for (let n: HTMLElement | null = el.parentElement; n; n = n.parentElement) {
          const style = getComputedStyle(n);
          if (style.overflowX === "auto" || style.overflowX === "scroll") {
            const r = n.getBoundingClientRect();
            return {
              x: Math.round(r.x), right: Math.round(r.right),
              clientW: n.clientWidth, scrollW: n.scrollWidth,
            };
          }
        }
        return null;
      });
      expect(scroller, "the wide table has a horizontal scroll container").not.toBeNull();
      expect(scroller!.x).toBeGreaterThanOrEqual(0);
      expect(scroller!.right).toBeLessThanOrEqual(viewport.width + 1);
      expect(scroller!.scrollW, "the table overflows its scroller, not the page").toBeGreaterThan(scroller!.clientW);
      const doc = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
      }));
      expect(doc.doc, "390 has no document-level horizontal overflow").toBeLessThanOrEqual(viewport.width + 1);
      expect(doc.body, "390 has no body-level horizontal overflow").toBeLessThanOrEqual(viewport.width + 1);
      // Both viewports show the as-of stamp.
      await expect(page.getByTestId("fno-as-of")).toBeVisible();
      await expect(page.getByTestId("fno-as-of")).toContainText("as of 10:34");
    }
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, `fno-${name}-${width}.png`),
      fullPage: false,
    });
  }
}

test("fno calls default", async ({ page }) => {
  test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
  await setup(page);
  await capture(page, "calls");
});

test("fno puts default + metrics", async ({ page }) => {
  test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
  await setup(page);
  await capture(page, "puts");

  // 390: scroll the wide table to the put-only metric columns.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/screener/fno", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("fno-table")).toBeVisible({ timeout: 20000 });
  await page.getByTestId("fno-side").getByText("Puts", { exact: true }).click();
  const pcr = page.getByTestId("fno-cell-pcr-NESTLEIND");
  const putVol = page.getByTestId("fno-cell-put-vol-NESTLEIND");
  await expect(pcr).toBeVisible();
  // Scroll to the last of the three put-only columns so the whole trio stays
  // in the frame instead of clipping the PUT VOL% header at the right edge.
  await putVol.scrollIntoViewIfNeeded();
  await expect(pcr).toBeVisible();
  await expect(page.getByTestId("fno-cell-pe-oi-doi-NESTLEIND")).toBeVisible();
  await expect(putVol).toBeVisible();
  await page.screenshot({
    path: path.join(EVIDENCE_DIR, "fno-puts-390-metrics.png"),
    fullPage: false,
  });
});

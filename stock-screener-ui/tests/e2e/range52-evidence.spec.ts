/**
 * Range52 evidence captures for docs/screenshots/range52-lab (manifest.json).
 * This spec owns the seven states not covered by
 * range52-untouched-evidence.spec.ts (timeline-untouched, timeline-30dplus):
 * timeline-today, timeline-yesterday, timeline-low, range-high, range-low,
 * both-ends, quadrant-high, plus loading/error states named
 * `range52-loading-*`/`range52-error-*`. Filenames below are exactly the
 * manifest's, except the loading/error pair which follows the same pattern.
 *
 * Deterministic route mocks only: a fixed market snapshot plus a fixed
 * LevelBook bulk payload per state. Current-UI mapping notes:
 * - "today" is the atClose touch window (touch date = snapshot as-of date);
 *   "yesterday" (as-of − 1) falls in that same window in the current date
 *   taxonomy and groups under its own date header.
 * - Fixture symbols are real NSE tickers with deterministic mock values
 *   (route-mocked snapshot/bulk above); bulk touch dates/ages are fixtures.
 * - The both-ends frame selects the view's "Both ends >10d" segment, which
 *   applies the range52Metrics both10 predicate (both sides >10d untouched).
 *
 * Run (writes the committed evidence PNGs):
 *   SCREENSHOT_EVIDENCE=1 npx playwright test tests/e2e/range52-evidence.spec.ts \
 *     -c playwright.evidence.config.ts
 */
import { expect, test, type Page } from "@playwright/test";
import { loginAsTestUser, setupApiMocks, setupUserConfigMocks } from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";
import { blockCaptureNoise, waitForSettled } from "./helpers/evidenceFast";

const SHOT_DIR = "docs/screenshots/range52-lab";
const EVIDENCE = process.env.SCREENSHOT_EVIDENCE === "1";
const RANGE52_PATH = "/screener?tab=market&view=vis&vis=range52";

const VIEWPORTS = [
  { width: 1600, height: 1000 },
  { width: 390, height: 844 },
] as const;

/** Mirrors manifest.json `states[].files` for the states this spec owns. */
const STATE_FILES = {
  "range52-timeline-today": {
    1600: "range52-timeline-today-1600x1000.png",
    390: "range52-timeline-today-390x844.png",
  },
  "range52-timeline-yesterday": {
    1600: "range52-timeline-yesterday-1600x1000.png",
    390: "range52-timeline-yesterday-390x844.png",
  },
  "range52-timeline-low": {
    1600: "range52-timeline-low-1600x1000.png",
    390: "range52-timeline-low-390x844.png",
  },
  "range52-range-high": {
    1600: "range52-range-high-1600x1000.png",
    390: "range52-range-high-390x844.png",
  },
  "range52-range-low": {
    1600: "range52-range-low-1600x1000.png",
    390: "range52-range-low-390x844.png",
  },
  "range52-both-ends": {
    1600: "range52-both-ends-1600x1000.png",
    390: "range52-both-ends-390x844.png",
  },
  "range52-quadrant-high": {
    1600: "range52-quadrant-high-1600x1000.png",
    390: "range52-quadrant-high-390x844.png",
  },
  "range52-loading": {
    1600: "range52-loading-1600x1000.png",
    390: "range52-loading-390x844.png",
  },
  "range52-error": {
    1600: "range52-error-1600x1000.png",
    390: "range52-error-390x844.png",
  },
} as const;

type StateId = keyof typeof STATE_FILES;
type ViewportWidth = (typeof VIEWPORTS)[number]["width"];

// Same snapshot fixture shape as range52-untouched-evidence.spec.ts.
const SNAPSHOT_ROWS = [
  { symbol: "RELIANCE", name: "Reliance Industries Ltd", sector: "ETF", close: 240, change: 0.5, high: 246, low: 200, pos: 88, toHigh: -2.4, fromLow: 20, cap: 5000 },
  { symbol: "TCS", name: "Tata Consultancy Services Ltd", sector: "Technology", close: 100, change: -0.2, high: 102.5, low: 80, pos: 78, toHigh: -2.49, fromLow: 25, cap: 1000 },
  { symbol: "INFY", name: "Infosys Ltd", sector: "Energy", close: 50, change: 1.0, high: 51.6, low: 40, pos: 62, toHigh: -3.13, fromLow: 25, cap: 800 },
  { symbol: "HDFCBANK", name: "HDFC Bank Ltd", sector: "ETF", close: 1000, change: 0.1, high: 1010, low: 995, pos: 33, toHigh: -1.0, fromLow: 0.5, cap: 2000 },
  { symbol: "SBIN", name: "State Bank of India", sector: "Finance", close: 200, change: 0.3, high: 210, low: 180, pos: 67, toHigh: -4.8, fromLow: 11.1, cap: 900 },
  { symbol: "ONGC", name: "ONGC Ltd", sector: "Energy", close: 260, change: 0.8, high: 270, low: 220, pos: 72, toHigh: -3.7, fromLow: 18.2, cap: 1200 },
  { symbol: "COALINDIA", name: "Coal India Ltd", sector: "Energy", close: 400, change: 0.2, high: 420, low: 350, pos: 58, toHigh: -4.8, fromLow: 14.3, cap: 3000 },
  { symbol: "TATAPOWER", name: "Tata Power Ltd", sector: "Materials", close: 150, change: 0.4, high: 180, low: 120, pos: 50, toHigh: -16.7, fromLow: 25, cap: 600 },
  { symbol: "ITC", name: "ITC Ltd", sector: "FMCG", close: 420, change: 0.8, high: 440, low: 350, pos: 78, toHigh: -4.5, fromLow: 20, cap: 4500 },
  { symbol: "TITAN", name: "Titan Company Ltd", sector: "Consumer Durables", close: 3300, change: -0.6, high: 3600, low: 2700, pos: 62, toHigh: -8.3, fromLow: 22.2, cap: 3000 },
  { symbol: "SUNPHARMA", name: "Sun Pharmaceutical Industries Ltd", sector: "Pharma", close: 1650, change: 1.4, high: 1720, low: 1300, pos: 83, toHigh: -4.1, fromLow: 26.9, cap: 2500 },
  { symbol: "POWERGRID", name: "Power Grid Corporation of India Ltd", sector: "Power", close: 290, change: 0.3, high: 305, low: 240, pos: 77, toHigh: -4.9, fromLow: 20.8, cap: 2200 },
];

function snapshotBody(): string {
  const rows = SNAPSHOT_ROWS.map((s) => ({
    symbol: s.symbol,
    name: s.name,
    sector: s.sector,
    exchange: "NSE",
    currency: "INR",
    close: s.close,
    change: s.change,
    high_52w: s.high,
    low_52w: s.low,
    pos_52w: s.pos,
    to_52w_high_pct: s.toHigh,
    from_52w_low_pct: s.fromLow,
    market_cap_cr: s.cap,
    cap_tier: "large",
    volume: 1000,
    avg_volume: 1000,
    fno: false,
    etf: s.symbol.includes("ETF"),
  }));
  return JSON.stringify({ as_of: "2026-12-04T09:15:00+05:30", universe: "all_equity", total: rows.length, update_mode: "intraday", rows });
}

interface BulkTouch {
  highDays: number;
  highDate: string;
  lowDays: number;
  lowDate: string;
}

function bulkEntry(symbol: string, touch: BulkTouch) {
  const row = SNAPSHOT_ROWS.find((r) => r.symbol === symbol)!;
  return {
    high: row.high,
    low: row.low,
    close: row.close,
    days_ago: touch.highDays,
    low_days_ago: touch.lowDays,
    high_touches: 1,
    low_touches: 1,
    high_last_touch: touch.highDate,
    low_last_touch: touch.lowDate,
  };
}

function bulkRows(entries: Array<[string, BulkTouch]>): Record<string, ReturnType<typeof bulkEntry>> {
  return Object.fromEntries(entries.map(([symbol, touch]) => [symbol, bulkEntry(symbol, touch)]));
}

/** Every row dated, both sides — the shared fixture for range/quadrant frames. */
const FULL_BULK = bulkRows([
  ["RELIANCE", { highDays: 0, highDate: "2026-12-04", lowDays: 9, lowDate: "2026-11-25" }],
  ["TCS", { highDays: 0, highDate: "2026-12-04", lowDays: 20, lowDate: "2026-11-14" }],
  ["INFY", { highDays: 1, highDate: "2026-12-03", lowDays: 5, lowDate: "2026-11-29" }],
  ["HDFCBANK", { highDays: 7, highDate: "2026-11-27", lowDays: 30, lowDate: "2026-11-04" }],
  ["SBIN", { highDays: 14, highDate: "2026-11-20", lowDays: 4, lowDate: "2026-11-30" }],
  ["ONGC", { highDays: 45, highDate: "2026-10-20", lowDays: 40, lowDate: "2026-10-25" }],
  ["COALINDIA", { highDays: 33, highDate: "2026-11-01", lowDays: 50, lowDate: "2026-10-15" }],
  ["TATAPOWER", { highDays: 90, highDate: "2026-09-05", lowDays: 60, lowDate: "2026-10-05" }],
  ["ITC", { highDays: 3, highDate: "2026-12-01", lowDays: 25, lowDate: "2026-11-09" }],
  ["TITAN", { highDays: 12, highDate: "2026-11-22", lowDays: 2, lowDate: "2026-12-02" }],
  ["SUNPHARMA", { highDays: 6, highDate: "2026-11-28", lowDays: 18, lowDate: "2026-11-16" }],
  ["POWERGRID", { highDays: 21, highDate: "2026-11-13", lowDays: 0, lowDate: "2026-12-04" }],
]);

type BulkMode = "ok" | "loading" | "error";

/** Holds a response until released, so the loading frame needs no sleep. */
function deferredGate() {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

/** Exact-path matcher for the bulk endpoint overrides. */
function week52BulkPath(url: URL): boolean {
  return url.pathname === "/api/levels/bulk/week52";
}

async function setupRange52Page(
  page: Page,
  bulk: Record<string, unknown>,
  mode: BulkMode = "ok",
): Promise<() => void> {
  const { gate, release } = deferredGate();
  await blockCaptureNoise(page);
  await setupApiMocks(page);
  await setupUserConfigMocks(page);
  await loginAsTestUser(page);
  await page.route(apiRoute("market/snapshot"), (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: snapshotBody() }),
  );
  const bulkBody = JSON.stringify({ as_of: "2026-12-04", source_hash: "x", rows: bulk });
  if (mode === "loading") {
    await page.route(week52BulkPath, async (route) => {
      await gate;
      // Teardown/navigation can abort the held request before the gate opens.
      await route
        .fulfill({ status: 200, contentType: "application/json", body: bulkBody })
        .catch(() => {});
    });
  } else if (mode === "error") {
    await page.route(week52BulkPath, (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ detail: "evidence fixture: upstream 500" }),
      }),
    );
  } else {
    await page.route(/levels\/bulk\/week52/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: bulkBody,
      }),
    );
  }
  await page.goto(RANGE52_PATH);
  if (mode === "ok") {
    await expect(page.getByTestId("range52-view")).toBeVisible({ timeout: 30_000 });
    // The toolbar paints before the snapshot + bulk merge lands; every later
    // assertion keys off rendered rows, so wait for the merged list itself.
    await expect(page.locator('[data-testid^="range52-row-"]').first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId("range52-histogram-panel")).toBeVisible({ timeout: 30_000 });
  }
  return release;
}

/** Scroll the segmented button into its track's view, click, and prove the
 *  control applied the value before any downstream row/group assertion. */
async function clickSegmented(page: Page, selectorTestId: string, value: string): Promise<void> {
  const button = page.getByTestId(selectorTestId).locator(`button[data-value="${value}"]`);
  // First chips are already at the track's left edge: dispatch the click
  // directly — Playwright's actionability scrolling would nudge the rail
  // off 0 and cover the label with the cue gutter at capture time.
  const isFirstChip = await button.evaluate(
    (el) => el === el.parentElement?.querySelector("button"),
  );
  if (isFirstChip) {
    await button.evaluate((el) => el.click());
  } else {
    await button.scrollIntoViewIfNeeded({ timeout: 15_000 });
    await button.click();
  }
  await expect(button).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
}

async function clickTouchWindow(page: Page, value: string): Promise<void> {
  await clickSegmented(page, "range52-touch-selector", value);
}

async function clickSide(page: Page, side: "high" | "low"): Promise<void> {
  await clickSegmented(page, "range52-side-selector", side);
}

/** ECharts paints asynchronously on its own canvas; visibility of the canvas
 *  element alone does not prove the quadrant rendered. Poll painted pixels
 *  (same read as screener-vis-consistency-evidence) with a bounded budget.
 *  The first quadrant capture also pays the dev server's cold ECharts chunk
 *  transform under parallel workers, hence the longer budget (the describe
 *  hook below raises the per-test timeout to fit setup + poll + settle). */
async function expectQuadrantPainted(page: Page): Promise<void> {
  const canvas = page.getByTestId("range52-canvas").locator("canvas").first();
  await expect(canvas).toBeAttached({ timeout: 60_000 });
  await expect
    .poll(
      async () =>
        await canvas.evaluate((element: HTMLCanvasElement) => {
          if (element.width === 0 || element.height === 0) return 0;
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
      { timeout: 60_000 },
    )
    .toBeGreaterThan(150);
}

/** Reset the list scrollport to its start immediately before capture, so
 *  the frame opens on the first groups like every other list state instead
 *  of stranding the tail over a void. Evaluate-set (same style as
 *  resetTouchRail): no wait — scrollTop applies synchronously and shoot()
 *  settles afterwards. */
async function scrollListToTop(page: Page): Promise<void> {
  await page.getByTestId("range52-list").evaluate((el) => {
    el.scrollTop = 0;
  });
}

/**
 * 1600 only (F5): the market status bar overlays the list's bottom edge, so
 * scrolling to the very end hides the last row beneath it and strands its
 * group header at the overlay edge. Align the second-to-last row's bottom
 * just above the status bar instead — that row closes the frame complete
 * and the last header falls behind the overlay. Rect-based, so it tracks
 * layout changes in either lane.
 */
async function scrollListEndAboveStatusBar(page: Page): Promise<void> {
  await page.getByTestId("range52-list").evaluate((el) => {
    const status = document.querySelector('[data-testid="market-status-bar"]');
    const rows = el.querySelectorAll('[data-testid^="range52-row-"]');
    const target = rows[rows.length - 2] ?? rows[rows.length - 1];
    if (!status || !target) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    const delta = target.getBoundingClientRect().bottom - status.getBoundingClientRect().top;
    el.scrollTop += delta + 2;
  });
}

/**
 * The touch rail auto-reveals its active chip, so at 390 the first chips
 * scroll out of the frame (F6). Reset the rail to its start immediately
 * before capture, and wait for the left-cue gutter to clear so the
 * re-render after the scroll event has landed before the screenshot.
 */
async function resetTouchRail(page: Page): Promise<void> {
  await page.getByTestId("range52-touch-selector").evaluate((el) => {
    el.scrollLeft = 0;
  });
  await expect(page.getByTestId("range52-touch-scroll-left")).toHaveCount(0, { timeout: 5_000 });
}

async function shoot(page: Page, stateId: StateId, width: ViewportWidth, settleSelector: string): Promise<void> {
  await waitForSettled(page, settleSelector, { timeout: 40_000 });
  // F6: every 390 frame opens on the touch rail's first chip. The reset is
  // a no-op for states already resting at scrollLeft 0 (atClose windows).
  if (width === 390) {
    await resetTouchRail(page);
  }
  await page.screenshot({ path: `${SHOT_DIR}/${STATE_FILES[stateId][width]}` });
}

test.describe("range52 evidence", () => {
  // The evidence config's 60s per-test cap is shorter than setup polls +
  // confirmed clicks + painted-pixel poll + settle under parallel load
  // (cold dev-server transforms hit whichever 1600 test runs first). These
  // captures are throughput work, not behaviour asserts: budget 180s.
  test.beforeEach(() => {
    test.setTimeout(180_000);
  });
  for (const vp of VIEWPORTS) {
    test(`range52-timeline-today ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      await setupRange52Page(
        page,
        bulkRows([
          ["RELIANCE", { highDays: 0, highDate: "2026-12-04", lowDays: 30, lowDate: "2026-11-04" }],
          ["TCS", { highDays: 0, highDate: "2026-12-04", lowDays: 20, lowDate: "2026-11-14" }],
          ["ITC", { highDays: 0, highDate: "2026-12-04", lowDays: 15, lowDate: "2026-11-19" }],
          ["TITAN", { highDays: 0, highDate: "2026-12-04", lowDays: 40, lowDate: "2026-10-25" }],
          ["HDFCBANK", { highDays: 0, highDate: "2026-12-04", lowDays: 18, lowDate: "2026-11-16" }],
          ["SBIN", { highDays: 0, highDate: "2026-12-04", lowDays: 26, lowDate: "2026-11-08" }],
          ["ONGC", { highDays: 0, highDate: "2026-12-04", lowDays: 12, lowDate: "2026-11-22" }],
          ["SUNPHARMA", { highDays: 0, highDate: "2026-12-04", lowDays: 22, lowDate: "2026-11-12" }],
        ]),
      );
      await clickTouchWindow(page, "atClose");
      await expect(page.getByTestId("range52-group-header-2026-12-04")).toContainText("High last touched", {
        timeout: 30_000,
      });
      await expect(page.getByTestId("range52-row-RELIANCE")).toBeVisible({ timeout: 30_000 });
      await shoot(page, "range52-timeline-today", vp.width, '[data-testid="range52-list"]');
    });

    test(`range52-timeline-yesterday ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      await setupRange52Page(
        page,
        bulkRows([
          ["INFY", { highDays: 1, highDate: "2026-12-03", lowDays: 5, lowDate: "2026-11-29" }],
          ["SUNPHARMA", { highDays: 1, highDate: "2026-12-03", lowDays: 12, lowDate: "2026-11-22" }],
          ["POWERGRID", { highDays: 1, highDate: "2026-12-03", lowDays: 8, lowDate: "2026-11-26" }],
          ["COALINDIA", { highDays: 1, highDate: "2026-12-03", lowDays: 22, lowDate: "2026-11-12" }],
          ["TATAPOWER", { highDays: 1, highDate: "2026-12-03", lowDays: 44, lowDate: "2026-10-21" }],
          ["RELIANCE", { highDays: 1, highDate: "2026-12-03", lowDays: 9, lowDate: "2026-11-25" }],
          ["HDFCBANK", { highDays: 1, highDate: "2026-12-03", lowDays: 30, lowDate: "2026-11-04" }],
        ]),
      );
      await clickTouchWindow(page, "atClose");
      await expect(page.getByTestId("range52-group-header-2026-12-03")).toContainText("3 Dec", {
        timeout: 30_000,
      });
      await expect(page.getByTestId("range52-row-INFY")).toBeVisible({ timeout: 30_000 });
      await shoot(page, "range52-timeline-yesterday", vp.width, '[data-testid="range52-list"]');
    });

    test(`range52-timeline-low ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      await setupRange52Page(
        page,
        bulkRows([
          ["SBIN", { highDays: 14, highDate: "2026-11-20", lowDays: 0, lowDate: "2026-12-04" }],
          ["ONGC", { highDays: 45, highDate: "2026-10-20", lowDays: 0, lowDate: "2026-12-04" }],
          ["POWERGRID", { highDays: 21, highDate: "2026-11-13", lowDays: 0, lowDate: "2026-12-04" }],
          ["TITAN", { highDays: 12, highDate: "2026-11-22", lowDays: 0, lowDate: "2026-12-04" }],
          ["INFY", { highDays: 9, highDate: "2026-11-25", lowDays: 0, lowDate: "2026-12-04" }],
          ["COALINDIA", { highDays: 33, highDate: "2026-11-01", lowDays: 0, lowDate: "2026-12-04" }],
          ["RELIANCE", { highDays: 16, highDate: "2026-11-18", lowDays: 0, lowDate: "2026-12-04" }],
          ["SUNPHARMA", { highDays: 28, highDate: "2026-11-06", lowDays: 0, lowDate: "2026-12-04" }],
        ]),
      );
      await clickSide(page, "low");
      await clickTouchWindow(page, "atClose");
      await expect(page.getByTestId("range52-group-header-2026-12-04")).toContainText(
        "Low last touched",
        { timeout: 30_000 },
      );
      // Both clicks fully applied: exactly the eight at-close low rows remain.
      await expect(page.locator('[data-testid^="range52-row-"]')).toHaveCount(8, {
        timeout: 30_000,
      });
      await expect(page.getByTestId("range52-row-SBIN")).toBeVisible({ timeout: 30_000 });
      await shoot(page, "range52-timeline-low", vp.width, '[data-testid="range52-list"]');
    });

    test(`range52-range-high ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      await setupRange52Page(page, FULL_BULK);
      await expect(page.getByTestId("range52-row-TCS")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("range52-distance-TCS")).toContainText("below high", {
        timeout: 30_000,
      });
      await shoot(page, "range52-range-high", vp.width, '[data-testid="range52-list"]');
    });

    test(`range52-range-low ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      await setupRange52Page(page, FULL_BULK);
      await clickSide(page, "low");
      await expect(page.getByTestId("range52-row-SBIN")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("range52-distance-SBIN")).toContainText("above low", {
        timeout: 30_000,
      });
      // 1600: the status-bar overlay hides the last row at scroll-to-end
      // (F5), so align above it. 390: open at the list top like every other
      // frame — scrolling to the end stranded only the last groups + void.
      if (vp.width === 1600) {
        await scrollListEndAboveStatusBar(page);
      } else {
        await scrollListToTop(page);
      }
      await shoot(page, "range52-range-low", vp.width, '[data-testid="range52-list"]');
    });

    test(`range52-both-ends ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      // The view's own Both ends >10d segment (both10 predicate, both sides).
      await setupRange52Page(
        page,
        bulkRows([
          ["ONGC", { highDays: 45, highDate: "2026-10-20", lowDays: 40, lowDate: "2026-10-25" }],
          ["COALINDIA", { highDays: 33, highDate: "2026-11-01", lowDays: 50, lowDate: "2026-10-15" }],
          ["TATAPOWER", { highDays: 90, highDate: "2026-09-05", lowDays: 60, lowDate: "2026-10-05" }],
          ["ITC", { highDays: 45, highDate: "2026-10-20", lowDays: 40, lowDate: "2026-10-25" }],
          ["SUNPHARMA", { highDays: 35, highDate: "2026-10-30", lowDays: 50, lowDate: "2026-10-15" }],
          ["HDFCBANK", { highDays: 40, highDate: "2026-10-25", lowDays: 35, lowDate: "2026-10-30" }],
          ["SBIN", { highDays: 38, highDate: "2026-10-27", lowDays: 44, lowDate: "2026-10-21" }],
          ["TITAN", { highDays: 44, highDate: "2026-10-21", lowDays: 38, lowDate: "2026-10-27" }],
          ["POWERGRID", { highDays: 50, highDate: "2026-10-15", lowDays: 42, lowDate: "2026-10-23" }],
        ]),
      );
      await clickSide(page, "low");
      await clickTouchWindow(page, "bothEnds");
      await expect(page.getByTestId("range52-row-ONGC")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("range52-row-COALINDIA")).toBeVisible({ timeout: 30_000 });
      await shoot(page, "range52-both-ends", vp.width, '[data-testid="range52-list"]');
    });

    test(`range52-quadrant-high ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      await setupRange52Page(page, FULL_BULK);
      const toggle = page.getByTestId("range52-map-toggle");
      await toggle.scrollIntoViewIfNeeded({ timeout: 15_000 });
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-label", "Show range list", { timeout: 15_000 });
      await expect(page.getByTestId("range52-quadrant")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("range52-quadrant-count")).toContainText(/plotted 12/, {
        timeout: 30_000,
      });
      await page.getByTestId("range52-canvas").scrollIntoViewIfNeeded({ timeout: 15_000 });
      await expectQuadrantPainted(page);
      await shoot(page, "range52-quadrant-high", vp.width, '[data-testid="range52-canvas"]');
    });

    test(`range52-loading ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      const release = await setupRange52Page(page, FULL_BULK, "loading");
      try {
        await expect(page.getByTestId("range52-view")).toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId("range52-freshness")).toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId("range52-freshness")).toContainText("Levels · loading…", {
          timeout: 30_000,
        });
        // The touch-count note is desktop-only (`hidden sm:block`); the
        // freshness chip carries the loading state at 390.
        if (vp.width > 390) {
          await expect(page.getByTestId("range52-touch-count")).toBeVisible();
          await expect(page.getByTestId("range52-touch-count")).toContainText(
            "Loading touch data…",
          );
        }
        await expect(page.getByTestId("range52-freshness-warning")).toHaveCount(0);
        await expect(page.locator('[data-testid^="range52-row-"]').first()).toBeVisible({
          timeout: 30_000,
        });
        await shoot(page, "range52-loading", vp.width, '[data-testid="range52-list"]');
      } finally {
        release();
      }
    });

    test(`range52-error ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      await setupRange52Page(page, FULL_BULK, "error");
      await expect(page.getByTestId("range52-view")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("range52-freshness-warning")).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId("range52-freshness-warning")).toContainText(
        "LevelBook touch dates unavailable",
      );
      await expect(page.getByTestId("range52-freshness")).toContainText("Levels · n/a");
      await expect(page.locator('[data-testid^="range52-row-"]').first()).toBeVisible({
        timeout: 30_000,
      });
      await shoot(page, "range52-error", vp.width, '[data-testid="range52-list"]');
    });
  }
});

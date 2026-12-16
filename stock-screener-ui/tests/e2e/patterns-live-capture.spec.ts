/**
 * Capture-only evidence for the Patterns live / tradeable universes.
 *
 * Naming and manifest rules follow `docs/SCREENSHOT_EVIDENCE.md`:
 * `<feature>-<state>-<viewport>.png` in `docs/screenshots/live-patterns/`
 * (feature = live-patterns), and the evidence audit requires exact
 * 1600x1000 PNGs, so captures are viewport-only — NOT `fullPage`
 * (unlike `patterns-capture.spec.ts`, whose throwaway artifacts live
 * outside the committed evidence tree).
 *
 * All six states reuse the mocked fixtures from `patterns-capture.spec.ts`
 * (`setupApiMocks` + `loginAsTestUser` + `setupHomePatternMocks` +
 * `setupPatternEvidenceMocks`). The shared home mock only advertises
 * `nifty50`, so a spec-local universes override (registered last, before
 * `goto`) adds the registry entries this lane needs; no shared mock changes.
 *
 * Run from `stock-screener-ui/`:
 *   PLAYWRIGHT_BASE_URL=http://127.0.0.1:5173 SCREENSHOT_EVIDENCE=1 \
 *     npx playwright test tests/e2e/patterns-live-capture.spec.ts --workers=1
 */
import { test, expect, type Page } from "@playwright/test";
import { loginAsTestUser, setupApiMocks } from "../mocks/apiResponses";
import { setupHomePatternMocks } from "../mocks/homeDeskFixtures";
import {
  PATTERNS_EVIDENCE_PATH,
  SUMMARY,
  setupPatternEvidenceMocks,
} from "../mocks/patternEvidence";
import { apiRoute, json } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";

const CAPTURE = process.env.SCREENSHOT_EVIDENCE === "1";
const DIR = process.env.PATTERNS_LIVE_CAPTURE_DIR ?? "docs/screenshots/live-patterns";
const WIDTH = 1600;
const HEIGHT = 1000;

// Registry-shaped universes payload (real API: `{ universes: [{id, label,
// count}], default }`). Counts for all_equity / all_equity_tradeable are the
// registry sizes; nifty50 is its constituent count. The client appends the
// `live` pseudo-universe with count 0, which UniverseBar renders count-less.
const LIVE_LANE_UNIVERSES = {
  universes: [
    { id: "all_equity", label: "All NSE Equity", count: 2812 },
    { id: "all_equity_tradeable", label: "All NSE Tradeable Equity", count: 3637 },
    { id: "nifty50", label: "NIFTY 50", count: 50 },
  ],
  default: "nifty50",
};

const EMPTY_SUMMARY = {
  ...SUMMARY,
  scanned: 0,
  patterns: 0,
  in_view: 0,
  confirmed: 0,
  bullish: 0,
  bearish: 0,
};

/**
 * Spec-local live-loop status (all tests): a fresh poll with seeding complete
 * (seeded == total), so the health badge deterministically reads
 * "poll 0s ago · seeded 3,637/3,637 · 42 det/min" with no seeding segment,
 * and the SEEDED stat is 3,637 / 3,637 — never a mid-seed or stale variant.
 */
async function setupLiveStatusMock(page: Page): Promise<void> {
  await page.route("**/api/chart-patterns/live/status", (route) => {
    const now = new Date().toISOString();
    return route.fulfill(
      json({
        enabled: true,
        last_poll_at: now,
        last_poll_duration_s: 1.2,
        seeded_symbols: 3637,
        total_symbols: 3637,
        appended_last: 3637,
        detections_last: 12,
        detections_per_min: 42,
        gaps_total: 0,
        stale_total: 0,
        executor_fallback_total: 0,
        pool_workers: 4,
        updated_at: now,
      }),
    );
  });
}

/** Spec-local universes override — wins over `setupHomePatternMocks`. */
async function setupLiveLaneUniverses(page: Page): Promise<void> {
  await page.route(apiRoute("chart-patterns/universes"), (route) =>
    route.fulfill(json(LIVE_LANE_UNIVERSES)),
  );
}

/**
 * Spec-local live-empty override (S6): for `universe=live` only, results
 * (stream + plain GET) and summary return zero hits; every other universe
 * falls through to the evidence handlers registered earlier.
 */
async function setupLiveEmptyMocks(page: Page): Promise<void> {
  await page.route(apiRoute("chart-patterns/results"), async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("universe") !== "live") {
      await route.fallback();
      return;
    }
    if (url.pathname.endsWith("/stream")) {
      const body = [
        `event: meta\ndata: ${JSON.stringify({ total: 0, summary: EMPTY_SUMMARY, data_through: SUMMARY.data_through })}\n\n`,
        "event: done\ndata: {}\n\n",
      ].join("");
      await route.fulfill({ status: 200, contentType: "text/event-stream", body });
      return;
    }
    await route.fulfill(
      json({ items: [], total: 0, summary: EMPTY_SUMMARY, data_through: SUMMARY.data_through }),
    );
  });
  await page.route(apiRoute("chart-patterns/summary"), async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("universe") !== "live") {
      await route.fallback();
      return;
    }
    await route.fulfill(json(EMPTY_SUMMARY));
  });
}

/**
 * Spec-local live results switch (S7): `universe=live` returns the S6 empty
 * payload while `mode` is "empty" and a 500 thereafter. The error phase must
 * start from zero rows: a failed reload over stale painted results only
 * raises the banner in `ResultsSurface`, never the error state. Flipping the
 * flag after the empty load cleared the rows, then Refresh, reaches it.
 */
async function setupLiveModeMocks(
  page: Page,
  mode: { value: "empty" | "error" },
): Promise<void> {
  await page.route(apiRoute("chart-patterns/results"), async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("universe") !== "live") {
      await route.fallback();
      return;
    }
    if (mode.value === "error") {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Internal server error" }),
      });
      return;
    }
    if (url.pathname.endsWith("/stream")) {
      const body = [
        `event: meta\ndata: ${JSON.stringify({ total: 0, summary: EMPTY_SUMMARY, data_through: SUMMARY.data_through })}\n\n`,
        "event: done\ndata: {}\n\n",
      ].join("");
      await route.fulfill({ status: 200, contentType: "text/event-stream", body });
      return;
    }
    await route.fulfill(
      json({ items: [], total: 0, summary: EMPTY_SUMMARY, data_through: SUMMARY.data_through }),
    );
  });
  await page.route(apiRoute("chart-patterns/summary"), async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("universe") !== "live") {
      await route.fallback();
      return;
    }
    await route.fulfill(json(EMPTY_SUMMARY));
  });
}

/**
 * Spec-local loading delay (S8): hold the results and matrix responses for
 * `ms`, then fall through to the evidence handlers. The initial load then
 * sits in the `patterns-loading` placeholder instead of painting rows.
 */
async function setupDelayedResultsMocks(page: Page, ms = 4000): Promise<void> {
  for (const path of ["chart-patterns/results", "chart-patterns/matrix"]) {
    await page.route(apiRoute(path), async (route) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      await route.fallback();
    });
  }
}

/** Mock arrangement only (no navigation): viewport, auth, evidence fixtures. */
async function arrange(page: Page): Promise<string[]> {
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  const consoleErrors = collectConsoleErrors(page);
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupHomePatternMocks(page);
  await setupPatternEvidenceMocks(page);
  await setupLiveLaneUniverses(page);
  await setupLiveStatusMock(page);
  return consoleErrors;
}

/**
 * Shared arranged page: night theme at 1600x1000 (never switched), mocked
 * API, `/patterns` loaded with matrix rows painted — the same arrival state
 * `patterns-capture.spec.ts` waits for before its screenshot.
 * Returns the console-error collector (wired before navigation).
 */
async function gotoPatterns(page: Page, opts: { emptyLive?: boolean } = {}): Promise<string[]> {
  const consoleErrors = await arrange(page);
  if (opts.emptyLive) await setupLiveEmptyMocks(page);
  await page.goto(PATTERNS_EVIDENCE_PATH);

  await page.waitForSelector('[data-testid="patterns-page"]', { timeout: 30000 });
  await expect(page.getByTestId("patterns-page")).toBeVisible();
  await expect
    .poll(
      async () =>
        page.locator('[data-testid="patterns-symbol-matrix"] [data-testid^="patterns-matrix-row-"]').count(),
      { timeout: 20000 },
    )
    .toBeGreaterThan(0);
  return consoleErrors;
}

/** Viewport-only capture: the evidence audit requires exact 1600x1000. */
async function capture(page: Page, state: string): Promise<void> {
  await page.screenshot({ path: `${DIR}/live-patterns-${state}-1600.png` });
}

const viewToggleButton = (page: Page, value: string) =>
  page.locator(`[data-testid="patterns-view-toggle"] button[data-value="${value}"]`);

test("S1 captures the default patterns page", async ({ page }) => {
  test.skip(!CAPTURE, "set SCREENSHOT_EVIDENCE=1 to write captures");
  const consoleErrors = await gotoPatterns(page);
  // The appended live pill carries count 0, so it renders label-only.
  await expect(page.getByTestId("patterns-universe-live")).toHaveText("Live Intraday");
  expect(consoleErrors.filter((text) => text.includes("Failed to fetch"))).toEqual([]);
  await capture(page, "default");
});

test("S2 captures the live universe selected (scan + matrix disabled)", async ({ page }) => {
  test.skip(!CAPTURE, "set SCREENSHOT_EVIDENCE=1 to write captures");
  await gotoPatterns(page);
  await page.getByTestId("patterns-universe-live").click();
  await expect(page.getByTestId("patterns-live-note")).toBeVisible();
  await expect(page.getByTestId("patterns-live-note")).toContainText("updates automatically");
  await expect(page.getByTestId("patterns-scan-again")).toBeDisabled();
  await expect(viewToggleButton(page, "matrix")).toBeDisabled();
  // Live auto-switches matrix -> grid (usePatternsPage); wait for painted cards.
  await expect(page.getByTestId("patterns-grid-scroll-region")).toBeVisible();
  // Live health row: badge (fresh deterministic poll), delay hint, quick chips.
  await expect(page.getByTestId("patterns-live-status")).toBeVisible();
  await expect(page.getByTestId("patterns-live-delay-hint")).toBeVisible();
  await expect(page.getByTestId("patterns-live-status-chips")).toBeVisible();
  // Mini-charts paint through an IntersectionObserver + async ECharts import,
  // so a visible grid region can still frame blank canvases. Poll until a
  // grid canvas actually has painted pixels (sampled colour diversity > 1).
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const canvases = document.querySelectorAll(
            '[data-testid="patterns-grid-scroll-region"] canvas',
          );
          for (const canvas of canvases) {
            if (!(canvas instanceof HTMLCanvasElement)) continue;
            const ctx = canvas.getContext("2d");
            if (!ctx || canvas.width === 0 || canvas.height === 0) continue;
            const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            const colours = new Set<string>();
            for (let i = 0; i < pixels.length; i += 64) {
              colours.add(`${pixels[i]},${pixels[i + 1]},${pixels[i + 2]},${pixels[i + 3]}`);
              if (colours.size > 2) return 1;
            }
          }
          return 0;
        }),
      { timeout: 20000 },
    )
    .toBe(1);
  await capture(page, "live-selected");
});

test("S3 captures the tradeable universe selected", async ({ page }) => {
  test.skip(!CAPTURE, "set SCREENSHOT_EVIDENCE=1 to write captures");
  await gotoPatterns(page);
  const tradeable = page.getByTestId("patterns-universe-all_equity_tradeable");
  await expect(tradeable).toBeVisible();
  await tradeable.click();
  await expect(tradeable).toHaveAttribute("aria-pressed", "true");
  // List view keeps this capture distinct from the S5 matrix capture: the
  // default view is already matrix, so a bare tradeable click would frame
  // the same pixels S5 produces. One row's chart affordance proves the
  // tradeable results actually painted.
  await viewToggleButton(page, "list").click();
  await expect(page.getByTestId("patterns-symbol-matrix")).toBeHidden();
  await expect(page.getByTestId("patterns-list-chart-IRCON")).toBeVisible();
  await capture(page, "tradeable-selected");
});

test("S4 captures live scope with the Filters modal (replay disabled)", async ({ page }) => {
  test.skip(!CAPTURE, "set SCREENSHOT_EVIDENCE=1 to write captures");
  await gotoPatterns(page);
  await page.getByTestId("patterns-universe-live").click();
  await expect(page.getByTestId("patterns-live-note")).toBeVisible();
  await page.getByTestId("patterns-open-filters").click();
  await expect(page.getByTestId("patterns-filter-modal")).toBeVisible();
  // Both the toolbar and the rail render a `patterns-replay-toggle`, so scope
  // to the filters modal (panel layout: replay sits in column 3).
  const replayToggle = page
    .getByTestId("patterns-filter-modal")
    .getByTestId("patterns-filter-rail-column-3")
    .getByTestId("patterns-replay-toggle");
  await expect(page.getByTestId("patterns-filter-rail-column-3")).toContainText("Replay scan");
  await expect(replayToggle).toBeDisabled();
  // Replay is at the foot of column 3, below the modal's scroll fold — bring
  // it into the viewport frame so the capture actually shows the section.
  await replayToggle.scrollIntoViewIfNeeded();
  await expect(replayToggle).toBeVisible();
  await capture(page, "live-filters");
});

test("S5 captures the matrix view in the tradeable universe", async ({ page }) => {
  test.skip(!CAPTURE, "set SCREENSHOT_EVIDENCE=1 to write captures");
  await gotoPatterns(page);
  const tradeable = page.getByTestId("patterns-universe-all_equity_tradeable");
  await tradeable.click();
  await expect(tradeable).toHaveAttribute("aria-pressed", "true");
  await viewToggleButton(page, "matrix").click();
  await expect
    .poll(
      async () =>
        page.locator('[data-testid="patterns-symbol-matrix"] [data-testid^="patterns-matrix-row-"]').count(),
      { timeout: 20000 },
    )
    .toBeGreaterThan(0);
  await expect(viewToggleButton(page, "matrix")).toBeEnabled();
  // Universe switches reload stale-while-revalidate; a frame caught under
  // the "Showing previous results" badge is not the settled tradeable state.
  // The badge only mounts after 200ms of refreshing and a summary-keyed
  // matrix refetch can start after a bare count-0 check passes, so sync to
  // the badge cycle when it appears, then wait for it to clear.
  const refreshing = page.getByTestId("patterns-refreshing");
  await expect(refreshing)
    .toBeVisible({ timeout: 3000 })
    .catch(() => undefined);
  await expect(refreshing).toHaveCount(0);
  await capture(page, "matrix-tradeable");
});

test("S6 captures the live empty placeholder (scan action disabled)", async ({ page }) => {
  test.skip(!CAPTURE, "set SCREENSHOT_EVIDENCE=1 to write captures");
  await gotoPatterns(page, { emptyLive: true });
  await page.getByTestId("patterns-universe-live").click();
  await expect(page.getByTestId("patterns-live-note")).toBeVisible();
  await expect(page.getByTestId("patterns-empty")).toBeVisible();
  // The empty placeholder's primary action is "Scan <tf> now" (the
  // `Retry`-labelled button belongs to the error state in ResultsSurface);
  // live scope disables it.
  await expect(page.getByTestId("patterns-empty-scan")).toBeDisabled();
  await capture(page, "live-empty");
});

test("S7 captures the live error state (retry disabled)", async ({ page }) => {
  test.skip(!CAPTURE, "set SCREENSHOT_EVIDENCE=1 to write captures");
  const liveMode = { value: "empty" as "empty" | "error" };
  await arrange(page);
  await setupLiveModeMocks(page, liveMode);
  await page.goto(PATTERNS_EVIDENCE_PATH);
  await page.waitForSelector('[data-testid="patterns-page"]', { timeout: 30000 });
  await expect(page.getByTestId("patterns-page")).toBeVisible();
  await expect
    .poll(
      async () =>
        page.locator('[data-testid="patterns-symbol-matrix"] [data-testid^="patterns-matrix-row-"]').count(),
      { timeout: 20000 },
    )
    .toBeGreaterThan(0);

  // Clear the painted rows first (live-empty), then fail the reload: with no
  // rows left, the results failure owns the surface as the error state.
  await page.getByTestId("patterns-universe-live").click();
  await expect(page.getByTestId("patterns-empty")).toBeVisible();
  liveMode.value = "error";
  await page.getByTestId("patterns-empty").getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByTestId("patterns-error-state")).toBeVisible();
  // PatternsErrorCopy maps the failure to friendly copy (raw detail hidden).
  await expect(page.getByTestId("patterns-error")).toContainText("Patterns could not be loaded");
  await expect(page.getByTestId("patterns-error-retry")).toBeDisabled();
  await capture(page, "live-error");
});

test("S8 captures the initial loading placeholder", async ({ page }) => {
  test.skip(!CAPTURE, "set SCREENSHOT_EVIDENCE=1 to write captures");
  await arrange(page);
  await setupDelayedResultsMocks(page);
  await page.goto(PATTERNS_EVIDENCE_PATH);
  // Results and matrix are held ~4s, so the first paint is the loading
  // placeholder (not the page skeleton, which resolves with the catalog).
  await expect(page.getByTestId("patterns-loading"), { timeout: 20000 }).toBeVisible();
  await expect(page.getByTestId("patterns-loading-label")).toContainText("Loading patterns");
  await capture(page, "loading");
});

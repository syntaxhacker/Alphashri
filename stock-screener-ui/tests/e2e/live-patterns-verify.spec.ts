/**
 * LIVE verification of the `/patterns` workspace against a running dev app.
 *
 * Unlike the hermetic `patterns*.spec.ts` suites (which mock every `/api/**`
 * call), this spec drives the real app + backend and asserts the URL state
 * hydrates, every surface settles, and the Live pane tells the truth. It is
 * intentionally self-gating: when no dev server answers at the base URL the
 * test is skipped, so a hermetic CI run never fails on a missing backend.
 *
 * Target (from the brief):
 *   /patterns?universe=nse_fo&avgvol=150
 *     &tf=1m,5m,10m,15m,30m,1h,3h,4h&view=grid
 *
 * Captures are viewport-only at 1600x1000 (the evidence contract), written to
 * `PATTERNS_VERIFY_SHOT_DIR` (default /tmp/opencode):
 *   live-patterns-verify-{grid,matrix,live}-1600.png
 *
 * Run:
 *   npx playwright test tests/e2e/live-patterns-verify.spec.ts --workers=1
 */
import { mkdirSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";

const BASE_URL = process.env.LIVE_PATTERNS_BASE_URL ?? "http://127.0.0.1:5173";
const PATTERNS_PATH =
  "/patterns?universe=nse_fo&avgvol=150&tf=1m%2C5m%2C10m%2C15m%2C30m%2C1h%2C3h%2C4h&view=grid";
const TFS = ["1m", "5m", "10m", "15m", "30m", "1h", "3h", "4h"] as const;
const SHOT_DIR = process.env.PATTERNS_VERIFY_SHOT_DIR ?? "/tmp/opencode";
const VIEWPORT = { width: 1600, height: 1000 };

test.use({ baseURL: BASE_URL, viewport: VIEWPORT });

/** Indian digit grouping, matching the UI's formatNumberIN. */
const inr = (value: number): string => value.toLocaleString("en-IN");

/** Same backend reason → label map the Live pane uses. */
const SEED_REASON_LABELS: Record<string, string> = {
  api_budget_reserve: "API budget reserve reached",
  live_seed_reserve: "Seeding throttled to protect the API budget",
  api_budget_exhausted: "API budget exhausted",
};
const seedReasonLabel = (reason: string): string =>
  SEED_REASON_LABELS[reason] ?? reason.replace(/_/g, " ");

interface LiveStatus {
  enabled?: boolean | null;
  last_poll_at?: string | null;
  seeded_symbols?: number | null;
  total_symbols?: number | null;
  seed_pause_reason?: string | null;
  last_success_at?: string | null;
  stall_count?: number | null;
}

async function login(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  if (await page.getByTestId("app-shell").isVisible().catch(() => false)) return;
  await expect(page.getByTestId("login-form")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("login-email-input").fill("qa@test.com");
  await page.getByTestId("login-password-input").fill("qa123");
  await page.getByTestId("login-submit-btn").click();
  await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 20_000 });
}

/** Viewport-only 1600x1000 capture; the viewport is asserted, not assumed. */
async function capture(page: Page, state: string): Promise<void> {
  expect(page.viewportSize()).toEqual(VIEWPORT);
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: `${SHOT_DIR}/live-patterns-verify-${state}-1600.png` });
}

/**
 * A surface is settled when no loading placeholder, skeleton, refresh badge,
 * error state or scan progress is left. A scan is auto-triggered on a stale
 * results set, so this also waits for it to finish instead of screenshotting
 * mid-scan.
 */
async function expectSettled(page: Page): Promise<void> {
  await expect(page.getByTestId("patterns-loading")).toHaveCount(0, { timeout: 150_000 });
  await expect(page.locator('[data-testid^="patterns-skeleton"]')).toHaveCount(0);
  await expect(page.getByTestId("patterns-refreshing")).toHaveCount(0);
  await expect(page.getByTestId("patterns-error-state")).toHaveCount(0);
  await expect(page.getByTestId("patterns-matrix-error-state")).toHaveCount(0);
  await expect(page.locator('[data-testid="patterns-scan-progress"]')).toHaveCount(0, {
    timeout: 150_000,
  });
}

/** "SYMBOL · Pattern" for every painted grid card, parsed from its text row. */
async function cardEntries(page: Page): Promise<string[]> {
  const rows = await page
    .locator('[data-testid="patterns-card"]')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).innerText.replace(/\s+/g, " ").trim()));
  // Offscreen cards are content-visibility:auto, so their innerText is empty
  // until scrolled into the paint window: keep only entries actually painted.
  return rows
    .filter(Boolean)
    .map((text) => {
      const match = text.match(/^(\S+)\s+(.+?)\s+(?:Bullish|Bearish|Neutral)\s+[▲▼]/);
      return match ? `${match[1]} · ${match[2]}` : text.split(" ").slice(0, 2).join(" · ");
    });
}

/** Unique first-token symbols of a row/card list. */
async function symbolsOf(page: Page, selector: string): Promise<string[]> {
  const firstTokens = await page.locator(selector).evaluateAll((els) =>
    els.map((el) => (el as HTMLElement).innerText.replace(/\s+/g, " ").trim().split(" ")[0]),
  );
  return [...new Set(firstTokens.filter(Boolean))];
}

test.describe("Patterns workspace live verification", () => {
  test("universe/avgvol/TFs/grid hydrate, all surfaces settle, live state is honest", async ({
    page,
  }) => {
    test.setTimeout(300_000);

    // Live spec: skip when the dev app is not running (hermetic CI).
    const reachable = await page
      .request.get("/", { timeout: 5_000 })
      .then((res) => res.ok())
      .catch(() => false);
    test.skip(!reachable, `dev app not reachable at ${BASE_URL}`);

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedResponses: Array<{ status: number; url: string }> = [];
    const patternRequests: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("response", (response) => {
      if (response.status() >= 400 && !response.url().includes("/favicon")) {
        failedResponses.push({ status: response.status(), url: response.url() });
      }
    });
    page.on("request", (request) => {
      if (request.url().includes("/api/chart-patterns/")) patternRequests.push(request.url());
    });

    await login(page);

    // ---- State 1: the deep link, grid view -------------------------------
    await page.goto(PATTERNS_PATH, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("patterns-page")).toBeVisible({ timeout: 30_000 });
    // Settle first (a stale combo can hold the surface in scan progress), then
    // the grid and its cards.
    await expectSettled(page);
    await expect(page.getByTestId("patterns-grid")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-testid="patterns-card"]').first()).toBeVisible();
    // A scan auto-starts right after the first results paint; make sure the
    // settle check above did not race ahead of it.
    await expect(page.getByTestId("patterns-job-status")).not.toContainText("Scanning", {
      timeout: 150_000,
    });
    const gridCards = await page.locator('[data-testid="patterns-card"]').count();
    expect(gridCards, "grid cards painted").toBeGreaterThan(0);

    // 1. URL state applied: universe, avgvol, all 8 TFs, grid.
    const loaded = new URL(page.url());
    expect(loaded.searchParams.get("universe")).toBe("nse_fo");
    expect(loaded.searchParams.get("avgvol")).toBe("150");
    expect(loaded.searchParams.get("view")).toBe("grid");
    expect(loaded.searchParams.get("tf")?.split(",")).toEqual([...TFS]);
    await expect(page.getByTestId("patterns-universe-nse_fo")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      page.getByTestId("patterns-view-toggle").locator('button[data-value="grid"]'),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("patterns-timeframe-select")).toContainText("8 timeframes");

    // The TF dropdown reflects the same 8 checked timeframes.
    await page.getByTestId("patterns-timeframe-select").click();
    for (const tf of TFS) {
      await expect(page.getByTestId(`patterns-timeframe-option-${tf}`)).toHaveAttribute(
        "aria-checked",
        "true",
      );
    }
    await expect(page.getByTestId("patterns-timeframe-option-1D")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await page.keyboard.press("Escape");

    // avgvol=150 hydrates the 10d average-volume filter (it equals the
    // default, so it shows no applied chip and the modal input is the proof).
    await page.getByTestId("patterns-open-filters").click();
    await expect(page.getByTestId("patterns-filter-modal")).toBeVisible();
    await expect(page.getByTestId("patterns-filter-min-avg-volume-10d-input")).toHaveValue("150");
    await page.getByTestId("patterns-filters-cancel").click();
    await expect(page.getByTestId("patterns-filter-modal")).toHaveCount(0);

    // The primary-TF results feed is scoped to nse_fo · 1m.
    const resultsRequest = patternRequests.find((url) => url.includes("/chart-patterns/results"));
    expect(resultsRequest, "results request seen").toBeTruthy();
    const resultsUrl = new URL(resultsRequest!);
    expect(resultsUrl.searchParams.get("universe")).toBe("nse_fo");
    expect(resultsUrl.searchParams.get("timeframe")).toBe("1m");

    const gridEntries = await cardEntries(page);
    expect(gridEntries.length, "painted grid entries").toBeGreaterThan(0);
    const gridSymbols = [...new Set(gridEntries.map((entry) => entry.split(" · ")[0]))].sort();
    console.log(`[grid] ${gridCards} cards · ${gridSymbols.length} symbols`);
    console.log(`[grid] entries: ${gridEntries.join(", ")}`);
    await capture(page, "grid");

    // ---- State 2: matrix view (all 8 TF columns) ------------------------
    await page.getByTestId("patterns-view-toggle").locator('button[data-value="matrix"]').click();
    await expect(page.getByTestId("patterns-symbol-matrix")).toBeVisible({ timeout: 30_000 });
    await expectSettled(page);
    await expect(page.locator('[data-testid^="patterns-matrix-row-"]').first()).toBeVisible();

    const matrixHeaders = await page
      .locator('[data-testid="patterns-symbol-matrix"] thead th')
      .evaluateAll((els) => els.map((el) => el.textContent?.trim() ?? ""));
    for (const tf of TFS) expect(matrixHeaders, `matrix ${tf} column`).toContain(tf);

    const matrixRequest = patternRequests.find((url) => url.includes("/chart-patterns/matrix"));
    expect(matrixRequest, "matrix request seen").toBeTruthy();
    expect(new URL(matrixRequest!).searchParams.getAll("timeframes")).toEqual([...TFS]);

    const matrixSymbols = await symbolsOf(page, '[data-testid^="patterns-matrix-row-"]');
    console.log(`[matrix] ${matrixSymbols.length} symbols: ${matrixSymbols.join(", ")}`);
    await capture(page, "matrix");

    // ---- State 3: Live tab ---------------------------------------------
    await page.getByTestId("patterns-universe-live").click();
    await expect(page.getByTestId("patterns-universe-live")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Live scope is read-only: scanning and the matrix view are disabled.
    await expect(page.getByTestId("patterns-scan-again")).toBeDisabled();
    await expect(
      page.getByTestId("patterns-view-toggle").locator('button[data-value="matrix"]'),
    ).toBeDisabled();
    await expectSettled(page);

    // The loop's own state, straight from the API the pane renders from.
    const statusResponse = await page.request.get("/api/chart-patterns/live/status");
    expect(statusResponse.ok(), "live status endpoint").toBe(true);
    const live = (await statusResponse.json()) as LiveStatus;
    console.log(`[live] status: ${JSON.stringify(live)}`);

    const liveBadge = page.getByTestId("patterns-live-status");
    const livePane = page.getByTestId("patterns-empty");
    const liveRows = await page.locator('[data-testid="patterns-card"]').count();
    const paused = live.enabled !== false && Boolean(String(live.seed_pause_reason ?? "").trim());

    // 3a. enabled is reflected, not assumed.
    if (live.enabled === false) {
      await expect(livePane).toContainText("Live Intraday is off");
    } else {
      await expect(page.getByTestId("patterns-live-note")).toContainText("updates automatically");
      await expect(livePane).not.toContainText("Live Intraday is off");
    }
    // 3b. pause reason outranks the patient copy: "Waiting for live hits" is
    // only allowed when the loop is enabled, unpaused and has no rows yet.
    if (live.enabled !== false && paused) {
      const reason = String(live.seed_pause_reason);
      await expect(livePane).toContainText(seedReasonLabel(reason));
      await expect(livePane).not.toContainText("Waiting for live hits");
    } else if (live.enabled !== false && liveRows === 0) {
      await expect(livePane).toContainText("Waiting for live hits");
    }
    // 3c. seeded/total is shown on the pane (and in the health badge) when known.
    if (
      live.enabled !== false &&
      paused &&
      live.seeded_symbols != null &&
      live.total_symbols != null
    ) {
      await expect(livePane).toContainText(
        `${inr(live.seeded_symbols)} / ${inr(live.total_symbols)} symbols seeded`,
      );
    }
    if (live.enabled === false) {
      await expect(liveBadge).toContainText("Live loop off");
    } else if (paused) {
      await expect(liveBadge).toContainText("Live loop paused");
    } else if ((live.stall_count ?? 0) > 0) {
      await expect(liveBadge).toContainText("Live loop stalled");
    } else if (live.last_poll_at) {
      const stale = Date.now() - Date.parse(live.last_poll_at) > 120_000;
      const successStale =
        live.last_success_at != null &&
        Date.now() - Date.parse(live.last_success_at) > 120_000;
      await expect(liveBadge).toContainText(
        stale ? "Live loop stopped" : successStale ? "Live loop stale" : "Live loop:",
      );
    }
    const liveFallback = await page
      .locator('[data-testid="patterns-live-fallback-row"]')
      .evaluateAll((els) =>
        els.map((el) => (el as HTMLElement).innerText.replace(/\s+/g, " ").trim()),
      );
    if (liveFallback.length > 0) console.log(`[live] stored fallback: ${liveFallback.join(", ")}`);
    console.log(`[live] pane rows: ${liveRows} · badge: ${await liveBadge.innerText().catch(() => "")}`);
    await capture(page, "live");

    // ---- 4. No console errors / unhandled rejections ---------------------
    expect(pageErrors, "uncaught page errors / unhandled rejections").toEqual([]);
    const nonResourceErrors = consoleErrors.filter(
      (text) => !text.startsWith("Failed to load resource"),
    );
    expect(nonResourceErrors, "console errors that are not resource-load failures").toEqual([]);
    // The one known console error on this app: the optional job SSE stream
    // 404s ("job not found" - /jobs/stream is shadowed by /jobs/{job_id}) and
    // the client falls back to polling. Anything else is a real failure.
    const isKnownJobSse404 = (response: { status: number; url: string }): boolean =>
      response.status === 404 && response.url.includes("/api/chart-patterns/jobs/stream");
    expect(
      failedResponses.filter((response) => !isKnownJobSse404(response)),
      "unexpected failed API responses",
    ).toEqual([]);
    const resourceErrors = consoleErrors.length - nonResourceErrors.length;
    if (resourceErrors > 0) {
      expect(
        failedResponses.some(isKnownJobSse404),
        "resource-load console error without the known jobs/stream 404",
      ).toBe(true);
      test.info().annotations.push({
        type: "known-issue",
        description:
          "GET /api/chart-patterns/jobs/stream returns 404 (job not found; the route is shadowed by /jobs/{job_id}); the client recovers by polling /jobs/{job_id}.",
      });
    }
  });
});

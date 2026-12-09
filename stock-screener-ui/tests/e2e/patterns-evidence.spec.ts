/**
 * Route-level visual evidence for the Chart Patterns page at 1600.
 *
 * This drives the real `/patterns` route with the shared API mocks, the
 * chart-patterns mocks from the home desk, and the result/matrix/summary
 * fixtures in `../mocks/patternEvidence.ts` — not a Storybook substitute.
 * Screenshots are written only when SCREENSHOT_EVIDENCE=1 so normal runs leave
 * the tree clean.
 *
 * The capture is gated on an honest frame: no "Failed to fetch" console noise,
 * no visible error alert, and at least one real result row.
 */
import { test, expect } from "@playwright/test";
import { loginAsTestUser, setupApiMocks } from "../mocks/apiResponses";
import { setupHomePatternMocks } from "../mocks/homeDeskFixtures";
import {
  PATTERNS_EVIDENCE_PATH,
  PATTERNS_EVIDENCE_RESULTS,
  setupPatternEvidenceMocks,
} from "../mocks/patternEvidence";

import { collectConsoleErrors } from "./helpers/flowsB";
import { waitForSettled } from "./helpers/evidenceFast";

const EVIDENCE = process.env.SCREENSHOT_EVIDENCE === "1";
// Overridable so a fix can capture before/after frames outside the repo's
// committed evidence tree without dirtying it.
const EVIDENCE_DIR = process.env.PATTERNS_EVIDENCE_DIR ?? "docs/screenshots/app";
const EVIDENCE_NAME = process.env.PATTERNS_EVIDENCE_NAME ?? "patterns";

for (const [width, height] of [[1600, 1000]] as const) {
  test(`captures patterns at ${width}`, async ({ page }) => {
    test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
    await page.setViewportSize({ width, height });

    const consoleErrors = collectConsoleErrors(page);
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await setupHomePatternMocks(page);
    await setupPatternEvidenceMocks(page);

    await page.goto(PATTERNS_EVIDENCE_PATH);

    // Wait for a settled result row, not a loading/skeleton or error shell.
    // Desktop keeps the dense matrix.
    const rowSelector = PATTERNS_EVIDENCE_RESULTS;
    await page.waitForSelector(rowSelector, { timeout: 20000 });
    const rows = page.locator(rowSelector);
    await waitForSettled(page, rowSelector);
    await expect(rows.first()).toBeVisible();
    expect(await rows.count(), "expected at least one rendered result row").toBeGreaterThan(0);

    await expect(page.getByTestId("patterns-page")).toBeVisible();
    await expect(page.getByTestId("patterns-error")).toHaveCount(0);
    await expect(page.getByTestId("patterns-matrix-error")).toHaveCount(0);
    await expect(page.getByTestId("patterns-refreshing")).toHaveCount(0);
    expect(consoleErrors.filter((text) => text.includes("Failed to fetch"))).toEqual([]);

    // 1600 must keep the dense matrix and its aligned numeric columns.
    await expect(page.getByTestId("patterns-symbol-matrix")).toBeVisible();
    const scoreHeader = page.locator('[id^="paper-tanstack-header-score"]');
    await expect(scoreHeader).toBeVisible();
    await expect(page.locator('[id^="paper-tanstack-cell-score-"]').first()).toBeVisible();

    // Viewport-true only: `fullPage` expands to the overflowing content
    // (2000px wide, full scroll height), which hides exactly the overflow
    // the 1600×1000 evidence contract exists to catch.
    await page.screenshot({
      path: `${EVIDENCE_DIR}/${EVIDENCE_NAME}-${width}.png`,
      fullPage: false,
    });
  });
}

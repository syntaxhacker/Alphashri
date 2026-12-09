/**
 * Route-level visual evidence for the Screener tab at 1600.
 *
 * This drives the real `/screener/screener` route with the shared API mocks plus
 * the screener-specific groups/snapshot/table-pref fixtures in
 * `../mocks/screenerEvidence.ts` — not a Storybook substitute. Screenshots are
 * written only when SCREENSHOT_EVIDENCE=1 so normal runs leave the tree clean.
 */
import { test, expect } from "@playwright/test";
import { loginAsTestUser, setupApiMocks } from "../mocks/apiResponses";
import {
  SCREENER_EVIDENCE_PATH,
  setupScreenerEvidenceMocks,
} from "../mocks/screenerEvidence";
import { collectConsoleErrors } from "./helpers/flowsB";
import { waitForSettled } from "./helpers/evidenceFast";

const EVIDENCE = process.env.SCREENSHOT_EVIDENCE === "1";
const TABLE_ROWS = '[data-testid="screener-table"] tbody tr';

for (const [width, height] of [[1600, 1000]] as const) {
  test(`captures screener at ${width}`, async ({ page }) => {
    test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
    await page.setViewportSize({ width, height });

    const consoleErrors = collectConsoleErrors(page);
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await setupScreenerEvidenceMocks(page);

    await page.goto(SCREENER_EVIDENCE_PATH);
    await page.waitForSelector(TABLE_ROWS, { timeout: 20000 });
    await expect(page.locator(TABLE_ROWS).first()).toBeVisible();

    // The table must be real, not an error shell.
    await expect(page.getByTestId("group-performance-error")).toHaveCount(0);
    await expect(page.getByTestId("screener-error-container")).toHaveCount(0);
    expect(consoleErrors.filter((text) => text.includes("Failed to fetch"))).toEqual([]);

    await expect(page.getByTestId("group-performance-panel")).toBeVisible();

    await waitForSettled(page, TABLE_ROWS);
    // Viewport-true only: `fullPage` expands to the overflowing content
    // (2000px wide, full scroll height), which hides exactly the overflow
    // the 1600×1000 evidence contract exists to catch.
    await page.screenshot({
      path: `${process.env.SCREENER_EVIDENCE_DIR ?? "docs/screenshots/app"}/screener-${width}.png`,
      fullPage: false,
    });
  });
}

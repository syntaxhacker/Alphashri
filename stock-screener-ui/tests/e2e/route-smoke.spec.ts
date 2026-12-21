import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks, loginAsTestUser } from "../mocks/apiResponses";

const CRITICAL_ROUTES = ["/", "/screener", "/report/index", "/options", "/patterns"];

const IGNORED_CONSOLE = [
  "Failed to load resource",
  "net::ERR",
  "status of 4",
  "status of 5",
  "WebSocket",
  "ws/",
  "ERR_CONNECTION_REFUSED",
  "Access to fetch",
  "Failed to fetch",
  "AbortError",
  "CORS policy",
  "Maximum update depth",
  "React does not recognize",
  "hydration error",
];

const BASE_URL = process.env.ROUTE_SMOKE_BASE_URL ?? "";

/**
 * Documented "data unavailable" console errors. In CI (and any run without
 * broker credentials, or with an expired token) the report and patterns pages
 * cannot load live market data and log these recoverable messages:
 *   [nifty-report] load failed: Upstox isn't connected, so live market data can't load.
 *   [patterns] Invalid or expired token
 * The pages still render their own unavailable/empty state, so these are not
 * runtime bugs. This allowlist is deliberately narrow: anything else - an
 * uncaught exception, a pageerror, an "undefined"/NaN message - is still
 * collected and fails the `toEqual([])` assertion below.
 */
const DATA_UNAVAILABLE_CONSOLE =
  /Upstox isn't connected|Invalid or expired token|market data (?:is )?unavailable/i;

function watchRuntimeErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (IGNORED_CONSOLE.some((pattern) => text.includes(pattern))) return;
    if (DATA_UNAVAILABLE_CONSOLE.test(text)) return;
    errors.push(`console: ${text}`);
  });
  return errors;
}

async function visit(page: Page, route: string): Promise<string[]> {
  const errors = watchRuntimeErrors(page);
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await page.goto(`${BASE_URL}${route}`);
  await expect(page.locator("#app")).toBeVisible();
  await page.waitForFunction(() => (document.querySelector("#app")?.children.length ?? 0) > 0, undefined, {
    timeout: 20000,
  });
  return errors;
}

test.describe("route smoke", () => {
  for (const route of CRITICAL_ROUTES) {
    test(`${route} renders without a runtime error @smoke`, async ({ page }) => {
      const errors = await visit(page, route);
      if (route === "/report/index") {
        await expect(page.getByTestId("nifty-report-panel")).toBeVisible({ timeout: 20000 });
      }
      if (route === "/patterns") {
        await expect(page.getByTestId("patterns-page")).toBeVisible({ timeout: 20000 });
      }
      expect(errors, `${route} threw:\n${errors.join("\n")}`).toEqual([]);
    });
  }

  test("/report redirects to /screener @smoke", async ({ page }) => {
    await setupApiMocks(page);
    await loginAsTestUser(page);
    const errors = watchRuntimeErrors(page);
    await page.goto(`${BASE_URL}/report`);
    await expect(page).toHaveURL(/\/screener$/);
    await expect(page.locator("#app")).toBeVisible();
    expect(errors, `/report redirect threw:\n${errors.join("\n")}`).toEqual([]);
  });
});

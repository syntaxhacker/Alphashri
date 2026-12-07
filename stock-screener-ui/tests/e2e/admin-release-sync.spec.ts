import { expect, test, type Page } from "@playwright/test";

const admin = {
  id: 1,
  email: "admin@test.dev",
  display_name: "Admin",
  is_admin: true,
  initial_capital: 1_000_000,
  created_at: "2026-01-01T00:00:00",
};

const status = {
  job: { status: "idle", message: "No batch job recorded yet" },
  database: {
    db_row_count: 2466,
    coverage_pct: 100,
    expected_universe: 2466,
    db_latest_updated_at: "2026-12-02T21:00:00",
  },
  fetched_at: "2026-12-02T21:00:00",
  run_hint: "python scripts/compute_52w_ranges_upstox.py --redis",
  release_sync: {
    last_synced_at: "2026-12-02T20:00:00",
    status: "ok",
    levels_as_of: "2026-12-02",
    levels_symbols: 2776,
    week52_dates: ["2026-12-02"],
    agri_dates: [],
    errors: [],
    next_poll_sec: 900,
  },
  schedule: {
    interval_sec: 3600,
    mode: "manual",
    description: "Published release assets are applied by the release-sync watcher.",
  },
};

async function mockAdmin(page: Page) {
  await page.addInitScript((user) => {
    localStorage.setItem("alphashri_token", "test_access_token_12345");
    localStorage.setItem("alphashri_refresh_token", "test_refresh_token_12345");
    localStorage.setItem("alphashri_user", JSON.stringify(user));
  }, admin);

  // Match the API path on either origin, but never Vite's /src/api modules.
  await page.route(/^https?:\/\/[^/]+\/api\//, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  );
  await page.route(/^https?:\/\/[^/]+\/api\/holidays/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: '{"holidays":[]}' }),
  );
  await page.route(/^https?:\/\/[^/]+\/api\/auth\/me$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(admin) }),
  );
  await page.route(/^https?:\/\/[^/]+\/api\/notifications\/surge/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: '{"total":0,"events":[]}' }),
  );
  await page.route(/^https?:\/\/[^/]+\/api\/admin\/levels\/status$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(status) }),
  );
  await page.route(/^https?:\/\/[^/]+\/api\/admin\/release-sync$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        status: "ok",
        release: { week52_dates: ["2026-12-02"], agri_dates: [] },
        levels: { status: "applied", symbols: 2776, as_of: "2026-12-02" },
        errors: [],
        synced_at: "2026-12-02T21:00:00",
      }),
    }),
  );
}

test("admin can manually sync release assets and sees the result", async ({ page }) => {
  await mockAdmin(page);
  await page.goto("/admin");
  await page.getByTestId("admin-tab-52w").click();
  const button = page.getByTestId("admin-release-sync");
  await expect(button).toBeVisible();
  await button.click();
  await expect(page.getByTestId("admin-release-sync-result")).toContainText(
    "levels: 2776 symbols",
  );
  await expect(page.getByTestId("admin-52w-range-panel")).toBeVisible();
});

test("admin release-sync control wraps at 390 without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockAdmin(page);
  await page.goto("/admin");
  await page.getByTestId("admin-tab-52w").click();
  await expect(page.getByTestId("admin-release-sync")).toBeVisible();
  const width = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(width.doc).toBe(390);
  expect(width.body).toBe(390);
  expect(width.client).toBe(390);
});

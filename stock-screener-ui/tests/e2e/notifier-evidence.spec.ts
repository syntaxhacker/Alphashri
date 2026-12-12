/**
 * NOTIFIER drawer↔store evidence at 1600×1000 (V503 lane frames, merged with
 * the V505 docs-evidence frame set: bell badge, populated drawer incl.
 * pattern_failed, empty drawer, prefs matrix — PLAN §4/§5.3).
 *
 * Backend migration for notifier_events (ntf1a2b3c4d5e) is not applied to
 * the live DB yet (`/api/notifications/unread-count` 404s on :8765), so every
 * /api/notifications/** call is route-mocked, following the sibling evidence
 * idiom: `apiRoute` (tests/mocks/routeHelper.ts) matches only the
 * dev/evidence ports `(5173|8765|5197)`; screenshots are gated on
 * SCREENSHOT_EVIDENCE=1 (market-vis-evidence.spec.ts) and land in
 * SCREENSHOT_EVIDENCE_DIR (viz-market-vis-evidence.spec.ts:
 * `process.env.SCREENSHOT_EVIDENCE_DIR ?? "docs/screenshots/<feature>"`),
 * defaulting to docs/screenshots/notifier-vis/. DOM assertions always run.
 * Payload shapes match the parsers in src/api/notifier.ts.
 *
 * Run (staging first; copy only clean frames to docs/screenshots/notifier-vis/
 * with a script-computed manifest):
 *   SCREENSHOT_EVIDENCE=1 SCREENSHOT_EVIDENCE_DIR=/tmp/opencode/v505-staging \
 *   EVIDENCE_BASE_URL=http://127.0.0.1:5173 \
 *     npx playwright test tests/e2e/notifier-evidence.spec.ts \
 *     -c playwright.evidence.config.ts --workers=1
 */
import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks, loginAsTestUser } from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";
import * as fs from "fs";
import * as path from "path";

const EVIDENCE = process.env.SCREENSHOT_EVIDENCE === "1";
const SHOT_DIR =
  process.env.SCREENSHOT_EVIDENCE_DIR ?? "docs/screenshots/notifier-vis";

const MIN = 60_000;
const now = Date.now();
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();

function eventRow(overrides: Record<string, unknown>) {
  return {
    uuid: `uuid-${overrides.id}`,
    event_type: "price_move_spike",
    entity_kind: "symbol",
    entity_id: "RELIANCE",
    symbol: "RELIANCE",
    sector: null,
    direction: "up",
    severity: "warning",
    title: "RELIANCE moved +3.4% in 5m",
    body: "change_5m crossed the 3% spike threshold",
    payload_json: JSON.stringify({ trigger_kind: "5m", trigger_move_pct: 3.4, threshold_pct: 3, close: 2780.5 }),
    dedupe_key: "move:RELIANCE:up:1",
    user_id: null,
    source_job_id: null,
    occurred_at: iso(10 * MIN),
    created_at: iso(10 * MIN),
    updated_at: null,
    read: false,
    read_at: null,
    ...overrides,
  };
}

const POPULATED = [
  eventRow({ id: 5, title: "RELIANCE moved +3.4% in 5m", severity: "warning" }),
  eventRow({
    id: 4,
    event_type: "pattern_breakout",
    entity_kind: "pattern",
    entity_id: "INFY",
    symbol: "INFY",
    title: "INFY pattern breakout confirmed",
    body: "breakout_score 72 · 15m timeframe",
    payload_json: JSON.stringify({ timeframe: "15m" }),
    severity: "high",
    occurred_at: iso(42 * MIN),
    created_at: iso(42 * MIN),
  }),
  eventRow({
    id: 6,
    event_type: "pattern_failed",
    entity_kind: "pattern",
    entity_id: "RELIANCE",
    symbol: "RELIANCE",
    sector: "Energy",
    title: "RELIANCE pattern failed on 1D",
    body: "Confirmed breakout fell back below its trigger",
    payload_json: JSON.stringify({ timeframe: "1D", pattern: "double_bottom" }),
    severity: "high",
    occurred_at: iso(60 * MIN),
    created_at: iso(60 * MIN),
    read: true,
  }),
  eventRow({
    id: 3,
    event_type: "sector_turn_bullish",
    entity_kind: "sector",
    entity_id: "Banking",
    symbol: null,
    sector: "Banking",
    title: "Banking turned bullish",
    body: "signed turnover +₹812 cr sustained 3 ticks",
    payload_json: JSON.stringify({ signed_turnover: 8120000000, turnover: 8120000000 }),
    severity: "warning",
    occurred_at: iso(95 * MIN),
    created_at: iso(95 * MIN),
  }),
  eventRow({
    id: 2,
    event_type: "stock_52w_high_touch",
    entity_id: "TCS",
    symbol: "TCS",
    title: "TCS touched its 52W high",
    body: "Day high 4,120.00 reached the prior 52W high",
    payload_json: JSON.stringify({ reference_high: 4120, close: 4118.25, day_high: 4120 }),
    severity: "info",
    occurred_at: iso(3 * 60 * MIN),
    created_at: iso(3 * 60 * MIN),
    read: true,
  }),
  eventRow({
    id: 7,
    entity_id: "KALYANIFRG",
    symbol: "KALYANIFRG",
    title: "KALYANIFRG moved +3.6% in 5m",
    body: null,
    payload_json: JSON.stringify({ trigger_kind: "5m", trigger_move_pct: 3.6, threshold_pct: 1, close: 712.4 }),
    severity: "info",
    occurred_at: iso(180 * MIN),
    created_at: iso(180 * MIN),
    dedupe_key: "move:KALYANIFRG:up:7",
    read: true,
  }),
  eventRow({
    id: 8,
    entity_id: "KALYANIFRG",
    symbol: "KALYANIFRG",
    title: "KALYANIFRG moved +3.9% in 5m",
    body: null,
    payload_json: JSON.stringify({ trigger_kind: "5m", trigger_move_pct: 3.9, threshold_pct: 1, close: 728.1 }),
    severity: "warning",
    occurred_at: iso(35 * MIN),
    created_at: iso(35 * MIN),
    dedupe_key: "move:KALYANIFRG:up:8",
    read: true,
  }),
  eventRow({
    id: 9,
    entity_id: "KALYANIFRG",
    symbol: "KALYANIFRG",
    title: "KALYANIFRG moved +5.3% today",
    body: null,
    payload_json: JSON.stringify({ trigger_kind: "day", trigger_move_pct: 5.3, threshold_pct: 5, close: 745.6 }),
    severity: "warning",
    occurred_at: iso(2 * MIN),
    created_at: iso(2 * MIN),
    dedupe_key: "move:KALYANIFRG:up:9",
    read: true,
  }),
  eventRow({
    id: 10,
    event_type: "sector_velocity_spike",
    entity_kind: "sector",
    entity_id: "Consumer Durables",
    symbol: null,
    sector: "Consumer Durables",
    title: "Consumer Durables bearish velocity spike",
    body: null,
    payload_json: JSON.stringify({ delta_signed_5m: -3040000000, signed_turnover: -3040000000, turnover_relvol: 1, velocity_mult: 2.3, currency: "INR" }),
    severity: "high",
    occurred_at: iso(55 * MIN),
    created_at: iso(55 * MIN),
    read: true,
  }),
  eventRow({
    id: 11,
    event_type: "watch_price_cross",
    entity_kind: "symbol",
    entity_id: "INFY",
    symbol: "INFY",
    title: "INFY crossed above watch level",
    body: "Watch price crossed above 1,500",
    payload_json: JSON.stringify({ price: 1524.6, close: 1524.6, threshold: 1500, distance_pct: 1.64 }),
    severity: "warning",
    occurred_at: iso(70 * MIN),
    created_at: iso(70 * MIN),
    read: true,
  }),
];

const PREFS = {
  types: {
    pattern_breakout: { enabled: true, min_severity: "high", toast: true, telegram: false },
  },
  cooldown_scale: 1,
  telegram_chat_ref: "••••1234",
};

type Mode = "populated" | "empty";

async function mockNotifierApi(page: Page, mode: Mode, opts?: { ackDelayMs?: number }) {
  const ackDelayMs = opts?.ackDelayMs ?? 0;
  const events = mode === "populated" ? POPULATED : [];
  const unread = mode === "populated" ? 3 : 0;
  await page.route(apiRoute("notifications/**"), async (route) => {
    const url = route.request().url();
    const method = route.request().method();
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (url.includes("/notifications/surge")) {
      return json({ total: 0, today_count: 0, offset: 0, limit: 1, events: [] });
    }
    if (url.includes("/unread-count")) return json({ unread, today_count: unread });
    // V611 populated pose only: hold ack POSTs so ack-on-view (drawer fires
    // pollOnce + ackAll(max) on open) cannot flip the drawer to read-state
    // before the screenshot; the pose awaits this response after shooting.
    const holdAck = async (body: unknown) => {
      if (ackDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, ackDelayMs));
        try {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(body),
          });
        } catch {
          // Page already closed (pre-capture assertion failed first).
        }
        return;
      }
      return json(body);
    };
    if (url.includes("/events/read-all")) return holdAck({ acked: unread });
    const ackMatch = /\/events\/(\d+)\/read/.exec(url);
    if (ackMatch && method === "POST") {
      return holdAck({ id: Number(ackMatch[1]), read: true, read_at: iso(0) });
    }
    if (url.includes("/prefs")) {
      if (method === "PUT") {
        const body = route.request().postDataJSON() as unknown;
        return json(body);
      }
      return json(PREFS);
    }
    if (url.includes("/catalog")) {
      return json({ types: [{ event_type: "pattern_breakout", label: "Pattern breakout" }] });
    }
    if (url.includes("/notifications/events")) {
      const pageRows = new URL(url).searchParams.has("cursor") ? [] : events;
      return json({ events: pageRows, unread_count: unread, next_cursor: null });
    }
    return json({});
  });
}

async function shoot(page: Page, name: string) {
  if (!EVIDENCE) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, name) });
}

async function openShell(
  page: Page,
  mode: Mode,
  opts?: { ackDelayMs?: number },
): Promise<string[]> {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const consoleErrors = collectConsoleErrors(page, [
    "Failed to load resource",
    "status of 401",
    "status of 500",
  ]);
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await mockNotifierApi(page, mode, opts);
  await page.goto("/");
  // Night theme is the index.html default scheme; pin it as a precondition.
  await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark", { timeout: 20000 });
  await expect(page.getByTestId("notif-bell")).toBeVisible({ timeout: 20000 });
  return consoleErrors;
}

function expectNoConsoleErrors(consoleErrors: string[], file: string): void {
  expect(consoleErrors, `${file}: browser logged console/page errors: ${consoleErrors.join(" | ")}`).toEqual([]);
}

test.describe("notifier evidence", () => {
  test("bell badge + populated drawer at 1600", async ({ page }) => {
    // Held acks keep the unread pose (title suffix, Unread labels, enabled
    // Mark all read) alive until after the populated screenshot below.
    const consoleErrors = await openShell(page, "populated", { ackDelayMs: 5000 });
    await expect(page.getByTestId("notif-badge")).toHaveText("3", { timeout: 15000 });
    await expect(page.getByTestId("notif-bell")).toHaveAttribute(
      "aria-label",
      "Notifications, 3 unread",
    );
    await shoot(page, "bell-badge-1600.png");

    // Registered pre-click: post-shoot we await the held ack-on-view response
    // so its delayed route handler completes inside this test.
    const ackLanded = page.waitForResponse(
      (r) => r.url().includes("/events/read-all") && r.request().method() === "POST",
      { timeout: 15000 },
    );
    await page.getByTestId("notif-bell").click();
    await expect(page.getByTestId("notifier-drawer")).toBeVisible();
    await expect(page.getByTestId("notifier-row-5")).toBeVisible();
    await expect(page.getByTestId("notifier-row-4")).toContainText("Pattern breakout");
    await expect(page.getByTestId("notifier-row-3")).toContainText("Banking");
    await expect(page.getByTestId("notifier-row-6")).toContainText("double_bottom failed");
    // Severity is spoken by the row button label since the plain-reason
    // redesign dropped the standalone severity cell (unit-pinned in
    // NotificationsDrawer.test.tsx: `notifier-row-severity-*` must not exist).
    await expect(page.getByTestId("notifier-row-action-6")).toHaveAttribute("aria-label", /HIGH/);
    await expect(page.getByTestId("notifier-row-dot-6")).toBeVisible();
    await expect(page.getByTestId("notifier-row-time-5")).toBeVisible();
    // Payload keys the row anatomy reads: real moves, not dashes.
    await expect(page.getByTestId("notifier-row-move-5")).toHaveText("+3.4%");
    await expect(page.getByTestId("notifier-row-move-2")).toHaveText("4,120");
    await expect(page.getByTestId("notifier-row-move-3")).toContainText("812");
    await expect(page.getByTestId("notifier-row-move-10")).toContainText("304");
    await expect(page.getByTestId("notifier-row-move-11")).toHaveText("1,500");
    await expect(page.getByTestId("notifier-row-line2-5")).toContainText("in 5m");
    await expect(page.getByTestId("notifier-group-KALYANIFRG")).toBeVisible();
    await expect(page.getByTestId("notifier-group-count-KALYANIFRG")).toHaveText("3 alerts");
    await expect(page.getByTestId("notifier-group-move-KALYANIFRG")).toHaveText("+5.3%");

    // V611: the frame must prove the unread state — fail loudly (never shoot
    // post-ack read-state) if the held ack somehow landed early. Mock
    // unread is 3 (ids 5/4/3; 6/2 seeded read), hence suffix "(3)".
    await expect(page.getByTestId("notifier-drawer")).toContainText("Notifications (3)");
    await expect(page.getByTestId("notifier-row-5")).toHaveAttribute("data-unread", "true");
    await expect(page.getByTestId("notifier-mark-all-read")).toBeEnabled();

    const metrics = await page.evaluate(() => {
      const box = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
      };
      const drawer = document.querySelector('[data-testid="notifier-drawer"]');
      const panel = drawer?.firstElementChild?.getBoundingClientRect();
      return {
        bell: box('[data-testid="notif-bell"]'),
        badge: box('[data-testid="notif-badge"]'),
        panel: panel ? { w: panel.width, h: panel.height, x: panel.x } : null,
        row5: box('[data-testid="notifier-row-5"]'),
        time5: box('[data-testid="notifier-row-time-5"]'),
        line2_5: box('[data-testid="notifier-row-line2-5"]'),
      };
    });
    // Drawer panel is the right slide-over (w-[min(420px,94vw)]).
    expect(metrics.panel?.w).toBeGreaterThanOrEqual(416);
    expect(metrics.panel?.w).toBeLessThanOrEqual(424);
    // Clock sits on line 1 (above the reason line), inside the row.
    expect(metrics.time5).not.toBeNull();
    expect(metrics.row5).not.toBeNull();
    if (metrics.row5 && metrics.time5 && metrics.line2_5) {
      expect(metrics.time5.right).toBeLessThanOrEqual(metrics.row5.right - 6);
      expect(metrics.time5.y).toBeLessThan(metrics.line2_5.y);
      // Line 2 truncates alone: it never crosses the row's right edge.
      expect(metrics.line2_5.right).toBeLessThanOrEqual(metrics.row5.right - 6);
    }
    if (EVIDENCE) {
      fs.mkdirSync(SHOT_DIR, { recursive: true });
      fs.writeFileSync(
        path.join(SHOT_DIR, "metrics-populated.json"),
        JSON.stringify(metrics, null, 2),
      );
    }
    await shoot(page, "drawer-populated-1600.png");
    // Held ack lands ~5s after open; awaiting it here keeps the delayed
    // route handler inside this test instead of orphaned at teardown.
    await ackLanded;

    // Chronological pose: segmented toggle flattens the KALYANIFRG group.
    await page.getByRole("button", { name: "Chronological" }).click();
    await expect(page.getByTestId("notifier-group-KALYANIFRG")).toBeHidden();
    await expect(page.getByTestId("notifier-row-9")).toBeVisible();
    await shoot(page, "drawer-chronological-1600.png");
    await page.getByRole("button", { name: "By symbol" }).click();
    await expect(page.getByTestId("notifier-group-KALYANIFRG")).toBeVisible();

    // Prefs matrix (MVP toggles/floors only, plan §4.3).
    await page.getByTestId("notifier-prefs-toggle").click();
    await expect(page.getByTestId("notifier-prefs")).toBeVisible();
    await expect(page.getByTestId("notifier-pref-enabled-pattern_breakout")).toBeVisible();
    await page.getByTestId("notifier-prefs").scrollIntoViewIfNeeded();
    await shoot(page, "drawer-prefs-1600.png");
    await page.keyboard.press("Escape");

    // Esc closes and focus returns to the bell.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("notifier-drawer")).toBeHidden();
    await expect(page.getByTestId("notif-bell")).toBeFocused();
    expectNoConsoleErrors(consoleErrors, "drawer-populated-1600.png");
  });

  test("drawer prefs matrix at 1600", async ({ page }) => {
    const consoleErrors = await openShell(page, "populated");
    await expect(page.getByTestId("notif-badge")).toHaveText("3", { timeout: 15000 });
    await page.getByTestId("notif-bell").click();
    await expect(page.getByTestId("notifier-drawer")).toBeVisible();
    await expect(page.getByTestId("notifier-prefs-toggle")).toBeVisible();
    await page.getByTestId("notifier-prefs-toggle").click();
    await expect(page.getByTestId("notifier-prefs")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("notifier-pref-enabled-pattern_breakout")).toBeVisible();
    await expect(page.getByTestId("notifier-pref-min-severity-pattern_failed")).toBeVisible();
    await expect(page.getByTestId("notifier-pref-toast-pattern_breakout")).toBeVisible();
    await expect(page.getByTestId("notifier-pref-telegram-pattern_breakout")).toBeVisible();
    await expect(page.getByTestId("notifier-prefs-save")).toBeVisible();
    // Scrolled pose: last pref rows fully painted inside the bounded
    // prefs scrollport (13 rows exceed one frame — see manifest wording).
    await page.getByTestId("notifier-prefs-scroll").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await shoot(page, "drawer-prefs-1600.png");
    expectNoConsoleErrors(consoleErrors, "drawer-prefs-1600.png");
  });

  test("empty drawer at 1600", async ({ page }) => {
    const consoleErrors = await openShell(page, "empty");
    await page.getByTestId("notif-bell").click();
    await expect(page.getByTestId("notifier-empty")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("notifier-empty")).toContainText("No notifications yet");
    await shoot(page, "drawer-empty-1600.png");
    expectNoConsoleErrors(consoleErrors, "drawer-empty-1600.png");
  });

  test("collapsed rail keeps the bell at 1600", async ({ page }) => {
    const consoleErrors = await openShell(page, "populated");
    await expect(page.getByTestId("notif-badge")).toHaveText("3", { timeout: 15000 });
    await page.getByTestId("sidebar-collapse-toggle").click();
    await expect(page.getByTestId("notif-bell")).toBeVisible();
    await expect(page.getByTestId("notif-badge")).toBeVisible();
    await expect(page.getByTestId("notif-bell")).toHaveAttribute(
      "aria-label",
      "Notifications, 3 unread",
    );
    await shoot(page, "bell-collapsed-rail-1600.png");
    expectNoConsoleErrors(consoleErrors, "bell-collapsed-rail-1600.png");
  });
});

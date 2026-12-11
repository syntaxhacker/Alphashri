import fs from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import {
  setupApiMocks,
  loginAsTestUser,
  setupOptionsMocks,
  setupOptionDockMocks,
  setupMarketSnapshotMocks,
} from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";
import { blockCaptureNoise, freezeMotion, waitForSettled } from "./helpers/evidenceFast";

/**
 * Native-viewport evidence for the option-chain honesty fixes. Every frame is
 * taken from the running app with route-mocked chain/analytics payloads; the
 * browser is never resized after navigation (each viewport is its own project).
 */

const SHOT_DIR = path.resolve(
  process.env.SCREENSHOT_EVIDENCE_DIR ?? "docs/screenshots/option-ui-honesty",
);
const VIEWPORTS = [{ width: 1600, height: 1000 }] as const;
const FIXED_AS_OF = "2026-03-12T09:15:00+05:30";
const MOCK_ROWS = [
  {
    symbol: "RELIANCE",
    name: "Reliance Industries",
    sector: "Energy",
    exchange: "NSE",
    close: 1417.4,
    change: 0.8,
    relative_volume: 1.4,
    market_cap_cr: 1900000,
    cap_tier: "large",
    // close (1417.4) vs sma20/50/200 (1380/1450/1320): above, below, above.
    sma20: 1380,
    sma50: 1450,
    sma200: 1320,
    above_sma20: true,
    above_sma50: false,
    above_sma200: true,
    sma_count: 2,
    fno: true,
    etf: false,
  },
];

fs.mkdirSync(SHOT_DIR, { recursive: true });

/** Pin glyph rasterisation before first paint; LCD/grayscale drift otherwise
 *  makes two identical frames differ by a thousand antialiased pixels. */
async function pinTextRendering(page: Page) {
  await page.addInitScript(() => {
    const css =
      "*,*::before,*::after{-webkit-font-smoothing:antialiased!important;-moz-osx-font-smoothing:grayscale!important;text-rendering:geometricPrecision!important;}";
    const install = () => {
      if (!document.head) return false;
      const style = document.createElement("style");
      style.textContent = css;
      document.head.appendChild(style);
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

async function mockPatternLookup(page: Page) {
  await page.route(apiRoute("chart-patterns/patterns/lookup"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        timeframe: "1D",
        session: "2026-11-16",
        source: "stored",
        data_through: "2026-11-14",
        items: [],
      }),
    });
  });
}

async function setupOptionsPage(page: Page) {
  await pinTextRendering(page);
  await blockCaptureNoise(page);
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupOptionsMocks(page);
  await page.goto("/options?legacy=1");
  await expect(page.getByTestId("options-chain-panel")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("options-chain-table")).toBeVisible();
}

async function setupDockError(page: Page) {
  await pinTextRendering(page);
  await blockCaptureNoise(page);
  await setupApiMocks(page);
  await loginAsTestUser(page);
  // asOf pins FIXED_AS_OF for screenshot determinism; recomputeFacets derives
  // sectors/cap_tier_counts/total for this row, aggregates stay borrowed.
  await setupMarketSnapshotMocks(page, {
    rows: MOCK_ROWS,
    asOf: FIXED_AS_OF,
    recomputeFacets: true,
  });
  await mockPatternLookup(page);
  await setupOptionDockMocks(page, { marketState: "closed" });
  // Registered last so the 500 wins over the app-shell catch-all in setupApiMocks.
  await page.route(apiRoute("options/analytics/**"), async (route) => {
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({
        detail: {
          code: "options_analytics_unavailable",
          detail: "Options analytics upstream unavailable",
        },
      }),
    });
  });
}

async function openDockAnalyticsError(page: Page) {
  await page.goto("/?tab=market");
  const row = "market-row-RELIANCE";
  await expect(page.getByTestId(row)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("symbol-options-RELIANCE").first().click();
  await expect(page.getByTestId("options-dock")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("options-chain-table")).toBeVisible();
  await page.getByTestId("options-maximize").click();
  await expect(page.getByTestId("options-dock")).toHaveAttribute("role", "dialog");
  await page.getByTestId("analytics-tab-smile").click();
  await expect(page.getByTestId("analytics-error")).toBeVisible();
  await expect(page.getByTestId("analytics-error")).toContainText(
    "Options analytics upstream unavailable",
  );
  await expect(page.getByTestId("analytics-stale-caption")).toBeVisible();
  await expect(page.getByTestId("analytics-stale-caption")).toContainText(
    "Showing chain data — analytics unavailable",
  );
}

/**
 * Bring a target fully inside the native viewport, scrolling only the nearest
 * real scroll owners. `behavior: instant` avoids a smooth scroll landing at a
 * different point in two consecutive runs.
 */
async function revealInViewport(page: Page, testId: string) {
  const target = page.getByTestId(testId);
  await expect(target).toBeVisible();
  await expect
    .poll(
      async () => {
        const box = await target.boundingBox();
        if (!box) return false;
        const width = page.viewportSize()?.width ?? 0;
        const height = page.viewportSize()?.height ?? 0;
        const inside =
          box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
        if (!inside) {
          await target.evaluate((node) =>
            node.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }),
          );
        }
        return inside;
      },
      { timeout: 10_000, intervals: [100] },
    )
    .toBe(true);
}

/** A canvas must actually be painted, not merely sized. */
async function expectPaintedCanvas(page: Page, testId: string) {
  await expect
    .poll(
      async () =>
        page.evaluate((id) => {
          const host = document.querySelector(`[data-testid="${id}"]`);
          const canvas = host?.querySelector("canvas") as HTMLCanvasElement | null;
          if (!canvas?.width || !canvas.height) return false;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (!ctx) return false;
          const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const colours = new Set<number>();
          let painted = 0;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] === 0) continue;
            painted += 1;
            colours.add(((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]) >>> 0);
          }
          return painted > 1_000 && colours.size >= 10;
        }, testId),
      { timeout: 20_000, intervals: [150] },
    )
    .toBe(true);
}

/** Leave the document unshifted and every scroller on a whole pixel. */
async function resetHorizontalScroll(page: Page, allow: string[] = []) {
  const check = await page.evaluate((keepIds: string[]) => {
    const keep = new Set(keepIds);
    const nodes: HTMLElement[] = [
      document.documentElement,
      document.body,
      ...Array.from(document.querySelectorAll<HTMLElement>("*")),
    ];
    // Fractional scroll tops re-rasterise every glyph with different coverage;
    // snapping them is what makes two native-viewport runs byte-identical.
    for (const node of nodes) {
      if (!keep.has(node.id) && !keep.has(node.getAttribute("data-testid") ?? "")) {
        node.scrollTop = Math.round(node.scrollTop);
      }
    }
    window.scrollTo({ top: Math.round(window.scrollY), behavior: "instant" });
    const describe = (node: HTMLElement) => ({
      tag: node.tagName,
      testId: node.getAttribute("data-testid"),
      id: node.id,
      left: node.scrollLeft,
    });
    const moved: Array<ReturnType<typeof describe>> = [];
    for (const node of nodes) {
      if (keep.has(node.id) || keep.has(node.getAttribute("data-testid") ?? "")) continue;
      if (node.scrollLeft !== 0) {
        moved.push(describe(node));
        node.scrollLeft = 0;
      }
    }
    return {
      moved,
      remaining: nodes
        .filter((node) => !keep.has(node.id) && !keep.has(node.getAttribute("data-testid") ?? ""))
        .filter((node) => node.scrollLeft !== 0)
        .map(describe),
      scrollX: window.scrollX,
    };
  }, allow);
  expect(check.remaining, `scrollLeft must be 0 (reset ${JSON.stringify(check.moved)})`).toEqual([]);
  expect(check.scrollX, "window.scrollX must be 0 before capture").toBe(0);
}

/** A click leaves hover/focus artifacts; park the pointer off-viewport first. */
async function parkPointer(page: Page) {
  await page.mouse.move(-10, -10);
  await page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && typeof active.blur === "function") active.blur();
  });
}

async function capture(page: Page, state: string, allowScroll: string[] = []) {
  const width = page.viewportSize()?.width ?? 1600;
  const file = path.join(SHOT_DIR, `${state}-${width}.png`);
  await parkPointer(page);
  await waitForSettled(page, "body");
  await freezeMotion(page);
  await resetHorizontalScroll(page, allowScroll);
  await page.screenshot({ path: file, fullPage: false, animations: "disabled", caret: "hide" });
  return file;
}

test.describe("option UI honesty evidence (native viewport)", () => {
  for (const viewport of VIEWPORTS) {
    test.describe(`${viewport.width}px`, () => {
      test.use({ viewport });

      test("alerts meaning tip", async ({ page }) => {
        await setupOptionsPage(page);
        await page.getByTestId("chain-tab-analysis").click();
        await expect(page.getByTestId("oi-analysis")).toBeVisible();
        const tip = page.getByTestId("options-alerts-meaning-tip");
        await expect(tip).toBeVisible();
        await expect(tip).toContainText(
          'ALERT MEANING: A "Squeeze" marks concentrated positioning near the spot price; a "Wall" marks a large open-interest build at a strike that may act as a price barrier.',
        );
        await expect(tip).not.toContainText("HOW TO PROFIT");
        await expect(page.getByTestId("options-iv-skew-chart-canvas")).toBeVisible();
        await expect
          .poll(
            async () => page.getByTestId("options-iv-skew-chart-canvas").locator("svg path").count(),
            { timeout: 15_000, intervals: [150] },
          )
          .toBeGreaterThan(2);
        await revealInViewport(page, "options-alerts-meaning-tip");
        await capture(page, "alerts-meaning");
      });

      test("option type label", async ({ page }) => {
        await setupOptionsPage(page);
        const select = page.locator("#option-type-select");
        await expect(select).toBeVisible();
        await expect(select).toHaveValue("BOTH");
        await expect(select.locator("option:checked")).toHaveText("CE + PE");
        await expect(select.locator("option")).toHaveText(["CE + PE", "Calls", "Puts"]);
        await revealInViewport(page, "option-type-select");
        // The band is a deliberate horizontal scroller at 390; only the page
        // itself must stay unshifted.
        await capture(page, "type-label", ["options-chain-controls-bar"]);
      });

      // A native <select> popup is browser chrome and never lands in a viewport
      // PNG, so each renamed option is photographed as the closed control's
      // selected text instead.
      for (const variant of [
        { state: "type-calls", option: "CE", label: "Calls" },
        { state: "type-puts", option: "PE", label: "Puts" },
      ] as const) {
        test(`option type label — ${variant.label} selected`, async ({ page }) => {
          await setupOptionsPage(page);
          const select = page.locator("#option-type-select");
          await expect(select).toBeVisible();
          await select.selectOption(variant.option);
          await expect(select).toHaveValue(variant.option);
          await expect(select.locator("option:checked")).toHaveText(variant.label);
          await revealInViewport(page, "option-type-select");
          await capture(page, variant.state, ["options-chain-controls-bar"]);
        });
      }

      test("analytics stale caption", async ({ page }) => {
        await setupDockError(page);
        await openDockAnalyticsError(page);
        await expectPaintedCanvas(page, "smile-chart");
        await revealInViewport(page, "analytics-stale-caption");
        await capture(page, "analytics-stale");
      });
    });
  }
});

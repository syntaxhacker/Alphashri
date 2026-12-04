import fs from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import {
  setupApiMocks,
  loginAsTestUser,
  setupOptionsMocks,
  setupOptionDockMocks,
  setupFnoScreenerMocks,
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
const VIEWPORTS = [
  { width: 1600, height: 1000 },
  { width: 390, height: 844 },
] as const;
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
    fno: true,
    etf: false,
  },
];

fs.mkdirSync(SHOT_DIR, { recursive: true });

function isNarrow(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) < 900;
}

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

async function mockMarketSnapshot(page: Page) {
  await page.route(apiRoute("market/snapshot"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        as_of: FIXED_AS_OF,
        universe: "all_equity",
        total: MOCK_ROWS.length,
        update_mode: "streaming",
        rows: MOCK_ROWS,
      }),
    });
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
  await mockMarketSnapshot(page);
  await mockPatternLookup(page);
  if (isNarrow(page)) await setupFnoScreenerMocks(page);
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
  await page.goto(isNarrow(page) ? "/screener/fno" : "/?tab=market");
  const row = isNarrow(page) ? "fno-row-RELIANCE" : "market-row-RELIANCE";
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

/** Measure the pixels a DOM rect actually paints in a native-viewport frame. */
async function readBackRegion(
  page: Page,
  shotBase64: string,
  rect: { left: number; top: number; width: number; height: number },
) {
  return page.evaluate(
    async ({ base64, box }) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("2d context unavailable");
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const x0 = Math.max(0, Math.round(box.left));
      const y0 = Math.max(0, Math.round(box.top));
      const w = Math.min(canvas.width - x0, Math.ceil(box.width));
      const h = Math.min(canvas.height - y0, Math.ceil(box.height));
      if (w <= 0 || h <= 0) return { ink: 0, chromatic: 0, spread: 0, width: w, height: h };
      const { data } = ctx.getImageData(x0, y0, w, h);
      let ink = 0;
      let chromatic = 0;
      let minInkX = w;
      let maxInkX = -1;
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const i = (y * w + x) * 4;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const painted = r > 110 || g > 110 || b > 110;
          if (painted) {
            ink += 1;
            minInkX = Math.min(minInkX, x);
            maxInkX = Math.max(maxInkX, x);
          }
          const coloured =
            (r > 110 && r > g * 1.35 && r > b * 1.35) ||
            (g > 90 && g > r * 1.35 && g > b * 1.35);
          if (coloured) chromatic += 1;
        }
      }
      return {
        ink,
        chromatic,
        inkSpread: maxInkX - minInkX + 1,
        width: w,
        height: h,
      };
    },
    { base64: shotBase64, box: rect },
  );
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

      if (viewport.width === 390) {
        test("chain summary compact card is not clipped at 390", async ({ page }) => {
          await setupOptionsPage(page);
          await revealInViewport(page, "chain-summary");
          const geometry = await page.evaluate(() => {
            const panel = document.querySelector(
              '[data-testid="chain-summary-compact-row"]',
            ) as HTMLElement;
            const row = panel.firstElementChild?.firstElementChild as HTMLElement;
            const ring = row.querySelector("svg") as SVGSVGElement;
            const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            let valueText: Text | null = null;
            while (walker.nextNode()) {
              if (walker.currentNode.textContent?.trim() === "23800 - 24200") {
                valueText = walker.currentNode as Text;
                break;
              }
            }
            const lineBoxes = document.createRange();
            if (valueText) lineBoxes.selectNodeContents(valueText);
            const rect = (el: Element) => {
              const r = el.getBoundingClientRect();
              return {
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
                width: r.width,
                height: r.height,
              };
            };
            return {
              viewportWidth: window.innerWidth,
              panel: rect(panel),
              row: rect(row),
              ring: rect(ring),
              range: valueText?.parentElement ? rect(valueText.parentElement) : null,
              rangeLines: valueText ? lineBoxes.getClientRects().length : 0,
            };
          });

          expect(geometry.panel.width, "summary must span the narrow column").toBeGreaterThan(
            geometry.viewportWidth * 0.8,
          );
          for (const [name, part] of Object.entries({
            row: geometry.row,
            ring: geometry.ring,
            range: geometry.range,
          })) {
            if (!part) continue;
            expect(part.left, `${name} starts left of the summary panel`).toBeGreaterThanOrEqual(
              geometry.panel.left - 1,
            );
            expect(part.right, `${name} runs past the summary panel`).toBeLessThanOrEqual(
              geometry.panel.right + 1,
            );
          }
          expect(geometry.ring.width, "the 44px ring must be laid out in full").toBeGreaterThanOrEqual(40);
          expect(geometry.range, "the range value must exist").not.toBeNull();
          expect(geometry.rangeLines, "the range value must not fragment").toBe(1);
          expect(geometry.range!.height).toBeLessThanOrEqual(24);

          await parkPointer(page);
          await waitForSettled(page, "body");
          await freezeMotion(page);
          const shot = await page
            .screenshot({ animations: "disabled", caret: "hide" })
            .then((buffer) => buffer.toString("base64"));
          const rangePixels = await readBackRegion(page, shot, geometry.range!);
          expect(rangePixels.width, "the frame must cover the range value").toBeGreaterThan(60);
          expect(rangePixels.ink, "the range value must be painted").toBeGreaterThan(40);
          const ringPixels = await readBackRegion(page, shot, geometry.ring);
          expect(ringPixels.chromatic, "the ring must be painted").toBeGreaterThan(20);
          expect(ringPixels.inkSpread, "the ring must not be a clipped sliver").toBeGreaterThanOrEqual(30);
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

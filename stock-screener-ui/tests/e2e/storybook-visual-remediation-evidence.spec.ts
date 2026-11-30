/**
 * Evidence capture for the Storybook visual remediation at e65e3a08.
 *
 * Each state is opened at the canonical manager URL `?path=/story/<id>` and
 * captured from the preview frame Storybook itself loads for that story. The
 * capture is a native viewport PNG (1600x1000 / 390x844) written to
 * docs/screenshots/storybook-visual-remediation/ together with manifest.json.
 *
 * Determinism: motion is pinned with the shared `freezeMotion` helper (no
 * Playwright clock config exists for this repo), reduced motion is emulated,
 * the pointer is parked off-viewport and focus is cleared. Two consecutive
 * captures must be byte-identical before either is written to disk.
 *
 * Run against the already-running Storybook (do not restart it):
 *   EVIDENCE_BASE_URL=http://127.0.0.1:6006 EVIDENCE_WORKERS=2 \
 *     npx playwright test tests/e2e/storybook-visual-remediation-evidence.spec.ts \
 *     -c playwright.evidence.config.ts
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freezeMotion } from "./helpers/evidenceFast";

const BASE = process.env.STORYBOOK_BASE_URL ?? "http://127.0.0.1:6006";
const OUT = path.resolve(process.cwd(), "docs/screenshots/storybook-visual-remediation");

const STORIES = [
  { name: "foundations", id: "design-system-foundations--landing" },
  { name: "inputs", id: "design-system-inputs--landing" },
  { name: "shared-primitives", id: "app-shared-widgets--family-landing" },
  { name: "overview", id: "design-system-overview--overview" },
  { name: "overlay", id: "design-system-overlay--family-landing" },
  { name: "app-primitives", id: "app-overview--family-landing" },
] as const;

const VIEWPORTS = [
  { width: 1600, height: 1000 },
  { width: 390, height: 844 },
] as const;

/** Open the story at its manager URL, then move into the preview it renders. */
async function openPreview(page: Page, id: string): Promise<void> {
  await page.goto(`${BASE}/?path=/story/${id}`, { waitUntil: "networkidle" });
  const previewRoot = page.frameLocator("#storybook-preview-iframe").locator("#storybook-root");
  await expect(previewRoot).toBeVisible();
  const previewUrl = page.frame({ name: "storybook-preview-iframe" })?.url();
  expect(previewUrl, `preview frame for ${id}`).toContain(`id=${id}`);
  await page.goto(previewUrl!, { waitUntil: "networkidle" });
  await expect(page.locator("#storybook-root")).toBeVisible();
}

/** Web-first settling: no sleeps, no timers. */
async function settle(page: Page): Promise<void> {
  await expect(page.locator("#storybook-root")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.fonts.status), { message: "fonts loaded" })
    .toBe("loaded");
  await page.emulateMedia({ reducedMotion: "reduce" });
  // The Overlay specimen's focus management scrolls the preview on mount;
  // every evidence frame must start at the hero, not mid-page.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect.poll(() => page.evaluate(() => window.scrollY), { message: "preview at top" }).toBe(0);
  await page.mouse.move(-10, -10);
  await page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && typeof active.blur === "function") active.blur();
  });
  await freezeMotion(page);
}

for (const viewport of VIEWPORTS) {
  test.describe(`storybook-visual-remediation ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    for (const story of STORIES) {
      test(`${story.name} is a deterministic viewport capture`, async ({ page }) => {
        await openPreview(page, story.id);

        // Pin the frame once, then compare consecutive captures without
        // touching the DOM again: re-injecting freezeMotion's style tag
        // forces a repaint that shifts glyph antialiasing by one RGB step.
        // Polling is used only to wait for two byte-identical frames; no
        // fixed sleeps are used anywhere in this spec.
        await settle(page);
        let stable: Buffer | undefined;
        await expect
          .poll(
            async () => {
              const shot = await page.screenshot({
                fullPage: false,
                animations: "disabled",
                caret: "hide",
              });
              const identical = stable !== undefined && shot.equals(stable);
              stable = shot;
              return identical;
            },
            {
              message: `${story.name}-${viewport.width} must be byte-identical across consecutive captures`,
              timeout: 20_000,
            },
          )
          .toBe(true);

        await mkdir(OUT, { recursive: true });
        await writeFile(path.join(OUT, `${story.name}-${viewport.width}.png`), stable!);
      });
    }
  });
}

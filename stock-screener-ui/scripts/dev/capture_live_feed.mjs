#!/usr/bin/env node
/**
 * Capture UI evidence for the in-app live simulation (dev-only).
 *
 * Opens the REAL patterns page on a private Vite dev server, starts
 * `scripts/dev/simulate_live_feed.py feed` as a child process, and records
 * what the UI does while the live grid fills from the private API:
 *
 *   - default: a numbered screenshot series, reloading the live page on a
 *     fixed cadence (the live scope's own update path -- Force refresh is
 *     deliberately disabled there);
 *   - RELOADS=0 VIDEO=1: no reloads, a short Playwright webm of the finished
 *     grid and the chart dock opening/updating as hits are clicked.
 *
 * Prerequisites (private instances only, never the shared 8765/5173 app):
 *   - private API:  simulate_live_feed.py serve --port 8899 --db <db> --bars ...
 *   - private Vite: VITE_PROXY_TARGET=http://127.0.0.1:8899 bun run dev -- --port 5299
 *
 * Run from stock-screener-ui/:
 *   node scripts/dev/capture_live_feed.mjs
 *
 * Env:
 *   BASE_URL     UI origin                 (default http://127.0.0.1:5301)
 *   OUT_DIR      evidence dir              (default /workspaces/live-patterns-inapp)
 *   DB           private SQLite DB path    (default <OUT_DIR>/scratch/sim.db)
 *   BARS         comma-separated SYMBOL=PATH replay payloads
 *   INTERVAL     seconds between 1m ticks  (default 0.5)
 *   WARMUP       ticks fed without delay   (default 295)
 *   REFRESH_MS   UI reload cadence         (default 5000)
 *   RUN_MS       recorded live window      (default 60000)
 *   RELOADS=0    skip the reload loop (dock-only capture)
 *   VIDEO=1      record a webm (one video for the whole context)
 *   PAGE_PATH    patterns route           (default live grid, hist=5)
 *   PYTHON       interpreter for the feed  (default .venv/bin/python)
 *   NO_FEED=1    do not spawn the feed (attach to an already-running one)
 */
import { spawn } from "node:child_process";
import { mkdirSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(HERE, "../..");
const SCRIPT = join(HERE, "simulate_live_feed.py");

const BASE_URL = process.env.BASE_URL ?? "http://127.0.0.1:5299";
const OUT_DIR = process.env.OUT_DIR ?? "/workspaces/live-patterns-inapp";
const DB = process.env.DB ?? join(OUT_DIR, "scratch/sim.db");
const BARS =
  process.env.BARS ?? "JIOFIN=/workspaces/live-patterns-1m/bars-JIOFIN.json";
const INTERVAL = process.env.INTERVAL ?? "0.5";
const WARMUP = process.env.WARMUP ?? "295";
const REFRESH_MS = Number(process.env.REFRESH_MS ?? 5000);
const RUN_MS = Number(process.env.RUN_MS ?? 60000);
const RELOADS = process.env.RELOADS !== "0";
const VIDEO = process.env.VIDEO === "1";
const PYTHON = process.env.PYTHON ?? join(APP_DIR, ".venv/bin/python");
const PAGE_PATH =
  process.env.PAGE_PATH ?? "/patterns?universe=live&tf=5m&view=grid&hist=5";
const PAGE_URL = `${BASE_URL}${PAGE_PATH}`;
const RUN_LABEL = process.env.RUN_LABEL ? `${process.env.RUN_LABEL}-` : "";
const SHOTS = join(OUT_DIR, "screens");
const VIDEO_DIR = join(OUT_DIR, "video");

mkdirSync(SHOTS, { recursive: true });
if (VIDEO) mkdirSync(VIDEO_DIR, { recursive: true });

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function loginIfNeeded(page) {
  const input = page.getByTestId("login-email-input");
  if (!(await input.isVisible().catch(() => false))) return false;
  await input.fill(process.env.QA_EMAIL ?? "qa@test.com");
  await page.getByTestId("login-password-input").fill(process.env.QA_PASSWORD ?? "qa123");
  await page.getByTestId("login-submit-btn").click();
  return true;
}

async function waitForPage(page) {
  const toolbar = page.getByTestId("patterns-results-toolbar");
  const login = page.getByTestId("login-email-input");
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await toolbar.isVisible().catch(() => false)) break;
    if (await login.isVisible().catch(() => false)) await loginIfNeeded(page);
    await sleep(500);
  }
  await toolbar.waitFor({ state: "visible", timeout: 60_000 });
  // Wait for the first live stream to settle (no in-flight items), then a
  // beat for the flush + paint, so a screenshot never catches the skeleton.
  await page
    .getByTestId("patterns-streaming")
    .waitFor({ state: "hidden", timeout: 30_000 })
    .catch(() => {});
  await sleep(2500);
}

async function main() {
  const browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    ...(VIDEO
      ? { recordVideo: { dir: VIDEO_DIR, size: { width: 1600, height: 1000 } } }
      : {}),
  });
  let page = await context.newPage();
  page.setDefaultNavigationTimeout(90_000);
  let pageAlive = true;
  let shot = 0;
  const snap = async (label) => {
    if (!pageAlive) return;
    try {
      await page.screenshot({
        path: join(SHOTS, `${RUN_LABEL}${String(shot).padStart(2, "0")}-${label}.png`),
      });
      shot += 1;
    } catch (error) {
      pageAlive = false;
      console.log(`screenshot failed (${label}): ${String(error).split("\n")[0]}`);
    }
  };

  try {
    await page.goto(PAGE_URL, { waitUntil: "domcontentloaded" });
    await waitForPage(page);
    await snap("initial-empty-live");

    let feed = null;
    let feedDone = Promise.resolve();
    if (process.env.NO_FEED !== "1") {
      const barsArgs = BARS.split(",").flatMap((spec) => ["--bars", spec.trim()]);
      feed = spawn(
        PYTHON,
        [SCRIPT, "feed", "--db", DB, ...barsArgs, "--interval", INTERVAL, "--warmup-bars", WARMUP],
        { cwd: APP_DIR, stdio: ["ignore", "pipe", "pipe"] },
      );
      feed.stdout.on("data", (chunk) => {
        const lines = chunk.toString().split("\n").filter(Boolean);
        if (lines.length) process.stdout.write(`[feed] ${lines[lines.length - 1]}\n`);
      });
      feed.stderr.on("data", (chunk) => process.stderr.write(`[feed:err] ${chunk}`));
      feedDone = new Promise((done) => feed.on("exit", done));
    }

    if (RELOADS) {
      const started = Date.now();
      while (pageAlive && Date.now() - started < RUN_MS) {
        await sleep(REFRESH_MS);
        // The live scope has no Force refresh (deliberately disabled), so the
        // honest update is a reload of the same URL: the app's own live
        // stream re-reads the private API. FRESH_PAGE swaps in a brand-new
        // page instead (the reload-in-place path can crash the renderer on a
        // memory-tight box; a fresh page drops the old renderer entirely).
        let reloaded = false;
        for (let attempt = 0; attempt < 2 && !reloaded && pageAlive; attempt += 1) {
          try {
            if (process.env.FRESH_PAGE === "1") {
              await page.close().catch(() => {});
              page = await context.newPage();
              page.setDefaultNavigationTimeout(90_000);
              await page.goto(PAGE_URL, { waitUntil: "domcontentloaded" });
            } else {
              await page.reload({ waitUntil: "domcontentloaded" });
            }
            reloaded = true;
          } catch (error) {
            console.log(`reload retry: ${String(error).split("\n")[0]}`);
            await sleep(1500);
          }
        }
        if (!reloaded) {
          pageAlive = false;
          console.log("page kept crashing - stopping the reload series here");
          break;
        }
        try {
          await waitForPage(page);
        } catch (error) {
          pageAlive = false;
          console.log(`page did not settle: ${String(error).split("\n")[0]}`);
          break;
        }
        await snap("live-refresh");
      }
    }

    await feedDone;
    if (pageAlive && RELOADS) {
      try {
        await page.reload({ waitUntil: "domcontentloaded" });
        await waitForPage(page);
      } catch (error) {
        pageAlive = false;
        console.log(`final reload failed: ${String(error).split("\n")[0]}`);
      }
    }
    await snap("feed-finished");

    const openers = page.locator('[data-testid^="patterns-card-open-"]');
    const count = pageAlive ? await openers.count().catch(() => 0) : 0;
    if (count > 0) {
      try {
        await openers.first().click();
        await page
          .getByTestId("patterns-chart-dock-shell")
          .waitFor({ state: "visible", timeout: 30_000 });
        await sleep(4000);
        await snap("dock-first-hit");
        if (count > 1) {
          await openers.nth(1).click();
          await sleep(3500);
          await snap("dock-second-hit");
        }
      } catch (error) {
        console.log(`dock capture failed: ${String(error).split("\n")[0]}`);
      }
    } else {
      console.log("no hit cards rendered - nothing to open in the dock");
    }
  } finally {
    const video = page.video();
    await context.close();
    if (video) {
      const raw = await video.path();
      const target = join(OUT_DIR, `${RUN_LABEL}live-feed-inapp.webm`);
      renameSync(raw, target);
      console.log(`video: ${target}`);
    }
    await browser.close();
  }
  console.log(`screens: ${SHOTS}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

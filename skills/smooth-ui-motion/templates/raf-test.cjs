/* Generic Playwright rAF test template.
 *
 * Copy next to the component, set TARGET, and run from a project that has
 * Playwright installed (or point NODE_PATH at one):
 *
 *   NODE_PATH=/path/to/node_modules node raf-test.cjs
 *
 * The app must already be served at TARGET.url. Screenshots go to SHOTS.
 * Checks whose selectors are absent are skipped, so this runs on any page.
 */
const fs = require('fs');
const { chromium } = require('playwright');

const TARGET = {
  url: process.env.APP_URL || 'http://localhost:5173/',
  canvas: process.env.CANVAS_SELECTOR || 'canvas',
  pause: '#pause',      // TODO: your selectors
  replay: '#replay',
  readout: '#readout',
};
const SHOTS = process.env.SHOTS_DIR || '/tmp/opencode/motion-shots';

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  (${detail})`}`);
}
function skip(name) { console.log(`skip ${name}`); }

async function installRafCounter(page) {
  await page.addInitScript(() => {
    window.__rafCount = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((t) => { window.__rafCount++; cb(t); });
  });
}

const count = (page) => page.evaluate(() => window.__rafCount);

async function settles(page, budgetMs = 6000) {
  let last = await count(page);
  const started = Date.now();
  while (Date.now() - started < budgetMs) {
    await page.waitForTimeout(250);
    const now = await count(page);
    if (now === last) return true;
    last = now;
  }
  return false;
}

async function exists(page, selector) {
  return selector ? (await page.locator(selector).count()) > 0 : false;
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });

  let browser;
  try {
    browser = await chromium.launch();
  } catch {
    browser = await chromium.launch({ args: ['--no-sandbox'] });
  }

  const errors = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(`pageerror: ${error}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  await installRafCounter(page);
  await page.goto(TARGET.url, { waitUntil: 'load' });
  await page.waitForTimeout(400);

  const bootFrames = await count(page);
  check('rAF loop runs after load', bootFrames > 2, `count=${bootFrames}`);
  check('springs settle and the loop idles out', await settles(page), `count=${await count(page)}`);

  if (await exists(page, TARGET.replay)) {
    const settledCount = await count(page);
    await page.click(TARGET.replay);
    await page.waitForTimeout(300);
    check('replay restarts the loop', (await count(page)) > settledCount, `count=${await count(page)}`);
  } else {
    skip('replay restarts the loop (no replay selector)');
  }

  if (await exists(page, TARGET.canvas)) {
    const painted = await page.evaluate((selector) => {
      const canvas = document.querySelector(selector);
      const ctx = canvas.getContext('2d');
      if (!ctx || !canvas.width || !canvas.height) return { opaque: 0, colors: 0 };
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let opaque = 0;
      const colors = new Set();
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 0) {
          opaque++;
          if (colors.size < 64) colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
        }
      }
      return { opaque, colors: colors.size };
    }, TARGET.canvas);
    check('canvas painted real pixels', painted.opaque > 1000, JSON.stringify(painted));
    check('canvas uses more than one color', painted.colors > 1, JSON.stringify(painted));
  } else {
    skip('canvas pixel probe (no canvas)');
  }

  const palette = await page.evaluate(() => ({
    paper: getComputedStyle(document.documentElement).getPropertyValue('--paper').trim(),
    ink: getComputedStyle(document.documentElement).getPropertyValue('--ink').trim(),
  }));
  check('theme variables resolve', palette.paper !== '' && palette.ink !== '', JSON.stringify(palette));

  if (await exists(page, TARGET.pause)) {
    await page.click(TARGET.pause);
    await page.waitForTimeout(120);
    const pausedAt = await count(page);
    await page.waitForTimeout(600);
    check('pause stops the loop', (await count(page)) === pausedAt, `count=${await count(page)} vs ${pausedAt}`);
    await page.click(TARGET.pause);
    await page.waitForTimeout(200);
  } else {
    skip('pause stops the loop (no pause selector)');
  }

  // Hidden-tab gating with the loop freshly running.
  if (await exists(page, TARGET.replay)) await page.click(TARGET.replay);
  await page.waitForTimeout(120);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(120);
  const hiddenAt = await count(page);
  await page.waitForTimeout(600);
  check('hidden tab stops the loop', (await count(page)) === hiddenAt, `count=${await count(page)} vs ${hiddenAt}`);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  if (await exists(page, TARGET.readout) && await exists(page, TARGET.canvas)) {
    const box = await page.locator(TARGET.canvas).boundingBox();
    const before = await page.textContent(TARGET.readout);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(120);
    check('pointer updates the readout', (await page.textContent(TARGET.readout)) !== before);
  } else {
    skip('pointer readout (no readout/canvas)');
  }

  await page.screenshot({ path: `${SHOTS}/normal.png`, fullPage: true });

  // Reduced motion in a fresh context.
  const rmErrors = [];
  const rmContext = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    reducedMotion: 'reduce',
  });
  const rmPage = await rmContext.newPage();
  rmPage.on('pageerror', (error) => rmErrors.push(`pageerror: ${error}`));
  await installRafCounter(rmPage);
  await rmPage.goto(TARGET.url, { waitUntil: 'load' });
  await rmPage.waitForTimeout(400);

  const rmCount = await count(rmPage);
  check('reduced motion starts no continuous loop', rmCount <= 3, `count=${rmCount}`);
  await rmPage.screenshot({ path: `${SHOTS}/reduced.png`, fullPage: true });

  check('no page errors (normal)', errors.length === 0, errors.join(' | '));
  check('no page errors (reduced)', rmErrors.length === 0, rmErrors.join(' | '));

  await browser.close();
  console.log(failures ? `\n${failures} failure(s)` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
})();

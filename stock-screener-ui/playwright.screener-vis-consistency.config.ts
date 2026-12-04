import { defineConfig, devices } from "@playwright/test";

/**
 * Deterministic capture config for the screener Vis consistency evidence.
 * Software rasterisation plus grayscale text (no LCD subpixel sampling) stops
 * the few-pixel glyph drift that otherwise makes two identical frames differ.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  retries: 0,
  workers: Number(process.env.EVIDENCE_WORKERS ?? 2),
  reporter: [["line"]],
  timeout: 60000,
  expect: { timeout: 20000 },
  use: {
    baseURL: process.env.EVIDENCE_BASE_URL ?? "http://127.0.0.1:5197",
    trace: "off",
    video: "off",
    screenshot: "off",
    headless: true,
    launchOptions: {
      args: [
        "--disable-gpu",
        "--disable-lcd-text",
        "--font-render-hinting=none",
        "--force-color-profile=srgb",
        "--disable-skia-runtime-opts",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
      ],
    },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "bun run dev --host 127.0.0.1 --port 5197",
    url: process.env.EVIDENCE_BASE_URL ?? "http://127.0.0.1:5197",
    reuseExistingServer: true,
    timeout: 120000,
  },
});

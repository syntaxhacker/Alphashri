import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";
import solid from "vite-plugin-solid";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
    conditions: ["development", "browser"],
  },
  plugins: [solid()],
  test: {
    exclude: [
      "**/node_modules/**",
      "**/tests/e2e/**",
      // Playwright-owned spec: a bare vitest run must not collect it.
      "**/tests/visual/**",
      "**/dist/**",
      "**/coverage/**",
      "**/poc/**",
    ],
    environment: "happy-dom",
    globals: true,
    env: {
      VITE_API_BASE_URL: "http://localhost:8765",
      VITE_WS_BASE_URL: "ws://localhost:8765",
    },
    testTimeout: 20000,
    hookTimeout: 20000,
    setupFiles: ["./src/test-setup.ts"],
    // Solid compiles JSX at build time. Without the web transform mode the
    // `.tsx` test files would not be transformed for the browser environment.
    transformMode: {
      web: [/\.[jt]sx?$/],
    },
    server: {
      deps: {
        inline: [/solid-js/, /@solidjs/],
      },
    },
    // forks + isolation stay the CI default: worker_threads reject the heap flag
    // below (ERR_WORKER_INVALID_EXEC_ARGV), and isolate:false leaks state between
    // test files. Measurements in docs/TESTING_SPEED.md.
    pool: "forks",
    execArgv: ["--max-old-space-size=8192"],
    // Four 8 GB forks exceed the 16 GB CI runner and one fork is killed after
    // its last file completes. Cap heap-bearing workers at two.
    maxWorkers: 2,
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov", "html"],
      // A red test must not hide the report that explains where coverage stands.
      reportOnFailure: true,
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/**/*.stories.*", "src/ui/**", "src/types/**"],
      // Floored from the 2026-11-22 measured baseline; raise only, never lower.
      // See docs/TESTING_COVERAGE.md for the measurement and the one-way ratchet policy.
      thresholds: {
        lines: 88,
        functions: 86,
        branches: 75,
        statements: 86,
      },
    },
  },
});

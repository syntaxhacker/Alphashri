/// <reference types="vite/client" />
import { fileURLToPath, URL } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import solid from 'vite-plugin-solid';
import tailwindcss from '@tailwindcss/vite';
import { sentryVitePlugin } from '@sentry/vite-plugin';
import { DEV_CSP } from './src/config/csp';

type EmittedChunk = { type: string; fileName: string; code?: string };
type ChunkStat = { file: string; bytes: number; kB: number };

/**
 * Emits a machine-readable chunk-size report after every production build and
 * prints budget misses as WARN lines. It never fails the build: the bundle
 * budgets are observational until a baseline week has been collected.
 */
function bundleBudgetReporter() {
  const budgets = JSON.parse(
    readFileSync(new URL('./perf/budgets.json', import.meta.url), 'utf8'),
  ).bundle ?? {};

  return {
    name: 'bundle-budget-reporter',
    generateBundle(_options: unknown, bundle: Record<string, EmittedChunk>) {
      const chunks: ChunkStat[] = Object.values(bundle)
        .filter((chunk) => chunk.type === 'chunk' && typeof chunk.code === 'string')
        .map((chunk) => {
          const bytes = Buffer.byteLength(chunk.code as string);
          return { file: chunk.fileName, bytes, kB: +(bytes / 1000).toFixed(2) };
        })
        .sort((a, b) => b.bytes - a.bytes);
      const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
      const largest = chunks[0] ?? { file: '-', bytes: 0, kB: 0 };
      const enforcement = budgets.enforcement ?? 'warning-only';

      writeFileSync(
        new URL('./perf/bundle-sizes.json', import.meta.url),
        `${JSON.stringify({
          schema_version: 1,
          generator: 'vite.config.ts/bundle-budget-reporter',
          units: 'bytes and decimal kB (1000 bytes) of emitted, uncompressed .js',
          enforcement,
          largest_js_chunk: largest,
          total_js_kb: +(totalBytes / 1000).toFixed(2),
          total_js_bytes: totalBytes,
          chunk_count: chunks.length,
          chunks,
        }, null, 2)}\n`,
      );

      const largestBudget = Number(budgets.largest_js_chunk_kb ?? 0);
      const totalBudget = Number(budgets.total_js_kb ?? 0);
      console.log(
        `[bundle-budget] largest JS chunk ${largest.file} ${largest.kB} kB ` +
          `(budget ${largestBudget || 'n/a'} kB); total JS ${(totalBytes / 1000).toFixed(2)} kB ` +
          `across ${chunks.length} chunks (budget ${totalBudget || 'n/a'} kB); enforcement=${enforcement}`,
      );
      if (largestBudget && largest.kB > largestBudget) {
        console.warn(
          `[bundle-budget] WARN largest JS chunk ${largest.file} is ${largest.kB} kB > ${largestBudget} kB budget`,
        );
      }
      if (totalBudget && totalBytes / 1000 > totalBudget) {
        console.warn(
          `[bundle-budget] WARN total JS ${(totalBytes / 1000).toFixed(2)} kB > ${totalBudget} kB budget`,
        );
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const sentryEnabled = Boolean(
    process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT,
  );

  return {
    // Solid ships browser + server builds behind export conditions. Keep the
    // browser condition in every mode so `solid-js/web` resolves to the client
    // build instead of the SSR stub. Only development needs the `development`
    // condition: production builds must resolve production exports, otherwise
    // packages such as lightweight-charts ship their (much larger) development
    // bundle. Tests declare their own conditions in vitest.config.ts.
    resolve: {
      alias: {
        "@": fileURLToPath(new URL('./src', import.meta.url)),
        tslib: fileURLToPath(new URL('./node_modules/tslib/tslib.es6.js', import.meta.url)),
      },
      conditions:
        mode === 'development'
          ? ['development', 'browser']
          : ['module', 'browser', 'production'],
    },
    plugins: [
      solid(),
      tailwindcss(),
      ...(sentryEnabled
        ? [
            sentryVitePlugin({
              org: process.env.SENTRY_ORG,
              project: process.env.SENTRY_PROJECT,
              authToken: process.env.SENTRY_AUTH_TOKEN,
              sourcemaps: {
                filesToDeleteAfterUpload: ['dist/**/*.map'],
              },
            }),
          ]
        : []),
      bundleBudgetReporter(),
    ],
    build: {
      sourcemap: sentryEnabled,
      rollupOptions: {
        output: {
          // Vite 8 bundles with Rolldown, whose code-splitting groups replace
          // `manualChunks`. Groups capture their dependencies recursively by
          // default, so only the groups that must stay pure are declared; the
          // rest falls to automatic chunking, which splits by real entry usage.
          codeSplitting: {
            groups: [
              {
                // The renderer plus tslib, which is imported only by zrender
                // and echarts modules. Keeping tslib here (a group with
                // recursive capture off) means every tslib consumer already
                // loads this chunk, and zrender no longer imports an echarts
                // chunk just to get tslib -- that edge made zrender <-> echarts
                // a circular chunk pair and forced every echarts variant to
                // load the full engine.
                name: 'echarts-zrender',
                test: /node_modules[\\/](zrender|tslib)[\\/]/,
                priority: 10,
                includeDependenciesRecursively: false,
              },
              {
                name(id: string) {
                  if (id.includes("node_modules/solid-js") || id.includes("node_modules/@solidjs")) return "vendor";
                  // ECharts is deliberately not grouped. The old category
                  // groups (charts/components/minis/core) cross-imported, so
                  // every variant loaded all six chunks (841 kB) and the "mini"
                  // registration saved nothing. Automatic chunking splits by
                  // actual entry usage: mini 653 kB, full 835 kB, total JS
                  // 6.7 kB smaller. Chart pages still reach it only through
                  // loadEcharts()'s dynamic import.
                  return null;
                },
              },
            ],
          },
        },
      },
    },
    server: {
      host: true,
      // Codespaces / GitHub port forwarding proxies the dev server under a
      // *.app.github.dev host; Vite's host check would 403 it without this.
      allowedHosts: ['.app.github.dev'],
      // CSP for the SPA document in development (the API middleware only
      // covers API responses). The production policy ships in public/_headers;
      // both are defined in src/config/csp.ts. It is a header, not a meta tag,
      // so frame-ancestors works and the policy can differ from production.
      headers: {
        'Content-Security-Policy': DEV_CSP,
      },
      watch: {
        // Only source/config should trigger HMR. The repo writes thousands of
        // files into experiments/, reports/, logs/ and backups/ (caches, charts,
        // bot output) — watching them stalls the dev server for seconds.
        ignored: [
          '**/.venv/**',
          '**/venv/**',
          '**/experiments/**',
          '**/reports/**',
          '**/backups/**',
          '**/logs/**',
          '**/dist/**',
          '**/test-results/**',
          '**/playwright-report/**',
          '**/coverage/**',
          // SQLite lives in the repo and the API/bots write it continuously.
          // Vite does not run these through the module graph, so every WAL
          // checkpoint arrives as a full `page reload db/alphashri.db-wal` —
          // the dev app restarted itself every time a bot persisted a tick.
          '**/db/**',
          '**/*.db',
          '**/*.db-wal',
          '**/*.db-shm',
          '**/*.db-journal',
        ],
      },
      // VITE_PROXY_TARGET overrides the dev proxy only (server-side, never
      // sent to the client). VITE_API_BASE_URL is also read client-side as an
      // absolute base, so pointing it at an alternate local backend port
      // (start.sh API_PORT, e.g. 8876) would make the browser dial that port
      // directly — which fails in Codespaces. Use VITE_PROXY_TARGET for the
      // alternate port and leave the client on the same-origin proxy.
      proxy: {
        '/api': {
          target: env.VITE_PROXY_TARGET || env.VITE_API_BASE_URL || 'http://127.0.0.1:8765',
          changeOrigin: true
        },
        '/ws': {
          target: env.VITE_PROXY_TARGET || env.VITE_API_BASE_URL || 'http://127.0.0.1:8765',
          ws: true,
          changeOrigin: true
        }
      }
    }
  };
});

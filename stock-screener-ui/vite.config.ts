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
          // Vite 8 bundles with Rolldown, which migrates `manualChunks` into a
          // single dynamic-name code-splitting group. Groups capture their
          // dependencies recursively by default, and module order reaches
          // echarts before zrender, so the echarts groups were created first
          // and absorbed zrender as a dependency: the `echarts-zrender` name
          // never produced a chunk. An explicit high-priority zrender group
          // converts first, so the echarts groups below cannot capture it.
          codeSplitting: {
            groups: [
              {
                name: 'echarts-zrender',
                test: /node_modules[\\/]zrender[\\/]/,
                priority: 10,
                // Keep the chunk purely zrender. Recursive capture would pull
                // its tslib dependency in here and make every tslib consumer
                // depend on this lazily-loaded chunk.
                includeDependenciesRecursively: false,
              },
              {
                name(id: string) {
                  if (id.includes("node_modules/solid-js") || id.includes("node_modules/@solidjs")) return "vendor";
                  // Keep the chart engine out of the shared chunk so the entry shell
                  // does not statically pull it in (chart pages import it lazily).
                  // Scope to the package itself: a bare `echarts` match also caught
                  // src/pages/report/echartsSolid.ts, which dragged loadEcharts.ts
                  // into this chunk and turned the dynamic import into a static one.
                  // Split by subpackage so no emitted chart chunk trips the 500 kB
                  // warning. zrender and the chart/component trees do not import each
                  // other, so none of these groups can form a circular chunk. All of
                  // them still load only through the loadEcharts() dynamic import.
                  const echartsId = id.includes("node_modules/echarts") ? id.split("\\").join("/") : null;
                  if (echartsId) {
                    // Minimal registry (echartsRegistrationMini): its chart/component
                    // trees plus the shared helper/axis trees they import. Grouping
                    // mini charts+components in one chunk keeps their cross-imports
                    // intra-chunk; full-only modules only ever import from it
                    // (one-way), so no circular chunk forms. Without this split the
                    // broad chunks below would bundle full-only charts/components
                    // into the files a mini-only load downloads.
                    const miniChart = /node_modules\/echarts\/lib\/chart\/(line|scatter|candlestick|helper)(\/|\.js$)/.test(echartsId);
                    const miniComponent = /node_modules\/echarts\/lib\/component\/(grid|tooltip|axisPointer|axis|marker|dataZoom|toolbox|legend|title|helper)(\/|\.js$)/.test(echartsId)
                      || /node_modules\/echarts\/lib\/component\/(grid|gridSimple|tooltip|axisPointer|markLine|dataZoom|dataZoomInside|dataZoomSlider|toolbox|legend|legendPlain|legendScroll|title)\.js$/.test(echartsId);
                    if (miniChart || miniComponent) return "echarts-minis";
                  }
                  if (id.includes("node_modules/echarts/lib/chart/")) {
                    // candlestick and helper are already captured by miniChart
                    // above, so they must not be repeated here.
                    const advanced = /lib[\\/]chart[\\/](graph|tree|treemap|sankey|sunburst|radar|parallel|lines|custom|map|themeRiver|chord|heatmap|gauge|funnel|boxplot|effectScatter|pie)[\\/]/.test(id);
                    return advanced ? "echarts-charts-advanced" : "echarts-charts";
                  }
                  if (id.includes("node_modules/echarts/lib/component/")) return "echarts-components";
                  if (id.includes("node_modules/echarts")) return "echarts-core";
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

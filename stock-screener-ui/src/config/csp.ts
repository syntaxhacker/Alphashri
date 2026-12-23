/**
 * Content-Security-Policy for the SPA document.
 *
 * `api/security_headers.py` only attaches a CSP to responses served by the
 * API. The SPA document is served by Vite in development and by Cloudflare
 * Pages in production, and it is the document that keeps the bearer token in
 * localStorage - so this is the policy that actually contains an XSS.
 *
 * Both hosts are configured from this one module:
 * - development: Vite `server.headers` (vite.config.ts) sends `DEV_CSP`
 * - production:  `public/_headers` (Cloudflare Pages / Netlify `_headers`
 *   file, copied verbatim into `dist/`) contains `PROD_CSP`
 *
 * `src/test/csp.test.ts` enforces that `_headers` carries exactly `PROD_CSP`,
 * that the inline-script hashes below still match index.html, and that the two
 * policies differ only where documented.
 *
 * Inline scripts: index.html carries two tiny pre-paint theme bootstraps.
 * They are allowed by content hash instead of `'unsafe-inline'`, so an
 * injected script is still refused. Editing either inline script means
 * recomputing its sha256 (the test prints the expected hash on drift).
 *
 * Deploy notes:
 * - `connect-src` lists the API origins the client can be built against
 *   (`src/api/config.ts` defaults + `.env.production`). Changing
 *   `VITE_API_BASE_URL`/`VITE_WS_BASE_URL` for a deployment means adding that
 *   origin to `PROD_CSP` (and therefore to `public/_headers`).
 * - Sentry is loaded only when `VITE_SENTRY_DSN` is set at build time; such a
 *   deployment must append the DSN origin to `connect-src`.
 * - `img-src https:` is deliberate: logos and pattern images can be served by
 *   the API origin, which is deployment-specific.
 */

/** sha256 of the two inline theme bootstraps in index.html, in document order. */
export const THEME_SCRIPT_HASHES = [
  "'sha256-d4Z+bmFgAs6cpIbMaWhOF/Irgc2ghlWN0lbIR4ZyX60='",
  "'sha256-hqE5sLJ1Chpk/zPT6jQ6fARiybqOSXzxWL+pi40UI+o='",
] as const;

/**
 * Same-origin proxied API plus the documented local API origin, and the HMR
 * websocket (`ws://localhost:5173`, `wss://<codespace>-5173.app.github.dev`).
 * `ws:`/`wss:` are spelled out because `'self'` scheme matching for
 * websockets differs between browsers.
 */
const DEV_CONNECT_SRC =
  "'self' http://127.0.0.1:8765 http://localhost:8765 ws: wss:";

/**
 * Production API origins: the `src/api/config.ts` defaults (Render) and
 * `.env.production` (Railway), with their websocket schemes. The SPA origin
 * itself (Cloudflare Pages) is `'self'`.
 */
const PROD_CONNECT_SRC = [
  "'self'",
  "https://alphashri-backend.onrender.com",
  "wss://alphashri-backend.onrender.com",
  "https://earner-production.up.railway.app",
  "wss://earner-production.up.railway.app",
].join(" ");

function buildPolicy(connectSrc: string): string {
  return [
    "default-src 'self'",
    // No 'unsafe-inline'/'unsafe-eval': the theme bootstraps are hashed.
    `script-src 'self' ${THEME_SCRIPT_HASHES.join(" ")}`,
    // ECharts tooltips, Solid/Tailwind runtime styles, Google Fonts CSS.
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https://fonts.gstatic.com",
    `connect-src ${connectSrc}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
  ].join("; ");
}

/** Sent by the Vite dev server only. */
export const DEV_CSP = buildPolicy(DEV_CONNECT_SRC);

/** Sent by the production SPA host (public/_headers). */
export const PROD_CSP = buildPolicy(PROD_CONNECT_SRC);

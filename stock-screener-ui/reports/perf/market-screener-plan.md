# Market screener — performance plan & verification ledger

Updated: 2026-11-09 (in-flight wave)

## Baseline (measured before this wave)

| Path | Baseline |
|---|---|
| `GET /api/market/snapshot` warm | 0.8–3.0 s |
| All-NSE cold (server filter scan) | **~58 s** |
| Snapshot payload | 2.0 MB raw / ~603 KB gzip, 3,226 rows |
| `tags_for` per row (warm reshape) | ~341 ms |
| Chart `POWERMECH` (detect_patterns=1) | 32.6 s → `candles: []` |
| Chart `SPCL` | 0.95 s → empty (no Upstox data) |
| Chart `RELIANCE` (cached) | ~0.7–2.6 s, 714 candles |

## Workstreams (in flight)

| # | Scope | Owner / model | Acceptance |
|---|---|---|---|
| 1 | Snapshot shaped cache, tag hoist, singleflight, disk stale, startup prewarm, cookie self-heal | backend agent (nemotron) | warm hit < 300 ms; cold start serves stale instantly; N concurrent = 1 scan |
| 2 | Market tab instant stale paint (sessionStorage), 15 s timeout, 4 s “warming” hint + switch to Nifty 500 | frontend agent (inkling) | rows visible immediately when cached; no endless skeleton; timeout error |
| 3 | All-NSE TV query variant benchmark (filter vs tickers vs no exchange) | benchmark agent (nemotron) | recommendation + measured latency without losing NSE rows |
| 4 | Candle fetch singleflight + empty-result cache | candles agent (inkling) | concurrent clicks = 1 fetch; empty result short-cached |
| 5 | Chart option build cost (<20 ms at 714 candles) | chart agent (crouton) | measured build time; output shape unchanged |
| 6 | Repeatable perf harness (endpoint + Playwright page) | perf agent (crouton) | scripts run and print p50/p95; budget pass/fail |
| 7 | Async pattern computation (candles first, patterns later + “Computing patterns…” loader) | done | chart renders before patterns; loader visible |

## Verification gates (main agent)

1. **Correctness**
   - `pytest tests/api/test_market_screen.py tests/test_chart_patterns_candles.py tests/test_chart_patterns_api.py -q`
   - `npx vitest run src/components/market src/pages/market src/hooks/useMarketSnapshot.test.ts src/api/marketScreener.test.ts src/hooks/usePatternFullscreen.test.tsx src/components/patterns`
   - UI guards: `ui-guard`, `inputs.w-h`.
2. **Build/lint**
   - `bun run build`, `oxlint` on touched files.
3. **Performance**
   - `scripts/market/perf_market_screener.py` (warm snapshot ≤1.5 s; nifty500 ≤2 s; chart data ≤8 s; no-data ≤2 s)
   - `scripts/market/perf_market_page.mjs` (rows ≤5 s; chart dock ≤10 s)
   - Compare against baseline above; reject regressions >20%.
4. **Visual**
   - Nifty 500 load, filter, row → dock; verify candles + patterns + “Computing patterns…” only while phase 2 runs; All NSE warming hint.
5. **Medium optimisations to verify after high-risk merges**
   - Hidden tabs gated (Deep Value/Events no fetch on Market).
   - Dead snapshot fields (industry/volume/atr/perf3m/market_cap/exchange) removal — only after confirming frontend does not use them.
   - Redis-backed snapshot cache for multi-worker; 60 s TTL.
   - Gzip level 5 stays; no double compression.

## Rules

- One agent per file set; main agent is the only git actor.
- Commit only after the gate above; no direct pushes to `develop`/`main`.
- If a free model quota is exhausted, record it and continue with the next free model; do not fall back to paid models.

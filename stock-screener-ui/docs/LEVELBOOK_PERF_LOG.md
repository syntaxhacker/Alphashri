# LevelBook / 52W batch performance log

Environment: Codespace, Python 3.12 venv, Upstox Analytics Token, `--no-db
--no-redis`, 400-calendar-day daily bars, levels computed in the same fetch.
Each run reports `ok`, `skip`, `fail` and `levels_ok`; a skip is a symbol with
no usable data (not an error).

| Date | Symbols | Workers | Delay | Wall (script) | Rate | Levels | Failures | Notes |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| 2026-12-02 | 50 | 4 | 0.35s | 20.5s | 2.4/s | 50 | 0 | First projection baseline |
| 2026-12-02 | 150 | 6 | 0.15s | 28.5s | 5.3/s | 150 | 0 | 2x throttle |
| 2026-12-02 | 150 | 8 | 0.10s | 18.9s | 8.0/s | 150 | 0 | |
| 2026-12-02 | 150 | 8 | 0.13s | 23.2s | 6.5/s | 150 | 0 | |
| 2026-12-02 | 300 | 8 | 0.10s | 31.9s | 9.4/s | 300 | 0 | |
| 2026-12-02 | 500 | 12 | 0.08s | 43.0s | 11.7/s | 499 | 0 | 1 no-data skip |
| 2026-12-02 | 500 | 16 | 0.05s | 29.9s | 16.8/s | 499 | 0 | 1 no-data skip |
| 2026-12-02 | 500 | 24 | 0.03s | 23.6s | 21.4/s | 499 | 0 | 1 no-data skip |
| 2026-12-02 | 500 | 32 | 0.02s | 24.8s | 20.3/s | 499 | 0 | Thread contention; slower than 24 |
| 2026-12-02 | 1,000 | 24 | 0.03s | 43.8s | 23.1/s | 999 | 0 | 1 no-data skip |
| 2026-12-02 | **2,000** | **24** | **0.03s** | **80.1s** | **25.3/s** | **1,999** | **0** | **Best sustained; 1 no-data skip** |
| 2026-12-02 | **500 (GitHub runner)** | **24** | **0.03s** | **19.5s** | **25.6/s** | **499** | **0** | **Real CI dry run; 1 no-data skip** |

**Selected daily-workflow setting: 24 workers, 0.03s delay.** Validated on the
GitHub-hosted runner: 500 symbols at 25.6/s, 0 failures, 19.5s (dry run
`46917749667`).

- Full published universe (2,776 symbols): ~**110s** at 25.3/s before startup.
- Full NSE instrument list (9,941 symbols): ~**6.6 min** at 25.3/s; not run
  locally to avoid overlapping the scheduled production job.
- The 32-worker run was slower than 24; 24 is the measured sweet spot.
- No HTTP 429/401 failures were observed in the 2,000-symbol run.

## Compute / API microbenchmarks

| Path | Measurement |
|---|---|
| `levels_from_frame` (271 bars, RELIANCE) | 11.5ms median, 12.1ms p95 |
| Stored snapshot read (`stock_level_book`) | 0.8ms |
| HTTP snapshot endpoint (`TestClient`) | 7.5ms |
| Pattern matrix read (real 1,683-hit DB) | 1.3–2.5ms |
| Pattern matrix payload | max ~1KB (compact summary, full geometry in chart-patterns) |
| 200-book SQLite import + round-trip | 25/25 random symbols identical |

## Compute-only GitHub runner dry run

Run `46886939076`, `limit=5`, `dry_run=true`:

- `LevelBook preflight passed`
- 5/5 symbols, 0 level failures, 1.7s
- 5 LevelBooks validated
- packaged 52W + `levels-2026-12-02.jsonl.gz` + manifests
- no upload (dry run)

The dry run caught a missing **FastAPI** dependency in `upstox_auth.py`; the
workflow now installs `fastapi` with the rest of the runner deps.

## `market_feed` adapter overhead

The daily batch now reads through `market_feed` with `daily_only=True`. A
synthetic 365-bar daily frame measured **0.08 ms/call** through the gateway
(one provider request, no tape splice); the full 2,797-symbol universe adds
roughly **0.22 s of aggregate CPU**, below run-to-run noise. The batch still
makes exactly one historical daily request per symbol.

## Live `market_feed` batch run (2026-12-02)

- 500 symbols requested, **499 ok / 1 no-data skip / 0 failures**.
- 499 LevelBooks written, **0 level-compute failures**.
- 38.0s on this box (13.1/s). A raw-frame control on the same box took
  26.6s; both paths make one historical request per symbol, and wall time is
  API latency/rate-limit bound. Adapter overhead measured at 0.08ms/symbol.
- Parity against the raw-frame control: **499/499 52W ranges identical,
  499/499 LevelBooks identical**.
- Evidence: `docs/evidence/market-feed-batch-parity-2026-12-02.json`.

## Full synced-universe LevelBook run (2026-12-02)

- **2,793 / 2,793** symbols, **0 failures**, **0 level-compute failures**.
- **116.2s**, **24.2 symbols/s** with 24 workers / 0.03s delay.
- All books share `as_of=2026-12-02`; display prices trimmed to paise.
- Imported into `stock_level_book` and published as
  `levels-2026-12-02.jsonl.gz` + manifest.

## Reproduce

```bash
cd stock-screener-ui
export UPSTOX_ANALYTICS_TOKEN=...
.venv/bin/python scripts/compute_52w_ranges_upstox.py \
  --source json --limit 2000 --workers 24 --delay 0.03 \
  --output-json /workspaces/react/.agent-artifacts/levelbook-perf/52w.json.gz \
  --levels-output /workspaces/react/.agent-artifacts/levelbook-perf/levels.jsonl.gz \
  --no-db --no-redis \
  --summary-json /workspaces/react/.agent-artifacts/levelbook-perf/summary.json
```

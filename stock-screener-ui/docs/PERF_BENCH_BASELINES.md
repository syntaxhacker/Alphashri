# Perf bench baselines — 2026-12-22

Fresh baselines for two previously unbenchmarked hot paths. Measured with the
task venv on the `perf/data-caching` worktree; `time.process_time` (CPU only),
warmups then min-of-N. Numbers are a reference point on one host, not a gate:
compare min/median before and after a change, never a single run.

Machine-readable outputs: [`perf/jsonl-read-cache-baseline.json`](../perf/jsonl-read-cache-baseline.json),
[`perf/smc-engines-baseline.json`](../perf/smc-engines-baseline.json),
[`perf/scan-history-cache-baseline.json`](../perf/scan-history-cache-baseline.json),
[`perf/replay-datasources-baseline.json`](../perf/replay-datasources-baseline.json).
No budget in `perf/budgets.json` was changed.

## Run everything

```bash
PYTHONPATH=. <venv>/bin/python scripts/perf/run_backend_benches.py
```

Runs the four catalogued benches plus `bench_cache_stats.py` and
`bench_value_scan.py counts`, writing artifacts under
`/workspaces/test-rag/.agent-artifacts/<task>/perf/` in Codespaces (else a temp
dir), printing `bench | case | min ms`, and exiting non-zero on a crash or a
deterministic-signature change vs the recorded baselines. `--only NAME...`
limits the run; `--reps N` shortens the timing loops (signatures stay stable).

## 1. JSONL read cache — `api/reports_api/report_io.py`

Command (from `stock-screener-ui`):

```bash
PYTHONPATH=. <venv>/bin/python scripts/perf/bench_jsonl_read_cache.py \
    --out perf/jsonl-read-cache-baseline.json
```

Synthetic 20,000-row / 3.5 MB JSONL in a temp dir (never `db/alphashri.db`),
2 warmups + 7 reps:

| case | min ms | median ms | notes |
|---|---:|---:|---|
| `cold` (cache cleared each rep) | 72.4 | 88.2 | full streaming parse |
| `warm` (unchanged file) | 1.9 | 2.7 | stamp-validated hit + per-call dict copy (~30x faster than cold) |
| `warm_predicate` | 3.6 | 4.4 | hit + predicate, 10,000 of 20,000 rows kept |
| `append` (one line appended per rep) | 74.9 | 83.3 | stamp miss → full re-parse |
| `tail_1x` (3.5 MB file) | 36.0 | 43.6 | `read_jsonl_tail(max_bytes=1_500_000)` |
| `tail_4x` (14.1 MB file) | 34.5 | 45.6 | flat vs 1x |
| `tail_16x` (57.1 MB file) | 32.0 | 36.7 | flat vs 1x — tail cost is window-bound, not O(file) |

## 2. SMC replay engines — `trading/smc_ifvg.py`, `trading/smc_chop.py`

Command (from `stock-screener-ui`):

```bash
PYTHONPATH=. <venv>/bin/python scripts/perf/bench_smc_engines.py \
    --out perf/smc-engines-baseline.json
```

Fixed seeded fixture: one 375-bar IST session with 1,500 ticks (4/bar), no disk
or network. 3 warmups + 7 reps; the signature column is the deterministic
trade count / rounded PnL that must not move when only timing is optimized.

| engine | min ms | median ms | signature |
|---|---:|---:|---|
| `SMCIFVGEngine.run` | 2.08 | 2.64 | 3 trades, +52.28 |
| `SMCChopEngine.run` | 1.42 | 1.72 | 1 trade, +89.22 |

## 3. Scan-history disk cache — `api/sector_history.py`

Command (from `stock-screener-ui`):

```bash
PYTHONPATH=. <venv>/bin/python scripts/perf/bench_scan_history_cache.py \
    --out perf/scan-history-cache-baseline.json
```

Synthetic seeded daily closes for the 11 India sector descriptors (780 business
days ending 2026-11-28), payload built by the real `_build_history_payload`
(23,339 B; 36 months, 10-universe, 11 series, 340 rank pairs); the cache helpers
run against a temp dir, never the repo cache or `db/alphashri.db`.
2 warmups + 7 reps:

| case | min ms | median ms |
|---|---:|---:|
| `build_payload` (analytics behind a miss) | 101.0 | 113.0 |
| `model_dump` | 0.092 | 0.093 |
| `cache_write` (JSON + `.meta`) | 1.859 | 1.871 |
| `cache_read_hit` (TTL-valid) | 0.535 | 0.814 |
| `cache_read_stale` (TTL-ignored) | 0.643 | 0.650 |
| `model_validate` (hit re-validation) | 0.239 | 0.243 |
| `model_copy` (`cached=True`) | 0.005 | 0.006 |

**Finding:** no slow path in the cache itself. A full hit (read + validate +
copy ≈ 1.1 ms) is ~100x cheaper than rebuilding the analytics payload
(~101 ms); the miss cost is pandas work, not disk I/O.

## 4. Replay data sources — `trading/replay/datasources.py`

Command (from `stock-screener-ui`):

```bash
PYTHONPATH=. <venv>/bin/python scripts/perf/bench_replay_datasources.py \
    --out perf/replay-datasources-baseline.json
```

`fetch_candles` is injected with a synthetic frame (no upstream, no DB);
2 warmups + 9 reps:

| case | min ms | median ms | signature |
|---|---:|---:|---|
| `nse_1m_cold` (cache cleared each rep) | 1.440 | 2.225 | 375 bars, Σclose 3,767,050.0 |
| `nse_1m_warm` (`(SYMBOL, date)` memo hit) | 0.002 | 0.002 | same bars |
| `daily_bars` (daily memo cleared each rep, 660 rows) | 2.070 | 3.748 | 660 bars, Σclose 6,630,127.5 |

**Finding:** the 1m memo turns a repeat load into ~0.002 ms (≈1,000x faster).
A concurrent lane added a daily-bars memo to `datasources.py`; this bench clears
it before every rep so the `daily_bars` case still measures the 660-row frame
conversion (~2-4 ms), not a cache hit. At this scale compare medians, not mins.

## Coverage inventory

Already benched: agri, API reads (52W), backtest chart/sim, cache stats,
dashboard sparks, indicators, instrument index, levels, options walls,
screener 52W (+meta), sector themes, S/R, tape reads, value scan, chart
perf/matrix, DB query bench.

Covered by these changes: JSONL read cache (`report_io`), SMC trend/chop
engines, scan-history disk cache (`api/sector_history.py`), replay data
sources (`trading/replay/datasources.py`).

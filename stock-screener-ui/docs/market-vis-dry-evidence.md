# Market Vis DRY evidence

Recorded 2026-12-24 for draft PR #873. This is an evidence/status record, not a merge waiver.

## Revisions and scope

- Before / PR merge-base: `6331b598d59bf688ec55e0972e0c2e65fad9e46c`.
- After: measured after source is code commit `89a742344b33fa85d8f25fba40cfb914ded7b558`; later commits are evidence/docs/performance-harness only.
- Later `origin/develop` tips were excluded because they contain unrelated changes.
- The code diff is 38 files, 962 insertions and 745 deletions. This document is evidence-only.

## Correctness verification already green

- 47 affected test files: **1,275/1,275 passed** with `--maxWorkers=1`.
- 8 unconditional guard files: **54/54 passed**.
- Seven canonical ECharts option before/after hashes matched exactly.
- Restored scatter suite: **11/11 passed**; reverted Host suite: **19/19 passed**.
- `bun run typecheck`: passed.
- `bun run build`: passed; 293 chunks clean. The existing warning-only bundle budget remains 5,817.91 kB versus 4,800 kB.
- `bun run lint`: 0 errors; 6 warnings in untouched unrelated files.
- Final direct diff review found no code blocker and no `EChartsHost` diff.

## Duplication measurement

The final comparison uses explicit affected-file lists and identical settings on each side. Every file in the identical-path control was proven scanned in both revisions; console and JSON totals agree. Default-mode skips are not interpreted as clone elimination. A slow full-repository extended scan was interrupted and its partial output is excluded.

### Identical 24-path control (extended limits)

Added helper/test files are excluded from both sides, so the path set is identical.

| Revision | Lines | Tokens | Clones | Duplicated lines | Duplicated tokens | Line % | Token % |
|---|---:|---:|---:|---:|---:|---:|---:|
| Before | 27,238 | 264,338 | 67 | 1,797 | 18,520 | 6.60 | 7.01 |
| After | 26,796 | 259,512 | 47 | 1,478 | 15,283 | 5.52 | 5.89 |
| Delta | -442 | -4,826 | **-20** | **-319** | **-3,237** | **-1.08** | **-1.12** |

Verification: **4/4 checks passed**. All 24 paths were scanned on both sides with no missing or extra sources.

### All affected existing files (extended limits)

| Revision | Existing affected files | Scanned | Clones | Duplicated lines | Duplicated tokens | Line % | Token % |
|---|---:|---:|---:|---:|---:|---:|---:|
| Before | 24 | 24 | 67 | 1,797 | 18,520 | 6.60 | 7.01 |
| After | 36 | 36 | 48 | 1,486 | 15,371 | 5.42 | 5.77 |

Verification: **10/10 checks passed**. The after set contains 12 added helper/test files, so the identical-path control above is the primary like-for-like comparison.

## Market Vis option microbenchmark

Pinned fixtures: Trend 305 rows, RSI 300, Swing 305, Proximity 305, Range52 45. One discarded warm-up, then five fresh-clone A/B pairs per builder. A is the first post-warm-up raw-rows-to-option build; B is a forced identical-value rebuild. Cloning and assertions are untimed. Percentiles are nearest-rank on five samples (p50 rank 3, p95 rank 5).

Values below are **before → after milliseconds**, shown as `p50 / p95`.

| Builder | A: raw rows → option | B: forced identical-value rebuild |
|---|---:|---:|
| Trend | 0.988 / 3.797 → 1.250 / 3.082 | 0.739 / 1.306 → 1.208 / 1.606 |
| RSI × ADX | 1.752 / 3.420 → 1.847 / 3.064 | 1.511 / 1.954 → 1.789 / 2.016 |
| Swing | 1.329 / 3.430 → 1.217 / 7.309 | 1.437 / 2.269 → 1.344 / 3.336 |
| Proximity52 | 2.756 / 5.508 → 0.860 / 1.934 | 0.993 / 2.179 → 0.600 / 0.990 |
| Range52 | 4.130 / 29.277 → 1.767 / 6.421 | 3.946 / 5.005 → 1.656 / 2.188 |

Verification: **47/47 checks passed**. The final run used Vite `--configLoader runner`; the shared dependency link/root and `.vite-temp` mtime were unchanged. An earlier superseded harness attempt wrote a Vite temporary cache through the symlink and failed verification; it is preserved separately and excluded from these results.

The measurements are mixed at these small scales. They do not support a claim of universal speedup or regression. Module-cold import, signature-cache hits, ECharts `setOption`, browser routes, frames and heap are outside this microbenchmark's scope.

## Chart performance — clean pass

The specific `/api/levels/*` 404 mock repair in `scripts/perf/chart_perf.mjs` and `scripts/perf/chart_tf_matrix.mjs` fixed the undefined LevelBook crash. Functional matrix **PASS** with `failures: []`: 11 timeframes at 1600x1000 and gating keys `1D`, `5m`, `short_bars`. `perf:chart` **PASS**: 11 checks/0 blockers, `contended:false`, `load1:0.89`, 3 runs, Chromium 145.0.7632.6.

| Measurement | Result | Target |
|---|---:|---:|
| Initial route chart median | 676 ms | <2000 ms |
| Timeframe switch median | 181 ms | <1000 ms |
| Pan/zoom frame p95 | 16.7 ms | <33 ms |
| Long task max | 0 ms | <=200 ms |
| Heap growth | 0.23 MB | <20 MB |
| Canvas growth | 0 | <=0 |
| Listener growth | -2 | <=0 |
| Toggle all on/off median | 29.3 ms | <300 ms |
| Indicator payload raw 1m | 57,871 bytes | <150,000 |
| Indicator payload gzip 1m | 15,845 bytes | <30,000 |
| Backend indicator+zones p95 max TF | 28.88 ms | <100 ms |

Artifacts:
- `/workspaces/test-rag/.agent-artifacts/market-vis-dry/chart-perf/matrix-fixed-1/chart-tf-matrix.json`
- `/workspaces/test-rag/.agent-artifacts/market-vis-dry/chart-perf/chart-perf-results-fixed-1.json`
- `/workspaces/test-rag/.agent-artifacts/market-vis-dry/chart-perf/chart-perf-fixed-1.log`

## Remaining visual gate — NOT complete

Required 1600x1000 night-theme before/after captures, read-back of every PNG, manifest/audit, and independent **A+** remain incomplete. Source-dev 4176/4177 smoke passed with one painted canvas and zero errors, while production 4174/4175 has an identical pre-existing `Fe-is-not-a-function` ECharts circular-chunk failure in base and after.

**PR #873 must remain draft/not ready until visual gates and any resulting re-verification complete.**

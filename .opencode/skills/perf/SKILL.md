---
name: Perf Lane
description: Use when optimizing performance (API latency, render cost, DB queries, memory, bundle size, storage) or verifying a performance claim. Enforces measure-first, parity-proof, probe-test methodology.
---

# Perf Lane

Methodology distilled from parallel perf lanes. The bar: **a change ships only as a
structural win or a measured gain** - anything else is reported as NOT-REPRODUCED
with evidence.

## Ground rules

1. **Reproduce before fixing.** No speculative refactors. If you cannot reproduce
   the problem, say NOT-REPRODUCED with the measurements that show it is fine.
2. **Never fabricate.** If data, tooling or a live service is missing, report the
   limitation instead of inventing numbers.
3. **Parity first.** Unless the change *is* a behavior fix, the output must be
   provably identical: golden JSON, sha256 of trade lists, byte-identical body,
   gunzip(body) == identity body.
4. **Stop at the network boundary.** When the remaining time is upstream/network
   bound, report where the time goes and stop.

## 1. Measure the real thing

- Baseline on the same box; when it is loaded, run **interleaved A/B** and take
  **medians of >= 3 reps**; prefer `process_time`/CPU time over noisy wall time;
  state the loadavg with the numbers.
- Measure the **user-facing metric** (endpoint ms, DOM writes, RSS, bundle KiB),
  not only a proxy (import CPU improved while cold start was neutral - report both).
- Profile before optimizing: `cProfile`, `tracemalloc`, `EXPLAIN QUERY PLAN`,
  vitest render probes, `--durations`, build stats. List the top offenders.

## 2. Probe tests (the signature move)

Pin the invariant in a test that **fails on the old code and passes after**:

- Count what matters: renders, DOM mutation records, SQL statements, option
  builds, layout reads, entries in a registry, bytes on disk.
- Assert **counts and invariants, not wall-clock** - timing assertions are flaky.
- Cover three cases: equal re-send (must be 0 work), one changed item (must be
  minimal work), and a structural change (must still be correct).
- Use realistic cardinalities (50 cards, 100 rows, 40 strikes, 300k DB rows).

## 3. Fix patterns that recurred

- **Content-aware equality** for re-parsed DTOs: structural compare, `Object.is`
  for NaN leaves, reuse the previous object only when content is equal. Check
  consumers do not read by identity before skipping notifications.
- **No-op notification dedupe** at store setters (`setProgress`-style).
- **Bounded caches**: TTL + LRU cap + expired-entry sweep on insert. Never an
  unbounded registry: prune terminal entries past a window; cap per-key maps.
- **Lifecycle cleanup**: in Solid, effects must call `onCleanup(fn)` - returning a
  cleanup function does nothing. Balance listener/observer/timer counts at
  unmount in a probe.
- **Tail updates**: for a chart series, `series.update(last)` when all prior bars
  are identical and the last time is unchanged/newer; full `setData` otherwise.
- **Coalesce** stream flushes (time-windowed patch), **singleflight** identical
  in-flight requests, and **lazy-load** non-default surfaces behind existing
  `Show`/`Suspense`.
- **One read per column**, positional numpy scans over boolean-indexed pandas
  when dtypes allow, with exact fallbacks for edge dtypes.
- **Precompute once per request**; reuse one encode between body and ETag.
- In SQLite/DB work: `EXPLAIN QUERY PLAN` every hot query; add an index only for
  a measured win; check `PRAGMA integrity_check`/`foreign_key_check` before and
  after; prove the migration is guarded and reversible.

## 4. Parity proofs

- Golden before/after: dump the payload/trades (frozen clock, fixed inputs) and
  diff byte-for-byte; keep the golden in the test as `compare` mode.
- For randomized domains use **property tests against an independent reference**
  (numpy/naive implementation), plus degenerate cases (empty, one, all equal,
  NaN, negative).
- For DB/index changes: explain-plan assertions (SEARCH not SCAN), restore
  proofs, and count parity on a seeded DB.

## 5. Honesty rules

- Do not add a cache without an invalidation story; do not mark a slow test as
  `unit`; do not weaken an assertion to make a suite green.
- If a fix changes behavior (even an improvement), say so and pin it with a
  test - parity claims must be true.
- Pre-existing debt is listed, not silently adopted; prove it pre-exists by
  running the same check on the base branch.

## 6. Lane workflow

- One task per sparse worktree: `git reset --hard perf/next-wave`, do the work,
  `git commit` on your lane branch, **never push** - the integrator cherry-picks.
- Run only targeted tests; clean scratch DBs, `__pycache__`, build output.
- Report in <= 10 lines: finding, fix, before/after numbers, tests+totals,
  lint/tsc or pytest totals, risk, commit sha.

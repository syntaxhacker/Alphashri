# VERDICT: usable with caveats

Adversarial re-audit of the **current** parquet files (`bars_1h.parquet` = 2,839 rows, `bars_4h.parquet` = 663 rows, both 42 cols) against the **current** `scripts/market/prepare_nasdaq_bar_data.py` and the unchanged 172,005-bar 1m source. The integrity defects in the earlier release are gone: every derived field recomputes to **0.0** discrepancy and `has_next` / `next_*` masking is fully self-consistent (0 dangling references). The headline "~1.25x first-5-minutes" claim still holds only as a **per-hour equal-weighted** statistic (~1.22–1.26x); the raw **2.05x** minute-0 spike remains a **21:14–22:00 UTC maintenance-gap artifact** and must be qualified. No directional edge is demonstrated.

## Integrity checks

| Check | Result | Detail |
|---|---|---|
| Manifest vs actual | PASS | 172,005 1m bars, 155 sessions, **2,839** 1h, **663** 4h — all match |
| Duplicate / overlapping timestamps | PASS | 0 duplicates in 1m / 1h / 4h; all indices monotonic UTC |
| Full OHLC + derived-field recompute | PASS | max abs diff **0.0** for `o/h/l/c/n1m/high_min/low_min/first5_range_bp/first5_range_share/range_bp` on **all** 2,839 + 663 bars (exceeds ≥200 requirement) |
| Prep reproducibility | PASS | current `build_bars` reproduces both frames exactly: (2,839, 42) and (663, 42), identical indices/columns, **0 cell mismatches** |
| `has_next` correctness | PASS | recomputed from (contiguous next timestamp **and** same session): **0** mismatches vs stored; 1h: 1=**2,493**, 0=**346**; 4h: 1=**396**, 0=**267** |
| `next_*` null mask | PASS | all **13** fields (`next_o/c/h/l/range_bp/gap_bp/ret_bp/absret_bp/dir_bp`, `followthrough_bp`, `next_high_break/low_break/inside`) null exactly where `has_next==0` (346/346, 267/267); **0** `has_next==1` rows with any null |
| `next_*` values | PASS | 2,493/2,493 (1h) and 396/396 (4h) equal the actual next panel row for o/c/h/l/range_bp; `next_gap_bp`, `next_ret_bp`, `followthrough_bp` formulas 100% |
| Dangling references | **PASS (fixed)** | 0 `has_next==1` rows with an absent next row; 0 same-bar cases; 0 cross-session cases. Previous release had 155/2,529 (6.13%) and 138/368 (37.5%) dangling |
| `gap_bp` null only on first bars | PASS | null-set exactly equals `first_in_session` (155 / 155); formula max abs diff 0.0; `prev_c` null on 1 row only |
| 1m gaps | WARN | 300 gaps >1 min, 236 >60 min, max **4,787 min (3.32 d)**; **130/155** sessions have internal gaps; bucket counts 59 (1–10m), 87 (10–70m), 92 (70–120m), 31 (2–7h), 3 (7h–1.4d), 28 (>1.4d) |
| Intraday / bar coverage | WARN | minute-of-day present only 00:00–21:14 and 22:00–23:59 UTC. **1h** opens: 00=121, 01=122, 02=117, 03=117 (recovered), 20=**5**, 21=**absent**, 22=114, 23=117. **4h** opens only 00/04/08/12/16; **20:00 slot absent** |
| `n1m` | WARN | 1h min 41, median 60, 50/2,839 (1.8%) <60; 4h min 172, median 240, 117/663 (17.6%) <240. Resample grid has 2,962 1h / 828 4h slots; 123 / 165 fall below the 60% threshold |
| Partial bars | WARN | 2/2,839 1h bars start at minute 8 or 11; 25/663 4h bars start at offset 8 or 60 → their "first5" is not literally minutes 0–4 |
| Calendar | PASS | 142 weekdays → 140 weekday + 15 Sunday sessions; absent 2026-04-03 (Good Friday) and 2026-09-15 (window cut at 03:59 UTC) |

## Findings

1. **Provenance is honest.** Re-running the current prep reproduces both frames exactly. No hand-patched or invented values.
2. **The dangling-reference bug is resolved.** `has_next` matches an independent recomputation with 0 mismatches; every `next_*` and `followthrough_bp` is null iff `has_next==0` and equals the real next row otherwise. Downstream joins on `next_*` are now safe **provided `has_next==1` is respected**.
3. **Coverage materially improved.** 1h 2,529→**2,839** (+310); 4h 368→**663** (+295); 4h sessions 138→**155**; UTC hours 00–03 recovered; the 16:00 US-afternoon 4h bar is back. Hour 21 remains absent, hour 20 has only 5 1h bars, and the 4h 20:00 slot is still missing (Dukascopy feed gap).
4. **The raw minute-0 spike is still inflated by the maintenance gap — keep this prominent.** Raw mean |1m return| at minute 0 is **2.0476x** the 20–49 min baseline on the current 1h universe (**2.0496x** on all 1m bars). Restricting to true contiguous 1-minute returns cuts it to **1.4213x** (**1.4010x** excluding hour 22). Of 114 hour-22 minute-0 bars, 0 have a contiguous prior minute. Do not headline the 2x number.
5. **The ~1.25x first-5-minutes claim survives in paired form.** Pooled raw **1.2624x** (current universe; 1.2728x all bars), pooled contiguous-only **1.1328x**, per-hour paired contiguous **1.2598x** (median 1.1466, 60.3% of **2,834** hours >1; paired t=10.28 p=2.4e-24; ratio-vs-1 t=20.80 p=1.6e-89; 1%-clipped 1.2515, 5%-clipped 1.2333). Excluding hour 22 → **1.2203x**. Quote **1.22–1.26x**, not one universal figure.
6. **Not a one-month artifact.** Monthly paired means: 1.201 (Mar), 1.253 (Apr), 1.252 (May), 1.231 (Jun), 1.284 (Jul), 1.329 (Aug), 1.291 (Sep).
7. **Range-share corroborates on the current bars.** Mean `first5_range_share` = **0.3570** vs random-walk null √(5/60)=**0.2887** (1.2367x; 61.15% of 2,839 bars above null; t=21.44, p=1.3e-94). `first15_range_share` 0.5549 vs 0.50 (1.110x). The null is approximate for 1m high/low CFD bars.
8. **Instrument / regime caveats unchanged.** Dukascopy `usatechidxusd` cash-index CFD, not CME NQ futures; `vol` is not exchange volume (no roll/basis/expiry). Close rose **+17.57%** (24,750.94 → 29,100.17) over the 6.5-month window: one bull-ish regime, no out-of-sample or bear validation. The 4h panel is still only 663 bars (4.28/session) with 17.6% partial.
9. **Volatility burst ≠ directional edge.** On the 2,493 valid 1h rows: mean body +0.30 bp, 51.5% positive bars, corr(first5_range_share, |body_bp|) = **−0.341**, corr with next |return| = **−0.122**. Early-range-heavy bars have slightly *smaller* absolute bodies; no strategy, cost or P&L test was run.
10. **Independent cross-check (cheap, succeeded).** yfinance `NQ=F` 1m in four 7-day chunks 2026-10-26→2026-11-23 (27,269 rows; 27,205 contiguous): minute-0 **1.5956x**, first5 pooled **1.2032x**, **paired per-hour 1.3237x** (n=436, median 1.2174). Different instrument and window corroborate the ~1.2–1.3x magnitude.

## Must state in report

- The "~1.25x" is a **per-hour paired** result (1.2598x; 1%-clipped 1.2515; robust range **1.22–1.26x**); pooled per-minute is only **1.1328x**. Never present one number as universal.
- The raw **2.05x minute-0** figure is **mostly a 21:14–22:00 UTC maintenance-gap artifact**; contiguous-only is **1.42x**. Keep this qualification next to any top-of-hour claim.
- `first5_range_share` **0.357 vs 0.289** null assumes Brownian scaling; it is approximate with 1m high/low CFD data, and 2 1h / 25 4h bars mislabel "first 5" because their first minutes are missing.
- Data are **Dukascopy cash-index CFD** bars, not CME NQ futures; `vol` is not true volume; no roll/basis/expiry.
- Timestamps are **UTC**, session boundary is a **fixed 04:00 UTC** (DST-misaligned for 2026-03-02→03-06); there is a **daily ~21:14–22:00 UTC feed break**, hour 21 is absent, hour 20 has only 5 1h bars, and the 4h 20:00 slot is missing.
- 300 intra-series gaps >1 min, 236 >60 min, **130/155 sessions gapped**, max gap 3.32 days; 2 weekdays absent (Good Friday, window cut).
- The 4h sample is **663 bars (4.28/session)**, 17.6% partial; first5/first15 there are minutes of a 4-hour block, not of an hour.
- Survivorship/regime: single **+17.6% bull-ish 6.5-month window**, no out-of-sample or bear-regime evidence.
- A volatility burst is **not a directional edge**: no strategy/P&L test, and early-range-heavy bars have slightly *smaller* absolute bodies (r = −0.34 on valid rows).
- Downstream consumers **must filter on `has_next==1`** before using any `next_*` / `followthrough_bp` field (2,493 valid 1h rows, 396 valid 4h rows; the other 346 / 267 are null by design). The earlier dangling-reference defect is fixed and no longer a caveat.

## Exact commands run

All run with workdir `/home/mysyntax/Documents/Alphashri/stock-screener-ui`; scratch scripts created only under `/tmp/opencode/`:

```
.venv/bin/python /tmp/opencode/v2_stageA.py
.venv/bin/python /tmp/opencode/v2_stageB.py
.venv/bin/python /tmp/opencode/v2_stageC.py
.venv/bin/python /tmp/opencode/v2_stageD.py
.venv/bin/python /tmp/opencode/v2_stageE.py
.venv/bin/python /tmp/opencode/v2_stageF.py
```

`v2_stageC.py` emitted a harmless timezone-to-`Period` warning and its `corr(first5_share, next_absret)` was NaN because `next_absret_bp` is masked where `has_next==0`; `v2_stageD.py` recomputed that correlation on the valid subset (−0.122) and ran the yfinance cross-check. No prior-release script output was reused. No repo file was modified other than this `validation.md`. No git, builds or servers were touched.

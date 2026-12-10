# Independent audit — Yahoo NQ=F OOS check (`oos_yf`)

**Audited:** 2026-11-29. **Scope:** `scripts/research/vwap_mss_fvg/oos_yf.py`, `tests/test_vwap_mss_fvg_oos_yf.py`, `reports/VWAP_MSS_FVG/{oos_yf.json,oos_yf.html,oos_yf_trades.csv}`, inputs `v2.json`, `strategy.py`, `v2.py`, `experiments/data/duka_cache/usatechidxusd_1m.parquet`. **Method:** numbers below were recomputed from the CSV/parquet with independent Python, not copied from the JSON; source/tests were read, not run to generate artifacts. Targeted test run: `CI_MODE=1 .venv/bin/python -m pytest tests/test_vwap_mss_fvg_oos_yf.py -q` → **11 passed, 3 warnings in 0.51s**.

**Headline claim checked:** 18 new Yahoo NQ=F 1m sessions (2026-11-06→11-27), no overlap; unfiltered n=9 WR 44.44% mean −0.1909 R; filtered n=2 WR 100% mean +0.9652 R; frozen spread 1.1223 pts; verdict INSUFFICIENT DATA (n=2 < 30). **All headline numbers are arithmetically correct. The inferential presentation is not.**

---

## Per-check results

| # | Check | Result |
|---|---|---|
| 1 | Data provenance | **PASS** (with provenance-archive caveat) |
| 2 | Contract / cost | **PASS** |
| 3 | Frozen filter | **PASS** |
| 4 | Statistics | **FAIL** — narrow bootstrap CI on n=2 presented without warning (material reporting defect); Wilson/verdict sub-checks pass |
| 5 | Sensitivity | **PASS** (arithmetic), with disclosure caveat |

---

## Check 1 — Data provenance: PASS

- **Chunks.** `chunk_windows()` (`oos_yf.py:97-109`) emits 6 windows of ≤7 calendar days, 2026-10-23 → 2026-11-28 exclusive. Manifest `oos_yf.json:22-73`: rows 6841 + 6849 + 5462 + 210 = **19,362**, exactly the claimed `"bars"` (`oos_yf.json:95`). `fetch_all_chunks` dedupes with `~index.duplicated(keep='first')` (`oos_yf.py:194-196`); since the chunk sum equals the final bar count, **no duplicate timestamps were removed**.
- **Failed chunks recorded, not hidden.** Chunks `2026-10-23→10-30` and `2026-10-30→11-06` have `status: "empty"`, `rows: 0`, and full upstream notes ("1m data not available … requested range must be within the last 30 days") at `oos_yf.json:23-40`; the same notes are rendered in `oos_yf.html:35-36`. `error_chunks: 0, empty_chunks: 2` (`oos_yf.json:98-100`). `fetch_all_chunks` distinguishes `error` (exception) from `empty` (`oos_yf.py:173-184`), and `test_fetch_uses_injected_downloader_and_tolerates_bad_chunks` / `test_empty_chunk_records_upstream_reason` (`tests/…:172-206`) pin both paths.
- **Dates / no overlap.** Parquet last bar `2026-09-15 03:59Z` (ET 2026-09-14); `oos_yf.json:121-125`. All 18 new sessions (`oos_yf.json:74-93`) start 2026-11-06. `assert_no_overlap` (`oos_yf.py:236-251`) checks ET-date intersection, `max(new) > 2026-09-15` and `min(new) > parquet_end`; independently recomputed: intersection empty, min 2026-11-06 > 2026-09-15. No fabricated sessions found.
- **Caveats (not defects):** (a) raw Yahoo bars are **not archived** — provenance rests on the script + manifest + injected-downloader tests, so the fetched OHLC cannot be independently re-derived from committed artifacts; (b) three of the 18 "sessions" are Sundays (11-08, 11-15, 11-22) — legitimate Sunday-evening Globex bars for NQ futures, but they contain no 09:30–16:00 ET RTH bars, so `S.build_days` (`strategy.py:266-287`) excludes them; the 9 trades fall on 8 ET dates. Neither changes any claim.

## Check 2 — Contract / cost: PASS

- `frame_from_yahoo` (`oos_yf.py:126-157`) maps `Open/High/Low/Close/Volume → o/h/l/c/vol`, sets `ticks=1`, `spread_pts=const`, drops non-finite / non-positive OHLC, converts index with `utc=True`, sorts, and returns exactly `BAR_COLUMNS` order. `test_frame_column_contract_from_yahoo_multiindex_and_flat` verifies MultiIndex and flat shapes, UTC index and NaN-row drop.
- **Spread median independently recomputed:** parquet has 178,157 bars, columns `o,h,l,c,vol,ticks,spread_pts`; 37,427 RTH bars with ET date < `2026-07-14` and 09:30 ≤ minute < 16:00; median `spread_pts` = **1.1223217391305957**, identical to `oos_yf.json:105`. `frozen_spread_from_train` uses `TRAIN_SPREAD_CUT = v2.CUT_DATE` (`oos_yf.py:58,215-233`), so train-only by construction; `test_frozen_spread_uses_train_rth_only` proves out-of-RTH and cut-date rows are excluded. Code never uses a literal for the value.
- **Disclosure present:** `oos_yf.html:15-18` states the frozen-median cost source (Dukascopy, date < 2026-07-14), that it is *not* a per-bar quoted spread, and explicitly that this is a different instrument feed (Yahoo NQ=F futures vs Dukascopy US Tech 100 CFD) with a different cost source and therefore **weaker evidence**, not a confirmation. Per-row `net = gross − spread` and `R = net / risk` verified against all 9 CSV rows (matches `S.r_multiple`).

## Check 3 — Frozen filter: PASS

- `load_frozen_thresholds()` (`oos_yf.py:258-263`) reads `v2.JSON_OUT["thresholds"]` and requires `frozen_before_holdout`. The `thresholds` block in `oos_yf.json:127-137` is identical to `v2.json:5-15` (`fvg_atr_min=0.6009911963204518`, `cost_risk_max=0.10009547066807306`). `test_frozen_thresholds_equal_v2_json_unchanged` asserts equality plus exact values.
- Same predicates, no re-derivation: `filter_trades → v2.passes_filter`, `enrich → v2.enrich_trades`, `classify → v2.verdict`, `summarize → v2.summarize`, `run_cell → study._htf_mss / _fvg_zones / S.collect` for the unchanged cell `sl5_htf15_strict_edge_vwapon`. `test_filter_predicate_is_v2_unchanged` pins the exact 7-case truth table. Grep of `oos_yf.py` finds **no threshold literals in code** (only comments/docstrings); constants are taken from `v2`/`S`.
- No outcome peek: thresholds loaded at `oos_yf.py:349`, cell run at 352, filter applied at 360. The unfiltered summary at 359 is computed before the filter but is not used to choose or alter any threshold or predicate.

## Check 4 — Statistics: FAIL (strict)

**Recomputed from `oos_yf_trades.csv` independently:**

| Quantity | Recomputed | Reported | Match |
|---|---|---|---|
| unfiltered n / wins / WR% | 9 / 4 / 44.444444 | 9 / 4 / 44.444444 | ✓ |
| unfiltered mean R / total R | −0.1909023897750433 / −1.7181215079753898 | same | ✓ |
| filtered n / wins / WR% | 2 / 2 / 100.0 | 2 / 2 / 100.0 | ✓ |
| filtered mean R / total R | 0.9652173014732254 / 1.9304346029464508 | same | ✓ |

Filtered rows are CSV lines 5 (2026-11-11, R=0.9489853754940639) and 7 (2026-11-13, R=0.9814492274523868).

- **Wilson:** standard formula with Z=1.959963984540054 (`v2.py:197-204`) independently reproduces Wilson(2,2)=[0.34238022750665303, 1.0], Wilson(4,9)=[0.18877852109766452, 0.733348706504507] and Wilson(1,1)=[0.20654931437723745, 1.0]. PASS.
- **Bootstrap code** (`v2.py:207-208` → `S.bootstrap_ci`, `strategy.py:402-410`): 5,000 seeded resamples, percentile 2.5/97.5, seed 20261129. Reproduced `oos_yf.json:163-166` exactly. **But the inference is degenerate:** with n=2 the bootstrap distribution has exactly three mass points {0.9489854, 0.9652173, 0.9814492} with probabilities ≈¼/½/¼, so the "95% CI" is simply the observed min and max of the two trades. It conveys **zero** information about population mean. `oos_yf.html:72` prints `[+0.9490, +0.9814]` unqualified under "boot 95% mean R"; **no warning anywhere in the HTML** says the interval is degenerate at n=2 (the only warnings concern cost source and instrument feed, lines 15-18). **This is a material reporting defect:** a tight decimal interval on two observations reads as precision and is misleading even though the final verdict says INSUFFICIENT DATA (`oos_yf.html:93`). FAIL.
- **Permutation:** exact enumeration of C(9,2)=36 pairs gives **3** pairs with mean ≥ observed (exact one-sided p = 3/36 = 0.08333). Seeded Monte Carlo (seed 20261129, 10,000 draws, `(1+counts)/(1+n_perm)`) reproduces **p = 0.07999200079992001** (799 counts) exactly — consistent with seeded draws. Note the filtered pair is *not* even the top-2 of the pool: the 2026-11-06 trade (R=0.9767394) outranks the 2026-11-11 filtered trade (R=0.9489854) but fails the short/VWAP filter; hence no pair can yield p below 3/36 here. Theoretical minimum for 2-of-9 is 1/36 ≈ 0.0278 exact (or 1/10001 ≈ 0.0001 with the MC +1 correction). At n=2 this p-value has no usable resolution and is nowhere near significant. `oos_yf.html:78` displays `+0.079992` without that caveat — secondary to the CI defect.
- **Verdict rule not relaxed:** `oos_yf.MIN_N = v2.MIN_HOLDOUT_N = 30`, `ALPHA = v2.ALPHA = 0.05`, `N_BOOT/N_PERM/SEED` all from `v2`/`S` (`oos_yf.py:62-66`). `v2.verdict` returns INSUFFICIENT DATA for n<30 regardless of CI/p (`v2.py:271-280`); `oos_yf.json:234-244` and `oos_yf.html:92-94` match `v2.json:82` verbatim; `test_verdict_rule_with_n_below_30` asserts n=0/5/29. PASS on this sub-check.

## Check 5 — Sensitivity: PASS (arithmetic), disclosure caveat

- Spread scale: 0.5× = 0.5611608695652979, 1× = 1.1223217391305957, 2× = 2.2446434782611915 — exact.
- 0.5×: both trades pass; mean (0.9744926877 + 0.9907246137)/2 = 0.9826086507366126, total 1.9652173014732253 — matches `oos_yf.json:182-198`.
- 1× reproduces the headline row.
- 2×: **only 1 trade remains because the 2026-11-11 trade's cost/risk exceeds the frozen ceiling** — 2.2446434782611915 / 22.0 = **0.102029249 > cost_risk_max 0.100095471**, so it is filtered out; the 2026-11-13 trade (risk 60.5) has cost/risk 0.037102 and survives, mean R = (60.5 − 2.244643478)/60.5 = 0.9628984549047738. `evaluate_spread` re-runs the cell (`oos_yf.py:312-332`), which is the correct way to handle spread-dependent zone floors and cost/risk. Caveat: calling n=2→1 a "robustness check" (`oos_yf.html:88-89`) overstates it; the HTML does not note that doubling cost removes one of only two trades.

---

## Findings

1. **MATERIAL (Check 4).** Degenerate bootstrap CI reported as a precise 95% interval with no caveat — `oos_yf.html:72`; generated from `oos_yf.json:163-166` via `v2.py:207-208`/`strategy.py:402-410`. On n=2 the interval is just the two observed R values. Required fix: state explicitly that for n<30 the bootstrap CI is degenerate and non-inferential (or suppress it), rather than printing `[+0.9490, +0.9814]`.
2. **Disclosure (Check 4).** Permutation p=0.079992 is a 3-of-36 exact result; the filtered pair is not the pool's top-2. HTML shows the number without resolution context. Add one line.
3. **Auditability (Check 1).** Raw Yahoo chunks are not archived; committed artifacts cannot reproduce the fetched OHLC. If this study is to be relied on, archive raw chunks or per-chunk checksums.
4. **Disclosure (Checks 1/5).** 3 of 18 "sessions" are Sunday-evening Globex bars with no RTH (no trades); at 2× spread only 1 trade survives. Neither is disclosed in the HTML.

**Bottom line:** the arithmetic, provenance trail, cost source, frozen filter and final verdict are confirmed. But a 2-trade positive result is **not evidence**, and the narrow bootstrap CI presented without any warning is misleading. The study's own pre-registered rule says the hypothesis was not tested; inferential value is nil regardless of the reported mean R, CI or p.

OOS AUDIT VERDICT: CONFIRMED WITH CAVEATS — inferential value: NONE

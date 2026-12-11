# Independent audit — VWAP / MSS / FVG study

Auditor did not write the study. Scope: `scripts/research/vwap_mss_fvg/{strategy,study,report}.py`,
`tests/test_vwap_mss_fvg.py`, `reports/VWAP_MSS_FVG/{index.html,summary.json,grid.csv,trades.csv}`,
against the honesty conventions in `scripts/research/double_vwap/strategy.py` (H0–H5) and the
reused primitives in `scripts/research/ict_pine/`.

Environment: repo venv, `CI_MODE=1 .venv/bin/python -m pytest tests/test_vwap_mss_fvg.py -q`
→ **15 passed, 3 warnings in 0.95s**. Full study re-run into `/tmp/opencode` (artifact paths
monkeypatched, repo files untouched) → **21.2 s**, all four generated files **byte-identical**
to the committed ones (`filecmp`, shallow=False).

## Scores

| # | Check | Result |
|---|---|---|
| 1 | Lookahead | PASS (1 immaterial finding) |
| 2 | Fill realism | PASS |
| 3 | Cost / denominator | PASS — misleading baseline comparison (material caveat) |
| 4 | Statistics | PASS |
| 5 | Data integrity | PASS |

---

## 1. Lookahead — PASS

- `strategy.py:56-63` drops `TAIL_BARS=40` final bars of the parquet; `summary.json:12`
  `dropped_tail_bars: 40`. Confirmed: `load_bars()` returns 178,117 rows vs the raw file.
- `strategy.py:66-80` `session_vwap` uses `np.cumsum` within each ET date ⇒ value at bar *k*
  depends only on bars 0..*k*. `tests/test_vwap_mss_fvg.py:34-48` mutates a future close and
  proves prior values are unchanged.
- `strategy.py:83-111` `htf_close_time` returns the **next** HTF bar's timestamp (right edge),
  and `map_mss_to_1m` maps to the first 1m bar at/after it via `searchsorted(..., 'left')`.
  `study.py:37-43` discards any MSS whose mapped 1m date differs from its HTF bar date
  (no overnight leak). Test at `tests/...:51-64` pins `htf[1] → 10:00`.
- `imbalance.py:93-125` creates a zone at `idx = bar` from `low/high[bar]` and `[bar-2]`
  (strict mode also uses `up/down[bar-1]`) — no future bar. `strategy.py:132-133`
  `if j <= zone["idx"]: return None` forbids filling on the creation bar or earlier;
  `study.py:48-63` calls `imbalance.fvg` directly, no copied detection.

**Adversarial test (real data, best cell).** Trade `trades.csv` row 2 (2025-07-09, entry
636) was reconstructed. MSS `htf_idx=108` → `htf_close_time = 09:15 ET` → 1m local index
**555**, strictly before the selected FVG creation bar **570** (`top 22785.262`,
`bottom 22776.8835`). Injections:

| Injection | Result |
|---|---|
| `fvg_entry(zone_true, ..., j=570)` | `None` — correct, creation bar not fillable |
| same zone with `idx` shifted to 569 | fills at **22785.262** on bar 570 — entry moves one bar earlier than the real signal |
| `first_aligned_fvg(mss_idx=555, ...)` with a zone created at 555 | `None` — correct |
| same with MSS idx shifted to 554 | zone at 555 becomes eligible — one bar earlier than MSS confirmation |

So all causality rests on the primitive-supplied `idx` values, and the strategy uses them
unshifted: the guard is effective. Across all 80 reported trades, `day.t[fvg_idx] < entry_t`
in every case (0 violations).

**Finding F1 (immaterial).** `_atr14` (`strategy.py:259-263`) calls `.bfill()` on the first two
bars of each session, which technically reads a future value for bars 0–1. No trade is
affected: minimum `fvg_idx` in `trades.csv` is **365**, so no zone-height check ever uses a
backfilled ATR entry.

## 2. Fill realism — PASS

- `strategy.py:118-150`: fill only on a **later** touching bar; bull edge = zone top, bear
  edge = zone bottom; if the bar opens through the edge the fill is the **OPEN**; `next_open`
  always fills at the open. Unit tests `tests/...:74-95`.
- `strategy.py:177-217` `simulate`: gap-through stop fills at `o[j]` (185-187), stop checked
  **before** target inside the bar (188-201), target requires `j > entry_idx` (192,199) so
  **no profit exit on the entry bar** (stop may fill there), force close at `EOD=955` (202-204).
  Matches double_vwap H1–H3 (`double_vwap/strategy.py:276-308`).
- `strategy.py:220-233`: `t >= LAST_ENTRY (930 = 15:30)` rejected; `entry_window_ok` requires
  `t[j] < 930` and `0 <= j-mss_idx <= 240`. `strategy.py:308-348` `busy_until` ⇒ one position
  per MSS / no overlap.
- Empirical over all 80 `trades.csv` rows: `entry_t` 572–923 (all < 930), `exit_t` 573–924
  (all < 955), 0 overlapping positions, 0 duplicate `mss_htf_idx` within a date, 0 holds
  longer than 240 bars, 0 overnight dates. Exits: 43 target / 37 stop / 0 time; `fill_gap`
  all `False` in this cell (the gap-open rule is implemented and unit-tested at
  `tests/...:97-109`, but is **not exercised** by the best cell's trades — minor coverage note).

## 3. Cost / denominator — PASS, with a material baseline caveat

- `strategy.py:157-160` `r_multiple = (gross - spread_pts) / risk_points`, applied **once**
  per trade; `strategy.py:334-337` passes `day.spread[j]` of the **fill bar**. Same shape as
  double_vwap H5 (`double_vwap/strategy.py:311-313`: `net = gross - cost_pts; R = net / risk`).
- `strategy.py:153-155` target = `entry ± 1.0 × |entry - stop|`. Verified on all 80 CSV rows:
  every target exit has `gross == risk`, every stop exit has `gross == -risk`, and
  `R == net / risk` to 1e-8 (0 failures). No fabricated slippage.

**Finding F2 (material — misleading comparison, does not flip verdict).** The reported
random baseline (`study.py:66-106`) sets
`risk = max(spread_pts, 0.25 × ATR14)`, which is **not** comparable to the strategy's FVG-width
risk:

| Quantity | Reported baseline | Best-cell strategy |
|---|---|---|
| median risk (points) | 2.78 (20 sampled trades: median cost/risk **0.2324**, range 0.0816–0.5670) | 11.837 (cost/risk ≈ 0.095) |
| wins | 3 @ mean **+0.8236 R** | 12 @ 60% |
| losses | 17 @ mean **−1.2741 R** | 8 @ 40% |
| expectancy | **−0.95945 R** | +0.11661 R |

**0 of the 20 sampled baseline trades had `risk == spread`**, so the HTML explanation
(`report.py:207-211`: "that distance is often the spread itself, a coin-flip win nets roughly
0R while a loss nets roughly −2R") is factually wrong for this sample, and only 14.9% of all
RTH 1m bars satisfy it. The −0.959 R is mainly a **small-denominator + fill-asymmetry**
artefact (tiny stops, stop-first inside a bar, no profit on the entry bar), not a fair
no-edge benchmark. Re-running the *identical* seeded 20 entries/sides with the strategy's
median risk (11.837 pts) yields **−0.37853 R / 35% win**; at risk = 10 pts it is
−0.39296 R / 35% win. A fair-cost 1:1 random entry with 50% wins would be ≈ −0.08 R.

Correct reporting: either re-run the baseline with a risk denominator matched to the strategy
(≈ −0.38 R here), or keep −0.959 R but label it explicitly as a spread-dominated stress case
and **remove the "strategy holdout is above that baseline" inference** from
`study.py:237-241` / the HTML verdict box. This caveat does not affect the no-edge call: the
verdict rests on train expectancy being negative in 48/48 cells and the best holdout CI
crossing zero at n=20.

## 4. Statistics — PASS

- 48 cells: `strategy.py:353-368` = 3 swing × 2 HTF × 2 strict × 2 fill × 2 VWAP;
  `grid.csv` has **48 data rows / 48 unique cell_ids**, `summary.json:34` `grid_size: 48`,
  `index.html` grid `<tbody>` has 48 `<tr>`s. The full re-run executed all 48 (21.2 s).
- Split by **date**: `study.py:129-132` `cut = dates[int(143 × 0.70)] = dates[100] =
  2026-07-14`; 100 train sessions (date < cut) + 43 holdout (date ≥ cut) = 143, no overlap.
  `trades.csv` best cell: 60 train rows dated ≤ 2026-07-08, 20 holdout rows dated
  2026-07-15 … 2026-09-14; segment labels agree with the dates.
- Bootstrap: `strategy.py:402-410` `default_rng(SEED=20261129)`, `n_resamples=2000`,
  2.5/97.5 percentiles; `study.py:109-117` uses the defaults. Determinism confirmed by
  byte-identical regeneration.
- Binomial p: `scipy.stats.binomtest(12, 20, 0.5).pvalue = 0.5034447` → `summary.json`
  0.503445 ✓. Bonferroni `0.05/48 = 0.001041667` → `0.001042` ✓.
- "0/48 promising" follows from the stated rule (`study.py:170-176`): 0 cells have train
  expectancy > 0, 0 have holdout CI lower bound > 0, 3 have holdout expectancy > 0,
  28 have holdout n ≥ 30 ⇒ `promising_cells = []` is forced. The best cell also fails on
  n=20 and CI [-0.2918, +0.5219].
- Finding F3 (immaterial): the Bonferroni α is reported in JSON/HTML but not actually used as
  a gate in the "promising" rule (which uses n≥30 + sign + CI). With zero positive train
  cells this cannot change the outcome.

**Independent recomputation from `trades.csv` (CSV R column, not from summary):**

| Segment | n | expectancy R | win rate | total R |
|---|---|---|---|---|
| train | 60 | **−0.081566** (summary −0.08157) | **51.6667%** (summary 51.667) | −4.8940 |
| holdout | 20 | **+0.116613** (summary +0.11661) | **60.0000%** (summary 60.0) | +2.3323 |

Agreement to 4+ decimals; no discrepancy.

## 5. Data integrity — PASS

- `grid.csv`: 48 data rows + header, 27 columns, 48 unique `cell_id`s; no `NaN`/`nan`/
  `undefined`/`inf` tokens. `trades.csv`: 80 data rows + header, 1 cell, 60/20 split, same
  checks clean.
- `summary.json`: parsed with `allow_nan=False`; recursive scan found **0 null and 0
  non-finite values** anywhere in the document.
- `index.html`: 26,171 bytes, dark-theme self-contained page; 48 grid rows; every headline
  value matches JSON — verdict `NO EDGE`, cell `sl5_htf15_strict_edge_vwapon`, train −0.0816,
  holdout +0.1166, win 60.0%, CI −0.2918…+0.5219, binomial p 0.5034, baseline −0.9595
  (n=20), Bonferroni 0.00104, "0 / 48", 40 tail bars. No `NaN`/`undefined` strings.
- Full study re-run into `/tmp/opencode/vwap_audit_k4aj0sov`: `index.html`, `summary.json`,
  `grid.csv`, `trades.csv` all **byte-identical** to the committed files — no hand-edited or
  fabricated numbers.

---

## Final assessment

The no-edge conclusion is correct and reproducible: causality is protected by the HTF
close-mapping and the `j > zone.idx` guard (confirmed by adversarial one-bar shifts), fills
and costs follow the double_vwap H0–H5 conventions, all 48 cells ran, the date split and
statistics are correct, and all artifacts regenerate exactly. The only substantive defect is
the random baseline: it uses a risk denominator ~4× smaller than the strategy's, so its
−0.959 R / 15% win is not a fair 1:1 comparison and the report's "strategy is above that
baseline" statement is misleading. This caveat does not change the edge decision, so the
study is confirmed with caveats.

AUDIT VERDICT: CONFIRMED WITH CAVEATS — edge: NO

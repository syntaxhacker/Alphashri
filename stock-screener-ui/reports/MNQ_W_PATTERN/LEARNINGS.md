# MNQ W / Inverse W report & geometry hardening — learnings

_Compiled/updated 2026-12-19 from the current working tree. Sources:
`chart_patterns/detectors/reversal.py`, `chart_patterns/local_wm.py`,
`reports/MNQ_W_PATTERN/generate_mnq_w_report.py`, the generated
`MNQ_W_PATTERN_report.html` / `events.csv` / `events.json` / `rr_calendar.csv` /
`rr_by_event.csv` / `data/manifest.json` and the referenced figure PNGs,
`tests/test_chart_patterns_w_pattern.py`, `tests/test_chart_patterns_local_wm.py`,
`tests/test_backtest_wm_mnq_integration.py`, `changelog/2026-12-19.md`,
`scripts/market/reports_index.py`, `EDGE_NOTES.md`, and the external research notes under
`/workspaces/test-rag/.agent-artifacts/w-pattern-research/`._

---

## 1. Scope

This note preserves what was learned while building the MNQ W / Inverse W December
gallery and hardening its geometry, so a later session does not have to rediscover it.
It covers:

- the **detector contract** for `w_pattern` / `inverse_w` in
  `chart_patterns/detectors/reversal.py`;
- the **shared local W/M scanner** `chart_patterns/local_wm.py` and the **report
  scanner** in `reports/MNQ_W_PATTERN/generate_mnq_w_report.py`, which re-implements
  the same rules causally over the whole frame;
- the **root causes** found while reviewing the report revisions;
- the **chart/layout rules** that made the figures readable, including adaptive chart
  height, the quality/wick grade and the 1:2 bracket outcome calendar;
- the **honest edge picture** from the December gallery and from the separate
  multi-market research studies.

Nothing here is a claim that W / Inverse W is a tradeable signal. The report documents
where the geometry occurred; the research says the bare geometry has no reliable
standalone edge.

**Where things live (and what is durable):** the whole `reports/` tree is gitignored
(`stock-screener-ui/.gitignore:89`), including this file, the generator, the HTML and the
figures. The durable metadata record is the changelog entry `changelog/2026-12-19.md`
plus the report card registered in `scripts/market/reports_index.py` (which generates
`reports/index.html`). The changelog, the registry card, the regenerated
`reports/index.html` and `docs/WM_PATTERN_BACKTEST.md` now carry the current
**197 raw / 159 compact / 128 charted** counts,
the 2-bar-inner-leg / central-pivot-neckline / +2 confirmation grace / 0.35% IW outer
rules, adaptive chart height and the 1:2 bracket RR calendar (0.20% survives only as
the legacy `local_wm` parity default). Local report artifacts are
intentionally never deleted (repo rule), which is why `figures/patterns/` contains
**443 PNGs** while the current HTML references only **128**.

This sync was documentation-only: only this `LEARNINGS.md` was changed; no source,
tests, generator, report artifacts or git state were modified.

---

## 2. Final geometry contract

### 2.1 Pattern definitions

Both patterns are five-point structures. The **middle pivot is the neckline** and must
be *inside* both outer pivots (lower for W, higher for Inverse W).

| Point | W (bullish) | Inverse W (bearish) |
|---|---|---|
| L | left outer **peak** (high), above P | left outer **trough** (low), below P |
| B1 / T1 | first bottom **low** | first top **high** |
| P | middle **peak** (high) = neckline | middle **trough** (low) = neckline |
| B2 / T2 | second bottom **low**, similar to B1 | second top **high**, similar to T1 |
| R | right outer **peak** (high), above P | right outer **trough** (low), below P |
| Breakout | first **close above** P at/after B2 | first **close below** P at/after T2 |
| Ends | **up** (last close holds above `base + 0.35*depth`) | **down** (last close holds below `top - 0.35*depth`) |
| Target (measured move) | `P + depth` | `P - depth` |

The measured move is the geometric target shown on the charts. The report's outcome
calendar uses a separate fixed **1:2 bracket** (entry = confirmation close, stop =
B2/T2, target = entry ± 2×risk) described in §4.3.

`depth = neckline - base` for W (`base = min(B1, B2)`) and `top - neckline` for
Inverse W (`top = max(T1, T2)`).

The report policy takes **P itself** as the neckline (`high[P]` for W, `low[P]` for IW).
The strict detector in `reversal.py` still takes the pivot-span extreme as the neckline
and requires P to equal it exactly (see 2.2 gate 6).

### 2.2 Acceptance gates, in pipeline order (W; Inverse W mirrors)

1. **Window**: `window_slice(df, 180, 40)` — 40 warm-up bars, trailing 180-bar window.
2. **Pivot supply**: at least two swing lows and one swing high in the window.
3. **Pair search**: every ordered low pair `B1 < B2`, `B2 - B1 >= 4` bars. Four bars is
   the tightest valid W (two inner legs of two bars each); the detector, the shared
   scanner and the report all use 4 (it was 6).
4. **Similarity**: `sim_pct = |B1 - B2| / mean_price * 100 <= 4.0`.
5. **No lower low between**: `min(low[B1..B2]) >= min(B1, B2) * (1 - 1e-4)`.
6. **Neckline**: in the report policy, `neck = high[P]` (W) / `low[P]` (IW). Any other
   high/low inside `[B1..B2]` / `[T1..T2]` may exceed the neckline only by
   `max(0.05% of mean price, 0.1 × ATR)`; the excess is exported as `neck_overshoot`.
   The chosen middle pivot needs at least **2 bars on each inner leg** (`P - B1 >= 2`
   and `B2 - P >= 2`; IW mirrors); **1-bar legs are rejected**. The strict detector
   keeps the older exact rule: `neck = max(high[B1..B2])` (min for IW) and P must equal
   that neckline.
7. **Right side exists**: `B2 < window end` and some high after B2 is above the neckline
   (low below it for IW).
8. **Depth floor**: `depth > _min_depth_floor(ctx, ATR, mean_price)` (see 2.4).
9. **Paired-side fraction**: `(neck - max(B1, B2)) / depth >= PAIRED_MIN_FRAC (0.55)`.
   Inverse W: `(min(T1, T2) - neck) / depth >= 0.55`.
10. **Prior move into B1**: if `B1 - start > 2`, `max(high[start..B1]) >= base + 0.45*depth`
    (a prior descent). Inverse W: `min(low[start..T1]) <= top - 0.45*depth` (prior rise).
11. **Ends up / down**: `close[end] >= base + 0.35*depth` (W),
    `close[end] <= top - 0.35*depth` (IW).
12. **Confidence**: `r2 = clamp(1 - 0.5*sim_pct/4, 0, 1) >= 0.5`.
13. **Causal breakout**: first close beyond the neckline, searched inclusively from the
    second pivot. If a breakout exists but lands later than
    `B2 + max(CONFIRM_MIN_BARS 25, CONFIRM_SPAN_MULT 3 * span)`, the candidate is
    **expired**, not confirmed.
14. **Second-pivot hold**: between B2 and the breakout (or window end for a forming
    setup), `min(low) >= B2 - tolerance` (W) / `max(high) <= T2 + tolerance` (IW). This
    is anchored on the **second pivot**, never on the global base/top.
15. **Local left anchor**: the nearest swing high before B1 that is above the neckline
    and within `outer_span = max(20, 2 * span)` bars. The leg `L..B1` must not undercut
    B1 by more than `tolerance` (IW mirrors: nearest trough below neckline, leg must not
    exceed T1).
16. **Span purity**: no intervening low below both bottoms (W) / high above both tops.
17. **Ranking**: the best pair is kept by key
    `(side_frac, r2, depth, leg_symmetry, recency, B2 index)`.

The report's compact/local chart gate (2.7) is a display filter on top of these; it is
not part of the detector contract.

### 2.3 Constants (single place: top of `reversal.py`)

| Constant | Value | Meaning |
|---|---:|---|
| `MIN_DEPTH_PCT` | 0.015 | daily / no-timeframe depth floor (fraction of mean price) |
| `INTRADAY_MIN_DEPTH_PCT` | 0.002 | intraday depth floor |
| `MIN_DEPTH_ATR` | 0.5 | ATR multiple at the daily scale |
| `SUPPORT_TOL_PCT` | 0.0005 | 5 bp of mean price for the post-pivot hold / neckline overshoot |
| `PAIRED_MIN_FRAC` | 0.55 | each paired side must be ≥55% of depth from the neckline |
| `OUTER_LEFT_MIN_BARS` | 20 | minimum outer-left span |
| `OUTER_LEFT_SPAN_MULT` | 2 | outer-left span per paired span |
| `CONFIRM_MIN_BARS` | 25 | minimum confirmation horizon |
| `CONFIRM_SPAN_MULT` | 3 | confirmation horizon per paired span |

Derived helpers:

- `tolerance = max(SUPPORT_TOL_PCT * mean_price, 0.1 * ATR)`
- `outer_span = max(20, 2 * (B2 - B1))`
- `confirm_horizon = max(25, 3 * (B2 - B1))`

Policy literals (not named constants):

- **minimum paired span 4** (`B2 - B1 >= 4`, and inner legs ≥2 each) in `reversal.py`,
  `local_wm.py` and the report scanner;
- **neckline overshoot tolerance** `max(0.0005 * mean_price, 0.1 * ATR)` in the report
  and in `local_wm` with `neckline_tol="auto"`;
- **compact confirmation grace +2**: `conf_delay <= max(12, paired_span) + 2`;
- **Inverse-W outer symmetry 0.35%** in the report (`local_wm` default remains the
  legacy 0.20);
- **1:2 bracket multiplier 2** for the outcome plan.

### 2.4 Depth floor (exact, not the shorthand)

```python
pct   = 0.002 if is_intraday_timeframe(ctx.get("timeframe")) else 0.015
pct   = ctx["min_depth_pct"] if valid override (finite, >= 0) else pct
scale = pct / 0.015
floor = max(0.5 * scale * ATR, pct * mean_price)
```

`is_intraday_timeframe` is true for minute/hour frames (built-in or custom), never for
`1D`/`1W`/`1M`. The ATR term **scales with the percentage**, so a `min_depth_pct`
override moves the whole floor, not half of it. The commonly quoted shorthand
“`max(0.5*ATR, 0.2% of price)` intraday / `1.5%` daily” is exact only for the daily
default; intraday the ATR term is `0.5 * (0.2/1.5) * ATR ≈ 0.067 * ATR`.

Illustrative arithmetic at MNQ ≈ 27,400: daily floor ≈ 411 pt, intraday floor ≈ 54.8 pt
(price term dominates unless ATR is very large). A 96-pt 15m W is 0.35% of price, so it
passes intraday and fails the daily floor.

### 2.5 Ranking: detector vs report

- **Detector** (`reversal.py`): `(side_frac, r2, depth, leg_symmetry, recency, B2)`.
- **Report / shared-scanner cooldown** (`_quality_key`):
  `(min_side_frac, -sim_pct, leg_symmetry, depth)`.

Both are geometry-first and neither uses target-hit luck. There is **no
primary-per-group selection** in the report: every chart-gated event is charted and
numbered sequentially inside its IST day. The 10-bar same-direction/same-timeframe
cooldown in the scanner still keeps the best-geometry candidate inside the window; the
detector returns only its single best hit. The cooldown's residual effect is discussed
honestly in §6.3.

### 2.6 Causality and payload

- Swing pivots use fractal `left=right=2` (`features.pivot_indices`), so a pivot at bar
  `i` is only knowable at `i+2`. The report scanner therefore starts the breakout search
  at `B2 + 2`; the detector's `_breakout_pos` searches inclusively from `B2` (a close is
  known at its own bar, and the pivot is formalised two bars later). Both are causal, but
  they are not byte-identical filters.
- The detector hit carries only the three structural pivots (`B1, P, B2` or `T1, P, T2`),
  a flat neckline, a bounded support/resistance segment through the paired pivots,
  `breakout_level = neckline`, `opposite_extreme = base/top`, `pattern_height = depth`,
  `touches = 3`, and `r2`.
- `make_hit` derives status from the last close vs the breakout level
  (`confirmed` / `failed` / `forming` / `marginal`), plus target/stop/RR from
  `compute_levels`.
- The report adds the outer pivots L and R to the payload (`points`), requires
  `L < B1 < P < B2 < R <= confirmation`, and stores the full geometry metrics
  (`sim_pct`, `min_side_frac`, `diff_depth`, `leg_*`, spans, horizons, delays, the
  neckline `neck_overshoot`) plus the outer-shoulder display inputs `L_frac`, `R_frac`,
  `outer_diff` (depth-fraction gap, descriptive), `outer_pct` (price symmetry),
  `outer_gate_pass`, `compact_gate_pass`, `span_bars`, `max_gap_hours`, `envelope_pass`,
  `chart_gate_pass` and `charted`.
- It also exports the outcome/quality block on every row: `post_confirm_close`,
  `post_hold_pass`, the fixed 1:2 plan (`entry`, `stop_price`, `risk_points`, `plan_rr`,
  `target`, `target_hit`, `target_hit_time`, `exit_idx`, `exit_time`, `exit_price`,
  `exit_kind`, `outcome_r`, `stop_hit`), the forward stats (`after5_pct`, `mfe_pct`,
  `mae_pct`) and the quality block (`quality_score`, `quality_grade`,
  `quality_raw_score`, `avg_wick`, `max_wick`, `wick_dominated`).

### 2.7 Charting gates: compact local structure + Inverse-W M-symmetry

Both are **report display gates**, not detector rules: they decide which raw events are
charted. Failing events stay in `events.csv` / `events.json` with
`chart_gate_pass=false`.

**Compact/local gate (both W and Inverse W)** — bar counts on the chart's own timeframe:

- `outer_leg = B1 - L` (bars from the outer-left anchor to the first paired pivot) ≤ 24
- `paired_span = B2 - B1` between **4 and 20 bars** (4 = two 2-bar inner legs)
- `conf_delay = confirmation - B2` ≤ `max(12, paired_span) + 2` (two-bar grace:
  B2/T2 needs two right bars and the scanner's confirmation horizon is
  `max(25, 3*span)`)
- `span_bars = outer_leg + paired_span + conf_delay` (L → confirmation) ≤ 48
- `max_gap_hours` (largest gap between consecutive bars from L to confirmation) ≤ 4.0
  (session continuity: no weekend/holiday break inside the pattern)

This removes multi-day stretched shapes: a W whose outer leg runs 50 bars or whose
L→breakout span is 82 bars is not drawn, even if its inner geometry is valid, and a
weekend-bridging W (49.25 h gap) is rejected even when its bar count fits. The
confirmation grace exists because a perfectly valid breakout can arrive one or two bars
past the nominal cap when the second pivot is only known two bars later.

**Inverse-W M-symmetry gate** (W is exempt from this one):

- W: `L_frac = (L - P) / depth`, `R_frac = (R - P) / depth`
- Inverse W: `L_frac = (P - L) / depth`, `R_frac = (P - R) / depth`
- `outer_pct = |L - R| / ((L + R) / 2) * 100` (`outer_diff = |L_frac - R_frac|` is
  descriptive only)
- Inverse W pass ⇔ `0.02 <= L_frac <= 1.00` and `0.02 <= R_frac <= 1.00` and
  `outer_pct <= 0.35` (was 0.20; the audited distribution has no natural gap at 0.20%,
  and 0.35% covers the clean cluster while clearly lopsided Ms at ≥0.418% are still
  rejected)

**Left-shoulder L selection (final):**

- Within `outer_span` bars before B1 (W) / T1 (Inverse W), take the **nearest neckline
  close-crossing bar**: W requires `close < neck <= prev close` and `high > neck`;
  Inverse W mirrors with `close > neck >= prev close` and `low < neck`.
- If there is no crossing bar, or if that bar fails the leg-envelope / compact checks,
  try exactly one fallback: the **last bar before B1/T1 beyond the neckline**
  (W `high > neck`, Inverse W `low < neck`).
- No older or distant swing pivot is considered. If neither candidate passes, the event
  is not charted. `envelope_pass` records the leg-envelope result.

**Current artifacts** (all from `events.csv`): raw **197 = 100 W + 97 IW**;
compact **159 = 82 W + 77 IW**; charted **128 = 73 W + 55 IW**. The 69 uncharted events
are 27 W and 42 Inverse W. Of the 69, 38 fail the compact gate, 8 pass compact but fail
the Inverse-W outer-symmetry gate, and 23 pass compact (+ symmetry where required) but
fail the next-bar hold gate. The hold gate alone removed **23 otherwise chart-eligible
events (9 W + 14 IW)**; 7 more hold failures were already blocked by compact/outer
(30 total `post_hold_pass=False` rows). `envelope_pass=False` occurs on 1 raw row (also
compact-failing).

**History:** the first gate version compared depth fractions
(`|L_frac - R_frac| <= 0.25`). The user rejected it because it removed a clear W, so the
gate was corrected to compare outer **price levels**; W was then exempted from the outer
gate, the compact/local gate was added after the user rejected a multi-day long W, the
max-gap rule was added after the weekend-bridging Dec 7 W was flagged, the L anchor was
replaced by the crossing/fallback rule, and the next-bar hold gate was added after
immediate crossbacks were still being charted (§3). Later updates lowered the inner-leg
minimum from 3 to 2 bars, then the minimum paired span from 6 to 4; made P the neckline
with a wick tolerance; added the two-bar confirmation grace; widened the IW outer cap to
0.35%; and added the pivot-wick quality override and the 1:2 bracket plan.

### 2.8 Shared `chart_patterns/local_wm.py`

The validated report scanner was extracted into a pure shared module so other features
(notably the pattern backtest adapter) reuse the same geometry instead of copying it:
`scan_local_wm(df, timeframe, *, min_span=4, neckline_tol=None, conf_delay_grace=0,
outer_pct_max=0.20, direction=None, variant=None, include_gates=True) -> list[dict]`.

- `include_gates=False` returns raw scanner events (the report's `scan_tf` output).
- `include_gates=True` (default) returns enriched records (gates, L/R, compact/outer,
  hold) without the report's START filter, bracket exit bookkeeping or MFE/MAE fields.
- **Legacy policy defaults**: `neckline_tol=None` (span-extreme neckline, P must equal
  it), `conf_delay_grace=0`, `outer_pct_max=0.20`.
- **Improved policy used by the report**: `min_span=4`, `neckline_tol="auto"`,
  `conf_delay_grace=2`, `outer_pct_max=0.35`.
- `_compact_gate_pass(r, conf_delay_grace=0)` and
  `_outer_gate_pass(r, outer_pct_max=0.20)` expose the two policy knobs directly.
- The strict detector `reversal.py` is a separate contract: it now uses the 4-bar
  minimum, but keeps the exact-equality neckline and has no compact/outer/quality/cooldown
  gates. `docs/WM_PATTERN_BACKTEST.md` records the extraction decision and the adapter
  seam.

---

## 3. Root causes & fixes with concrete Dec 2026 examples

| # | Review finding | Concrete example | Rule/fix now enforced | Status in current tree |
|---|---|---|---|---|
| 1 | v1 charts drew only `B1 → P → B2`, so the pattern looked cut off | first gallery revision | full five-point `L → B1 → P → B2 → R` (IW `L → T1 → P → T2 → R`), `R` = best pivot between B2 and confirmation | generator docstring (“V2 fixes the visual defect in v1”); `enrich()` builds 5 points |
| 2 | v2 scanner only checked adjacent pivot pairs | missed real second pivots that were not the next swing | all ordered pairs, span ≤ 180 | `scan_tf` / `_scan_raw` loop all `i < j` pairs |
| 3 | post-B2 support tolerance of **1% of price** was far too loose | accepted a **78+ pt undercut** below B2 before the breakout | `SUPPORT_TOL_PCT = 0.0005` (+ `0.1*ATR` floor), anchored on B2/T2 | constants + tests `_w_pattern_with_post_b2_undercut` (80 pt flush) and `_inverse_w_with_post_t2_spike` (160 pt spike) |
| 4 | paired pivots could be structurally asymmetric | Dec 4 15m “tiny inner M”: `T1=27793`, `P=27561.75`, `T2=27642.25` → side fraction `80.5/231.25 = 0.348` | `PAIRED_MIN_FRAC = 0.55` | test `_shallow_inverse_w` uses exactly those anchors |
| 5 | support/resistance was checked against the global base/top | a deeper B1 could mask a B2 failure | hold measured from the **second pivot** (`post_low < B2 - tol`, `post_high > T2 + tol`) | comments at the hold block in both scanner implementations |
| 6 | outer L could be very far away and drew long misleading diagonals | Dec 11 15m W with a 69-bar outer leg; Dec 16 5m IW with 147 bars | final L rule: nearest neckline close-crossing bar within `outer_span` (W: `close<neck<=prev close` & `high>neck`; IW mirror), else one last-bar-beyond-neck fallback; leg must pass envelope/compact; no distant pivot | tests `_w_pattern_with_distant_left_peak`, `_inverse_w_with_distant_left_trough`, `..._lower_low_on_left_leg`, `..._higher_high_on_left_leg`; a distant pivot is never drawn |
| 7 | stale breakouts were drawn as confirmations | Dec 3 30m IW 75 bars after B2; Dec 14 30m W 35 bars after B2 | confirmation horizon `max(25, 3*span)`; later breakout = expired | tests `_stale_w_pattern` / `_stale_inverse_w` (91 bars vs horizon 90) vs `_timely_*` (60 bars) |
| 8 | left outer leg could undercut/exceed the first pivot | Dec 15 5m W lower wick `26178.5` vs `B1 26298.25`; Dec 17 5m IW higher high `26655.5` vs `T1 26613` | left-leg bound check with the same tolerance | tests `..._lower_low_on_left_leg` / `..._higher_high_on_left_leg` |
| 9 | label/legend/axis collisions across charts | overlapping point labels, legend over candles, ticks crowding | see §4 | generator `plot_pattern()` |
| 10 | a daily-only depth floor dropped tight intraday formations | MNQ-style 15m W with ~96 pt depth on ~27.4k price (0.35%) | timeframe-aware floor + `ctx['min_depth_pct']` override | test `test_w_pattern_tight_intraday_depth_detects_on_15m` (rejected with `{}` and `1D`, accepted `15m`, neckline 27466.5) |
| 11 | neckline was the span max even when a spike, not P, set it | spike high near B1 above the middle peak | P is the neckline (report policy); the strict detector requires P to equal the span extreme | tests `test_w_pattern_rejects_neckline_spike_outside_central_peak`, `..._inverse_w_...` |
| 12 | blended ranking could favour an old/marginal pair (and the gallery could favour target-hit luck) | shallow paired M ranked above a cleaner later top | geometry-first keys in both detector and report | test `test_inverse_w_ranking_prefers_cleaner_later_top_over_shallow_t2`; `_quality_key` |
| 13 | outer shoulders could be wildly asymmetric, so the drawn W/M had one tiny shoulder and one huge one | historical bad Dec 1 Inverse W: `L=26964.75`, `P=27072.75`, `R=27022.5` → `L_frac=0.654`, `R_frac=0.304`, price gap `0.214%`; clear Dec 1 5m W: `L 11:25 27143.75 → B1 12:10 27040.50 → P 12:25 27126.25 → B2 12:50 27044.50 → R 13:15 27135.75`, `L_frac=0.204` vs `R_frac=0.111` | **history**: the first depth-fraction gate `|L_frac−R_frac| <= 0.25` was rejected by the user because it removed that clear W; a price-symmetry gate followed and W was exempted. **Final charting rule**: both directions must pass the compact and hold gates; an Inverse W additionally needs `outer_pct <= 0.35%` and fractions in `[0.02, 1.00]` | `_outer_gate_pass` / `chart_gate_pass`; 128/197 charted (73 W + 55 IW). The clear Dec 1 5m W is chart #6 (A 89, entry close 27,133.75, 2R target 27,312.25 hit 16:30 → +2R, `min_side_frac=0.953`); the historical bad Dec 1 IW layout is no longer an emitted row |
| 14 | multi-day stretched W/IW shapes were drawn as if local (and a weekend could hide inside a pattern) | the user rejected the Dec 3 30m W that was #17 in an earlier revision (outer leg 50, inner span 26, total span 82 bars); the Dec 7 5m W bridged the weekend (`L 05 Dec 01:05 → R 07 Dec 04:40`, 49.25 h gap) | compact/local gate: outer leg ≤24, paired span 4–20, confirmation delay ≤`max(12, span)+2`, total L→breakout span ≤48 bars, and max bar gap ≤4.0 h (both directions) | `_compact_gate_pass` / `compact_gate_pass` / `span_bars` / `max_gap_hours`; **159 compact passers (82 W + 77 IW)**. The span-82 W and the weekend W are raw-only; the compact Dec 4 5m W at L 14:35 is #10 (span 12), and Dec 7 has 6 charts |
| 15 | a breakout that immediately crossed back was still charted | Dec 1 5m W #1 (L 00:00): breakout close 27179.0 above neck 27164.0, next close 27127.5 back below | next-bar hold gate: `post_hold_pass` requires the next close to stay on the breakout side within `max(0.05% of neck, 0.1*ATR)`; `post_confirm_close` is exported | **128 charted**; 30 raw rows fail hold, **23 of them otherwise chart-eligible (9 W + 14 IW)**, 7 already blocked. Dec 12's sole 5m IW now passes and is charted (+2R, TP 01:40) |
| 16 | inner-leg minimum of 3 bars dropped valid tight 2-bar inner legs | Dec 3 5m W #10 textbook: `B1 17:45 → P 17:55` is 2 bars (`leg_l=2`, `leg_r=4`) | inner-leg minimum **2 bars** for both W and IW globally in detector + shared/report scanner; 1-bar legs still rejected | tests `test_w_pattern_accepts_two_bar_inner_leg_dec3_scale`, `test_inverse_w_accepts_two_bar_inner_leg_dec3_scale`, `test_w_pattern_rejects_one_bar_inner_leg`, `test_inverse_w_rejects_one_bar_inner_leg`; added 30 raw detections and 21 charts at the time |
| 17 | pivot quality treated bodyless/wick-spiked pivots as clean shapes | Dec 3 5m W #11: `L 27,769.50 21:35, B1 27,617.75 21:45, P 27,756.50 22:20, B2 27,674.25 22:40, R 27,777.00 23:15`; raw formula 68, `avg_wick=0.448`, `max_wick=0.707` | generic 5-pivot wick fraction; `avg_wick >= 0.40` and `max_wick >= 0.65` ⇒ `wick_dominated`, grade forced **D**, displayed score capped at 49; the same wick enters the continuous quality formula (§4.1) | 23 charted D are all wick overrides (raw scores 63–84); 35 raw rows are wick-dominated; clean Dec 3 5m W #10 (`avg_wick=0.176`/`max_wick=0.259`) is A+ · 91/100 |
| 18 | minimum paired span of 6 bars rejected valid tight 4-bar W/M (two 2-bar inner legs) | Dec 7 5m W #3: `B1 11:30 → P 11:40 → B2 11:50 → conf 12:15`, paired span 4, legs 2/2 | minimum paired span **4 bars** in `reversal.py`, `local_wm.py` and the report scanner | 19 raw rows have paired span 4 (14 charted); Dec 7 #3 is charted A+ 90 and its bracket targets +2R |
| 19 | exact-equality neckline rejected a valid W whose middle pivot was undercut only by another pivot's wick | Dec 7 5m W #6: `B1 23:00 → P 23:15 → B2 23:30 → conf 23:40`, `neck_overshoot = 5.25` | report/local_wm neckline = P, overshoot allowed up to `max(0.05% mean price, 0.1×ATR)`; `neck_overshoot` exported | 18 raw rows carry a non-zero overshoot; Dec 7 #6 is charted A+ 93 (open at day end) |
| 20 | confirmation-delay cap of `max(12, span)` rejected valid breakouts one or two bars late | Dec 8 5m W #5: `B1 05:30 → P 06:05 → B2 06:30 → conf 07:35`, span 12, delay 13 | compact cap `max(12, paired_span) + 2`; total span ≤48 and gap ≤4h unchanged | Dec 8 #5 is charted A 81 (open at day end); the grace only affects the compact gate, not the confirmation horizon |
| 21 | Inverse-W outer symmetry cap of 0.20% rejected a clean 60m M at 0.234% | Dec 15 60m IW #12: `L_frac=0.397`, `R_frac=0.655`, `outer_pct=0.234` | IW outer cap **0.35%**, fractions still `[0.02, 1.00]` | Dec 15 #12 is charted B 77; the max charted IW outer is exactly 0.234 |

Notes on the examples:

- Items 1–4 and 6–8 are **review findings from earlier revisions**. The report is
  regenerated in place, so most of those exact rows no longer exist in `events.csv`;
  they survive in this note and, where applicable, as synthetic regression fixtures.
- The old 1% tolerance is easy to see: at MNQ ≈ 27,000, 1% is ~270 pt, so a 78-pt
  undercut passed trivially. The new 5 bp tolerance is ~13.5 pt (or `0.1*ATR` if larger).
- Dec 4 is instructive: the same three prices (`27793 / 27561.75 / 27642.25`) can look
  like a 35%-deep M or an 80%-deep W depending on which pivots are paired. Similarity of
  the paired pivots alone is not enough; the paired-side fraction is what distinguishes
  them.
- Items 13–15 are **display-only** rules: they change which events are charted, not
  which events are detected or exported. The historical asymmetric Dec 1 IW geometry is
  kept only as history; the clear Dec 1 5m W is chart #6.
- L-selection examples in the current 128-chart report (all read from `events.csv`):
  Dec 1 5m W #3 `L 05:45 27147.50`;
  the clear Dec 1 5m W #6 `L 11:25 27143.75`;
  Dec 4 5m W #10 `L 14:35 27095.25`;
  Dec 16 5m W #3 `L 05:10 26012.75`;
  Dec 3 15m IW #2 `L 22:45 27392.25`;
  Dec 9 5m W #9 `L 14:35 26513.25`.
- Retained in the current report: Dec 1 clear 5m W (#6), Dec 2 15m W, the
  Dec 2→Dec 3 02:15 15m IW (#2; L 22:45, T1 23:15), Dec 9 wide 5m W (#9, span 42),
  Dec 16 early 5m W (#3, span 35). The Dec 9 and Dec 16 Ws have `outer_pct > 0.20`
  (0.364 and 0.223), which is fine because the M-symmetry gate applies only to Inverse W.
- Quality/wick examples in the current report: Dec 3 5m W #10 is A+ · 91/100
  (`avg_wick=0.176`, `max_wick=0.259`); Dec 3 5m W #11 is forced D · 49/100 from a raw
  formula 68 (`avg_wick=0.448`, `max_wick=0.707`); Dec 1 clear 5m W #6 is A · 89/100;
  Dec 16 early 5m W #3 is B · 79/100 (`avg_wick=0.320`, `max_wick=0.571`, not
  dominated); Dec 1 5m W #3 (L 05:45) is B · 78/100.

---

## 4. Report/chart design rules

From `plot_pattern()` and the HTML template in `generate_mnq_w_report.py`:

- **Every chart-gated event is charted individually** (no one-per-group selection): an
  event is charted only if it passes the compact/local gate (both directions), the
  next-bar hold gate, and, for Inverse W, also the M-symmetry gate. That gives **128
  charts = 73 W + 55 IW**; **69 raw events stay uncharted (27 W, 42 Inverse W)** out of
  197 raw. `selected_primary` is retained as an alias of `charted`. Charts are numbered
  sequentially inside each IST day (confirmation time, timeframe rank, direction) and
  the table shows the day's full list. Every raw signal is still exported to
  `events.csv` / `events.json`.
- **Full five-point overlay** with a shaded L–R span, solid zigzag, dashed horizontal
  neckline through B1..R, dotted measured-move target line, triangle at the breakout
  close, and the bracket stop/2R target lines with the exit marker.
- **Legend outside the axes** (`bbox_to_anchor=(0, 1.005)`, `loc="lower left"`, 4 columns,
  `top=0.79` reserved margin) so it can never cover candles or labels.
- **No floating “Neck …” text**: the P label already sits on the neckline price and the
  legend names the dashed line. The floating text was repeatedly struck through by the
  B2→R leg or collided with the R label.
- **Label collision avoidance**: every annotation (all five point labels plus the BO,
  Hit and Target callouts) is measured from its rendered window extent; candidate
  offsets are tried in order and the first candidate that overlaps neither a placed
  label nor the axes edge wins; otherwise the least-bad candidate is used. Every label
  gets an opaque dark box (`#0D1117`, alpha 0.82) so a line or candle behind it cannot
  strike it through. The Dec 16 5m Inverse W P/R collision was verified fixed with this
  scheme, and a later label-readability pass re-rendered Dec 11 15m and Dec 14 15m with
  the opaque boxes; both were read back fixed.
- **Point-label placement**: highs above / lows below (mirrored for Inverse W), with
  edge-aware horizontal alignment and a right-aligned R label.
- **Target and hit labels**: target label goes on the interior side of the line and
  flips sides when the hit marker is near the right edge; hit label has its own
  candidate list.
- **Local x ticks**: ~8 evenly spaced ticks; a date is printed only when the day
  changes (or on the first tick when it is not the section day), otherwise `HH:MM`.
- **Context**: 6 bars left of L, ~4 hours of follow-through after the breakout
  (`max(8, 240 / timeframe_minutes)` bars), extended to R+4 and to the bracket exit+3
  when an exit exists. This plotted window drives the adaptive chart height (§4.2).
- **Per-day day sections** with pills, per-timeframe W/IW counts, a table
  (# / TF / Pattern / Quality / Wick avg/max / Hold 3 / L / B1/T1 / P / B2/T2 (stop) /
  R / Neck / Depth / Sim % / Side frac / Outer L/R frac (Δ%) / Entry close / Stop /
  Risk pts / 2R target / Exit (same IST day) / R outcome / Signed +5 bars*) and figure
  captions; the table is horizontally scrollable.
- **Hold 3 column**: `hold3_pass` exports whether all of the next three closes after
  confirmation stay on the breakout side within the same
  `max(0.05% of neck, 0.1*ATR)` tolerance. It is **not** a chart gate (only the
  next-bar `post_hold_pass` gates charting). Charted: **True 100 / False 28**, no nulls.
  By bracket outcome: True = 35 TP / 49 SL / 16 open; False = 3 TP / 23 SL / 2 open.
- **Quality badge**: every chart and table row shows a geometry-only 0–100 score and
  A+/A/B/C/D grade computed from the shape formula plus the pivot-wick override
  (§4.1); it grades drawn shape cleanliness only, not probability of profit.
- **Adaptive chart height**: width stays 11.5in while height grows with plotted bars
  (§4.2), so long windows render taller instead of being vertically squeezed.
- **Daily RR calendar**: a 1:2 bracket outcome summary section with its own method
  note, exports and caveats (§4.3); it is a geometry paper plan, not realised P&L, a
  hit rate or a trade recommendation.
- **Title** carries `day · timeframe · #num variant · L→B1→P→B2→R · target outcome`.
- **Dark theme** with a fixed palette; `UP`/`DN` for direction, yellow for target/hit,
  grey grid.
- File naming: `MNQ_<day>_<num>_<tf>_<variant>.png` under `figures/patterns/`.

### 4.1 Quality score, grades and pivot-wick override (report display only)

- **Raw geometry score** (`quality_raw_score`, integer 0–100), recalibrated to include
  the continuous wick term:
  `round(clamp(100 × (0.35·side_score + 0.30·tight_score + 0.10·compact_score + 0.10·outer_score + 0.15·wick_score), 0, 100))`,
  where `side_score = min(1, min_side_frac / 0.80)`,
  `tight_score = max(0, 1 - min(sim_pct, 1))`,
  `compact_score = max(0, 1 - span_bars / 60)`,
  `outer_score = 1` for W or `max(0, 1 - min(1, outer_pct / 0.50))` for Inverse W, and
  `wick_score = 1 - min(1, avg_wick / 0.50)` (average pivot wick fraction 0→1,
  ≥0.50→0).
- **Grades** by score: **A+ ≥ 90**, **A ≥ 80**, **B ≥ 65**, **C ≥ 50**, else **D**
  (recalibrated from the earlier A+ ≥93 / A ≥85 / B ≥70 / C ≥55).
- **Pivot-wick quality** (generic, both W and IW): for each of the five pivot bars
  (`L, B1/T1, P, B2/T2, R`), `wick fraction = extreme wick beyond the body / bar range`;
  W pivot types are `high/low/high/low/high`, Inverse W mirrored
  `low/high/low/high/low`. With `range = high - low`:
  high-type `(high - max(open, close)) / range`;
  low-type `(min(open, close) - low) / range`;
  `0` when `range <= 0` (floored at 0). Export `avg_wick` (mean of the five),
  `max_wick` (max of the five), `wick_dominated` (`avg_wick >= 0.40` and
  `max_wick >= 0.65`) and `quality_raw_score` on every row.
- **Wick override** (unchanged by the recalibration): when `wick_dominated`, force
  `quality_grade = "D"` and cap the displayed
  `quality_score = min(quality_raw_score, 49)` regardless of raw score; otherwise
  `quality_score = quality_raw_score` and the grade thresholds apply.
- **Current distributions** (from `events.csv`): charted 128 = **A+ 6 / A 62 / B 36 /
  C 1 / D 23**; charted scores min **49**, median **80**, max **93**. All 23 charted D
  are wick-dominated overrides whose raw scores span **63–84**. Raw 197 = **A+ 7 /
  A 83 / B 65 / C 5 / D 37** (35 wick-dominated forced D + 2 formula-D). 35 raw rows
  and 23 charted rows are wick-dominated. Wick grading changes the label only; no chart
  is excluded for wickiness.
- **Worked examples** (current `events.csv`):
  - **Dec 3 5m W #10 textbook**: `L 27,139.00 17:35 → B1 27,028.00 17:45 →
    P 27,088.00 17:55 → B2 27,012.25 18:15 → R 27,143.50 18:30`; entry close
    `27,142.25`; bracket exit TP `20:05` (+2R); `avg_wick=0.176`, `max_wick=0.259` →
    **A+ · 91/100**.
  - **Dec 3 5m W #11**: `L 27,769.50 21:35, B1 27,617.75 21:45, P 27,756.50 22:20,
    B2 27,674.25 22:40, R 27,777.00 23:15`; `avg_wick=0.448`, `max_wick=0.707`, raw
    formula 68 → wick-dominated → forced **D · 49/100** (bracket SL −1R).
  - **Dec 1 5m W #6 clear W**: **A · 89/100** (`L 11:25 27,143.75`,
    `avg_wick=0.245`, `max_wick=0.392`, not dominated).
  - **Dec 16 early 5m W #3**: **B · 79/100** (`avg_wick=0.320`, `max_wick=0.571`, not
    dominated).
  - **Dec 1 5m W #3 (L 05:45)**: **B · 78/100**.

### 4.2 Adaptive chart height (rendering only)

`plot_pattern()` keeps the figure width fixed at **11.5in** and computes the height
from the plotted window itself:

- plotted slice: `start = max(0, L_idx - 6)`,
  `end = max(conf + follow_bars, R_idx + 4, exit_idx + 3 if an exit exists)` clipped to
  the frame end, where `follow_bars = max(8, round(240 / timeframe_minutes))` (~4h);
  `sub = df.iloc[start:end + 1]` (6 bars left context + pattern + follow-through, or
  through the bracket exit when that is later);
- `nb = len(sub)`;
- `fig_h = round(min(10.5, 4.7 + 0.05 * max(0, nb - 50)), 2)` inches;
- `figsize = (11.5, fig_h)`, saved at **110 dpi** → width **1265px** (11.5 × 110) and
  heights **517–1155px** across the 128 charts.

Longer time windows render taller instead of being vertically squeezed. This is
generic rendering only: counts, gates, quality scores/grades and R outcomes are
unchanged. All 128 PNG dimensions match the formula within 0.5px (matplotlib integer
truncation; verified against the PNG IHDR sizes and the plotted-window bar counts).
Examples (verified PNG sizes):

| Chart | Plotted bars `nb` | Height | PNG |
|---|---:|---:|---|
| Dec 18 #1 5m Inverse W (only capped chart; window runs to its stop exit) | 227 | 10.5in (capped) | 1265×1155 |
| Dec 9 #9 5m W | 97 | 7.05in | 1265×775 |
| Dec 8 #5 5m W (conf-delay 13) | 91 | 6.75in | 1265×742 |
| Dec 1 #6 clear 5m W | 77 | 6.05in | 1265×665 |
| Dec 3 #10 textbook 5m W | 66 | 5.5in | 1265×605 |
| Dec 3 #11 5m W (D · 49 wick override) | 75 | 5.95in | 1265×654 |
| Dec 4 #10 compact 5m W | 67 | 5.55in | 1265×610 |
| Dec 7 #3 5m W (paired span 4) | 72 | 5.8in | 1265×638 |
| Dec 7 #6 5m W (neck wick) | 64 | 5.4in | 1265×594 |
| Dec 15 #12 60m Inverse W | 28 | 4.7in | 1265×517 |

Because the window now follows the bracket exit, heights change when an event's exit
changes; earlier revisions cited different capped charts. Always re-derive from the
current PNG/events, not from an older note.

### 4.3 Daily RR calendar (1:2 bracket outcomes)

A `<section id="rr-calendar">` sits between the worked example and the “December at a
glance” summary. It has a header/method note, **5 summary cards**, a Mon–Sun December
2026 grid (**31 December day cells** in 5 week rows plus 4 outside-month blank padding
cells, with a weekly summary column) and a legend.

**Fixed 1:2 bracket plan (per charted event):**

- `entry = confirmation close`;
- `stop = B2` (W) / `T2` (Inverse W) structural pivot;
- `risk = |entry - stop|`, `target = entry ± 2 × risk`;
- bars after confirmation through the end of that same IST day are scanned; if one bar
  touches both stop and target, the **stop is assumed first** (conservative);
- score **TP +2R / SL −1R / open 0R**; `plan_rr = 2.0` for every charted row.

**Day cell** = sum of that IST day's charted R outcomes (with pattern count, TP/SL/open
split and average displayed quality). **Week summary card** = sum for the week. Tiers:
**Net R > 0 green**, **Net R = 0 neutral**, **Net R < 0 red**, none for no charted
patterns. Dec 14 15m W #4 is a concrete stop-side example: `entry 26,500.00`,
`stop 26,361.00`, `risk 139.00`, `2R target 26,778.00`, stopped at `15:45` → **−1R**
(the older planned-RR version of this calendar is gone; the current cells are bracket
outcomes).

**Current values** (verified in `rr_calendar.csv` / `rr_by_event.csv` / HTML):

- Summary cards: **Monthly net RR +4.00R** over 128 patterns (73W / 55IW);
  **Charted days 16** of 31 (data to 19 Dec); **Outcome record 38 TP / 72 SL** with
  **+18 open**; **Best day +7.00R** (03 Dec, 12 patterns); **Weakest day −5.00R**
  (14 Dec, 9 patterns).
- Weeks: **Week 1 · 1–6 Dec +3.00R / 45 patterns** (14 TP · 25 SL · 6 open, 5 days);
  **Week 2 · 7–13 Dec +3.00R / 39 patterns** (12 TP · 21 SL · 6 open, 6 days);
  **Week 3 · 14–20 Dec −2.00R / 44 patterns** (12 TP · 26 SL · 6 open, 5 days);
  **Week 4 · 21–27 Dec and Week 5 · 28–31 Dec: no data**.
- Dec 12 is now charted (1 IW, +2R) and Dec 19 has no signals (partial day).

**Exports:** `rr_calendar.csv` (**31 rows**: `day, weekday, week_label, charted_n, tp_n,
sl_n, open_n, net_r, avg_r, avg_quality, raw_only_n`; `avg_r = net_r / charted_n`) and
`rr_by_event.csv` (**128 rows**: `day, num, tf, variant, entry, stop, risk_points,
target_2r, exit_kind, exit_time, exit_price, outcome_r, quality_grade, quality_score`).
The calendar is **explicitly geometry-only paper plan** — not realised P&L, not a hit
rate and not a trade recommendation; the header note says so.

**Report methodology text:** the “How to read this report” Charts bullet states the
adaptive-height rule (4.7in up to 50 bars, +0.05in per extra bar, capped at 10.5in, so
longer spans are not vertically squeezed), and the gallery scope paragraph states the
1:2 bracket plan (entry/stop/target/stop-first/scores) while the RR calendar carries
its own header/method note. The HTML is self-contained: inline `<style>` (body
`max-width:1180px`), no `<script>`/`<link>`/external URLs, and only relative
`figures/patterns/*.png` images.

Current verified counts (from `events.csv` and the generated HTML):

| Metric | Value |
|---|---:|
| Raw confirmed signals | 197 (100 W + 97 IW) |
| Compact-gate passers | 159 (82 W + 77 IW) |
| Charted patterns (`chart_gate_pass`) | 128 (73 W + 55 IW) |
| Uncharted raw events | 69 (27 W; 42 IW) |
| `outer_gate_pass=True` (descriptive; IW gate only) | 176 (89 W + 87 IW) |
| Charted quality grades (A+ / A / B / C / D) | 6 / 62 / 36 / 1 / 23 |
| Raw quality grades (A+ / A / B / C / D) | 7 / 83 / 65 / 5 / 37 |
| Charted quality score min / median / max | 49 / 80 / 93 |
| Charted wick-dominated overrides (all D) | 23 (raw scores 63–84) |
| IST dates with bars / day sections | 17 day sections (Dec 1–5, 7–12, 14–19; no Dec 6/13; Dec 19 section has no events) |
| IST dates with charts | 16 (Dec 1–5, 7–12, 14–18; Dec 19 none) |
| HTML `<section>` / pills | 18 total (17 day sections + RR calendar) / 17 |
| Figure references in HTML | 128 (128 unique; all resolve on disk) |
| Chart PNG sizes (110 dpi) | all 1265px wide; heights 517–1155px |
| 1:2 bracket outcomes | 38 TP / 72 SL / 18 open; net +4.00R |
| RR exports | `rr_calendar.csv` 31 rows; `rr_by_event.csv` 128 rows |
| PNGs in `figures/patterns/` | 443 (315 unreferenced old revisions retained by policy) |
| Latest 5m bar | 2026-12-19 02:00 IST (Dec 19 partial; no charted signal) |

Charted by timeframe/direction: **5m W 54, 5m IW 37, 15m W 11, 15m IW 12, 30m W 8,
30m IW 4, 60m W 0, 60m IW 2**.

---

## 5. Analysis / edge caveats

### 5.1 What the December gallery itself shows

From the HTML summary (128 charted signals; signed +5-bar move in the pattern
direction; MFE/MAE over the next 20 bars; “2R TP hit” = the bracket TP by end of the
same IST day; Net R = the fixed 1:2 bracket outcome with open = 0R):

| Scope | n | +5 win | Avg signed +5 | 2R TP hit (day) | Net R | Avg MFE | Avg MAE |
|---|---:|---:|---:|---:|---:|---:|---:|
| 5m W | 54 | 30/54 (55.6%) | −0.002% | 17/54 (31.5%) | +4.00R | +0.38% | −0.37% |
| 5m IW | 37 | 22/37 (59.5%) | +0.053% | 16/37 (43.2%) | +13.00R | +0.49% | −0.31% |
| 15m W | 11 | 6/11 (54.5%) | −0.036% | 2/11 (18.2%) | −2.00R | +0.61% | −0.71% |
| 15m IW | 12 | 5/12 (41.7%) | +0.090% | 2/12 (16.7%) | −6.00R | +0.65% | −0.57% |
| 30m W | 8 | 6/8 (75.0%) | −0.018% | 1/8 (12.5%) | −2.00R | +0.98% | −0.69% |
| 30m IW | 4 | 4/4 (100.0%) | +0.319% | 0/4 (0.0%) | −2.00R | +1.09% | −0.39% |
| 60m W | 0 | — | — | — | — | — | — |
| 60m IW | 2 | 1/2 (50.0%) | +0.270% | 0/2 (0.0%) | −1.00R | +0.97% | −1.55% |
| **All W** | 73 | 42/73 (57.5%) | −0.009% | 20/73 (27.4%) | 0.00R | +0.48% | −0.45% |
| **All IW** | 55 | 32/55 (58.2%) | +0.088% | 18/55 (32.7%) | +4.00R | +0.58% | −0.42% |

Reading: the next-bar hold gate removed immediate crossbacks and leaves +5 win rates
slightly above half (W 57.5%, IW 58.2%), but the average signed moves are near zero and
MFE still exceeds MAE (W +0.48/−0.45, IW +0.58/−0.42). The fixed 1:2 bracket is
+4.00R net over 128 events, but that is 38 TP (29.7%) against 72 SL plus 18 unresolved
opens scored 0R; it is a geometry paper plan with stop-first pessimism, no costs and no
fills, and the 100% cell is only 4/4 (30m IW). The IW sample is doubly filtered
(compact + symmetric), and 23 of the 128 charts are wick-override D grades that remain
included. This is not evidence of an edge.

### 5.2 Separate multi-market research (verifiable in the external REPORT.md files)

These studies used a causal pivot detector (`left=right=2`), next-bar-open entries and
matched all-bars baselines. They are independent of the MNQ report and of each other.

| Study | Data | Headline |
|---|---|---|
| Futures / FX / crypto (`futures-fx/REPORT.md`) | 10 instruments × 4 TFs, 43 datasets, 8,522 confirmed patterns | No overall edge. W 20-bar win 50.0% vs 50.4% baseline; IW 48.2% vs 49.7% down baseline. Target hit W 37.5% vs 37.3% random-entry; IW 41.8% vs 40.2%. MFE/MAE +0.90/−0.91 (W), +1.06/−0.89 (IW). Only a small-sample daily W pocket (61.8% vs 54.6%, n=157). |
| NSE (`nse/REPORT.md`) | 12 instruments × 4 TFs, 7,597 deduped events | Pooled +20-bar W 50.1%, IW 50.0%, essentially at baseline. Daily W 57.4% vs 54.7% baseline; daily IW 42.5% vs 45.3%. Target hit is above unconditional, but that is mostly volatility. |
| US (`us/REPORT.md`) | 12 instruments × 4 TFs, 5,760 deduped patterns | Daily W +0.87% at +20 bars vs +1.30% long baseline; daily IW signed −2.20% (price **rose** after the breakdown: bear trap, worse than a naive short). Only 15m IW weakly supports the dump (+0.22%, 61.6% target hit). MFE ≈ MAE. |

Common conclusions:

- Bare W / Inverse W geometry is **not** a reliable standalone pump/dump signal on MNQ,
  NSE, US or other futures/FX/crypto.
- Measured-move target-hit rates look elevated mostly because the pattern implies
  volatility expansion; compared with a random entry at the same distance the uplift is
  small or absent, and it is symmetric between the two directions.
- MFE ≈ MAE: the pattern tells you the range will expand, not which side wins.
- Daily W has the only repeated positive pocket, and it is small-sample, regime-dependent
  (2021–2026 bull run) and mostly explained by drift.
- No study models commissions/slippage; the effects are far smaller than futures costs.

### 5.3 `EDGE_NOTES.md` (59 lines, six exploratory analyses of the 128 charted events)

`EDGE_NOTES.md` summarizes six lane summaries under
`/workspaces/test-rag/.agent-artifacts/w-edge/{geometry,context,path,stability,inverse_w,filters}/summary.md`
(nothing re-run). Scope: 128 charted events, 1:2 bracket, **38 TP / 72 SL / 18 open,
net +4R**, one symbol, ~16 days, in-sample. Headline: TP among decided trades
**38/110 = 34.5%** (Wilson 26.3–43.8%) vs the 33.3% break-even for 1:2; counting opens
as 0R, 38/128 = 29.7%.

The six analyses:

1. **Wick separator** (the one signal that repeats across cuts): `max_wick` quartiles
   give TP **54% / 38% / 32% / 17%** (Q1 14/26 vs Q4 5/30; only that extreme pair has
   non-overlapping CIs); `avg_wick <= median` keeps 65 events at **+17R**
   (TP 24/55 = 43.6%); Inverse-W low wick (<0.28) is 6/12 = 50% vs mid wick
   (0.35–0.42) 2/18 = 11%. Direction is consistent, magnitude small, CIs wide.
2. **Risk distance**: low-risk half **+12R** (n=64, 1 open); high-risk tercile
   4/43 = 9.3% TP, **−14R**, 17/43 still open. Above-median risk is negative in all four
   stability halves; the low half flips sign, so only “high risk is bad” is stable.
3. **5m vs higher timeframes**: 5m positive in every stability half
   (**+14 / +3 / +7 / +10R**), 15m+ negative in every half (−7 / −6 / −4 / −9R).
   Caveat: only 28 decided trades above 5m, CIs overlap.
4. **Stability caveats / open-trade confound**: the 18 open trades cluster in the
   wide-risk, deep-retracement and high-similarity quartiles (15/32, 13/32, 10/32) and
   have much larger depth/risk, so those quartile effects are partly confounded. The
   quality grade did **not** predict (A+ 36%, A 39%, B 35%, D 27%, overlapping CIs and
   flipping stability), W vs IW was not significant, `wick_dominated` was noisy, span
   was inconsistent, and volume / 12–16 IST were one-lane hints only. The grade
   analysis predates the §4.1 recalibration, so re-check it before quoting it for the
   new scale; the underlying geometry is unchanged.
5. **Path / Hold 3 insight**: losers die early (SL median peak excursion 0.45R;
   23/72 never passed 0.25R; SL median 14 bars). The 3-bar neckline hold separates
   outcomes: failed hold **9 TP vs 38 SL (81% SL)**, held **29 TP vs 34 SL**. Retest
   entries save almost nothing (of 72 SL, 56 would fill a retest and only 4 then reach
   2R). Winners also take heat (11/38 drew ≥0.5R before target). The current
   `hold3_pass` export agrees in direction: True = 35 TP / 49 SL / 16 open,
   False = 3 TP / 23 SL / 2 open.
6. **Honest bottom line**: the W/M shape is close to a coin flip at 1:2 (34.5% of
   decided vs 33.3% break-even, +4R on 128). Only wick quality and risk distance show a
   consistent, simple tilt, both weak. **No filter is proven**; the defensible moves are
   to show wick in the quality label/column, prefer 5m and treat high risk distance as a
   caution in the backtest, and pre-register at most one or two filters for
   out-of-sample validation instead of stacking in-sample winners.

---

## 6. Verification checklist

### 6.1 Detector / shared-scanner unit tests

`tests/test_chart_patterns_w_pattern.py`: **47 `def test_` functions → 52 collected
cases** after the two parametrizations (3 monotonic/flat frames; 4 middle-pivot
violations).

`tests/test_chart_patterns_local_wm.py`: 17 functions → 29 cases (28 passed, 1 skipped
when artifacts are absent). It pins both policies: the legacy oracle counts
(`LEGACY_COUNTS`, charted grades A+28/A28/B14/C2/D19), the min-span-4-with-legacy-
neckline totals, and the current improved-policy counts (197 events and the current
charted grade distribution).

Verified focused run in this tree (2026-12-19, shared box at load ~3):

```bash
cd /workspaces/Alphashri/stock-screener-ui
CI_MODE=1 PYTHONPATH=. PYTHONDONTWRITEBYTECODE=1 \
  .venv/bin/python -m pytest tests/test_chart_patterns_w_pattern.py \
  tests/test_chart_patterns_local_wm.py \
  tests/test_backtest_wm_mnq_integration.py -q -p no:cacheprovider
# 80 passed, 1 skipped, 4 failed in 144.86s
```

Per file: `test_chart_patterns_w_pattern.py` 52 passed;
`test_chart_patterns_local_wm.py` 28 passed, 1 skipped;
`test_backtest_wm_mnq_integration.py` **4 failed** (`assert trades, variant` → no W
trades). That integration file is an untracked, in-flight lane in the current worktree
(not part of this report's artifacts); its owner needs to re-check the seam against the
current policy. No report artifact or source was changed by this docs-only sync.

### 6.2 Report regeneration

```bash
cd stock-screener-ui
.venv/bin/python reports/MNQ_W_PATTERN/generate_mnq_w_report.py
# prints: wrote .../MNQ_W_PATTERN_report.html (NN KB), raw=197, charted=128, days=17, figs=128
```

(The `days=` value printed is the number of IST dates with bars, 17; charts exist on 16
of them, with none on Dec 19. The data cache under `reports/MNQ_W_PATTERN/data/` already
exists, so no network fetch is needed.)

### 6.3 Artifact consistency checks and final audit

- `events.csv`: **197 rows**, 128 with `selected_primary=True` (= `charted`); 159 rows
  have `compact_gate_pass=True` (82 W + 77 IW) and 69 have `chart_gate_pass=False`
  (27 W + 42 IW); `envelope_pass=False` on 1 row (already compact-failing).
  `outer_gate_pass=True` on 176 rows (89 W + 87 IW; descriptive — the M-symmetry rule
  applies to IW charting). `post_hold_pass=False` on 30 rows: 23 otherwise chart-eligible
  (9 W + 14 IW), 7 already blocked. Raw-only by first blocker: 38 compact, 8 IW outer,
  23 hold. `neck_overshoot` is non-zero on 18 rows. `max_gap_hours`, `envelope_pass`,
  `post_confirm_close`, `post_hold_pass`, `hold3_pass` (True 100 / False 28 charted, no
  nulls), the bracket/outcome fields, the forward stats and the quality/wick fields are
  exported for every row.
- HTML: **128 `<img>` references (128 unique), all present on disk**; 17 pills and
  **18 `<section>` elements** (17 IST day sections + the RR calendar). The outcome
  summary table matches recomputation from `events.csv` (after5/MFE/MAE as stored; all
  relevant rows non-null).
- **Final independent read-only audit of the 128-chart report: PASSED.** It verified the
  counts, the 1:2 bracket plan (**0 mismatches**), the RR CSVs against the calendar and
  events, and all figure references. Validity extremes: **max span 45**, **max gap
  2.0h**, **min paired span 4**, **max Inverse-W outer 0.234%**. It read back 8 PNGs and
  checked them against their captions, and verified the browser render: **128/128
  images loaded, 0 broken**, report width 1600 with no overflow. Adaptive heights span
  **517–1155px**. The quality formula/grade scale was recalibrated afterwards (wick term,
  A+ ≥90 / A ≥80 / B ≥65 / C ≥50); the current quality distribution and the `hold3_pass`
  splits above were re-verified directly from `events.csv` in this sync, not by a
  second independent audit.
- **Cooldown residual (honest note):** the 10-bar per-variant cooldown suppressed
  **537 candidates across full history**. In December it produced **22 pairs where the
  suppressed pattern is chartable and the keeper is not**, plus **18 cases where the
  keeper is grade D and the suppressed one is not D**. The 5m post-fix audit judged
  this deliberate de-duplication rather than material under-detection (5m charted/raw:
  W 54/69, IW 37/62). These full-history figures come from the independent audit and
  are not reproducible from the December CSVs alone; the cooldown trade-off is
  documented, not resolved.
- Metadata: `changelog/2026-12-19.md`, the `scripts/market/reports_index.py` card,
  the regenerated `reports/index.html` and `docs/WM_PATTERN_BACKTEST.md` are current
  (197 raw / 159 compact / 128 charted, adaptive height, RR calendar, IW outer 0.35%;
  0.20% is only the legacy `local_wm` parity default).
- `data/manifest.json`: 5m 13,469 bars, 15m 4,514, 30m 2,259, 60m 1,132; last bar
  2026-12-19 02:00 IST (60m 01:30).
- `figures/patterns/`: **443 files**; 128 referenced by the current HTML
  (**315 unreferenced**).

---

## 7. Open / TODO notes

1. **The generator duplicates thresholds as literals** (`0.55`, `0.0005`, `0.1`, `20`,
   `2`, `25`, `3`, inner-leg `2`, minimum span `4`, the neckline tolerance, the M-
   symmetry gate's `0.01` W-descriptive / `0.02` IW / `1.00` / `0.35`, the compact
   gate's `24` / `20` / `12` / `+2` / `48` / `4.0`, the quality weights/scales `0.35` /
   `0.30` / `0.10` / `0.10` / `0.15` / `0.80` / `1.0` / `60` / `0.50` / `0.5`, grade cuts
   `90` / `80` / `65` / `50`, wick cuts `0.40` / `0.65` and cap `49`, adaptive-height values `11.5` /
   `4.7` / `0.05` / `50` / `10.5` / dpi `110`, and the 1:2 bracket multiplier `2`; the
   RR calendar is also hard-wired to December 2026 days 1–31). It imports only
   `_min_depth_floor`. If the detector or report thresholds change, the report
   silently drifts. Import the detector constants and lift the policy thresholds (and
   the RR month parameter) into named constants.
2. **Detector vs report filter differences** (both intentional-ish but undocumented):
   the inner-leg minimum (2) and paired span minimum (4) are aligned, but the strict
   detector keeps the exact-equality span-extreme neckline while the report uses P with
   a wick tolerance; the report starts breakout search at `B2+2` while the detector
   starts at `B2`; the compact/local chart gate, quality grade and 1:2 bracket exist
   only in the report; the report's cooldown uses `_quality_key` while the detector
   ranks `depth` before symmetry. Align or document them if the two are meant to stay
   mirrors.
3. **Figure accumulation**: 443 PNGs vs 128 referenced (315 old revisions). Repo policy
   forbids deleting report artifacts, so old revisions stay. A small index/manifest of
   the current set would make that less confusing.
4. **Partial day / empty day**: Dec 19 is partial (last bar 02:00 IST) and has no
   signals; do not read the day as “no patterns occurred” until the session completes.
   Dec 12 now has one charted IW (+2R, TP), so it is no longer an empty date.
5. **Earlier review examples are no longer in the artifacts**: the 69/147-bar outer
   legs, the 78-pt undercut row, the 35/75-bar stale breakouts, the review-era bad
   Dec 1 IW `L=26964.75` layout and the `T1=26613` exceedance were overwritten when the
   report was regenerated. They are preserved only in this note and as synthetic tests.
   Do not quote them as current `events.csv` rows.
6. The external research artifacts live outside the repo
   (`/workspaces/test-rag/.agent-artifacts/w-pattern-research/`) and are not committed;
   the REPORT.md numbers above are the durable summary.
7. **Cooldown residual**: the 10-bar cooldown can suppress a chartable candidate in
   favour of a non-chartable keeper (22 December pairs) or a grade-D keeper over a
   non-D candidate (18 cases). The 5m audit judged it deliberate de-duplication;
   revisit only if the scanner's keeper ranking changes.
8. **RR calendar is a paper plan**: the 1:2 bracket assumes next-bar entry at the
   confirmation close, stop-first on ambiguous bars, no costs/slippage and open = 0R.
   The +4.00R net is not realised P&L and must not be quoted as a hit rate or edge.

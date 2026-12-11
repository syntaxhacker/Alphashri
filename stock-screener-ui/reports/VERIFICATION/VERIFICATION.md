# Independent verification — the two best wall-replay books

Reviewer: adversarial, read-only. Every number below was produced by running the
repo's own modules (`.venv/bin/python`) against `experiments/data/nifty_hist`
(162 complete-chain sessions) and `experiments/data/nifty_tape` (13 live
sessions). Scratch scripts live in `reports/VERIFICATION/work/` so each figure
can be re-derived; nothing outside this directory was modified.

Reproduce:

```bash
cd stock-screener-ui
.venv/bin/python reports/VERIFICATION/work/repro.py    # Book 1 headline
.venv/bin/python reports/VERIFICATION/work/xcheck.py   # fill cross-check vs raw USB CSVs
.venv/bin/python reports/VERIFICATION/work/diag.py     # per-trade volume / MAE
.venv/bin/python reports/VERIFICATION/work/sens.py     # one-parameter-at-a-time sensitivity
.venv/bin/python reports/VERIFICATION/work/tstop.py    # time-stop counterfactual, path DD
.venv/bin/python reports/VERIFICATION/work/placebo.py  # 3 placebos + validated exit-block clone
.venv/bin/python reports/VERIFICATION/work/stats.py    # t-stat, bootstrap CI, concentration
.venv/bin/python reports/VERIFICATION/work/prem.py     # Book 2 headline + OTM audit
.venv/bin/python reports/VERIFICATION/work/prem2.py    # all 7 premium structures
.venv/bin/python reports/VERIFICATION/work/prem3.py    # entry lag, skew split, MAE
.venv/bin/python reports/VERIFICATION/work/prem4.py    # concentration, path DD, stats
```

---

## Verdict

**Book 1 — Wall fade: PARTIALLY TRUSTWORTHY.**
The execution model is honest and I could not break it: fills are real prints
(21/21 verified against the raw contract CSVs), the signal is at bar *t* and the
fill at *t+1* (no look-ahead), the 8 exit paths use only bars ≤ *t*, the OTM/strike
rules are enforced, and the reported max DD is within 8% of the true path
drawdown. What is **not** trustworthy is the inference. The "test" half
(Nov 2025 – Mar 2026) was never a holdout: it is the objective function of 72
logged configuration trials (`metricName: "test_net"`), 72 of which were
profitable in that window, so the window cannot discriminate at all. The book is
16 trades over 16 sessions, 5 of them in train (train PF 8.27 on n=5 is not a
statistic), three trades carry 81% of the net, and dropping the top five trades
turns the book negative (PF 0.70). Test-only t = 1.61 (p ≈ 0.13). The *mechanics*
are publishable; the *PF 6.22* is an artefact of a small n and a pre-selected window.

**Book 2 — Premium strangle + HTF skew: INVALID as evidence of an edge.**
The arithmetic reproduces exactly (train 67 / +4,772 / PF 1.12; test 92 / +23,726
/ PF 1.28), and the OTM rule (`call ≥ ATM+50`, `put ≤ ATM−50`) is genuinely
enforced (0 violations in 159 trades). But the result is statistically
indistinguishable from zero (test t = 0.87, mean +₹258/trade; month-block
bootstrap 95% CI of monthly net [−₹448, +₹5,550]), it is the maximum of seven
structures tried on the same test set, and the whole test edge sits in one
direction of the skew rule: the bull half made +₹39,655 while the bear half lost
−₹15,929 — an asymmetry that is *absent* in train (+₹3,326 vs +₹1,446). That is a
regime flip, not a learned relation. On top of that the report's own prose
contradicts its own table (hardcoded numbers from an older code generation), and
`hold_to_expiry` does not hold to expiry — it exits at 15:15 with no stop.

---

## Findings

### CRITICAL

**C1 · The test set is the objective function, in all three search loops**
`scripts/wall_replay/autoresearch_loop.py:77-79`, `:92`, `:99`
`scripts/wall_replay/autoresearch_entry.py:92`, `:99`
`scripts/wall_replay/autoresearch_w2w.py:85`, `:93`

```python
jsonl.write_text(json.dumps({"type":"config","name":"fade-hold",
                             "metricName":"test_net", ... "bestDirection":"higher"}))
...
score = b["net"] if (a["pf"] >= 1.3 and a["n"] >= 10) else -1e9   # b = TEST
...
"status": "keep" if (best is None or score > best[1]) ... else "discard"
```
The train half is used only as a *gate*; the ranking metric is
`test_net` — the exact variable the report then presents as out-of-sample
evidence. `reports/WALL_REPLAY/autoresearch/autoresearch.jsonl` holds **72 logged
trials** (20 + 20 + 32 across three segments), all scored on `test_net`, all run
on one day (2026-10-31 02:59 → 10:45) — and every one of them was profitable in
test: `test_net` 4,364 → 30,562 (median 17,580, sd 6,377), `test_pf` 1.23 → 3.76,
**72/72 with test_pf > 1**. The claimed config's test net (+21,994) is at the
**76th percentile** of that distribution; 17 configs beat it. So (a) the window
was optimised over and (b) it cannot distinguish anything — it labels every
config a winner. `train_net` over the same 72 trials ranges −4,092 → +11,269
(`train_pf` 0.00 → 2.67), i.e. the discrimination lives entirely in the half that
was *not* used.

Minimal fix: score on train (`score = a["net"]`), remove every test date from the
search runner's tape, and log `n_trials`. Report test PF against the 72-config
distribution, not against 1.00.

**C2 · The claimed Book 1 config does not exist in the file the report cites**
`scripts/wall_replay/hist_fade.py:279-280` vs `scripts/wall_replay/fade_report.py:55-59`

`hist_fade.py`'s `main()` — and its own docstring `Run: .venv/bin/python
scripts/wall_replay/hist_fade.py` — builds

```python
A = {**hb.AGGR, "failed_fade": False, "wall_oi_rising": True, "hour_max": 12,
     "give": 0.2, "strike": "wall", "prox_atr": 1.25, "reject_bars": 1}
```

which is a *different book*. Running it prints:

```
TRAIN n= 14 net=+3857 PF=1.64 | TEST n= 37 net=+19744 PF=2.28 | ALL n= 51 net=+23601 PF=2.10
```

The claimed 21-trade config only exists as a literal in two report scripts
(`fade_report.py:55-59`, `fade_trades_report.py:32-34`). So the headline number is
reproducible only by running a *report* script, not the engine the claim names.
Note what the 72-trial search actually bought: test net +19,744 → +21,994
(**+11%**) while PF went 2.28 → 5.72 (**+151%**). The PF improvement is almost
entirely the trade count shrinking 37 → 16.

Minimal fix: put the config in one module (`hist_fade.FINAL`) and import it in
both report scripts; delete the stale `main()` config or make `main()` print the
claimed book.

**C3 · Book 2's report text is hardcoded and contradicts its own table**
`scripts/wall_replay/premium_report.py:232-233`, `:247-248`

The checked-in `reports/WALL_REPLAY/premium/PREMIUM_SELLING.html` table (which my
run reproduces digit-for-digit) says:

| structure | train PF | train net | test PF | test net |
|---|---|---|---|---|
| Short straddle (ATM) | 0.92 | −5,330 | 1.26 | +24,108 |
| Short strangle (walls) | 0.97 | −1,895 | 1.14 | +13,466 |

Twenty lines below it the HTML says, as literal (non-f-string) text:

> "the straddle flips from **0.83 to 1.27**; the strangle from **1.10 to 1.00**"
> "Straddle: train **−₹31,975** / test **+₹26,260**. Strangle: train **+₹30,108** / test **+₹402**."
> "No structure is positive in both halves with a stable PF."

Every one of those is wrong versus the table above it, and the last one is
factually false: `bias_strangle` (1.12 → 1.28) and `atr_straddle` (1.17 → 1.23)
are positive and stable in both halves. The prose was written against an older
engine and never regenerated.

Minimal fix: interpolate the numbers from `sa`/`sb` (as the table already does),
or delete the paragraphs. Same class of bug in Book 1 (see M6).

### HIGH

**H1 · Book 1's train half is 5 trades, and the "test" is 16 trades on 16 sessions**
`scripts/wall_replay/fade_report.py:329-334` (cards claim "70 sessions" / "92
sessions"), `:428-431`

Reproduced: `TRAIN n=5 win=3 net=+8,243 PF=8.27 DD=−1,134`, `TEST n=16 win=5
net=+21,994 PF=5.72`, `ALL n=21 win=8 net=+30,237 PF=6.22`. Train PF 8.27 is
computed from five observations (t = 1.22). The 16 test trades fall on **16
distinct sessions out of 92**, i.e. 76 of the test sessions produced no trade, so
the effective sample is 16 days of one index, not 16 independent bets. The
"162 sessions" framing in the hero (`fade_report.py:317`) overstates the evidence
by an order of magnitude.

Minimal fix: report session count, not just trade count, and drop any claim
derived from the 5-trade train half.

**H2 · Book 1's net is three trades; five trades and it is a loser**
`reports/VERIFICATION/work/stats.py`

```
all                             n=21  +30,237  PF 6.22  win 8
drop #1 (2026-01-12, +11,584)   n=20  +18,652  PF 4.22
drop top-3                      n=18   +5,842  PF 2.01
drop top-5                      n=16   -1,764  PF 0.70   <-- negative
drop best month (2026-01)       n=15  +14,111  PF 4.29
TEST only                       n=16  +21,994  PF 5.72  win 5
TEST drop #1                    n=15  +10,409  PF 3.23
TEST drop top-2                 n=14   +4,365  PF 1.94
```
Three trades = 81% of the net. The report says this itself
(`fade_report.py:373-381`, "three trades carry it") and then still headlines
PF 6.22.

**H3 · Book 1 is not statistically separable from luck at the trade level**
`reports/VERIFICATION/work/stats.py`

n=21, mean +₹1,440, sd ₹3,253, **t = 2.03** (p ≈ 0.056 two-sided). Test half:
n=16, mean +₹1,375, **t = 1.61** (p ≈ 0.13). Bootstrap (20k resamples): mean 95%
CI **[+₹222, +₹2,932]**; PF 95% CI **[1.62, 18.06]**. Session-level (16 sessions,
mean +₹1,890): t = 2.10. The PF confidence interval is 11× wide — "PF 6.22" is a
point estimate with no precision whatsoever.

**H4 · Book 2's test edge is one direction of a two-sided rule**
`scripts/wall_replay/hist_premium.py:119-122`

```python
if cfg.get("dynamic_skew"):
    if pdc2: ecfg["skew_pts"] = cfg["dynamic_skew"] if spot > pdc2 else -cfg["dynamic_skew"]
```
Split by which branch fired (`reports/VERIFICATION/work/prem4.py`):

| half | branch | n | net | PF |
|---|---|---|---|---|
| train | bull (+100) | 43 | +3,326 | 1.12 |
| train | bear (−100) | 24 | +1,446 | 1.11 |
| test | bull (+100) | 44 | **+39,655** | 2.96 |
| test | bear (−100) | 48 | **−15,929** | 0.75 |

In train the two branches are identical (PF 1.12 vs 1.11). In test one branch
makes +₹39.7k and the other loses −₹15.9k. A rule that is direction-neutral in
train and violently direction-dependent in test has not learned the HTF bias; it
met a trending test window. The claimed +₹23,726 is the sum of those two numbers,
i.e. the rule is right about the sign of the day and wrong about what to do with
it half the time. Fixed-skew controls confirm the point: skew +100 gives test
+₹12,381, skew −100 gives +₹11,232, skew 0 gives +₹13,466 (`prem3.py` §3) — i.e.
**every** skew variant is profitable in test, so the test window, not the skew,
is doing the work.

**H5 · Book 2 is not distinguishable from zero, and it is one path, not 92 bets**
`reports/VERIFICATION/work/prem4.py`

all n=159 mean +₹179 **t = 0.94**; test n=92 mean +₹258 **t = 0.87**; train n=67
mean +₹71 **t = 0.37**. All 159 trades are the same structure on the same index
over 11 months, so the honest unit is the month: 11 monthly P&Ls, mean +₹2,591,
t = 1.62, month-block bootstrap 95% CI **[−₹448, +₹5,550]** — includes zero.

**H6 · Three Book 2 trades do not enter at 09:45, and one session is 105 bars**
`scripts/wall_replay/hist_premium.py:106`, `:124`
`scripts/wall_replay/hist_batch.py:37-53`
`scripts/wall_replay/hist_convert.py:228-233`

The entry is re-tried every bar until both legs price:
```python
if pos is None and tm >= ent and i < len(rs) - 2:   # ent = 09:45
...
legs = [(k,o,s) for k,o,s in legs if _px(r,k,o) > 0]
if len(legs) < 2: continue
```
So the documented rule "entry at 09:45" is really "first bar ≥ 09:45 where both
current walls have printed". Observed entries: `09:45` ×156, **`10:36`** ×1,
**`13:30`** ×1, **`13:45`** ×1. `2025-10-21` has **105 bars starting at 13:45**
(the recorder started mid-session and the pipeline wrote a file with no gaps
marker); `chain_complete` accepts it because it only inspects the mid-session row
and `run()` only requires `len(rs) >= 60`. That trade is booked as a 5.5-hour
strangle when it is a 90-minute one (+₹443, train).

Minimal fix: `chain_complete` should require ≥ 340 bars, first bar ≤ 09:20, last
≥ 15:25, and monotone minute stamps; `run()` should require
`rs[0]["t"][11:16] <= "09:46"` before trading. Book 1 is safe here only by luck
(`hour_max=12` rejects the 13:45 session).

### MEDIUM

**M1 · Book 1's "half at the opposite wall" is not a tradable quantity**
`scripts/wall_replay/hist_fade.py:128-132`, `:158-163`

```python
pq = LOT // 2                      # 32 units
cp = costs.option_round_trip_cost(pos["entry"], p, pq)
pos.update({... "qty": LOT - pq})  # 33 units
```
NIFTY trades in lots of 65 (`options_paper/spec.py:44-53`), so 32 and 33 units are
not order sizes. Four of 21 trades take a partial and are priced as two odd-lot
exits (an extra ₹60 of brokerage each). Quantified: forcing all-or-nothing on one
lot (`partial=False`) *improves* the book — ALL +₹33,011 PF 6.70, TEST +₹24,697
PF 6.30. So the bug is conservative, but the reported P&L is for a position that
cannot be placed. Fix: model 2 lots and sell 1, or make the partial all-or-nothing.

**M2 · Book 1's `wall_bars` counter is not "3 consecutive bars"**
`scripts/wall_replay/hist_fade.py:182-189`

`top` is only updated after the `if pos: continue` at `:167-168`, so the counter
advances only on bars where the book is flat and out of cooldown. A wall that has
been top-of-book for 3 minutes is *not* the condition; the condition is "same top
wall at the last 3 tradeable observations", which after an exit (`cooldown`
default 15, `:170`) can span 18+ minutes. The docstring (`:12-13`) says "top-OI
wall for >=3 bars". Same for `wall_oi_min` / `wall_oi_rising`, which are evaluated
only on those same bars. Fix: advance the counter on every bar, before the
position check.

**M3 · Book 1's entry threshold sits below the resolution of its own spot series**
`scripts/wall_replay/hist_fade.py:239`, `scripts/wall_replay/hist_convert.py:142-157`

`prox = max(5, 1.25*atr)` and 1-minute ATR on this tape is typically 3–4 points,
so the gate is usually the hard floor of **5 points**. Observed entry distances
are 0.1–10.2 points. The parity-derived spot moves a mean of 5.53 points
(p90 12.9) between consecutive minutes, so a 5-point threshold is inside the
measurement jitter. Effective rule: "the put wall is the strike at or just below
spot". That is fine as a rule — it is just not the rule the report describes
("price within 1.25×ATR"), and the exact distance is not measurable at this
resolution. (For what it is worth, the parity spot is *not* noisier than the
broker spot on the live tape: mean |Δ| 5.53 vs 6.70 — the reconstruction is
good; the threshold is what is too fine.)

**M4 · Book 2's `hold_to_expiry` is a misnomer, and the position has no stop**
`scripts/wall_replay/hist_premium.py:141-147`

```python
if not cfg.get("hold_to_expiry"):
    ... TARGET / STOP ...
if reason is None and tm >= ex:   # ex = 15:15
    reason = "TIME"
```
With `hold_to_expiry: True` there is no target and no stop; 159/159 exits are at
15:15 with `reason == "TIME"`. "Hold to expiry" would mean holding overnight
(most sessions' `expiry` is the next day, e.g. `2025-04-01` → `2025-04-03`).
A naked short strangle is therefore carried unhedged for 5.5 hours. Rename to
`no_target_no_stop` or implement the stop the name implies.

**M5 · Book 2's drawdown is understated by 34%**
`reports/VERIFICATION/work/prem4.py`

Closed-trade DD at 15:15 marks = **−₹15,050** (as reported). Path-aware DD,
marking each trade at its worst intraday point = **−₹20,122**. Worst single
adverse mark −₹8,341 on a −₹6,059 day. Not fatal, but the headline DD is the
flattering one.

**M6 · Book 1's report carries stale config text**
`scripts/wall_replay/fade_report.py:8`, `:159`, `:324`, `:363`, `:396`, `:415-416`
`scripts/wall_replay/fade_trades_report.py:191`

The checked-in `IMPROVED.html` says, verbatim:
- `:324` "with a **15% trail**" — the config is `give=0.10` (10%).
- `:363` "60-min hold + **20% trail**" — wrong, twice.
- `:415-416` `Config: ... hour_max=11, give=0.15, ... corridor=30` — the config is
  `hour_max=12, give=0.10, corridor=0`.
- `:358` "The autoresearch loop (**20 configs**)" — 72 trials across 3 loops.
- `fade_report.py:8` (module docstring) "15% trail give-back" — 10%.
- `fade_report.py:159` (baked into the PNG title) "**24 trades** — three winners
  carry the book" — the book has 21.
- `fade_trades_report.py:191` "hold 60 min · partial at the opposite wall ·
  **20% trail**".

`reports/WALL_REPLAY/lessons.md:431` documents yet another "new final"
(`hour_max=11, give=0.15`), which is also not the config in the report. Three
different "final" configs are in circulation.

**M7 · Book 1's claimed config dict contains keys the fade engine never reads**
`scripts/wall_replay/hist_fade.py` (whole file) vs `scripts/wall_replay/hist_batch.py:31-34`

`{**hb.AGGR, ...}` includes `vol="break"`, `gex="none"`, `htf="none"`,
`vwap="none"`, `mp="none"`, `ema`, `target="wall"`, `fade_bars`. `hist_fade.run`
implements its own entry path and calls none of `batch._vol_ok`, `_htf_ok`,
`_vwap_ok`, `_mp_ok`, `_gex`, or `batch._try_entry`. So "volume at the wall" —
which `hist_batch.py:5-6` advertises as part of the config — is **not applied** to
this book. Conversely the real rule set depends on keys absent from AGGR
(`cooldown`=15 default, `prox_min`=5, `wall_bars`=3, `room`=20). The config string
in the claim is not the config that runs.

### LOW

**L1 · Lot size 65 vs 75.** Both books hardcode `LOT = 65`
(`hist_fade.py:32`, `hist_premium.py:32`), justified by the instruments master and
23 exchange prints (`options_paper/spec.py:12-16`, `:44-53`). The repo's other
options research used 75 (`spec.py:94-95`). NIFTY's lot was 75 through most of the
2025 sample window. P&L scales linearly (×1.154) and PF/DD% are invariant, so no
verdict changes — but the ₹ figures should state which lot they are in.

**L2 · Book 1's DD is closed-trade only.** `hist_batch.curve_stats:64-78` marks
only at exits. Path-aware DD is −₹1,972 vs −₹1,821 reported (+8%). Honest in
practice (I re-derived it per trade: `tstop.py`).

**L3 · Book 2 silently zeroes a missing leg.** `hist_premium.py:138`, `:152`:
`cur = _px(r,k,o) or pos["entry"][f"{k}{o}"]` → if a leg vanishes from the chain,
its P&L contribution becomes 0. Zero occurrences in this sample (checked all 159
exit bars), so it is latent, not active.

**L4 · Book 1's partial double-charges brokerage.** Splitting 65 into 32+33 turns
2 orders into 4, i.e. +₹60/trade × 4 partials = ₹240 of phantom cost.
Conservative; see M1.

**L5 · Cost schedule is slightly conservative.** `option_paper/costs.py:45-67`
with `spec.py:110` charges 0.15% STT on the sell premium; the option-sale STT
rate in force through most of the sample was 0.10%. Overstates cost — favourable
to both books.

---

## Reproduced numbers

### Book 1 — wall fade, `{**hb.AGGR, failed_fade=False, wall_oi_rising=True, hour_max=12, give=0.10, strike='wall', prox_atr=1.25, reject_bars=2, hold=60, fade_call=False, wall_oi_min=5_000_000, corridor=0, time_stop_bars=30}`

| metric | claim | my run | match |
|---|---|---|---|
| train trades | 5 | 5 | yes |
| train net | +8,243 | +8,243 | yes |
| train PF | 8.27 | 8.27 | yes |
| test trades | 16 | 16 | yes |
| test net | +21,994 | +21,994 | yes |
| test PF | 5.72 | 5.72 | yes |
| **all trades** | **21** | **21** | yes |
| **all net** | **+30,237** | **+30,237** | yes |
| **all PF** | **6.22** | **6.22** | yes |
| **max DD** | **−1,821** | **−1,821** closed / **−1,972** path-aware | yes (closed) |
| live Oct 2026 | 1 trade, +1,676 | 1 trade, +1,676 (2026-10-22 12:26 CE 22600) | yes |
| sessions traded | not stated | 16 of 162 | — |

Sensitivity (test net / test PF), one parameter at a time — the shape is *not*
fragile in net, which is why the exit mechanics are believable:

| change | test n | test net | test PF |
|---|---|---|---|
| as claimed | 16 | +21,994 | 5.72 |
| `reject_bars=1` | 31 | **+28,938** | 3.42 |
| `hold=0` (arm trail immediately) | 16 | **+4,545** | **2.06** |
| `hold=40` | 16 | +23,774 | 6.59 |
| `time_stop_bars` = none | 14 | +20,883 | 4.48 |
| `time_stop_bars=20` | 16 | +23,087 | 7.47 |
| `wall_oi_min=0` | 17 | +20,643 | 4.43 |
| `fade_call=True` | 21 | +20,475 | 3.74 |
| `hour_max=13` | 20 | +18,771 | 3.38 |
| `stop=0.10` | 16 | +21,994 | 5.72 (identical) |

Note `reject_bars=1` and `hold=40` both **beat** the claimed config, and the
hard `stop` is completely inert in test (no trade ever hit −15%; all 9 `STOP`
exits are trailing stops *in profit*, +₹35,170 total). The report labels those
"STOP", which reads as "stopped out".

### Book 2 — premium strangle, `{kind:'strangle', hold_to_expiry:True, dynamic_skew:100}`

| metric | claim | my run | match |
|---|---|---|---|
| train trades | 67 | 67 | yes |
| train net | +4,772 | +4,772 | yes |
| train PF | 1.12 | 1.12 | yes |
| test trades | 92 | 92 | yes |
| test net | +23,726 | +23,726 | yes |
| test PF | 1.28 | 1.28 | yes |
| test DD | −15,050 | −15,050 closed / **−20,122** path | yes (closed) |
| OTM rule (call ≥ ATM+50, put ≤ ATM−50) | enforced | **0 violations / 159** | yes |

All 7 structures as computed by `premium_report.STRUCTS` (the checked-in HTML
table matches this exactly): straddle 0.92→1.26, strangle 0.97→1.14, condor
0.65→0.68, bull put 0.70→0.80, bear call 0.90→0.82, **bias strangle 1.12→1.28**,
ATR straddle 1.17→1.23. Two of seven survive both halves; the claim picks the
test-net maximum.

---

## Verified correct

These are the things I tried to break and could not. They matter because they are
what makes Book 1 worth salvaging.

1. **No entry look-ahead.** Signal at bar *t*, fill at `rs[i+1]`'s close
   (`hist_fade.py:208, 218, 244, 259`). Every state read by the entry
   (`walls`, `max_pain`, `_oi`, `_oi5` at `i` and `i-5`, `atr(closes[:i+1])`,
   `closes[i-1]`) is at or before *t*. `_oi5` uses `rs[i]`/`rs[i-5]`
   (`hist_fade.py:46-48`). No future OI, wall or exit price enters the decision.
2. **Fills are real exchange prints, not forward-filled ghosts.** I matched all
   21 entry bars against the raw USB contract CSVs
   (`/media/mysyntax/LENOVO_USB_1/Archives/.../NIFTY_<K>_CE_<expiry>.csv`):
   tape close == source CSV close for **21/21** (delta 0.00), and the 1-minute
   volume delta is **> 0 at every one of the 21 entry bars and 21 exit bars**.
   No stale-quote fill. The forward fill in `hist_convert.build_chain:115-139`
   is intraday-only and never crosses a session boundary.
3. **Spot reconstruction is sound.** Put-call parity over the 5 cheapest
   straddles (`hist_convert.spot_series:142-157`) produces a series whose
   minute-to-minute jitter (mean |Δ| 5.53, p50 3.6, p99 29.4) is *better* than the
   live broker spot on the Oct-2026 tape (mean |Δ| 6.70, p50 4.8). The docstring's
   "±20–45 pts" is pessimistic.
4. **Exit logic is causal.** Trail (`hist_fade.py:106-109`) uses `best` built from
   bars ≤ *i*; opposite-wall exit uses `prev` (i−1) and `spot` (i) at `:113-118`;
   time stop only compares `held` and `fav` at *i*; EOD uses *i*'s clock. No exit
   path reads *i+1*.
5. **OTM enforcement in Book 2 is real, not just documented.**
   `hist_premium.py:78-79` (`max(cw+sk, a+50)` / `min(pw+sk, a-50)`) — audited
   all 159 trades: minimum call distance +50, minimum put distance +50, max 400,
   0 violations. Skew cannot push a leg inside the 50-point band.
6. **Costs are per-leg and not double-counted.** Each leg is priced with its own
   `option_round_trip_cost` (`hist_premium.py:153`), and for shorts `is_short=True`
   moves STT to the sell (`costs.py:56`, `:90-97`). Book 2's mean cost ₹143/trade
   on a mean credit ₹136 = 4 orders × ₹30 + STT/txn/GST; the arithmetic checks out
   by hand. Book 1's single leg is priced once (`hist_fade.py:159`) plus the
   partial (`:129`) — no shared-leg double count (the partial *over*-charges, L4).
7. **Book 1's max DD is essentially honest.** Re-marked every trade at its worst
   intraday premium: path DD −₹1,972 vs −₹1,821 reported. Only the 30-second
   `best`/stop resolution inside a bar is unmodelled.
8. **The 21-trade book is not built on the time stop.** The 8 `TIME` exits are all
   losers as booked (−₹3,090); re-running them with no time stop gives −₹1,839,
   i.e. the time stop **costs ₹1,251**, and it does cut one future winner
   (`2026-03-04T10:46`, −₹158 booked, +₹2,780 without it). Checklist answer: it
   does not *manufacture* the edge, and it is not the reason for it; it removes one
   winner out of eight.
9. **Book 2's one-bar entry lag is not the source of the edge.** Re-pricing the
   same strikes and the same 15:15 exit at the *t+1* close gives net +₹29,984 vs
   +₹28,498 — i.e. the same-bar fill is slightly *unfavourable*, not favourable.
   (It is still the wrong convention — Book 1 does it correctly — but it does not
   create the P&L.)
10. **No duplicate timestamps and no cross-day leakage** in the 162 sessions
    (checked all first/last stamps and duplicates; `hist_convert.build_chain`
    keys on `(date, minute)`).
11. **Book 1's edge is not a period-wide intraday-long bias.** A control that buys
    the ATM CE at a random 09:30–12:59 minute on *every* complete session, with
    the identical exit stack, yields **−₹80/trade** over 150 draws (mean net
    −₹12,770 on ~159 sessions; per-trade p05 −238, p95 +99).

### Placebos (the two numbers that should go in the report)

Method: I copied `hist_fade.run`'s exit block verbatim, **validated it to
reproduce all 21 official nets and exit reasons exactly (21/21)**, then
randomised only the entry bar. 600 draws each (`placebo.py`).

| placebo | mean | median | p05 | p95 | max | P(≥ +30,237) |
|---|---|---|---|---|---|---|
| P1 random bar, same strike rule (put wall) | −11,322 | −12,362 | −22,195 | +3,129 | +11,845 | 0.0017 |
| P2 random bar **inside the same geometric setup** (0 ≤ spot − put wall ≤ 1.25 ATR) | **+20,286** | +20,617 | +10,464 | +28,936 | **+35,664** | **0.030** |

Read: the *geometry* (a long ATM CE, late morning, pinned just above a big put
wall, on these 19 sessions) is worth ~₹20k of the ₹30k on its own; the
2-bar-rejection + OI-rising + max-pain-above filters add ~₹10k, which is inside
the noise band of the same setup entered at a random minute (p = 0.03, and the
placebo's best draw beats the book). The specific *timing filters* are not
demonstrably what makes the money.

---

## Clean protocol — the minimum to make the test a true holdout

The expensive part (data, fills, cost model, exit logic) is already right. Only
the *inference* needs rebuilding. Minimum viable:

1. **Wall off the test window at the runner.** In `parallel.py` (and
   `autoresearch_*`), refuse any date `>= "2025-11-01"`; only train dates + the
   live tape may be loaded. This is the whole ballgame — one guard kills C1.
2. **Score on train, not test.** `autoresearch_loop.py:92`,
   `autoresearch_entry.py:92`, `autoresearch_w2w.py:85`:
   `score = a["net"]` with the test read removed entirely. Re-derive the exit
   stack from the 70 train sessions only.
3. **Pre-register one config, then touch test once.** Write the chosen dict to
   `reports/WALL_REPLAY/hist/FINAL_CONFIG.json` plus a commit hash *before* the
   test run; one evaluation, logged with `n_trials`. Report the test result
   against the distribution of trials, not against PF 1.00.
4. **Fix the session validator** (`hist_batch.chain_complete`): require ≥ 340
   bars, first bar ≤ 09:20, last ≥ 15:25, minute stamps monotone and unique;
   drop `2025-10-21`. Then `hist_premium.run` can keep its 09:45 rule instead of
   silently becoming a 13:30 entry (H6).
5. **Make the config single-sourced.** `hist_fade.FINAL` imported by
   `fade_report.py` and `fade_trades_report.py`; make `hist_fade.main()` print
   that book so the docstring `Run:` command stops reproducing a discarded
   baseline (C2).
6. **Make the partial tradable** (2 lots → sell 1, or all-or-nothing). Then
   re-state the numbers, because the honest version is *better* (M1).
7. **Regenerate the prose from the data.** `fade_report.py:159/324/363/415-416`
   and `premium_report.py:233/247-248`: interpolate or delete. The premium report
   currently states four numbers that its own table contradicts (C3).
8. **Report the modest statistic next to the flattering one**, in the hero:
   `n`, sessions traded, top-3 concentration, drop-top-3 PF, and a bootstrap CI on
   the mean. For Book 1 that is: 21 trades / 16 sessions, 3 trades = 81% of net,
   drop-top-3 PF 2.01, mean 95% CI [+₹222, +₹2,932].
9. **For Book 2, do not publish it as a strategy.** Its test t is 0.87, its
   month-block CI includes zero, and its sign flips between halves by branch. If
   it is kept at all, keep it as a *regime note* with the bull/bear split shown —
   which is exactly what the (correct) report table already implies.

Nothing here requires re-collecting data. Items 1–3 are a day's work and would
either confirm or kill Book 1 honestly; that is the point.

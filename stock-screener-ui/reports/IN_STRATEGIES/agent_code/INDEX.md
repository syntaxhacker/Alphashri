# agent_code index — archived fleet scripts (never delete)

All scripts run on the honest engine (`/tmp/opencode_in/honest_engine.py`): market entries,
stop-before-target, gap-through stops fill at bar OPEN, no profit exit on the fill bar,
costs via `backtest/costs.py` (lot 65).

## W0 — baselines (7 concepts, all market-entry)

| file | concept | verdict |
|------|---------|---------|
| agent_W001_orb.py | W0-01 ORB market-entry — 76 variants | FAIL (best -0.024 / -0.010R) |
| agent_W002_openbias.py | W0-02 day-open bias — 93 variants | FAIL (IS +0.057 reverses OOS -0.223R) |
| agent_W003_vwap.py | W0-03 VWAP pullback — 64 variants | FAIL (best -0.20 / -0.37R) |
| agent_W004_sweep.py | W0-04 sweep-reclaim PDH/PDL — 96 variants | FAIL (best -0.214 / -0.161R) |
| agent_W005_breakout.py | W0-05 breakout-at-close — 125 variants | REJECT (-0.069 / -0.068R) |
| agent_W006_momo.py | W0-06 momentum-continuation — 108 variants | FAIL thin-gross (gross +0.25R, net -0.129 / -0.199R) |
| agent_W007_gap.py | W0-07 gap fade + continuation — 48 configs | FAIL/FAIL (both arms negative) |

## W1 — improvement (seeded from W0 lessons: cost drag)

| file | concept | verdict |
|------|---------|---------|
| agent_W107_opendrive.py | W1-07 opening-drive 15m — 132 variants | **works_thin** (IS +0.338 / OOS +0.335R, n~50, reproduced) |
| agent_W104_bn.py | W1-04 BANKNIFTY cross-instrument — 100 configs | REJECT (out of scope; excluded from ranked set) |
| agent_W102_tfscale.py | W1-02 timeframe-scaling vs cost — 24 configs | NEGATIVE (cost/R shrinks with TF; no edge emerges) |
| agent_W106_filters.py | W1-06 causal regime filters — 38 variants | WEAK (best +0.146/+0.101R but t<0.7, n~30; vol_high + with-trend additive for momentum) |
| agent_W105_session.py | W1-05 causal session map — 20 buckets | FAILED (no bucket net-positive both splits; time-of-day does not rescue either family) |
| agent_W101_momo2.py | W1-01 momentum v2 (ATR-wide stops) — 145 variants | FAILED (best -0.003/-0.101R; widening stops diluted W0's gross edge to ~0, not rescued) |
| agent_W103_expiry.py | W1-03 expiry-day structure (ORB×day-type + pin-fade) — 72 variants | works_thin **(FLAGGED)** — best ORB-E-1 +0.031/+0.084R but IS PF 0.94 with positive avgR = accounting mismatch; recovered from disk, under verification (W3-03) |

## W2 — verification / generalisation of the lead (W1-07)

| file | concept | verdict |
|------|---------|---------|
| agent_W201_robust.py | W2-01 W1-07 robustness stress-test — 17 perturbations + bootstrap | works_thin (13/17 both-positive; CI includes 0 both regimes) |
| agent_W202_oos2.py | W2-02 W1-07 third-regime (2021) + per-year — 2021 unavailable (Upstox floor ~2022; yfinance intraday limited to last 60d) | thin_regime_dependent (positive 4/5 years; pooled CI crosses 0) |
| agent_W205_exits.py | W2-05 W1-07 exit study — 14 exits, mirror loop bit-exact vs engine | works_thin (nothing beats hold-to-close; per-trade stops cut IS to +0.117) |
| agent_W204_combo.py | W2-04 W1-07 + additive filters — 6 variants (HTF trend / vol-hi / combo / gap) | works_thin (filters lift avgR but frequency loss dominates; UNFILTERED BASE wins on avgR×freq) |
| agent_W206_mtest.py | W2-06 W1-07 multiple-testing audit — 2,000 random first-bar filters + best-of-search null | **likely_false_positive** (p=0.145; 9.6% beat W1-07; Bonferroni adj 1.0; family mean still +) |
| agent_W301_raudit.py | W3-01 R-convention audit of all archived results | one_flip_3_thin_survive (only W1-07 family mixed; W2-04-E counter-trend flips to IS −0.235) |
| agent_W303_verify103.py | W3-03 W1-03 expiry accounting verification | **failed** (W1-03 is a variable-denominator artifact: IS avgR +0.031 but net −237 pts, PF_net 0.94) |

## W4 — point-economics verification

| file | concept | verdict |
|------|---------|---------|
| agent_W401_pointaudit.py | W4-01 point-economics re-audit of all candidates — points + fixed-risk R | partial (drive-15 and momo-combo net>0 both regimes; ORB E-1 dead). Also found W1-07's honest net is +252.8 pts IS, not the reported +810 |
| agent_W203_morning.py | W2-03 hold-to-close morning family — 53 variants | **failed** (0/48 both-positive; family does NOT generalise; W1-07's filters are load-bearing) |
| agent_W402_indep_engine.py | W4-02 independent from-scratch engine reproduction | mixed — fill mechanics VERIFIED; momo combo reproduced EXACTLY; drive15 IS magnitude not reproduced (fixed-stop artifact, cause identified) |
| agent_W501_holdout.py | W5-01 TRUE HOLDOUT (2024 H2) verification of both co-leads | inconclusive — drive n11 net +49.3 (t0.10), momo n4 net +102.4 (t0.9); both beat placebo, neither clears noise |
| agent_W502_mtest_momo.py | W5-02 momo-combo multiple-testing audit — 1,500 random filters + best-of-search null | **likely_false_positive** (p=0.0093 vs threshold; Bonferroni 1.0; ordinary draw in its own niche) |

## W6 — VWAP / ICT-SMC / VIX (user-requested direction)

| file | concept | verdict |
|------|---------|---------|
| agent_W602_ict.py | W6-02 ICT/SMC (sweep→MSS→order-block→FVG→breaker) — 52 variants | **FAIL** (0/52 positive even in-sample; negative in all 3 regimes; signal-mirror self-tested EXACT vs engine) |
| agent_W601_vwap.py | W6-01 VWAP family (session MR, reclaim, σ-bands, anchored, OR-confluence) — 144 variants | **FAIL** (0/144 IS-positive; gross +1572 pre-cost but 9.32pt/trade costs kill it, breakeven 0.38×; true-volume vs proxy VWAP agree) |
| agent_W603_structure.py | W6-03 swing structure & liquidity pools (fractal pivots, PDH/PDL sweeps, retests) — 12 variants | **REJECT** (0/12 both-positive; sweeps DRIFT WITH the sweep +24→+70 pts, so fades fight a real drift; swing retest IS −13,207 pts t−16.7) |
| agent_W604_vix.py | W6-04 India VIX regime integration — 9 filter variants over 3 frozen bases | **failed** (VIX separable but inert; best orb+high-VIX improves everywhere yet stays net-IS-negative and fails the random-subset null IS/OOS2; VIX-vs-ATR corr only 0.06–0.18) |

## W7 — hypothesis-test wave (from the W6-05 deep dive)

| file | concept | verdict |
|------|---------|---------|
| agent_W701_dayshape.py | W7-01 day-shape H1/H2/H7/H8/H10 — n=2155 days, 10k permutation tests | MIXED (H8 supported: hi-VIX-open range 3.09× lo, p=1e-4; H1/H2/H7 false; **H10 significantly REVERSED** p=1e-4) |
| agent_W703_sweep.py | W7-03 sweep-reclaim H5 / MSS H6 / volume-divergence H9 — 22 variants | **FAIL** (H5 reclaim does not discriminate; H6 MSS flat; **H9 descriptive CONFIRM** 64.4% vs 47.7% but untradeable — highs grind on and stop out first) |
| agent_W702_gaps.py | W7-02 gap hypotheses H3 (gap-and-go) / H4 (gap-fade+VWAP) — 5 traded variants | **FAIL** (H3 tradable IS −576 pts; H4 conditioning vacuous — 99–100% of gap days touch VWAP before 11:00). Descriptive H3 INVERTED (13% vs 74-77%) — flagged for look-ahead audit (W8-01) |

## W8 — adversarial audits of W6/W7 claims

| file | concept | verdict |
|------|---------|---------|
| agent_W801_gapaudit.py | W8-01 gap-inversion look-ahead audit + causal fade/continuation test | **FAIL** — W7-02's 13%-vs-77% finding confirmed a LOOK-AHEAD artifact (label uses rest-of-day closes); causal fade loses all 9 cells (htc IS −1594) |
| agent_W605_deepdive.py | W6-05 deep dive — anatomy of 9 archetype sessions (trend/range/high-VIX/low-VIX/expiry/gap-go/gap-fade/sweep/real-volume) | descriptive (no edge claimed; 10 testable hypotheses → `reports/IN_STRATEGIES/DEEPDIVE_DAYS.md`) |

## W3 — audits & data sourcing

| file | concept | verdict |
|------|---------|---------|
| agent_W302_datahunt.py | W3-02 pre-2022 NIFTY intraday data hunt — local caches, `alphashri.db` (read-only), installed sources | not_available (upstream floors: Upstox ~2022, yfinance 60d/730d; DB has zero candle tables; only daily 2021 exists) |
| verify_W107b.py | independent reproduction of W1-07 (in /tmp) | confirms n=52/41; true-risk R +0.274 / +0.419 |

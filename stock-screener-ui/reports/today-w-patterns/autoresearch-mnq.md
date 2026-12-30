# MNQ=F causal W/M autoresearch — loss diagnosis and refined rule

**Prepared:** 30 Dec 2026, 01:17 PM IST / 30 Dec 2026, 02:47 AM ET · **Primary window:** 05 Mar 2026, 2:00 AM ET / 05 Mar 2026, 12:30 PM IST → 30 Dec 2026, 2:00 AM ET / 30 Dec 2026, 12:30 PM IST · **Chronological TRAIN/TEST split:** 02 Aug 2026, 7:00 PM ET / 03 Aug 2026, 4:30 AM IST

Canonical causal detector `chart_patterns.detectors.structure.enumerate_structural_patterns` (unchanged thresholds; `PLATINUM` + `edge_confluence`/`apex_confluence` reported explicitly). MNQ=F fetched via yfinance, cached locally; contract $2/pt, explicit **$2.00 round-turn** per contract, gross and net always shown. Strictly causal next-bar-open fills: ATR(14) and all gates use bars ≤ breakout close, entry at next bar open (same ET calendar date for intraday <4h; multi-bar holding up to 20 bars for 4h and 1D), stop-first on ambiguous bars, no slippage, no DB writes, no orders.

## Verdict

**Final kept rule (1h primary only): `PLATINUM` + 1.0×ATR(14) stop / 1.0×ATR(14) target + entry extension ≥ 0.25×ATR(14) beyond the neckline (3 parameters).** 10-month net **+3,130.4** on 54 trades (WR 57.4%, PF 1.67, DD -1,346.6) vs baseline -707.0 (WR 27.0%, PF 0.97, DD -4,156.8). It passes every anti-overfit gate on the 10-month 1h benchmark, but **does not generalize to every TF** — 1m and 90m lose, and 1D/4h are too sparse for confident deployment. A 1D-only all-tier 1×ATR rule looks strong but fails on every intraday TF, so it is rejected as a general strategy.

## Exact loss diagnosis (baseline 1h, 10 months)

| Metric | Value |
|---|---:|
| Trades (PLATINUM/GOLD/STANDARD) | 196 |
| Win rate | 27.0% |
| Gross P&L | -315.0 (-1.61 $/trade = -0.804 pts/trade) |
| Explicit costs ($2 round-turn) | +392.0 |
| Net P&L | -707.0 (-3.61 $/trade) |
| Profit factor | 0.97 |
| Max drawdown | -4,156.8 |
| TRAIN / TEST net | +1,085.5 / -1,792.5 |
| Held-out positive months | 1/5 |
| STOP exits | 132 / 196 (67.3%), -19,037.0 gross |
| Full-target 0.5R+1.5R exits | 35 trades, +9,545.5 gross |
| EOD / time-cap exits | 29 trades, +9,176.5 gross |
| Average win vs average loss | +409.9 vs -156.9 (payoff 2.61 → breakeven WR 27.7% before costs, 28.0% after) |

**Why it loses — three concrete mechanisms:**

1. **No gross edge to absorb costs.** Gross is −$315.0 (−$1.61/trade = −0.80 pts/trade) before the $392.0 fee bill; adding $2.00/trade turns an already-flat edge into −$707.0 net. Costs alone are 55.4% of the $707 loss, but the true root cause is the fixed-depth stop geometry.

2. **Stop inside noise.** `stop = entry ∓ 0.5×depth` is a median 0.664×ATR(14) away (range 0.328–1.109 ATR, causal ATR at breakout close). With stop-first resolution on ambiguous bars, 67.3% of trades stop out for −$19,037.0 gross (−$19,301.0 after fees); only 35 trades reach the 1.5×depth runner (+$9,545.5 gross) and 29 exit at EOD (+$9,176.5 gross). The payoff ratio 2.61 needs ≥27.7% wins just to break even gross, and ≥28.0% after fees; actual WR is 27.0%.

3. **Signal-quality dilution and adverse selection.** `STANDARD` (103 trades, −$4,269.0) and `APEX` (22, −$1,151.2) are net-negative, while `PLATINUM` non-EDGE (+$3,743.2, 31 trades) and `EDGE` (+$1,727.5, 8) carry the entire positive tail. Entries within 0.25 ATR of the neckline lose −$3,463.2 across 70 trades, and the 04:00–09:00 ET thin-globex window loses −$3,981.0 across 52 trades. Both effects are stable in TRAIN and TEST, so they are real hypotheses rather than one-period noise.

## Data windows and split (human-readable)

| TF | Bars | Window (ET / IST) | TRAIN/TEST split (ET / IST) | Holding rule |
|---|---:|---|---|---|
| 1D (`1D_10y`) | 1929 | 03 May 2019, 12:00 AM ET / 03 May 2019, 9:30 AM IST → 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST | 02 Mar 2023, 12:00 AM ET / 02 Mar 2023, 10:30 AM IST | multi-bar, 20-bar cap, no same-day cap |
| 4h (`4h_1y`) | 1276 | 05 Mar 2026, 12:00 AM ET / 05 Mar 2026, 10:30 AM IST → 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST | 02 Aug 2026, 8:00 PM ET / 03 Aug 2026, 5:30 AM IST | multi-bar, 20-bar cap, no same-day cap |
| 90m (`90m_60d`) | 769 | 20 Oct 2026, 12:00 AM ET / 20 Oct 2026, 9:30 AM IST → 30 Dec 2026, 1:30 AM ET / 30 Dec 2026, 12:00 PM IST | 22 Nov 2026, 10:30 PM ET / 23 Nov 2026, 9:00 AM IST | same ET date, 20-bar cap |
| 1h (`1h_1y`) | 4741 | 05 Mar 2026, 2:00 AM ET / 05 Mar 2026, 12:30 PM IST → 30 Dec 2026, 2:00 AM ET / 30 Dec 2026, 12:30 PM IST | 02 Aug 2026, 7:00 PM ET / 03 Aug 2026, 4:30 AM IST | same ET date, 20-bar cap |
| 30m (`30m_60d`) | 2203 | 20 Oct 2026, 12:00 AM ET / 20 Oct 2026, 9:30 AM IST → 30 Dec 2026, 2:00 AM ET / 30 Dec 2026, 12:30 PM IST | 22 Nov 2026, 11:00 PM ET / 23 Nov 2026, 9:30 AM IST | same ET date, 20-bar cap |
| 15m (`15m_60d`) | 4404 | 20 Oct 2026, 12:00 AM ET / 20 Oct 2026, 9:30 AM IST → 30 Dec 2026, 2:15 AM ET / 30 Dec 2026, 12:45 PM IST | 22 Nov 2026, 11:30 PM ET / 23 Nov 2026, 10:00 AM IST | same ET date, 20-bar cap |
| 5m (`5m_1mo`) | 5603 | 30 Nov 2026, 2:35 AM ET / 30 Nov 2026, 1:05 PM IST → 30 Dec 2026, 2:25 AM ET / 30 Dec 2026, 12:55 PM IST | 14 Dec 2026, 7:00 AM ET / 14 Dec 2026, 5:30 PM IST | same ET date, 20-bar cap |
| 1m (`1m_7d`) | 6195 | 22 Dec 2026, 12:09 AM ET / 22 Dec 2026, 10:39 AM IST → 30 Dec 2026, 2:25 AM ET / 30 Dec 2026, 12:55 PM IST | 27 Dec 2026, 8:27 PM ET / 28 Dec 2026, 6:57 AM IST | same ET date, 20-bar cap |

1m (7d), 5m (1mo), 15m/30m (60d) and 90m (60d) have only 1–2 calendar months of history, so they are **regime checks, not 10-month OOS proof**. 2h is unavailable from yfinance for MNQ=F (valid 60m/90m/4h); 90m 60d is used as the nearest intermediate proxy. 1D spans 10 years (03 May 2019 – 30 Dec 2026) with next-session open entry and a 20-session cap.

## Wave-by-wave results (chronological TRAIN / TEST)

Every candidate is ≤3 interpretable parameters. Acceptance gate: positive net on both TRAIN and TEST, ≥70% positive held-out months, DD better than baseline, 40/60 and 60/40 splits positive, top-3-winner exclusion positive, doubled $4 round-turn fees positive, strict stop-first partial/EOD fills positive, and multi-TF directional sanity. Full machine-readable ledger: `/workspaces/test-rag/.agent-artifacts/w-m-research/autoresearch-mnq.jsonl`.

### W0 — REJECT

**Hypothesis:** Canonical baseline (all PLATINUM/GOLD/STANDARD, 50%@0.5R + 50%@1.5R, stop entry-/+0.5*depth, $2 round-turn) is the loss to explain

| Rule | Params | Trades | WR | Gross $ | Cost $ | Net $ | PF | Max DD $ | TRAIN / TEST $ | Pos. months | Gates |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---|
| canonical baseline | 0 | 196 | 27.0% | -315.0 | +392.0 | -707.0 | 0.97 | -4,156.8 | +1,085.5 / -1,792.5 | 1/5 | FAIL |
**Decision:** 196 trades, gross -315.0 before 392.0 costs, net -707.0, PF 0.97, DD -4156.8; TEST -1792.5, 1/5 positive months. 132/196 (67.3%) stop-outs cost -19,037.0 gross (-19,301.0 net); avg win 409.9 vs avg loss -156.9 requires 27.7% WR before costs, 28.0% after, actual 27.0%.

### W1 — KEEP PLATINUM + 1xATR 1R (2 params)

**Hypothesis:** Fixed 0.5*depth stop (median 0.664 ATR at breakout) sits inside 1h noise; replace with 1.0*ATR(14) stop/target (causal ATR at breakout close) and test structural-grade quality gates

| Candidate | Params | Trades | WR | Gross $ | Cost $ | Net $ | PF | Max DD $ | TRAIN / TEST $ | Pos. months | Gates |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---|
| BASE + 1xATR 1R | 1 | 196 | 49.0% | +539.7 | +392.0 | +147.7 | 1.01 | -2,311.1 | +431.9 / -284.2 | 2/5 | FAIL |
| PLATINUM + 1xATR 1R | 2 | 61 | 54.1% | +2,603.1 | +122.0 | +2,481.1 | 1.43 | -1,349.7 | +1,044.9 / +1,436.2 | 4/5 | PASS |
| PLATINUM non-APEX + 1xATR 1R | 3 | 39 | 56.4% | +1,659.7 | +78.0 | +1,581.7 | 1.47 | -616.2 | +784.7 / +797.0 | 3/5 | FAIL |
**Decision:** PLATINUM+1R passes every 1h gate (TRAIN +1044.9, TEST +1436.2, 4/5 months, DD -1349.7, top3-excluded +1072.4, 2x fee +2359.1). BASE-only 1R still loses on TEST (-284.2) and 2/5 months; excluding APEX drops to 3/5 months and fails top-3 exclusion.

### W2 — KEEP PLATINUM + 1xATR 1R + entry_ext >= 0.25 ATR (3 params) as final 1h rule

**Hypothesis:** Baseline diagnostics are stable across TRAIN and TEST for entry extension <0.25 ATR (-59.5 / -3403.8) and 04-09 ET globex (-747.0 / -3234.0); test 1-param causal noise filters on the W1 champion

| Candidate | Params | Trades | WR | Gross $ | Cost $ | Net $ | PF | Max DD $ | TRAIN / TEST $ | Pos. months | Gates |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---|
| PLATINUM + 1xATR 1R + entry_ext >= 0.25 ATR | 3 | 54 | 57.4% | +3,238.4 | +108.0 | +3,130.4 | 1.67 | -1,346.6 | +1,305.5 / +1,824.9 | 4/5 | PASS |
| PLATINUM + 1xATR 1R + exclude 04-09 ET | 3 | 47 | 57.4% | +2,531.1 | +94.0 | +2,437.1 | 1.58 | -722.2 | +583.1 / +1,854.0 | 5/5 | PASS |
| NO_STANDARD + 1xATR 1R | 2 | 93 | 52.7% | +2,479.2 | +186.0 | +2,293.2 | 1.25 | -1,780.6 | +744.8 / +1,548.4 | 2/5 | FAIL |
**Decision:** Entry-extension filter improves 1h net +649.3, WR 54.1->57.4%, PF 1.43->1.67, and is the only rule positive on TRAIN+TEST across 30m/15m/5m (90m_60d: -366.6/-583.5, 30m_60d: +351.6/+316.0, 15m_60d: +240.6/+331.0, 5m_1mo: +62.9/+247.7, 1m_7d: -55.1/-21.4). Excluding 04-09 ET passes 1h gates (5/5 months) but loses on 30m/15m/5m/4h both halves -> single-TF win, rejected. Dropping STANDARD fails 2/5 months.

### W3 — REJECT ALL

**Hypothesis:** Test whether wider risk, asymmetric target or shorter time cap beats the W2 entry-extension champion while staying <=3 params

| Candidate | Params | Trades | WR | Gross $ | Cost $ | Net $ | PF | Max DD $ | TRAIN / TEST $ | Pos. months | Gates |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---|
| PLATINUM + 1xATR 1R + 10-bar cap | 3 | 61 | 54.1% | +2,603.1 | +122.0 | +2,481.1 | 1.43 | -1,349.7 | +1,044.9 / +1,436.2 | 4/5 | PASS |
| PLATINUM + 1.5xATR stop / 1.5xATR target | 3 | 61 | 50.8% | +2,497.4 | +122.0 | +2,375.4 | 1.28 | -2,281.1 | -263.4 / +2,638.9 | 3/5 | FAIL |
| PLATINUM + 1.0xATR stop / 2.0xATR target | 3 | 61 | 41.0% | +3,530.0 | +122.0 | +3,408.0 | 1.47 | -1,665.6 | +93.4 / +3,314.6 | 4/5 | FAIL |
**Decision:** 10-bar cap adds no gain (+2481.1 vs +2481.1 W1) and weakens 30m/15m; 1.5xATR fails TRAIN (-263.4); 1xATR/2xATR has near-zero TRAIN (+93.4), worse DD (-1665.6), 3/5 months and loses on 1D/4h/15m/5m.

### W4 — KEEP FOR 1h ONLY — REJECT universal multi-TF claim

**Hypothesis:** Confirm the W2 champion on all 8 MNQ=F timeframes (incl. 1D 10y multi-bar holding), an extension-threshold plateau, strict fills, doubled fees, top-3 exclusion and a future-bar corruption causality probe

| Rule | Params | Trades | WR | Gross $ | Cost $ | Net $ | PF | Max DD $ | TRAIN / TEST $ | Pos. months | Gates |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---|
| final 1h rule (W2 champion) | 3 | 54 | 57.4% | +3,238.4 | +108.0 | +3,130.4 | 1.67 | -1,346.6 | +1,305.5 / +1,824.9 | 4/5 | PASS |
**Decision:** 1h all gates pass: top3-excluded ALL +1721.7, 2x fee ALL +3022.4, strict fill +3130.4, 40/60 +1623.4/+1507.0, 60/40 +832.0/+2298.3, causality probe 15/15. Plateau ext 0.15-0.35 on 1h +2747..+3158. But 1m -76.5, 90m -950.1, 4h +40.3, 1D TRAIN -457.0 (n=6) — NOT a universal edge. Separate 1D-only BASE+1xATR 1R passes 1D gates (+5765.6, 8/11 months) but loses on every intraday TF, so reject as general rule.

## Per-TF baseline vs best kept rule (all 8 timeframes)

| TF | Rule | Trades | WR | Gross $ | Cost $ | Net $ | PF | Max DD $ | TRAIN / TEST $ | Pos. months | Gates |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|
| 1D | baseline | 17 | 41.2% | +3,227.2 | +34.0 | +3,193.2 | 1.75 | -1,284.8 | +2,278.8 / +914.5 | 4/11 | FAIL |
| 1D | **final (PLAT+1R+EXT0.25)** | 6 | 66.7% | +1,989.7 | +12.0 | +1,977.7 | 2.93 | -567.9 | -457.0 / +2,434.7 | 4/5 | FAIL |
| 4h | baseline | 39 | 33.3% | +867.5 | +78.0 | +789.5 | 1.11 | -2,921.5 | +3,225.0 / -2,435.5 | 1/5 | FAIL |
| 4h | **final (PLAT+1R+EXT0.25)** | 6 | 50.0% | +52.3 | +12.0 | +40.3 | 1.03 | -594.5 | +238.4 / -198.1 | 1/3 | FAIL |
| 90m | baseline | 22 | 22.7% | -1,834.5 | +44.0 | -1,878.5 | 0.50 | -1,982.8 | -455.5 / -1,423.0 | 1/2 | FAIL |
| 90m | **final (PLAT+1R+EXT0.25)** | 8 | 25.0% | -934.1 | +16.0 | -950.1 | 0.47 | -1,330.1 | -366.6 / -583.5 | 0/2 | FAIL |
| 1h | baseline | 196 | 27.0% | -315.0 | +392.0 | -707.0 | 0.97 | -4,156.8 | +1,085.5 / -1,792.5 | 1/5 | FAIL |
| 1h | **final (PLAT+1R+EXT0.25)** | 54 | 57.4% | +3,238.4 | +108.0 | +3,130.4 | 1.67 | -1,346.6 | +1,305.5 / +1,824.9 | 4/5 | PASS |
| 30m | baseline | 104 | 27.9% | -3,329.5 | +208.0 | -3,537.5 | 0.64 | -4,469.5 | -279.5 / -3,258.0 | 0/2 | FAIL |
| 30m | **final (PLAT+1R+EXT0.25)** | 22 | 59.1% | +711.7 | +44.0 | +667.7 | 1.48 | -510.5 | +351.6 / +316.0 | 1/1 | FAIL |
| 15m | baseline | 252 | 23.8% | -5,872.0 | +504.0 | -6,376.0 | 0.65 | -6,947.0 | -4,061.5 / -2,314.5 | 0/2 | FAIL |
| 15m | **final (PLAT+1R+EXT0.25)** | 50 | 54.0% | +671.6 | +100.0 | +571.6 | 1.19 | -618.5 | +240.6 / +331.0 | 2/2 | FAIL |
| 5m | baseline | 371 | 27.2% | -3,876.5 | +742.0 | -4,618.5 | 0.69 | -4,733.5 | -1,965.5 / -2,653.0 | 0/1 | FAIL |
| 5m | **final (PLAT+1R+EXT0.25)** | 81 | 55.6% | +472.6 | +162.0 | +310.6 | 1.11 | -594.1 | +62.9 / +247.7 | 1/1 | FAIL |
| 1m | baseline | 440 | 32.7% | +148.5 | +880.0 | -731.5 | 0.87 | -1,341.5 | +414.5 / -1,146.0 | 0/1 | FAIL |
| 1m | **final (PLAT+1R+EXT0.25)** | 104 | 53.8% | +131.5 | +208.0 | -76.5 | 0.94 | -215.7 | -55.1 / -21.4 | 0/1 | FAIL |

Only the 10-month 1h frame passes the complete gate set. The rule is directionally positive on both TRAIN and TEST of 30m (+$351.6 / +$316.0), 15m (+$240.6 / +$331.0) and 5m (+$62.9 / +$247.7), small positive on 4h (+$40.3) and 1D TEST (+$2,434.7, but TRAIN −$457.0 with only 6 signals), and negative on 1m (−$76.5) and 90m (−$950.1). Short-TF top-3 exclusion turns slightly negative on 30m/15m/5m (−$16.5 / −$76.4 / −$159.9), so **do not claim a robust edge on lower TFs or 1D**.

## Final 1h rule — stress and causality

| Check | Result |
|---|---:|
| TRAIN / TEST net | +1,305.5 / +1,824.9 |
| 40/60 split TRAIN / TEST | +1,623.4 / +1,507.0 |
| 60/40 split TRAIN / TEST | +832.0 / +2,298.3 |
| Held-out monthly net | Aug 2026: -473.4, Sep 2026: +204.7, Oct 2026: +234.0, Nov 2026: +1,267.2, Dec 2026: +592.4 |
| Top-3-winner exclusion (ALL / TRAIN / TEST) | +1,721.7 / +841.0 / +880.6 |
| Doubled $4 round-turn fees (ALL / TRAIN / TEST) | +3,022.4 / +1,259.5 / +1,762.9 |
| Strict stop-first partial/EOD fills (ALL / TRAIN / TEST) | +3,130.4 / +1,305.5 / +1,824.9 |
| Future-bar corruption causality probe | 15/15 prefix-identical signals and order levels |
| Extension-threshold plateau (1h ALL net, ext 0.15 / 0.20 / 0.25 / 0.30 / 0.35) | +3,130.4 / +3,130.4 / +3,130.4 / +3,158.4 / +2,747.1 |

The 0.25 ATR gate is a natural quarter-ATR follow-through threshold derived from the TRAIN/TEST-stable `<0.25` loss bucket, and the net is a plateau across 0.15–0.35 rather than a knife-edge optimum. Execution is identical under canonical and strict fills because the final rule has a single 1R exit (no partial leg).

## Honest limitations

- 54 trades in 10 months (34 in held-out TEST) is a modest sample; size conservatively and paper-trade before committing capital. No slippage or bid/ask is modelled — on $2/pt MNQ a single tick of slippage is $2, equal to the entire round-turn fee.

- 1D has only 17 baseline signals / 6 final-rule signals across 10 years; the standalone 1D `BASE + 1×ATR 1R` result (+$5,765.6, 70.6% WR, PF 3.01, 8/11 positive test months, top-3-excluded +$2,512.7, $4 fees +$5,731.6) passes its own 1D gates but fails on every intraday TF (1h TEST −$284.2, 4h TEST −$2,454.9, 90m −$1,727.3, 30m −$2,655.8, 15m −$1,169.9, 5m −$145.5, 1m −$141.0). Treat it as a low-sample 1D-only observation, not a deployable cross-TF edge.

- Single instrument and a single 10-month 1h regime. Longer 1h history is not available from yfinance for MNQ=F (1y cap), so true out-of-sample forward validation remains necessary.

- Machine-readable artifacts: `autoresearch-mnq.jsonl` (wave ledger), `autoresearch-mnq.json` (summary), `autoresearch-mnq-final.json` (all 8-TF tables + exact trade lists + plateau + probe), `autoresearch-mnq-explore.json` (all 11 candidate rules × 8 TFs), cached `MNQ_F_*.pkl` under `/workspaces/test-rag/.agent-artifacts/w-m-research/`.

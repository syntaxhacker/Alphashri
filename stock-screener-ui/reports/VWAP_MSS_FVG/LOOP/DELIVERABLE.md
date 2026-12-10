# VWAP/MSS/FVG — final consolidated deliverable

**Bottom line: there is no validated edge.** Across the whole loop ~60 variants
were tested across 4 strategy families (MSS-FVG, ORB, VWAP reclaim, PDH/PDL sweep)
and **0 were promoted**. Every variant fails at least one gate in `STATE.md`;
the few positive mean-R readings are descriptive observations on tiny or derived
subsets, not evidence. This is a research-state summary, **not a design review** —
no A+ claim is made and no variant is promoted anywhere in this document.

## How to read this document

A positive mean R on a hand-picked or under-powered subset is a *description*, not
an edge: only a variant that passes **all six** gates on a sealed holdout may be
promoted, and none did. The "ranked / near-miss" tier below ranks by evidence
strength, not by observed mean R — a near-miss is still a failure and is never
eligible for promotion.

## Hard gate (verbatim from `STATE.md`)

> a variant is "validated" only if (a) ≥30 filtered trades on a TRUE holdout never used for derivation, (b) bootstrap 95% CI lower bound > 0 R, (c) matched-placebo permutation p < 0.05, (d) survives a second instrument/context, (e) fill honesty: no profit exit on entry-fill bar, gap-through stops fill at open, same-bar target share disclosed, (f) honest cost sweep at 0.5×/1×/2× spread. Variants failing any are recorded as negative/insufficient — never promoted.

---

## Tier 1 — Ranked / near-misses (still NOT validated)

### Strict v2 short-only filter (pre-loop L04) — UNVALIDATED, do not promote

`sl5_htf15_strict_edge_vwapon`, short only, `fvg_atr_min` 0.6009911963204518,
`cost_risk_max` 0.10009547066807306, close < VWAP at fill. Train (frozen from cut
2026-07-14, n=60): filtered **n=14, WR 85.71%, mean +0.66238 R**, CI [+0.2362,
+0.9520]. Sealed v1 holdout (same parquet/cut): filtered **n=5, WR 60%, mean
+0.14847 R**, CI **[−0.6602, +0.9511]**, permutation **p=0.3139** — `INSUFFICIENT
DATA` (n=5 < 30). Yahoo `NQ=F` OOS (18 non-overlapping sessions): unfiltered n=9
−0.1909 R; filtered **n=2 +0.9652 R**, **degenerate** bootstrap, exact p=3/36=0.083,
2× spread leaves n=1; audit `CONFIRMED WITH CAVEATS — inferential value: NONE`.
Fails (a) n, (b) CI lower, (c) p, (d) second instrument; (e) unaudited; (f) only on
the 2-trade OOS sample.

### W13 — frozen v2 on the CORRECTED NIFTY baseline — near-miss, INSUFFICIENT

Cross-context near-miss: on the corrected W12 NIFTY sample the frozen v2 filter
gives holdout **n=24, WR 54.17%, mean +0.040434 R**, CIlo −0.376893, p=0.374863,
same-bar exits 0.0, cost sweep 0.25/+0.061884 · 0.5/+0.040434 · 1.0/+0.150376
(all positive), delta vs unfiltered +0.241048 R. It still **fails gate (a)** (n=24
< 30), gate (b) CIlo < 0, gate (c) p > 0.05. The unfiltered comparator (n=77,
−0.200613 R) fails gates (b)/(c)/(f). Earlier W13 numbers from the broken
2,273-session split are **withdrawn**. Spread 0.5 pts is *assumed*, volume
provenance *unverified*. No promotion.

### W12 — corrected NIFTY baseline — FAIL (second-context check)

Pre-declared `mss5 + next_open` on 308 volume-valid sessions (of 2,273 raw), cut
2026-05-15: train n=164 +0.036083 R; holdout **n=77, WR 42.86%, mean −0.200613 R**,
CIlo −0.411593, p=0.812019, cost sweep 0.25/−0.171735 · 0.5/−0.200613 ·
1.0/−0.258370 (all negative). Supersedes the earlier broken split that left
train_n=0. Fails (b)/(c)/(f); (a)/(e) pass; (d) is this test, but the primary W04
was already NEGATIVE. No promotion.

### W14 — NIFTY structural variants — ALL FAIL / INSUFFICIENT

Four pre-registered variants on 182 sessions (127 train / 55 holdout, cut
2026-07-10), spread 0.9678 pts ASSUMED: `edge_fill` holdout n=56 **−0.487014 R**
(same-bar touch 0.625, p=0.817018); `next_open` n=61 **−0.336765 R**
(p=0.921708); `swing_buffer` n=24 **−0.214015 R** (fails gate a); `atr_high` n=33
**−0.493169 R** (p=0.986001). Every CIlo is negative, every p ≫ 0.05, every 2×
sweep negative. All FAIL, no cherry-pick, no promotion.

---

## Tier 2 — Failed / negative (every other wave, one-line numbers)

| Wave | Question | Honest verdict / one-line numbers |
|------|----------|-----------------------------------|
| **W01** | entry timing (edge / next_open / close_confirm) | INSUFFICIENT — best next_open train n=64 −0.0595 R, holdout n=22 +0.1403 R, CIlo −0.3095, p=0.1439; edge same-bar target 56.25% (artifact). |
| **W02** | alternative HTF-bias event sources | NEGATIVE — 4 variants; only mss5 (n=65 −0.2546 R) and mss_and_bos (n=35 −0.3477 R) clear n≥30, both with negative CIlo and p≫0.05. |
| **W03** | session-context filters | INSUFFICIENT — all 5 fail n≥30/CIlo/p; best vwap_extended holdout n=19 +0.1797 R, CIlo −0.2511, p=0.2020. |
| **W04** | combine next-open + HTF bias + v2 cost gate | NEGATIVE — 3 combinations; best mss5_next_open_cost holdout n=58 −0.1970 R, CIlo −0.4518, p=0.8186, 2× sweep −0.2418. |
| **W05** | causal regime filters | NEGATIVE/INSUFFICIENT — all 5 holdout means negative (atr_low −0.5344 R, atr_high −0.1140 R, no_filter −0.2968 R); slope variants n<30. |
| **W06** | second instruments ES/YM/RTY (Yahoo 1m) | INSUFFICIENT — 18 sessions each; ES n=18 −0.0807 R, YM n=18 +0.0646 R (CIlo −0.3968, p=0.2779), RTY n=13 −0.3679 R; all n<30. |
| **W07** | VWAP-as-target / reclaim | NEGATIVE — vwap_target & vwap_target_then_session structurally EMPTY (n=0, 201/201 skipped); vwap_reclaim_stop n=69 −0.3010 R, p=0.9054. |
| **W08** | stop placement | NEGATIVE — all 4 FAIL; best swing_buffer holdout n=47 −0.2299 R, CIlo −0.5253, p=0.6600; positive train means do not carry. |
| **W09** | MTF FVG confluence | NEGATIVE/INSUFFICIENT — fvg5_and_1m n=1 −1.1701 R, fvg15_and_1m n=2 −1.1076 R, fvg5_prior_bias n=48 −0.2931 R; no improvement on baseline. |
| **W10** | cached India context (Sensex / NIFTY futures) | INSUFFICIENT — Sensex n=6 +0.6018 R, CIlo −0.0728, p=0.0880, assumed spread + unit-volume VWAP; NIFTY futures jsonl has no OHLC, 0 usable bars. |
| **W11** | data-source feasibility | INSUFFICIENT for strategy — data sub-gate PASS only (NIFTY 1m 2,279 sessions; Binance BTC 111 days); no variant run. Dukascopy blocked, vendors capped. |
| **W15** | MNQ NY-RTH + MNQ/NQ independence | INSUFFICIENT — baseline n=14 −0.0286 R, v2 n=5 −0.6242 R; independence **corr 0.999779 → NOT independent**, gate (d) unmet. |
| **W16** | MNQ day-extreme targets (different strategy, R:R≠1) | INSUFFICIENT — prev_high_low n=6 −0.1373 R, running_high_low n=14 −0.0887 R, control n=14 −0.0286 R; MNQ not independent. |
| **W17** | NQ day-extreme targets (different strategy, R:R≠1) | FAIL — prev_high_low n=42 −0.6690 R, running_high_low n=66 −0.4357 R, control n=69 −0.2968 R; all p≫0.05, 2× sweeps negative. |
| **W18** | forward data collection (Yahoo 1m NQ=F / MNQ=F) | Infrastructure **PASS** (9,322 new 1m bars, 2026-11-22→11-27 UTC) but **`evidence_value: NONE`** — novelty `OVERLAP_WITH_EXISTING_OOS` with W15/W16 (2026-11-06→11-27 ET), unseen_session_count=0; not a holdout; spread unobserved (NaN). The next real test awaits 2026-11-30+ sessions. |
| **W19** | ORB (different family: NY-session opening-range breakout) | FAIL — orb15 holdout n=41 −0.066 R (p=0.716, CIlo −0.348), orb30 n=39 −0.139 R (p=0.924); orb15_no_vwap **identical to orb15** — the VWAP filter skipped 0 candidates (attribution finding). All 2× sweeps negative, gate (d) not run. |
| **W20** | VWAP reclaim / rejection (different family, no MSS/FVG event) | FAIL — reclaim_close n=40 −0.206 R (p=0.619), retest_close n=39 −0.322 R (p=0.757), reclaim_next_open n=40 −0.206 R (p=0.620); same-bar target share 11–35% (0.110 / 0.217 / 0.353), all CIlo<0, all 2× sweeps negative, gate (d) not run. |
| **W21** | PDH/PDL liquidity sweep (different family) | FAIL / INSUFFICIENT — sweep_reclaim n=31 −0.403 R (p=0.692), sweep_closebeyond n=41 −0.278 R (p=0.847), sweep_vwap_confirm n=22 −0.095 R (n<30, insufficient); all CIlo<0, all 2× sweeps negative, gate (d) not run. |

**Forward-collector honesty (W18):** the 9,322 Yahoo 1m bars appended by the
forward collector are infrastructure PASS only — `evidence_value: NONE`, because
the window overlaps W15/W16 (unseen_session_count=0) and spread is unobserved.
It is **not** a holdout and supports no strategy claim; the next real test awaits
2026-11-30+ sessions.

---

## Multi-context evidence table

| Context | Data / sessions | Key result | Verdict |
|---------|-----------------|------------|---------|
| **NQ CFD (Dukascopy, derivation feed)** | cached parquet ends 2026-09-15; v1 cut 2026-07-14 | best cell train n=60 −0.0816 R; holdout n=20 +0.1166 R, CIlo −0.2969, p=0.081; fill-honest W04 baseline n=69 −0.2968 R | NO EDGE (48/48 cells negative train) |
| **Yahoo `NQ=F` 1m** | 18 sessions 2026-11-06→11-27 (30-day ceiling; 2 chunks empty) | unfiltered n=9 −0.1909 R; v2 filtered n=2 +0.9652 R, degenerate, exact p=0.083 | INSUFFICIENT (inferential value NONE) |
| **Yahoo `MNQ=F` 1m** | 15 NY-RTH sessions | baseline n=14 −0.0286 R; v2 n=5 −0.6242 R; corr vs NQ 0.999779 | INSUFFICIENT; NOT independent |
| **Yahoo `ES=F` 1m** | 18 sessions | n=18 −0.0807 R, CIlo −0.5339, p=0.3213, 2× sweep −0.4876 | INSUFFICIENT |
| **Yahoo `YM=F` 1m** | 18 sessions | n=18 +0.0646 R, CIlo −0.3968, p=0.2779, 2× sweep +0.0181 | INSUFFICIENT (CI crosses 0, p≫0.05) |
| **Yahoo `RTY=F` 1m** | 18 sessions | n=13 −0.3679 R, CIlo −0.8935, p=0.6587 | INSUFFICIENT |
| **NIFTY 50 1m (repo cache)** | 2,279 raw sessions (2017-07-17→2026-09-25); **308 volume-valid** (≥60 in-session bars and vol>0 on ≥50%); W12/W13 cut 2026-05-15 (215/93) | baseline n=77 −0.2006 R; frozen-v2 n=24 +0.0404 R; structural (182 sessions, cut 2026-07-10) all FAIL | FAIL / near-miss below gate (a) |
| **Sensex 1m (repo cache)** | 24 sessions 2026-07-06→08-06 | n=6 +0.6018 R, CIlo −0.0728, p=0.0880; assumed spread + unit-volume VWAP | INSUFFICIENT |

## Counts

**~60 variants tested across 4 strategy families (MSS-FVG, ORB, VWAP reclaim,
PDH/PDL sweep). 0 promotions.** Selection among many variants makes any positive
reading a multiple-comparisons artifact unless it passes the gate on a sealed
holdout — none did.

---

## ADVERSARIAL / BLAME (why the positive-looking numbers are not evidence)

- **Dukascopy WAF blocked.** The derivation parquet ends 2026-09-15; later live
  Dukascopy sessions return HTTP 403/429 (Cloudflare WAF) even with
  dukascopy-node 1.51.1, alternate hosts/egresses and documented options
  (`scripts/research/duka_fetch.py`, exit 2 on 403). No genuine later OOS from the
  derivation feed was ever obtained (L05/W11).
- **Spread assumptions on non-Dukascopy sources.** ES=F, YM=F, RTY=F, NQ=F and
  MNQ=F use the *frozen, assumed* Dukascopy RTH median spread 1.1223 pts; W12/W13
  use an assumed 0.5 pts and W14 an assumed 0.9678 pts; Sensex reuses 1.1223 pts
  unchanged on a ~78,000 index. None of these feeds publishes bid/ask, so every
  cost sweep on them is a modelled assumption, not observed cost.
- **Volume provenance unverified.** NIFTY index-level volume is likely aggregated
  turnover (unverified); W10 Sensex substitutes unit volume, degrading VWAP to a
  cumulative typical-price mean. VWAP-based filters on these contexts are proxies,
  not observed traded VWAPs.
- **Same-bar fill artifact 56–62% for `edge`.** The resting `edge` fill lets the
  target be touched on the entry bar: W01 recorded a 56.25% same-bar target share
  and W14 NIFTY `edge_fill` recorded 62.5%. `next_open` cuts this to ~7% (W01) /
  14.8% (W14) — the naive `edge` positives are largely this artifact, and fill
  honesty (gate e) is why they are not promoted.
- **MNQ is not independent of NQ (corr 0.999779).** MNQ=F is the micro Nasdaq-100
  contract at 1/10 size; aligned 1m returns correlate 0.999779 with NQ=F, so
  MNQ results are not second-instrument evidence and gate (d) is unmet in
  substance (W15, inherited by W16).
- **No strategy family tested has ever cleared gates (b)+(c)+(f) simultaneously.**
  MSS-FVG (L01–W17), ORB (W19), VWAP reclaim (W20) and PDH/PDL sweep (W21) all
  produce negative CI lower bounds, placebo p ≫ 0.05 and negative 2× cost sweeps
  on the same derivation feed. Trying a fourth family did not change the outcome,
  so a fifth parameter search is not justified.

---

LOOP VERDICT: NO VALIDATED EDGE — further parameter search is not justified; next step is forward data collection or a genuinely different strategy family.

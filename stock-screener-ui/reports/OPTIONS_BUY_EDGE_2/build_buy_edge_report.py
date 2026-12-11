#!/usr/bin/env python3
"""Generator for BUY_EDGE_RESEARCH.html — consolidated wave report.

Reads the per-item artifacts written by the wave agents:
    out/<ID>_result.json   (fixed schema — see BRIEF.md)
    out/<ID>.csv           (the item's data table)
    figures/<ID>*.png      (the item's figures)
and emits ONE self-contained HTML with base64 figures (no external refs).

Every number rendered is taken from those files verbatim; nothing is invented.
Missing artifacts render as "pending" so the report is always buildable.
"""
from __future__ import annotations

import base64
import html as H
import json
import re
from pathlib import Path

import pandas as pd

HERE = Path(__file__).resolve().parent
OUT, FIG = HERE / "out", HERE / "figures"

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN, BLUE, YEL, PUR, TEAL = "#3FB950", "#F85149", "#58A6FF", "#D29922", "#A371F7", "#39D2C0"
SPINE, GRID = "#30363D", "#21262D"

ITEMS = [
    dict(id="B0", tag="break-even atlas",
         title="0. The break-even atlas — how big must the move be?",
         blurb="Measured on real premiums and real settlements: what the ATM straddle costs after "
               "spread, slippage and real NSE fees, versus what the index actually moved. The "
               "dimensionless ratio is comparable across maturities; points are not.",
         figs=["B0_breakeven.png"], csv="B0_breakeven_buckets.csv"),
    dict(id="B1", tag="premium richness", rk="win",
         title="1. When is a premium too expensive? — the richness map",
         blurb="For every one of the real cycles: what the ATM straddle cost versus what the index "
               "actually moved by expiry, sliced by every condition available at entry. Rebuilt with "
               "bounded metrics after the first attempt used an unbounded ratio.",
         figs=["B1_richness_v2.png"], csv="B1_richness_v2.csv"),
    dict(id="B2", tag="condition search v2",
         title="2. Buyer condition search, new dimensions",
         blurb="Ten dimensions that were never tested before (VRP, weekday, IV change, trend strength, "
               "breakout, gap, term structure, skew, month-end, expiry week) across four buyer structures.",
         figs=["B2_conds.png"], csv="B2_conds.csv", result="B2_conds_result.json",
         gate_override=("fail", "B2's mechanical gate reported PASS on 8 cells. §7 re-tests them and they "
                                "fail: 6 are buy_call_atm, whose unconditional mean on B2's own panel is "
                                "already +14.3 pts (long-delta drift in a rising sample), and the weekday "
                                "dimension is confounded with expiry alignment (Mon 494 / Tue 51 / Sat 1). "
                                "The agent itself flagged the top cell as 'not confirmed until holdout'.")),
    dict(id="B3", tag="buy-when-cheap",
         title="3. The “buy it only when it is cheap” rule",
         blurb="The mirror image of the proven seller edge: enter long premium only when implied vol is "
               "below what is subsequently realised. Includes the sign-flipped control.",
         figs=["B3_cheap.png", "B3_freq.png"], csv="B3_cheap.csv", result="B3_result.json",
         gate_override=("fail",
                        "The agent's mechanical gate passes 5 cells — and all five are buy_call_atm, the "
                        "directional leg. Every one has a NEGATIVE median (−76 to −107 pts) and a 42–43% "
                        "win rate, and the agent's own unconditional buy_call_atm baseline in this panel "
                        "is only +14.7 pts with 2024-2025 already at −23.1. On the volatility trades the "
                        "cheap-premium thesis fails outright: every straddle / put / strangle cell on the "
                        "cheap signals is negative except two ss_pct cells that lose in 2020-2021. What "
                        "passes is the call's long-delta drift, decomposed mechanistically in §9.")),
    dict(id="B4", tag="expansion / trend",
         title="4. Is there a state where the move beats the premium?",
         blurb="Breakouts, volatility squeezes, gaps, IV spikes, post-big-move days and trend strength — "
               "does any of them raise the realised move above the implied move by more than the premium?",
         figs=["B4_ratio.png", "B4_pnl.png"], csv="B4_trend.csv", result="B4_result.json",
         gate_override=("fail",
                        "B4's mechanical gate passes 9 cells, including the wave's only VOLATILITY-trade "
                        "passers — the squeeze and trend-up long straddles. §10 re-tests them and the pass "
                        "does not survive: the tilt is real and scale-free (squeeze clears break-even 51.0% "
                        "of the time against 45.6% unconditionally, and the cushion survives maturity and "
                        "era standardisation), but in points the trade still loses at every maturity a "
                        "buyer would choose — restricted to dte≤90 the squeeze straddle averages −134 pts "
                        "per cycle. The headline +247 pts is a >90-DTE cell that is only 14 distinct "
                        "contracts, entered 2020-2023, with zero 2024-2025 observations.")),
    dict(id="B5", tag="premium inflation",
         title="5. What actually makes premiums expensive",
         blurb="Regression attribution on log(straddle/spot) and log(IV): the effect size of every "
               "point-in-time driver, tested for sign stability across the three regimes.",
         figs=["B5_coef.png", "B5_scatter.png"], csv="B5_inflate.csv", result="B5_result.json",
         gate_kind="attribution"),
    dict(id="B6", tag="intraday timing",
         title="6. Intraday: when during the day is the premium most expensive?",
         blurb="The real 2026 intraday tape: premium decay from the open, the least-ruinous buy window, "
               "and condition splits with a first-half / second-half stability check.",
         figs=["B6_decay.png", "B6_window.png"], csv="B6_intraday.csv"),
    dict(id="B7", tag="adversarial verification", rk="win",
         title="7. Verification — what survives a hostile re-read",
         blurb="The main agent re-tested the wave's claims against the artifacts on disk: is the "
               "'good IV-rank bucket' just long-dated options, are the 'gate-passing' cells just the "
               "call's baseline drift, and is the weekday dimension even interpretable?",
         figs=["B7_rank_dte.png"], csv="B7_rank_dte.csv"),
    dict(id="B8", tag="wave-level placebo", rk="pts",
         title="8. The wave-level null — is any of this more than a coin-flip?", blurb="400 label-permutations per dimension: how many cells would clear the gate if the conditions had no information? Plus a stress test that removes the long-dated cycles from every survivor.", 
         figs=["B8_placebo.png"], csv="B8_survivors.csv"),
    dict(id="B9", tag="parity decomposition", rk="pts",
         title="9. Why the calls won and the puts lost — a parity decomposition", blurb="For the same strike, call − put is a pure DIRECTIONAL payoff (the realised move over the entry forward) and call + put IS the long straddle. Splitting every cycle this way shows the entire 'profitable option buying' result is the direction leg, and the volatility leg is a structural loss. Verified to reproduce the break-even atlas's P&L exactly.", 
         figs=["B9_parity.png"], csv="B9_buckets.csv"),
    dict(id="B10", tag="stress test of B4", rk="pts",
         title="10. The one candidate long-vol edge, stress-tested to destruction",
         blurb="B4 was the only item to report a volatility trade passing the gate — the long straddle bought in a low-ATR squeeze or an up-trend. It gets the harshest read available: within-maturity and joint (maturity × era) standardisation, the scale-free after-cost break-even rate, and a date-level permutation that respects the fact that 2,549 'cycles' are only 199 dates.",
         figs=["B10_confound.png"], csv="B10_buckets.csv", result="B10_result.json",
         gate_override=("fail",
                        "The agent's own mechanical gate passes 3 cells; this item's whole purpose is to "
                        "test them, and it reports FAIL. The squeeze tilt is real — after costs it clears "
                        "break-even 51.0% of the time against 45.6%, the cushion survives removing maturity "
                        "and era composition, and a date-level permutation puts the ratio tilt at p≈0.000 — "
                        "but it is far too small to pay for a contract a buyer would actually buy: at dte≤90 "
                        "the squeeze straddle still loses 134 points per cycle. The profitable-looking cell "
                        "is a >90-DTE bucket made of 14 distinct contracts from 2020-2023.")),
    dict(id="B11", tag="out-of-sample replication", rk="win",
         title="11. Out-of-sample test on a genuinely unseen sample (2026 intraday tape)",
         blurb="Every other item was selected on the same 2020-2025 bhavcopy, so all of them are "
               "hypotheses. This item is the only true test in the programme: a 2026 intraday option "
               "tape (96 sessions, 35,855 trades, built by a different programme) that no rule in this "
               "wave ever saw. It re-asks the two central wave-1 claims — 'long premium loses' and "
               "'expensive premium loses more' — and it settles the time-clustering objection by "
               "splitting WITHIN each session, where every session-level confound cancels exactly.",
         figs=["B11_replication.png"], csv="B11_replication.csv", result="B11_result.json",
         gate_kind="replication"),
    dict(id="B12", tag="intraday playbook (unseen tape)", rk="pts",
         title="12. An intraday buy playbook on the unseen tape — 0 of 15",
         blurb="The obvious objection to §11: maybe the losing tape trades were simply entered at the "
               "wrong time of day. So the same unseen 2026 tape is cut into fifteen entry-time × structure "
               "cells and each is bootstrapped at the date level. A second test needs no return model at "
               "all: put-call parity recovers the forward from the two mids, which measures exactly how "
               "far the index actually travelled versus the premium the straddle paid for that travel.",
         figs=["B12_playbook.png"], csv="B12_playbook.csv", result="B12_result.json"),
    dict(id="B13", tag="expiry-day gamma", rk="pts",
         title="13. Expiry day: the premium really does move — can a stop/target catch it?",
         blurb="The question the tape cannot answer (no contract on it ever reaches expiry) is answered "
               "from the bhavcopy's real per-contract OPEN/HIGH/LOW/CLOSE: how big is an ATM option's "
               "intraday excursion by days-to-expiry, and what does an honest stop/target bracket actually "
               "keep? Because the day's high and low are known but not their order, every cell is computed "
               "twice — conservative stop-first and optimistic target-first — and the truth lies between.",
         figs=["B13_gamma.png"], csv="B13_bracket.csv", result="B13_result.json"),
    dict(id="B14", tag="naked intraday with stops", rk="pts",
         title="14. Naked intraday buying with REAL stop/target paths",
         blurb="The question nobody can dodge: instead of holding to the close, what if the buyer manages "
               "the trade with a stop and a target? This is the only item that resolves the intraday path "
               "bar-by-bar from the real 1-minute option candles, so the ORDER in which the stop and the "
               "target are touched is read off the tape rather than assumed. It is also an identity test: "
               "with no bracket the position is exactly the tape's own trade, and the reconstruction "
               "reproduces the tape's published net_pts for every row kept.",
         figs=["B14_naked.png"], csv="B14_dte7.csv", result="B14_result.json"),
    dict(id="C1", tag="wave-2: pre-expiry exit of the squeeze tilt", rk="pts",
         title="15. Can the one real long-vol tilt be monetised before expiry?",
         blurb="B10 left one honest thread: the low-ATR squeeze genuinely raised the probability that the "
               "realised move beats the premium, but holding the straddle to expiry paid for it in theta. "
               "Wave 2 asks whether an earlier exit captures the cushion instead — a 4-arm × 4-horizon × "
               "3-maturity grid, evaluated on non-overlapping cycles so the same date-cannot be counted "
               "many times.",
         figs=["C1_tilt.png"], csv="C1_tilt.csv", result="C1_result.json"),
    dict(id="C2", tag="wave-2: break-even boundary", rk="ratio",
         title="16. Where exactly is the buyer's break-even boundary?",
         blurb="Turns the whole question into one dimensionless number. Every cycle is scored by "
               "be_ratio = realised / break-even-required, so maturities are comparable and points are not. "
               "This gives the unconditional buyer's break-even wedge multiplier m* (how much the cost "
               "wedge would have to shrink to make buying fair), and the conditional decile ordering that "
               "tests whether 'expensive premium' predicts a worse outcome once tenor is removed. It is "
               "also the item that caught §7's staleness bug.",
         figs=["C2_boundary.png", "C2_deciles.png"], csv="C2_boundary.csv", result="C2_result.json",
         gate_kind="attribution"),
    dict(id="C3", tag="wave-2: red team", rk="pts",
         title="17. Red team: re-select on one window, test once on the other",
         blurb="The wave's own rules are turned on the wave. Every candidate is re-selected using only a "
               "training window and then fired once at the untouched window, in both chronological "
               "directions, and the survivor count is compared with the same machinery run on random "
               "date splits that carry no information. Then the wave's own kills are applied to whatever "
               "survives, and the 2024-2025 holdout is hunted against the same permutation null.",
         figs=["C3_holdout.png"], csv="C3_holdout.csv", result="C3_result.json",
         gate_kind="adversarial"),
    dict(id="T2", tag="wave-3: gap-conditioned buyer", rk="pts",
         title="18. Does a gap day change what the buyer should pay?",
         blurb="B5 found the overnight gap among the strongest premium-inflation drivers. This item "
               "turns that attribution into a causal buyer test: bucket real cycles by the entry day's "
               "own gap (expanding percentiles over strictly-earlier cycles only), then price four long "
               "structures in every bucket across the three regimes and at 3x cost.",
         figs=["T2_gap.png"], csv="T2_cells.csv", result="T2_result.json",
         gate_override=("fail",
                        "T2's mechanical gate passes 5 cells — and every one is buy_call_atm, which is "
                        "positive in EVERY gap bucket including the smallest, so the pass is the "
                        "parity-forward / long-dated tenors drift artifact, not a gap effect (the "
                        "symmetric buy_put_atm is negative in the same buckets). On the tenor-comparable "
                        "metric the gap hypothesis instead CONFIRMS as a warning: straddle mean falls "
                        "monotonically +164.9 → +27.4 pts across |gap| quintiles, win 48.1% → 41.6%, "
                        "median be_ratio 0.970 → 0.846, and |gap| ≥ 1.5% days average −134.9 pts "
                        "(−155.3 at 3×). A gap day is precisely when you should not pay up.")),
    dict(id="T3", tag="wave-3: term-slope conditioned buyer", rk="pts",
         title="19. Does the term-structure slope gate the buyer?",
         blurb="B5 and B2 flagged term structure. This item buckets real cycles by a causal expanding "
               "percentile of the term-structure slope (two definitions) and prices four long structures "
               "per bucket in points and be_ratio, per regime and at 3x cost.",
         figs=["T3_term.png"], csv="T3_term.csv", result="T3_result.json",
         gate_override=("fail",
                        "T3's letter-of-gate passes 2 cells, both buy_call_atm — the same drift artifact "
                        "flagged in the gap item above (buy_call_atm is positive in every bucket). "
                        "Overridden per the B2 precedent. The honest reading is the volatility trade, not "
                        "the buyer: NO ladder is monotone — the flattest slope rung Q1 is the BEST rung "
                        "(buy_straddle Q1 +654 pts on n=44 vs mid-ladder Q4 +120 pts) — so the two "
                        "mechanically passing rungs are mid-ladder and the slope condition itself does "
                        "nothing. buy_put_atm (−588) and buy_strangle_1s (−360) are negative in every "
                        "bucket, and the straddle's median be_ratio never clears break-even at the "
                        "steepest slope.")),
    dict(id="T4", tag="wave-3: weekday-conditioned buyer", rk="pts",
         title="20. Is there a weekday effect on the buyer?",
         blurb="B2's weekday dimension was confounded with expiry alignment. This item re-tests it "
               "cleanly: fixed dte 1-5 × weekday, pooled weekday raw, a causal dte-adjusted pooled "
               "weekday, and month-end flags, pricing three structures and comparing raw against "
               "adjusted.",
         figs=["T4_weekday.png"], csv="T4_weekday.csv", result="T4_result.json",
         rebuild="t4",
         gate_override=("fail",
                        "T4's mechanical passers are all dte-ADJUSTED residual cells and are withdrawn: "
                        "(a) the month-end flag passes together with its own complement, which by "
                        "construction means the residual baseline drifted over the panel, not that "
                        "month-end carries an effect; (b) the two full-panel adjusted cells are dominated "
                        "by the >30-day point scale (large positive means against medians near zero); and "
                        "(c) the one clean-grid passer (put | Monday) has a NEGATIVE median at a 35% win "
                        "rate. Re-gated on the internally consistent RAW sections (fixed_dte_raw, "
                        "pooled_raw, monthend_raw_*): 0 cells pass. The raw weekday ladder is a flat "
                        "reversal of B2's supposed Tuesday edge, which confirms B2 measured the "
                        "dte/expiry-alignment confound — there is no weekday or month-end effect to trade.")),
    dict(id="T5", tag="wave-3: densified retest of B14", rk="pts", gate_kind="audit",
         title="21. Densified retest: does §14's dte 4-7 median flip survive more rows?",
         blurb="§14 found one eyebrow-raising cell on 228 rows: a tight stop/target on a long PUT at "
               "dte 4-7 flipped the median positive with a 63.6% win rate. This item re-tests exactly "
               "that cell on exactly those contracts and those four sessions, but entering at every "
               "one-minute bar instead of the tape's 57 five-minute marks. That multiplies the dte 4-7 "
               "universe by 167x (456 rows to 75,985). If the flip is a real edge it should persist; if "
               "it was small-sample noise it should evaporate. The loader is validated row-for-row "
               "against the tape before use.",
         figs=["T5_dense.png"], csv="T5_dense.csv", result="T5_result.json"),
    dict(id="D2", tag="wave-3: cross-dataset replication", rk="pts", gate_kind="audit",
         title="18. Cross-dataset replication: does B14's one near-positive cell survive an independent sample?",
         blurb="B14 left exactly one eyebrow-raising result: a tight stop/target on a long PUT at "
               "dte 4-7 flipped the MEDIAN positive on 228 rows of the 2026 tape. Before that can be "
               "said out loud, the same trade SHAPE is priced on the only independent sample in the "
               "programme, the 5-year real NSE bhavcopy (2020-04 to 2025-04). This is a pre-registered, "
               "cell-for-cell comparison of two samples of the same shape, and it states the one thing "
               "it cannot match (the tape enters intraday, the bhavcopy at the open).",
         figs=["D2_replicate.png"], csv="D2_matched.csv", result="D2_result.json"),
    dict(id="D1", tag="wave-3: family-wise multiplicity audit", rk="pts", gate_kind="audit",
         title="23. The multiplicity audit: the whole search and its null bench",
         blurb="The honest objection to everything above: thousands of cells were tried, so of course "
               "some look good. This item audits the programme itself. It recomputes the search size "
               "from every item's own JSON, harvests every candidate cell with n >= 30, and asks two "
               "questions: is the observed fraction of positive cells different from the 50% pure "
               "noise predicts, and is the single most extreme cell anywhere in the search surprising "
               "given the number of draws? It introduces no new trade.",
         figs=["D1_multiplicity.png"], csv="D1_cells.csv", result="D1_result.json"),
    dict(id="E1", tag="the wall test: buy the bounce", rk="pts",
         title="24. The wall test — does buying a bounce off the put or call wall pay?",
         blurb="The trader's most natural level story, priced honestly: read the heavy open-interest "
               "strike from the PREVIOUS session (the put wall as support, the call wall as resistance), "
               "wait for the index to reach it on the real 1-minute path, then buy the option on the "
               "bounce, the rejection or the break. Six causal wall definitions × two tolerances × four "
               "signals × three holds = 144 cells, each filled from the real recorded premium and exited "
               "at the real recorded premium or the real published settlement.",
         figs=["E1_walls.png"], csv="E1_walls.csv", result="E1_result.json",
         gate_override=("fail",
                        "E1 passes its own gate on 17 of 144 cells, and all 17 are withdrawn. Every one is "
                        "a long-CALL trade (11 put-wall bounces, 6 call-wall breaks), not one of the 17 "
                        "has a positive median, and every win rate is 34-45%; the mean that passes (+4.6 to "
                        "+19.8 pts over a 1-3 session hold) is the size of the index's own drift on a "
                        "roughly half-delta call — a right-tail profile, not a dependable edge. The "
                        "verifier recomputed the gate independently from the item's own CSV and reproduced "
                        "17/144 with 0/144 positive medians. The classic put-wall BUY-PUT trade has no "
                        "confirmed cell at all. Read together with the wall-mechanism item that follows — "
                        "the index does not actually repel at a wall — the honest conclusion is that the "
                        "wall is not the mechanism.")),
    dict(id="E2", tag="the wall test: does it repel?", rk="pts", gate_kind="audit",
         title="25. The wall test — does a heavy-OI strike actually repel the index?",
         blurb="The precondition for the whole wall story, tested without trading anything: on the real "
               "1-minute path, does the index hold at a real heavy-open-interest strike more often than "
               "at the mirror level, the matched-distance level or a random strike? If it does not, no "
               "wall-buying rule can work — and the answer is measured, not assumed.",
         figs=["E2_walls.png"], csv="E2_walls.csv", result="E2_result.json",
         hdrs=("mean lift", "base P(held)", "P(fav fwd | held)")),
    dict(id="E4", tag="the wall test: what it does to the premium", rk="ratio",
         gate_kind="attribution",
         title="26. The wall test — which wall conditions make the premium richest?",
         blurb="The buyer's other half of the question: not where the index turns, but when the premium "
               "is inflated. Every real cycle's ATM break-even ratio is conditioned on wall geometry — "
               "distance to the put and call walls, inside versus outside, the put/call OI ratio and the "
               "max-pain gap — using only the PREVIOUS session's open interest.",
         figs=["E4_inflate.png"], csv="E4_inflate.csv", result="E4_result.json",
         hdrs=("mean be_ratio", "median be_ratio", "win"), last_mode="pct"),
    dict(id="F1", tag="wave-F: does selling the far wing rescue the buyer?", rk="pts",
         title="Does selling the far wing rescue the buyer?",
         blurb="Every long-premium cell in this programme loses to the variation-risk premium. A DEBIT "
               "VERTICAL SPREAD shorts the far wing, so part of that VRP is paid back: does the spread "
               "beat the naked long ATM option (the frozen B0 panel) and does any cell pass the gate? "
               "The short wing sits a fixed w×50 points away and the payoff is capped there, so cells "
               "are comparable; each leg is priced at the real bhavcopy close when that strike traded "
               "that day, else the exchange settlement.",
         figs=["F1_fixed_width.png"], csv="F1_fixed_width.csv", result="F1_result.json",
         rebuild="f1",
         verifier_note=("Two fatal defects in the agent's original F1_spreads.py, both caught by the "
                        "verifier. (1) WIDTH CONFOUND: it defined 'width w' as the w-th listed strike "
                        "above ATM; the bhavcopy strike grid is not uniform, so the payoff cap ranged "
                        "from 50 to 1000+ points and the aggregate means were dominated by "
                        "effectively-naked wide spreads — its width-2/3 call cells printed +190..+196 "
                        "pts, above what any capped spread with that median could average. (2) PRICE "
                        "DEFECT AND IRREPRODUCIBILITY: it priced both legs off the bhavcopy close, which "
                        "is garbage for the 62% of rows that never traded that day (e.g. 8950 CE "
                        "2020-04-15, close 1573.7 vs settle 360.05), producing negative-debit 'spreads'; "
                        "an independent reimplementation disagreed IN SIGN on several cells. The "
                        "original claim of 5-12 of 18 gate passers is WITHDRAWN; out/F1_spreads.csv is "
                        "retained for the record but must not be quoted. This table is the corrected, "
                        "reproducible test.")),
    dict(id="F2", tag="wave-F: is the buyer's loss costs or the vol premium?", rk="pts",
         gate_kind="attribution",
         title="27. Is the buyer's loss the vol premium or the trading costs?",
         blurb="A buyer can lose for two reasons: the premium is too rich (structural), or the spread "
               "and fees eat a fair trade (frictional). This item prices every frozen cycle at three "
               "cost levels — mid-to-mid, real, and 3x real — so the two can be told apart, and reports "
               "the break-even wedge multiplier m* per maturity: the largest cost multiple at which the "
               "buyer still breaks even. If m* is large, cheaper trading is the fix; if the zero-cost "
               "P&L is already negative, nothing about execution helps.",
         figs=["F2_breakdown.png"], csv="F2_breakdown.csv", result="F2_result.json",
         hdrs=("mean pts @0x cost", "median pts @0x cost", "P(P&L>0)"), last_mode="pct",
         verifier_note=("Recomputed by the verifier from out/B0_breakeven.csv (15,097 rows) and reproduced "
                        "exactly: pooled mean @0x cost +118.0, at real cost +109.1, wedge+fees 8.89, "
                        "m*=13.28, P(P&L>0)=0.456. But that positive pooled mean is ENTIRELY the >90-DTE "
                        "block (+710.7 at 0x on n=4,894); pooled over dte<=90 the buyer loses 166.3 pts at "
                        "ZERO cost (-171.0 at real cost), and every band 1-3, 4-7, 8-14, 15-30 and 31-90 "
                        "is negative even with the whole cost wedge removed. The >90-DTE block — the "
                        "programme's known long-dated artifact — is already negative in 2024-2025 "
                        "(-271.0 at 0x). So for any maturity a realistic buyer uses, the loss is "
                        "STRUCTURAL: costs explain only ~11% of it. Trading cheaper cannot rescue the "
                        "buyer.")),
    dict(id="F3", tag="wave-F: 4x-sample retest of B14's flip cell", rk="pts", gate_kind="audit",
         title="28. Retest: does B14's dte 4-7 flip cell survive a 4x sample?",
         blurb="B14's one eyebrow-raising cell — a tight stop/target on a long option at dte 4-7 — was "
               "starved of data (4 sessions). Four monthly expiries exist in the 2026 panel, so this "
               "item pools them to give the flip its best-powered shot, with each contract's expiry "
               "derived from the data and every fill taken from the real 1-minute premium.",
         figs=["F3_pooled.png"], csv="F3_pooled.csv", result="F3_result.json",
         verifier_note=("The intended 4x dte-4-7 sample DOES NOT EXIST. The option panel ends 2026-09-25, "
                        "before the OCT/NOV/DEC expiries, so the derivied 'expiry' for all four tags is "
                        "the dataset end date — the item is a TENOR SWEEP on the same 2 sessions, not a "
                        "dte-4-7 replication (the expiry_date column in the table below is therefore not a "
                        "real expiry). Pooled, 0/14 cells pass (CE +5.35 but -8.22 at 3x cost; PE -24.38). "
                        "The agent gated only the pooled cells; re-gating the per-tag cells, the nearest "
                        "expiry (SEP) CE flip cell DOES pass the letter (mean +8.72, ci_lo +3.12, +4.31 "
                        "even at 3x cost, n=562) — but it is a long-CE on a 2-session window whose PE twin "
                        "is -25.8, so the CE-PE asymmetry is index DRIFT, not a vol edge. Per-tag CE means "
                        "decay with tenor (SEP +8.72, OCT +6.56, NOV +3.36, DEC +2.75). Brackets are inert "
                        "(~99% exit at 15:10), so this is an intraday hold-to-close. B14's flip remains "
                        "UNCONFIRMED.")),
    dict(id="G1", tag="wave-G: the long calendar / time spread", rk="pts",
         title="The calendar spread: does shorting the near leg rescue the buyer?",
         blurb="Every buyer structure so far has lost to the vol premium. The long calendar is the "
               "classic counter — sell the fast-decaying near leg, buy the slower far leg, and let the "
               "near leg's theta pay for the position. This item prices that time spread honestly on the "
               "real bhavcopy panel, both sides, three conditions.",
         figs=["G1_calendar.png"], csv="G1_calendar.csv", result="G1_result.json",
         rebuild="g1"),
    dict(id="G2", tag="wave-G: strike selection (ATM vs OTM)", rk="pts",
         title="Which strike? does buying OTM beat buying ATM?",
         blurb="A discretionary buyer usually does NOT buy ATM — they buy a cheaper OTM option for "
               "leverage. This item tests every fixed strike offset (ATM, then 1/2/3 steps OTM) for both "
               "sides and three conditions, with the >90-DTE artifact split out of every cell.",
         figs=["G2_strikes.png"], csv="G2_strikes.csv", result="G2_result.json",
         rebuild="g2",
         gate_override=("fail",
                        "G2's single gate passer is NOT a strike-selection edge: it is the ATM CALL "
                        "itself (offset 0) on big gap days — i.e. plain long-call index drift — and its "
                        ">90-DTE bucket is an order of magnitude larger than its dte<=90 bucket, the very "
                        "artifact this programme has already diagnosed. Not one OTM offset (1/2/3) passes "
                        "under any condition, and the put offsets are negative throughout, so there is no "
                        "strike to buy that beats ATM.")),
    dict(id="TIER", tag="consolidation: the option-buying tier list", rk="pts", gate_kind="audit",
         title="The option-buying tier list",
         blurb="The whole programme, collapsed into one ranked board. Every structure x condition cell "
               "already produced and verified anywhere in this report is harvested into a single schema "
               "and assigned a tier by a disclosed mechanical rule over cells with n>=30. The sources' "
               "own gate flags are deliberately ignored, because they are exactly the cells the "
               "programme's gate overrides already rejected; cross-structure comparison uses shares of "
               "cells, never raw point means, because point scales differ by maturity.",
         figs=["TIER_list.png"], csv="TIER_groups_structure.csv", result="TIER_result.json",
         rebuild="tier",
         empty_msg=("There is no tier-S cell to report — nothing in the entire programme both survives "
                    "3× cost and is positive in all three regimes.")),
    dict(id="H1", tag="adversarial verification: independent raw rebuild", rk="pts",
         gate_kind="adversarial",
         title="The independent check: does the central claim survive a rebuild from raw data?",
         blurb="Every number above comes from the programme's own frozen panel. This item is the red-team "
               "control: it throws that panel away and rebuilds the buyer's P&L directly from the raw "
               "bhavcopy on a different sampling rule, free to contradict the report. If the central claim "
               "is an artifact of how the panel was built, this is where it would show.",
         figs=["H1_recompute.png"], csv="H1_recompute.csv", result="H1_result.json",
         rebuild="h1", last_label="0× cost"),
    dict(id="H2", tag="adversarial verification: the seller side, rebuilt from raw", rk="pts",
         gate_kind="adversarial",
         title="The mirror check: does the programme's one positive finding survive?",
         blurb="The report's only actionable claim is the seller side — the variance-risk premium. This "
               "item is the mirror red team: it throws the frozen panel away, rebuilds the SELLER's P&L "
               "from the raw bhavcopy on a different sampling rule, and is free to contradict the report. "
               "If the seller edge is an artifact of the panel, this is where it would show.",
         figs=["H2_seller.png"], csv="H2_seller.csv", result="H2_result.json",
         rebuild="h2", last_label="0× cost"),
]

GATE_BADGE = {
    "pass": ('<span class="badge pass">GATE PASS</span>', UP),
    "fail": ('<span class="badge fail">not confirmed</span>', DN),
}


def esc(s):
    return H.escape(str(s))


def secnum(item_id: str) -> int:
    """Section number of an item == its position in ITEMS, so the prose can cross-reference
    sections by id and never goes stale when an item is inserted."""
    for i, it in enumerate(ITEMS):
        if it["id"] == item_id:
            return i
    return -1


def sec_head(it: dict, idx: int) -> str:
    """Render the section heading with the number derived from ITEMS order, stripping any
    number baked into the stored title so titles can never disagree with their position."""
    return f"{idx}. " + re.sub(r"^\s*\d+\.\s*", "", it["title"])


def img(name: str) -> str:
    f = FIG / name
    if not f.exists():
        return f'<p class="warn">figure <code>{esc(name)}</code> pending</p>'
    b64 = base64.b64encode(f.read_bytes()).decode("ascii")
    return f'<img src="data:image/png;base64,{b64}" alt="{esc(name)}">'


def load_json(name: str):
    try:
        return json.loads((OUT / name).read_text())
    except Exception:
        return None


def fmt(v, nd=2):
    if v is None or (isinstance(v, float) and v != v):
        return "&mdash;"
    try:
        return f"{float(v):+,.{nd}f}"
    except Exception:
        return esc(v)


def regime_cell(r: dict, kind: str = "pts") -> str:
    """Regimes are points for P&L cells, 0..1 win rates for richness cells, raw ratios for C2."""
    reg = r.get("regimes") or {}
    if not reg:
        return "&mdash;"
    parts = []
    for k, v in reg.items():
        if v is None:
            parts.append(f'<span title="{esc(k)}">&mdash;</span>')
            continue
        cls = "pos" if (v or 0) > 0 else "neg"
        if kind == "win":
            txt = f"{float(v)*100:.0f}%"
        elif kind == "ratio":
            txt = f"{float(v):.3f}"
        else:
            txt = fmt(v)
        parts.append(f'<span class="{cls}" title="{esc(k)}">{txt}</span>')
    return " / ".join(parts)


def results_table(best: list, kind: str = "pts", hdrs: tuple | None = None,
                  last_mode: str | None = None, empty_msg: str | None = None,
                  last_label: str | None = None) -> str:
    if not best:
        if empty_msg:
            return f'<p class="notes">{esc(empty_msg)}</p>'
        return '<p class="warn">No candidate cells reported.</p>'
    lm = last_mode or ("ratio" if kind == "ratio" else "pct")
    last_hdr = {"ratio": "ratio", "pct": "win"}.get(lm, lm)
    if hdrs and len(hdrs) == 3:
        m_hdr, md_hdr, last_hdr = hdrs
    else:
        m_hdr, md_hdr = ("mean pts", "median pts") if not hdrs else hdrs
    out = [f"<table><tr><th>cell</th><th>n</th><th>{m_hdr}</th><th>{md_hdr}</th><th>{last_hdr}</th>"
           f"<th>per regime</th><th>{last_label or '3&times; cost'}</th></tr>"]
    for r in best[:12]:
        if r.get("win") is None:
            last = "&mdash;"
        elif lm == "ratio":
            last = f"{float(r['win']):.3f}"
        else:
            last = f"{float(r['win'])*100:.1f}%"
        out.append(
            "<tr>"
            f"<td>{esc(r.get('name', '—'))}</td>"
            f"<td class=num>{int(r.get('n') or 0):,}</td>"
            f"<td class=num>{fmt(r.get('mean'))}</td>"
            f"<td class=num>{fmt(r.get('median'))}</td>"
            f"<td class=num>{last}</td>"
            f"<td class=num small>{regime_cell(r, kind)}</td>"
            f"<td class=num>{fmt(r.get('cost3x_mean'))}</td>"
            "</tr>"
        )
    out.append("</table>")
    return "\n".join(out)


def data_table(csv_name: str, sort_col: str = "mean", limit: int = 18) -> str:
    p = OUT / csv_name
    if not p.exists():
        return f'<p class="warn">data table <code>{esc(csv_name)}</code> pending</p>'
    try:
        d = pd.read_csv(p)
    except Exception as e:
        return f'<p class="warn">could not read {esc(csv_name)}: {esc(e)}</p>'
    if d.empty:
        return f'<p class="warn"><code>{esc(csv_name)}</code> is empty</p>'
    if sort_col in d.columns:
        d = d.sort_values(sort_col, ascending=False)
    d = d.head(limit)
    num_cols = {c for c in d.columns if pd.api.types.is_numeric_dtype(d[c])}
    th = "".join(f"<th>{esc(c)}</th>" for c in d.columns)
    body = []
    for _, r in d.iterrows():
        tds = []
        for c in d.columns:
            v = r[c]
            if c in num_cols:
                if c in ("n",):
                    tds.append(f"<td class=num>{int(v):,}</td>")
                elif c in ("win", "p_buyer_win", "p_ratio_gt1", "freq_pct"):
                    tds.append(f"<td class=num>{float(v)*100:.1f}%</td>" if float(v) <= 1.5 else f"<td class=num>{float(v):.1f}%</td>")
                else:
                    tds.append(f"<td class=num>{float(v):+,.2f}</td>")
            else:
                tds.append(f"<td>{esc(v)}</td>")
        body.append("<tr>" + "".join(tds) + "</tr>")
    return f"<table class=scroll><tr>{th}</tr>\n" + "\n".join(body) + "</table>"


# --- loaders that rebuild a load-bearing item FROM ITS CSV, in the builder, so a
# --- subagent rewrite of the item's result JSON cannot silently re-arm a withdrawn
# --- gate pass (the T4 churn precedent). -------------------------------------------
def _build_f1() -> dict:
    d = pd.read_csv(OUT / "F1_fixed_width.csv")
    un = d[d.condition == "unconditional"]
    cb = un[un.structure == "call_debit"].set_index("width")["mean"].round(1).tolist()
    pb = un[un.structure == "put_debit"].set_index("width")["mean"].round(1).tolist()
    npass = int(d["passes_gate"].astype(str).str.lower().eq("true").sum())
    best = []
    for _, r in d.sort_values("mean", ascending=False).head(6).iterrows():
        best.append(dict(name=f"{r.structure} w{int(r.width)} · {r.condition}", n=int(r["n"]),
                         mean=float(r["mean"]), median=float(r["median"]), win=float(r.win),
                         regimes={"2020-2021": float(r.r2020_2021), "2022-2023": float(r.r2022_2023),
                                  "2024-2025": float(r.r2024_2025)},
                         cost3x_mean=float(r.cost3x_mean)))
    return dict(
        status="ok", gate="fail", n_variants_tried=int(len(d)), best=best,
        headline=(f"NO — selling the far wing does not rescue the buyer. At a clean FIXED 50-point "
                  f"width the call-debit mean is only {cb} points for w1/w2/w3 and the put-debit mean is "
                  f"NEGATIVE at {pb}; the call side is positive only in 2020-2021 and is negative by "
                  f"2024-2025 in every width, so {npass} of {len(d)} cells pass. A spread is a smaller "
                  f"bet, not a better one."),
        notes=("Corrected test, built by the verifier and rendered from out/F1_fixed_width.csv. The "
               "short wing sits a FIXED w*50 points away and the payoff is capped at w*50, so cells are "
               "comparable; each leg is priced at the real bhavcopy close when that strike traded that "
               "day (volume>0) else the exchange settle; cycles whose implied debit is negative (a data "
               "artifact, never a real NSE arbitrage) are dropped. The agent's original F1_spreads.py "
               "used 'width = w grid steps' (cap ranged 50..1000+ pts) and priced both legs off the "
               "unreliable close, and could not be reproduced; its stated result is withdrawn and "
               "out/F1_spreads.csv must not be quoted."))


def _build_t4() -> dict:
    """Rebuilt from out/T4_weekday.csv so a subagent rewrite of T4_result.json cannot
    re-arm the withdrawn pass or restate the result (this file has been rewritten three
    times; the T4 churn precedent)."""
    d = pd.read_csv(OUT / "T4_weekday.csv")
    R = ["r_2020-2021", "r_2022-2023", "r_2024-2025"]
    ps = ((d.n >= 30) & (d.mean_pts > 0) & (d[R[0]] > 0) & (d[R[1]] > 0)
          & (d[R[2]] > 0) & (d.cost3x_mean > 0))
    raw = d[d.section.astype(str).str.contains("raw")]
    n_raw, n_raw_pass = int((raw.n >= 30).sum()), int(ps[raw.index].sum())
    best = []
    for _, x in d[d.section == "pooled_raw"].sort_values("mean_pts", ascending=False).head(6).iterrows():
        best.append(dict(name=f"{x.structure} · {x.cell}", n=int(x.n), mean=float(x.mean_pts),
                         median=float(x.median_pts), win=float(x.win),
                         regimes={r: float(x[r]) for r in R}, cost3x_mean=float(x.cost3x_mean)))
    try:
        nv = int(json.loads((OUT / "T4_result.json").read_text()).get("n_variants_tried") or len(d))
    except Exception:
        nv = int(len(d))
    return dict(status="ok", gate="fail", n_variants_tried=nv, best=best,
                headline=(f"NO weekday or month-end effect. {n_raw_pass} of {n_raw} RAW cells (n>=30) pass. "
                          f"The table below is the raw pooled weekday ladder — every row negative. The only "
                          f"mechanical passers are dte-ADJUSTED residual cells, and they give themselves "
                          f"away: the month-end flag passes together with its own complement, and the "
                          f"put/Monday residual has a NEGATIVE median. Nothing here is tradeable."),
                notes=("Rebuilt in the builder from out/T4_weekday.csv, so a subagent rewrite of "
                       "T4_result.json cannot re-arm the withdrawn pass. Fixed-dte control: weekday "
                       "occupancy is nearly deterministic at each dte, and at fixed dte the raw and "
                       "dte-adjusted ladders barely move, so B2's Tuesday grid passes were the "
                       "dte/expiry-alignment confound. The full-panel adjusted month-end cells mix "
                       "maturities, so the dte<=5 scope is the honest comparator for month-end."))


def _build_tier() -> dict:
    g = pd.read_csv(OUT / "TIER_groups_structure.csv")
    try:
        tj = json.loads((OUT / "TIER_result.json").read_text())
    except Exception:
        tj = {}
    dq = "; ".join(f"{v} &times; {k}" for k, v in (tj.get("disqualified_by_reason") or {}).items())
    return dict(
        status="ok", gate="fail", n_variants_tried=0, best=[],                 # consolidation, no new cells
        empty_msg="There is no tier-S cell to report — nothing in the entire programme both survives 3× cost and is positive in all three regimes.",
        headline=(f"The whole option-buying search, ranked. {int(tj.get('n_cells_ge30') or 0):,} cells "
                  f"have n>=30; not one earns tier S, {int((g.tier == 'A').sum())} structures reach tier A, "
                  f"and {int((g.tier == 'F').sum())} are systematically the wrong side. The "
                  f"{int(tj.get('weak_letter_passers') or 0)} cells that clear the WEAK letter test are "
                  f"every one disqualified — {dq}."),
        notes=("A consolidation, not a new experiment: every cell was already produced and verified "
               "elsewhere in this programme. Tiers are assigned by a disclosed mechanical rule over "
               "n>=30 cells — S a real cost-and-regime pass, A at least 10% of the group's cells "
               "positive NET of 3x cost, B positive on paper, C positive but dies at cost, D mostly "
               "negative, F the wrong side, X a letter passer that is then disqualified. The sources' "
               "own gate flags are deliberately NOT used, because they are exactly the cells the "
               "programme's gate overrides already rejected. Cross-structure comparison uses shares of "
               "cells (dimensionless), never raw means, because point scales differ by maturity."))


def _build_g1() -> dict:
    """Long calendar / time spread — rebuilt from out/G1_calendar.csv (churn-proof)."""
    d = pd.read_csv(OUT / "G1_calendar.csv")
    npass = int(d["passes_gate"].astype(str).str.lower().eq("true").sum())
    best = []
    for _, r in d.sort_values("mean", ascending=False).head(6).iterrows():
        best.append(dict(name=f"{r.structure} · {r.condition}", n=int(r["n"]), mean=float(r["mean"]),
                         median=float(r["median"]), win=float(r.win),
                         regimes={"2020-2021": float(r.r2020_2021), "2022-2023": float(r.r2022_2023),
                                  "2024-2025": float(r.r2024_2025)},
                         cost3x_mean=float(r.cost3x_mean)))
    worst = float(d["mean"].min()); bestm = float(d["mean"].max()); ber = d["be_ratio_median"]
    try:
        nv = int(json.loads((OUT / "G1_result.json").read_text()).get("n_variants_tried") or len(d))
    except Exception:
        nv = int(len(d))
    return dict(
        status="ok", gate="fail", n_variants_tried=nv, best=best,
        headline=(f"NO — shorting the near leg does not rescue the buyer. {npass} of {len(d)} calendar "
                  f"cells pass; every cell loses on average — even the best is {bestm:+.1f} pts and the "
                  f"worst {worst:+.1f} — and the median break-even ratio is {ber.min():.2f}–{ber.max():.2f}, "
                  f"i.e. below 1 everywhere. The calendar reaps near-term theta, but the long far leg pays "
                  f"out less than it costs — a smaller bet, not a better one."),
        notes=("Built from out/G1_calendar.csv. At entry, sell the nearest listed expiry and buy the next "
               "one, both at the entry-day ATM strike; hold to the near expiry, where the short leg settles "
               "at its published settlement and the far leg is closed at its own published settlement that "
               "day. Entry fills use the real traded close when the strike traded (volume>0) else the "
               "official settle; fees on all four events; a 3x-cost column triples the wedge AND the fees. "
               "Cycles with a missing leg or a negative implied debit are dropped and counted."))


def _build_g2() -> dict:
    """Strike-selection sweep — rebuilt from out/G2_strikes.csv (churn-proof)."""
    d = pd.read_csv(OUT / "G2_strikes.csv")
    npass = int(d["passes_gate"].astype(str).str.lower().eq("true").sum())
    u = d[(d.condition == "unconditional") & (d.side == "BUY")].sort_values(["structure", "offset"])
    best = []
    for _, r in u.iterrows():
        best.append(dict(name=f"{r.structure} off{int(r.offset)} · {r.condition}", n=int(r["n"]),
                         mean=float(r["mean"]), median=float(r["median"]), win=float(r.win),
                         regimes={"2020-2021": float(r.r2020_2021), "2022-2023": float(r.r2022_2023),
                                  "2024-2025": float(r.r2024_2025)},
                         cost3x_mean=float(r.cost3x_mean)))
    ce = u[u.structure == "CE"].set_index("offset")
    m0, m3 = float(ce.loc[0, "mean"]), float(ce.loc[3, "mean"])
    p = d[d["passes_gate"].astype(str).str.lower().eq("true")]
    ratio = (float(p.iloc[0]["mean_dte_gt90"]) / float(p.iloc[0]["mean_dte_le90"])) if len(p) and p.iloc[0]["mean_dte_le90"] else float("nan")
    try:
        nv = int(json.loads((OUT / "G2_result.json").read_text()).get("n_variants_tried") or len(d))
    except Exception:
        nv = int(len(d))
    return dict(
        status="ok", gate="fail", n_variants_tried=nv, best=best,
        headline=(f"NO OTM offset beats ATM. {npass} of {len(d)} cells pass; the sole passer is the long "
                  f"CALL at the ATM strike on big gap days — i.e. plain long-call index drift, and its "
                  f">90-DTE bucket is {ratio:.1f}x its dte<=90 bucket. On the unconditional ladder the ATM "
                  f"call mean falls from {m0:+.0f} to {m3:+.0f} points by the 3rd strike OTM, and the put "
                  f"offsets are negative throughout."),
        notes=("Built from out/G2_strikes.csv. For every frozen entry cycle, buy one option at a fixed "
               "strike offset (0 = ATM, then 1/2/3 steps of 50 points OTM) in the same listed expiry, and "
               "hold to that option's real published settlement. Entry fills use the real traded close when "
               "the strike traded (volume>0) else the official settle; a 3x-cost column triples the wedge "
               "AND the fees. The >90-DTE block is a known artifact in this programme and is reported "
               "separately for every cell, so a pass that lives only there is called out."))


def _build_h1() -> dict:
    """Independent adversarial rebuild — rendered from out/H1_recompute.csv (churn-proof).
    The programme comparator is recomputed from F2's own grid, never hardcoded."""
    d = pd.read_csv(OUT / "H1_recompute.csv")
    st = d[d.structure == "ATM straddle"]
    pool = st[st.dte_bucket.astype(str).str.contains("pooled")].iloc[0]
    gt = st[st.dte_bucket.astype(str) == ">90"].iloc[0]
    pz, pr = float(pool["mean_zero_cost"]), float(pool["mean"])
    gz, g24 = float(gt["mean_zero_cost"]), float(gt["r2024_2025"])
    f2 = pd.read_csv(OUT / "F2_breakdown.csv")
    dt = f2[f2.conditioner == "dte"]
    le = dt[~dt.dte_band.astype(str).str.contains(">90")]
    prog = float((le.n * le.mean_pnl_0x).sum() / le.n.sum())
    best = []
    for struct in ("ATM CE", "ATM PE", "ATM straddle"):
        for bk in ("dte<=90 (pooled)", ">90"):
            r = d[(d.structure == struct) & (d.dte_bucket.astype(str) == bk)]
            if not len(r):
                continue
            r = r.iloc[0]
            best.append(dict(name=f"{struct} · {bk}", n=int(r.n), mean=float(r["mean"]),
                             median=float(r["median"]), win=float(r.win),
                             regimes={"2020-2021": float(r.r2020_2021), "2022-2023": float(r.r2022_2023),
                                      "2024-2025": float(r.r2024_2025)},
                             cost3x_mean=float(r.mean_zero_cost)))
    try:
        nv = int(json.loads((OUT / "H1_result.json").read_text()).get("n_variants_tried") or len(d))
    except Exception:
        nv = int(len(d))
    return dict(
        status="ok", gate="fail", n_variants_tried=nv, best=best,
        headline=(f"CONFIRMED, not contradicted. Rebuilt independently from the raw bhavcopy (every 3rd "
                  f"session, its own ATM pick), the pooled dte<=90 ATM straddle loses {pz:+.1f} pts at ZERO "
                  f"cost (n = {int(pool.n):,}) — the programme's own panel gives {prog:+.1f}. Same sign, "
                  f"same story: every 1-7 / 8-30 / 31-90 band is negative, and the only positive is the "
                  f">90-DTE block ({gz:+.0f}, which is {g24:+.0f} in 2024-25). A red-team rebuild that was "
                  f"free to contradict the report did not."),
        notes=("Independent recompute, written to try to FALSIFY the programme's central claim, from the "
               "raw parquet (not from the programme's cached CSVs). Sample = every 3rd listed session; at "
               "each, buy the entry-day ATM CE / PE / straddle by the index close and hold to the real "
               "published settlement. Entry priced at the traded close when the strike traded (volume>0) "
               "else the official settle; fills via the frozen fee engine. The '0x cost' column removes "
               "the whole wedge and all fees; the 'mean pts' column is at real cost. Magnitude differs from "
               "the programme's panel (different session stride and ATM rule) but the SIGN does not: the "
               "buyer loses before any cost is paid. Cycles with a missing or non-positive leg are dropped "
               "and counted (see out/H1_recompute.csv)."))


def _build_h2() -> dict:
    """Seller-side adversarial rebuild — rendered from out/H2_seller.csv (churn-proof)."""
    d = pd.read_csv(OUT / "H2_seller.csv")
    def row(struct, bk):
        r = d[(d.structure == struct) & (d.dte_bucket.astype(str) == bk)]
        return r.iloc[0] if len(r) else None
    st, ce = row("ATM straddle", "dte<=90 (pooled)"), row("ATM CE", "dte<=90 (pooled)")
    gt = row("ATM straddle", ">90")
    sm, s20, s24 = float(st["mean"]), float(st.r2020_2021), float(st.r2024_2025)
    decay = 100 * (1 - s24 / s20) if s20 else float("nan")
    best = []
    for struct in ("ATM straddle", "ATM strangle", "ATM PE", "ATM CE"):
        for bk in ("dte<=90 (pooled)", ">90"):
            r = row(struct, bk)
            if r is None:
                continue
            best.append(dict(name=f"SELL {struct} · {bk}", n=int(r.n), mean=float(r["mean"]),
                             median=float(r["median"]), win=float(r.win),
                             regimes={"2020-2021": float(r.r2020_2021), "2022-2023": float(r.r2022_2023),
                                      "2024-2025": float(r.r2024_2025)},
                             cost3x_mean=float(r.mean_zero_cost)))
    gate = "pass" if (sm > 0 and s24 > 0) else "fail"
    try:
        nv = int(json.loads((OUT / "H2_result.json").read_text()).get("n_variants_tried") or len(d))
    except Exception:
        nv = int(len(d))
    return dict(
        status="ok", gate=gate, n_variants_tried=nv, best=best,
        headline=(f"CONFIRMED at real cost in dte<=90 — the seller side is the programme's one real edge. "
                  f"Selling the pooled dte<=90 ATM straddle is {sm:+.1f} pts (n = {int(st.n):,}, "
                  f"{float(st.win)*100:.0f}% win) and is still positive in 2024-25 ({s24:+.1f}), though "
                  f"decayed ~{decay:.0f}% from 2020-21 ({s20:+.1f}). It is NOT a clean variance-risk "
                  f"premium, though: the CALL leg alone loses ({float(ce['mean']):+.1f}), so the edge is "
                  f"the PUT side of a bull market, and the >90-DTE straddle loses outright "
                  f"({float(gt['mean']):+.1f})."),
        notes=("Independent recompute, written to try to FALSIFY the programme's one positive finding, from "
               "the raw parquet (not the frozen panel): every 3rd listed session, sell the entry-day ATM "
               "CE / PE / straddle / ~100-pt strangle and hold to the real published settlement, priced at "
               "the traded close when the strike traded (volume>0) else the official settle, fills via the "
               "frozen fee engine. The seller edge survives at real cost in dte<=90 and in 2024-25, but the "
               "caveats are as important as the confirmation: it is concentrated in the PUT leg, it is "
               "materially weaker in the latest regime, and it does not extend beyond ~90 days to expiry "
               "(the >90-DTE straddle loses). The 'mean pts' column is at real cost; the last column "
               "removes the whole wedge and all fees."))


# ---------------------------------------------------------------- build
seen, blocks = [], []
n_gate, n_variants, n_attr, n_repl, n_adv = 0, 0, 0, 0, 0

for idx, it in enumerate(ITEMS):
    rk = it.get("rk", "pts")
    j = load_json(it.get("result") or f"{it['id']}_result.json")
    if it.get("rebuild") == "f1":
        j = _build_f1()
    elif it.get("rebuild") == "tier":
        j = _build_tier()
    elif it.get("rebuild") == "t4":
        j = _build_t4()
    elif it.get("rebuild") == "g1":
        j = _build_g1()
    elif it.get("rebuild") == "g2":
        j = _build_g2()
    elif it.get("rebuild") == "h1":
        j = _build_h1()
    elif it.get("rebuild") == "h2":
        j = _build_h2()
    figs_html = "\n".join(img(f) for f in it["figs"])
    if j is None:
        seen.append((it["id"], it["tag"], "pending", "—", 0, "not landed yet"))
        blocks.append(f"""
<section id="{it['id']}">
<h2>{esc(sec_head(it, idx))}</h2>
<p class="blurb">{esc(it['blurb'])}</p>
<p class="warn">pending — no <code>out/{it['id']}_result.json</code> yet.</p>
</section>""")
        continue

    gate = str(j.get("gate", "fail")).lower()
    gate_raw = gate
    override = it.get("gate_override")
    if override:
        gate = override[0]
    is_attr = it.get("gate_kind") == "attribution"
    is_repl = it.get("gate_kind") == "replication"
    is_adv = it.get("gate_kind") == "adversarial"
    is_audit = it.get("gate_kind") == "audit"
    badge, colour = GATE_BADGE.get(gate, GATE_BADGE["fail"])
    seen_gate_note = ""
    if is_attr:
        if gate == "pass":
            badge = '<span class="badge pass">ATTRIBUTION PASS</span>'
        seen_gate_note = " (attribution gate: sign-stability, not a trade)"
    elif is_repl:
        if gate == "pass":
            badge = '<span class="badge pass">REPLICATED OUT-OF-SAMPLE</span>'
        else:
            badge = '<span class="badge fail">did not replicate</span>'
        seen_gate_note = " (replication gate: the 2020-25 mechanism re-tested on unseen 2026 data)"
    elif is_adv:
        if gate == "pass":
            badge = '<span class="badge pass">ROBUST SURVIVOR</span>'
        else:
            badge = '<span class="badge fail">red team: no clean survivor</span>'
        seen_gate_note = " (adversarial gate: re-selection out of sample — a survivor is an edge, a fail is a confirmation the wave found nothing robust)"
    elif is_audit:
        badge = '<span class="badge fail">AUDIT — no edge claimed</span>'
        seen_gate_note = " (this item audits the programme's own evidence; it introduces no new trade cell)"
    if gate == "pass":
        if is_attr:
            n_attr += 1
        elif is_repl:
            n_repl += 1
        elif is_adv:
            n_adv += 1
        else:
            n_gate += 1
    nv = int(j.get("n_variants_tried") or 0)
    n_variants += nv
    seen.append((it["id"], it["tag"], j.get("status", "?"), gate + seen_gate_note, nv, j.get("headline", "")))

    blocks.append(f"""
<section id="{it['id']}">
<h2>{esc(sec_head(it, idx))} {badge}</h2>
<p class="blurb">{esc(it['blurb'])}</p>
<p class="hl">{esc(j.get('headline', ''))}</p>
<div class="meta">status <b>{esc(j.get('status','?'))}</b> &nbsp;·&nbsp;
variants tried <b>{nv}</b> &nbsp;·&nbsp; gate <b style="color:{colour}">{esc(gate)}</b>
{'&nbsp;·&nbsp; <b>agent reported ' + esc(gate_raw) + '</b>' if override else ''}</div>
{'' if not override else f'<p class="warn"><b>Gate overridden by the verifier.</b> {esc(override[1])}</p>'}
{'' if not it.get('verifier_note') else f'<p class="warn"><b>Verifier correction.</b> {esc(it["verifier_note"])}</p>'}
{results_table(j.get('best') or [], rk, it.get('hdrs'), it.get('last_mode'), it.get('empty_msg'), it.get('last_label'))}
{figs_html}
<details><summary>full data table — <code>{esc(it['csv'])}</code></summary>
{data_table(it['csv'])}
</details>
<details><summary>caveats &amp; notes from the agent</summary>
<p class="notes">{esc(j.get('notes', ''))}</p>
</details>
</section>""")

board = "\n".join(
    f"<tr><td>{esc(i)}</td><td>{esc(t)}</td><td>{esc(s)}</td>"
    f"<td class=num>{esc(g)}</td><td class=num>{v:,}</td><td class=small>{esc(h)}</td></tr>"
    for i, t, s, g, v, h in seen)

_d1 = load_json("D1_result.json") or {}
_d1d = _d1.get("detail") or {}
_d1sb = (_d1d.get("sign_bench") or {}).get("mean", {})
_d1med = (_d1d.get("sign_bench") or {}).get("median", {})
_d1mz = _d1d.get("maxz") or {}
_d1K = max([int(k) for k in (_d1mz.get("by_K") or {}).keys()] or [0])
_d1emax = ((_d1mz.get("by_K") or {}).get(str(_d1K)) or {}).get("mean_max_pos")
_d2 = load_json("D2_result.json") or {}
_d2d = _d2.get("detail") or {}
try:
    _t5 = pd.read_csv(OUT / "T5_dense.csv")
    _t5f = _t5[(_t5.scope == "dte4-7") & (_t5.side == "PE")
               & (_t5.stop == 0.3) & (_t5.target == 0.3)].iloc[0]
    _t5c = dict(cells=int(len(_t5)), npos_mean=int((_t5["mean"] > 0).sum()),
                npos_med=int((_t5["median"] > 0).sum()),
                flip_n=int(_t5f["n"]), flip_mean=float(_t5f["mean"]),
                flip_median=float(_t5f["median"]), flip_win=float(_t5f["win"]))
except Exception:
    _t5c = {}

try:
    _e1w = pd.read_csv(OUT / "E1_walls.csv")
    _e1nb = _e1w[~_e1w.signal.astype(str).str.startswith("S0")]
    _e1m = ((_e1nb["n"] >= 30) & (_e1nb["mean"] > 0) & (_e1nb.cost3x_mean > 0)
            & (_e1nb.r2020_2021 > 0) & (_e1nb.r2022_2023 > 0) & (_e1nb.r2024_2025 > 0))
    _e1c = dict(cells=int(len(_e1nb)), passers=int(_e1m.sum()),
                median_pos=int((_e1nb.loc[_e1m, "median"] > 0).sum()))
except Exception:
    _e1c = {}
try:
    _e2w = pd.read_csv(OUT / "E2_walls.csv")
    _e2r = _e2w[(_e2w.wall_def == "Wmax") & (_e2w.side == "PE")
                & (_e2w.conditioner == "all") & (_e2w.regime == "pooled")].iloc[0]
    _e2c = dict(touch=float(_e2r.p_held_touch), base=float(_e2r.base_held), n=int(_e2r.n_touch))
except Exception:
    _e2c = {}

try:
    _b0 = pd.read_csv(OUT / "B0_breakeven.csv")
    _b0["_p0"] = _b0["realised_move"] - _b0["straddle"]
    _wedge = (_b0["fill"] - _b0["straddle"] + _b0["fees_pts"]).mean()
    _lt = _b0[_b0.dte <= 90]
    _f2c = dict(m0=float(_b0["_p0"].mean()), m1=float(_b0["pnl_pts"].mean()),
                m0_90=float(_lt["_p0"].mean()), m1_90=float(_lt["pnl_pts"].mean()),
                mstar=float(_b0["_p0"].mean() / _wedge), n90=int(len(_lt)))
except Exception:
    _f2c = {}

try:
    _f3 = pd.read_csv(OUT / "F3_pooled.csv")
    _f3f = _f3[(_f3.stop == 0.3) & (_f3.target == 0.3)]
    _f3p = _f3f[(_f3f.scope == "pooled") & (_f3f.side == "CE")].iloc[0]
    _f3pe = _f3f[(_f3f.scope == "pooled") & (_f3f.side == "PE")].iloc[0]
    _f3s = _f3f[(_f3f.scope == "SEP") & (_f3f.side == "CE")].iloc[0]
    _f3c = dict(pm=float(_f3p["mean"]), pc3=float(_f3p.cost3_mean), pe=float(_f3pe["mean"]),
                sepm=float(_f3s["mean"]), sepc3=float(_f3s.cost3_mean), sepci=float(_f3s.ci_lo),
                sepn=int(_f3s.n))
except Exception:
    _f3c = {}

try:
    _f1d = pd.read_csv(OUT / "F1_fixed_width.csv")
    _f1u = _f1d[_f1d.condition == "unconditional"]
    _f1c = dict(cb=[float(x) for x in _f1u[_f1u.structure == "call_debit"].sort_values("width")["mean"]],
                pb=[float(x) for x in _f1u[_f1u.structure == "put_debit"].sort_values("width")["mean"]],
                npass=int(_f1d["passes_gate"].astype(str).str.lower().eq("true").sum()),
                cells=int(len(_f1d)))
    _f1c["cb_s"] = " / ".join(f"{v:+.1f}" for v in _f1c["cb"])
    _f1c["pb_s"] = " / ".join(f"{v:+.1f}" for v in _f1c["pb"])
except Exception:
    _f1c = {}

try:
    _tg = pd.read_csv(OUT / "TIER_groups_structure.csv")
    _tj = json.loads((OUT / "TIER_result.json").read_text())
    _tierc = dict(n=int(_tj.get("n_cells_ge30") or 0), nA=int((_tg.tier == "A").sum()),
                  nF=int((_tg.tier == "F").sum()), weak=int(_tj.get("weak_letter_passers") or 0),
                  trad=int(_tj.get("tradable_passers") or 0))
except Exception:
    _tierc = {}

try:
    _g1d = pd.read_csv(OUT / "G1_calendar.csv")
    _g1c = dict(n=len(_g1d), npass=int(_g1d["passes_gate"].astype(str).str.lower().eq("true").sum()),
                best=float(_g1d["mean"].max()), ber_lo=float(_g1d["be_ratio_median"].min()),
                ber_hi=float(_g1d["be_ratio_median"].max()))
except Exception:
    _g1c = {}

try:
    _g2d = pd.read_csv(OUT / "G2_strikes.csv")
    _g2u = _g2d[(_g2d.condition == "unconditional") & (_g2d.side == "BUY")]
    _g2ce = _g2u[_g2u.structure == "CE"].set_index("offset")
    _g2c = dict(n=len(_g2d), npass=int(_g2d["passes_gate"].astype(str).str.lower().eq("true").sum()),
                m0=float(_g2ce.loc[0, "mean"]), m3=float(_g2ce.loc[3, "mean"]),
                otm_pass=int(_g2d[(_g2d.offset > 0) & (_g2d["passes_gate"].astype(str).str.lower().eq("true"))].shape[0]))
except Exception:
    _g2c = {}

try:
    _h1d = pd.read_csv(OUT / "H1_recompute.csv")
    _h1s = _h1d[(_h1d.structure == "ATM straddle") & (_h1d.dte_bucket.astype(str).str.contains("pooled"))].iloc[0]
    _h1c = dict(pz=float(_h1s.mean_zero_cost), n=int(_h1s.n))
except Exception:
    _h1c = {}

try:
    _h2d = pd.read_csv(OUT / "H2_seller.csv")
    _h2s = _h2d[(_h2d.structure == "ATM straddle") & (_h2d.dte_bucket.astype(str).str.contains("pooled"))].iloc[0]
    _h2ce = _h2d[(_h2d.structure == "ATM CE") & (_h2d.dte_bucket.astype(str).str.contains("pooled"))].iloc[0]
    _h2gt = _h2d[(_h2d.structure == "ATM straddle") & (_h2d.dte_bucket.astype(str) == ">90")].iloc[0]
    _h2r20, _h2r24 = float(_h2s.r2020_2021), float(_h2s.r2024_2025)
    _h2c = dict(mean=float(_h2s["mean"]), n=int(_h2s.n), r20=_h2r20, r24=_h2r24,
                ce=float(_h2ce["mean"]), gt=float(_h2gt["mean"]),
                decay=(100 * (1 - _h2r24 / _h2r20) if _h2r20 else float("nan")))
except Exception:
    _h2c = {}

html = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Where is option buying profitable?</title>
<style>
:root{{color-scheme:dark}}
body{{background:{BG};color:{FG};font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
margin:0;padding:32px 28px 80px;max-width:1180px}}
h1{{font-size:27px;margin:0 0 6px;letter-spacing:-.01em}}
h2{{font-size:20px;margin:44px 0 8px;padding-bottom:7px;border-bottom:1px solid {SPINE}}}
h3{{font-size:16px;margin:22px 0 6px;color:{FG}}}
p{{color:#C9D1D9;margin:9px 0}}
code{{background:#161B22;padding:1px 5px;border-radius:4px;font-size:13px;color:{BLUE}}}
.blurb{{color:{DIM};font-size:14px}}
.hl{{color:{FG};font-size:16px;background:#11161D;border-left:3px solid {BLUE};
padding:11px 15px;border-radius:0 6px 6px 0;margin:14px 0}}
.meta{{color:{DIM};font-size:13px;margin:6px 0 14px}}
.notes{{color:{DIM};font-size:13.5px;background:#11161D;padding:12px 15px;border-radius:6px}}
.warn{{color:{YEL};background:#1D1A0F;border:1px solid #3D3418;padding:9px 13px;border-radius:6px;font-size:13.5px}}
table{{border-collapse:collapse;width:100%;margin:13px 0;font-size:13.5px}}
table.scroll{{display:block;overflow-x:auto}}
th{{text-align:left;color:{DIM};font-weight:600;font-size:11.5px;text-transform:uppercase;
letter-spacing:.04em;padding:7px 10px;background:#11161D;border-bottom:1px solid {SPINE};position:sticky;top:0}}
td{{padding:7px 10px;border-bottom:1px solid {GRID}}}
td.num{{text-align:right;font-variant-numeric:tabular-nums}}
td.small,.small{{font-size:12px}}
tr:hover td{{background:#11161D}}
.pos{{color:{UP}}} .neg{{color:{DN}}}
.badge{{font-size:11px;letter-spacing:.05em;padding:3px 9px;border-radius:11px;vertical-align:middle}}
.badge.pass{{background:#0F2A18;color:{UP};border:1px solid #1F5E32}}
.badge.fail{{background:#2A1512;color:{DN};border:1px solid #5E2A24}}
img{{max-width:100%;border:1px solid {SPINE};border-radius:8px;margin:14px 0;display:block}}
details{{margin:14px 0}} summary{{cursor:pointer;color:{BLUE};font-size:13.5px}}
.kpi{{display:flex;gap:26px;flex-wrap:wrap;margin:18px 0 6px}}
.kpi div{{background:#11161D;border:1px solid {SPINE};border-radius:8px;padding:11px 17px;min-width:150px}}
.kpi b{{display:block;font-size:23px;margin-top:3px}}
</style></head><body>

<h1>Where is option buying profitable — and what makes premiums too expensive?</h1>
<p class="blurb">Real NSE data only. Five years of F&amp;O bhavcopy (2020-04-13 &rarr; 2025-04-30,
2,419,767 option rows, 263 expiries, with the real traded open/high/low/close of every contract — so an
intraday range of a real premium exists in §13) plus the real 2026 intraday option tape
(96 sessions, 35,855 trades). Every fill is the real recorded premium adjusted for
half-spread and slippage; every exit is the real published settlement level (or the real traded price at
a stop/target, §13).</p>

<div class="kpi">
  <div>items landed<b>{sum(1 for _, _, s, _, _, _ in seen if s not in ('pending', '?'))} / {len(ITEMS)}</b></div>
  <div>tradability gate passers<b>{n_gate}</b></div>
  <div>attribution gate passers<b>{n_attr}</b></div>
  <div>red-team robust survivors<b>{n_adv}</b></div>
  <div>out-of-sample replications<b>{n_repl}</b></div>
  <div>variants tried<b>{n_variants:,}</b></div>
</div>
<p class="blurb">The gates are different things. The <b>tradability gate</b> asks whether a condition
makes a long-premium position profitable after real costs in all three regimes — that is the number that
answers the title question. The <b>attribution gate</b> (&sect;{secnum('B5')}, &sect;{secnum('C2')},
&sect;{secnum('E4')}, &sect;{secnum('F2')}) asks only whether a premium-inflation driver keeps its sign
across regimes; it trades nothing and cannot be counted as an edge. The <b>red-team gate</b>
(&sect;{secnum('C3')}) turns the wave's own rules on the wave — re-select out of sample and see what
survives — and it is run again straight on the raw data in &sect;{secnum('H1')} and &sect;{secnum('H2')},
which rebuild the buyer's and the seller's P&amp;L with the frozen panel thrown away, free to contradict
this report. The <b>replication gate</b> (&sect;{secnum('B11')}) is not a profit claim at all: it asks
whether the wave's central mechanism re-appears on the one sample no rule in this wave ever saw. And <b>six audit</b> items
(&sect;{secnum('T5')}, &sect;{secnum('D2')}, &sect;{secnum('D1')}, &sect;{secnum('E2')},
&sect;{secnum('F3')}, &sect;{secnum('TIER')}) claim no edge whatsoever: one densifies the single
near-positive cell 167&times; on
its own contracts, one prices it on an independent sample, one asks whether the programme's own evidence
survives a correction for how much it searched, one shows the index does not actually repel at a
heavy-open-interest strike (which is why the wall-buying wave &sect;{secnum('E1')}&ndash;&sect;{secnum('E4')}
finds no buyer edge), one tries to pool four expiries to rescue B14's flip cell — and finds the larger
sample cannot be built from data that ends before the other expiries expire — and one collapses the whole
search into a single ranked board whose top tier is empty.</p>

<h2>Status board</h2>
<table><tr><th>id</th><th>topic</th><th>status</th><th>gate</th><th>variants</th><th>headline</th></tr>
{board}
</table>

<h2>The rules every item had to obey</h2>
<ul>
<li><b>No look-ahead.</b> Every filter is computed from data up to and including the entry day.</li>
<li><b>Conservative fills.</b> A buyer pays <code>close &times; (1 + 0.0035 + 0.0015)</code> plus real NSE
charges; a seller receives the worse side.</li>
<li><b>Real exits.</b> Settlement is the real published underlying settlement level, never a modelled price.</li>
<li><b>Gate.</b> A condition counts only if it is positive with <code>n &ge; 30</code>,
positive in <i>all three</i> regimes (2020-21 / 2022-23 / 2024-25), and still positive at 3&times; cost.</li>
<li><b>Variant disclosure.</b> The total number of cells tried across the wave is printed above.</li>
<li><b>Negative results are results.</b> A red table is reported, not hidden.</li>
</ul>

{''.join(blocks)}

<h2>How to read this</h2>
<p>A single positive cell out of hundreds is a multiple-testing suspicion, not a finding. The wave
gate requires <i>regime agreement</i> precisely because the seller-side research already showed that
apparently strong conditions collapse when re-tested out of their best window. Anything that passes
here is a candidate for the wave-2 adversarial re-test, not a conclusion.</p>
<p>This wave's answer is not "no data" — it is a specific mechanism, established in §9 and consistent
with every other item: a long option is <i>half</i> a directional bet and <i>half</i> a volatility bet,
and they cannot be bought separately. The volatility half loses systematically (that is the seller's
documented edge, seen from the other side); the directional half is simply the index. So the only cells
that ever look profitable are the ones with the most direction in them — long calls in a market that
rose — and the profit there is the index's, bought at a premium.</p>
<p>§13 answers the most reasonable objection to all of the above: <i>surely on expiry day the premium
moves enough to buy low and sell high?</i> It does move — an ATM call's median best-move-up on expiry day
is <b>+43%</b> of its open and 27% of expiry days reach +100% — but its median worst-move-down is
<b>&minus;99%</b>, and a stop/target bracket placed on the same open is negative in <b>every one of 256
cells</b> under conservative path order (and in 255 of 256 even under generous path order). "Buy at the
open, sell at the day's high" would have been worth about +35 points per contract; that number is
unrealisable, and the distance between it and what a bracket keeps is the price of not knowing the
intraday path. §14 asks the same thing on the office tape with the path <i>known</i> — the stop and target
resolved bar-by-bar off real 1-minute candles — and reaches the same place from the other side: a bracket
changes almost nothing, because 81% of that tape is 31&ndash;140 DTE where the premium moves about &plusmn;4% a
day, so nearly every trade simply ends at the close. Only in the one bucket where gamma is real (dte 4&ndash;7)
does the bracket bite, and there the best tight stop/target flips the <i>median</i> positive and the win
rate to 63% — while its <i>mean</i> stays statistically indistinguishable from zero on 228 rows. That is
too thin to believe, so two separate audits attack it. §{secnum('T5')} keeps the very same contracts and
the very same four sessions but enters at every one-minute bar instead of the tape's 57 marks — 167&times;
more rows — and the flip <b>evaporates</b>: the median goes from +27 to
{_t5c.get('flip_median', float('nan')):+.1f} pts and the win rate from 63.6% to
{_t5c.get('flip_win', float('nan'))*100:.1f}% (n = {_t5c.get('flip_n', '?'):,}), with
{_t5c.get('npos_med', '?')} of {_t5c.get('cells', '?')} cells holding a positive median. §{secnum('D2')}
then does the independent-sample version: it prices the same shape on the 5-year bhavcopy, cell for cell.
<b>None of the tape's {_d2d.get('tape_positive_median_cells', '?')} positive-median cells replicate</b>,
all of them come out negative, and the tight
+{int(round(float((_d2d.get('bhavcopy_worst_pe_bracket') or {}).get('target', 0.3))*100))}% put target the
tape likes is the <i>worst</i> put bracket in five years of real data. A few hundred rows out of a
{_d2d.get('tape_dte47_cells', '?')}-cell search on one sample is not evidence.</p>

<p>§11 is the one item that does not rely on the sample it was built on. On the 2026 intraday tape — a
sample no rule in this wave ever saw — the same two things happen: <i>every</i> way of buying loses
(the long straddle wins 15% of the time), and buying the more expensive contract of the same session
loses about <b>19 percentage points</b> of hit rate (t&nbsp;=&nbsp;&minus;7.1, worse in 86% of sessions).
§12 confirms there is no rescue by entry time, and §17 re-selects every rule on one window and tests it
once on the other: <b>the wave found nothing robust</b> — the handful of out-of-sample survivors are all
the long-dated delta-drift artefact, and the 2024-2025 positive count (35) exceeds the no-information
permutation null (9.2) only because it is re-discovering the same directional call drift, not a
long-volatility edge. That is the wave's answer, tested once out of sample: <b>long premium is not a
business; selling it is — and if you insist on buying, the single most expensive mistake is buying when
the premium is rich.</b></p>

<p>Three conditioning items then tested the state variables a discretionary buyer actually watches.
§{secnum('T2')} takes the overnight gap — the strongest single inflation driver in §5 — and shows it is a
<i>warning</i>, not an edge: bucketed causally by the entry day's own gap, the long straddle's mean falls
monotonically <b>+164.9 → +27.4 points</b> across |gap| quintiles with the win rate 48.1% → 41.6% and the
median break-even ratio 0.970 → 0.846, and the gappiest days (|gap| ≥ 1.5%) average <b>−134.9 points</b>
(−155.3 at 3× cost on 456 cycles). §{secnum('T3')} buckets the term-structure slope and finds the same
shape on the volatility trade — the straddle mean peaks at the flattest rung (+654 points on n=44) and
never climbs above break-even at the steepest — while both long-put and long-strangle cells are negative
in <i>every</i> bucket.
§{secnum('T4')} re-tests the weekday (B2's confounded dimension) on a consistent basis and finds nothing:
the ladders move by only 1&ndash;2 points at fixed maturity and are irregular across structures and eras.
All three items nominally threw a few <i>buy_call_atm</i> cells over the gate; all of them were withdrawn,
because the same parity-forward long-dated-call drift artifact explains every one (§5, §9). None of the
trader-familiar conditioners adds a buyer edge — they only sharpen the one rule that already holds:
<b>the richer the premium, the worse the buy</b>.</p>

<p>§{secnum('D1')} closes the loop on the fairest objection to all of the above — that thousands of cells were tried,
so some were bound to look good. Across <b>{_d1sb.get('n', '?')}</b> harvested cells with
<code>n &ge; 30</code>, only <b>{(float(_d1sb.get('frac') or 0)*100):.1f}%</b> even have a positive mean,
far <i>below</i> the 50% a symmetric null predicts, and only {(float(_d1med.get('frac') or 0)*100):.1f}%
have a positive median. The single most extreme cell anywhere in the entire search reaches one-sided
z = {float(_d1mz.get('observed_max_z') or 0):.2f} — well inside what {_d1K:,} independent draws produce by
chance (expected max {float(_d1emax or 0):.2f}). Zero cells survive Bonferroni or
Benjamini&ndash;Hochberg. The programme's cells are not merely unproven: they are overwhelmingly
<i>negative</i>, which is what the seller's edge looks like from the buyer's side. The search size
explains nothing because there is nothing to explain.</p>

<p>Finally the one story a discretionary trader reaches for first was tested head-on: <b>buy the bounce
off the put wall, buy the rejection at the call wall.</b> §{secnum('E1')} does exactly that —
walls read from the <i>previous</i> session's real open interest, the trigger taken off the real 1-minute
path — across {_e1c.get('cells', '?')} causal cells, and {_e1c.get('passers', '?')} clear the
pre-registered gate. All of them are withdrawn: every passer is a long-CALL trade, {_e1c.get('median_pos', '?')}
of them has a positive median, and every win rate is under 50% — the mean that squeaks past is a right
tail, and the classic put-wall put-buy has no confirmed cell at all. §{secnum('E2')} then tests the
precondition with no trade in the way: a real heavy-open-interest strike does <b>not</b> repel the index —
after touching a wall the level holds only {_e2c.get('touch', float('nan')):.1%} of the time against a
{_e2c.get('base', float('nan')):.1%} unconditional base rate, and it fails to beat a mirror,
matched-distance or random level. A wall is a place the index <i>arrives</i> when it is already weak,
not a force that turns it. §{secnum('E4')} answers the buyer's other half — <i>when is the premium
richest?</i> Wall geometry is only a weak conditioner of the break-even ratio, but its direction agrees
with everything above: the premium is <b>richest once the index has already run up through its walls or
the book is call-heavy</b>, and cheapest when the book is put-heavy. A wall bounce is exactly the moment
the premium is rich — the whole report's answer, seen from the level trader's side: the honest trade at
a wall is to <b>sell</b> the premium, not to buy it.</p>

<p>Two last questions close the loop. First, if the buyer loses, <i>why</i>? §{secnum('F2')} prices every
cycle at zero cost, real cost and 3× cost. The pooled zero-cost buyer looks positive
({_f2c.get('m0', float('nan')):+.1f} pts), but that is <b>entirely</b> the over-90-day artifact: pooled
across every maturity a realistic buyer uses (dte ≤ 90, n = {_f2c.get('n90', 0):,}) the buyer loses
{_f2c.get('m0_90', float('nan')):+.1f} pts <b>before any cost at all</b>
({_f2c.get('m1_90', float('nan')):+.1f} at real cost). Every band from 1-3 to 31-90 days is negative
even with the whole cost wedge removed, and the wedge multiplier is m* = {_f2c.get('mstar', float('nan')):.1f}.
So the buyer's problem is <b>not execution</b> — the premium is mispriced against him before he pays a
single rupee of spread or fee. Second, does B14's tantalising dte-4-7 flip cell survive more data?
§{secnum('F3')} tried to pool four 2026 expiries — and found the larger sample <b>cannot be built</b>:
the option panel ends 2026-09-25, before the other expiries, so the "four samples" are four tenors on the
same two sessions. Pooled, the flip cell is {_f3c.get('pm', float('nan')):+.2f} pts at real cost but
{_f3c.get('pc3', float('nan')):+.2f} at 3× while its put twin is {_f3c.get('pe', float('nan')):+.1f} — the
call/put asymmetry is index drift, not an edge. The nearest expiry's call slice does pass the letter
({_f3c.get('sepm', float('nan')):+.2f}, lower CI {_f3c.get('sepci', float('nan')):+.2f}, n =
{_f3c.get('sepn', 0):,}) — but it is a two-session long-call, the same right tail the whole report warns
about. B14's flip stays <b>unconfirmed</b>.</p>

<p>One more construction tried to <i>rescue</i> the buyer, and it fails on its own terms.
§{secnum('F1')} shorts the far wing — a debit spread hands part of the variation-risk premium back — yet at
a clean fixed 50-point width the call side averages only <b>{_f1c.get('cb_s', '')}</b> points for w1/2/3,
the put side is negative (<b>{_f1c.get('pb_s', '')}</b>), and the call's edge lives entirely in 2020-2021
and is negative by 2024-2025 in every width: {_f1c.get('npass', 0)} of {_f1c.get('cells', 0)} cells pass.
A spread is a <b>smaller</b> bet, not a better one — it caps the payoff without fixing the premium, which
is exactly what §{secnum('F2')} measures.</p>

<p>Two structures the report had not yet tested were then given their own shot. The <b>calendar
spread</b> (§{secnum('G1')}) sells the fast-decaying near leg and buys the slower far leg — the textbook way
to let theta pay for a long option. It does not work: {_g1c.get('npass', 0)} of {_g1c.get('n', 0)} cells
pass, every cell loses on average (the best is still {_g1c.get('best', float('nan')):+.1f} pts), and the
median break-even ratio sits at {_g1c.get('ber_lo', float('nan')):.2f}–{_g1c.get('ber_hi', float('nan')):.2f},
below 1 everywhere. The near-leg theta is real, but the far leg pays out less than it costs — again a
<i>smaller</i> bet, not a better one. And <b>strike selection</b> (§{secnum('G2')}) — the discretionary
buyer's instinct to buy the cheaper OTM option — is refuted too: on the unconditional ladder the ATM call
mean falls from {_g2c.get('m0', float('nan')):+.0f} to {_g2c.get('m3', float('nan')):+.0f} points by the
third strike OTM, the put offsets are negative throughout, and not one OTM offset ({_g2c.get('otm_pass', 0)}
of them) passes under any condition. The single nominal passer is the ATM call itself on gap days — plain
long-call index drift, dominated by the over-90-day artifact.</p>

<p>Finally the whole search is collapsed into one board. §{secnum('TIER')} harvests every structure ×
condition cell the programme produced ({_tierc.get('n', 0):,} cells with n ≥ 30) and ranks it by a single
disclosed rule. The result is the report in one line: the top tier is <b>empty</b> —
{_tierc.get('trad', 0)} cells survive 3× cost <i>and</i> all three regimes — {_tierc.get('nA', 0)}
structures reach the "survives cost stress" band, and {_tierc.get('nF', 0)} are systematically the wrong
side. The {_tierc.get('weak', 0)} cells that clear the <i>weak</i> letter test are each disqualified:
long-call index drift, the over-90-day artifact, a cost-basis defect, or too small a sample. The best a
buyer can reach is the ATM straddle, and even that is only <i>least-bad</i> — on average it pays out almost
exactly its own break-even and still loses once costs are paid. That is the answer to the title question:
the conditions that make buying profitable are the conditions in which the premium is <i>not</i> rich, and
on this data they do not exist often enough to clear the gate.</p>

<p>Two red teams closed the loop, one on each side of the trade, and both were free to contradict the
report. §{secnum('H1')} threw away the programme's own panel and rebuilt the <b>buyer's</b> P&amp;L from the raw
bhavcopy on a different sampling rule: the pooled dte ≤ 90 straddle still loses
{_h1c.get('pz', float('nan')):+.1f} pts at zero cost (n = {_h1c.get('n', 0):,}), so the central claim
survives. §{secnum('H2')} ran the mirror image on the <b>seller</b> — the report's one positive finding —
and confirmed it too: selling the dte ≤ 90 straddle is {_h2c.get('mean', float('nan')):+.1f} pts at real cost
and still {_h2c.get('r24', float('nan')):+.1f} in 2024-25. But that confirmation carries its own warning: the
edge has decayed roughly {_h2c.get('decay', float('nan')):.0f}% since 2020-21
({_h2c.get('r20', float('nan')):+.1f}), the call leg alone <i>loses</i>
({_h2c.get('ce', float('nan')):+.1f}), and the over-90-day straddle loses outright
({_h2c.get('gt', float('nan')):+.1f}). So the honest summary is symmetric and uncomfortable: the buyer has no
edge, and the seller's edge is real but is a decaying, put-side, bull-market premium — not a clean
variance-risk premium that the buyer is simply failing to capture.</p>

<p><b>One planned test could not be run, and that is disclosed rather than papered over.</b> The
fourth wall item was to price the <i>same-day intraday</i> wall bounce on real per-contract
premiums using the published intraday wall tape (the only data in the programme that carries
walls <i>as they build during a session</i>). It is <b>not executable</b>: the real 1-minute
option panel ends <b>2026-09-25</b>, while the intraday wall tape covers <b>2026-10-13 to
2026-10-16</b> — there is no overlapping session, so pricing that trade would require inventing
premiums. The mechanism question it would have asked is already answered in §{secnum('E2')},
where a real heavy-OI strike was tested on the full five-year sample and did not
repel the index. The gap is a <i>limitation of the evidence</i>, stated as such.</p>

<p><b>One further robustness check was planned and did not complete.</b> A final cost- and
regime-threshold sensitivity sweep — does the "zero passers" verdict hold at every cost level and every
regime requirement once the call-drift cells are set aside? — was started but the run failed and produced
no output. No result is claimed for it; the verdict rests entirely on the runs shown, in particular the two
independent raw-data red teams in &sect;{secnum('H1')} and &sect;{secnum('H2')}, which reach the raw
bhavcopy themselves and are free to disagree.</p>
</body></html>"""

(HERE / "BUY_EDGE_RESEARCH.html").write_text(html)
print(f"wrote BUY_EDGE_RESEARCH.html  {len(html):,} chars  "
      f"| items landed {sum(1 for _, _, s, _, _, _ in seen if s not in ('pending', '?'))}/{len(ITEMS)} "
      f"| tradability gate passers {n_gate} | attribution passers {n_attr} | "
      f"out-of-sample replications {n_repl} | variants {n_variants}")

# STATE — OPTIONS_BUY_EDGE_2

**Objective:** find where option BUYING is profitable (on real NSE premiums), and map the
conditions that make premiums too expensive.

**Deliverable (canonical):** `reports/OPTIONS_BUY_EDGE_2/BUY_EDGE_RESEARCH.html`
(rebuilt from the per-item `out/*_result.json` + `out/*.csv`, self-contained base64 figures).

**Ledger:** `/tmp/opencode_in/MUSE_LOG_IN.md` (append-only; main agent writes rows, tagged `B2-*`).

## Frozen index of ALREADY TRIED (do not re-run)
- 5-year seller search (W18-01..03): `reports/OPTIONS_REAL_5Y/` — seller side is the edge.
- 5-year buyer conditions, 6 dims × 4 structures = 80 cells: `out/buyer_cond.csv`
  dims already used = `iv_bucket, rank_bucket, dte, mom_up, cheap, regime`.
  → **wave 1 must use DIFFERENT dims.**
- Intraday buyer: `reports/OPTIONS_101_BUY_CHECK/intraday/` — unconditional −9.6 pts,
  weekday all negative, DTE 0-7 ≈ 0, best cell is a 7-session artifact.
  Time-of-day dim **not** yet mapped for premium inflation.

## Wave 1 — dispatched (theme: *where is buying justified, and what inflates the premium*)
| id | topic | file |
|---|---|---|
| B1 | Premium-richness map: implied vs subsequently-realised move, by condition | `out/B1_richness.csv` |
| B2 | Buyer condition search v2 — NEW dims (vrp, weekday, iv change, trend, breakout, gap, term structure, skew, month-end) | `out/B2_conds.csv` |
| B3 | Negative-VRP / cheap-premium buyer rule (the mirror of the seller edge) | `out/B3_cheap.csv` |
| B4 | Trend/expansion buy: does a breakout/gap filter make realised exceed implied? | `out/B4_trend.csv` |
| B5 | Premium-inflation drivers: regression on log(straddle/spot) and log(IV) | `out/B5_inflate.csv` |
| B6 | Intraday premium inflation by time-of-day + least-ruinous buy window | `out/B6_intraday.csv` |

### Next waves (seeded from wave 1)
- Wave 2: combine the best wave-1 filters (causal re-simulation), attribution (toggle each
  component), cost break-even sweep on the lead rule.
- Wave 3: adversarial red-team of the lead rule + true holdout (e.g. fit on 2020-2023,
  test 2024-2025; or the intraday tape as a genuinely unseen sample).

## Wave 1 — LANDED (all on the corrected engine-consistent panel)
| id | topic | gate (verifier) | file |
|---|---|---|---|
| B0 | break-even atlas (corrected to the engine strike convention) | fail | `out/B0_breakeven.csv` |
| B1 | premium-richness map | fail | `out/B1_richness_v2.csv` |
| B2 | condition search v2 (new dims) | fail (overridden) | `out/B2_conds.csv` |
| B3 | buy-when-cheap | fail (overridden) | `out/B3_cheap.csv` |
| B4 | expansion / trend | fail (overridden) | `out/B4_trend.csv` |
| B5 | premium-inflation drivers | **attribution pass** | `out/B5_inflate.csv` |
| B6 | intraday timing | fail | `out/B6_intraday.csv` |
| B7 | adversarial verification of B2 | fail | `out/B7_rank_dte.csv` |
| B8 | wave-level placebo + long-dated stress test | fail | `out/B8_survivors.csv` |
| B9 | put-call parity decomposition (dir vs vol) | fail | `out/B9_buckets.csv` |
| B10 | stress test of B4's long-vol passers | fail | `out/B10_buckets.csv` |

### Wave-1 verdict (the honest headline)
- **No condition makes long premium profitable in a tradeable contract.**
- Unconditional 5y buyer: P(break-even) **45.6%**, mean after-cost ratio **1.003**,
  mean +109 pts but **median −60 pts** — the mean points are the long-dated point scale.
- **The mechanism (B9):** call − put = a pure directional payoff; call + put = the straddle.
  Every "profitable buying" cell is the direction leg; the volatility leg is the loss.
- **Most damaging condition (B7):** rich IV rank — win rate collapses monotonically within
  every near-DTE bucket (dte 4-7 42.5%→14.3%, 15-30 45.1%→7.8%, 31-90 46.2%→19.1%).
- **Premium inflators (B5, attribution pass):** tenor (+344% per +1 sqrt-year of dte),
  5-DTE IV (+3.2%/vol pt), 20-D RV (+2.5%/vol pt), VRP (+1.3%/vol pt), big near-expiry gaps
  (+8.5% per +1% gap on dte≤5 rows). Cheapener: front expiry week (−71.5%, functional-form
  dependent). January is the most expensive month on raw premium share.
- **The one real buy-side tilt (B10):** in a low-ATR squeeze the after-cost break-even rate
  rises 45.6%→**51.0%** and the ratio to **1.087**, and it survives maturity+era
  standardisation and a date-level permutation (p≈0.000) — but at dte≤90 the straddle still
  loses **−134 pts/cycle**, and the profitable-looking >90-DTE cell is **14 contracts, all
  2020-2023**. Real tilt, untradeable expression.
- B8: the observed survivors are NOT label noise (4 real vs null 0.12, p(total)=0.000) but
  only 1 of 4 survives the >90-DTE stress test (`month=Oct` +231→+11).
- B2/B3/B4's mechanical gate passes are all the `buy_call_atm` long-delta drift (negative
  median, 42–43% win) or the long-dated point scale — overridden in the report with reasons.

## Wave C — LANDED (adversarial attacks on the wave-1 headline)
| id | topic | gate | n_variants | file |
|---|---|---|---|---|
| C1 | monetising the B10 squeeze tilt by pre-expiry exit | fail | 96 | `out/C1_result.json`, `out/C1_tilt.csv` |
| C2 | break-even wedge + "too expensive" surface re-check on corrected P&L | fail | 479 | `out/C2_result.json`, `out/C2_richness_deciles.csv` |
| C3 | red-team holdout + 2024-2025 survivor hunt with permutation nulls | **fail (headline BROKEN)** | 3,003 | `out/C3_result.json`, `out/C3_holdout.csv`, `out/C3_2024_2025.csv`, `figures/C3_holdout.png` |

### C3 outcome (full prominence)
- **Attack 1 (true holdout, both chronological directions):** 32/99 rules OOS-positive
  (31 after 3× costs); per-direction pass counts are AT/BELOW the random-split null —
  family A 11.0 vs null 17.9, family B 4.5 vs 7.7. The break rests on ROBUSTNESS
  arbitration of specific cells, not a frequency win.
- **Wave-1 headline is literally BROKEN (gate=fail):** 13 robust OOS survivors — dominated
  by ATM LONG-CALL cells selected on 2024-2025 and confirmed on 2020-2023
  (`buy_call_atm/rank_b=80-100` test 3× +1543.7, `vrp_q=q4` +1483.4, `month=Jun` +1127.3;
  all pass maturity kill + ≥30 distinct contracts + both-test-regimes).
- **Attack 2 (2024-2025 survivor hunt):** 35 real positives vs permutation-null mean 9.2
  (5–13 over 10 label permutations, p_exceed=0.00). 26 stay positive after dropping >90-DTE
  cycles; 14 robust AND testable (incl. `iv_b=18-22` 3× +403.8 / 42 contracts,
  `rank_b=80-100` +210.5 / 56, `vrp_q=q4` +188.5 / 50). Largest survivor
  `buy_put_atm/month=Sep` 3× +687.0 dies the distinct-contract test (11 contracts excl
  >90-DTE); 12 of 35 survivors sit in ≤2 calendar months (Sep/Oct/Dec-2024 event cluster).
- **Interpretation (per B9/B7):** the break is a DIRECTIONAL/delta edge in the option
  costume (call − put = s − F) that a futures position delivers for one round of costs —
  NOT a long-vol edge: straddle/put survivors live only in event cells with too few
  distinct contracts to test. Excl->90-DTE residuals on the robust call cells are thin
  (+70 to +224 pts) against huge >90-DTE point masses — use stress columns, not raw points.
- Disclosed: `buy_strangle_1s` not red-teamed (no frozen engine-consistent per-cycle P&L);
  engine used ONLY for entry-cost extraction (assertion ties it to B0's fills <1e-3);
  `n_variants_tried` = 2×(27+30) + 20×57 + 159 + 10×159 = **3,003**.

## Verification rules for fold-in (main agent)
- every number quoted in the HTML must be recomputed by the main agent from the CSVs;
- a rule only enters the "profitable" table if it passes the GATE in BRIEF.md;
- disclose the total variant count across the wave.

## Wave 3 (Wave T/D) — dispatched, seeded from the results

Themes: (i) re-test the wave-1/2 dimensions that were shown to be CONFOUNDED or STALE, with the
confound controlled rather than merely disclosed; (ii) attack the one place a buyer's outcome came
close to positive (B14's dte 4-7 tight bracket, n=228) by densifying the sample.

| item | owner | question it must settle | spec |
|---|---|---|---|
| **T2** | subagent (free GLM) | B5 says a gap inflates the premium +8.5% per +1%. Does a gap make the buyer's OUTCOME worse, and is any gap bucket better? | `T2_SPEC.md` |
| **T3** | subagent (free GLM) | B2's `term_structure` passer was non-monotone. Is the slope ladder monotone in either direction, or is the pass a single rung of noise? | `T3_SPEC.md` |
| **T4** | subagent (free GLM) | B2's Tuesday cells were an expiry-alignment artifact (occupancy Mon 494 / Tue 51 / Sat 1). Does any weekday or month-end effect survive at FIXED dte? | `T4_SPEC.md` |
| **T5** | subagent (free GLM) | B14's dte 4-7 median flip (+27.2, win 63.6%) rests on 228 rows. Re-test on the FULL 1-minute entry universe for the same contracts. | `T5_SPEC.md` |
| **D1** | main agent | **Family-wise multiplicity audit.** 9,825 variants have been tried across the programme. Under the null, how many "positive" cells should exist, and does ANY cell's evidence survive a family-wise correction? | (main agent, no spec) |
| **D2** | main agent | Pre-registered cross-dataset replication of B14's tight bracket on the 5-year bhavcopy at dte 4-7 **and** 1-3, with the path-order bounds (B13 method) — already partly answered by the main-agent cross-check recorded in `out/B14_result.json`; formalise it. | (main agent, no spec) |

### Frozen rules for wave 3 (inherited)
- BRIEF.md is unchanged: same fills, same costs, same regimes, same GATE, same output schema.
- Every subagent is read-only outside `reports/OPTIONS_BUY_EDGE_2/` and **must never run git**.
- A main-agent cross-check of every landed wave-3 item is mandatory before it is quoted.
- The corrected B0 table (`out/B0_breakeven.csv`) is authoritative; any item priced on a
  superseded panel must be RE-RUN, not re-quoted (the W19-16 lesson).

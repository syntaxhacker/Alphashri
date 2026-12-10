# W16 — Can NIFTY options be profitable?

**Question.** The user asked whether selling/buying NIFTY *options* (not futures, not the index) can be profitable — the natural follow-up to W12 (the variance risk premium was the one real, regime-stable edge in the whole campaign).

**Short answer.** **Yes in expectancy — harvesting the variance risk premium by selling options pays — but the size of the edge cannot be pinned down honestly from this environment, because neither broker serves expired-contract history.** The modelled edge is everywhere *positive* and *defined-risk structures dominate*, which is the W12 VRP seen from the sell side. But the modelled return-on-capital in the optimistic case is implausibly high, so treat the big Sharpe numbers as an **upper bound**, not a forecast.

---

## 1. Data availability — the binding constraint (W16-01)

Probed both brokers with fresh tokens (Upstox 2026-10-18 03:30, Fyers 2026-10-18 06:00 IST):

| probe | result |
|---|---|
| Upstox current option chain | **200 OK** |
| Upstox chain for a **past** expiry (`2024-06-27`) | `{"status":"success","data":[]}` — **empty** |
| Upstox v3 historical candle, live key, 2023 lookback | `candles: []` — key didn't exist then |
| Upstox v3 historical candle, live key, 2026 range | **200 OK** (works, live contracts only) |
| Fyers history, live contract `NSE:NIFTY26DEC22000CE` | **200 OK**, real candles |
| Fyers history, expired monthly `NSE:NIFTY24JUN23000CE` | **422 Invalid symbol** |
| Fyers history, expired monthly 2026/2025 | **422 Invalid symbol** (all of them) |
| Fyers `options-chain-v3` with a 2025 timestamp | returns **current** expiries (ignores timestamp) |

**Conclusion:** both APIs expose **only currently-live contracts**. There is no expired-option-chain or expired-price history. A true multi-year option backtest is therefore **not possible from this environment**. What we *do* have:

- 4.5 months of real 1-minute candles for the **SEP-2026 monthly** (2026-05-12 → 09-25) and shorter series for Oct/Nov/Dec weeklies/monthlies (694 files).
- One real chain snapshot (2026-09-26).
- 9 years of NIFTY daily + INDIAVIX daily (2017→2026).
- **No contract reaches expiry inside the local data** → no real hold-to-expiry P&L is observable.

So the study is a **calibrated parametric backtest, cross-checked against real quotes**.

---

## 2. Method

Weekly cycle (rolling 5 trading days), 2017-01 → 2026-10, **n = 479**.

- `IV_atm = k × INDIAVIX(t0)`, `T = 5/252`, `r = 6.5%`.
- Legs priced with **Black-Scholes**; payoff settled at the **realised** NIFTY close 5 days later (so every crash, including 2020-03, is *in* the sample).
- Smile: `IV(z) = IV_atm · f(z)`, `z = ln(K/S)/(σ√T)`.
- Cost: **0.9% of premium per leg** (real median SEP chain spread) + 0.5 pt/leg settlement.
- Lot 75.

Structures: **ATM straddle**, **±1σ strangle**, **±1σ/±2σ iron condor**, **−1σ/−2σ put spread**.

---

## 3. Results (model)

### 3a. Original run — quadratic smile, `IV = 0.96 × VIX`

| structure | mean pts/cyc | Sharpe | cum | maxDD | worst | win% |
|---|--:|--:|--:|--:|--:|--:|
| straddle | +26.1 | 0.89 | +12,525 | −2,780 | −1,141 | 63 |
| strangle 1σ | +17.8 | 1.09 | +8,511 | −1,928 | −981 | 81 |
| **condor 1–2σ** | **+35.5** | **2.69** | **+17,009** | **−1,037** | **−408** | **83** |
| put spread | +28.2 | 2.64 | +13,492 | −1,177 | −450 | 90 |

**Defined-risk structures dominate naked** — the condor and put spread have the highest Sharpe *and* the smallest drawdowns, because the long 2σ wing caps the loss while the condor self-scales (in high-VIX weeks the wings widen automatically, absorbing bigger moves).

### 3b. Implied vs realised (the edge, measured directly)

- mean IV sold **15.79%**, mean realised **14.22%** → **VRP +1.57 vp**.
- realised > sold in **36%** of cycles.
- realised p95 **39.6%**, max **136.3%** → fat right tail; the tail is where the money is lost.

### 3c. Sensitivity — this is the honest range

Condor, **flat smile** (no skew assumed), net pts/cycle:

| IV factor | mean | Sharpe | worst |
|---|--:|--:|--:|
| 0.96×VIX | +23.7 | 1.81 | −428 |
| **0.90×VIX** | **+15.2** | **1.12** | −441 |
| 0.85×VIX | +8.3 | 0.61 | −418 |
| **0.80×VIX** | **+1.4** | **0.10** | −438 |

**Break-even ≈ 0.80 × VIX (flat smile).** With the *empirical* smile the break-even moves out to ≈ 0.55 × VIX — i.e. the smile assumption, not the VRP, carries most of the modelled profit.

**Fat-tail stress** (scale the worst 2% of cycles): ×1.5 → Sharpe 3.1, ×2 → 2.5, ×3 → 1.7 (condor, empirical smile). The strategy is a short-vol book: it survives modest tail thickening but not a regime break.

---

## 4. Validation against **real** quotes (W16-02)

The SEP-2026 monthly gives ~95 daily snapshots with a real bid/ask and a real term structure. Comparing `BS(0.96×VIX)` to the real closes:

- **The model over-prices the ATM straddle by ~7%** (real/model ratio median ≈ 0.93). My IV factor was too high → true ATM IV ≈ **0.90 × VIX**, matching the earlier 0.96 factor only after the -7% correction.
- **The real skew is steeper than a quadratic.** Binned median `IV(z)/IV_atm` from 4,322 real quotes:

| z | −1.25 | −0.75 | −0.25 | +0.25 | +0.75 |
|---|--:|--:|--:|--:|--:|
| IV/atm | 1.252 | 1.195 | 1.170 | 1.066 | 1.073 |

  Beyond z ≈ −2 the sample is dust-priced and unreliable.

So reality is: **ATM ≈ 0.90–0.96×VIX**, **puts ~1.2×ATM**, **calls ~1.07×ATM**. Both effects push the modelled profit *down* relative to a naive fit, which is why the headline number must be discounted.

---

## 5. The reality check that matters

Running the condor (empirical smile, IV = 0.90×VIX, `+51 pts/cycle`) through capital arithmetic:

- mean **+₹3,823 / cycle / lot**.
- On a tight SPAN (~₹24k): **+828%/yr**.
- On a realistic broker margin + buffer (~₹1.5 lakh): **+132%/yr** — **every year 2017→2026, including 2020.**

**132%/yr for ten years with no losing year is not real.** The model is internally consistent but over-states the edge; the most likely leak is double-counting the skew (selling 1σ options at 1.22×ATM *and* booking realised tails that are thinner than the skew implies). The **flat-smile** case is the credible anchor: **+15 pts/cycle, Sharpe ~1.1, ~+39%/yr on realistic capital**, still positive but not free money.

---

## 6. Verdict

| claim | status |
|---|---|
| Premium selling has positive expectancy on NIFTY | **Yes** — positive in every calibration tested (IV 0.80–1.00×VIX) and in both low- and high-VIX regimes |
| Defined-risk (condor / put spread) beats naked | **Yes** — higher Sharpe, ~⅓ the drawdown |
| The edge is the variance risk premium | **Yes** — consistent with W12 (+2.0–2.7 vp, t 2.4–4.8, regime-stable) |
| A precise Sharpe / return can be quoted | **No** — model-dependent between ~1.1 and ~3.7; the high end is implausible |
| It is a "prediction" | **No** — like everything else that survives on NIFTY, it is a **risk premium** (equity beta + variance), not a forecast |
| Risk | **Tail-driven** — a week that gaps through both 2σ wings, or an expiry pin, can exceed the modelled worst case |

**Bottom line for the user.** NIFTY options are the *most promising* place the campaign has found, precisely because they are where the one real edge (W12 VRP) is tradeable. But this environment cannot settle it: the brokers withhold expired-contract history, so there is no genuine multi-year option backtest. The honest next step is **forward data collection + paper trading**, not more parametric fitting.

---

## 6b. Cross-check vs the existing repo options program (convergence)

After finishing the above I found a **pre-existing, much more rigorous options harness** in the repo:
`experiments/research/nifty_options/` (causal replay engine, real NSE fees + SPAN, bootstrap CIs,
walk-forward, an IV-surface built from real 2026 quotes; see `REPORT.md`, `MISPRICING_FINDINGS.md`,
`STRATEGY_MATRIX.md`, and `tracks/*.md`). It reached the **same conclusions independently**:

| finding | my W16 | repo program |
|---|---|---|
| direction | sell premium, never buy | identical — every long-vol structure solidly negative (`long_straddle` −₹1,683/trade, PF 0.74) |
| defined-risk best | condor highest Sharpe, ~⅓ drawdown | `iron_condor_2pct_w300` exp ₹657, PF 1.35, win 75%, **maxDD −17.9%** |
| the edge is the VRP | IV sold 15.79% vs realised 14.22% | real 2026 surface ATM IV − RV = **+0.04…+0.05, 100% of days positive, ratio 1.45–1.85** |
| **the artifact** | optimistic case double-counts the smile (132%/yr implausible) | **at IV = RV every short-vol structure collapses** (short straddle 1,381→−1,507; condor 657→−532) — "the synthetic edge *is* the assumed VRP" |
| hold vs intraday | (this study holds 5d) | intraday always fails — one night's theta ≈₹770/lot ≈ round-trip cost ≈₹620 |
| blocker | no expired-contract data | identical — FYERS `-300 Invalid symbol`; nothing settles at intrinsic |

Their headline verdict — *"Sell-high is the correct direction… the only statistically passing
configuration needs real expiry-settled weekly chains to be accepted or rejected — and FYERS cannot
serve expired contracts. Action: forward-collect weekly chains + OI, then re-run unchanged. Until
then: no validated strategy, and no capital."* — is exactly where W16 lands. Two independent methods,
two independent codebases, **same answer**: positive expectancy, one real risk premium, unprovable
without expired-option history.

Their feasibility anchor is also worth keeping: the best hold-to-expiry config needs ≈ **₹5.6M capital
for ₹15k/week**, i.e. at ₹3L expect ≈ **₹800/week with 10–17% drawdown**.

---

## 7. What would settle it

1. **Forward-record** live NIFTY weekly chains (Upstox historical-candle works for live keys) and build a real hold-to-expiry track record over 3–6 months. Optionally start from the SEP-2026 monthly to the current date.
2. If a data vendor with expired-option history becomes available (NSE bhavcopy archives, or a paid feed), redo the 2017–2026 backtest with real fills.
3. Paper-trade a defined-risk weekly condor (short ±1σ, long ±2σ, IV entry filter) and compare realised capture to the **flat-smile** model (+15 pts/cycle) — if reality beats the conservative model, upgrade; if it lands near it, that is the tradeable number.

**Scripts:** `options_backtest.py` (base), `options_validate.py` (edge + sensitivity + real cross-check), `options_realcheck.py` (term-structure validation), `options_smile_binned.py` (empirical smile), `options_final.py` (empirical-smile run + regime + stress), `options_breakeven.py` (break-even + capital).
**Ledger rows:** W16-01, W16-02, W16-03.

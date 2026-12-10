# MTF + Options Hedge — Decision Plan for a ₹1,00,000 Account

**Status:** research only. No orders, no broker calls, nothing here is investment advice.
**Date:** 2026-10-31 · **Account size:** ₹1,00,000 · **Market:** NSE cash + F&O

---

## 0. Verdict first

| Question | Answer |
|---|---|
| Is MTF + married put a good standing strategy on ₹1L? | **No.** Expected cost is **−2.6% of capital per month** (−27%/yr) on the 2025 large-cap distribution. |
| Is MTF + collar better? | **Yes on paper** (−1.8%/mo, and it halves the carry), **but you probably cannot execute it** — the shares are pledged to Zerodha, so there is no clean covered call. §5.B. |
| Is there a structure that survives? | **One, and it is not really a hedge:** MTF at **≤2x with a hard stop**, no options. Break-even only needs the stock to beat **+5.4%/yr**; the married put needs **+21%/yr**. §5.C / §9. |
| Does leverage "work" at all? | Only if the stock beats **14.6% × (1 − 1/L)**. At 2x that is 7.3%/yr, at 4.4x it is 11.4%/yr. Today only 30% of F&O names are above their 200-DMA. §2. |
| The binding constraint nobody mentions | **F&O lot size.** Median one-lot notional is **₹5.80 lakh**. One lot of put is the smallest hedge you can buy. On ₹1L this *forces* you to maximum MTF leverage to avoid being 2–3x over-hedged. §4. |

**Go/no-go is in §9.** Short version: **NO-GO at >2x, GO (small, conditional) at ≤2x with a stop, and NO-GO at any leverage on a position you cannot exit same-day.**

---

## 1. MTF mechanics — verified, with sources

Primary sources (read 2026-10-31):

- `https://zerodha.com/calculators/mtf-calculator/` — rate, interest formula, pledge/unpledge/square-off charges
- `https://support.zerodha.com/.../margin-trading-facility-mtf-faqs` — margin formula, limits, eligibility, corporate actions, "Additional Maintenance Margin"
- `https://support.zerodha.com/.../rms-policy-on-mtf` — the actual square-off triggers
- `https://public.zrd.sh/crux/approved-mtf-securities.json` — the live per-stock margin file loaded by `zerodha.com/mtf-approved-securities`
  (saved locally as `data_zerodha_mtf_approved.json`, 1,436 rows)

### 1.1 The table

| Item | Actual value | Note |
|---|---|---|
| Interest | **0.04%/day on the funded amount** = ₹40 per lakh per day = **14.6%/yr** simple | Charged **from T+1** until sold, **including weekends and holidays**. Not compounded. |
| Brokerage | **₹20 or 0.3%, whichever is lower**, per MTF order | A ₹4.5L order = ₹20. |
| Pledge | ₹15 + 18% GST = **₹17.70 per ISIN per buy day** | Multiple buys of the same ISIN on the same day = one charge. |
| Unpledge | ₹15 + GST = **₹17.70 per ISIN per distinct purchase day** | Buy ABC on 3 different days → 3 unpledge charges on exit. |
| Square-off fee | ₹50 + GST = **₹59 per order squared off** | |
| Stamp duty | 0.015% on buy | Delivery rate, not the 0.003% intraday rate. |
| STT | **0.1% on buy and 0.1% on sell** | Delivery. The repo's `backtest/costs.py` models the *intraday* 0.025% sell-side rate — do not use it for MTF. |
| Margin required | **VAR + 3×ELM** for F&O stocks, **VAR + 5×ELM** for non-F&O | Lands at 20–50% of value ⇒ **2.0x to 5.0x**. |
| Max funding | ₹50 cr/account; ₹12 cr per Nifty-500 stock; ₹7 cr (>₹1,000cr float); ₹3 cr (<₹1,000cr float) | |
| Eligible securities | **1,436** in the live file | 217 `fo`, 951 `non_fo`, 107 `etf`, 161 capped at 2x |
| Holding period | Unlimited | Interest accrues for as long as you hold. |
| Margin type accepted | **Cash only** — pledged collateral cannot fund MTF | |
| Prerequisite | **DDPI/POA mandatory** | |
| Sale proceeds | Available **T+1** | You cannot recycle the same day. |
| F&O interaction | MTF holdings **cannot** be used for physical settlement of equity derivatives | Directly relevant to the collar — see §5.B. |

### 1.2 Leverage actually on offer (not the marketing number)

Zerodha's page says "up to **5X** on 1500+ stocks". The live file says otherwise:

| Category | n | median leverage | max |
|---|---|---|---|
| `etf` | 107 | 3.77x | **5.00x** |
| `fo` (optionable stocks) | 217 | **3.92x** | **4.42x** |
| `non_fo` | 951 | 2.98x | 3.77x |
| `non_categorized` | 161 | 2.00x | 2.00x |

- **5x exists only for ETFs.** The best leverage on any *stock* is **4.42x** (margin 22.6%) — 25 names sit at that ceiling: HDFCBANK, ICICIBANK, ITC, SBIN, KOTAKBANK, AXISBANK, RELIANCE, HINDUNILVR, TITAN, NTPC, POWERGRID, SUNPHARMA, ULTRACEMCO, SHREECEM, LUPIN, GRASIM, CIPLA, DRREDDY, ASIANPAINT…
- 181 names are at ≤2.1x. The distribution is NOT "4x for everything".

### 1.3 Square-off — the rule that actually runs the position

Two different thresholds, and the gap between them matters enormously:

| Trigger | Level | Behaviour |
|---|---|---|
| **20% of the funded amount** | Position loss > 0.20 × funded | Email/SMS at **08:00**, funds accepted until **11:00**; **may act any time after 09:15** in volatile conditions. "Zerodha *may* square off … at its sole discretion." |
| **80% of the funded amount** | Position loss > 0.80 × funded | **Automatic**, "even if you have sufficient balance". |
| 90% of funded | | Converted to **CNC**; if the balance is short, the account goes into debit and delayed-payment charges start. |
| Group reclassification | Stock leaves Group 1 | Sell or convert by 16:00 or it is converted to CNC. |
| Corporate action | Day before ex-date | Mergers etc. only (not bonus/split/dividend/rights). |

As a **% move in the stock**, the 20% rule is:

```
tolerance = 20% × (L−1)/L
L = 2.0  → 10.0%      L = 3.0 → 13.3%
L = 4.0  → 15.0%      L = 4.42 → 15.5%
L = 5.0  → 16.0%
```

Two things follow, and both are counter-intuitive:

1. **Higher leverage gives you a *wider* stop in percentage terms** (16% at 5x vs 10% at 2x) because the funded amount is a bigger share of the position. But you lose far more of *your own* money when it hits: at 4.42x a 15.5% drop is a **68% loss of capital**.
2. **The stop is not optional and not yours.** It fires on a close, at 09:15, or on a gap — whichever comes first. Your protective put does **not** count toward the MTF margin, and does **not** stop the square-off.

### 1.4 "Additional Maintenance Margin"

When the exchange raises VAR% on a name you hold, Zerodha must collect the difference — booked as *Additional maintenance margin blocked* in the ledger. At 4.4x, a 2-point VAR increase on ₹4.5L is ~₹9,000 of extra cash you must produce **or** be squared off. This is a live risk in volatile names and it is not modelled in any backtest below.

---

## 2. The economics in one paragraph

You borrow at **14.6%** and buy an asset. Leverage only adds value if the asset's return exceeds the borrowing cost. Break-even asset return:

```
r* = 14.6% × (L − 1)/L      L=1.5 → 4.9%   L=2 → 7.3%
                            L=3 → 9.7%     L=4.4 → 11.4%
```

For reference, the 1x engine returned **21.9%/yr** over the backtest window (2020-04 → 2025-04; NIFTY price + dividend, after costs). Borrowing at 14.6% to earn 21.9% leaves a **7.3-point spread** — that spread is the entire MTF edge, and leverage multiplies the risk by more than the spread.

The engine result, same window, real option prices, **fixed share count** (no daily rebalance — this is what MTF actually is):

| Leverage | CAGR | Vol | Max DD | Terminal on ₹1L | Return/Vol |
|---|---|---|---|---|---|
| 1.0x (no MTF) | 21.9% | 15.4% | −17.1% | ₹2,72,297 | 1.42 |
| 2.0x | 29.9% | 24.3% | −27.3% | ₹3,75,079 | 1.23 |
| 3.0x | 36.3% | 30.8% | −32.9% | ₹4,77,861 | 1.18 |
| 4.0x | 41.7% | 36.1% | −36.4% | ₹5,80,642 | 1.16 |
| 5.0x | 46.3% | 40.7% | −41.6% | ₹6,83,424 | 1.14 |

**Return goes up, risk-adjusted return goes down, monotonically.** And that was through the best 5-year window Indian equities have had in a decade. In the same window you would have paid **₹2.95 lakh of interest on ₹1 lakh of capital** at 5x.

Source: `data_backtest_index_summary.csv`, `backtest_mtf_hedge.py`.

---

## 3. What a hedge costs — measured, not assumed

Two separate questions: what does the option cost, and does it ever pay.

### 3.1 Cost of a 1-month put (% of spot)

Read off the real NSE F&O bhavcopy implied-vol surface (`experiments/data/nse_bhavcopy/nifty_opt_eod.parquet`, 2.42M rows, 2020-2025), 20–45 DTE:

| Period | 3% OTM | **5% OTM** | 8% OTM | 10% OTM | 5% OTM IV |
|---|---|---|---|---|---|
| 2020-21 (COVID + rally) | 2.44% | **2.25%** | 1.59% | 1.25% | 40.0% |
| 2022 (chop) | 1.47% | **1.47%** | 0.75% | 0.40% | 31.8% |
| 2023-24 (calm) | 0.57% | **0.38%** | 0.15% | 0.08% | 18.4% |
| 2025 | 0.70% | **0.47%** | 0.24% | 0.10% | 19.7% |

Source: `data_option_cost_curve.csv`, `market_mechanics.py`.

**A single-stock put is 2–3x more expensive than a NIFTY put at the same moneyness** (single-name IV is 25–40%, index IV 12–20%). Modelled single-stock 1M 5% OTM put at IV 30% = **1.07% of notional**; the median IV across the 65-name panel was **29.8%** (`data_backtest_stock_summary.csv`).

### 3.2 Does a rolled 1-month NIFTY put ever pay?

60 monthly cycles, real IV surface, premium and payoff both as % of notional:

| OTM | Mean premium /mo | Mean payoff /mo | **Net /mo** | **Hit rate** | Worst cycle |
|---|---|---|---|---|---|
| 3% | 0.73% | 0.31% | **−0.42%** | 15.0% | −2.92% |
| **5%** | 0.49% | 0.08% | **−0.41%** | **8.3%** | −3.35% |
| 8% | 0.27% | 0.00% | **−0.27%** | **0.0%** | −2.24% |
| 10% | 0.17% | 0.00% | **−0.17%** | **0.0%** | −1.81% |

2023-01 → 2025-04 sub-sample is cheaper (5% OTM: −0.15%/mo, 3.6% hit rate) but the conclusion is identical: **8% and 10% OTM puts did not pay once in 60 months.**

Source: `data_hedge_statistics.csv`, `hedge_statistics.py`.

That is not an argument against buying them — insurance should have negative expected value. It is an argument against *sizing the insurance wrong*, which is exactly what the lot constraint forces (§4).

### 3.3 What a single large cap actually does in a month

650 stock-months, 65 NSE large caps, calendar 2025 (`data_stock_months_2025.csv`):

| Statistic | Value |
|---|---|
| Mean month-end return | **+0.89%** (median +0.91%, sd 7.60%) |
| Median intra-month max drawdown | −3.19% (p10 −11.6%, p05 −14.0%) |
| P(any close ≥3% below entry) | 51.4% |
| P(any close ≥5% below entry) | **35.4%** |
| P(any close ≥10% below entry) | 14.2% |
| P(any close ≥15% below entry) | 4.0% |
| P(month-end return ≤ −5%) | 18.8% |
| P(month-end return ≥ +2.4%) | **41.1%** |
| P(month-end return ≥ +0.9%) | 50.2% |

Calendar-2025 return of the panel: **median +6.0%, mean +9.2%, 37% negative.** So 2025 was a middling year — not a cherry-picked bull year.

---

## 4. The lot-size trap (the single most important section)

One option lot is the smallest hedge you can buy. From the NSE contract master
(`https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv`, saved as
`data_nse_fo_lots_2026-11.csv`, 225 underlyings, NOV-26 column):

| | Value |
|---|---|
| Median one-lot notional, 215 optionable stocks | **₹5,80,000** |
| 25th / 75th percentile | ₹4,93,100 / ₹7,19,400 |
| Minimum | ₹2,73,585 |
| Share of names where 1 lot needs ≤4.5x on ₹1L | **14.4%** |
| NIFTY (lot 65 × 23,053) | **₹14,98,445** |
| HDFCBANK (650 × ₹692.80) | ₹4,50,320 |
| ITC (1,725 × ₹265.60) | ₹4,58,160 |
| TCS (225 × ₹2,502.60) | ₹5,63,085 |

**Consequence.** If you hold ₹2L of HDFCBANK (2x on ₹1L), the cheapest hedge — one lot of put — covers **₹4.5L, i.e. 2.26x your position**. You pay 2.26x the premium you need, and below the strike the position becomes a net *short*. If you want the hedge ratio to be ~1.0, you must hold **₹4.5L of HDFCBANK — 4.42x, the maximum MTF leverage.**

So on a ₹1L account:

> **There is no "moderate leverage + properly sized hedge" combination. The hedge is either absurdly oversized or you are at maximum leverage.**

And the index route is worse: one NIFTY lot is **₹14.98L of notional**. At NIFTYBEES' 5x MTF that is a **3.0x over-hedge** on your entire ₹5L position. There is no smaller unit. (NIFTYBEES is genuinely MTF-eligible at 5x / 20% margin — the instrument is fine, the hedge unit is not.)

---

## 5. Three structures, in rupees

Prices are live NSE closes on the research date (`data_universe_nse.csv`):
HDFCBANK ₹692.80 · INFY ₹1,185.00 · NIFTY 23,053 · NIFTYBEES ₹262.89.
Full table: `data_structure_math.csv` / `rupee_math.py`.

### A. MTF buy a quality large cap + protected put (married put)

**HDFCBANK, 650 shares (exactly 1 F&O lot), max MTF 4.42x, 5%-OTM 30-day put.**

| Item | ₹ | % of capital |
|---|---|---|
| Notional (650 × 692.80) | 4,50,320 | 450% |
| Your margin (22.6%) | **1,01,882** | 102% ← *₹1,882 more than ₹1L* |
| Funded by Zerodha | 3,48,438 | 348% |
| Interest, 30 days (0.04%/day) | 4,181 | 4.18% |
| Put, strike 658.2, 30d, IV 30% | 5,873 | 5.87% |
| Brokerage + stamp + STT + pledge/unpledge + DP | 656 | 0.66% |
| **Total carry, one month** | **10,713** | **10.71%** |
| Annualised carry | | **≈130%** |
| **Break-even stock move, 30 days** | | **+2.38%** (≈+32.6%/yr) |
| **Max loss** (stock at/below the 5% strike) | −33,229 | **−33.2%** |
| Zerodha square-off level | −15.48% in the stock | |
| P&L at the square-off level | −33,229 | −33.2% |

*Why the max loss is −33% and not −100%:* below the 5% strike the put pays 1:1, so a −40% gap produces a **−₹1,80,128** equity loss and a **+₹1,57,612** put payoff → net **−₹22,516 (−22.5% of capital)**, plus ₹10,713 of carry. The put **does** neutralise the square-off: at −15.5% you are already at the floor.

**Verdict: mechanically sound, economically dead.** You need HDFCBANK to average **+2.4%/month** just to pay for the structure, and the empirical frequency of a ≥+2.4% month is **41%**. Expected value on the 2025 distribution: **−2.61% of capital per month.**

> If you want exact fit: **642 shares** (₹4,44,778 notional, margin ₹1,00,628) — carry ₹10,655/mo, break-even +2.40%, max loss −32.9%. Same conclusion.

### B. MTF buy + collar (buy put, sell call)

Same 650 HDFCBANK, put at 658.2, **sell the 727.4 call** (+5%, 30d, IV 28%).

| Item | ₹ | % of capital |
|---|---|---|
| Interest, 30 days | 4,181 | 4.18% |
| Put debit | +5,873 | 5.87% |
| Call credit | −6,709 | −6.71% |
| Friction | 658 | 0.66% |
| **Total carry** | **4,003** | **4.00%** |
| Annualised | | **≈49%** |
| **Break-even** | | **+0.89%** in 30 days |
| **Max loss** | −26,519 | **−26.5%** |
| **Max gain** (capped at +5%) | +22,516 − carry | **+11.8%** |

The collar **halves the carry** (−10.7% → −4.0%/mo) and shrinks the loss band from −33% to −26.5%, at the cost of capping the upside at +11.8%. On the 2025 distribution its EV is **−1.84%/mo** — better than A, still negative, because the +5% cap deletes the **27.1%** of months that would have returned more than +5%.

#### ⚠️ The executable problem

**You almost certainly cannot write this collar.** Three reasons, in order of severity:

1. **The shares are pledged.** MTF holdings are pledged to Zerodha. A covered call needs the underlying as cover in the F&O segment. Zerodha's own FAQ states MTF holdings are **not eligible for physical settlement of equity derivatives** and must be converted to CNC on expiry day. Assume no cover until your broker confirms otherwise in writing.
2. **Converting to CNC defeats the trade.** Conversion requires paying the *original funded amount* (₹3,48,438), which you do not have — that is the entire point of MTF.
3. **Naked short call margin is impossible at ₹1L.** A naked HDFCBANK 727 call carries SPAN + exposure of roughly ₹80,000–1,20,000 per lot. You would need to post that *on top of* the ₹1L MTF margin.

**Verdict: best risk-adjusted structure in the study, and it is not available to you.** Do not plan around it.

### C. The variant that actually survives: ≤2x MTF, no option, hard stop

**HDFCBANK 288 shares at 2x, hard stop at −10% (which coincides with the RMS trigger).**

| Item | ₹ | % of capital |
|---|---|---|
| Notional | 1,99,526 | 200% |
| Your margin | 99,763 | 100% |
| Funded | 99,763 | 100% |
| Interest, 30 days | 1,197 | 1.20% |
| Option cost | **0** | — |
| Friction | 321 | 0.32% |
| **Total carry** | **1,518** | **1.52%** (≈18%/yr) |
| **Break-even** | | **+0.76%** in 30 days |
| **Max loss** (stop at −10%) | −21,471 | **−21.5%** |
| **EV on the 2025 distribution** | **+0.83%/mo** | |

For comparison, the same 2x position **with** one lot of put (2.26x over-hedged):

| | ₹ | % of cap |
|---|---|---|
| Interest | 1,197 | 1.20% |
| Put (oversized 2.26x) | 5,873 | 5.87% |
| Friction | 370 | 0.37% |
| **Carry** | **7,440** | **7.44%** (≈91%/yr) |
| Break-even | | **+3.73%** in 30 days |
| Max loss | −17,416 | −17.4% |
| **EV** | | **−5.66%/mo** |

The put moves the worst case from −21.5% to −17.4% — **4.1 points of tail** — and it costs **₹6,490 per month in expected value** (the swing from +0.83% to −5.66%). You are renting 4.1 points of tail cover for ~₹6,500 a month, indefinitely, because the put expires and must be re-bought.

**Verdict: this is the structure to use, if you use any.** The stop is free; the put is not.

### D. Rejected: INFY at max MTF

1 lot = 400 × ₹1,185 = ₹4,74,000. At INFY's 3.94x you can hold at most ₹3,94,000 — **0.83 of a lot** — so a one-lot put is **1.20x** your position and the margin for a full lot (₹1,20,305) is **20% more than the account**. Carry is quoted for the full-lot sizing: ₹11,112/mo (11.1% of capital), EV −4.02%. Rejected on fit, not on quality.

### E. Rejected: NIFTYBEES 5x + NIFTY put

NIFTYBEES is genuinely MTF-eligible at **5.0x / 20% margin** — the best leverage in the file. 1,901 shares = ₹4,99,754 notional, ₹99,951 margin, ₹4,798 interest. One NIFTY 5%-OTM put (strike 21,900, 30d, IV 13%) costs **₹1,613** and covers **₹14,98,445** of notional — a **3.0x over-hedge**.

| Scenario | Equity leg | Put leg | Net of carry |
|---|---|---|---|
| NIFTY flat | 0 | −₹1,613 | **−7.1%** |
| NIFTY −10% | −₹49,975 | +₹74,922 | **+₹17,800 (+17.8%)** |
| NIFTY −16% (square-off) | −₹79,961 | +₹1,64,829 | **+₹77,700 (+77.7%)** |
| NIFTY +5% | +₹24,988 | −₹1,613 | **+₹16,300 (+16.3%)** |
| NIFTY parks at −5% | −₹24,988 | 0 | **−32.1%** |

This is not a hedge; it is a **long-volatility trade** that happens to hold shares. It pays in both directions and bleeds ₹7,100/month when the index does nothing. Interesting, but it is a different trade from the one you asked about, and the worst case (−32%) is the *most likely* bad case.

---

## 6. Candidate list and the screen that produced it

### 6.1 Screen (all gates explicit)

Universe: TradingView `india` scanner, NSE, `type=stock`, market cap ≥ ₹1,000 cr → 700 names
(`data_universe_nse.csv`). Then:

| Gate | Threshold | Rationale |
|---|---|---|
| MTF-eligible | must appear in the Zerodha file | otherwise no leverage |
| Optionable | `category == "fo"` | otherwise no hedge exists |
| Market cap | ≥ ₹20,000 cr | MTF per-stock limit + liquidity |
| Turnover | ≥ ₹100 cr/day | you must be able to exit |
| P/E (TTM) | 5 ≤ x ≤ 30 | exclude loss-makers and froth |
| ROE | > 12% **or unknown** | 66.5% coverage — NaN allowed and flagged |
| D/E | < 1.5 **or unknown** | 67% coverage |
| Price vs SMA200 | > 0.80 × SMA200 | exclude names in freefall |
| **FCF** | **deliberately not used** | `free_cash_flow_ttm` coverage on India is **3.7%** — confirmed again here, and consistent with the ~3.5% note in `AGENTS.md`. A FCF gate empties the list. |

Result: **55 candidates.** 18 of 55 are above their 200-DMA. **Median trailing-1Y return −2.7%.**

### 6.2 Top of the list, ranked by hedge efficiency (`lot_notional ÷ (leverage × ₹1L)`)

| # | Symbol | Price | Lot | MTF lev | 1-lot notional | Margin for 1 lot | Hedge ratio @ max | Put cost/lot | P/E | ROE | T/O ₹cr | >200DMA | 1Y |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | PATANJALI | 364.85 | 1,075 | 3.91 | 3,92,214 | 1,00,310 | **1.00** | ₹5,115 | 20.2 | — | 181 | ✗ | −39.7% |
| 2 | **HDFCBANK** | 692.80 | 650 | **4.42** | 4,50,320 | 1,01,882 | **1.02** | ₹5,873 | 13.4 | 13.9 | 2,137 | ✗ | −30.7% |
| 3 | ITC | 265.60 | 1,725 | 4.42 | 4,58,160 | 1,03,656 | 1.04 | ₹5,975 | 16.8 | — | 509 | ✗ | −37.0% |
| 4 | NTPC | 316.25 | 1,500 | 4.42 | 4,74,375 | 1,07,325 | 1.07 | ₹6,186 | 11.0 | — | 274 | ✗ | −9.4% |
| 5 | TATASTEEL | 167.60 | 2,750 | 4.22 | 4,60,900 | 1,09,218 | 1.09 | ₹6,011 | 18.9 | — | 381 | ✗ | −9.1% |
| 6 | AUBANK | 864.00 | 500 | 3.92 | 4,32,000 | 1,10,204 | 1.10 | ₹5,634 | 20.7 | 15.7 | 176 | ✗ | −2.2% |
| 7 | WAAREEENER | 2,304.00 | 175 | 3.60 | 4,03,200 | 1,12,000 | 1.12 | ₹5,258 | 18.0 | 26.8 | 179 | ✗ | −33.7% |
| 8 | POWERGRID | 265.00 | 1,900 | 4.42 | 5,03,500 | 1,13,914 | 1.14 | ₹6,566 | 15.5 | — | 263 | ✗ | −10.6% |
| 9 | TATAPOWER | 345.05 | 1,450 | 4.39 | 5,00,322 | 1,13,969 | 1.14 | ₹6,525 | 28.6 | — | 143 | ✗ | −16.1% |
| 10 | INFY | 1,185.00 | 400 | 3.94 | 4,74,000 | 1,20,305 | 1.20 | ₹6,181 | 15.7 | 30.4 | 1,726 | ✗ | −21.4% |

Full 55 rows: `data_candidates.csv`.

**Read the last three columns before the P/E.** Every single one of the top 10 is below its 200-DMA and most are down 10–40% over 12 months. That is not the screen being broken — **only 30.2% of the 215 optionable names are above their 200-DMA** and the median F&O name is −8.7% over 12 months. This is a correction, and a correction is exactly the wrong regime in which to add leverage: you are not buying a discount, you are buying volatility with a 14.6% carrying cost.

**HDFCBANK is the only name that hits all three requirements simultaneously**: 4.42x leverage, hedge ratio 1.02 (1 lot ≈ the max-MTF notional), and a real P/E of 13.4 with 13.9% ROE. It is also 12% below its 200-DMA. That is the honest description of every candidate on this list.

---

## 7. Backtests

Two engines, `backtest_mtf_hedge.py`. Full trade-level output in the CSVs.

### 7.1 Engine 1 — NIFTY (NIFTYBEES proxy), real option prices, continuous hold

2020-04 → 2025-04, fixed share count (no rebalance), 0.04%/day interest, real IV surface for the hedge, full cost stack, 20%-of-funded square-off checked every close.

| Leverage | Structure | CAGR | Vol | Max DD | Terminal |
|---|---|---|---|---|---|
| 1.0x | unhedged | **21.9%** | 15.4% | −17.1% | ₹2,72,297 |
| 1.0x | + 3% put | 9.9% | 18.9% | −23.7% | ₹1,61,338 |
| 1.0x | + 5% put | 13.5% | 18.9% | −22.5% | ₹1,89,512 |
| 1.0x | + 8% put | 16.8% | 17.9% | −22.1% | ₹2,19,005 |
| 1.0x | **collar 5/5** | **20.2%** | 14.1% | **−11.5%** | ₹2,53,407 |
| 2.0x | unhedged | 29.9% | 24.3% | −27.3% | ₹3,75,079 |
| 2.0x | + 5% put | 15.8% | 36.8% | −44.3% | ₹2,09,508 |
| 2.0x | **collar 5/5** | **27.2%** | 23.1% | **−19.8%** | ₹3,37,298 |
| 3.0x | unhedged | 36.3% | 30.8% | −32.9% | ₹4,77,861 |
| 3.0x | collar 5/5 | 33.0% | 30.0% | −24.7% | ₹4,21,190 |
| 5.0x | unhedged | 46.3% | 40.7% | −41.6% | ₹6,83,424 |
| 5.0x | collar 5/5 | 42.1% | 40.8% | −30.1% | ₹5,88,973 |

Four findings:

1. **The naked put is the worst risk-adjusted structure at every leverage.** At 1x it delivers 8.4 points less CAGR and a *deeper* drawdown than doing nothing, because rolling 21-day 5% OTM puts pays ~0.41%/month of notional and almost never pays out (§3.2). A rolling short-dated put caps *one interval*, not a grinding decline — a −3% per month bear market is completely unhedged.
2. **The collar is the only hedge that improves the return/vol ratio, and only at 1x** (20.2/14.1 = 1.43 vs 1.42 unhedged). At 2x it is roughly neutral on that metric (27.2/23.1 = 1.18 vs 29.9/24.3 = 1.23) but still cuts the drawdown by **7.5 points** (−27.3% → −19.8%). And it is unavailable (§5.B).
3. **The 20%-of-funded square-off never fired once at index level in 60 months** — the worst intra-month drawdown from a month-start entry was −7.6%. This is the whole reason index MTF looks safe and single-stock MTF does not.
4. Interest dominates: at 5x you pay ~50% of capital per year in interest alone.

### 7.2 Engine 2 — 65 large caps, one-month MTF holds, 2025

Real equity prices (`experiments/data/b15m_2025_*.pkl`, 15-min bars → daily closes). **Put prices are modelled** at IV = 1.15 × RV20, clipped to [15%, 50%] — no single-stock option quotes exist in this repo, so treat this engine as a **sensitivity test, not a P&L claim**. 650 stock-months per cell.

| Lev | Hedge | Median month | Mean month | % negative | % squared off | Median put prem |
|---|---|---|---|---|---|---|
| 1.0 | none | +0.64% | +0.62% | 46.2% | 0.0% | — |
| 1.0 | 6% put | −0.88% | −0.01% | 53.4% | 0.0% | 1.07% |
| 2.0 | none | −0.47% | −0.70% | 50.5% | **14.2%** | — |
| 2.0 | 6% put | **−3.01%** | −1.59% | 57.1% | 14.2% | 1.07% |
| 2.0 | 10% put | −1.81% | −1.58% | 54.2% | 14.2% | 0.40% |
| 3.0 | none | −0.32% | −0.98% | 51.2% | 6.5% | — |
| 4.0 | none | −0.80% | −1.60% | 51.4% | 4.0% | — |
| 4.0 | 6% put | **−6.74%** | −3.62% | 58.6% | 4.0% | 1.07% |

With the *automatic-only* 80% trigger the square-off rate collapses (2x: 14.2% → 0.0%) and the medians improve by ~0.6pp — but the hedged structures stay firmly negative.

**Buy-and-hold stress, 65 names, full calendar 2025** (`data_buyhold_stress_2025.csv`) — buy on the first session of 2025, hold to the last, honour the 20% rule:

| Lev | Median net | Mean net | % negative | % squared off | % lost > 50% | Worst | Best |
|---|---|---|---|---|---|---|---|
| 1.0x | **+5.8%** | +8.9% | 36.9% | 0.0% | 0.0% | −39.8% | +72.3% |
| 1.5x | **−19.3%** | −11.2% | 83.1% | **80.0%** | 1.5% | −52.0% | +67.8% |
| 2.0x | −35.9% | −14.3% | 75.4% | 63.1% | 4.6% | −74.2% | +130.1% |
| 3.0x | −70.0% | −22.2% | 67.7% | 50.8% | **50.8%** | −118.5% | +188.0% |
| 4.0x | −45.5% | −30.6% | 66.2% | 44.6% | 46.2% | **−162.8%** | +245.8% |

**This is the most important table in the report.** In a year when the median large cap rose 6%, a 1.5x MTF book produced a median **−19.3%** and **80% of names were force-squared at some point** — because a 1.5x position has only a **6.67%** tolerance, and 35% of stock-months touch −5% while the median intra-month drawdown is −3.2%. **The square-off rule, not the interest rate, is what kills MTF.**

At 4x the worst case is **−162.8%** — a negative net worth, i.e. you owe money.

### 7.3 Expected value of each structure

Applying each structure's carry and payoff shape to the 650 observed stock-months (`data_stock_months_2025.csv`):

| Structure | E[P&L per ₹1L per month] | P(win) | p05 | Worst |
|---|---|---|---|---|
| **A** married put 5% @ 4.5x | **−2.61%** | 41.4% | −33.2% | −33.2% |
| **B** collar 5/5 @ 4.5x | **−1.84%** | 50.2% | −26.5% | −26.5% |
| **C** 2x + −10% stop | **+0.83%** | 51.1% | −21.5% | −21.5% |
| D 2x + oversized put | **−5.66%** | 34.2% | — | −17.4% |
| E INFY put @ 3.94x | −4.02% | 38.9% | — | −34.8% |
| unhedged 4.5x, no stop | −0.83% | 49.1% | −58.4% | **−150.4%** |

**Required drift to break even**, solved against the same distribution:

| Structure | Required monthly drift | ≈ annualised |
|---|---|---|
| A married put 4.5x | **+0.71% above the sample mean** → ~1.60%/mo | **≈ +21%/yr** |
| B collar 4.5x | +0.76% → ~1.65%/mo | ≈ +21.7%/yr |
| C 2x + stop | −0.45% → ~0.44%/mo | **≈ +5.4%/yr** |

Against a bar the market has actually cleared recently: **30% of F&O names are above their 200-DMA**, and the median name is −8.7% over 12 months. You would need to pick, in advance, a name that does +21%/yr. That is a stock-selection problem, not a structure problem — and if you can pick +21%/yr names reliably, you do not need 4.4x leverage.

### 7.4 What this backtest does **not** do

Be skeptical of these specifically:

| Limitation | Direction of bias |
|---|---|
| Single-stock put prices are **modelled** (IV = 1.15×RV20), not quoted | could under- or over-state by ~20% in either direction |
| **Engine 2** re-enters at constant leverage every month (a reset), not a true buy-and-hold | **flatters** leverage — it de-risks after losses |
| Option **bid-ask / slippage** is not modelled, only brokerage + STT | **flatters** the hedge in stressed tapes (a 5% OTM strike can trade 3–5% wide) |
| No **gap risk** modelling — the square-off always fills at the close | **flatters** leverage materially; real gap-downs (earnings, news) fill far worse |
| No **Additional Maintenance Margin** calls | flatters leverage |
| 2025 is **one calendar year** of stock data | the 65-name panel may not represent your candidate |
| Engine 2's per-lot economics ignore that you cannot always buy exactly one lot | small |

---

## 8. Risk register

| # | Risk | What actually happens | Mitigation |
|---|---|---|---|
| 1 | **Interest drag** | 14.6% of the funded amount per year, every day including weekends. At 4.42x that is **~50% of your capital per year**. | Hold days, not months. A 10-day hold costs 1/3 of a 30-day hold. |
| 2 | **The square-off is not your stop** | Fires on a close, at 09:15, or on a gap. At 1.5x the tolerance is **6.67%**; at 2x, **10%**. In 2025, 80% of names at 1.5x got squared. | Keep leverage ≤2x and keep the cash to top up, or accept the exit. |
| 3 | **Gap risk** | A −20% earnings gap at 4x is −80% of capital before the put's expiry is even relevant. The put only pays *at expiry* unless you sell it early — and at 09:15 on a gap day you may not get a quote. | Size for the **tail**, never for the stop. Assume −20% overnight is possible on any single name. |
| 4 | **The put covers only its own expiry** | A rolled 21–30-day put caps the *interval*. A slow −3%/month bleed is **completely unhedged** — this is why the naked-put rows in §7.1 have deeper drawdowns than doing nothing. | Understand that the put is crash insurance, not a stop-loss. |
| 5 | **The put does not protect the MTF position** | Long options do not count toward MTF margin. You can be squared off *and* hold a winning put. RMS order is F&O shorts → MTF → long options (last), so the put usually survives — but the equity is gone at the worst price. | Keep 10–15% cash idle for a margin call. |
| 6 | **Lot-size mismatch** | 1 lot of put ≥ 1.2x your position at max MTF leverage, ≥2.3x at 2x. You cannot size the hedge. | Only use names where `lot_notional ÷ (leverage × capital) ≈ 1.0` — 14.4% of the F&O universe. |
| 7 | **Liquidity / exit** | Square-off is a market order. Mid/small caps gap on exit; the put's bid-ask on a 5% OTM strike in a stressed tape can be 3–5% of premium. | ≥₹100 cr/day turnover; stick to the top-10 heaviest F&O names. |
| 8 | **Corporate action** | MTF positions are closed one day before the ex-date for mergers/demergers (not bonus/split/dividend/rights). A surprise demerger (SIEMENS, Apr-2025, −42% raw) is not a loss but *is* a forced exit. | Check the corporate-action calendar before entering. |
| 9 | **VAR increase → additional margin** | A 2-point VAR hike on ₹4.5L is ~₹9,000 of cash you must produce that day. | Keep buffer; avoid names with rising volatility. |
| 10 | **Proceeds are T+1** | You cannot recycle capital same-day. | Plan entry size assuming no intraday reuse. |
| 11 | **Behavioural** | A 4.4x position that is −30% on day 3 is a very different object than a 1x one. The stop feels wrong exactly when it matters. | Pre-commit the exit level in writing before entry. |

---

## 9. Go / no-go

### 9.1 NO-GO conditions (any one is disqualifying)

- **Leverage > 2.0x.** EV is negative at every leverage ≥2 when any hedge is added, and the 2025 buy-and-hold stress gives a median **−35.9%** at 2x and **−70.0%** at 3x.
- **Any structure whose break-even needs more than ~+1%/month.** That covers A (+2.38%), D (+3.73%), E (+2.34%), F (+1.42%). B is cheaper (+0.89%) but caps the upside at +11.8%, so it fails the next test.
- **Any structure whose maximum gain is small relative to its maximum loss and its carry.** B: max +11.8% vs max −26.5%.
- **Any structure that needs more than one lot of option to hedge a position you can actually hold** — i.e. over-hedged by more than ~1.3x.
- **Holding through an earnings date** at >1.5x. Risk #3 in §8.
- **Any position you cannot exit intraday** (turnover < ₹100 cr/day).
- **Any plan that assumes a covered call on MTF shares** until the broker confirms it in writing.
- **Using money you need within 12 months.** A −33% month is a 22.5%-probability event in structure A.

### 9.2 The only GO, if you insist

> **≤2x MTF on one name, hard stop at −10%, no options, 30-day maximum hold, with 15% cash idle.**

Concretely on ₹1,00,000:

| | |
|---|---|
| Position | HDFCBANK 288 shares @ ₹692.80 = **₹1,99,526** |
| Your margin | ₹99,763 (2.0x) |
| Funded | ₹99,763 |
| Interest | ₹1,197/month (1.2% of capital) |
| Put | **none** |
| Break-even | **+0.76%** in 30 days |
| Stop | −10% in the stock = **−₹21,471 (−21.5%)** |
| EV (2025 distribution) | **+0.83%/month** |
| Downside regime change | if the stock gapped −20% overnight you lose **~₹40,000 (40%)**, not 21.5% |

**Conditions attached to the GO:**

1. Only if the name is above its 20-DMA *and* you have a written reason that is not "it fell a lot."
2. Only if you accept that the RMS can square you at −10% at 09:15 on a gap.
3. Only for a defined catalyst window (results, policy event, index inclusion) — not as a standing position. A standing 2x book costs 18%/yr in interest for an asset whose current median 12-month return is −8.7%.
4. Re-run §7.3 on the specific candidate before entry. If the name's own monthly distribution has a mean below +0.44%, the EV is negative at 2x too.
5. Cap total MTF exposure at **one name**. Correlation across large caps in a sell-off is ~0.8; five 2x positions is one 10x position.

### 9.3 If you want the hedge anyway

The only combination that is both executable and defensible is **the put as a partial crash hedge on a max-leverage single lot** (structure A), held for **one catalyst window of ≤3 weeks**, with the understanding that:

- carry is **~7.5% of capital for 3 weeks** (interest 2.9% + 21-day put 4.1% + friction 0.5%),
- the max loss is **−30.1%** (−5% strike × 4.5x, plus carry), not −100%,
- you are paying **~₹4,100 of premium to cap a ₹4.5L position** that you cannot afford to lose 30% of,
- and the EV is negative unless the name clears **+21%/yr**.

That is a *conscious decision to buy insurance at a known price*, not an edge. If you frame it that way — **~₹4,100 for three weeks of a −30% floor on ₹4.5 lakh of stock** — it is at least honest.

---

## 10. Files in this folder

| File | What it is |
|---|---|
| `MTF_HEDGE_PLAN.md` | this report |
| `backtest_mtf_hedge.py` | the two engines (index w/ real option prices; 65 stocks w/ modelled puts) |
| `market_mechanics.py` | option cost curve, carry budget, 2025 buy-and-hold stress |
| `hedge_statistics.py` | put hit rates, stock-month drawdown distribution |
| `rupee_math.py` | the per-structure rupee table |
| `screen_candidates.py` | TradingView + Zerodha MTF + NSE lots join |
| `data_zerodha_mtf_approved.json` | live MTF margin file (1,436 securities) |
| `data_nse_fo_lots_2026-11.csv` | NSE F&O contract master (225 underlyings) |
| `data_universe_nse.csv` | 700-name NSE universe w/ fundamentals |
| `data_candidates.csv` | the 55 screened candidates |
| `data_option_cost_curve.csv` | IV + premium by moneyness and period |
| `data_carry_budget.csv` | carry % of capital by leverage and hedge |
| `data_hedge_statistics.csv` | rolled-put hit rates |
| `data_stock_months_2025.csv` | 650 stock-months (entry, return, MDD, max up) |
| `data_buyhold_stress_2025.csv` | 65 names × 5 leverages, buy-and-hold 2025 |
| `data_structure_math.csv` | structures A–F, per-rupee table |
| `data_backtest_index_summary.csv` / `_nav.csv` | index engine results + daily NAV |
| `data_backtest_stock_summary.csv` / `_trades.csv` | stock engine results |
| `_iv_surface_cache.parquet` | 1.21M-row cleaned IV surface (rebuildable, 28 MB) |

### Reproduce

```bash
cd /home/mysyntax/Documents/Alphashri/stock-screener-ui
.venv/bin/python reports/MTF_HEDGE/screen_candidates.py    # needs network
.venv/bin/python reports/MTF_HEDGE/backtest_mtf_hedge.py   # builds the IV surface on first run (~80 s)
.venv/bin/python reports/MTF_HEDGE/market_mechanics.py
.venv/bin/python reports/MTF_HEDGE/hedge_statistics.py
.venv/bin/python reports/MTF_HEDGE/rupee_math.py
```

### Data hygiene applied

- `experiments/data/b15m_2025_*.pkl` is split/bonus adjusted (no bonus-day jumps across 66 names), **except**:
  - **SIEMENS excluded** — Siemens Energy India demerger, ex-date 2025-04-07, a raw −42.3% that is not a loss.
  - **2025-03-28 dropped for the whole cross-section** — broken bar; INDUSINDBK prints −37.0% and BDL +27.6% on the same date with no neighbouring data.
- `free_cash_flow_ttm` coverage on the India market is **3.7%** — measured here, consistent with the ~3.5% note in `AGENTS.md`. Not used as a gate.
- `backtest/costs.py` in this repo models **intraday** costs (STT 0.025% sell-only, stamp 0.003%). MTF is delivery: **STT 0.1% both sides, stamp 0.015%**. This report uses a delivery-correct cost stack inside `backtest_mtf_hedge.py` and does **not** call the repo's intraday function.

---

### One-line summary

> On ₹1L, MTF interest costs 14.6%/yr on 3.4x your capital, one option lot is 1.0–2.3x your position so you cannot size the hedge, and the broker's 20%-of-funded square-off gives a 2x book only a 10% tolerance. The married put caps the loss at −33% but costs **10.7% of capital per month**; the collar fixes that and is probably not executable; the only structure with positive expected value is **2x, no option, hard stop** — and even that needs the stock to beat +5.4%/yr in a market where only 30% of names are above their 200-DMA.

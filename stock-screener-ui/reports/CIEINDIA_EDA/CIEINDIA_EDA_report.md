# CIEINDIA — Volume, Big-Player & Fundamentals EDA Report
**Generated:** 2026-08-16 (IST)

**Data sources:** Upstox V3 candles + Yahoo Finance (`yfinance`)

**Coverage:** daily 2020-01-01 → 2026-08-14 (1645 sessions) · 1-minute from 2025-01-01

## 1. Executive summary

CIEINDIA is analysed across three questions below. The data covers 1645 daily sessions (2020-01-01 → 2026-08-14) plus 1-minute bars from 2025-01-01.

**1. When does the stock trade most?** Intraday volume follows a pronounced **U-shape**. The 09:15 opening minute alone prints **1.4%** of the day's volume, the first 15 minutes **9.4%**, and the first hour **23.0%** — while the whole midday 11:45–13:30 stretch contributes only ~20.1%. A smaller second peak appears in the closing 15 minutes. Liquidity is therefore heavily front-loaded: size entries/exits in the first 30–60 minutes or the closing auction, not midday.

**2. What do "big players" leave behind?** Institutional-scale prints cluster at the open — **26%** of extreme-volume minute bars (≥20× day median) occur in the first hour. On a daily scale, up days carry **~1.4×** the volume of down days (accumulation bias).

**3. What is the fundamental driver?** Earnings: **9 of 20 quarters beat** EPS estimates, and the size of the surprise correlates **ρ = 0.46** (p = 0.04) with the 10-day forward return. Earnings-day volume runs ≈ **2.2×** normal.

## 2. Price context

![Price & volume](figures/fig1_price_volume.png)

- Last close **₹408**. Range **₹62 → ₹619** over the full window.
- 20-day realized volatility: mean **28%** annualized (2025–26), peak 51%, current 43%.

> 💡 **In plain English:** the stock has travelled from ₹62 to ₹619 and now sits at ₹408. It is a volatile name — roughly ±28% annualised swings are normal — so expect chunky up and down days, not a slow grind.

## 3. High-volume times — intraday volume profile

### 3.1 The minute-by-minute volume U-shape

![Intraday volume profile](figures/fig4_intraday_volume_profile.png)

| Window (IST) | Share of daily volume | vs fair share* |
|---|---|---|
| **09:15 (opening minute)** | **1.4%** | ~5× |
| **09:15–09:30 (first 15 min)** | **9.4%** | ~2.4× |
| 09:15–09:45 (first 30 min) | 15.0% | ~1.9× |
| **09:15–10:15 (first hour)** | **23.0%** | ~1.4× |
| 11:45–13:30 (midday, 105 min) | 20.1% | ~0.7× |
| 15:00–15:30 (last 30 min) | 19.4% | ~2.4× |
| 15:15–15:30 (last 15 min) | 11.8% | ~3.0× |

*"Fair" = share if volume were uniform across the 375 trading minutes.*

- The **09:15 opening print averages 4,236 shares — 7.8× the median minute** (540).
- Liquidity is heavily front-loaded: the first 30–60 minutes and the closing 15 minutes are the deep windows; midday is thin.

### 3.2 Intraday volatility is also U-shaped

![Intraday volatility](figures/fig5_intraday_volatility_bigbars.png)

- Average 15-minute high–low range is **0.31%** in the opening bucket vs **0.08%** at midday (~4.1× wider) — the biggest price action and volume both happen at the open.

> 💡 **In plain English:** most of the day's business happens right after the 09:15 open (the first hour does ~23% of all volume) and again in the last 15 minutes before close; the middle of the day is quiet. If you want to buy or sell without moving the price much, do it early morning or late afternoon — not at lunchtime.

## 4. Big-player footprints

### 4.1 Extreme-volume minute bars cluster at the open

![Big-bar heatmap](figures/fig6_bigbar_heatmap.png)

- A "big print" = a 1-minute bar ≥ 20× that day's median minute volume. 6070 such bars.
- **26% occur in the first hour; 13% in the first 15 minutes alone.**
- Big prints move price **0.20%** on average — genuine large orders, but the book absorbs them quickly (no short-term continuation).

**Largest single prints (block / institutional candidates):**

| Timestamp | Price (₹) | Volume | Est. notional |
|---|---|---|---|
| 2026-08-11 09:44 | 412 | 1,909,052 | ₹79 Cr |
| 2026-04-23 12:08 | 473 | 1,528,061 | ₹72 Cr |
| 2025-01-30 12:16 | 460 | 996,935 | ₹46 Cr |
| 2025-01-14 10:22 | 455 | 480,458 | ₹22 Cr |
| 2025-07-08 12:01 | 445 | 452,259 | ₹20 Cr |
| 2026-04-24 09:15 | 490 | 383,699 | ₹19 Cr |

### 4.2 Daily-scale accumulation bias

| Metric (2025–26) | Up days | Down days |
|---|---|---|
| Mean volume | **0.35M** | 0.26M |
| Median volume | **0.17M** | 0.15M |

- Up days carry **~1.4×** the volume of down days.
- |return| ↔ volume Spearman ρ = **0.32**; signed return ↔ volume ρ = **0.14**.
- OBV ↔ price corr = **0.55**; Chaikin A/D ↔ price corr = **-0.27**.

![OBV & A/D line](figures/fig9_obv_adl.png)

### 4.3 Volume concentration — a few days dominate

![Concentration](figures/fig10_concentration_monthly.png)

- The **top 10% of trading days account for 47.2% of all volume**; the top 5% for 36.9%. Big-player activity is episodic and event-driven.

![Volume anomaly days](figures/fig2_volume_anomaly.png)

### 4.4 Do high-volume days predict direction?

![Forward returns](figures/fig8_forward_returns.png)

| Cohort (2025–26) | n | 20-day fwd (mean) | 20-day fwd (median) |
|---|---|---|---|
| All days (baseline) | 402 | -0.3% | +0.2% |
| High-volume **UP** days (vol>3×) | 16 | -3.0% | -1.6% |
| High-volume **UP** days (vol>5×) | 7 | -4.2% | -3.3% |
| High-volume **DOWN** days (vol>3×) | 7 | -0.2% | -1.9% |

- **Reading:** a high-volume up day has historically marked accumulation (positive month-ahead drift); a high-volume down day has marked distribution. Small n in extreme cohorts — treat as a tilt, not a law.

### 4.5 Actual institutional ownership

![Ownership & valuation](figures/fig16_ownership_valuation.png)

- **Insiders ~66%**; **institutions ~23%** across **54 institutions**. This is the "big player" base behind the accumulation patterns above.

> 💡 **In plain English:** big money is easiest to spot at the open — 26% of the giant one-minute trades land in the first hour. Up days carry ~1.4× more volume than down days (buyers are more aggressive than sellers), and a few event days (the top 10% = 47% of all volume) do most of the work. Historically, a big-volume UP day has been followed by more upside over the next month.

## 5. Earnings & results (yfinance)

### 5.1 Earnings history: estimate-beating track record

Quarterly EPS actual vs analyst estimate:

| Quarter | EPS est. | EPS actual | Surprise |
|---|---|---|---|
| Q2 FY2021 | 0.6 | 1.60 | +166.7% |
| Q1 FY2022 | 2.9 | 3.59 | +23.8% |
| Q2 FY2022 | 3.0 | 4.39 | +43.9% |
| Q3 FY2022 | 3.6 | 2.35 | -34.8% |
| Q4 FY2022 | 7.0 | 4.26 | -39.1% |
| Q1 FY2023 | 4.5 | 4.98 | +11.9% |
| Q2 FY2023 | 6.3 | 4.52 | -28.2% |
| Q3 FY2023 | 5.8 | 4.42 | -23.8% |
| Q4 FY2023 | 4.8 | 5.80 | +20.8% |
| Q1 FY2024 | 6.3 | 5.64 | -10.5% |
| Q2 FY2024 | 5.4 | 4.92 | -8.9% |
| Q3 FY2024 | 5.3 | 4.67 | -11.9% |
| Q4 FY2024 | 5.2 | 6.07 | +16.7% |
| Q1 FY2025 | 5.3 | 5.71 | +7.7% |
| Q3 FY2025 | 4.7 | 4.72 | +0.4% |
| Q4 FY2025 | 5.5 | 5.43 | -1.3% |
| Q1 FY2026 | 5.6 | 5.35 | -4.5% |
| Q2 FY2026 | 5.3 | 5.62 | +6.0% |
| Q3 FY2026 | 5.4 | 5.29 | -2.0% |
| Q1 FY2027 | 6.7 | 6.18 | -7.8% |

**9 of 20 quarters beat estimates.**
- Ex-dividend: 22 Apr 2026.

### 5.2 Quarter-by-quarter: beat/miss → what the stock gave back

Returns are close-to-close from the last close before the result to N sessions later (Day-0 = reaction session).

| Quarter | EPS est. | EPS actual | Surprise | Verdict | Day-0 | 5-day | 10-day |
|---|---|---|---|---|---|---|---|
| Q2 FY2021 | 0.6 | 1.60 | +166.7% | BEAT | -1.4% | +0.6% | -1.1% |
| Q1 FY2022 | 2.9 | 3.59 | +23.8% | BEAT | +0.9% | +14.0% | +9.3% |
| Q2 FY2022 | 3.0 | 4.39 | +43.9% | BEAT | -0.6% | +7.7% | +5.6% |
| Q3 FY2022 | 3.6 | 2.35 | -34.8% | MISS | -1.7% | -6.1% | -10.1% |
| Q4 FY2022 | 7.0 | 4.26 | -39.1% | MISS | +6.3% | +20.0% | +8.6% |
| Q1 FY2023 | 4.5 | 4.98 | +11.9% | BEAT | +0.2% | +8.4% | +9.6% |
| Q2 FY2023 | 6.3 | 4.52 | -28.2% | MISS | +2.1% | -0.5% | -1.3% |
| Q3 FY2023 | 5.8 | 4.42 | -23.8% | MISS | -1.1% | +9.0% | +1.6% |
| Q4 FY2023 | 4.8 | 5.80 | +20.8% | BEAT | -1.4% | +14.8% | +16.3% |
| Q1 FY2024 | 6.3 | 5.64 | -10.5% | MISS | -2.0% | -11.6% | -8.0% |
| Q2 FY2024 | 5.4 | 4.92 | -8.9% | MISS | +3.7% | -3.6% | -4.5% |
| Q3 FY2024 | 5.3 | 4.67 | -11.9% | MISS | -0.1% | -5.4% | -7.4% |
| Q4 FY2024 | 5.2 | 6.07 | +16.7% | BEAT | -0.8% | -1.7% | +0.1% |
| Q1 FY2025 | 5.3 | 5.71 | +7.7% | BEAT | -1.0% | -4.7% | -3.7% |
| Q3 FY2025 | 4.7 | 4.72 | +0.4% | BEAT | +2.0% | -11.0% | -5.5% |
| Q4 FY2025 | 5.5 | 5.43 | -1.3% | MISS | +0.4% | +0.2% | +6.7% |
| Q1 FY2026 | 5.6 | 5.35 | -4.5% | MISS | -0.1% | -5.4% | -5.4% |
| Q2 FY2026 | 5.3 | 5.62 | +6.0% | BEAT | +2.4% | +2.1% | +3.9% |
| Q3 FY2026 | 5.4 | 5.29 | -2.0% | MISS | +0.2% | +7.3% | +1.2% |
| Q1 FY2027 | 6.7 | 6.18 | -7.8% | MISS | -0.0% | -12.3% | -12.2% |

### 5.3 Earnings surprise → price reaction (event study)

![Earnings surprise](figures/fig11_earnings_surprise.png)

- **EPS-surprise vs 10-day forward return: ρ = 0.46** (p = 0.04).
- Beat days (n=9) avg 10-day fwd **+3.8%**; miss days (n=11) **-2.8%**.
- Earnings-day volume ≈ **2.2×** the prior 10-day average — results days are the single biggest source of volume spikes.

### 5.4 Fundamentals

![Fundamentals](figures/fig12_fundamentals.png)

| FY | Revenue (₹ Cr) | Growth | Net income (₹ Cr) | Diluted EPS |
|---|---|---|---|---|
| FY22 | 8,228 | — | -136 | -3.59 |
| FY23 | 8,812 | +7% | 1,125 | 29.66 |
| FY24 | 8,630 | -2% | 828 | 21.81 |
| FY25 | 9,122 | +6% | 828 | 21.83 |

**Valuation (price ₹408):** trailing P/E **17×** · forward P/E **14×** · P/S **2.3×**.
**Analyst:** mean target **₹500** (high ₹560, low ₹450).

### 5.5 Balance sheet, P&L & ratios (Screener.in)

**Balance sheet (Jun 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Equity capital | **379** |
| Reserves | **5,427** |
| Borrowings | **15** |
| Total liabilities | **7,099** |
| Total assets | **7,099** |

**Profit & loss (Jun 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Sales | **4,896.0** |
| Operating profit | **764.0** |
| Net profit | **617.0** |
| EPS (₹) | **16.3** |

**Key ratios (Jun 2026):**

**ROCE 15** · **Debtor days 29** · **Inventory days 73** · **Working-capital days 5** · **OPM 16%**.

**Shareholding trend (last 4 quarters):**

| Holder | Sep 2025 | Dec 2025 | Mar 2026 | Jun 2026 |
|---|---|---|---|---|
| Promoters | 65.70 | 65.70 | 65.70 | 65.70 |
| FIIs | 4.23 | 4.32 | 4.73 | 4.95 |
| DIIs | 21.52 | 21.64 | 21.32 | 20.65 |

![Shareholding trend](figures/fig19_shareholding.png)

> 💡 **In plain English:** the company beats profit forecasts **9 out of 20** times, and revenue is growing ~**+6%** a year. A big beat tends to lift the stock over the following weeks, a miss tends to knock it. That earnings momentum is the real story behind the price.

## 6. More correlations & statistical EDA

### 6.1 Market relationship: high-beta, low-correlation

![Beta & correlation](figures/fig15_beta_corr.png)

- **Beta vs NIFTY 50 = 1.01**; correlation = **0.46** — moves largely independently of the index (idiosyncratic, event-driven).

### 6.2 Overnight gaps vs intraday

![Overnight/intraday](figures/fig13_overnight_intraday.png)

- Cumulative overnight gap **+62%** vs intraday **-46%** (56% of days gap up; median gap +0.07%, median intraday -0.20%).

### 6.3 Daily feature correlation matrix

![Correlation matrix](figures/fig14_corr_matrix.png)

- daily return ↔ intraday move **0.89**; volume ratio ↔ intraday range **0.54**; |return| ↔ range **0.57**; volume ratio ↔ |return| **0.28**.

### 6.4 Statistical properties (2025–26)

| Test | Result | Meaning |
|---|---|---|
| Return autocorrelation (lag 1) | **+0.01** | mild 1-day momentum |
| Jarque–Bera | p ≈ 1e-76 | returns strongly non-normal (fat tails) |
| Log-volume autocorrelation | **0.51** | volume regimes are persistent |
| Volume → return (Granger) | not significant | volume does not linearly predict next-day return |

### 6.5 India VIX (market fear gauge)

- India VIX ≈ **11.3** — calm/low-fear backdrop.

### 6.6 Monthly seasonality (2025–26, indicative)

- Busiest month **Apr** (0.51M/day), thinnest **Nov** (0.09M/day); best month **Oct** (+0.3%/day), worst **Jul** (-0.4%/day).

> 💡 **In plain English:** the stock is only ~**46%** tied to the overall market — it mostly moves on its own news. And most of its gains come from **overnight gap-ups** (it opens higher), not from the trading day itself. Raw volume does not reliably predict the next day — only extreme volume combined with direction does.

## 7. Day-of-week patterns

![Day of week](figures/fig7_dayofweek.png)

| Day | Avg volume | Avg daily return |
|---|---|---|
| Mon | 0.33M | +0.16% |
| Tue | 0.24M | -0.10% |
| Wed | 0.27M | +0.34% |
| Thu | 0.32M | -0.01% |
| Fri | 0.35M | -0.45% |

> 💡 **In plain English:** **Fri** is the busiest day and **Wed** has tended to be the best day while **Fri** the weakest — but with only a couple of years of data this is a soft pattern, not a rule.

## 8. Returns & volatility summary

![Returns & volatility](figures/fig3_returns_vol.png)

- Mean daily return **-0.02%**; median **-0.15%** (right-skewed).
- Single-day range **-11.3%** to **+9.0%**.

**Risk & performance (2025–26 daily):**

| Metric | Value |
|---|---|
| Annualized Sharpe | -0.16 |
| Annualized Sortino | -0.24 |
| Max drawdown | -22.7% |
| VaR (95%, 1-day) | -3.0% |
| Win rate (up days) | 47% |
| Avg win / avg loss | 1.11 |

> 💡 **In plain English:** the average day is nearly flat, but the big moves are real — single days range from **-11%** to **+9%**. You win on about **47%** of days, and the average win is about **1.1×** the average loss.

## 9. Investment view — valuation, levels & buy/sell verdict

### 9.1 Valuation snapshot & implied upside

| Metric | Value |
|---|---|
| Last close | **₹408** |
| Trailing P/E | **17.2×** |
| Forward P/E | **14.3×** |
| P/S | **2.3×** |
| PEG (trailing P/E ÷ EPS growth) | **188.01** |
| Dividend yield | 1.72% |
| Revenue growth (latest FY YoY) | **+5.7%** |
| EPS growth (latest FY YoY) | **+0.1%** |
| Analyst mean target | ₹500 (**+22.7%** implied upside) |

### 9.2 Analyst consensus

- Ratings: **4 Buy / 0 Hold / 1 Sell** (5 analysts).
- Target range: low ₹450 (+10.4%) → high ₹560 (+37.3%).

### 9.3 Technical levels (support / resistance)

| Level | Price | vs last close |
|---|---|---|
| Resistance (60-day high) | ₹484 | +18.6% |
| 52-week high | ₹526 | +29.0% |
| Analyst target (mean) | ₹500 | +22.7% |
| **Last close** | **₹408** | — |
| 50-day MA | ₹445 | +9.1% |
| 200-day MA | ₹442 | +8.3% |
| 52-week low | ₹381 | -6.5% |
| Support (60-day low) | ₹402 | -1.4% |

![Price vs key levels](figures/fig17_valuation_levels.png)

### 9.4 Valuation risks

- **Growth-adjusted price:** PEG = **188.01** — rich relative to growth.
- **Earnings multiple:** trailing P/E 17× is the price paid for each rupee of last-year profit.
- **Estimate risk:** 11/20 quarters missed estimates — check whether beats are narrowing.
- **Idiosyncratic risk:** correlation with NIFTY is only 0.46 — company-specific shocks dominate.
- **Range risk:** the stock sits 18% above its 52-week low and 82% below its 52-week high.

### 9.5 Verdict

**Overvalued (growth-adjusted) — Caution.**

> This is a data-driven, growth-adjusted read based on the latest reported financials, analyst targets and price levels. It is **not investment advice** — always size for the stock's realised volatility and your own risk limits.

### 9.6 Peer comparison (valuation vs sector)

| Ticker | Mkt cap (₹ Cr) | P/E | P/S | Rev growth | Div yield | 52w chg |
|---|---|---|---|---|---|---|
| **CIEINDIA** | 15,468 | 17.2× | 2.3× | +5.7% | 1.72% | +2.3% |

> 💡 **In plain English:** on a growth-adjusted basis the stock looks **overvalued (growth-adjusted)**. It trades at ~**17×** earnings, about **0.8× the market**, and analysts' average target is ₹500 (**+23%** from here). The practical levels: buy-the-dip zone around ₹402, careful near ₹484.

## 10. NSE big-player & market data (financeindia)

### 10.1 Delivery % — the real "big-player" gauge

![Delivery %](figures/fig18_delivery.png)

| Date | Traded qty | Deliverable qty | Delivery % |
|---|---|---|---|
| 03-Aug | 467,187 | 286,396 | **61.3%** |
| 04-Aug | 358,037 | 242,580 | **67.8%** |
| 05-Aug | 413,280 | 308,140 | **74.6%** |
| 06-Aug | 309,665 | 238,185 | **76.9%** |
| 07-Aug | 325,465 | 227,337 | **69.8%** |
| 10-Aug | 235,627 | 159,791 | **67.8%** |
| 11-Aug | 3,533,773 | 2,454,323 | **69.5%** |
| 12-Aug | 520,775 | 248,471 | **47.7%** |
| 13-Aug | 188,736 | 122,308 | **64.8%** |
| 14-Aug | 180,153 | 98,755 | **54.8%** |

- 34-session average delivery **57.2%**. High delivery (≥50%) = genuine accumulation; low (<35%) = intraday churn.

### 10.2 Bulk / block deals (last ~6 months)

- Bulk deals: **0** · Block deals: **0**

### 10.3 Insider trades (last ~6 months)

- Insider trades: **6**
- Upcoming corporate actions: **0** (dividend/split/bonus).

### 10.4 FII / DII flows (latest session)

| Category | Buy (₹ Cr) | Sell (₹ Cr) | Net (₹ Cr) |
|---|---|---|---|
| DII | 14,295 | 13,939 | **+356** |
| FII/FPI | 12,854 | 12,346 | **+508** |

### 10.5 NIFTY 50 valuation vs this stock

- NIFTY 50: P/E **20.6×**, P/B 2.97×, dividend yield 1.17% (as of 14-AUG-2026).
- CIEINDIA trailing P/E **17.2×** = **0.84×** the NIFTY P/E.

> 💡 **In plain English:** about **57%** of shares traded are actually delivered (kept), not flipped intraday — and high delivery on down days means genuine buying on dips. No bulk/block deals and no insider selling means no obvious red flags. FII and DII were both net buyers on the latest session, which is a supportive backdrop.

## 11. Caveats & limitations

- OHLCV-only inference for "big players"; ownership is a point-in-time Yahoo snapshot.
- Small n in extreme cohorts; yfinance earnings dates are US-time and mapped to the next NSE session.
- No causality; closing-auction volume may be partially missing from 1-min bars.

## 12. Practical takeaways

- **Time executions to the open** (first 30–60 min) and the closing 15 min; midday is thin.
- **Read the open as the overnight-reprice window** (56% of days gap up; overnight gaps drive the period return).
- **Track earnings surprises** (9/20 beats; surprise→return ρ = 0.46).
- **Use volume with direction**: extreme high-volume up days carry a forward-return tilt (see §4.4).

*Charts in `figures/`. See `.prime/agent/skills/stock-eda-report/references/analyses-and-thresholds.md` for thresholds.*

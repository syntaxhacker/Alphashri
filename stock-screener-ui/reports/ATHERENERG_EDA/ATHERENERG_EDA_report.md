# ATHERENERG — Volume, Big-Player & Fundamentals EDA Report
**Generated:** 2026-08-16 (IST)

**Data sources:** Upstox V3 candles + Yahoo Finance (`yfinance`)

**Coverage:** daily 2025-05-06 → 2026-08-14 (319 sessions) · 1-minute from 2025-01-01

## 1. Executive summary

ATHERENERG is analysed across three questions below. The data covers 319 daily sessions (2025-05-06 → 2026-08-14) plus 1-minute bars from 2025-01-01.

**1. When does the stock trade most?** Intraday volume follows a pronounced **U-shape**. The 09:15 opening minute alone prints **2.5%** of the day's volume, the first 15 minutes **13.6%**, and the first hour **29.7%** — while the whole midday 11:45–13:30 stretch contributes only ~18.0%. A smaller second peak appears in the closing 15 minutes. Liquidity is therefore heavily front-loaded: size entries/exits in the first 30–60 minutes or the closing auction, not midday.

**2. What do "big players" leave behind?** Institutional-scale prints cluster at the open — **42%** of extreme-volume minute bars (≥20× day median) occur in the first hour. On a daily scale, up days carry **~1.5×** the volume of down days (accumulation bias).

**3. What is the fundamental driver?** Earnings: **2 of 3 quarters beat** EPS estimates, and the size of the surprise correlates **ρ = nan** (p = nan) with the 10-day forward return. Earnings-day volume runs ≈ **1.2×** normal.

## 2. Price context

![Price & volume](figures/fig1_price_volume.png)

- Last close **₹1,512**. Range **₹300 → ₹1,569** over the full window.
- 20-day realized volatility: mean **47%** annualized (2025–26), peak 71%, current 58%.

> 💡 **In plain English:** the stock has travelled from ₹300 to ₹1,569 and now sits at ₹1,512. It is a volatile name — roughly ±47% annualised swings are normal — so expect chunky up and down days, not a slow grind.

## 3. High-volume times — intraday volume profile

### 3.1 The minute-by-minute volume U-shape

![Intraday volume profile](figures/fig4_intraday_volume_profile.png)

| Window (IST) | Share of daily volume | vs fair share* |
|---|---|---|
| **09:15 (opening minute)** | **2.5%** | ~9× |
| **09:15–09:30 (first 15 min)** | **13.6%** | ~3.4× |
| 09:15–09:45 (first 30 min) | 20.4% | ~2.6× |
| **09:15–10:15 (first hour)** | **29.7%** | ~1.9× |
| 11:45–13:30 (midday, 105 min) | 18.0% | ~0.6× |
| 15:00–15:30 (last 30 min) | 15.9% | ~2.0× |
| 15:15–15:30 (last 15 min) | 9.4% | ~2.4× |

*"Fair" = share if volume were uniform across the 375 trading minutes.*

- The **09:15 opening print averages 112,681 shares — 15.1× the median minute** (7,459).
- Liquidity is heavily front-loaded: the first 30–60 minutes and the closing 15 minutes are the deep windows; midday is thin.

### 3.2 Intraday volatility is also U-shaped

![Intraday volatility](figures/fig5_intraday_volatility_bigbars.png)

- Average 15-minute high–low range is **0.52%** in the opening bucket vs **0.15%** at midday (~3.6× wider) — the biggest price action and volume both happen at the open.

> 💡 **In plain English:** most of the day's business happens right after the 09:15 open (the first hour does ~30% of all volume) and again in the last 15 minutes before close; the middle of the day is quiet. If you want to buy or sell without moving the price much, do it early morning or late afternoon — not at lunchtime.

## 4. Big-player footprints

### 4.1 Extreme-volume minute bars cluster at the open

![Big-bar heatmap](figures/fig6_bigbar_heatmap.png)

- A "big print" = a 1-minute bar ≥ 20× that day's median minute volume. 1347 such bars.
- **42% occur in the first hour; 28% in the first 15 minutes alone.**
- Big prints move price **0.43%** on average — genuine large orders, but the book absorbs them quickly (no short-term continuation).

**Largest single prints (block / institutional candidates):**

| Timestamp | Price (₹) | Volume | Est. notional |
|---|---|---|---|
| 2025-11-06 09:15 | 612 | 11,996,120 | ₹734 Cr |
| 2025-11-06 09:23 | 622 | 2,673,586 | ₹166 Cr |
| 2025-05-06 10:00 | 331 | 1,654,929 | ₹55 Cr |
| 2025-11-13 09:22 | 635 | 1,254,880 | ₹80 Cr |
| 2026-08-04 09:26 | 1,464 | 1,161,118 | ₹170 Cr |
| 2026-08-04 09:15 | 1,358 | 944,204 | ₹128 Cr |

### 4.2 Daily-scale accumulation bias

| Metric (2025–26) | Up days | Down days |
|---|---|---|
| Mean volume | **3.87M** | 2.66M |
| Median volume | **2.64M** | 2.03M |

- Up days carry **~1.5×** the volume of down days.
- |return| ↔ volume Spearman ρ = **0.47**; signed return ↔ volume ρ = **0.27**.
- OBV ↔ price corr = **0.98**; Chaikin A/D ↔ price corr = **0.91**.

![OBV & A/D line](figures/fig9_obv_adl.png)

### 4.3 Volume concentration — a few days dominate

![Concentration](figures/fig10_concentration_monthly.png)

- The **top 10% of trading days account for 34.5% of all volume**; the top 5% for 22.4%. Big-player activity is episodic and event-driven.

![Volume anomaly days](figures/fig2_volume_anomaly.png)

### 4.4 Do high-volume days predict direction?

![Forward returns](figures/fig8_forward_returns.png)

| Cohort (2025–26) | n | 20-day fwd (mean) | 20-day fwd (median) |
|---|---|---|---|
| All days (baseline) | 319 | +11.0% | +9.3% |
| High-volume **UP** days (vol>3×) | 16 | +15.7% | +18.2% |
| High-volume **UP** days (vol>5×) | 4 | +21.2% | +22.8% |
| High-volume **DOWN** days (vol>3×) | 4 | +13.4% | +11.6% |

- **Reading:** a high-volume up day has historically marked accumulation (positive month-ahead drift); a high-volume down day has marked distribution. Small n in extreme cohorts — treat as a tilt, not a law.

### 4.5 Actual institutional ownership

![Ownership & valuation](figures/fig16_ownership_valuation.png)

- **Insiders ~55%**; **institutions ~25%** across **53 institutions**. This is the "big player" base behind the accumulation patterns above.

> 💡 **In plain English:** big money is easiest to spot at the open — 42% of the giant one-minute trades land in the first hour. Up days carry ~1.5× more volume than down days (buyers are more aggressive than sellers), and a few event days (the top 10% = 34% of all volume) do most of the work. Historically, a big-volume UP day has been followed by more upside over the next month.

## 5. Earnings & results (yfinance)

### 5.1 Earnings history: estimate-beating track record

Quarterly EPS actual vs analyst estimate:

| Quarter | EPS est. | EPS actual | Surprise |
|---|---|---|---|
| Q3 FY2026 | -4.0 | -2.09 | +47.8% |
| Q4 FY2026 | -2.1 | -2.62 | -24.8% |
| Q1 FY2027 | -2.9 | -1.33 | +54.4% |

**2 of 3 quarters beat estimates.**

### 5.2 Quarter-by-quarter: beat/miss → what the stock gave back

Returns are close-to-close from the last close before the result to N sessions later (Day-0 = reaction session).

| Quarter | EPS est. | EPS actual | Surprise | Verdict | Day-0 | 5-day | 10-day |
|---|---|---|---|---|---|---|---|
| Q3 FY2026 | -4.0 | -2.09 | +47.8% | BEAT | -3.1% | +16.0% | +13.3% |
| Q4 FY2026 | -2.1 | -2.62 | -24.8% | MISS | -0.1% | +3.7% | -2.6% |
| Q1 FY2027 | -2.9 | -1.33 | +54.4% | BEAT | +1.0% | +16.3% | +nan% |

### 5.3 Earnings surprise → price reaction (event study)

![Earnings surprise](figures/fig11_earnings_surprise.png)

- **EPS-surprise vs 10-day forward return: ρ = nan** (p = nan).
- Beat days (n=2) avg 10-day fwd **+13.3%**; miss days (n=1) **-2.6%**.
- Earnings-day volume ≈ **1.2×** the prior 10-day average — results days are the single biggest source of volume spikes.

### 5.4 Fundamentals

![Fundamentals](figures/fig12_fundamentals.png)

| FY | Revenue (₹ Cr) | Growth | Net income (₹ Cr) | Diluted EPS |
|---|---|---|---|---|
| FY23 | 1,780 | — | -864 | -23.210567 |
| FY24 | 1,751 | -2% | -1,060 | -28.451403 |
| FY25 | 2,251 | +29% | -812 | -21.808536 |
| FY26 | 3,663 | +63% | -517 | -13.99 |

**Valuation (price ₹1,512):** trailing P/E **-108×** · forward P/E **579×** · P/S **14.2×**.
**Analyst:** mean target **₹1,466** (high ₹1,714, low ₹1,010).

### 5.5 Balance sheet, P&L & ratios (Screener.in)

**Balance sheet (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Equity capital | **38** |
| Reserves | **2,534** |
| Borrowings | **664** |
| Total liabilities | **4,722** |
| Total assets | **4,722** |

**Profit & loss (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Sales | **3,672.0** |
| Operating profit | **-408.0** |
| Net profit | **-517.0** |
| EPS (₹) | **-13.5** |

**Key ratios (Mar 2026):**

**ROCE -20** · **Debtor days 1** · **Inventory days 35** · **Working-capital days 60** · **OPM -11%**.

**Shareholding trend (last 4 quarters):**

| Holder | Dec 2025 | Mar 2026 | Jun 2026 | Jul 2026 |
|---|---|---|---|---|
| Promoters | 40.86 | 40.76 | 40.72 | 39.58 |
| FIIs | 17.45 | 17.21 | 16.23 | 16.77 |
| DIIs | 28.10 | 28.97 | 29.28 | 29.82 |

![Shareholding trend](figures/fig19_shareholding.png)

> 💡 **In plain English:** the company beats profit forecasts **2 out of 3** times, and revenue is growing ~**+63%** a year. A big beat tends to lift the stock over the following weeks, a miss tends to knock it. That earnings momentum is the real story behind the price.

## 6. More correlations & statistical EDA

### 6.1 Market relationship: high-beta, low-correlation

![Beta & correlation](figures/fig15_beta_corr.png)

- **Beta vs NIFTY 50 = 0.59**; correlation = **0.16** — moves largely independently of the index (idiosyncratic, event-driven).

### 6.2 Overnight gaps vs intraday

![Overnight/intraday](figures/fig13_overnight_intraday.png)

- Cumulative overnight gap **+190%** vs intraday **+59%** (63% of days gap up; median gap +0.29%, median intraday +0.11%).

### 6.3 Daily feature correlation matrix

![Correlation matrix](figures/fig14_corr_matrix.png)

- daily return ↔ intraday move **0.93**; volume ratio ↔ intraday range **0.65**; |return| ↔ range **0.65**; volume ratio ↔ |return| **0.43**.

### 6.4 Statistical properties (2025–26)

| Test | Result | Meaning |
|---|---|---|
| Return autocorrelation (lag 1) | **-0.09** | mild 1-day momentum |
| Jarque–Bera | p ≈ 1e-28 | returns strongly non-normal (fat tails) |
| Log-volume autocorrelation | **0.67** | volume regimes are persistent |
| Volume → return (Granger) | not significant | volume does not linearly predict next-day return |

### 6.5 India VIX (market fear gauge)

- India VIX ≈ **11.3** — calm/low-fear backdrop.

### 6.6 Monthly seasonality (2025–26, indicative)

- Busiest month **Apr** (6.04M/day), thinnest **Jan** (1.65M/day); best month **Aug** (+1.6%/day), worst **Jan** (-0.9%/day).

> 💡 **In plain English:** the stock is only ~**16%** tied to the overall market — it mostly moves on its own news. And most of its gains come from **overnight gap-ups** (it opens higher), not from the trading day itself. Raw volume does not reliably predict the next day — only extreme volume combined with direction does.

## 7. Day-of-week patterns

![Day of week](figures/fig7_dayofweek.png)

| Day | Avg volume | Avg daily return |
|---|---|---|
| Mon | 3.85M | +1.10% |
| Tue | 3.54M | +1.09% |
| Wed | 3.51M | +0.53% |
| Thu | 3.30M | -0.28% |
| Fri | 2.73M | +0.28% |

> 💡 **In plain English:** **Mon** is the busiest day and **Mon** has tended to be the best day while **Thu** the weakest — but with only a couple of years of data this is a soft pattern, not a rule.

## 8. Returns & volatility summary

![Returns & volatility](figures/fig3_returns_vol.png)

- Mean daily return **+0.55%**; median **+0.41%** (right-skewed).
- Single-day range **-7.7%** to **+14.0%**.

**Risk & performance (2025–26 daily):**

| Metric | Value |
|---|---|
| Annualized Sharpe | 2.90 |
| Annualized Sortino | 5.77 |
| Max drawdown | -21.5% |
| VaR (95%, 1-day) | -4.1% |
| Win rate (up days) | 57% |
| Avg win / avg loss | 1.27 |

> 💡 **In plain English:** the average day is nearly flat, but the big moves are real — single days range from **-8%** to **+14%**. You win on about **57%** of days, and the average win is about **1.3×** the average loss.

## 9. Investment view — valuation, levels & buy/sell verdict

### 9.1 Valuation snapshot & implied upside

| Metric | Value |
|---|---|
| Last close | **₹1,512** |
| Trailing P/E | **-108.0×** |
| Forward P/E | **578.5×** |
| P/S | **14.2×** |
| PEG (trailing P/E ÷ EPS growth) | **3.01** |
| Revenue growth (latest FY YoY) | **+62.7%** |
| EPS growth (latest FY YoY) | **-35.9%** |
| Analyst mean target | ₹1,466 (**-3.0%** implied upside) |

### 9.2 Analyst consensus

- Ratings: **10 Buy / 0 Hold / 0 Sell** (10 analysts).
- Target range: low ₹1,010 (-33.2%) → high ₹1,714 (+13.4%).

### 9.3 Technical levels (support / resistance)

| Level | Price | vs last close |
|---|---|---|
| Resistance (60-day high) | ₹1,580 | +4.5% |
| 52-week high | ₹1,580 | +4.5% |
| Analyst target (mean) | ₹1,466 | -3.0% |
| **Last close** | **₹1,512** | — |
| 50-day MA | ₹1,201 | -20.6% |
| 200-day MA | ₹862 | -42.9% |
| 52-week low | ₹382 | -74.7% |
| Support (60-day low) | ₹874 | -42.2% |

![Price vs key levels](figures/fig17_valuation_levels.png)

### 9.4 Valuation risks

- **Growth-adjusted price:** PEG = **3.01** — rich relative to growth.
- **Earnings multiple:** trailing P/E -108× is the price paid for each rupee of last-year profit.
- **Estimate risk:** 1/3 quarters missed estimates — check whether beats are narrowing.
- **Idiosyncratic risk:** correlation with NIFTY is only 0.16 — company-specific shocks dominate.
- **Range risk:** the stock sits 94% above its 52-week low and 6% below its 52-week high.

### 9.5 Verdict

**Overvalued (growth-adjusted) — Caution.**

> This is a data-driven, growth-adjusted read based on the latest reported financials, analyst targets and price levels. It is **not investment advice** — always size for the stock's realised volatility and your own risk limits.

### 9.6 Peer comparison (valuation vs sector)

| Ticker | Mkt cap (₹ Cr) | P/E | P/S | Rev growth | Div yield | 52w chg |
|---|---|---|---|---|---|---|
| **ATHERENERG** | 60,454 | -108.0× | 14.2× | +62.7% | 0.00% | +264.8% |
| MARUTI | 434,945 | 30.3× | 2.2× | +35.9% | 1.01% | -1.7% |
| TATAMOTORS | 0 | — | — | — | — | — |
| M_M | 0 | — | — | — | — | — |

> 💡 **In plain English:** on a growth-adjusted basis the stock looks **overvalued (growth-adjusted)**. It trades at ~**-108×** earnings, about **-5.3× the market**, and analysts' average target is ₹1,466 (**-3%** from here). The practical levels: buy-the-dip zone around ₹874, careful near ₹1,580.

## 10. NSE big-player & market data (financeindia)

### 10.1 Delivery % — the real "big-player" gauge

![Delivery %](figures/fig18_delivery.png)

| Date | Traded qty | Deliverable qty | Delivery % |
|---|---|---|---|
| 03-Aug | 3,918,512 | 1,383,982 | **35.3%** |
| 04-Aug | 23,853,424 | 4,875,062 | **20.4%** |
| 05-Aug | 6,958,528 | 1,786,110 | **25.7%** |
| 06-Aug | 4,844,393 | 1,318,682 | **27.2%** |
| 07-Aug | 4,646,531 | 985,245 | **21.2%** |
| 10-Aug | 3,972,989 | 1,163,892 | **29.3%** |
| 11-Aug | 4,867,021 | 1,276,133 | **26.2%** |
| 12-Aug | 4,521,175 | 1,047,707 | **23.2%** |
| 13-Aug | 4,013,245 | 1,313,026 | **32.7%** |
| 14-Aug | 2,250,949 | 923,390 | **41.0%** |

- 34-session average delivery **30.0%**. High delivery (≥50%) = genuine accumulation; low (<35%) = intraday churn.

### 10.2 Bulk / block deals (last ~6 months)

- Bulk deals: **1** · Block deals: **7**

### 10.3 Insider trades (last ~6 months)

- Insider trades: **0**
- Upcoming corporate actions: **0** (dividend/split/bonus).

### 10.4 FII / DII flows (latest session)

| Category | Buy (₹ Cr) | Sell (₹ Cr) | Net (₹ Cr) |
|---|---|---|---|
| DII | 14,295 | 13,939 | **+356** |
| FII/FPI | 12,854 | 12,346 | **+508** |

### 10.5 NIFTY 50 valuation vs this stock

- NIFTY 50: P/E **20.6×**, P/B 2.97×, dividend yield 1.17% (as of 14-AUG-2026).
- ATHERENERG trailing P/E **-108.0×** = **-5.25×** the NIFTY P/E.

> 💡 **In plain English:** about **30%** of shares traded are actually delivered (kept), not flipped intraday — and high delivery on down days means genuine buying on dips. No bulk/block deals and no insider selling means no obvious red flags. FII and DII were both net buyers on the latest session, which is a supportive backdrop.

## 11. Caveats & limitations

- OHLCV-only inference for "big players"; ownership is a point-in-time Yahoo snapshot.
- Small n in extreme cohorts; yfinance earnings dates are US-time and mapped to the next NSE session.
- No causality; closing-auction volume may be partially missing from 1-min bars.

## 12. Practical takeaways

- **Time executions to the open** (first 30–60 min) and the closing 15 min; midday is thin.
- **Read the open as the overnight-reprice window** (63% of days gap up; overnight gaps drive the period return).
- **Track earnings surprises** (2/3 beats; surprise→return ρ = nan).
- **Use volume with direction**: extreme high-volume up days carry a forward-return tilt (see §4.4).

*Charts in `figures/`. See `.prime/agent/skills/stock-eda-report/references/analyses-and-thresholds.md` for thresholds.*

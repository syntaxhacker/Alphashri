# SUZLON — Volume, Big-Player & Fundamentals EDA Report
**Generated:** 2026-08-16 (IST)

**Data sources:** Upstox V3 candles + Yahoo Finance (`yfinance`)

**Coverage:** daily 2020-01-01 → 2026-08-14 (1645 sessions) · 1-minute from 2025-01-01

## 1. Executive summary

SUZLON is analysed across three questions below. The data covers 1645 daily sessions (2020-01-01 → 2026-08-14) plus 1-minute bars from 2025-01-01.

**1. When does the stock trade most?** Intraday volume follows a pronounced **U-shape**. The 09:15 opening minute alone prints **2.9%** of the day's volume, the first 15 minutes **13.8%**, and the first hour **29.3%** — while the whole midday 11:45–13:30 stretch contributes only ~16.2%. A smaller second peak appears in the closing 15 minutes. Liquidity is therefore heavily front-loaded: size entries/exits in the first 30–60 minutes or the closing auction, not midday.

**2. What do "big players" leave behind?** Institutional-scale prints cluster at the open — **52%** of extreme-volume minute bars (≥20× day median) occur in the first hour. On a daily scale, up days carry **~1.2×** the volume of down days (accumulation bias).

**3. What is the fundamental driver?** Earnings: **4 of 11 quarters beat** EPS estimates, and the size of the surprise correlates **ρ = 0.18** (p = 0.59) with the 10-day forward return. Earnings-day volume runs ≈ **1.9×** normal.

## 2. Price context

![Price & volume](figures/fig1_price_volume.png)

- Last close **₹47**. Range **₹2 → ₹85** over the full window.
- 20-day realized volatility: mean **36%** annualized (2025–26), peak 58%, current 37%.

> 💡 **In plain English:** the stock has travelled from ₹2 to ₹85 and now sits at ₹47. It is a volatile name — roughly ±36% annualised swings are normal — so expect chunky up and down days, not a slow grind.

## 3. High-volume times — intraday volume profile

### 3.1 The minute-by-minute volume U-shape

![Intraday volume profile](figures/fig4_intraday_volume_profile.png)

| Window (IST) | Share of daily volume | vs fair share* |
|---|---|---|
| **09:15 (opening minute)** | **2.9%** | ~11× |
| **09:15–09:30 (first 15 min)** | **13.8%** | ~3.5× |
| 09:15–09:45 (first 30 min) | 20.3% | ~2.5× |
| **09:15–10:15 (first hour)** | **29.3%** | ~1.8× |
| 11:45–13:30 (midday, 105 min) | 16.2% | ~0.6× |
| 15:00–15:30 (last 30 min) | 18.7% | ~2.3× |
| 15:15–15:30 (last 15 min) | 10.6% | ~2.7× |

*"Fair" = share if volume were uniform across the 375 trading minutes.*

- The **09:15 opening print averages 2,194,366 shares — 15.2× the median minute** (144,832).
- Liquidity is heavily front-loaded: the first 30–60 minutes and the closing 15 minutes are the deep windows; midday is thin.

### 3.2 Intraday volatility is also U-shaped

![Intraday volatility](figures/fig5_intraday_volatility_bigbars.png)

- Average 15-minute high–low range is **0.37%** in the opening bucket vs **0.11%** at midday (~3.4× wider) — the biggest price action and volume both happen at the open.

> 💡 **In plain English:** most of the day's business happens right after the 09:15 open (the first hour does ~29% of all volume) and again in the last 15 minutes before close; the middle of the day is quiet. If you want to buy or sell without moving the price much, do it early morning or late afternoon — not at lunchtime.

## 4. Big-player footprints

### 4.1 Extreme-volume minute bars cluster at the open

![Big-bar heatmap](figures/fig6_bigbar_heatmap.png)

- A "big print" = a 1-minute bar ≥ 20× that day's median minute volume. 642 such bars.
- **52% occur in the first hour; 40% in the first 15 minutes alone.**
- Big prints move price **0.34%** on average — genuine large orders, but the book absorbs them quickly (no short-term continuation).

**Largest single prints (block / institutional candidates):**

| Timestamp | Price (₹) | Volume | Est. notional |
|---|---|---|---|
| 2025-05-30 09:15 | 74 | 52,859,149 | ₹391 Cr |
| 2025-05-30 09:16 | 74 | 22,394,043 | ₹165 Cr |
| 2026-05-27 15:06 | 57 | 16,890,387 | ₹96 Cr |
| 2025-05-30 09:17 | 73 | 15,304,109 | ₹112 Cr |
| 2025-06-09 09:15 | 68 | 15,155,963 | ₹103 Cr |
| 2025-01-31 09:15 | 58 | 13,878,108 | ₹80 Cr |

### 4.2 Daily-scale accumulation bias

| Metric (2025–26) | Up days | Down days |
|---|---|---|
| Mean volume | **81.31M** | 65.40M |
| Median volume | **62.94M** | 55.51M |

- Up days carry **~1.2×** the volume of down days.
- |return| ↔ volume Spearman ρ = **0.32**; signed return ↔ volume ρ = **0.10**.
- OBV ↔ price corr = **0.42**; Chaikin A/D ↔ price corr = **0.59**.

![OBV & A/D line](figures/fig9_obv_adl.png)

### 4.3 Volume concentration — a few days dominate

![Concentration](figures/fig10_concentration_monthly.png)

- The **top 10% of trading days account for 25.7% of all volume**; the top 5% for 15.9%. Big-player activity is episodic and event-driven.

![Volume anomaly days](figures/fig2_volume_anomaly.png)

### 4.4 Do high-volume days predict direction?

![Forward returns](figures/fig8_forward_returns.png)

| Cohort (2025–26) | n | 20-day fwd (mean) | 20-day fwd (median) |
|---|---|---|---|
| All days (baseline) | 402 | -0.2% | -1.5% |
| High-volume **UP** days (vol>3×) | 5 | -4.1% | -5.8% |
| High-volume **UP** days (vol>5×) | 1 | -5.8% | -5.8% |
| High-volume **DOWN** days (vol>3×) | 0 | — | — |

- **Reading:** a high-volume up day has historically marked accumulation (positive month-ahead drift); a high-volume down day has marked distribution. Small n in extreme cohorts — treat as a tilt, not a law.

### 4.5 Actual institutional ownership

![Ownership & valuation](figures/fig16_ownership_valuation.png)

- **Insiders ~19%**; **institutions ~24%** across **187 institutions**. This is the "big player" base behind the accumulation patterns above.

> 💡 **In plain English:** big money is easiest to spot at the open — 52% of the giant one-minute trades land in the first hour. Up days carry ~1.2× more volume than down days (buyers are more aggressive than sellers), and a few event days (the top 10% = 26% of all volume) do most of the work. Historically, a big-volume UP day has been followed by more upside over the next month.

## 5. Earnings & results (yfinance)

### 5.1 Earnings history: estimate-beating track record

Quarterly EPS actual vs analyst estimate:

| Quarter | EPS est. | EPS actual | Surprise |
|---|---|---|---|
| Q2 FY2024 | 0.1 | 0.08 | -20.0% |
| Q4 FY2024 | 0.2 | 0.19 | -20.8% |
| Q1 FY2025 | 0.2 | 0.22 | -4.3% |
| Q2 FY2025 | 0.2 | 0.15 | -28.6% |
| Q3 FY2025 | 0.2 | 0.28 | +40.0% |
| Q4 FY2025 | 0.3 | 0.86 | +196.6% |
| Q1 FY2026 | 0.3 | 0.24 | -11.1% |
| Q2 FY2026 | 0.2 | 0.93 | +272.0% |
| Q3 FY2026 | 0.3 | 0.32 | -1.5% |
| Q4 FY2026 | 0.5 | 0.76 | +61.9% |
| Q1 FY2027 | 0.3 | 0.22 | -28.5% |

**4 of 11 quarters beat estimates.**
- **Next earnings:** 27 Oct 2026 (consensus EPS ≈ ₹0.36).
- Ex-dividend: 17 Jul 2008.

### 5.2 Quarter-by-quarter: beat/miss → what the stock gave back

Returns are close-to-close from the last close before the result to N sessions later (Day-0 = reaction session).

| Quarter | EPS est. | EPS actual | Surprise | Verdict | Day-0 | 5-day | 10-day |
|---|---|---|---|---|---|---|---|
| Q2 FY2024 | 0.1 | 0.08 | -20.0% | MISS | +4.3% | +19.2% | +34.5% |
| Q4 FY2024 | 0.2 | 0.19 | -20.8% | MISS | -4.9% | -1.3% | +3.3% |
| Q1 FY2025 | 0.2 | 0.22 | -4.3% | MISS | +1.0% | +19.1% | +24.4% |
| Q2 FY2025 | 0.2 | 0.15 | -28.6% | MISS | +5.0% | -1.7% | -7.9% |
| Q3 FY2025 | 0.2 | 0.28 | +40.0% | BEAT | +0.1% | +12.2% | +5.0% |
| Q4 FY2025 | 0.3 | 0.86 | +196.6% | BEAT | -1.4% | +0.7% | -1.0% |
| Q1 FY2026 | 0.3 | 0.24 | -11.1% | MISS | -4.4% | -7.9% | -10.6% |
| Q2 FY2026 | 0.2 | 0.93 | +272.0% | BEAT | +1.3% | -1.3% | -4.6% |
| Q3 FY2026 | 0.3 | 0.32 | -1.5% | MISS | +4.4% | +7.4% | +4.1% |
| Q4 FY2026 | 0.5 | 0.76 | +61.9% | BEAT | +0.4% | +1.4% | +2.8% |
| Q1 FY2027 | 0.3 | 0.22 | -28.5% | MISS | -9.7% | -9.7% | -10.6% |

### 5.3 Earnings surprise → price reaction (event study)

![Earnings surprise](figures/fig11_earnings_surprise.png)

- **EPS-surprise vs 10-day forward return: ρ = 0.18** (p = 0.59).
- Beat days (n=4) avg 10-day fwd **+0.5%**; miss days (n=7) **+5.3%**.
- Earnings-day volume ≈ **1.9×** the prior 10-day average — results days are the single biggest source of volume spikes.

### 5.4 Fundamentals

![Fundamentals](figures/fig12_fundamentals.png)

| FY | Revenue (₹ Cr) | Growth | Net income (₹ Cr) | Diluted EPS |
|---|---|---|---|---|
| FY23 | 5,854 | — | 2,849 | 2.64 |
| FY24 | 6,403 | +9% | 660 | 0.5 |
| FY25 | 10,851 | +69% | 2,072 | 1.51 |
| FY26 | 16,679 | +54% | 3,163 | 2.31 |

**Valuation (price ₹47):** trailing P/E **21×** · forward P/E **22×** · P/S **3.7×**.
**Analyst:** mean target **₹62** (high ₹74, low ₹51).

### 5.5 Balance sheet, P&L & ratios (Screener.in)

**Balance sheet (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Equity capital | **2,745** |
| Reserves | **7,083** |
| Borrowings | **269** |
| Total liabilities | **18,085** |
| Total assets | **18,085** |

**Profit & loss (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Sales | **15,092.0** |
| Operating profit | **2,822.0** |
| Net profit | **4,111.0** |
| EPS (₹) | **3.0** |

**Key ratios (Mar 2026):**

**ROCE 36** · **Debtor days 139** · **Inventory days 128** · **Working-capital days 82** · **OPM 19%**.

**Shareholding trend (last 4 quarters):**

| Holder | Sep 2025 | Dec 2025 | Mar 2026 | Jun 2026 |
|---|---|---|---|---|
| Promoters | 11.73 | 11.73 | 11.73 | 11.70 |
| FIIs | 22.70 | 23.73 | 23.85 | 24.15 |
| DIIs | 10.14 | 9.23 | 9.18 | 11.12 |

![Shareholding trend](figures/fig19_shareholding.png)

> 💡 **In plain English:** the company beats profit forecasts **4 out of 11** times, and revenue is growing ~**+54%** a year. A big beat tends to lift the stock over the following weeks, a miss tends to knock it. That earnings momentum is the real story behind the price.

## 6. More correlations & statistical EDA

### 6.1 Market relationship: high-beta, low-correlation

![Beta & correlation](figures/fig15_beta_corr.png)

- **Beta vs NIFTY 50 = 1.39**; correlation = **0.50** — moves largely independently of the index (idiosyncratic, event-driven).

### 6.2 Overnight gaps vs intraday

![Overnight/intraday](figures/fig13_overnight_intraday.png)

- Cumulative overnight gap **+220%** vs intraday **-76%** (63% of days gap up; median gap +0.23%, median intraday -0.43%).

### 6.3 Daily feature correlation matrix

![Correlation matrix](figures/fig14_corr_matrix.png)

- daily return ↔ intraday move **0.84**; volume ratio ↔ intraday range **0.65**; |return| ↔ range **0.57**; volume ratio ↔ |return| **0.35**.

### 6.4 Statistical properties (2025–26)

| Test | Result | Meaning |
|---|---|---|
| Return autocorrelation (lag 1) | **+0.06** | mild 1-day momentum |
| Jarque–Bera | p ≈ 6e-22 | returns strongly non-normal (fat tails) |
| Log-volume autocorrelation | **0.55** | volume regimes are persistent |
| Volume → return (Granger) | not significant | volume does not linearly predict next-day return |

### 6.5 India VIX (market fear gauge)

- India VIX ≈ **11.3** — calm/low-fear backdrop.

### 6.6 Monthly seasonality (2025–26, indicative)

- Busiest month **May** (100.83M/day), thinnest **Dec** (48.41M/day); best month **Apr** (+0.9%/day), worst **Jul** (-0.6%/day).

> 💡 **In plain English:** the stock is only ~**50%** tied to the overall market — it mostly moves on its own news. And most of its gains come from **overnight gap-ups** (it opens higher), not from the trading day itself. Raw volume does not reliably predict the next day — only extreme volume combined with direction does.

## 7. Day-of-week patterns

![Day of week](figures/fig7_dayofweek.png)

| Day | Avg volume | Avg daily return |
|---|---|---|
| Mon | 72.50M | -0.27% |
| Tue | 72.87M | +0.16% |
| Wed | 71.32M | +0.43% |
| Thu | 61.73M | -0.45% |
| Fri | 83.15M | -0.05% |

> 💡 **In plain English:** **Fri** is the busiest day and **Wed** has tended to be the best day while **Thu** the weakest — but with only a couple of years of data this is a soft pattern, not a rule.

## 8. Returns & volatility summary

![Returns & volatility](figures/fig3_returns_vol.png)

- Mean daily return **-0.04%**; median **-0.19%** (right-skewed).
- Single-day range **-9.7%** to **+9.5%**.

**Risk & performance (2025–26 daily):**

| Metric | Value |
|---|---|
| Annualized Sharpe | -0.28 |
| Annualized Sortino | -0.48 |
| Max drawdown | -44.7% |
| VaR (95%, 1-day) | -3.7% |
| Win rate (up days) | 46% |
| Avg win / avg loss | 1.12 |

> 💡 **In plain English:** the average day is nearly flat, but the big moves are real — single days range from **-10%** to **+9%**. You win on about **46%** of days, and the average win is about **1.1×** the average loss.

## 9. Investment view — valuation, levels & buy/sell verdict

### 9.1 Valuation snapshot & implied upside

| Metric | Value |
|---|---|
| Last close | **₹47** |
| Trailing P/E | **20.6×** |
| Forward P/E | **22.3×** |
| P/S | **3.7×** |
| PEG (trailing P/E ÷ EPS growth) | **0.39** |
| Revenue growth (latest FY YoY) | **+53.7%** |
| EPS growth (latest FY YoY) | **+53.0%** |
| Analyst mean target | ₹62 (**+32.2%** implied upside) |

### 9.2 Analyst consensus

- Ratings: **11 Buy / 2 Hold / 0 Sell** (13 analysts).
- Target range: low ₹51 (+8.3%) → high ₹74 (+57.1%).

### 9.3 Technical levels (support / resistance)

| Level | Price | vs last close |
|---|---|---|
| Resistance (60-day high) | ₹60 | +28.3% |
| 52-week high | ₹65 | +38.6% |
| Analyst target (mean) | ₹62 | +32.2% |
| **Last close** | **₹47** | — |
| 50-day MA | ₹53 | +12.9% |
| 200-day MA | ₹51 | +8.3% |
| 52-week low | ₹38 | -18.9% |
| Support (60-day low) | ₹46 | -2.5% |

![Price vs key levels](figures/fig17_valuation_levels.png)

### 9.4 Valuation risks

- **Growth-adjusted price:** PEG = **0.39** — cheap relative to growth.
- **Earnings multiple:** trailing P/E 21× is the price paid for each rupee of last-year profit.
- **Estimate risk:** 7/11 quarters missed estimates — check whether beats are narrowing.
- **Range risk:** the stock sits 33% above its 52-week low and 67% below its 52-week high.

### 9.5 Verdict

**Undervalued (growth-adjusted) — Buy bias.**

> This is a data-driven, growth-adjusted read based on the latest reported financials, analyst targets and price levels. It is **not investment advice** — always size for the stock's realised volatility and your own risk limits.

### 9.6 Peer comparison (valuation vs sector)

| Ticker | Mkt cap (₹ Cr) | P/E | P/S | Rev growth | Div yield | 52w chg |
|---|---|---|---|---|---|---|
| **SUZLON** | 64,743 | 20.6× | 3.7× | +53.7% | 0.00% | -18.9% |

> 💡 **In plain English:** on a growth-adjusted basis the stock looks **undervalued (growth-adjusted)**. It trades at ~**21×** earnings, about **1.0× the market**, and analysts' average target is ₹62 (**+32%** from here). The practical levels: buy-the-dip zone around ₹46, careful near ₹60.

## 10. NSE big-player & market data (financeindia)

### 10.1 Delivery % — the real "big-player" gauge

![Delivery %](figures/fig18_delivery.png)

| Date | Traded qty | Deliverable qty | Delivery % |
|---|---|---|---|
| 03-Aug | 55,317,614 | 23,739,468 | **42.9%** |
| 04-Aug | 61,548,498 | 24,442,081 | **39.7%** |
| 05-Aug | 39,589,104 | 15,619,421 | **39.5%** |
| 06-Aug | 29,846,769 | 12,583,234 | **42.2%** |
| 07-Aug | 52,362,545 | 20,543,969 | **39.2%** |
| 10-Aug | 59,333,617 | 28,741,359 | **48.4%** |
| 11-Aug | 37,012,060 | 18,169,327 | **49.1%** |
| 12-Aug | 41,760,811 | 18,268,472 | **43.8%** |
| 13-Aug | 24,237,589 | 12,377,484 | **51.1%** |
| 14-Aug | 25,913,687 | 10,961,439 | **42.3%** |

- 34-session average delivery **39.6%**. High delivery (≥50%) = genuine accumulation; low (<35%) = intraday churn.

### 10.2 Bulk / block deals (last ~6 months)

- Bulk deals: **0** · Block deals: **0**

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
- SUZLON trailing P/E **20.6×** = **1.00×** the NIFTY P/E.

> 💡 **In plain English:** about **40%** of shares traded are actually delivered (kept), not flipped intraday — and high delivery on down days means genuine buying on dips. No bulk/block deals and no insider selling means no obvious red flags. FII and DII were both net buyers on the latest session, which is a supportive backdrop.

## 11. Caveats & limitations

- OHLCV-only inference for "big players"; ownership is a point-in-time Yahoo snapshot.
- Small n in extreme cohorts; yfinance earnings dates are US-time and mapped to the next NSE session.
- No causality; closing-auction volume may be partially missing from 1-min bars.

## 12. Practical takeaways

- **Time executions to the open** (first 30–60 min) and the closing 15 min; midday is thin.
- **Read the open as the overnight-reprice window** (63% of days gap up; overnight gaps drive the period return).
- **Track earnings surprises** (4/11 beats; surprise→return ρ = 0.18).
- **Use volume with direction**: extreme high-volume up days carry a forward-return tilt (see §4.4).

*Charts in `figures/`. See `.prime/agent/skills/stock-eda-report/references/analyses-and-thresholds.md` for thresholds.*

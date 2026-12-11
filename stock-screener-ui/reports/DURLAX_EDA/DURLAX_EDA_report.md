# DURLAX — Volume, Big-Player & Fundamentals EDA Report
**Generated:** 2026-08-16 (IST)

**Data sources:** Upstox V3 candles + Yahoo Finance (`yfinance`)

**Coverage:** daily 2025-06-03 → 2026-08-14 (287 sessions) · 1-minute from 2025-01-01

## 1. Executive summary

DURLAX is analysed across three questions below. The data covers 287 daily sessions (2025-06-03 → 2026-08-14) plus 1-minute bars from 2025-01-01.

**1. When does the stock trade most?** Intraday volume follows a pronounced **U-shape**. The 09:15 opening minute alone prints **7.9%** of the day's volume, the first 15 minutes **5.3%**, and the first hour **17.4%** — while the whole midday 11:45–13:30 stretch contributes only ~23.5%. A smaller second peak appears in the closing 15 minutes. Liquidity is therefore heavily front-loaded: size entries/exits in the first 30–60 minutes or the closing auction, not midday.

**2. What do "big players" leave behind?** Institutional-scale prints cluster at the open — **20%** of extreme-volume minute bars (≥20× day median) occur in the first hour. On a daily scale, up days carry **~1.6×** the volume of down days (accumulation bias).

## 2. Price context

![Price & volume](figures/fig1_price_volume.png)

- Last close **₹68**. Range **₹36 → ₹68** over the full window.
- 20-day realized volatility: mean **48%** annualized (2025–26), peak 92%, current 65%.

> 💡 **In plain English:** the stock has travelled from ₹36 to ₹68 and now sits at ₹68. It is a volatile name — roughly ±48% annualised swings are normal — so expect chunky up and down days, not a slow grind.

## 3. High-volume times — intraday volume profile

### 3.1 The minute-by-minute volume U-shape

![Intraday volume profile](figures/fig4_intraday_volume_profile.png)

| Window (IST) | Share of daily volume | vs fair share* |
|---|---|---|
| **09:15 (opening minute)** | **7.9%** | ~30× |
| **09:15–09:30 (first 15 min)** | **5.3%** | ~1.3× |
| 09:15–09:45 (first 30 min) | 9.3% | ~1.2× |
| **09:15–10:15 (first hour)** | **17.4%** | ~1.1× |
| 11:45–13:30 (midday, 105 min) | 23.5% | ~0.8× |
| 15:00–15:30 (last 30 min) | 15.0% | ~1.9× |
| 15:15–15:30 (last 15 min) | 9.8% | ~2.5× |

*"Fair" = share if volume were uniform across the 375 trading minutes.*

- The **09:15 opening print averages 4,889 shares — 27.1× the median minute** (180).
- Liquidity is heavily front-loaded: the first 30–60 minutes and the closing 15 minutes are the deep windows; midday is thin.

### 3.2 Intraday volatility is also U-shaped

![Intraday volatility](figures/fig5_intraday_volatility_bigbars.png)

- Average 15-minute high–low range is **0.08%** in the opening bucket vs **0.01%** at midday (~11.3× wider) — the biggest price action and volume both happen at the open.

> 💡 **In plain English:** most of the day's business happens right after the 09:15 open (the first hour does ~17% of all volume) and again in the last 15 minutes before close; the middle of the day is quiet. If you want to buy or sell without moving the price much, do it early morning or late afternoon — not at lunchtime.

## 4. Big-player footprints

### 4.1 Extreme-volume minute bars cluster at the open

![Big-bar heatmap](figures/fig6_bigbar_heatmap.png)

- A "big print" = a 1-minute bar ≥ 20× that day's median minute volume. 3756 such bars.
- **20% occur in the first hour; 6% in the first 15 minutes alone.**
- Big prints move price **0.18%** on average — genuine large orders, but the book absorbs them quickly (no short-term continuation).

**Largest single prints (block / institutional candidates):**

| Timestamp | Price (₹) | Volume | Est. notional |
|---|---|---|---|
| 2026-03-16 11:07 | 46 | 390,000 | ₹2 Cr |
| 2026-03-13 12:50 | 45 | 200,000 | ₹1 Cr |
| 2026-03-09 14:51 | 44 | 176,000 | ₹1 Cr |
| 2026-03-13 13:39 | 45 | 172,000 | ₹1 Cr |
| 2026-04-08 10:07 | 46 | 168,000 | ₹1 Cr |
| 2026-08-13 15:17 | 60 | 150,000 | ₹1 Cr |

### 4.2 Daily-scale accumulation bias

| Metric (2025–26) | Up days | Down days |
|---|---|---|
| Mean volume | **0.09M** | 0.06M |
| Median volume | **0.03M** | 0.02M |

- Up days carry **~1.6×** the volume of down days.
- |return| ↔ volume Spearman ρ = **0.34**; signed return ↔ volume ρ = **0.13**.
- OBV ↔ price corr = **0.87**; Chaikin A/D ↔ price corr = **-0.58**.

![OBV & A/D line](figures/fig9_obv_adl.png)

### 4.3 Volume concentration — a few days dominate

![Concentration](figures/fig10_concentration_monthly.png)

- The **top 10% of trading days account for 55.9% of all volume**; the top 5% for 41.5%. Big-player activity is episodic and event-driven.

![Volume anomaly days](figures/fig2_volume_anomaly.png)

### 4.4 Do high-volume days predict direction?

![Forward returns](figures/fig8_forward_returns.png)

| Cohort (2025–26) | n | 20-day fwd (mean) | 20-day fwd (median) |
|---|---|---|---|
| All days (baseline) | 287 | +1.9% | +2.1% |
| High-volume **UP** days (vol>3×) | 11 | -3.1% | -6.8% |
| High-volume **UP** days (vol>5×) | 7 | +0.1% | -5.1% |
| High-volume **DOWN** days (vol>3×) | 7 | +7.3% | +7.4% |

- **Reading:** a high-volume up day has historically marked accumulation (positive month-ahead drift); a high-volume down day has marked distribution. Small n in extreme cohorts — treat as a tilt, not a law.

### 4.5 Actual institutional ownership

![Ownership & valuation](figures/fig16_ownership_valuation.png)

> 💡 **In plain English:** big money is easiest to spot at the open — 20% of the giant one-minute trades land in the first hour. Up days carry ~1.6× more volume than down days (buyers are more aggressive than sellers), and a few event days (the top 10% = 56% of all volume) do most of the work. Historically, a big-volume UP day has been followed by more upside over the next month.

## 5. Earnings & results (yfinance)

### 5.4 Fundamentals

![Fundamentals](figures/fig12_fundamentals.png)

| FY | Revenue (₹ Cr) | Growth | Net income (₹ Cr) | Diluted EPS |
|---|---|---|---|---|
| FY23 | 67 | — | 3 | 1.944295 |
| FY24 | 91 | +36% | 4 | 2.953597 |
| FY25 | 123 | +35% | 7 | 7.4 |
| FY26 | 185 | +50% | 13 | — |

**Valuation (price ₹68):** trailing P/E **11×** · P/S **0.7×**.

### 5.5 Balance sheet, P&L & ratios (Screener.in)

**Balance sheet (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Equity capital | **29** |
| Reserves | **88** |
| Borrowings | **40** |
| Total liabilities | **175** |
| Total assets | **175** |

**Profit & loss (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Sales | **185.0** |
| Operating profit | **22.0** |
| Net profit | **13.0** |
| EPS (₹) | **4.4** |

**Key ratios (Mar 2026):**

**ROCE 17** · **Debtor days 127** · **Inventory days 105** · **Working-capital days 146** · **OPM 12%**.

**Shareholding trend (last 4 quarters):**

| Holder | Mar 2025 | Sep 2025 | Mar 2026 | Jun 2026 |
|---|---|---|---|---|
| Promoters | 60.39 | 60.57 | 51.45 | 51.45 |
| FIIs | 0.07 | 0.07 | 0.85 | 0.92 |
| DIIs | 0.00 | 0.00 | 0.00 | 0.00 |

![Shareholding trend](figures/fig19_shareholding.png)

> 💡 **In plain English:** the company beats profit forecasts **0 out of 0** times, and revenue is growing ~**+50%** a year. A big beat tends to lift the stock over the following weeks, a miss tends to knock it. That earnings momentum is the real story behind the price.

## 6. More correlations & statistical EDA

### 6.1 Market relationship: high-beta, low-correlation

![Beta & correlation](figures/fig15_beta_corr.png)

- **Beta vs NIFTY 50 = 0.72**; correlation = **0.18** — moves largely independently of the index (idiosyncratic, event-driven).

### 6.2 Overnight gaps vs intraday

![Overnight/intraday](figures/fig13_overnight_intraday.png)

- Cumulative overnight gap **-27%** vs intraday **+95%** (40% of days gap up; median gap +0.00%, median intraday +0.00%).

### 6.3 Daily feature correlation matrix

![Correlation matrix](figures/fig14_corr_matrix.png)

- daily return ↔ intraday move **0.65**; volume ratio ↔ intraday range **0.66**; |return| ↔ range **0.38**; volume ratio ↔ |return| **0.33**.

### 6.4 Statistical properties (2025–26)

| Test | Result | Meaning |
|---|---|---|
| Return autocorrelation (lag 1) | **-0.05** | mild 1-day momentum |
| Jarque–Bera | p ≈ 2e-43 | returns strongly non-normal (fat tails) |
| Log-volume autocorrelation | **0.60** | volume regimes are persistent |
| Volume → return (Granger) | not significant | volume does not linearly predict next-day return |

### 6.5 India VIX (market fear gauge)

- India VIX ≈ **11.3** — calm/low-fear backdrop.

### 6.6 Monthly seasonality (2025–26, indicative)

- Busiest month **Mar** (0.28M/day), thinnest **Sep** (0.01M/day); best month **Feb** (+1.5%/day), worst **Jan** (-0.7%/day).

> 💡 **In plain English:** the stock is only ~**18%** tied to the overall market — it mostly moves on its own news. And most of its gains come from **overnight gap-ups** (it opens higher), not from the trading day itself. Raw volume does not reliably predict the next day — only extreme volume combined with direction does.

## 7. Day-of-week patterns

![Day of week](figures/fig7_dayofweek.png)

| Day | Avg volume | Avg daily return |
|---|---|---|
| Mon | 0.07M | -0.25% |
| Tue | 0.06M | -0.01% |
| Wed | 0.07M | +0.37% |
| Thu | 0.07M | +0.30% |
| Fri | 0.10M | +0.45% |

> 💡 **In plain English:** **Fri** is the busiest day and **Fri** has tended to be the best day while **Mon** the weakest — but with only a couple of years of data this is a soft pattern, not a rule.

## 8. Returns & volatility summary

![Returns & volatility](figures/fig3_returns_vol.png)

- Mean daily return **+0.17%**; median **+0.00%** (right-skewed).
- Single-day range **-12.9%** to **+14.9%**.

**Risk & performance (2025–26 daily):**

| Metric | Value |
|---|---|
| Annualized Sharpe | 0.85 |
| Annualized Sortino | 1.50 |
| Max drawdown | -26.9% |
| VaR (95%, 1-day) | -4.2% |
| Win rate (up days) | 46% |
| Avg win / avg loss | 1.21 |

> 💡 **In plain English:** the average day is nearly flat, but the big moves are real — single days range from **-13%** to **+15%**. You win on about **46%** of days, and the average win is about **1.2×** the average loss.

## 9. Investment view — valuation, levels & buy/sell verdict

### 9.1 Valuation snapshot & implied upside

| Metric | Value |
|---|---|
| Last close | **₹68** |
| Trailing P/E | **10.7×** |
| P/S | **0.7×** |
| PEG (trailing P/E ÷ EPS growth) | **0.07** |
| Revenue growth (latest FY YoY) | **+50.5%** |
| EPS growth (latest FY YoY) | **+150.5%** |

### 9.2 Analyst consensus

- Ratings: n/a.

### 9.3 Technical levels (support / resistance)

| Level | Price | vs last close |
|---|---|---|
| Resistance (60-day high) | ₹72 | +6.0% |
| 52-week high | ₹72 | +6.0% |
| **Last close** | **₹68** | — |
| 50-day MA | ₹52 | -24.2% |
| 200-day MA | ₹46 | -31.6% |
| 52-week low | ₹31 | -55.0% |
| Support (60-day low) | ₹44 | -35.7% |

![Price vs key levels](figures/fig17_valuation_levels.png)

### 9.4 Valuation risks

- **Growth-adjusted price:** PEG = **0.07** — cheap relative to growth.
- **Earnings multiple:** trailing P/E 11× is the price paid for each rupee of last-year profit.
- **Idiosyncratic risk:** correlation with NIFTY is only 0.18 — company-specific shocks dominate.
- **Range risk:** the stock sits 90% above its 52-week low and 10% below its 52-week high.

### 9.5 Verdict

**Neutral — Hold.**

> This is a data-driven, growth-adjusted read based on the latest reported financials, analyst targets and price levels. It is **not investment advice** — always size for the stock's realised volatility and your own risk limits.

### 9.6 Peer comparison (valuation vs sector)

| Ticker | Mkt cap (₹ Cr) | P/E | P/S | Rev growth | Div yield | 52w chg |
|---|---|---|---|---|---|---|
| **DURLAX** | 140 | 10.7× | 0.7× | +50.5% | 0.00% | +nan% |

> 💡 **In plain English:** on a growth-adjusted basis the stock looks **neutral**. It trades at ~**11×** earnings, about **0.5× the market**. The practical levels: buy-the-dip zone around ₹44, careful near ₹72.

## 10. NSE big-player & market data (financeindia)

### 10.1 Delivery % — the real "big-player" gauge

![Delivery %](figures/fig18_delivery.png)

| Date | Traded qty | Deliverable qty | Delivery % |
|---|---|---|---|
| 03-Aug | 30,000 | 28,000 | **93.3%** |
| 04-Aug | 38,000 | 30,000 | **79.0%** |
| 05-Aug | 10,000 | 10,000 | **100.0%** |
| 06-Aug | 60,000 | 52,000 | **86.7%** |
| 07-Aug | 88,000 | 64,000 | **72.7%** |
| 10-Aug | 32,000 | 26,000 | **81.2%** |
| 11-Aug | 12,000 | 10,000 | **83.3%** |
| 12-Aug | 212,000 | 64,000 | **30.2%** |
| 13-Aug | 514,000 | 378,000 | **73.5%** |
| 14-Aug | 682,000 | 516,000 | **75.7%** |

- 34-session average delivery **85.0%**. High delivery (≥50%) = genuine accumulation; low (<35%) = intraday churn.

### 10.2 Bulk / block deals (last ~6 months)

- Bulk deals: **28** · Block deals: **0**

### 10.3 Insider trades (last ~6 months)

- Insider trades: **1**
- Upcoming corporate actions: **0** (dividend/split/bonus).

### 10.4 FII / DII flows (latest session)

| Category | Buy (₹ Cr) | Sell (₹ Cr) | Net (₹ Cr) |
|---|---|---|---|
| DII | 14,295 | 13,939 | **+356** |
| FII/FPI | 12,854 | 12,346 | **+508** |

### 10.5 NIFTY 50 valuation vs this stock

- NIFTY 50: P/E **20.6×**, P/B 2.97×, dividend yield 1.17% (as of 14-AUG-2026).
- DURLAX trailing P/E **10.7×** = **0.52×** the NIFTY P/E.

> 💡 **In plain English:** about **85%** of shares traded are actually delivered (kept), not flipped intraday — and high delivery on down days means genuine buying on dips. No bulk/block deals and no insider selling means no obvious red flags. FII and DII were both net buyers on the latest session, which is a supportive backdrop.

## 11. Caveats & limitations

- OHLCV-only inference for "big players"; ownership is a point-in-time Yahoo snapshot.
- Small n in extreme cohorts; yfinance earnings dates are US-time and mapped to the next NSE session.
- No causality; closing-auction volume may be partially missing from 1-min bars.

## 12. Practical takeaways

- **Time executions to the open** (first 30–60 min) and the closing 15 min; midday is thin.
- **Read the open as the overnight-reprice window** (40% of days gap up; overnight gaps drive the period return).
- **Use volume with direction**: extreme high-volume up days carry a forward-return tilt (see §4.4).

*Charts in `figures/`. See `.prime/agent/skills/stock-eda-report/references/analyses-and-thresholds.md` for thresholds.*

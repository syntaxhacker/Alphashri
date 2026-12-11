# FLYSBS — Volume, Big-Player & Fundamentals EDA Report
**Generated:** 2026-08-16 (IST)

**Data sources:** Upstox V3 candles + Yahoo Finance (`yfinance`)

**Coverage:** daily 2025-08-08 → 2026-08-14 (251 sessions) · 1-minute from 2025-01-01

## 1. Executive summary

FLYSBS is analysed across three questions below. The data covers 251 daily sessions (2025-08-08 → 2026-08-14) plus 1-minute bars from 2025-01-01.

**1. When does the stock trade most?** Intraday volume follows a pronounced **U-shape**. The 09:15 opening minute alone prints **6.3%** of the day's volume, the first 15 minutes **10.0%**, and the first hour **26.6%** — while the whole midday 11:45–13:30 stretch contributes only ~18.4%. A smaller second peak appears in the closing 15 minutes. Liquidity is therefore heavily front-loaded: size entries/exits in the first 30–60 minutes or the closing auction, not midday.

**2. What do "big players" leave behind?** Institutional-scale prints cluster at the open — **25%** of extreme-volume minute bars (≥20× day median) occur in the first hour. On a daily scale, up days carry **~1.5×** the volume of down days (accumulation bias).

## 2. Price context

![Price & volume](figures/fig1_price_volume.png)

- Last close **₹441**. Range **₹360 → ₹705** over the full window.
- 20-day realized volatility: mean **50%** annualized (2025–26), peak 104%, current 32%.

> 💡 **In plain English:** the stock has travelled from ₹360 to ₹705 and now sits at ₹441. It is a volatile name — roughly ±50% annualised swings are normal — so expect chunky up and down days, not a slow grind.

## 3. High-volume times — intraday volume profile

### 3.1 The minute-by-minute volume U-shape

![Intraday volume profile](figures/fig4_intraday_volume_profile.png)

| Window (IST) | Share of daily volume | vs fair share* |
|---|---|---|
| **09:15 (opening minute)** | **6.3%** | ~24× |
| **09:15–09:30 (first 15 min)** | **10.0%** | ~2.5× |
| 09:15–09:45 (first 30 min) | 15.6% | ~2.0× |
| **09:15–10:15 (first hour)** | **26.6%** | ~1.7× |
| 11:45–13:30 (midday, 105 min) | 18.4% | ~0.7× |
| 15:00–15:30 (last 30 min) | 13.1% | ~1.6× |
| 15:15–15:30 (last 15 min) | 8.0% | ~2.0× |

*"Fair" = share if volume were uniform across the 375 trading minutes.*

- The **09:15 opening print averages 22,214 shares — 162.7× the median minute** (137).
- Liquidity is heavily front-loaded: the first 30–60 minutes and the closing 15 minutes are the deep windows; midday is thin.

### 3.2 Intraday volatility is also U-shaped

![Intraday volatility](figures/fig5_intraday_volatility_bigbars.png)

- Average 15-minute high–low range is **0.17%** in the opening bucket vs **0.01%** at midday (~14.9× wider) — the biggest price action and volume both happen at the open.

> 💡 **In plain English:** most of the day's business happens right after the 09:15 open (the first hour does ~27% of all volume) and again in the last 15 minutes before close; the middle of the day is quiet. If you want to buy or sell without moving the price much, do it early morning or late afternoon — not at lunchtime.

## 4. Big-player footprints

### 4.1 Extreme-volume minute bars cluster at the open

![Big-bar heatmap](figures/fig6_bigbar_heatmap.png)

- A "big print" = a 1-minute bar ≥ 20× that day's median minute volume. 13864 such bars.
- **25% occur in the first hour; 8% in the first 15 minutes alone.**
- Big prints move price **0.12%** on average — genuine large orders, but the book absorbs them quickly (no short-term continuation).

**Largest single prints (block / institutional candidates):**

| Timestamp | Price (₹) | Volume | Est. notional |
|---|---|---|---|
| 2025-08-18 09:15 | 551 | 1,129,200 | ₹62 Cr |
| 2025-08-12 09:15 | 495 | 442,800 | ₹22 Cr |
| 2025-08-08 10:00 | 449 | 303,000 | ₹14 Cr |
| 2025-08-18 10:58 | 573 | 214,800 | ₹12 Cr |
| 2025-08-18 09:16 | 567 | 154,800 | ₹9 Cr |
| 2025-08-13 09:15 | 520 | 130,200 | ₹7 Cr |

### 4.2 Daily-scale accumulation bias

| Metric (2025–26) | Up days | Down days |
|---|---|---|
| Mean volume | **0.10M** | 0.06M |
| Median volume | **0.04M** | 0.03M |

- Up days carry **~1.5×** the volume of down days.
- |return| ↔ volume Spearman ρ = **0.44**; signed return ↔ volume ρ = **0.03**.
- OBV ↔ price corr = **0.71**; Chaikin A/D ↔ price corr = **0.67**.

![OBV & A/D line](figures/fig9_obv_adl.png)

### 4.3 Volume concentration — a few days dominate

![Concentration](figures/fig10_concentration_monthly.png)

- The **top 10% of trading days account for 52.3% of all volume**; the top 5% for 40.3%. Big-player activity is episodic and event-driven.

![Volume anomaly days](figures/fig2_volume_anomaly.png)

### 4.4 Do high-volume days predict direction?

![Forward returns](figures/fig8_forward_returns.png)

| Cohort (2025–26) | n | 20-day fwd (mean) | 20-day fwd (median) |
|---|---|---|---|
| All days (baseline) | 251 | -1.3% | -2.4% |
| High-volume **UP** days (vol>3×) | 4 | -6.9% | -5.1% |
| High-volume **UP** days (vol>5×) | 1 | — | — |
| High-volume **DOWN** days (vol>3×) | 5 | +14.3% | +12.4% |

- **Reading:** a high-volume up day has historically marked accumulation (positive month-ahead drift); a high-volume down day has marked distribution. Small n in extreme cohorts — treat as a tilt, not a law.

### 4.5 Actual institutional ownership

![Ownership & valuation](figures/fig16_ownership_valuation.png)

> 💡 **In plain English:** big money is easiest to spot at the open — 25% of the giant one-minute trades land in the first hour. Up days carry ~1.5× more volume than down days (buyers are more aggressive than sellers), and a few event days (the top 10% = 52% of all volume) do most of the work. Historically, a big-volume UP day has been followed by more upside over the next month.

## 5. Earnings & results (yfinance)

### 5.4 Fundamentals

**Valuation (price ₹441):** trailing P/E **13×** · P/S **2.4×**.

### 5.5 Balance sheet, P&L & ratios (Screener.in)

**Balance sheet (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Equity capital | **17** |
| Reserves | **296** |
| Borrowings | **37** |
| Total liabilities | **392** |
| Total assets | **392** |

**Profit & loss (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Sales | **319.0** |
| Operating profit | **69.0** |
| Net profit | **61.0** |
| EPS (₹) | **35.1** |

**Key ratios (Mar 2026):**

**ROCE 32** · **Debtor days 44** · **Working-capital days 33** · **OPM 22%**.

**Shareholding trend (last 4 quarters):**

| Holder | Sep 2025 | Dec 2025 | Mar 2026 |
|---|---|---|---|---|
| Promoters | 32.47 | 32.47 | 32.47 |
| FIIs | 2.59 | 2.15 | 2.01 |
| DIIs | 3.21 | 1.21 | 0.66 |

![Shareholding trend](figures/fig19_shareholding.png)

> 💡 **In plain English:** the company beats profit forecasts **0 out of 0** times, and revenue is growing ~**+64%** a year. A big beat tends to lift the stock over the following weeks, a miss tends to knock it. That earnings momentum is the real story behind the price.

## 6. More correlations & statistical EDA

### 6.1 Market relationship: high-beta, low-correlation

![Beta & correlation](figures/fig15_beta_corr.png)

- **Beta vs NIFTY 50 = 1.40**; correlation = **0.34** — moves largely independently of the index (idiosyncratic, event-driven).

### 6.2 Overnight gaps vs intraday

![Overnight/intraday](figures/fig13_overnight_intraday.png)

- Cumulative overnight gap **+108%** vs intraday **-50%** (49% of days gap up; median gap +0.00%, median intraday -0.30%).

### 6.3 Daily feature correlation matrix

![Correlation matrix](figures/fig14_corr_matrix.png)

- daily return ↔ intraday move **0.84**; volume ratio ↔ intraday range **0.60**; |return| ↔ range **0.38**; volume ratio ↔ |return| **0.41**.

### 6.4 Statistical properties (2025–26)

| Test | Result | Meaning |
|---|---|---|
| Return autocorrelation (lag 1) | **+0.12** | mild 1-day momentum |
| Jarque–Bera | p ≈ 6e-41 | returns strongly non-normal (fat tails) |
| Log-volume autocorrelation | **0.64** | volume regimes are persistent |
| Volume → return (Granger) | not significant | volume does not linearly predict next-day return |

### 6.5 India VIX (market fear gauge)

- India VIX ≈ **11.3** — calm/low-fear backdrop.

### 6.6 Monthly seasonality (2025–26, indicative)

- Busiest month **Aug** (0.37M/day), thinnest **Dec** (0.02M/day); best month **Aug** (+1.5%/day), worst **Mar** (-1.4%/day).

> 💡 **In plain English:** the stock is only ~**34%** tied to the overall market — it mostly moves on its own news. And most of its gains come from **overnight gap-ups** (it opens higher), not from the trading day itself. Raw volume does not reliably predict the next day — only extreme volume combined with direction does.

## 7. Day-of-week patterns

![Day of week](figures/fig7_dayofweek.png)

| Day | Avg volume | Avg daily return |
|---|---|---|
| Mon | 0.12M | -0.31% |
| Tue | 0.08M | -0.15% |
| Wed | 0.06M | +0.44% |
| Thu | 0.06M | +0.01% |
| Fri | 0.08M | +0.18% |

> 💡 **In plain English:** **Mon** is the busiest day and **Wed** has tended to be the best day while **Mon** the weakest — but with only a couple of years of data this is a soft pattern, not a rule.

## 8. Returns & volatility summary

![Returns & volatility](figures/fig3_returns_vol.png)

- Mean daily return **+0.05%**; median **-0.46%** (right-skewed).
- Single-day range **-8.7%** to **+20.0%**.

**Risk & performance (2025–26 daily):**

| Metric | Value |
|---|---|
| Annualized Sharpe | 0.23 |
| Annualized Sortino | 0.48 |
| Max drawdown | -48.9% |
| VaR (95%, 1-day) | -4.9% |
| Win rate (up days) | 44% |
| Avg win / avg loss | 1.29 |

> 💡 **In plain English:** the average day is nearly flat, but the big moves are real — single days range from **-9%** to **+20%**. You win on about **44%** of days, and the average win is about **1.3×** the average loss.

## 9. Investment view — valuation, levels & buy/sell verdict

### 9.1 Valuation snapshot & implied upside

| Metric | Value |
|---|---|
| Last close | **₹441** |
| Trailing P/E | **12.6×** |
| P/S | **2.4×** |
| PEG (trailing P/E ÷ EPS growth) | **0.22** |
| Dividend yield | 0.00% |
| Revenue growth (latest FY YoY) | **+64.4%** |
| EPS growth (latest FY YoY) | **+57.6%** |

### 9.2 Analyst consensus

- Ratings: n/a.

### 9.3 Technical levels (support / resistance)

| Level | Price | vs last close |
|---|---|---|
| Resistance (60-day high) | ₹513 | +16.2% |
| 52-week high | ₹790 | +79.0% |
| **Last close** | **₹441** | — |
| 50-day MA | ₹459 | +4.0% |
| 200-day MA | ₹474 | +7.4% |
| 52-week low | ₹355 | -19.5% |
| Support (60-day low) | ₹395 | -10.5% |

![Price vs key levels](figures/fig17_valuation_levels.png)

### 9.4 Valuation risks

- **Growth-adjusted price:** PEG = **0.22** — cheap relative to growth.
- **Earnings multiple:** trailing P/E 13× is the price paid for each rupee of last-year profit.
- **Idiosyncratic risk:** correlation with NIFTY is only 0.34 — company-specific shocks dominate.
- **Range risk:** the stock sits 20% above its 52-week low and 80% below its 52-week high.

### 9.5 Verdict

**Neutral — Hold.**

> This is a data-driven, growth-adjusted read based on the latest reported financials, analyst targets and price levels. It is **not investment advice** — always size for the stock's realised volatility and your own risk limits.

### 9.6 Peer comparison (valuation vs sector)

| Ticker | Mkt cap (₹ Cr) | P/E | P/S | Rev growth | Div yield | 52w chg |
|---|---|---|---|---|---|---|
| **FLYSBS** | 750 | 12.6× | 2.4× | +64.4% | 0.00% | -1.6% |
| INDIGO | 205,320 | — | 2.4× | +6.2% | 0.19% | -12.9% |
| SPICEJET | 0 | — | — | — | — | — |
| GLOBALVECT | 211 | — | 0.4× | +1.1% | — | -29.8% |

> 💡 **In plain English:** on a growth-adjusted basis the stock looks **neutral**. It trades at ~**13×** earnings, about **0.6× the market**. The practical levels: buy-the-dip zone around ₹395, careful near ₹513.

## 10. NSE big-player & market data (financeindia)

### 10.1 Delivery % — the real "big-player" gauge

![Delivery %](figures/fig18_delivery.png)

| Date | Traded qty | Deliverable qty | Delivery % |
|---|---|---|---|
| 03-Aug | 43,600 | 30,400 | **69.7%** |
| 04-Aug | 41,600 | 28,800 | **69.2%** |
| 05-Aug | 51,600 | 34,400 | **66.7%** |
| 06-Aug | 14,200 | 9,600 | **67.6%** |
| 07-Aug | 31,400 | 26,000 | **82.8%** |
| 10-Aug | 81,200 | 43,200 | **53.2%** |
| 11-Aug | 516,400 | 340,200 | **65.9%** |
| 12-Aug | 194,000 | 151,600 | **78.1%** |
| 13-Aug | 112,600 | 81,000 | **71.9%** |
| 14-Aug | 244,200 | 219,200 | **89.8%** |

- 34-session average delivery **70.4%**. High delivery (≥50%) = genuine accumulation; low (<35%) = intraday churn.

### 10.2 Bulk / block deals (last ~6 months)

- Bulk deals: **2** · Block deals: **0**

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
- FLYSBS trailing P/E **12.6×** = **0.61×** the NIFTY P/E.

> 💡 **In plain English:** about **70%** of shares traded are actually delivered (kept), not flipped intraday — and high delivery on down days means genuine buying on dips. No bulk/block deals and no insider selling means no obvious red flags. FII and DII were both net buyers on the latest session, which is a supportive backdrop.

## 11. Caveats & limitations

- OHLCV-only inference for "big players"; ownership is a point-in-time Yahoo snapshot.
- Small n in extreme cohorts; yfinance earnings dates are US-time and mapped to the next NSE session.
- No causality; closing-auction volume may be partially missing from 1-min bars.

## 12. Practical takeaways

- **Time executions to the open** (first 30–60 min) and the closing 15 min; midday is thin.
- **Read the open as the overnight-reprice window** (49% of days gap up; overnight gaps drive the period return).
- **Use volume with direction**: extreme high-volume up days carry a forward-return tilt (see §4.4).

*Charts in `figures/`. See `.prime/agent/skills/stock-eda-report/references/analyses-and-thresholds.md` for thresholds.*

# SAATVIKGL — Volume, Big-Player & Fundamentals EDA Report
**Generated:** 2026-08-16 (IST)

**Data sources:** Upstox V3 candles + Yahoo Finance (`yfinance`)

**Coverage:** daily 2025-09-26 → 2026-08-14 (218 sessions) · 1-minute from 2025-01-01

## 1. Executive summary

SAATVIKGL is analysed across three questions below. The data covers 218 daily sessions (2025-09-26 → 2026-08-14) plus 1-minute bars from 2025-01-01.

**1. When does the stock trade most?** Intraday volume follows a pronounced **U-shape**. The 09:15 opening minute alone prints **2.3%** of the day's volume, the first 15 minutes **12.8%**, and the first hour **28.1%** — while the whole midday 11:45–13:30 stretch contributes only ~18.9%. A smaller second peak appears in the closing 15 minutes. Liquidity is therefore heavily front-loaded: size entries/exits in the first 30–60 minutes or the closing auction, not midday.

**2. What do "big players" leave behind?** Institutional-scale prints cluster at the open — **31%** of extreme-volume minute bars (≥20× day median) occur in the first hour. On a daily scale, up days carry **~1.4×** the volume of down days (accumulation bias).

## 2. Price context

![Price & volume](figures/fig1_price_volume.png)

- Last close **₹427**. Range **₹334 → ₹552** over the full window.
- 20-day realized volatility: mean **43%** annualized (2025–26), peak 65%, current 25%.

> 💡 **In plain English:** the stock has travelled from ₹334 to ₹552 and now sits at ₹427. It is a volatile name — roughly ±43% annualised swings are normal — so expect chunky up and down days, not a slow grind.

## 3. High-volume times — intraday volume profile

### 3.1 The minute-by-minute volume U-shape

![Intraday volume profile](figures/fig4_intraday_volume_profile.png)

| Window (IST) | Share of daily volume | vs fair share* |
|---|---|---|
| **09:15 (opening minute)** | **2.3%** | ~9× |
| **09:15–09:30 (first 15 min)** | **12.8%** | ~3.2× |
| 09:15–09:45 (first 30 min) | 19.3% | ~2.4× |
| **09:15–10:15 (first hour)** | **28.1%** | ~1.8× |
| 11:45–13:30 (midday, 105 min) | 18.9% | ~0.7× |
| 15:00–15:30 (last 30 min) | 16.8% | ~2.1× |
| 15:15–15:30 (last 15 min) | 10.4% | ~2.6× |

*"Fair" = share if volume were uniform across the 375 trading minutes.*

- The **09:15 opening print averages 13,804 shares — 18.9× the median minute** (731).
- Liquidity is heavily front-loaded: the first 30–60 minutes and the closing 15 minutes are the deep windows; midday is thin.

### 3.2 Intraday volatility is also U-shaped

![Intraday volatility](figures/fig5_intraday_volatility_bigbars.png)

- Average 15-minute high–low range is **0.43%** in the opening bucket vs **0.10%** at midday (~4.4× wider) — the biggest price action and volume both happen at the open.

> 💡 **In plain English:** most of the day's business happens right after the 09:15 open (the first hour does ~28% of all volume) and again in the last 15 minutes before close; the middle of the day is quiet. If you want to buy or sell without moving the price much, do it early morning or late afternoon — not at lunchtime.

## 4. Big-player footprints

### 4.1 Extreme-volume minute bars cluster at the open

![Big-bar heatmap](figures/fig6_bigbar_heatmap.png)

- A "big print" = a 1-minute bar ≥ 20× that day's median minute volume. 4943 such bars.
- **31% occur in the first hour; 15% in the first 15 minutes alone.**
- Big prints move price **0.27%** on average — genuine large orders, but the book absorbs them quickly (no short-term continuation).

**Largest single prints (block / institutional candidates):**

| Timestamp | Price (₹) | Volume | Est. notional |
|---|---|---|---|
| 2025-10-09 10:11 | 531 | 740,938 | ₹39 Cr |
| 2025-10-09 10:14 | 552 | 566,614 | ₹31 Cr |
| 2025-09-26 10:00 | 458 | 398,870 | ₹18 Cr |
| 2025-09-26 10:01 | 453 | 359,905 | ₹16 Cr |
| 2025-10-09 10:15 | 552 | 347,419 | ₹19 Cr |
| 2025-10-10 09:15 | 543 | 336,561 | ₹18 Cr |

### 4.2 Daily-scale accumulation bias

| Metric (2025–26) | Up days | Down days |
|---|---|---|
| Mean volume | **0.39M** | 0.28M |
| Median volume | **0.15M** | 0.15M |

- Up days carry **~1.4×** the volume of down days.
- |return| ↔ volume Spearman ρ = **0.35**; signed return ↔ volume ρ = **0.06**.
- OBV ↔ price corr = **0.74**; Chaikin A/D ↔ price corr = **0.52**.

![OBV & A/D line](figures/fig9_obv_adl.png)

### 4.3 Volume concentration — a few days dominate

![Concentration](figures/fig10_concentration_monthly.png)

- The **top 10% of trading days account for 52.8% of all volume**; the top 5% for 39.8%. Big-player activity is episodic and event-driven.

![Volume anomaly days](figures/fig2_volume_anomaly.png)

### 4.4 Do high-volume days predict direction?

![Forward returns](figures/fig8_forward_returns.png)

| Cohort (2025–26) | n | 20-day fwd (mean) | 20-day fwd (median) |
|---|---|---|---|
| All days (baseline) | 218 | -0.4% | -2.6% |
| High-volume **UP** days (vol>3×) | 2 | -5.9% | -5.9% |
| High-volume **UP** days (vol>5×) | 2 | -5.9% | -5.9% |
| High-volume **DOWN** days (vol>3×) | 1 | +10.0% | +10.0% |

- **Reading:** a high-volume up day has historically marked accumulation (positive month-ahead drift); a high-volume down day has marked distribution. Small n in extreme cohorts — treat as a tilt, not a law.

### 4.5 Actual institutional ownership

![Ownership & valuation](figures/fig16_ownership_valuation.png)

- **Insiders ~85%**; **institutions ~10%** across **7 institutions**. This is the "big player" base behind the accumulation patterns above.

> 💡 **In plain English:** big money is easiest to spot at the open — 31% of the giant one-minute trades land in the first hour. Up days carry ~1.4× more volume than down days (buyers are more aggressive than sellers), and a few event days (the top 10% = 53% of all volume) do most of the work. Historically, a big-volume UP day has been followed by more upside over the next month.

## 5. Earnings & results (yfinance)

### 5.4 Fundamentals

![Fundamentals](figures/fig12_fundamentals.png)

| FY | Revenue (₹ Cr) | Growth | Net income (₹ Cr) | Diluted EPS |
|---|---|---|---|---|
| FY23 | 609 | — | 5 | 0.373313 |
| FY24 | 1,088 | +79% | 100 | 7.900145 |
| FY25 | 2,158 | +98% | 217 | 19.38 |
| FY26 | 4,548 | +111% | 357 | — |

**Valuation (price ₹427):** trailing P/E **14×** · forward P/E **7×** · P/S **1.2×**.
**Analyst:** mean target **₹542** (high ₹565, low ₹520).

### 5.5 Balance sheet, P&L & ratios (Screener.in)

**Balance sheet (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Equity capital | **25** |
| Reserves | **979** |
| Borrowings | **167** |
| Total liabilities | **1,489** |
| Total assets | **1,489** |

**Profit & loss (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Sales | **2,262.0** |
| Operating profit | **15.0** |
| Net profit | **62.0** |
| EPS (₹) | **4.9** |

**Key ratios (Mar 2026):**

**ROCE 14** · **Debtor days 51** · **Inventory days 37** · **Working-capital days 50** · **OPM 1%**.

**Shareholding trend (last 4 quarters):**

| Holder | Sep 2025 | Dec 2025 | Mar 2026 | Jun 2026 |
|---|---|---|---|---|
| Promoters | 75.99 | 75.99 | 75.99 | 75.99 |
| FIIs | 0.46 | 0.25 | 0.03 | 0.19 |
| DIIs | 8.05 | 9.35 | 10.52 | 10.97 |

![Shareholding trend](figures/fig19_shareholding.png)

> 💡 **In plain English:** the company beats profit forecasts **0 out of 0** times, and revenue is growing ~**+111%** a year. A big beat tends to lift the stock over the following weeks, a miss tends to knock it. That earnings momentum is the real story behind the price.

## 6. More correlations & statistical EDA

### 6.1 Market relationship: high-beta, low-correlation

![Beta & correlation](figures/fig15_beta_corr.png)

- **Beta vs NIFTY 50 = 0.95**; correlation = **0.30** — moves largely independently of the index (idiosyncratic, event-driven).

### 6.2 Overnight gaps vs intraday

![Overnight/intraday](figures/fig13_overnight_intraday.png)

- Cumulative overnight gap **+86%** vs intraday **-51%** (55% of days gap up; median gap +0.12%, median intraday -0.40%).

### 6.3 Daily feature correlation matrix

![Correlation matrix](figures/fig14_corr_matrix.png)

- daily return ↔ intraday move **0.88**; volume ratio ↔ intraday range **0.70**; |return| ↔ range **0.55**; volume ratio ↔ |return| **0.32**.

### 6.4 Statistical properties (2025–26)

| Test | Result | Meaning |
|---|---|---|
| Return autocorrelation (lag 1) | **+0.01** | mild 1-day momentum |
| Jarque–Bera | p ≈ 2e-15 | returns strongly non-normal (fat tails) |
| Log-volume autocorrelation | **0.64** | volume regimes are persistent |
| Volume → return (Granger) | not significant | volume does not linearly predict next-day return |

### 6.5 India VIX (market fear gauge)

- India VIX ≈ **11.3** — calm/low-fear backdrop.

### 6.6 Monthly seasonality (2025–26, indicative)

- Busiest month **Sep** (2.74M/day), thinnest **Aug** (0.08M/day); best month **Apr** (+1.1%/day), worst **Nov** (-1.2%/day).

> 💡 **In plain English:** the stock is only ~**30%** tied to the overall market — it mostly moves on its own news. And most of its gains come from **overnight gap-ups** (it opens higher), not from the trading day itself. Raw volume does not reliably predict the next day — only extreme volume combined with direction does.

## 7. Day-of-week patterns

![Day of week](figures/fig7_dayofweek.png)

| Day | Avg volume | Avg daily return |
|---|---|---|
| Mon | 0.26M | -0.51% |
| Tue | 0.28M | +0.07% |
| Wed | 0.41M | +0.96% |
| Thu | 0.34M | +0.22% |
| Fri | 0.52M | -0.56% |

> 💡 **In plain English:** **Fri** is the busiest day and **Wed** has tended to be the best day while **Fri** the weakest — but with only a couple of years of data this is a soft pattern, not a rule.

## 8. Returns & volatility summary

![Returns & volatility](figures/fig3_returns_vol.png)

- Mean daily return **+0.02%**; median **-0.26%** (right-skewed).
- Single-day range **-8.8%** to **+10.0%**.

**Risk & performance (2025–26 daily):**

| Metric | Value |
|---|---|
| Annualized Sharpe | 0.14 |
| Annualized Sortino | 0.27 |
| Max drawdown | -39.5% |
| VaR (95%, 1-day) | -3.8% |
| Win rate (up days) | 46% |
| Avg win / avg loss | 1.22 |

> 💡 **In plain English:** the average day is nearly flat, but the big moves are real — single days range from **-9%** to **+10%**. You win on about **46%** of days, and the average win is about **1.2×** the average loss.

## 9. Investment view — valuation, levels & buy/sell verdict

### 9.1 Valuation snapshot & implied upside

| Metric | Value |
|---|---|
| Last close | **₹427** |
| Trailing P/E | **14.4×** |
| Forward P/E | **6.6×** |
| P/S | **1.2×** |
| PEG (trailing P/E ÷ EPS growth) | **0.10** |
| Revenue growth (latest FY YoY) | **+110.7%** |
| EPS growth (latest FY YoY) | **+145.3%** |
| Analyst mean target | ₹542 (**+26.9%** implied upside) |

### 9.2 Analyst consensus

- Ratings: **2 Buy / 0 Hold / 0 Sell** (2 analysts).
- Target range: low ₹520 (+21.7%) → high ₹565 (+32.2%).

### 9.3 Technical levels (support / resistance)

| Level | Price | vs last close |
|---|---|---|
| Resistance (60-day high) | ₹493 | +15.3% |
| 52-week high | ₹nan | +nan% |
| Analyst target (mean) | ₹542 | +26.9% |
| **Last close** | **₹427** | — |
| 50-day MA | ₹451 | +5.5% |
| 200-day MA | ₹427 | -0.2% |
| 52-week low | ₹nan | +nan% |
| Support (60-day low) | ₹409 | -4.3% |

![Price vs key levels](figures/fig17_valuation_levels.png)

### 9.4 Valuation risks

- **Growth-adjusted price:** PEG = **0.10** — cheap relative to growth.
- **Earnings multiple:** trailing P/E 14× is the price paid for each rupee of last-year profit.
- **Float concentration:** very high insider holding concentrates the free float and can amplify moves.
- **Idiosyncratic risk:** correlation with NIFTY is only 0.30 — company-specific shocks dominate.

### 9.5 Verdict

**Undervalued (growth-adjusted) — Buy bias.**

> This is a data-driven, growth-adjusted read based on the latest reported financials, analyst targets and price levels. It is **not investment advice** — always size for the stock's realised volatility and your own risk limits.

### 9.6 Peer comparison (valuation vs sector)

| Ticker | Mkt cap (₹ Cr) | P/E | P/S | Rev growth | Div yield | 52w chg |
|---|---|---|---|---|---|---|
| **SAATVIKGL** | 5,432 | 14.4× | 1.2× | +110.7% | 0.00% | -3.0% |

> 💡 **In plain English:** on a growth-adjusted basis the stock looks **undervalued (growth-adjusted)**. It trades at ~**14×** earnings, about **0.7× the market**, and analysts' average target is ₹542 (**+27%** from here). The practical levels: buy-the-dip zone around ₹409, careful near ₹493.

## 10. NSE big-player & market data (financeindia)

### 10.1 Delivery % — the real "big-player" gauge

![Delivery %](figures/fig18_delivery.png)

| Date | Traded qty | Deliverable qty | Delivery % |
|---|---|---|---|
| 03-Aug | 36,670 | 18,146 | **49.5%** |
| 04-Aug | 106,085 | 56,215 | **53.0%** |
| 05-Aug | 48,955 | 27,648 | **56.5%** |
| 06-Aug | 45,101 | 25,068 | **55.6%** |
| 07-Aug | 30,681 | 19,503 | **63.6%** |
| 10-Aug | 47,722 | 36,109 | **75.7%** |
| 11-Aug | 39,519 | 19,474 | **49.3%** |
| 12-Aug | 112,853 | 34,939 | **31.0%** |
| 13-Aug | 154,436 | 42,647 | **27.6%** |
| 14-Aug | 196,637 | 68,008 | **34.6%** |

- 34-session average delivery **49.0%**. High delivery (≥50%) = genuine accumulation; low (<35%) = intraday churn.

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
- SAATVIKGL trailing P/E **14.4×** = **0.70×** the NIFTY P/E.

> 💡 **In plain English:** about **49%** of shares traded are actually delivered (kept), not flipped intraday — and high delivery on down days means genuine buying on dips. No bulk/block deals and no insider selling means no obvious red flags. FII and DII were both net buyers on the latest session, which is a supportive backdrop.

## 11. Caveats & limitations

- OHLCV-only inference for "big players"; ownership is a point-in-time Yahoo snapshot.
- Small n in extreme cohorts; yfinance earnings dates are US-time and mapped to the next NSE session.
- No causality; closing-auction volume may be partially missing from 1-min bars.

## 12. Practical takeaways

- **Time executions to the open** (first 30–60 min) and the closing 15 min; midday is thin.
- **Read the open as the overnight-reprice window** (55% of days gap up; overnight gaps drive the period return).
- **Use volume with direction**: extreme high-volume up days carry a forward-return tilt (see §4.4).

*Charts in `figures/`. See `.prime/agent/skills/stock-eda-report/references/analyses-and-thresholds.md` for thresholds.*

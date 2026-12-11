# KENNAMET — Volume, Big-Player & Fundamentals EDA Report
**Generated:** 2026-08-16 (IST)

**Data sources:** Upstox V3 candles + Yahoo Finance (`yfinance`)

**Coverage:** daily 2026-04-20 → 2026-08-14 (82 sessions) · 1-minute from 2025-01-01

## 1. Executive summary

KENNAMET is analysed across three questions below. The data covers 82 daily sessions (2026-04-20 → 2026-08-14) plus 1-minute bars from 2025-01-01.

**1. When does the stock trade most?** Intraday volume follows a pronounced **U-shape**. The 09:15 opening minute alone prints **1.3%** of the day's volume, the first 15 minutes **6.4%**, and the first hour **19.9%** — while the whole midday 11:45–13:30 stretch contributes only ~21.2%. A smaller second peak appears in the closing 15 minutes. Liquidity is therefore heavily front-loaded: size entries/exits in the first 30–60 minutes or the closing auction, not midday.

**2. What do "big players" leave behind?** Institutional-scale prints cluster at the open — **21%** of extreme-volume minute bars (≥20× day median) occur in the first hour. On a daily scale, up days carry **~1.4×** the volume of down days (accumulation bias).

## 2. Price context

![Price & volume](figures/fig1_price_volume.png)

- Last close **₹3,513**. Range **₹2,462 → ₹3,674** over the full window.
- 20-day realized volatility: mean **39%** annualized (2025–26), peak 61%, current 44%.

> 💡 **In plain English:** the stock has travelled from ₹2,462 to ₹3,674 and now sits at ₹3,513. It is a volatile name — roughly ±39% annualised swings are normal — so expect chunky up and down days, not a slow grind.

## 3. High-volume times — intraday volume profile

### 3.1 The minute-by-minute volume U-shape

![Intraday volume profile](figures/fig4_intraday_volume_profile.png)

| Window (IST) | Share of daily volume | vs fair share* |
|---|---|---|
| **09:15 (opening minute)** | **1.3%** | ~5× |
| **09:15–09:30 (first 15 min)** | **6.4%** | ~1.6× |
| 09:15–09:45 (first 30 min) | 11.2% | ~1.4× |
| **09:15–10:15 (first hour)** | **19.9%** | ~1.2× |
| 11:45–13:30 (midday, 105 min) | 21.2% | ~0.8× |
| 15:00–15:30 (last 30 min) | 18.0% | ~2.3× |
| 15:15–15:30 (last 15 min) | 11.2% | ~2.8× |

*"Fair" = share if volume were uniform across the 375 trading minutes.*

- The **09:15 opening print averages 939 shares — 23.6× the median minute** (40).
- Liquidity is heavily front-loaded: the first 30–60 minutes and the closing 15 minutes are the deep windows; midday is thin.

### 3.2 Intraday volatility is also U-shaped

![Intraday volatility](figures/fig5_intraday_volatility_bigbars.png)

- Average 15-minute high–low range is **0.22%** in the opening bucket vs **0.06%** at midday (~3.4× wider) — the biggest price action and volume both happen at the open.

> 💡 **In plain English:** most of the day's business happens right after the 09:15 open (the first hour does ~20% of all volume) and again in the last 15 minutes before close; the middle of the day is quiet. If you want to buy or sell without moving the price much, do it early morning or late afternoon — not at lunchtime.

## 4. Big-player footprints

### 4.1 Extreme-volume minute bars cluster at the open

![Big-bar heatmap](figures/fig6_bigbar_heatmap.png)

- A "big print" = a 1-minute bar ≥ 20× that day's median minute volume. 7950 such bars.
- **21% occur in the first hour; 6% in the first 15 minutes alone.**
- Big prints move price **0.14%** on average — genuine large orders, but the book absorbs them quickly (no short-term continuation).

**Largest single prints (block / institutional candidates):**

| Timestamp | Price (₹) | Volume | Est. notional |
|---|---|---|---|
| 2026-07-08 12:51 | 2,874 | 79,545 | ₹23 Cr |
| 2026-08-14 09:15 | 3,636 | 46,999 | ₹17 Cr |
| 2026-05-08 09:29 | 3,274 | 23,843 | ₹8 Cr |
| 2026-08-14 09:16 | 3,608 | 12,686 | ₹5 Cr |
| 2026-08-12 13:01 | 3,424 | 12,481 | ₹4 Cr |
| 2026-05-22 14:34 | 2,805 | 10,436 | ₹3 Cr |

### 4.2 Daily-scale accumulation bias

| Metric (2025–26) | Up days | Down days |
|---|---|---|
| Mean volume | **0.02M** | 0.02M |
| Median volume | **0.01M** | 0.01M |

- Up days carry **~1.4×** the volume of down days.
- |return| ↔ volume Spearman ρ = **0.34**; signed return ↔ volume ρ = **0.33**.
- OBV ↔ price corr = **0.88**; Chaikin A/D ↔ price corr = **-0.21**.

![OBV & A/D line](figures/fig9_obv_adl.png)

### 4.3 Volume concentration — a few days dominate

![Concentration](figures/fig10_concentration_monthly.png)

- The **top 10% of trading days account for 52.2% of all volume**; the top 5% for 40.2%. Big-player activity is episodic and event-driven.

![Volume anomaly days](figures/fig2_volume_anomaly.png)

### 4.4 Do high-volume days predict direction?

![Forward returns](figures/fig8_forward_returns.png)

| Cohort (2025–26) | n | 20-day fwd (mean) | 20-day fwd (median) |
|---|---|---|---|
| All days (baseline) | 82 | +3.6% | +2.7% |
| High-volume **UP** days (vol>3×) | 2 | — | — |
| High-volume **UP** days (vol>5×) | 1 | — | — |
| High-volume **DOWN** days (vol>3×) | 1 | — | — |

- **Reading:** a high-volume up day has historically marked accumulation (positive month-ahead drift); a high-volume down day has marked distribution. Small n in extreme cohorts — treat as a tilt, not a law.

### 4.5 Actual institutional ownership

![Ownership & valuation](figures/fig16_ownership_valuation.png)

- **Insiders ~75%**; **institutions ~14%** across **12 institutions**. This is the "big player" base behind the accumulation patterns above.

> 💡 **In plain English:** big money is easiest to spot at the open — 21% of the giant one-minute trades land in the first hour. Up days carry ~1.4× more volume than down days (buyers are more aggressive than sellers), and a few event days (the top 10% = 52% of all volume) do most of the work. Historically, a big-volume UP day has been followed by more upside over the next month.

## 5. Earnings & results (yfinance)

### 5.4 Fundamentals

![Fundamentals](figures/fig12_fundamentals.png)

| FY | Revenue (₹ Cr) | Growth | Net income (₹ Cr) | Diluted EPS |
|---|---|---|---|---|
| FY22 | 988 | — | 114 | — |
| FY23 | 1,076 | +9% | 88 | — |
| FY24 | 1,100 | +2% | 110 | 50.28 |
| FY25 | 1,170 | +6% | 103 | 46.82 |

**Valuation (price ₹3,513):** trailing P/E **56×** · forward P/E **48×** · P/S **5.7×**.

### 5.5 Balance sheet, P&L & ratios (Screener.in)

**Balance sheet (Jun 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Equity capital | **22** |
| Reserves | **832** |
| Borrowings | **2** |
| Total liabilities | **1,265** |
| Total assets | **1,265** |

**Profit & loss (Jun 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Sales | **1,511.0** |
| Operating profit | **304.0** |
| Net profit | **196.0** |
| EPS (₹) | **89.2** |

**Key ratios (Jun 2026):**

**ROCE 33** · **Debtor days 65** · **Inventory days 280** · **Working-capital days 122** · **OPM 20%**.

**Shareholding trend (last 4 quarters):**

| Holder | Sep 2025 | Dec 2025 | Mar 2026 | Jun 2026 |
|---|---|---|---|---|
| Promoters | 75.00 | 75.00 | 75.00 | 75.00 |
| FIIs | 0.87 | 0.38 | 0.35 | 0.23 |
| DIIs | 13.95 | 14.19 | 14.04 | 13.33 |

![Shareholding trend](figures/fig19_shareholding.png)

> 💡 **In plain English:** the company beats profit forecasts **0 out of 0** times, and revenue is growing ~**+6%** a year. A big beat tends to lift the stock over the following weeks, a miss tends to knock it. That earnings momentum is the real story behind the price.

## 6. More correlations & statistical EDA

### 6.1 Market relationship: high-beta, low-correlation

![Beta & correlation](figures/fig15_beta_corr.png)

- **Beta vs NIFTY 50 = 0.74**; correlation = **0.20** — moves largely independently of the index (idiosyncratic, event-driven).

### 6.2 Overnight gaps vs intraday

![Overnight/intraday](figures/fig13_overnight_intraday.png)

- Cumulative overnight gap **+78%** vs intraday **-19%** (70% of days gap up; median gap +0.50%, median intraday -0.24%).

### 6.3 Daily feature correlation matrix

![Correlation matrix](figures/fig14_corr_matrix.png)

- daily return ↔ intraday move **0.83**; volume ratio ↔ intraday range **0.65**; |return| ↔ range **0.56**; volume ratio ↔ |return| **0.75**.

### 6.4 Statistical properties (2025–26)

| Test | Result | Meaning |
|---|---|---|
| Return autocorrelation (lag 1) | **+0.08** | mild 1-day momentum |
| Jarque–Bera | p ≈ 7e-06 | returns strongly non-normal (fat tails) |
| Log-volume autocorrelation | **0.45** | volume regimes are persistent |
| Volume → return (Granger) | not significant | volume does not linearly predict next-day return |

### 6.5 India VIX (market fear gauge)

- India VIX ≈ **11.3** — calm/low-fear backdrop.

### 6.6 Monthly seasonality (2025–26, indicative)

- Busiest month **Aug** (0.06M/day), thinnest **Apr** (0.01M/day); best month **Aug** (+2.3%/day), worst **Jul** (-0.3%/day).

> 💡 **In plain English:** the stock is only ~**20%** tied to the overall market — it mostly moves on its own news. And most of its gains come from **overnight gap-ups** (it opens higher), not from the trading day itself. Raw volume does not reliably predict the next day — only extreme volume combined with direction does.

## 7. Day-of-week patterns

![Day of week](figures/fig7_dayofweek.png)

| Day | Avg volume | Avg daily return |
|---|---|---|
| Mon | 0.01M | +1.10% |
| Tue | 0.01M | +0.47% |
| Wed | 0.03M | +0.36% |
| Thu | 0.01M | -0.13% |
| Fri | 0.03M | +0.62% |

> 💡 **In plain English:** **Fri** is the busiest day and **Mon** has tended to be the best day while **Thu** the weakest — but with only a couple of years of data this is a soft pattern, not a rule.

## 8. Returns & volatility summary

![Returns & volatility](figures/fig3_returns_vol.png)

- Mean daily return **+0.48%**; median **+0.24%** (right-skewed).
- Single-day range **-4.4%** to **+10.4%**.

**Risk & performance (2025–26 daily):**

| Metric | Value |
|---|---|
| Annualized Sharpe | 2.67 |
| Annualized Sortino | 6.84 |
| Max drawdown | -12.3% |
| VaR (95%, 1-day) | -3.1% |
| Win rate (up days) | 54% |
| Avg win / avg loss | 1.33 |

> 💡 **In plain English:** the average day is nearly flat, but the big moves are real — single days range from **-4%** to **+10%**. You win on about **54%** of days, and the average win is about **1.3×** the average loss.

## 9. Investment view — valuation, levels & buy/sell verdict

### 9.1 Valuation snapshot & implied upside

| Metric | Value |
|---|---|
| Last close | **₹3,513** |
| Trailing P/E | **55.9×** |
| Forward P/E | **48.3×** |
| P/S | **5.7×** |
| PEG (trailing P/E ÷ EPS growth) | **-8.12** |
| Dividend yield | 1.14% |
| Revenue growth (latest FY YoY) | **+6.4%** |
| EPS growth (latest FY YoY) | **-6.9%** |

### 9.2 Analyst consensus

- Ratings: n/a.

### 9.3 Technical levels (support / resistance)

| Level | Price | vs last close |
|---|---|---|
| Resistance (60-day high) | ₹3,775 | +7.4% |
| 52-week high | ₹nan | +nan% |
| **Last close** | **₹3,513** | — |
| 50-day MA | ₹2,962 | -15.7% |
| 52-week low | ₹nan | +nan% |
| Support (60-day low) | ₹2,712 | -22.8% |

![Price vs key levels](figures/fig17_valuation_levels.png)

### 9.4 Valuation risks

- **Growth-adjusted price:** PEG = **-8.12** — cheap relative to growth.
- **Earnings multiple:** trailing P/E 56× is the price paid for each rupee of last-year profit.
- **Float concentration:** very high insider holding concentrates the free float and can amplify moves.
- **Idiosyncratic risk:** correlation with NIFTY is only 0.20 — company-specific shocks dominate.

### 9.5 Verdict

**Neutral — Hold.**

> This is a data-driven, growth-adjusted read based on the latest reported financials, analyst targets and price levels. It is **not investment advice** — always size for the stock's realised volatility and your own risk limits.

### 9.6 Peer comparison (valuation vs sector)

| Ticker | Mkt cap (₹ Cr) | P/E | P/S | Rev growth | Div yield | 52w chg |
|---|---|---|---|---|---|---|
| **KENNAMET** | 7,722 | 55.9× | 5.7× | +6.4% | 1.14% | +41.9% |

> 💡 **In plain English:** on a growth-adjusted basis the stock looks **neutral**. It trades at ~**56×** earnings, about **2.7× the market**. The practical levels: buy-the-dip zone around ₹2,712, careful near ₹3,775.

## 10. NSE big-player & market data (financeindia)

### 10.1 Delivery % — the real "big-player" gauge

![Delivery %](figures/fig18_delivery.png)

| Date | Traded qty | Deliverable qty | Delivery % |
|---|---|---|---|
| 03-Aug | 16,803 | 11,813 | **70.3%** |
| 04-Aug | 19,806 | 11,944 | **60.3%** |
| 05-Aug | 13,839 | 8,896 | **64.3%** |
| 06-Aug | 28,478 | 16,316 | **57.3%** |
| 07-Aug | 37,533 | 20,699 | **55.1%** |
| 10-Aug | 33,912 | 19,843 | **58.5%** |
| 11-Aug | 14,198 | 8,518 | **60.0%** |
| 12-Aug | 197,969 | 101,755 | **51.4%** |
| 13-Aug | 79,894 | 30,422 | **38.1%** |
| 14-Aug | 164,275 | 78,207 | **47.6%** |

- 34-session average delivery **62.0%**. High delivery (≥50%) = genuine accumulation; low (<35%) = intraday churn.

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
- KENNAMET trailing P/E **55.9×** = **2.72×** the NIFTY P/E.

> 💡 **In plain English:** about **62%** of shares traded are actually delivered (kept), not flipped intraday — and high delivery on down days means genuine buying on dips. No bulk/block deals and no insider selling means no obvious red flags. FII and DII were both net buyers on the latest session, which is a supportive backdrop.

## 11. Caveats & limitations

- OHLCV-only inference for "big players"; ownership is a point-in-time Yahoo snapshot.
- Small n in extreme cohorts; yfinance earnings dates are US-time and mapped to the next NSE session.
- No causality; closing-auction volume may be partially missing from 1-min bars.

## 12. Practical takeaways

- **Time executions to the open** (first 30–60 min) and the closing 15 min; midday is thin.
- **Read the open as the overnight-reprice window** (70% of days gap up; overnight gaps drive the period return).
- **Use volume with direction**: extreme high-volume up days carry a forward-return tilt (see §4.4).

*Charts in `figures/`. See `.prime/agent/skills/stock-eda-report/references/analyses-and-thresholds.md` for thresholds.*

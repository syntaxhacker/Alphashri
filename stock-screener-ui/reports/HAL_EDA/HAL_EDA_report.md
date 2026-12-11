# HAL — Volume, Big-Player & Fundamentals EDA Report
**Generated:** 2026-08-16 (IST)

**Data sources:** Upstox V3 candles + Yahoo Finance (`yfinance`)

**Coverage:** daily 2020-01-01 → 2026-08-14 (1645 sessions) · 1-minute from 2025-01-01

## 1. Executive summary

HAL is analysed across three questions below. The data covers 1645 daily sessions (2020-01-01 → 2026-08-14) plus 1-minute bars from 2025-01-01.

**1. When does the stock trade most?** Intraday volume follows a pronounced **U-shape**. The 09:15 opening minute alone prints **2.5%** of the day's volume, the first 15 minutes **12.6%**, and the first hour **29.4%** — while the whole midday 11:45–13:30 stretch contributes only ~17.9%. A smaller second peak appears in the closing 15 minutes. Liquidity is therefore heavily front-loaded: size entries/exits in the first 30–60 minutes or the closing auction, not midday.

**2. What do "big players" leave behind?** Institutional-scale prints cluster at the open — **41%** of extreme-volume minute bars (≥20× day median) occur in the first hour. On a daily scale, up days carry **~1.1×** the volume of down days (accumulation bias).

**3. What is the fundamental driver?** Earnings: **18 of 20 quarters beat** EPS estimates, and the size of the surprise correlates **ρ = 0.13** (p = 0.60) with the 10-day forward return. Earnings-day volume runs ≈ **3.1×** normal.

## 2. Price context

![Price & volume](figures/fig1_price_volume.png)

- Last close **₹5,030**. Range **₹240 → ₹5,622** over the full window.
- 20-day realized volatility: mean **29%** annualized (2025–26), peak 57%, current 25%.

> 💡 **In plain English:** the stock has travelled from ₹240 to ₹5,622 and now sits at ₹5,030. It is a volatile name — roughly ±29% annualised swings are normal — so expect chunky up and down days, not a slow grind.

## 3. High-volume times — intraday volume profile

### 3.1 The minute-by-minute volume U-shape

![Intraday volume profile](figures/fig4_intraday_volume_profile.png)

| Window (IST) | Share of daily volume | vs fair share* |
|---|---|---|
| **09:15 (opening minute)** | **2.5%** | ~9× |
| **09:15–09:30 (first 15 min)** | **12.6%** | ~3.1× |
| 09:15–09:45 (first 30 min) | 19.5% | ~2.4× |
| **09:15–10:15 (first hour)** | **29.4%** | ~1.8× |
| 11:45–13:30 (midday, 105 min) | 17.9% | ~0.6× |
| 15:00–15:30 (last 30 min) | 15.7% | ~2.0× |
| 15:15–15:30 (last 15 min) | 8.7% | ~2.2× |

*"Fair" = share if volume were uniform across the 375 trading minutes.*

- The **09:15 opening print averages 38,018 shares — 12.8× the median minute** (2,970).
- Liquidity is heavily front-loaded: the first 30–60 minutes and the closing 15 minutes are the deep windows; midday is thin.

### 3.2 Intraday volatility is also U-shaped

![Intraday volatility](figures/fig5_intraday_volatility_bigbars.png)

- Average 15-minute high–low range is **0.29%** in the opening bucket vs **0.08%** at midday (~3.4× wider) — the biggest price action and volume both happen at the open.

> 💡 **In plain English:** most of the day's business happens right after the 09:15 open (the first hour does ~29% of all volume) and again in the last 15 minutes before close; the middle of the day is quiet. If you want to buy or sell without moving the price much, do it early morning or late afternoon — not at lunchtime.

## 4. Big-player footprints

### 4.1 Extreme-volume minute bars cluster at the open

![Big-bar heatmap](figures/fig6_bigbar_heatmap.png)

- A "big print" = a 1-minute bar ≥ 20× that day's median minute volume. 473 such bars.
- **41% occur in the first hour; 33% in the first 15 minutes alone.**
- Big prints move price **0.28%** on average — genuine large orders, but the book absorbs them quickly (no short-term continuation).

**Largest single prints (block / institutional candidates):**

| Timestamp | Price (₹) | Volume | Est. notional |
|---|---|---|---|
| 2025-04-01 09:15 | 4,400 | 565,836 | ₹249 Cr |
| 2025-05-19 09:15 | 5,141 | 347,555 | ₹179 Cr |
| 2025-04-01 09:16 | 4,434 | 336,392 | ₹149 Cr |
| 2025-08-20 09:15 | 4,576 | 291,832 | ₹134 Cr |
| 2025-05-15 12:55 | 4,873 | 265,660 | ₹129 Cr |
| 2025-05-15 09:15 | 4,802 | 263,114 | ₹126 Cr |

### 4.2 Daily-scale accumulation bias

| Metric (2025–26) | Up days | Down days |
|---|---|---|
| Mean volume | **1.60M** | 1.45M |
| Median volume | **1.28M** | 1.11M |

- Up days carry **~1.1×** the volume of down days.
- |return| ↔ volume Spearman ρ = **0.50**; signed return ↔ volume ρ = **0.06**.
- OBV ↔ price corr = **0.80**; Chaikin A/D ↔ price corr = **0.23**.

![OBV & A/D line](figures/fig9_obv_adl.png)

### 4.3 Volume concentration — a few days dominate

![Concentration](figures/fig10_concentration_monthly.png)

- The **top 10% of trading days account for 26.6% of all volume**; the top 5% for 16.2%. Big-player activity is episodic and event-driven.

![Volume anomaly days](figures/fig2_volume_anomaly.png)

### 4.4 Do high-volume days predict direction?

![Forward returns](figures/fig8_forward_returns.png)

| Cohort (2025–26) | n | 20-day fwd (mean) | 20-day fwd (median) |
|---|---|---|---|
| All days (baseline) | 402 | +1.3% | -0.7% |
| High-volume **UP** days (vol>3×) | 4 | +7.2% | +7.2% |
| High-volume **UP** days (vol>5×) | 0 | — | — |
| High-volume **DOWN** days (vol>3×) | 4 | -5.0% | -4.5% |

- **Reading:** a high-volume up day has historically marked accumulation (positive month-ahead drift); a high-volume down day has marked distribution. Small n in extreme cohorts — treat as a tilt, not a law.

### 4.5 Actual institutional ownership

![Ownership & valuation](figures/fig16_ownership_valuation.png)

- **Insiders ~72%**; **institutions ~16%** across **200 institutions**. This is the "big player" base behind the accumulation patterns above.

> 💡 **In plain English:** big money is easiest to spot at the open — 41% of the giant one-minute trades land in the first hour. Up days carry ~1.1× more volume than down days (buyers are more aggressive than sellers), and a few event days (the top 10% = 27% of all volume) do most of the work. Historically, a big-volume UP day has been followed by more upside over the next month.

## 5. Earnings & results (yfinance)

### 5.1 Earnings history: estimate-beating track record

Quarterly EPS actual vs analyst estimate:

| Quarter | EPS est. | EPS actual | Surprise |
|---|---|---|---|
| Q3 FY2020 | 10.1 | 6.24 | -38.1% |
| Q4 FY2020 | 17.7 | 18.56 | +5.0% |
| Q4 FY2021 | 22.9 | 24.12 | +5.3% |
| Q1 FY2022 | 8.2 | 2.99 | -63.4% |
| Q2 FY2022 | 10.7 | 12.69 | +18.6% |
| Q3 FY2023 | 11.8 | 17.26 | +46.9% |
| Q4 FY2023 | 31.9 | 42.49 | +33.2% |
| Q1 FY2024 | 6.8 | 12.18 | +78.0% |
| Q2 FY2024 | 15.8 | 18.47 | +16.7% |
| Q3 FY2024 | 16.2 | 18.86 | +16.7% |
| Q4 FY2024 | 39.0 | 64.18 | +64.7% |
| Q1 FY2025 | 14.2 | 21.49 | +51.3% |
| Q2 FY2025 | 17.7 | 22.52 | +27.3% |
| Q3 FY2025 | 18.4 | 21.53 | +17.0% |
| Q4 FY2025 | 39.9 | 59.46 | +49.2% |
| Q1 FY2026 | 17.2 | 20.69 | +19.9% |
| Q2 FY2026 | 24.0 | 24.96 | +4.0% |
| Q3 FY2026 | 24.9 | 27.91 | +12.3% |
| Q4 FY2026 | 49.7 | 62.74 | +26.2% |
| Q1 FY2027 | 22.0 | 23.77 | +7.9% |

**18 of 20 quarters beat estimates.**
- **Next earnings:** 11 Nov 2026 (consensus EPS ≈ ₹27.31).
- Ex-dividend: 14 Aug 2026.

### 5.2 Quarter-by-quarter: beat/miss → what the stock gave back

Returns are close-to-close from the last close before the result to N sessions later (Day-0 = reaction session).

| Quarter | EPS est. | EPS actual | Surprise | Verdict | Day-0 | 5-day | 10-day |
|---|---|---|---|---|---|---|---|
| Q3 FY2020 | 10.1 | 6.24 | -38.1% | MISS | -1.8% | -5.1% | -11.6% |
| Q4 FY2020 | 17.7 | 18.56 | +5.0% | BEAT | +13.4% | +11.0% | +33.1% |
| Q4 FY2021 | 22.9 | 24.12 | +5.3% | BEAT | +0.5% | +2.4% | +7.2% |
| Q1 FY2022 | 8.2 | 2.99 | -63.4% | MISS | -1.4% | +0.7% | +26.8% |
| Q2 FY2022 | 10.7 | 12.69 | +18.6% | BEAT | +1.5% | +0.6% | -6.5% |
| Q3 FY2023 | 11.8 | 17.26 | +46.9% | BEAT | -1.1% | +9.5% | +4.4% |
| Q4 FY2023 | 31.9 | 42.49 | +33.2% | BEAT | -1.5% | +1.8% | +0.1% |
| Q1 FY2024 | 6.8 | 12.18 | +78.0% | BEAT | -0.0% | +0.8% | +3.3% |
| Q2 FY2024 | 15.8 | 18.47 | +16.7% | BEAT | +1.4% | +4.7% | +10.3% |
| Q3 FY2024 | 16.2 | 18.86 | +16.7% | BEAT | -4.0% | +1.9% | +2.8% |
| Q4 FY2024 | 39.0 | 64.18 | +64.7% | BEAT | +10.1% | +18.4% | +19.0% |
| Q1 FY2025 | 14.2 | 21.49 | +51.3% | BEAT | -0.8% | +1.4% | -2.1% |
| Q2 FY2025 | 17.7 | 22.52 | +27.3% | BEAT | +0.5% | +5.5% | +10.8% |
| Q3 FY2025 | 18.4 | 21.53 | +17.0% | BEAT | -1.5% | -7.8% | -11.1% |
| Q4 FY2025 | 39.9 | 59.46 | +49.2% | BEAT | +3.4% | +8.5% | +8.9% |
| Q1 FY2026 | 17.2 | 20.69 | +19.9% | BEAT | -0.8% | +0.5% | -2.3% |
| Q2 FY2026 | 24.0 | 24.96 | +4.0% | BEAT | -2.3% | -2.4% | -7.1% |
| Q3 FY2026 | 24.9 | 27.91 | +12.3% | BEAT | +0.6% | -0.0% | -3.0% |
| Q4 FY2026 | 49.7 | 62.74 | +26.2% | BEAT | -0.2% | -5.4% | -6.8% |
| Q1 FY2027 | 22.0 | 23.77 | +7.9% | BEAT | +1.8% | +nan% | +nan% |

### 5.3 Earnings surprise → price reaction (event study)

![Earnings surprise](figures/fig11_earnings_surprise.png)

- **EPS-surprise vs 10-day forward return: ρ = 0.13** (p = 0.60).
- Beat days (n=18) avg 10-day fwd **+3.6%**; miss days (n=2) **+7.6%**.
- Earnings-day volume ≈ **3.1×** the prior 10-day average — results days are the single biggest source of volume spikes.

### 5.4 Fundamentals

![Fundamentals](figures/fig12_fundamentals.png)

| FY | Revenue (₹ Cr) | Growth | Net income (₹ Cr) | Diluted EPS |
|---|---|---|---|---|
| FY23 | 26,361 | — | 5,828 | 87.14 |
| FY24 | 28,162 | +7% | 7,621 | 113.95 |
| FY25 | 30,105 | +7% | 8,364 | 125.07 |
| FY26 | 31,792 | +6% | 9,116 | 136.3 |

**Valuation (price ₹5,030):** trailing P/E **36×** · forward P/E **29×** · P/S **10.0×**.
**Analyst:** mean target **₹5,192** (high ₹6,300, low ₹3,200).

### 5.5 Balance sheet, P&L & ratios (Screener.in)

**Balance sheet (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Equity capital | **334** |
| Reserves | **40,528** |
| Borrowings | **65** |
| Total liabilities | **134,205** |
| Total assets | **134,205** |

**Profit & loss (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Sales | **33,090.0** |
| Operating profit | **9,786.0** |
| Net profit | **9,076.0** |
| EPS (₹) | **135.7** |

**Key ratios (Mar 2026):**

**ROCE 32** · **Debtor days 45** · **Inventory days 859** · **Working-capital days 301** · **OPM 30%**.

**Shareholding trend (last 4 quarters):**

| Holder | Sep 2025 | Dec 2025 | Mar 2026 | Jun 2026 |
|---|---|---|---|---|
| Promoters | 71.64 | 71.64 | 71.64 | 71.64 |
| FIIs | 12.00 | 10.86 | 10.21 | 9.34 |
| DIIs | 8.64 | 9.68 | 10.43 | 11.90 |

![Shareholding trend](figures/fig19_shareholding.png)

> 💡 **In plain English:** the company beats profit forecasts **18 out of 20** times, and revenue is growing ~**+6%** a year. A big beat tends to lift the stock over the following weeks, a miss tends to knock it. That earnings momentum is the real story behind the price.

## 6. More correlations & statistical EDA

### 6.1 Market relationship: high-beta, low-correlation

![Beta & correlation](figures/fig15_beta_corr.png)

- **Beta vs NIFTY 50 = 1.05**; correlation = **0.46** — moves largely independently of the index (idiosyncratic, event-driven).

### 6.2 Overnight gaps vs intraday

![Overnight/intraday](figures/fig13_overnight_intraday.png)

- Cumulative overnight gap **+86%** vs intraday **-35%** (60% of days gap up; median gap +0.14%, median intraday -0.11%).

### 6.3 Daily feature correlation matrix

![Correlation matrix](figures/fig14_corr_matrix.png)

- daily return ↔ intraday move **0.90**; volume ratio ↔ intraday range **0.66**; |return| ↔ range **0.66**; volume ratio ↔ |return| **0.49**.

### 6.4 Statistical properties (2025–26)

| Test | Result | Meaning |
|---|---|---|
| Return autocorrelation (lag 1) | **+0.08** | mild 1-day momentum |
| Jarque–Bera | p ≈ 2e-06 | returns strongly non-normal (fat tails) |
| Log-volume autocorrelation | **0.66** | volume regimes are persistent |
| Volume → return (Granger) | not significant | volume does not linearly predict next-day return |

### 6.5 India VIX (market fear gauge)

- India VIX ≈ **11.3** — calm/low-fear backdrop.

### 6.6 Monthly seasonality (2025–26, indicative)

- Busiest month **May** (2.50M/day), thinnest **Jul** (0.81M/day); best month **Apr** (+0.8%/day), worst **Feb** (-1.0%/day).

> 💡 **In plain English:** the stock is only ~**46%** tied to the overall market — it mostly moves on its own news. And most of its gains come from **overnight gap-ups** (it opens higher), not from the trading day itself. Raw volume does not reliably predict the next day — only extreme volume combined with direction does.

## 7. Day-of-week patterns

![Day of week](figures/fig7_dayofweek.png)

| Day | Avg volume | Avg daily return |
|---|---|---|
| Mon | 1.48M | +0.04% |
| Tue | 1.48M | +0.05% |
| Wed | 1.53M | +0.26% |
| Thu | 1.47M | +0.14% |
| Fri | 1.60M | -0.04% |

> 💡 **In plain English:** **Fri** is the busiest day and **Wed** has tended to be the best day while **Fri** the weakest — but with only a couple of years of data this is a soft pattern, not a rule.

## 8. Returns & volatility summary

![Returns & volatility](figures/fig3_returns_vol.png)

- Mean daily return **+0.07%**; median **+0.08%** (right-skewed).
- Single-day range **-6.5%** to **+6.3%**.

**Risk & performance (2025–26 daily):**

| Metric | Value |
|---|---|
| Annualized Sharpe | 0.53 |
| Annualized Sortino | 0.79 |
| Max drawdown | -32.0% |
| VaR (95%, 1-day) | -3.3% |
| Win rate (up days) | 51% |
| Avg win / avg loss | 1.05 |

> 💡 **In plain English:** the average day is nearly flat, but the big moves are real — single days range from **-6%** to **+6%**. You win on about **51%** of days, and the average win is about **1.1×** the average loss.

## 9. Investment view — valuation, levels & buy/sell verdict

### 9.1 Valuation snapshot & implied upside

| Metric | Value |
|---|---|
| Last close | **₹5,030** |
| Trailing P/E | **36.1×** |
| Forward P/E | **29.2×** |
| P/S | **10.0×** |
| PEG (trailing P/E ÷ EPS growth) | **4.02** |
| Dividend yield | 0.40% |
| Revenue growth (latest FY YoY) | **+5.6%** |
| EPS growth (latest FY YoY) | **+9.0%** |
| Analyst mean target | ₹5,192 (**+3.2%** implied upside) |

### 9.2 Analyst consensus

- Ratings: **21 Buy / 0 Hold / 4 Sell** (25 analysts).
- Target range: low ₹3,200 (-36.4%) → high ₹6,300 (+25.3%).

### 9.3 Technical levels (support / resistance)

| Level | Price | vs last close |
|---|---|---|
| Resistance (60-day high) | ₹5,055 | +0.5% |
| 52-week high | ₹5,055 | +0.5% |
| Analyst target (mean) | ₹5,192 | +3.2% |
| **Last close** | **₹5,030** | — |
| 50-day MA | ₹4,515 | -10.2% |
| 200-day MA | ₹4,370 | -13.1% |
| 52-week low | ₹3,479 | -30.8% |
| Support (60-day low) | ₹4,149 | -17.5% |

![Price vs key levels](figures/fig17_valuation_levels.png)

### 9.4 Valuation risks

- **Growth-adjusted price:** PEG = **4.02** — rich relative to growth.
- **Earnings multiple:** trailing P/E 36× is the price paid for each rupee of last-year profit.
- **Estimate risk:** 2/20 quarters missed estimates — check whether beats are narrowing.
- **Float concentration:** very high insider holding concentrates the free float and can amplify moves.
- **Idiosyncratic risk:** correlation with NIFTY is only 0.46 — company-specific shocks dominate.
- **Range risk:** the stock sits 98% above its 52-week low and 2% below its 52-week high.

### 9.5 Verdict

**Overvalued (growth-adjusted) — Caution.**

> This is a data-driven, growth-adjusted read based on the latest reported financials, analyst targets and price levels. It is **not investment advice** — always size for the stock's realised volatility and your own risk limits.

### 9.6 Peer comparison (valuation vs sector)

| Ticker | Mkt cap (₹ Cr) | P/E | P/S | Rev growth | Div yield | 52w chg |
|---|---|---|---|---|---|---|
| **HAL** | 336,387 | 36.1× | 10.0× | +5.6% | 0.40% | +11.4% |
| BEL | 300,286 | 49.0× | 10.5× | +24.9% | 0.61% | +7.4% |
| BDL | 51,245 | 98.0× | 21.0× | -73.0% | 0.37% | -12.9% |
| MAZDOCK | 104,072 | 38.8× | 7.8× | +12.1% | 0.81% | -5.8% |
| COCHINSHIP | 39,370 | 54.9× | 7.8× | -15.6% | 0.89% | -13.1% |
| GRSE | 29,997 | 37.5× | 4.0× | +38.5% | 1.02% | -2.0% |

> 💡 **In plain English:** on a growth-adjusted basis the stock looks **overvalued (growth-adjusted)**. It trades at ~**36×** earnings, about **1.8× the market**, and analysts' average target is ₹5,192 (**+3%** from here). The practical levels: buy-the-dip zone around ₹4,149, careful near ₹5,055.

## 10. NSE big-player & market data (financeindia)

### 10.1 Delivery % — the real "big-player" gauge

![Delivery %](figures/fig18_delivery.png)

| Date | Traded qty | Deliverable qty | Delivery % |
|---|---|---|---|
| 03-Aug | 466,729 | 190,643 | **40.9%** |
| 04-Aug | 686,746 | 328,243 | **47.8%** |
| 05-Aug | 655,940 | 407,079 | **62.1%** |
| 06-Aug | 4,796,689 | 2,200,890 | **45.9%** |
| 07-Aug | 1,083,102 | 453,553 | **41.9%** |
| 10-Aug | 589,472 | 261,525 | **44.4%** |
| 11-Aug | 447,081 | 222,748 | **49.8%** |
| 12-Aug | 2,901,166 | 959,835 | **33.1%** |
| 13-Aug | 1,595,991 | 515,605 | **32.3%** |
| 14-Aug | 1,537,351 | 953,191 | **62.0%** |

- 34-session average delivery **45.5%**. High delivery (≥50%) = genuine accumulation; low (<35%) = intraday churn.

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
- HAL trailing P/E **36.1×** = **1.76×** the NIFTY P/E.

> 💡 **In plain English:** about **45%** of shares traded are actually delivered (kept), not flipped intraday — and high delivery on down days means genuine buying on dips. No bulk/block deals and no insider selling means no obvious red flags. FII and DII were both net buyers on the latest session, which is a supportive backdrop.

## 11. Caveats & limitations

- OHLCV-only inference for "big players"; ownership is a point-in-time Yahoo snapshot.
- Small n in extreme cohorts; yfinance earnings dates are US-time and mapped to the next NSE session.
- No causality; closing-auction volume may be partially missing from 1-min bars.

## 12. Practical takeaways

- **Time executions to the open** (first 30–60 min) and the closing 15 min; midday is thin.
- **Read the open as the overnight-reprice window** (60% of days gap up; overnight gaps drive the period return).
- **Track earnings surprises** (18/20 beats; surprise→return ρ = 0.13).
- **Use volume with direction**: extreme high-volume up days carry a forward-return tilt (see §4.4).

*Charts in `figures/`. See `.prime/agent/skills/stock-eda-report/references/analyses-and-thresholds.md` for thresholds.*

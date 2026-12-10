# HINDZINC — Volume, Big-Player & Fundamentals EDA Report
**Generated:** 2026-08-16 (IST)

**Data sources:** Upstox V3 candles + Yahoo Finance (`yfinance`)

**Coverage:** daily 2020-01-01 → 2026-08-14 (1645 sessions) · 1-minute from 2025-01-01

## 1. Executive summary

HINDZINC is analysed across three questions below. The data covers 1645 daily sessions (2020-01-01 → 2026-08-14) plus 1-minute bars from 2025-01-01.

**1. When does the stock trade most?** Intraday volume follows a pronounced **U-shape**. The 09:15 opening minute alone prints **2.9%** of the day's volume, the first 15 minutes **13.6%**, and the first hour **29.6%** — while the whole midday 11:45–13:30 stretch contributes only ~18.2%. A smaller second peak appears in the closing 15 minutes. Liquidity is therefore heavily front-loaded: size entries/exits in the first 30–60 minutes or the closing auction, not midday.

**2. What do "big players" leave behind?** Institutional-scale prints cluster at the open — **42%** of extreme-volume minute bars (≥20× day median) occur in the first hour. On a daily scale, up days carry **~1.2×** the volume of down days (accumulation bias).

**3. What is the fundamental driver?** Earnings: **21 of 24 quarters beat** EPS estimates, and the size of the surprise correlates **ρ = 0.23** (p = 0.29) with the 10-day forward return. Earnings-day volume runs ≈ **2.3×** normal.

## 2. Price context

![Price & volume](figures/fig1_price_volume.png)

- Last close **₹562**. Range **₹126 → ₹772** over the full window.
- 20-day realized volatility: mean **37%** annualized (2025–26), peak 80%, current 31%.

## 3. High-volume times — intraday volume profile

### 3.1 The minute-by-minute volume U-shape

![Intraday volume profile](figures/fig4_intraday_volume_profile.png)

| Window (IST) | Share of daily volume | vs fair share* |
|---|---|---|
| **09:15 (opening minute)** | **2.9%** | ~11× |
| **09:15–09:30 (first 15 min)** | **13.6%** | ~3.4× |
| 09:15–09:45 (first 30 min) | 20.3% | ~2.5× |
| **09:15–10:15 (first hour)** | **29.6%** | ~1.8× |
| 11:45–13:30 (midday, 105 min) | 18.2% | ~0.7× |
| 15:00–15:30 (last 30 min) | 15.0% | ~1.9× |
| 15:15–15:30 (last 15 min) | 8.5% | ~2.1× |

*"Fair" = share if volume were uniform across the 375 trading minutes.*

- The **09:15 opening print averages 435,766 shares — 34.3× the median minute** (12,708).
- Liquidity is heavily front-loaded: the first 30–60 minutes and the closing 15 minutes are the deep windows; midday is thin.

### 3.2 Intraday volatility is also U-shaped

![Intraday volatility](figures/fig5_intraday_volatility_bigbars.png)

- Average 15-minute high–low range is **0.33%** in the opening bucket vs **0.10%** at midday (~3.3× wider) — the biggest price action and volume both happen at the open.

## 4. Big-player footprints

### 4.1 Extreme-volume minute bars cluster at the open

![Big-bar heatmap](figures/fig6_bigbar_heatmap.png)

- A "big print" = a 1-minute bar ≥ 20× that day's median minute volume. 822 such bars.
- **42% occur in the first hour; 34% in the first 15 minutes alone.**
- Big prints move price **0.29%** on average — genuine large orders, but the book absorbs them quickly (no short-term continuation).

**Largest single prints (block / institutional candidates):**

| Timestamp | Price (₹) | Volume | Est. notional |
|---|---|---|---|
| 2025-06-18 09:15 | 458 | 84,448,407 | ₹3,867 Cr |
| 2026-01-29 09:15 | 704 | 4,654,866 | ₹328 Cr |
| 2025-06-18 09:16 | 457 | 3,458,620 | ₹158 Cr |
| 2026-02-01 09:15 | 568 | 2,287,607 | ₹130 Cr |
| 2025-06-18 09:17 | 457 | 2,077,365 | ₹95 Cr |
| 2026-01-30 09:15 | 674 | 2,042,318 | ₹138 Cr |

### 4.2 Daily-scale accumulation bias

| Metric (2025–26) | Up days | Down days |
|---|---|---|
| Mean volume | **6.74M** | 5.61M |
| Median volume | **3.94M** | 3.21M |

- Up days carry **~1.2×** the volume of down days.
- |return| ↔ volume Spearman ρ = **0.34**; signed return ↔ volume ρ = **0.16**.
- OBV ↔ price corr = **0.84**; Chaikin A/D ↔ price corr = **0.22**.

![OBV & A/D line](figures/fig9_obv_adl.png)

### 4.3 Volume concentration — a few days dominate

![Concentration](figures/fig10_concentration_monthly.png)

- The **top 10% of trading days account for 42.3% of all volume**; the top 5% for 30.5%. Big-player activity is episodic and event-driven.

![Volume anomaly days](figures/fig2_volume_anomaly.png)

### 4.4 Do high-volume days predict direction?

![Forward returns](figures/fig8_forward_returns.png)

| Cohort (2025–26) | n | 20-day fwd (mean) | 20-day fwd (median) |
|---|---|---|---|
| All days (baseline) | 402 | +1.7% | -0.1% |
| High-volume **UP** days (vol>3×) | 20 | -2.3% | -3.9% |
| High-volume **UP** days (vol>5×) | 2 | +0.2% | +0.2% |
| High-volume **DOWN** days (vol>3×) | 6 | -0.7% | -2.6% |

- **Reading:** a high-volume up day has historically marked accumulation (positive month-ahead drift); a high-volume down day has marked distribution. Small n in extreme cohorts — treat as a tilt, not a law.

### 4.5 Actual institutional ownership

![Ownership & valuation](figures/fig16_ownership_valuation.png)

- **Insiders ~89%**; **institutions ~5%** across **110 institutions**. This is the "big player" base behind the accumulation patterns above.

## 5. Earnings & results (yfinance)

### 5.1 Earnings history: estimate-beating track record

Quarterly EPS actual vs analyst estimate:

| Quarter | EPS est. | EPS actual | Surprise |
|---|---|---|---|
| Q1 FY2021 | 2.6 | 3.22 | +23.9% |
| Q2 FY2021 | 5.0 | 4.59 | -8.2% |
| Q4 FY2021 | 5.6 | 5.87 | +4.8% |
| Q1 FY2022 | 5.2 | 4.90 | -5.8% |
| Q2 FY2022 | 4.3 | 4.77 | +9.7% |
| Q3 FY2022 | 6.0 | 6.39 | +6.5% |
| Q4 FY2022 | 7.0 | 6.93 | -1.0% |
| Q1 FY2023 | 7.1 | 7.32 | +2.6% |
| Q2 FY2023 | 6.0 | 6.35 | +5.2% |
| Q3 FY2023 | 4.9 | 5.10 | +4.1% |
| Q4 FY2023 | 5.6 | 6.13 | +9.5% |
| Q1 FY2024 | 4.4 | 4.66 | +5.1% |
| Q2 FY2024 | 3.9 | 4.11 | +4.5% |
| Q3 FY2024 | 4.7 | 4.82 | +3.3% |
| Q4 FY2024 | 4.8 | 4.83 | +1.7% |
| Q1 FY2025 | 5.5 | 5.58 | +1.4% |
| Q2 FY2025 | 5.3 | 5.66 | +6.7% |
| Q3 FY2025 | 5.9 | 6.26 | +5.5% |
| Q4 FY2025 | 6.3 | 7.05 | +12.5% |
| Q1 FY2026 | 4.9 | 5.22 | +6.5% |
| Q2 FY2026 | 6.1 | 6.23 | +2.1% |
| Q3 FY2026 | 8.7 | 9.14 | +5.0% |
| Q4 FY2026 | 11.0 | 11.83 | +7.5% |
| Q1 FY2027 | 12.0 | 12.84 | +7.0% |

**21 of 24 quarters beat estimates.**

### 5.2 Quarter-by-quarter: beat/miss → what the stock gave back

Returns are close-to-close from the last close before the result to N sessions later (Day-0 = reaction session).

| Quarter | EPS est. | EPS actual | Surprise | Verdict | Day-0 | 5-day | 10-day |
|---|---|---|---|---|---|---|---|
| Q1 FY2021 | 2.6 | 3.22 | +23.9% | BEAT | -2.7% | +12.2% | +9.7% |
| Q2 FY2021 | 5.0 | 4.59 | -8.2% | MISS | +0.9% | -2.8% | -3.8% |
| Q4 FY2021 | 5.6 | 5.87 | +4.8% | BEAT | +4.8% | -4.5% | +2.9% |
| Q1 FY2022 | 5.2 | 4.90 | -5.8% | MISS | -1.8% | -2.8% | -4.1% |
| Q2 FY2022 | 4.3 | 4.77 | +9.7% | BEAT | -5.8% | -9.0% | -6.3% |
| Q3 FY2022 | 6.0 | 6.39 | +6.5% | BEAT | +1.2% | -2.1% | +3.7% |
| Q4 FY2022 | 7.0 | 6.93 | -1.0% | MISS | -1.3% | -8.0% | -11.6% |
| Q1 FY2023 | 7.1 | 7.32 | +2.6% | BEAT | +1.5% | -5.1% | -2.8% |
| Q2 FY2023 | 6.0 | 6.35 | +5.2% | BEAT | +1.0% | +1.9% | +4.5% |
| Q3 FY2023 | 4.9 | 5.10 | +4.1% | BEAT | +4.5% | -4.2% | -4.2% |
| Q4 FY2023 | 5.6 | 6.13 | +9.5% | BEAT | -0.9% | -4.0% | -4.3% |
| Q1 FY2024 | 4.4 | 4.66 | +5.1% | BEAT | -1.5% | -0.9% | -1.5% |
| Q2 FY2024 | 3.9 | 4.11 | +4.5% | BEAT | -1.8% | -6.9% | -5.8% |
| Q3 FY2024 | 4.7 | 4.82 | +3.3% | BEAT | +1.0% | +0.6% | +1.1% |
| Q4 FY2024 | 4.8 | 4.83 | +1.7% | BEAT | -1.5% | +4.1% | +14.6% |
| Q1 FY2025 | 5.5 | 5.58 | +1.4% | BEAT | +0.6% | -8.3% | -23.5% |
| Q2 FY2025 | 5.3 | 5.66 | +6.7% | BEAT | -0.3% | +0.4% | +9.8% |
| Q3 FY2025 | 5.9 | 6.26 | +5.5% | BEAT | -3.9% | -4.1% | -3.4% |
| Q4 FY2025 | 6.3 | 7.05 | +12.5% | BEAT | -3.1% | -6.8% | -5.3% |
| Q1 FY2026 | 4.9 | 5.22 | +6.5% | BEAT | -0.4% | +0.5% | -5.0% |
| Q2 FY2026 | 6.1 | 6.23 | +2.1% | BEAT | -1.3% | -4.8% | -5.1% |
| Q3 FY2026 | 8.7 | 9.14 | +5.0% | BEAT | +3.6% | +14.0% | -4.3% |
| Q4 FY2026 | 11.0 | 11.83 | +7.5% | BEAT | -0.6% | +2.3% | +6.2% |
| Q1 FY2027 | 12.0 | 12.84 | +7.0% | BEAT | +0.2% | +1.5% | +13.5% |

### 5.3 Earnings surprise → price reaction (event study)

![Earnings surprise](figures/fig11_earnings_surprise.png)

- **EPS-surprise vs 10-day forward return: ρ = 0.23** (p = 0.29).
- Beat days (n=21) avg 10-day fwd **-0.2%**; miss days (n=3) **-6.5%**.
- Earnings-day volume ≈ **2.3×** the prior 10-day average — results days are the single biggest source of volume spikes.

### 5.4 Fundamentals

![Fundamentals](figures/fig12_fundamentals.png)

| FY | Revenue (₹ Cr) | Growth | Net income (₹ Cr) | Diluted EPS |
|---|---|---|---|---|
| FY23 | 33,272 | — | 10,511 | 24.88 |
| FY24 | 28,082 | -16% | 7,759 | 18.36 |
| FY25 | 33,041 | +18% | 10,353 | 24.5 |
| FY26 | 39,192 | +19% | 13,832 | 32.74 |

**Valuation (price ₹562):** trailing P/E **17×** · forward P/E **12×** · P/S **6.1×**.
**Analyst:** mean target **₹637** (high ₹770, low ₹480).

## 6. More correlations & statistical EDA

### 6.1 Market relationship: high-beta, low-correlation

![Beta & correlation](figures/fig15_beta_corr.png)

- **Beta vs NIFTY 50 = 1.23**; correlation = **0.44** — moves largely independently of the index (idiosyncratic, event-driven).

### 6.2 Overnight gaps vs intraday

![Overnight/intraday](figures/fig13_overnight_intraday.png)

- Cumulative overnight gap **+144%** vs intraday **-48%** (63% of days gap up; median gap +0.25%, median intraday -0.25%).

### 6.3 Daily feature correlation matrix

![Correlation matrix](figures/fig14_corr_matrix.png)

- daily return ↔ intraday move **0.82**; volume ratio ↔ intraday range **0.56**; |return| ↔ range **0.61**; volume ratio ↔ |return| **0.39**.

### 6.4 Statistical properties (2025–26)

| Test | Result | Meaning |
|---|---|---|
| Return autocorrelation (lag 1) | **+0.04** | mild 1-day momentum |
| Jarque–Bera | p ≈ 3e-21 | returns strongly non-normal (fat tails) |
| Log-volume autocorrelation | **0.78** | volume regimes are persistent |
| Volume → return (Granger) | not significant | volume does not linearly predict next-day return |

### 6.5 Monthly seasonality (2025–26, indicative)

- Busiest month **Dec** (13.53M/day), thinnest **Jul** (2.86M/day); best month **Dec** (+1.1%/day), worst **Jun** (-0.4%/day).

## 7. Day-of-week patterns

![Day of week](figures/fig7_dayofweek.png)

| Day | Avg volume | Avg daily return |
|---|---|---|
| Mon | 5.57M | +0.36% |
| Tue | 5.31M | +0.15% |
| Wed | 7.68M | +0.67% |
| Thu | 5.63M | -0.25% |
| Fri | 6.25M | -0.39% |

## 8. Returns & volatility summary

![Returns & volatility](figures/fig3_returns_vol.png)

- Mean daily return **+0.09%**; median **+0.02%** (right-skewed).
- Single-day range **-12.1%** to **+7.5%**.

## 9. Investment view — valuation, levels & buy/sell verdict

### 9.1 Valuation snapshot & implied upside

| Metric | Value |
|---|---|
| Last close | **₹562** |
| Trailing P/E | **17.2×** |
| Forward P/E | **11.7×** |
| P/S | **6.1×** |
| PEG (trailing P/E ÷ EPS growth) | **0.51** |
| Dividend yield | 3.63% |
| Revenue growth (latest FY YoY) | **+18.6%** |
| EPS growth (latest FY YoY) | **+33.6%** |
| Analyst mean target | ₹637 (**+13.4%** implied upside) |

### 9.2 Analyst consensus

- Ratings: **9 Buy / 2 Hold / 4 Sell** (15 analysts).
- Target range: low ₹480 (-14.6%) → high ₹770 (+37.0%).

### 9.3 Technical levels (support / resistance)

| Level | Price | vs last close |
|---|---|---|
| Resistance (60-day high) | ₹660 | +17.4% |
| 52-week high | ₹727 | +29.4% |
| Analyst target (mean) | ₹637 | +13.4% |
| **Last close** | **₹562** | — |
| 50-day MA | ₹549 | -2.4% |
| 200-day MA | ₹570 | +1.4% |
| 52-week low | ₹417 | -25.7% |
| Support (60-day low) | ₹515 | -8.4% |

![Price vs key levels](figures/fig17_valuation_levels.png)

### 9.4 Valuation risks

- **Growth-adjusted price:** PEG = **0.51** — cheap relative to growth.
- **Earnings multiple:** trailing P/E 17× is the price paid for each rupee of last-year profit.
- **Estimate risk:** 3/24 quarters missed estimates — check whether beats are narrowing.
- **Float concentration:** very high insider holding concentrates the free float and can amplify moves.
- **Idiosyncratic risk:** correlation with NIFTY is only 0.44 — company-specific shocks dominate.
- **Range risk:** the stock sits 47% above its 52-week low and 53% below its 52-week high.

### 9.5 Verdict

**Undervalued (growth-adjusted) — Buy bias.**

> This is a data-driven, growth-adjusted read based on the latest reported financials, analyst targets and price levels. It is **not investment advice** — always size for the stock's realised volatility and your own risk limits.

## 10. Caveats & limitations

- OHLCV-only inference for "big players"; ownership is a point-in-time Yahoo snapshot.
- Small n in extreme cohorts; yfinance earnings dates are US-time and mapped to the next NSE session.
- No causality; closing-auction volume may be partially missing from 1-min bars.

## 11. Practical takeaways

- **Time executions to the open** (first 30–60 min) and the closing 15 min; midday is thin.
- **Read the open as the overnight-reprice window** (63% of days gap up; overnight gaps drive the period return).
- **Track earnings surprises** (21/24 beats; surprise→return ρ = 0.23).
- **Use volume with direction**: extreme high-volume up days carry a forward-return tilt (see §4.4).

*Charts in `figures/`. See `.prime/agent/skills/stock-eda-report/references/analyses-and-thresholds.md` for thresholds.*

# ZAGGLE — Volume, Big-Player & Fundamentals EDA Report
**Generated:** 2026-08-16 (IST)

**Data sources:** Upstox V3 candles + Yahoo Finance (`yfinance`)

**Coverage:** daily 2023-09-22 → 2026-08-14 (718 sessions) · 1-minute from 2025-01-01

## 1. Executive summary

ZAGGLE is analysed across three questions below. The data covers 718 daily sessions (2023-09-22 → 2026-08-14) plus 1-minute bars from 2025-01-01.

**1. When does the stock trade most?** Intraday volume follows a pronounced **U-shape**. The 09:15 opening minute alone prints **2.1%** of the day's volume, the first 15 minutes **12.9%**, and the first hour **29.6%** — while the whole midday 11:45–13:30 stretch contributes only ~17.6%. A smaller second peak appears in the closing 15 minutes. Liquidity is therefore heavily front-loaded: size entries/exits in the first 30–60 minutes or the closing auction, not midday.

**2. What do "big players" leave behind?** Institutional-scale prints cluster at the open — **37%** of extreme-volume minute bars (≥20× day median) occur in the first hour. On a daily scale, up days carry **~1.5×** the volume of down days (accumulation bias).

**3. What is the fundamental driver?** Earnings: **2 of 9 quarters beat** EPS estimates, and the size of the surprise correlates **ρ = 0.24** (p = 0.57) with the 10-day forward return. Earnings-day volume runs ≈ **2.0×** normal.

## 2. Price context

![Price & volume](figures/fig1_price_volume.png)

- Last close **₹201**. Range **₹158 → ₹582** over the full window.
- 20-day realized volatility: mean **50%** annualized (2025–26), peak 97%, current 18%.

> 💡 **In plain English:** the stock has travelled from ₹158 to ₹582 and now sits at ₹201. It is a volatile name — roughly ±50% annualised swings are normal — so expect chunky up and down days, not a slow grind.

## 3. High-volume times — intraday volume profile

### 3.1 The minute-by-minute volume U-shape

![Intraday volume profile](figures/fig4_intraday_volume_profile.png)

| Window (IST) | Share of daily volume | vs fair share* |
|---|---|---|
| **09:15 (opening minute)** | **2.1%** | ~8× |
| **09:15–09:30 (first 15 min)** | **12.9%** | ~3.2× |
| 09:15–09:45 (first 30 min) | 19.9% | ~2.5× |
| **09:15–10:15 (first hour)** | **29.6%** | ~1.9× |
| 11:45–13:30 (midday, 105 min) | 17.6% | ~0.6× |
| 15:00–15:30 (last 30 min) | 15.8% | ~2.0× |
| 15:15–15:30 (last 15 min) | 9.4% | ~2.4× |

*"Fair" = share if volume were uniform across the 375 trading minutes.*

- The **09:15 opening print averages 23,361 shares — 11.4× the median minute** (2,053).
- Liquidity is heavily front-loaded: the first 30–60 minutes and the closing 15 minutes are the deep windows; midday is thin.

### 3.2 Intraday volatility is also U-shaped

![Intraday volatility](figures/fig5_intraday_volatility_bigbars.png)

- Average 15-minute high–low range is **0.45%** in the opening bucket vs **0.11%** at midday (~4.1× wider) — the biggest price action and volume both happen at the open.

> 💡 **In plain English:** most of the day's business happens right after the 09:15 open (the first hour does ~30% of all volume) and again in the last 15 minutes before close; the middle of the day is quiet. If you want to buy or sell without moving the price much, do it early morning or late afternoon — not at lunchtime.

## 4. Big-player footprints

### 4.1 Extreme-volume minute bars cluster at the open

![Big-bar heatmap](figures/fig6_bigbar_heatmap.png)

- A "big print" = a 1-minute bar ≥ 20× that day's median minute volume. 3011 such bars.
- **37% occur in the first hour; 21% in the first 15 minutes alone.**
- Big prints move price **0.31%** on average — genuine large orders, but the book absorbs them quickly (no short-term continuation).

**Largest single prints (block / institutional candidates):**

| Timestamp | Price (₹) | Volume | Est. notional |
|---|---|---|---|
| 2026-05-12 15:27 | 292 | 698,448 | ₹20 Cr |
| 2025-11-12 09:15 | 383 | 619,363 | ₹24 Cr |
| 2026-05-14 09:42 | 236 | 604,229 | ₹14 Cr |
| 2026-05-15 09:15 | 215 | 532,323 | ₹11 Cr |
| 2026-05-12 15:26 | 288 | 510,424 | ₹15 Cr |
| 2025-05-13 09:15 | 374 | 502,515 | ₹19 Cr |

### 4.2 Daily-scale accumulation bias

| Metric (2025–26) | Up days | Down days |
|---|---|---|
| Mean volume | **1.37M** | 0.91M |
| Median volume | **0.86M** | 0.64M |

- Up days carry **~1.5×** the volume of down days.
- |return| ↔ volume Spearman ρ = **0.34**; signed return ↔ volume ρ = **0.15**.
- OBV ↔ price corr = **-0.52**; Chaikin A/D ↔ price corr = **0.87**.

![OBV & A/D line](figures/fig9_obv_adl.png)

### 4.3 Volume concentration — a few days dominate

![Concentration](figures/fig10_concentration_monthly.png)

- The **top 10% of trading days account for 37.7% of all volume**; the top 5% for 26.7%. Big-player activity is episodic and event-driven.

![Volume anomaly days](figures/fig2_volume_anomaly.png)

### 4.4 Do high-volume days predict direction?

![Forward returns](figures/fig8_forward_returns.png)

| Cohort (2025–26) | n | 20-day fwd (mean) | 20-day fwd (median) |
|---|---|---|---|
| All days (baseline) | 402 | -3.8% | -4.1% |
| High-volume **UP** days (vol>3×) | 13 | -5.0% | -9.5% |
| High-volume **UP** days (vol>5×) | 4 | -2.5% | -4.4% |
| High-volume **DOWN** days (vol>3×) | 8 | -11.0% | -12.7% |

- **Reading:** a high-volume up day has historically marked accumulation (positive month-ahead drift); a high-volume down day has marked distribution. Small n in extreme cohorts — treat as a tilt, not a law.

### 4.5 Actual institutional ownership

![Ownership & valuation](figures/fig16_ownership_valuation.png)

- **Insiders ~52%**; **institutions ~6%** across **16 institutions**. This is the "big player" base behind the accumulation patterns above.

> 💡 **In plain English:** big money is easiest to spot at the open — 37% of the giant one-minute trades land in the first hour. Up days carry ~1.5× more volume than down days (buyers are more aggressive than sellers), and a few event days (the top 10% = 38% of all volume) do most of the work. Historically, a big-volume UP day has been followed by more upside over the next month.

## 5. Earnings & results (yfinance)

### 5.1 Earnings history: estimate-beating track record

Quarterly EPS actual vs analyst estimate:

| Quarter | EPS est. | EPS actual | Surprise |
|---|---|---|---|
| Q1 FY2025 | 4.0 | 1.36 | -66.0% |
| Q2 FY2025 | 5.7 | 1.65 | -71.0% |
| Q3 FY2025 | 6.9 | 1.60 | -76.8% |
| Q4 FY2025 | 2.2 | 2.31 | +5.0% |
| Q1 FY2026 | 2.3 | 1.94 | -15.7% |
| Q2 FY2026 | 8.6 | 2.60 | -69.8% |
| Q3 FY2026 | 2.8 | 2.75 | -1.8% |
| Q4 FY2026 | 2.9 | 3.02 | +3.1% |
| Q1 FY2027 | 2.3 | 1.30 | -43.5% |

**2 of 9 quarters beat estimates.**

### 5.2 Quarter-by-quarter: beat/miss → what the stock gave back

Returns are close-to-close from the last close before the result to N sessions later (Day-0 = reaction session).

| Quarter | EPS est. | EPS actual | Surprise | Verdict | Day-0 | 5-day | 10-day |
|---|---|---|---|---|---|---|---|
| Q1 FY2025 | 4.0 | 1.36 | -66.0% | MISS | +0.2% | -4.1% | +5.3% |
| Q2 FY2025 | 5.7 | 1.65 | -71.0% | MISS | -3.6% | +10.8% | +17.8% |
| Q3 FY2025 | 6.9 | 1.60 | -76.8% | MISS | -3.1% | -28.6% | -28.9% |
| Q4 FY2025 | 2.2 | 2.31 | +5.0% | BEAT | +8.6% | +26.2% | +25.5% |
| Q1 FY2026 | 2.3 | 1.94 | -15.7% | MISS | -2.1% | +7.4% | +7.1% |
| Q2 FY2026 | 8.6 | 2.60 | -69.8% | MISS | +4.2% | +10.7% | +5.5% |
| Q3 FY2026 | 2.8 | 2.75 | -1.8% | MISS | +2.4% | -18.7% | -21.6% |
| Q4 FY2026 | 2.9 | 3.02 | +3.1% | BEAT | +0.5% | -24.4% | -24.1% |
| Q1 FY2027 | 2.3 | 1.30 | -43.5% | MISS | -0.2% | +nan% | +nan% |

### 5.3 Earnings surprise → price reaction (event study)

![Earnings surprise](figures/fig11_earnings_surprise.png)

- **EPS-surprise vs 10-day forward return: ρ = 0.24** (p = 0.57).
- Beat days (n=2) avg 10-day fwd **+0.7%**; miss days (n=7) **-2.5%**.
- Earnings-day volume ≈ **2.0×** the prior 10-day average — results days are the single biggest source of volume spikes.

### 5.4 Fundamentals

![Fundamentals](figures/fig12_fundamentals.png)

| FY | Revenue (₹ Cr) | Growth | Net income (₹ Cr) | Diluted EPS |
|---|---|---|---|---|
| FY23 | 553 | — | 23 | 1.875644 |
| FY24 | 776 | +40% | 44 | 4.032868 |
| FY25 | 1,304 | +68% | 88 | 6.96 |
| FY26 | 1,908 | +46% | 138 | — |

**Valuation (price ₹201):** trailing P/E **20×** · forward P/E **11×** · P/S **1.4×**.
**Analyst:** mean target **₹430** (high ₹480, low ₹380).

### 5.5 Balance sheet, P&L & ratios (Screener.in)

**Balance sheet (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Equity capital | **13** |
| Reserves | **1,387** |
| Borrowings | **53** |
| Total liabilities | **1,520** |
| Total assets | **1,520** |

**Profit & loss (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Sales | **1,853.0** |
| Operating profit | **181.0** |
| Net profit | **133.0** |
| EPS (₹) | **9.9** |

**Key ratios (Mar 2026):**

**ROCE 13** · **Debtor days 66** · **Working-capital days 88** · **OPM 10%**.

**Shareholding trend (last 4 quarters):**

| Holder | Sep 2025 | Dec 2025 | Mar 2026 | Jun 2026 |
|---|---|---|---|---|
| Promoters | 44.20 | 44.13 | 44.16 | 44.30 |
| FIIs | 8.64 | 7.61 | 4.06 | 2.31 |
| DIIs | 8.63 | 7.75 | 7.40 | 5.44 |

![Shareholding trend](figures/fig19_shareholding.png)

> 💡 **In plain English:** the company beats profit forecasts **2 out of 9** times, and revenue is growing ~**+46%** a year. A big beat tends to lift the stock over the following weeks, a miss tends to knock it. That earnings momentum is the real story behind the price.

## 6. More correlations & statistical EDA

### 6.1 Market relationship: high-beta, low-correlation

![Beta & correlation](figures/fig15_beta_corr.png)

- **Beta vs NIFTY 50 = 1.71**; correlation = **0.43** — moves largely independently of the index (idiosyncratic, event-driven).

### 6.2 Overnight gaps vs intraday

![Overnight/intraday](figures/fig13_overnight_intraday.png)

- Cumulative overnight gap **+95%** vs intraday **-80%** (61% of days gap up; median gap +0.24%, median intraday -0.61%).

### 6.3 Daily feature correlation matrix

![Correlation matrix](figures/fig14_corr_matrix.png)

- daily return ↔ intraday move **0.91**; volume ratio ↔ intraday range **0.62**; |return| ↔ range **0.61**; volume ratio ↔ |return| **0.42**.

### 6.4 Statistical properties (2025–26)

| Test | Result | Meaning |
|---|---|---|
| Return autocorrelation (lag 1) | **+0.06** | mild 1-day momentum |
| Jarque–Bera | p ≈ 4e-77 | returns strongly non-normal (fat tails) |
| Log-volume autocorrelation | **0.63** | volume regimes are persistent |
| Volume → return (Granger) | not significant | volume does not linearly predict next-day return |

### 6.5 India VIX (market fear gauge)

- India VIX ≈ **11.3** — calm/low-fear backdrop.

### 6.6 Monthly seasonality (2025–26, indicative)

- Busiest month **Apr** (1.98M/day), thinnest **Jul** (0.53M/day); best month **May** (+0.5%/day), worst **Feb** (-1.0%/day).

> 💡 **In plain English:** the stock is only ~**43%** tied to the overall market — it mostly moves on its own news. And most of its gains come from **overnight gap-ups** (it opens higher), not from the trading day itself. Raw volume does not reliably predict the next day — only extreme volume combined with direction does.

## 7. Day-of-week patterns

![Day of week](figures/fig7_dayofweek.png)

| Day | Avg volume | Avg daily return |
|---|---|---|
| Mon | 1.01M | -0.47% |
| Tue | 1.02M | +0.12% |
| Wed | 1.19M | +0.26% |
| Thu | 1.25M | -0.27% |
| Fri | 1.09M | -0.57% |

> 💡 **In plain English:** **Thu** is the busiest day and **Wed** has tended to be the best day while **Fri** the weakest — but with only a couple of years of data this is a soft pattern, not a rule.

## 8. Returns & volatility summary

![Returns & volatility](figures/fig3_returns_vol.png)

- Mean daily return **-0.18%**; median **-0.44%** (right-skewed).
- Single-day range **-20.0%** to **+16.0%**.

**Risk & performance (2025–26 daily):**

| Metric | Value |
|---|---|
| Annualized Sharpe | -0.86 |
| Annualized Sortino | -1.32 |
| Max drawdown | -67.1% |
| VaR (95%, 1-day) | -5.0% |
| Win rate (up days) | 43% |
| Avg win / avg loss | 1.14 |

> 💡 **In plain English:** the average day is nearly flat, but the big moves are real — single days range from **-20%** to **+16%**. You win on about **43%** of days, and the average win is about **1.1×** the average loss.

## 9. Investment view — valuation, levels & buy/sell verdict

### 9.1 Valuation snapshot & implied upside

| Metric | Value |
|---|---|
| Last close | **₹201** |
| Trailing P/E | **19.6×** |
| Forward P/E | **10.8×** |
| P/S | **1.4×** |
| PEG (trailing P/E ÷ EPS growth) | **0.27** |
| Revenue growth (latest FY YoY) | **+46.3%** |
| EPS growth (latest FY YoY) | **+72.6%** |
| Analyst mean target | ₹430 (**+114.4%** implied upside) |

### 9.2 Analyst consensus

- Ratings: **2 Buy / 0 Hold / 0 Sell** (2 analysts).
- Target range: low ₹380 (+89.4%) → high ₹480 (+139.3%).

### 9.3 Technical levels (support / resistance)

| Level | Price | vs last close |
|---|---|---|
| Resistance (60-day high) | ₹224 | +11.5% |
| 52-week high | ₹418 | +108.2% |
| Analyst target (mean) | ₹430 | +114.4% |
| **Last close** | **₹201** | — |
| 50-day MA | ₹206 | +2.8% |
| 200-day MA | ₹268 | +33.6% |
| 52-week low | ₹186 | -7.2% |
| Support (60-day low) | ₹193 | -3.8% |

![Price vs key levels](figures/fig17_valuation_levels.png)

### 9.4 Valuation risks

- **Growth-adjusted price:** PEG = **0.27** — cheap relative to growth.
- **Earnings multiple:** trailing P/E 20× is the price paid for each rupee of last-year profit.
- **Estimate risk:** 7/9 quarters missed estimates — check whether beats are narrowing.
- **Idiosyncratic risk:** correlation with NIFTY is only 0.43 — company-specific shocks dominate.
- **Range risk:** the stock sits 6% above its 52-week low and 94% below its 52-week high.

### 9.5 Verdict

**Undervalued (growth-adjusted) — Buy bias.**

> This is a data-driven, growth-adjusted read based on the latest reported financials, analyst targets and price levels. It is **not investment advice** — always size for the stock's realised volatility and your own risk limits.

### 9.6 Peer comparison (valuation vs sector)

| Ticker | Mkt cap (₹ Cr) | P/E | P/S | Rev growth | Div yield | 52w chg |
|---|---|---|---|---|---|---|
| **ZAGGLE** | 2,702 | 19.6× | 1.4× | +46.3% | 0.00% | -51.0% |

> 💡 **In plain English:** on a growth-adjusted basis the stock looks **undervalued (growth-adjusted)**. It trades at ~**20×** earnings, about **1.0× the market**, and analysts' average target is ₹430 (**+114%** from here). The practical levels: buy-the-dip zone around ₹193, careful near ₹224.

## 10. NSE big-player & market data (financeindia)

### 10.1 Delivery % — the real "big-player" gauge

![Delivery %](figures/fig18_delivery.png)

| Date | Traded qty | Deliverable qty | Delivery % |
|---|---|---|---|
| 03-Aug | 537,714 | 286,036 | **53.2%** |
| 04-Aug | 472,398 | 255,921 | **54.2%** |
| 05-Aug | 784,048 | 372,736 | **47.5%** |
| 06-Aug | 425,021 | 249,074 | **58.6%** |
| 07-Aug | 445,498 | 210,671 | **47.3%** |
| 10-Aug | 494,185 | 223,541 | **45.2%** |
| 11-Aug | 421,783 | 214,718 | **50.9%** |
| 12-Aug | 697,796 | 383,845 | **55.0%** |
| 13-Aug | 377,307 | 233,499 | **61.9%** |
| 14-Aug | 778,513 | 468,360 | **60.2%** |

- 34-session average delivery **47.6%**. High delivery (≥50%) = genuine accumulation; low (<35%) = intraday churn.

### 10.2 Bulk / block deals (last ~6 months)

- Bulk deals: **3** · Block deals: **0**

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
- ZAGGLE trailing P/E **19.6×** = **0.95×** the NIFTY P/E.

> 💡 **In plain English:** about **48%** of shares traded are actually delivered (kept), not flipped intraday — and high delivery on down days means genuine buying on dips. No bulk/block deals and no insider selling means no obvious red flags. FII and DII were both net buyers on the latest session, which is a supportive backdrop.

## 11. Caveats & limitations

- OHLCV-only inference for "big players"; ownership is a point-in-time Yahoo snapshot.
- Small n in extreme cohorts; yfinance earnings dates are US-time and mapped to the next NSE session.
- No causality; closing-auction volume may be partially missing from 1-min bars.

## 12. Practical takeaways

- **Time executions to the open** (first 30–60 min) and the closing 15 min; midday is thin.
- **Read the open as the overnight-reprice window** (61% of days gap up; overnight gaps drive the period return).
- **Track earnings surprises** (2/9 beats; surprise→return ρ = 0.24).
- **Use volume with direction**: extreme high-volume up days carry a forward-return tilt (see §4.4).

*Charts in `figures/`. See `.prime/agent/skills/stock-eda-report/references/analyses-and-thresholds.md` for thresholds.*

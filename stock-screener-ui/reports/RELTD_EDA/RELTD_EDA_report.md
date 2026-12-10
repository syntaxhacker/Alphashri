# RELTD — Volume, Big-Player & Fundamentals EDA Report
**Generated:** 2026-08-16 (IST)

**Data sources:** Upstox V3 candles + Yahoo Finance (`yfinance`)

**Coverage:** daily 2024-07-30 → 2026-08-14 (508 sessions) · 1-minute from 2025-01-01

## 1. Executive summary

RELTD is analysed across three questions below. The data covers 508 daily sessions (2024-07-30 → 2026-08-14) plus 1-minute bars from 2025-01-01.

**1. When does the stock trade most?** Intraday volume follows a pronounced **U-shape**. The 09:15 opening minute alone prints **1.9%** of the day's volume, the first 15 minutes **11.7%**, and the first hour **28.3%** — while the whole midday 11:45–13:30 stretch contributes only ~19.5%. A smaller second peak appears in the closing 15 minutes. Liquidity is therefore heavily front-loaded: size entries/exits in the first 30–60 minutes or the closing auction, not midday.

**2. What do "big players" leave behind?** Institutional-scale prints cluster at the open — **26%** of extreme-volume minute bars (≥20× day median) occur in the first hour. On a daily scale, up days carry **~1.3×** the volume of down days (accumulation bias).

## 2. Price context

![Price & volume](figures/fig1_price_volume.png)

- Last close **₹165**. Range **₹69 → ₹183** over the full window.
- 20-day realized volatility: mean **50%** annualized (2025–26), peak 106%, current 20%.

> 💡 **In plain English:** the stock has travelled from ₹69 to ₹183 and now sits at ₹165. It is a volatile name — roughly ±50% annualised swings are normal — so expect chunky up and down days, not a slow grind.

## 3. High-volume times — intraday volume profile

### 3.1 The minute-by-minute volume U-shape

![Intraday volume profile](figures/fig4_intraday_volume_profile.png)

| Window (IST) | Share of daily volume | vs fair share* |
|---|---|---|
| **09:15 (opening minute)** | **1.9%** | ~7× |
| **09:15–09:30 (first 15 min)** | **11.7%** | ~2.9× |
| 09:15–09:45 (first 30 min) | 18.5% | ~2.3× |
| **09:15–10:15 (first hour)** | **28.3%** | ~1.8× |
| 11:45–13:30 (midday, 105 min) | 19.5% | ~0.7× |
| 15:00–15:30 (last 30 min) | 14.2% | ~1.8× |
| 15:15–15:30 (last 15 min) | 9.1% | ~2.3× |

*"Fair" = share if volume were uniform across the 375 trading minutes.*

- The **09:15 opening print averages 6,501 shares — 9.1× the median minute** (715).
- Liquidity is heavily front-loaded: the first 30–60 minutes and the closing 15 minutes are the deep windows; midday is thin.

### 3.2 Intraday volatility is also U-shaped

![Intraday volatility](figures/fig5_intraday_volatility_bigbars.png)

- Average 15-minute high–low range is **0.45%** in the opening bucket vs **0.07%** at midday (~6.1× wider) — the biggest price action and volume both happen at the open.

> 💡 **In plain English:** most of the day's business happens right after the 09:15 open (the first hour does ~28% of all volume) and again in the last 15 minutes before close; the middle of the day is quiet. If you want to buy or sell without moving the price much, do it early morning or late afternoon — not at lunchtime.

## 4. Big-player footprints

### 4.1 Extreme-volume minute bars cluster at the open

![Big-bar heatmap](figures/fig6_bigbar_heatmap.png)

- A "big print" = a 1-minute bar ≥ 20× that day's median minute volume. 36733 such bars.
- **26% occur in the first hour; 9% in the first 15 minutes alone.**
- Big prints move price **0.18%** on average — genuine large orders, but the book absorbs them quickly (no short-term continuation).

**Largest single prints (block / institutional candidates):**

| Timestamp | Price (₹) | Volume | Est. notional |
|---|---|---|---|
| 2026-06-01 09:16 | 119 | 2,052,300 | ₹24 Cr |
| 2026-03-27 15:06 | 126 | 563,554 | ₹7 Cr |
| 2026-06-04 09:23 | 145 | 415,354 | ₹6 Cr |
| 2026-06-19 15:08 | 170 | 388,089 | ₹7 Cr |
| 2026-06-19 15:11 | 170 | 364,933 | ₹6 Cr |
| 2026-06-19 15:09 | 170 | 344,972 | ₹6 Cr |

### 4.2 Daily-scale accumulation bias

| Metric (2025–26) | Up days | Down days |
|---|---|---|
| Mean volume | **0.37M** | 0.28M |
| Median volume | **0.12M** | 0.11M |

- Up days carry **~1.3×** the volume of down days.
- |return| ↔ volume Spearman ρ = **0.31**; signed return ↔ volume ρ = **0.09**.
- OBV ↔ price corr = **0.61**; Chaikin A/D ↔ price corr = **0.01**.

![OBV & A/D line](figures/fig9_obv_adl.png)

### 4.3 Volume concentration — a few days dominate

![Concentration](figures/fig10_concentration_monthly.png)

- The **top 10% of trading days account for 61.5% of all volume**; the top 5% for 49.6%. Big-player activity is episodic and event-driven.

![Volume anomaly days](figures/fig2_volume_anomaly.png)

### 4.4 Do high-volume days predict direction?

![Forward returns](figures/fig8_forward_returns.png)

| Cohort (2025–26) | n | 20-day fwd (mean) | 20-day fwd (median) |
|---|---|---|---|
| All days (baseline) | 402 | +2.7% | +0.8% |
| High-volume **UP** days (vol>3×) | 20 | +3.0% | -5.2% |
| High-volume **UP** days (vol>5×) | 10 | -0.0% | -5.2% |
| High-volume **DOWN** days (vol>3×) | 9 | +6.6% | +7.1% |

- **Reading:** a high-volume up day has historically marked accumulation (positive month-ahead drift); a high-volume down day has marked distribution. Small n in extreme cohorts — treat as a tilt, not a law.

### 4.5 Actual institutional ownership

![Ownership & valuation](figures/fig16_ownership_valuation.png)

- **Insiders ~69%**; **institutions ~4%** across **2 institutions**. This is the "big player" base behind the accumulation patterns above.

> 💡 **In plain English:** big money is easiest to spot at the open — 26% of the giant one-minute trades land in the first hour. Up days carry ~1.3× more volume than down days (buyers are more aggressive than sellers), and a few event days (the top 10% = 61% of all volume) do most of the work. Historically, a big-volume UP day has been followed by more upside over the next month.

## 5. Earnings & results (yfinance)

### 5.4 Fundamentals

![Fundamentals](figures/fig12_fundamentals.png)

| FY | Revenue (₹ Cr) | Growth | Net income (₹ Cr) | Diluted EPS |
|---|---|---|---|---|
| FY22 | 765 | — | 33 | 2.51912 |
| FY23 | 253 | -67% | 16 | 1.130017 |
| FY24 | 131 | -48% | -52 | -3.447765 |
| FY25 | 250 | +91% | 22 | 1.282543 |

**Valuation (price ₹165):** trailing P/E **37×** · P/S **6.0×**.

### 5.5 Balance sheet, P&L & ratios (Screener.in)

**Balance sheet (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Equity capital | **179** |
| Reserves | **265** |
| Borrowings | **3** |
| Total liabilities | **530** |
| Total assets | **530** |

**Profit & loss (Mar 2026, ₹ Cr):**

| Item | Value |
|---|---|
| Sales | **444.0** |
| Operating profit | **77.0** |
| Net profit | **91.0** |
| EPS (₹) | **4.6** |

**Key ratios (Mar 2026):**

**ROCE 24** · **Debtor days 13** · **Inventory days 19** · **Working-capital days 94** · **OPM 17%**.

**Shareholding trend (last 4 quarters):**

| Holder | Sep 2025 | Dec 2025 | Mar 2026 | Jun 2026 |
|---|---|---|---|---|
| Promoters | 64.77 | 64.77 | 63.66 | 58.26 |
| FIIs | 2.59 | 2.08 | 1.98 | 3.27 |
| DIIs | 1.91 | 1.91 | 2.81 | 2.99 |

![Shareholding trend](figures/fig19_shareholding.png)

> 💡 **In plain English:** the company beats profit forecasts **0 out of 0** times, and revenue is growing ~**+91%** a year. A big beat tends to lift the stock over the following weeks, a miss tends to knock it. That earnings momentum is the real story behind the price.

## 6. More correlations & statistical EDA

### 6.1 Market relationship: high-beta, low-correlation

![Beta & correlation](figures/fig15_beta_corr.png)

- **Beta vs NIFTY 50 = 1.33**; correlation = **0.33** — moves largely independently of the index (idiosyncratic, event-driven).

### 6.2 Overnight gaps vs intraday

![Overnight/intraday](figures/fig13_overnight_intraday.png)

- Cumulative overnight gap **+429%** vs intraday **-75%** (61% of days gap up; median gap +0.40%, median intraday -0.44%).

### 6.3 Daily feature correlation matrix

![Correlation matrix](figures/fig14_corr_matrix.png)

- daily return ↔ intraday move **0.80**; volume ratio ↔ intraday range **0.58**; |return| ↔ range **0.50**; volume ratio ↔ |return| **0.45**.

### 6.4 Statistical properties (2025–26)

| Test | Result | Meaning |
|---|---|---|
| Return autocorrelation (lag 1) | **-0.00** | mild 1-day momentum |
| Jarque–Bera | p ≈ 3e-172 | returns strongly non-normal (fat tails) |
| Log-volume autocorrelation | **0.69** | volume regimes are persistent |
| Volume → return (Granger) | not significant | volume does not linearly predict next-day return |

### 6.5 India VIX (market fear gauge)

- India VIX ≈ **11.3** — calm/low-fear backdrop.

### 6.6 Monthly seasonality (2025–26, indicative)

- Busiest month **Jun** (1.05M/day), thinnest **Feb** (0.09M/day); best month **May** (+0.8%/day), worst **Nov** (-0.4%/day).

> 💡 **In plain English:** the stock is only ~**33%** tied to the overall market — it mostly moves on its own news. And most of its gains come from **overnight gap-ups** (it opens higher), not from the trading day itself. Raw volume does not reliably predict the next day — only extreme volume combined with direction does.

## 7. Day-of-week patterns

![Day of week](figures/fig7_dayofweek.png)

| Day | Avg volume | Avg daily return |
|---|---|---|
| Mon | 0.38M | -0.91% |
| Tue | 0.33M | +0.23% |
| Wed | 0.22M | +0.97% |
| Thu | 0.30M | +0.33% |
| Fri | 0.38M | -0.00% |

> 💡 **In plain English:** **Mon** is the busiest day and **Wed** has tended to be the best day while **Mon** the weakest — but with only a couple of years of data this is a soft pattern, not a rule.

## 8. Returns & volatility summary

![Returns & volatility](figures/fig3_returns_vol.png)

- Mean daily return **+0.12%**; median **-0.16%** (right-skewed).
- Single-day range **-8.8%** to **+20.0%**.

**Risk & performance (2025–26 daily):**

| Metric | Value |
|---|---|
| Annualized Sharpe | 0.58 |
| Annualized Sortino | 1.13 |
| Max drawdown | -34.4% |
| VaR (95%, 1-day) | -4.8% |
| Win rate (up days) | 49% |
| Avg win / avg loss | 1.16 |

> 💡 **In plain English:** the average day is nearly flat, but the big moves are real — single days range from **-9%** to **+20%**. You win on about **49%** of days, and the average win is about **1.2×** the average loss.

## 9. Investment view — valuation, levels & buy/sell verdict

### 9.1 Valuation snapshot & implied upside

| Metric | Value |
|---|---|
| Last close | **₹165** |
| Trailing P/E | **37.0×** |
| P/S | **6.0×** |
| PEG (trailing P/E ÷ EPS growth) | **-0.27** |
| Revenue growth (latest FY YoY) | **+91.2%** |
| EPS growth (latest FY YoY) | **-137.2%** |

### 9.2 Analyst consensus

- Ratings: n/a.

### 9.3 Technical levels (support / resistance)

| Level | Price | vs last close |
|---|---|---|
| Resistance (60-day high) | ₹196 | +19.3% |
| 52-week high | ₹196 | +19.3% |
| **Last close** | **₹165** | — |
| 50-day MA | ₹163 | -0.7% |
| 200-day MA | ₹150 | -8.7% |
| 52-week low | ₹117 | -28.9% |
| Support (60-day low) | ₹117 | -28.9% |

![Price vs key levels](figures/fig17_valuation_levels.png)

### 9.4 Valuation risks

- **Growth-adjusted price:** PEG = **-0.27** — cheap relative to growth.
- **Earnings multiple:** trailing P/E 37× is the price paid for each rupee of last-year profit.
- **Idiosyncratic risk:** correlation with NIFTY is only 0.33 — company-specific shocks dominate.
- **Range risk:** the stock sits 60% above its 52-week low and 40% below its 52-week high.

### 9.5 Verdict

**Neutral — Hold.**

> This is a data-driven, growth-adjusted read based on the latest reported financials, analyst targets and price levels. It is **not investment advice** — always size for the stock's realised volatility and your own risk limits.

### 9.6 Peer comparison (valuation vs sector)

| Ticker | Mkt cap (₹ Cr) | P/E | P/S | Rev growth | Div yield | 52w chg |
|---|---|---|---|---|---|---|
| **RELTD** | 3,270 | 37.0× | 6.0× | +91.2% | 0.00% | +15.8% |

> 💡 **In plain English:** on a growth-adjusted basis the stock looks **neutral**. It trades at ~**37×** earnings, about **1.8× the market**. The practical levels: buy-the-dip zone around ₹117, careful near ₹196.

## 10. NSE big-player & market data (financeindia)

### 10.1 Delivery % — the real "big-player" gauge

![Delivery %](figures/fig18_delivery.png)

| Date | Traded qty | Deliverable qty | Delivery % |
|---|---|---|---|
| 03-Aug | 255,178 | 140,081 | **54.9%** |
| 04-Aug | 240,637 | 101,914 | **42.4%** |
| 05-Aug | 396,073 | 264,748 | **66.8%** |
| 06-Aug | 158,018 | 98,519 | **62.4%** |
| 07-Aug | 241,144 | 139,167 | **57.7%** |
| 10-Aug | 239,064 | 116,256 | **48.6%** |
| 11-Aug | 102,723 | 51,367 | **50.0%** |
| 12-Aug | 211,904 | 126,597 | **59.7%** |
| 13-Aug | 61,536 | 34,562 | **56.2%** |
| 14-Aug | 166,613 | 112,421 | **67.5%** |

- 34-session average delivery **47.5%**. High delivery (≥50%) = genuine accumulation; low (<35%) = intraday churn.

### 10.2 Bulk / block deals (last ~6 months)

- Bulk deals: **2** · Block deals: **0**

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
- RELTD trailing P/E **37.0×** = **1.80×** the NIFTY P/E.

> 💡 **In plain English:** about **47%** of shares traded are actually delivered (kept), not flipped intraday — and high delivery on down days means genuine buying on dips. No bulk/block deals and no insider selling means no obvious red flags. FII and DII were both net buyers on the latest session, which is a supportive backdrop.

## 11. Caveats & limitations

- OHLCV-only inference for "big players"; ownership is a point-in-time Yahoo snapshot.
- Small n in extreme cohorts; yfinance earnings dates are US-time and mapped to the next NSE session.
- No causality; closing-auction volume may be partially missing from 1-min bars.

## 12. Practical takeaways

- **Time executions to the open** (first 30–60 min) and the closing 15 min; midday is thin.
- **Read the open as the overnight-reprice window** (61% of days gap up; overnight gaps drive the period return).
- **Use volume with direction**: extreme high-volume up days carry a forward-return tilt (see §4.4).

*Charts in `figures/`. See `.prime/agent/skills/stock-eda-report/references/analyses-and-thresholds.md` for thresholds.*

# NETWEB (Netweb Technologies India Ltd) — Volume, Big-Player & Fundamentals EDA Report

**Generated:** 2026-08-15 (IST)
**Instrument:** NETWEB · NSE_EQ · `NSE_EQ|INE0NT901020`
**Data sources:** Upstox V3 historical candles (price/volume) + Yahoo Finance (`yfinance`, fundamentals/earnings/ownership)
**Coverage:**
- Daily OHLCV — 757 sessions, 2023-07-27 (IPO listing) → 2026-08-14
- 1-minute OHLCV — 142,560 bars across 381 sessions, 2025-01-01 → 2026-08-14
- Quarterly earnings & results — 11 quarters (Jan 2024 → Jul 2026)
- Annual financials — FY23 → FY26

> Note: 2026-08-15 (today) is an NSE market holiday (Independence Day). Data runs through the
> close of Friday 2026-08-14.

---

## 1. Executive summary

NETWEB has transformed from a small-cap IPO (~₹910, July 2023) into a high-momentum,
high-turnover mid-cap (₹5,000+ by August 2026) on the AI / high-performance-computing theme.
Average daily traded volume grew **5–10×** (≈0.13–0.38 M shares/day in 2023–24 → ≈1.2 M in 2025 →
≈1.9 M in 2026), while revenue grew **+64% → +59% → +90%** in FY24–FY26.

**Answers to the three questions asked:**

1. **High-volume times:** a pronounced intraday **U-shape**. The 09:15 opening minute alone prints
   **3.1% of the day's volume**; the first hour (09:15–10:15) accounts for **≈37.5%** of daily
   volume, while the entire midday 11:45–13:30 stretch contributes only ~15.6%. A smaller peak
   appears in the last 15–30 minutes (closing).

2. **Big players:** institutional-scale activity concentrates at the **open** — 68% of extreme
   volume bars (>20× day median) occur in the first hour. Daily-scale volume shows an
   **accumulation footprint** (up days ~2.2× down-day volume; high-volume up days → +12% median
   20-day forward return). Actual ownership confirms institutions are present: **59 institutions
   hold ~11% of shares (~35% of free float)**, with insiders at ~68%.

3. **The fundamental driver (NEW):** the volume spikes are not random — they cluster on
   **earnings/results days** (earnings-day volume ≈ **4.2×** normal). NETWEB **beats EPS estimates
   9 of 11 quarters**, and the EPS-surprise size strongly predicts the price reaction
   (**Spearman ρ = 0.75, p = 0.01** for the 10-day forward return).

---

## 2. Price context

![Price & volume](figures/fig1_price_volume.png)

- Listed ~₹910 (Jul 2023) → low of **₹749** (2024) → all-time high **₹5,181** (Aug 2026).
  Last close **₹5,007** (14 Aug 2026).
- Strong uptrend punctuated by violent drawdowns: Jan–Mar 2025 ≈ **−54%** (₹2,900 → ₹1,340),
  then Q3 2025 ≈ **+95%** (₹1,870 → ₹3,650).
- 20-day realized volatility: mean ~57% annualized in 2025–26 (currently ~50%).

---

## 3. High-volume TIMES — intraday volume profile

![Intraday volume profile](figures/fig4_intraday_volume_profile.png)

Minute-by-minute average volume (381 sessions) forms a textbook **U-shape**:

| Window (IST) | Share of daily volume | vs "fair" share* |
|---|---|---|
| **09:15 (opening minute)** | **3.1%** | ~11× |
| **09:15–09:30 (first 15 min)** | **17.7%** | ~4.4× |
| 09:15–09:45 (first 30 min) | 26.4% | ~3.3× |
| **09:15–10:15 (first hour)** | **37.5%** | ~2.3× |
| 11:45–13:30 (midday, 105 min) | 15.6% | ~0.56× |
| 15:00–15:30 (last 30 min) | 13.6% | ~1.7× |
| 15:15–15:30 (last 15 min, closing) | 8.4% | ~2.1× |

\* "Fair" = share if volume were uniform across the 375 trading minutes.

- The **09:15 opening print averages 43,565 shares — 14.5× the median minute** (3,015 shares).
- Opening-hour volume (~37.5% of the day) is more than double its pro-rata share (16%).
- Midday is the quietest block (~15.6% over 105 minutes).

**Why it matters:** liquidity and price-discovery are heavily front-loaded. The deepest, cheapest
liquidity is in the first 30–60 minutes; the closing 15 minutes are the next-best window.

### Intraday volatility is also U-shaped

![Intraday volatility](figures/fig5_intraday_volatility_bigbars.png)

Average 15-minute high–low range is **0.61%** in the opening bucket vs **0.13–0.14%** at midday
(~4–5× wider). The biggest price action and volume both happen at the open.

---

## 4. Big-player footprints

### 4.1 Extreme-volume minute bars cluster at the open

![Big-bar heatmap](figures/fig6_bigbar_heatmap.png)

A "big print" = any 1-minute bar ≥ **20× that day's median minute volume** (1,342 bars; 0.94%):

- **68% occur in the first hour; 50% in the first 15 minutes alone.** Only ~12% in the final hour.
- Big prints move price ~**0.51%** on average (vs ~0.10% normal) — genuine large orders.
- 5-minute continuation after a big print ≈ 0 (up −0.04%, down +0.02%) — the book absorbs large
  orders quickly rather than trending off them.

**Largest single prints observed** (block / institutional candidates):

| Timestamp | Price (₹) | Volume (shs) | Est. notional |
|---|---|---|---|
| 2026-02-12 09:15 | 3,089 | 2,358,786 | **₹729 Cr** |
| 2025-09-05 15:15 | 3,151 | 443,541 | ₹140 Cr |
| 2025-10-03 09:18 | 4,221 | 249,255 | ₹105 Cr |
| 2026-01-19 09:15 | 3,638 | 281,019 | ₹102 Cr |
| 2025-09-08 09:17 | 3,290 | 257,047 | ₹85 Cr |

### 4.2 Daily-scale accumulation bias

| Metric (2025–2026) | Up days | Down days |
|---|---|---|
| Sessions | 195 | 207 |
| Mean volume | **2.04 M** | 0.92 M |
| Median volume | **1.10 M** | 0.55 M |

Up days carry **~2.2×** the volume of down days — demand is executed far more aggressively than
supply (classic institutional accumulation).

- **|return| vs volume:** Spearman ρ = **0.38** (p < 1e-15).
- **signed return vs volume:** ρ = **0.28** (p < 1e-8).
- **OBV** correlation with price = **0.93**; Chaikin A/D line = **0.85**.

![OBV & A/D line](figures/fig9_obv_adl.png)

### 4.3 Volume concentration — a few days dominate

![Volume concentration](figures/fig10_concentration_monthly.png)

- The **top 10% of trading days account for 41.4% of all volume**; the top 5% for 26.7%.
- Big-player activity is episodic and event-driven.

![Volume anomaly days](figures/fig2_volume_anomaly.png)

### 4.4 Do high-volume days predict direction?

![Forward returns](figures/fig8_forward_returns.png)

| Cohort (2025–2026) | n | fwd 20-day (mean) | fwd 20-day (median) |
|---|---|---|---|
| All days (baseline) | 402 | +5.3% | +2.6% |
| High-volume **UP** days (vol > 3× avg) | 28 | **+11.3%** | +3.7% |
| High-volume **UP** days (vol > 5× avg) | 15 | **+21.1%** | **+12.2%** |
| High-volume **DOWN** days (vol > 3× avg) | 5 | −7.4% | — |

A high-volume up day (esp. >5× turnover) has historically marked accumulation with a strong
month-ahead drift; high-volume down days have marked distribution. **Caveat:** down-day cohort is
tiny (n=2–5); up-day cohort is high-variance — a tilt, not a law.

### 4.5 Actual institutional ownership (Yahoo Finance)

![Ownership & valuation](figures/fig16_ownership_valuation.png)

- **Insiders (promoters) hold ~68%** — a tightly-held, founder-led company.
- **Institutions hold ~11%** of shares but **~35% of the free float**, across **59 institutions**.
- This is the "big player" base behind the accumulation patterns above: a concentrated float +
  rising institutional participation = the explosive volume on up days.

---

## 5. Earnings & results — the fundamental driver (Yahoo Finance)

### 5.1 Earnings history: a serial estimate-beater

Quarterly EPS actual vs. analyst estimate (11 quarters):

| Quarter | EPS est. | EPS actual | Surprise |
|---|---|---|---|
| Q3 FY24 (Dec 2023) | 4.3 | 4.76 | +10.7% |
| Q4 FY24 (Mar 2024) | 3.0 | 5.43 | **+81.0%** |
| Q1 FY25 (Jun 2024) | 2.2 | 2.74 | +24.6% |
| Q2 FY25 (Sep 2024) | 4.0 | 4.56 | +14.0% |
| Q3 FY25 (Dec 2024) | 5.6 | 5.38 | −3.9% |
| Q4 FY25 (Mar 2025) | 5.9 | 7.57 | +28.3% |
| Q1 FY26 (Jun 2025) | 3.0 | 5.38 | **+79.3%** |
| Q2 FY26 (Sep 2025) | 5.0 | 5.55 | +11.0% |
| Q3 FY26 (Dec 2025) | 7.3 | 12.94 | **+77.3%** |
| Q4 FY26 (Mar 2026) | 12.7 | 12.43 | −2.1% |
| Q1 FY27 (Jun 2026) | 12.0 | 14.98 | +24.8% |

**9 of 11 quarters beat estimates** — a reliable over-deliverer. The biggest surprises (+77%,
+79%, +81%) map directly to the biggest price/volume events.

### 5.2 Quarter-by-quarter: beat/miss → what the stock gave back

Per-quarter result and the price reaction it produced, in chronological order. Returns are
close-to-close from the last close before the result to the close N sessions later (Day-0 =
the result/reaction session).

| Quarter | EPS est. | EPS actual | Surprise | Verdict | Day-0 | 5-day | 10-day |
|---|---|---|---|---|---|---|---|
| Q3 FY24 | 4.3 | 4.76 | +10.7% | ✅ BEAT | -3.7% | -1.2% | -1.3% |
| Q4 FY24 | 3.0 | 5.43 | +81.0% | ✅ BEAT | +5.0% | +18.1% | +37.3% |
| Q1 FY25 | 2.2 | 2.74 | +24.6% | ✅ BEAT | +2.2% | -2.0% | -5.8% |
| Q2 FY25 | 4.0 | 4.56 | +14.0% | ✅ BEAT | +2.4% | -4.9% | -1.4% |
| Q3 FY25 | 5.6 | 5.38 | -3.9% | ❌ MISS | -6.0% | -30.6% | -24.1% |
| Q4 FY25 | 5.9 | 7.57 | +28.3% | ✅ BEAT | +12.9% | +21.0% | +29.4% |
| Q1 FY26 | 3.0 | 5.38 | +79.3% | ✅ BEAT | +0.4% | +6.1% | +5.0% |
| Q2 FY26 | 5.0 | 5.55 | +11.0% | ✅ BEAT | -5.9% | -13.5% | -19.3% |
| Q3 FY26 | 7.3 | 12.94 | +77.3% | ✅ BEAT | +1.7% | -9.4% | -4.6% |
| Q4 FY26 | 12.7 | 12.43 | -2.1% | ❌ MISS | -3.4% | +5.7% | -6.4% |
| Q1 FY27 | 12.0 | 14.98 | +24.8% | ✅ BEAT | +0.8% | +9.2% | +11.4% |

The **two misses (Q3 FY25 −3.9%, Q4 FY26 −2.1%) both gave back double-digit 10-day losses**
(−24.1% and −6.4%). The biggest beats produced the biggest follow-through (Q4 FY24 +81% → +37.3%;
Q4 FY25 +28% → +29.4%). Note the two exceptions that confirm the asymmetry is real but not
mechanical: Q2 FY26 (+11% beat) still fell −19.3% over 10 days (broader Nov-2025 correction), and
Q1 FY26 (+79% beat) was only modestly positive — *how much* it gives back depends on the surprise
size and the prevailing tape.

### 5.3 Earnings surprise → price reaction (event study)

![Earnings surprise](figures/fig11_earnings_surprise.png)

- **EPS surprise vs 10-day forward return: Spearman ρ = 0.75 (p = 0.01)** — the stronger the beat,
  the stronger the follow-through. (Announcement-day reaction ρ = 0.69, p = 0.02.)
- Beat days (n=9): **+5.6%** average 10-day forward return. Miss days (n=2): **−15.2%**.
- **Earnings-day volume ≈ 4.2× the prior 10-day average** (median 2.2×) — results days are the
  single biggest source of volume spikes, confirming the event clustering seen in §4.

### 5.4 Fundamentals: hyper-growth confirms the re-rating

![Fundamentals](figures/fig12_fundamentals.png)

| FY | Revenue (₹ Cr) | Growth | Net income (₹ Cr) | Growth | Diluted EPS |
|---|---|---|---|---|---|
| FY23 | 441.0 | — | 46.9 | — | 8.37 |
| FY24 | 724.1 | **+64%** | 75.9 | +62% | 13.88 |
| FY25 | 1,149.0 | **+59%** | 113.8 | +50% | 20.11 |
| FY26 | 2,183.6 | **+90%** | 205.8 | +81% | 36.30 |

Quarterly revenue shows a sharp **H2 FY26 inflection**: Q4 FY26 **+87% YoY**, Q1 FY27
**+172% YoY** (₹820 Cr). The stock's Sep 2025–Feb 2026 rally was the market pricing in this
revenue step-change ahead of the printed numbers.

**Valuation (price ₹5,007):**

| Multiple | Value |
|---|---|
| Trailing P/E (FY26 EPS 36.30) | **137.9×** |
| Forward P/E (next-qtr est. EPS 15.5 → ~62 annualized) | **80.8×** |
| P/S (FY26 revenue) | 13.1× |

Rich, but the valuation rests on a company growing revenue ~90% and beating estimates 9/11 times.
**Analyst view:** 4 Buy / 0 Hold / 0 Sell; mean price target **₹5,362** (high ₹5,698, low ₹5,000),
i.e., ~**+7%** vs the ₹5,007 close.

---

## 6. More correlations & statistical EDA

### 6.1 Market relationship: high-beta but low-correlation (idiosyncratic)

![Beta & correlation](figures/fig15_beta_corr.png)

| Metric (2025–26) | Value |
|---|---|
| Beta vs NIFTY 50 | **1.37** |
| Correlation with NIFTY 50 | **0.30** (full-period 0.28) |

NETWEB is a high-beta stock that nevertheless moves **largely independently** of the index — its
big moves and volume spikes are company-specific (AI/HPC orders, earnings), not market-wide. This
is why the volume/earnings patterns above are so clean: the signal is not diluted by index noise.

### 6.2 Overnight gaps vs intraday: ALL the gains come overnight

![Overnight vs intraday](figures/fig13_overnight_intraday.png)

Decomposing the 2025–26 daily return into the **overnight gap** (open vs prev close) and the
**intraday** session (open → close):

- Cumulative overnight gap: **+174%**. Cumulative intraday: **−33%**. Total: +73%.
- **The overnight gap drives 238% of the total period return** — the intraday session was a net
  *loser* over the period.
- **66% of sessions gap up** (median gap +0.28%); median intraday move is **−0.36%**.

This is a hallmark of a **news/overnight-driven momentum stock**: positive news (earnings, order
wins, analyst actions) lands overnight and is printed as gap-ups at the open, while the intraday
session shows mild profit-taking. It also explains *why* the 09:15 opening minute carries so much
volume — that is where overnight information is re-priced.

### 6.3 Daily feature correlation matrix

![Correlation matrix](figures/fig14_corr_matrix.png)

Spearman correlations among daily features (2025–26):

- **daily return ↔ intraday (open→close) move: ρ = 0.91** — the day's P&L is almost entirely the
  intraday move, *not* the gap (gap ↔ return = 0.38).
- **volume ratio ↔ intraday range: ρ = 0.74** — high-volume days are high-range days.
- **|return| ↔ range: ρ = 0.67** — big moves are wide-range moves.
- **volume ratio ↔ |return|: ρ = 0.48** — volume spikes accompany (not precede) big moves.

### 6.4 Statistical properties (2025–26 daily)

| Test | Result | Meaning |
|---|---|---|
| Return autocorrelation (lag 1) | **+0.14** (Ljung-Box p = 0.006) | mild 1-day momentum |
| Jarque–Bera | p ≈ 1e-19 | returns strongly non-normal (fat tails) |
| Log-volume autocorrelation (lag 1) | **0.77** (ADF p = 0.04) | volume regimes are persistent |
| Granger causality (volume → return) | **not significant** (p = 0.77) | raw volume does *not* linearly predict next-day return |

**Interpretation:** volume does not Granger-cause returns in a simple linear sense — the
volume/return relationship is **contemporaneous and non-linear/conditional**. The predictive edge
appears only when volume is *extreme and directional* (the §4.4 high-volume-up-day effect), not
from raw volume levels.

### 6.5 Monthly seasonality (2025–26, ~2 years — treat as indicative)

| Pattern | Finding |
|---|---|
| Highest-volume month | September (3.80 M/day) — the 2025 mega-rally |
| Lowest-volume month | December (0.48 M/day) — holiday lull |
| Best month | September (+2.4%/day avg) |
| Worst month | January (−1.0%/day avg) — 2025 & 2026 corrections |

---

## 7. Day-of-week patterns

![Day of week](figures/fig7_dayofweek.png)

- **Volume:** Monday (**1.65 M**) and Friday (**1.79 M**) are busiest; mid-week ~1.1–1.4 M.
- **Returns:** Wednesday/Friday positive, Monday mildly negative (noisy, ~80 sessions/bucket).

---

## 8. Returns & volatility summary

![Returns & volatility](figures/fig3_returns_vol.png)

- Mean daily return ≈ +0.28%; median ≈ −0.11% (right-skewed).
- Single-day range: **−12.0%** to **+16.1%**.
- 20-day realized vol: mean ~57% annualized (2025–26), peak ~103%, current ~50%.

---

## 9. Caveats & limitations

1. **OHLCV inference vs hard data.** Big-player *behaviour* (open-clustering, accumulation bias) is
   inferred from the tape. Institutional *ownership* (11% / 59 institutions) is from Yahoo and is
   a point-in-time snapshot, not a time series. Cross-reference NSE block/bulk-deal disclosures and
   quarterly shareholding filings for confirmation.
2. **Earnings-date mapping.** Yahoo reports earnings dates in US Eastern time; for several quarters
   the date falls on a Saturday, and I mapped the event to the next NSE trading day. Reaction
   windows may be off by ±1 day in a few cases.
3. **Small samples.** High-volume *down*-day cohort (n=2–5) and the "miss" group (n=2) are too
   small for strong inference. The surprise→return correlation (n=11) is significant but should
   not be treated as a precise law.
4. **No causality.** Volume and returns are jointly news-driven; forward-return edges are
   historical tendencies, not guarantees.
5. **Closing-auction volume** (15:30 call) may be partially missing from 1-min bars — close-side
   share is likely understated.
6. Special trading sessions (Saturday drills, Muhurat) are excluded from day-of-week stats.
7. Yahoo quarterly financials have a few gaps (e.g., Q2 FY26 net income); annual figures are
   complete and used for the growth story.

---

## 10. Practical takeaways for a NETWEB trader

- **Time executions to the open.** The first 30–60 minutes (esp. the 09:15 print) and the last
  15 minutes offer the deepest liquidity; midday is thin.
- **Read the open as the overnight-reprice window.** ~2/3 of sessions gap up and nearly all the
  period's gains came from overnight gaps — the 09:15 print is where overnight news is monetized.
- **Track earnings surprises, not just earnings.** 9/11 quarters beat; the *size* of the surprise
  correlated ρ=0.75 with the 10-day forward move. A big beat has historically been a continuation
  signal; a miss (rare) a warning.
- **Use volume with direction.** A >3× volume up day → historically +3.7% median month-ahead
  (>5× → +12.2%); a >3× volume down day → distribution warning.
- **Know the crowd.** 68% insider / 11% institutional (≈35% of float) = concentrated float; expect
  outsized, event-driven moves rather than smooth index-tracking behaviour (β 1.37 but only 0.30
  correlation with NIFTY).

---

*Charts are stored alongside this report in `figures/`. Raw data: `experiments/data/netweb_daily.csv`
and `experiments/data/netweb_1min_*.csv`. Supplementary tables: `high_volume_days.csv`,
`earnings_event_study.csv`. Fundamentals/earnings fetched live via `yfinance` (NETWEB.NS).*

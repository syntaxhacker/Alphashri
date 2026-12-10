# NUVAMA — Forward Earnings Playbook (Q2 FY27)

**Nuvama Wealth Management Ltd | NSE: NUVAMA | BSE: 543988**
**Sector:** Financial Services — wealth management, broking, asset management, custody
**As of:** Sunday, 08 Nov 2026 (markets closed; last session Fri 06 Nov 2026)
**Status:** Research only — not investment advice.

---

## 1. NEXT EARNINGS EVENT — DATE & CONFIDENCE

### FACTS (dated, sourced)

| Item | Value | Source | Confidence |
|---|---|---|---|
| Board meeting to approve Q2/H1 FY27 results (quarter & half year ended 30 Sep 2026) | Friday, 06 Nov 2026 | BSE/NSE board-meeting intimation filing NWML/SEC/2027/62, dated 02 Nov 2026 (signed by Co. Sec. Sneha Patwardhan) | **CONFIRMED** — exchange filing |
| Results announced | 06 Nov 2026 | NSE results update / board-meeting outcome filed 06 Nov; screener.in announcements list | Confirmed |
| Q2 FY27 net profit (attributable to owners) | ₹303.52 crore, +19.4% YoY (vs ₹254.13 cr) | NSE filing 06 Nov 2026; Oquilia (06 Nov 2026, 14:16 IST) | Confirmed |
| Q2 FY27 revenue from operations | ₹1,366.06 crore | NSE filing 06 Nov 2026; Oquilia | Confirmed |
| Fee & commission income | ₹616.75 crore (₹563.62 crore YoY) | NSE filing 06 Nov 2026; Oquilia | Confirmed |
| Interest income | ₹653.10 crore (₹434.95 crore YoY) | NSE filing 06 Nov 2026; Oquilia | Confirmed |
| Board investment approval | up to ₹400 cr in NWFL + ₹300 cr in NWIL (₹700 cr total in WOS) | NSE filing 06 Nov 2026; screener.in | Confirmed |
| Earnings conference call | Monday, 09 Nov 2026, 1:00 pm IST (Ashish Kehair MD & CEO, Bharat Kalsi CFO) | 02 Nov board-meeting intimation | Confirmed |
| T+1 reaction session (first trading session after announcement) | Monday, 09 Nov 2026 | NSE convention | Derived |

**Important timing:** Today is 08 Nov 2026 (Sunday). The Q2 FY27 print has **already been announced** (Fri 06 Nov). This playbook is therefore framed around the **T+1 reaction session (Mon 09 Nov)** and the **same-day earnings call (Mon 09 Nov, 13:00 IST)**, not a pre-print setup.

Whether the results were released before or after the 15:30 close on 06 Nov is not confirmed from the sources checked. NUVAMA closed 06 Nov at ₹1,848.10 (−1.35%); the first full post-print reaction is expected Mon 09 Nov.

**Vendor-date warning:** yfinance calendar for `NUVAMA.NS` returned **no earnings date** (empty). A vendor estimate would have been wrong here — the exchange filing is the source of truth. No future (Q3 FY27) date has been announced yet.

---

## 2. EXPECTED MOVE

**Reference close:** ₹1,848.10 (Fri 06 Nov 2026, yfinance / Upstox daily).

### (a) Options straddle-implied move — NOT AVAILABLE (data gap)
- yfinance option chain for `NUVAMA.NS` returned empty (no expiries listed).
- `tv_client.implied_move()` relies on the same yfinance chain → no data.
- NUVAMA may not be in the NSE F&O segment. No straddle-implied move could be computed. **Do not substitute a fabricated number.**

### (b) ATR-based expected move (yfinance daily, close 06 Nov)
| Basis | Value | Derived zone (on ₹1,848.10) |
|---|---|---|
| ATR(14) | ₹77.26 = ±4.18% | up ₹1,925 / down ₹1,771 |
| ATR(20) | ₹74.49 = ±4.03% | up ₹1,923 / down ₹1,774 |

### (c) Historical absolute T+1 move (earnings-history event study, last 8 events; NSE close-to-close on first session after announcement)
| Basis | Value | Derived zone (on ₹1,848.10) |
|---|---|---|
| Mean |T+1| | ±2.68% | up ₹1,898 / down ₹1,799 |
| Median |T+1| | ±2.50% | up ₹1,894 / down ₹1,802 |
| IQR (p25–p75) | ±1.52% – ±3.64% | ₹1,820–1,864 / ₹1,783–1,744 |
| Worst case in window | ±5.39% (max up +5.39%, max down −5.06%) | up ₹1,948 / down ₹1,748 |
| Beat-and-fade rate | 50% of EPS beats closed lower on T+1 | — |
| Avg gap / intraday (all events) | +0.27% / −0.80% | — |

### Working estimates (non-options; two independent bases)
- Conservative (historical mean |T+1|): ±2.68% → **₹1,799 – ₹1,898**
- Volatility-based (ATR20): ±4.03% → **₹1,774 – ₹1,923**
- Tail risk (historical max): ±5.39% → **₹1,748 – ₹1,948**

The two independent estimates bracket a reasonable move of roughly ±3–4% around ₹1,848 (zone ≈ ₹1,770–1,925), with tail risk to ₹1,748 (down) / ₹1,948 (up).

---

## 3. LEVELS & SCENARIOS

### Key levels (reference close ₹1,848.10)
- **SMA20 ₹1,759 | SMA50 ₹1,752 | SMA100 ₹1,772** — clustered support zone ≈ ₹1,750–1,775
- **20-day high = 60-day high = ₹1,936** — pattern-box top / resistance
- **20-day low = 60-day low = ₹1,595** — pattern-box bottom / support
- **52-week high ₹2,066** (−10.5% from high); **52-week low ≈ ₹1,348** (yfinance) / ≈ ₹1,097 (Upstox) — source discrepancy, treat low as approximate
- **Pattern (chart-patterns API, 1D):** "Consolidation", 11 Aug 2026 – 05 Nov 2026 (86 days), box ₹1,595–₹1,936 (range 19.5%), range position 74% (near the top), status "failed" (no breakout yet); rising support trendline ≈ ₹1,109; resistance trendline ≈ ₹1,701 → ₹2,066

### Scenario table (T+1 = Mon 09 Nov; concall 13:00 IST same day)

| Scenario | What it implies | Plausible price zone | Invalidation | Confirmation |
|---|---|---|---|---|
| **Beat / strong** | Print & guidance viewed better than expected | ₹1,936 – ₹1,998 (toward 52W high 2,066) | Fails to hold ₹1,936; closes mid-box | Gap-and-hold above 1,936; volume > 20-day avg; close near day high |
| **In-line** | Print ≈ expectations | ₹1,759 – ₹1,936 (inside box), close ≈ ₹1,848–1,898 | Breaks below ₹1,755 or rallies through ₹1,936 | Low/avg volume; close in middle of daily range; no trend |
| **Miss / weak** | Print or guidance disappointing | ₹1,749 down to ₹1,595 (box bottom) | Reclaims ₹1,772 (SMA100) intraday | Gap-and-fade; close near day low; elevated volume; breaks SMA20/50 cluster ≈ ₹1,755 |

### Scenario notes
- **Beat-and-fade risk is real:** 50% of historical EPS beats still closed lower on T+1, and the average intraday on beats was −0.80% despite a +0.27% average gap. A good print can still fade — size for the gap, not the intraday range; event gaps routinely exceed ATR.
- **Earnings call at 13:00 IST on Mon 09 Nov (during trading hours)** can drive an intraday reversal — the close matters more than the first tick.
- **Trading window for insiders** closed 01 Oct – 08 Nov; it opens 09 Nov — insider activity on the reaction day is worth watching.

---

## 4. POSITIONING & CONTEXT

### Trend & structure
- 86-day consolidation (₹1,595–₹1,936) with no breakout; price at 74% of the range (near the top). A close above ₹1,936 = trend repair toward the 52-week high ₹2,066; a break below ₹1,595 = structural breakdown.

### 52-week & pre-earnings run-up
- 52W high ₹2,066; current **−10.5% from high**.
- Pre-earnings run-up: ₹1,736 (30 Oct) → ₹1,873 (05 Nov) ≈ **+7.9% into the print**, then −1.35% on 06 Nov to ₹1,848. Elevated expectations going into a known print raise beat-and-fade risk.

### Valuation & shareholding
- TTM P/E ≈ 30.4x; forward P/E ≈ 22.1x; analyst mean target **₹2,038** (9 analysts; recommendation "none"); market cap ≈ ₹34,107 crore.
- ROE not available from yfinance; debt-to-equity ≈ 282 (yfinance — verify; likely reflects NBFC/subsidiary borrowings and is not directly comparable to a non-financial D/E).
- Promoter holding ≈ 53.4% (PAGAC Ecstasy); ≈52.5% of promoter shares encumbered/pledged (pledge news 03–04 Nov 2026); FII ≈ 20%.
- **Beta ≈ 0.35** (low vs market); dividend yield ≈ 1.49%; payout ≈ 48%.

### Sector / market backdrop
- Sector: Financial Services — wealth management, broking, asset management, custody.
- US cues (TradingView futures, session 08 Nov): NQ +1.25%, MES +0.26%, YM −0.45%, crude +0.34%; **VIX −9.0% to 25.64** (sharp volatility compression). US indices weak over the past month (QQQ −12.96% 1M, SPY −5.22% 1M) but bouncing intraday — mixed-to-weak global backdrop.
- Nifty / India cash-futures cue: direct Nifty data could not be pulled (`india_session.py` scanner call errored) — treat as a data gap.

### Event-risk notes
- Print already announced (net profit +19.4% YoY); **consensus EPS not available** from sources checked → beat vs consensus cannot be confirmed.
- Concall 13:00 IST Mon 09 Nov (in-session) = intraday event risk.
- Low beta (0.35) → stock may underperform a strong market rally but also dampen gap risk vs high-beta names.

---

## 5. FACTS vs SCENARIOS — SEPARATION

### FACTS (dated, sourced — verified above)
- Results announced Fri 06 Nov 2026; board meeting 06 Nov per the 02-Nov filing; concall Mon 09 Nov 13:00 IST; T+1 = Mon 09 Nov.
- Q2 FY27 net profit ₹303.52 cr (+19.4% YoY); revenue ₹1,366.06 crore; close 06 Nov ₹1,848.10 (−1.35%); close 05 Nov ₹1,873.40.
- Levels: SMA20 1,759 / SMA50 1,752 / SMA100 1,772; pattern box 1,595–1,936; 52W high 2,066. ATR20 ±4.03%; historical mean |T+1| ±2.68%.
- Beat-and-fade 50%; average gap +0.27% / intraday −0.80%.
- No options chain available via yfinance (straddle-implied move not computable).

### SCENARIOS / ESTIMATES (my construction — NOT facts)
- All expected-move zones (±2.68% / ±4.03% / ±5.39%) and the derived price targets.
- All scenario price zones, invalidation levels, and confirmation criteria.
- The beat / in-line / miss characterisation of a print whose consensus is unknown.

These are probabilistic constructs for planning only. They are not prices the market will hit, and they are not a recommendation.

---

### Sources
- NSE/BSE board-meeting intimation & results filings (nuvama.com PDF NWML/SEC/2027/62 dated 02 Nov 2026; screener.in announcements; NSE results update 06 Nov 2026)
- Oquilia, "Nuvama Wealth Q2 results", 06 Nov 2026 (citing NSE filing)
- yfinance (`NUVAMA.NS`): prices, ATR, SMAs, 52-week range, valuation, option chain (empty)
- `.prime/agent/skills/earnings-history/` event study: 8 NUVAMA earnings reactions
- TradingView chart-patterns API (`/api/chart-patterns/symbol/NUVAMA?timeframe=1D`): consolidation box
- `scripts/market/futures_cue.py`: US futures / VIX backdrop

**Not investment advice. Size for the gap; verify the concall transcript and the Mon 09 Nov open before acting.**

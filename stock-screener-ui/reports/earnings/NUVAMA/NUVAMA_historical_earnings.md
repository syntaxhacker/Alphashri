# NUVAMA (Nuvama Wealth Management) — Historical Earnings Research

**Symbol:** NUVAMA (NSE) · **Sector:** Wealth management / financial services  
**As of:** 2026-11-06 (last close ₹1,848.1) · **Environment date:** Sun 2026-11-08  
**Status:** Research only — not investment advice. No position recommended.

## Sources and exact commands run

All read-only; no server started, no DB writes, no git changes.

1. Earnings-history skill (Upstox V3 daily candles + yfinance `NUVAMA.NS`):
   ```
   .venv/bin/python .prime/agent/skills/earnings-history/scripts/earnings_history.py --symbol NUVAMA --years 3
   ```
   → `reports/earnings/NUVAMA/NUVAMA_earnings_history.md`, `_earnings_events.csv`, `_earnings_history.json` (8 events, 2024-07-26 → 2026-07-30).

2. yfinance cross-check (full earnings-dates table incl. EPS estimate/reported):
   ```
   .venv/bin/python -c "import yfinance as yf; t=yf.Ticker('NUVAMA.NS'); print(t.get_earnings_dates(limit=20).to_string()); print(t.calendar)"
   ```
   → 9 earnings rows; the 2026-11-06 print's T+1 session is not yet in the price data, so it is **excluded** from the 8-event study below (noted as pending, §1 footnote).

3. Live pattern engine (server already running, no auth):
   ```
   curl -s "http://localhost:8765/api/chart-patterns/symbol/NUVAMA?timeframe=1D"
   curl -s "http://localhost:8765/api/chart-patterns/results?symbol=NUVAMA"
   curl -s "http://localhost:8765/api/chart-patterns/symbol/NUVAMA/chart?timeframe=1D&limit=250"
   ```
   (Parsed via `python urllib`; see §5.)

4. 1-year price/volume levels from the same Upstox daily feed as the skill (`market_data.fetch_candles("NUVAMA", 1440, "2025-11-01", "2026-11-08")`).

---

## 1. Earnings event table — last 8 events (full vendor-covered history)

Reaction = close-to-close move on the first NSE session **after** the announcement (T+1). `Surprise` = yfinance EPS surprise vs its consensus. `Close loc` = where the day closed in its range (0 = low, 1 = high). `Vol x` = reaction-day volume ÷ 20-day average. `Pre-20d` = run-up into the print.

| Announced | Quarter | EPS est | EPS rep | Surprise | Gap | T+1 move | Close loc | Pre-20d run-up | Vol x 20d | T+5 drift | T+10 drift |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2024-07-26 | Q1 FY2025 | 10.58 | 12.12 | **+14.6%** | +2.59% | **+5.39%** | 0.69 | +15.8% | 4.27x | −1.71% | +2.33% |
| 2024-10-25 | Q2 FY2025 | 12.84 | 14.09 | **+9.7%** | +2.54% | −1.83% | 0.10 | −1.5% | 1.14x | +6.71% | +3.89% |
| 2025-01-31 | Q3 FY2025 | 12.82 | 13.71 | **+6.9%** | −0.80% | −2.77% | 0.46 | −20.2% | 0.93x | +4.50% | −2.80% |
| 2025-08-13 | Q1 FY2026 | 14.40 | 14.14 | −1.8% | +0.72% | +0.43% | 0.51 | −7.7% | 2.45x | +0.29% | −7.33% |
| 2025-11-04 | Q2 FY2026 | 13.20 | 13.63 | **+3.2%** | −0.66% | **+2.24%** | 0.61 | +3.2% | 3.00x | +0.89% | +0.38% |
| 2026-01-23 | Q3 FY2026 | 14.00 | 13.62 | −2.7% | −1.67% | −5.06% | 0.33 | −12.5% | 3.61x | +1.42% | +9.52% |
| 2026-05-11 | Q4 FY2026 | 13.80 | 14.40 | **+4.3%** | −1.49% | −3.16% | 0.10 | +23.5% | 1.05x | −5.23% | −2.25% |
| 2026-07-30 | Q1 FY2027 | 15.90 | 16.34 | **+2.8%** | +0.92% | +0.58% | 0.29 | −1.4% | 0.45x | −8.93% | −7.41% |

**Pending print (not in the study):** yfinance shows a Fri 2026-11-06 event — est 17.00 vs reported 16.25, **−4.41% surprise** — but its T+1 session (Mon 2026-11-09) is not yet in the data, so it cannot be scored and is excluded above.

## 2. Aggregate reaction statistics (8 events)

| Metric | Value |
|---|---|
| Beat rate | **75%** (6 beats / 2 misses) |
| Avg EPS surprise | **+4.6%** |
| Avg T+1 move — all events | **−0.52%** |
| Avg T+1 move — beats | **+0.07%** (essentially flat) |
| Avg T+1 move — misses | **−2.31%** |
| **Beat-and-fade rate** | **50%** — 3 of 6 beats closed lower on T+1 |
| Avg gap / avg intraday | **+0.27% / −0.80%** (gaps are given back intraday) |
| Avg pre-20d run-up — beats | **+3.2%** ; — misses | −10.1% |
| Avg T+5 drift — beats | −0.6% ; T+10 — beats | −1.0% (no reliable post-earnings drift) |
| Max up / max down | **+5.39%** (Q1 FY2025) / **−5.06%** (Q3 FY2026) |
| Mean |T+1| / Median |T+1| | **±2.68% / ±2.50%** |
| IQR |T+1| / Worst case | ±1.52%–±3.64% / ±5.39% |

**Reading:** NUVAMA beats earnings most of the time, but the market does not reward it — beats average a flat +0.07% on T+1 and half of them close red. Close location on beats averages ≈0.37 (lower-third territory: 0.69, 0.10, 0.46, 0.61, 0.10, 0.29). Gaps are typically sold intraday (avg intraday −0.80%), and there is no tradeable T+5/T+10 drift on beats. Misses sell off (−2.3% avg T+1) but one of two bounced strongly by T+10 (+9.5% after Q3 FY2026), so post-earnings price action is inconsistent.

## 3. Pre-earnings run-up (20 days before each event) and positioning implications

| Event | Pre-20d run-up | T+1 move | Reading |
|---|---|---|---|
| Q1 FY2025 | +15.8% | +5.39% | Ran into the print, still gapped and ran — largest positive reaction of the set. |
| Q2 FY2025 | −1.5% | −1.83% | Beat but faded to the day's low (close loc 0.10). |
| Q3 FY2025 | −20.2% | −2.77% | Beaten down into the print; still sold on the beat. |
| Q1 FY2026 | −7.7% | +0.43% | Miss; stock meekly bid. |
| Q2 FY2026 | +3.2% | +2.24% | Modest run-up; beat held and closed well (0.61). |
| Q3 FY2026 | −12.5% | −5.06% | Miss; sold off on volume (3.61x). |
| Q4 FY2026 | **+23.5%** | **−3.16%** | Biggest pre-run of the set; classic beat-and-fade, closed at the low (0.10), then drifted −5.2% over T+5. |
| Q1 FY2027 | −1.4% | +0.58% | Small beat, thin volume (0.45x), then drifted −8.9% over T+5. |

**Implication:** elevated pre-event positioning is a risk factor, not a support. The two largest pre-runs (+15.8%, +23.5%) preceded the two worst close-locations on beats (0.69 excepted, then 0.10 twice), and Q4 FY2026 shows the clearest pattern: run up +23.5%, beat +4.3%, gap down, close at low, extend lower. Beaten-down prints (pre-20d < −7%) did not reliably bounce either. There is no clean "run-up predicts hold" rule; the safer read is that the bar gets priced in and good news is frequently sold.

## 4. Price action now (as of close, 2026-11-06)

**Trend / range**
- 1-year change: **+29.6%** (₹1,426.50 on 2025-11-03 → ₹1,848.10).
- 52-week high **₹2,066.0** (Jul 2026); 52-week low **₹1,096.9** (Mar 2026).
- Drawdown from high: **−10.5%**; gain from low: **+68.5%**.
- Structure: strong uptrend Mar→Jul 2026 (low → high), then range-bound since mid-August. Lower highs since July (consolidation top ≈₹1,936 vs peak ₹2,066); higher lows vs March (consolidation floor ≈₹1,595 vs ₹1,097).

**Key levels**
- Resistance: 20-day / 60-day high **₹1,936** (pattern engine's consolidation upper line; also the +2× expected level ≈ ₹1,947).
- Support: 20-day / 60-day low **₹1,595** (consolidation lower line).
- ±1× expected move around the close: **₹1,799 – ₹1,898**; ±2×: **₹1,749 – ₹1,947**.
- Longer-term trend lines from the engine: support ₹947→₹1,110 (Apr 2025–Apr 2026, 4 touches, 0 violations); resistance ₹1,702→₹2,066 (Jun–Jul 2026, 3 touches, 0 violations) — broken down from.

**Moving averages and momentum**
- SMA20 ₹1,759 · SMA50 ₹1,752 · SMA100 ₹1,772 · SMA200 ₹1,563 — price sits above all four; SMA20 ≈ SMA50 (consolidation), ≈+18% above SMA200.
- RSI(14) **59.0** — neutral-to-firm, not overbought.
- MACD **28.8** / signal **11.3**, histogram **+17.5** — bullish momentum intact.
- ADX(14) **17.1**, +DI **24.9**, −DI **17.8** — weak trend strength (ADX < 20), slight +DI edge → choppy/range-bound rather than trending.
- Bollinger bands: **₹1,610 – ₹1,907**; ATR(14) ≈ ₹77 (**±4.2%** of price).

**Recent volume behaviour**
- Last close ₹1,848.1 on **469,754** shares = **1.48×** the 20-day average; the Nov 6 session was a down day (−1.35%) on elevated volume after rejection at the consolidation top.
- Last 5 sessions: Nov 2 +4.0% (258k), Nov 3 +3.4% (389k), Nov 4 −1.1% (339k), Nov 5 +1.5% to 1873 (intraday high 1936 = resistance touch, 192k), Nov 6 −1.35% (470k, 1.48x). Rally into the top of the range, then rejection on rising volume.
- Reaction days in the earnings study often traded 2–4× average volume (4.27x, 3.61x, 3.00x, 2.45x), so 1.48x is modest by event standards.

## 5. What the local pattern engine currently says (NSE daily, server data)

**1D consolidation — status: failed, direction: neutral, quality: textbook, confidence 82.9%**
- Range **₹1,595 – ₹1,936**, drawn 2026-08-11 → 2026-11-05 (86 base days, range ≈19.5%).
- Current range position **≈74%** — trading near the top of the box, not a breakout.
- Volume-confirmed; last close ₹1,848.1 is inside the box, below resistance ₹1,936 and above −1× expected ₹1,799.

**Other engine output (aggregated across timeframes): 4 patterns total — 2 consolidations, 1 head-and-shoulders, 1 triple-bottom.**
- A **1h triple bottom** (bullish, confidence 86.3%) was confirmed on 2026-10-05 with lows ≈1750/1740/1755 and neckline ≈1762 — that setup has since played out to the upside (price now ≈₹1,848).

**Engine bottom line:** no actionable breakout; the 1D consolidation is marked failed/neutral with price at the top of its range — consistent with "wait for the break with volume" rather than anticipating one.

## 6. What history says (not investment advice)

- **Beat-and-fade stock:** 75% beat rate but beats average **+0.07%** on T+1 and **50% of beats close lower**. Good news is frequently sold; the multiple does not auto-re-rate on the print.
- **Gaps don't tend to hold:** average intraday on event days is **−0.80%** and beats close at ≈0.37 location on average. A gap-up open should not be chased; the close location is the cleaner tell.
- **Pre-event run-ups raise the bar:** the two largest pre-runs (+15.8%, +23.5%) ended in faded or sold-into beats. Elevated positioning into the print is a warning, not a tailwind.
- **No reliable post-earnings drift:** beats drift slightly negative over T+5/T+10 (−0.6% / −1.0%); misses are inconsistent (one bounced +9.5% by T+10). This is a 1–3 day reaction stock, not a hold-through-drift stock.
- **Expected move context:** mean |T+1| is **±2.68%** (median ±2.50%, worst ±5.39%) versus ATR ±4.2% — size for a ±3–5% gap, not the intraday range.
- **Now:** the stock is in a ₹1,595–₹1,936 consolidation near the top, above its 200-DMA but with weak trend strength (ADX 17.1). Recent action = rally into resistance, rejection on 1.48× volume.

**Bottom line:** history says NUVAMA tends to **sell EPS beats** and **hold/fade gaps** rather than gap-and-go, with no dependable T+5/T+10 drift. If trading around the next print, the evidence favors waiting for the first close (close location and volume confirmation) over buying the opening gap, and sizing for the gap, not the day's range. Confirm the board-meeting date and consensus from the BSE/NSE filing before acting.

---

## Appendix — data gaps and methodology notes

1. **Next event not announced** — vendor calendar has no earnings date; no EPS/revenue consensus (eps_avg null). Next print date/consensus must come from the BSE/NSE filing.
2. **ROE not available** from yfinance; debt-to-equity ≈2.8x as reported (single vendor, treat as indicative). Trailing P/E ≈30.4x, forward P/E ≈22.1x, market cap ≈₹34,107 cr, 9 analysts, mean target ≈₹2,038 (range 1800–2250).
3. **Options data unavailable** — yfinance option chain returned empty for `NUVAMA.NS`; Upstox market-data endpoints (candles/LTP) do not cover options, so no implied move / IV / ATM straddle read could be produced.
4. **Latest print pending** — the 2026-11-06 result (est 17.00 vs reported 16.25, −4.41%) has no observable T+1 session yet; excluded from the 8-event statistics.
5. **Earnings history depth** — yfinance covers 2024-07 → 2026-11 (9 prints), which is effectively NuvAMA's entire public listing history on NSE; nothing older is missing from the vendor feed.
6. **Quality-of-earnings lines** (tax rate, other income, segment mix, CFO/EBITDA, FII/DII holding, futures OI, delivery %) were not pulled from any read-only source in this session — see the pre-event checklist in the skill's `references/earnings-play-checklist.md`.
7. All prices/volumes are NSE daily closes as labeled by the Upstox feed (end-of-day candle timestamps); percentages computed from the raw OHLCV. EPS surprise figures are yfinance's own (vendor consensus), not exchange-published.

---
*Artifacts produced this session: `reports/earnings/NUVAMA/NUVAMA_earnings_history.md`, `_earnings_events.csv`, `_earnings_history.json` (skill output, untouched) and this file (`NUVAMA_historical_earnings.md`, overwritten in place).*

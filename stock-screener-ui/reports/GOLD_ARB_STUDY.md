# Gold Arbitrage / Relative-Value Study

**Run:** 24-Sep-2026 18:05:39 IST
**Reproducible script:** [`scripts/gold_arb_study.py`](../scripts/gold_arb_study.py)
**Command used:**

```bash
.venv/bin/python scripts/gold_arb_study.py \
  --end 2026-09-23 \
  --intraday-days 30 \
  --daily-days 365 \
  --notional-per-leg 150000 \
  --future-expiry 30-Sep-2026
```

## Executive verdict

**No real, executable gold arbitrage or validated retail relative-value edge was found after costs.**

There is an important distinction between a *raw spread screen* and a trade:

- Six ETF-versus-`GOLD10G` residual screens have a 95th-percentile deviation larger than the modeled cost, by **3.17x–3.85x**. Those are real observations, not fabricated parity.
- Those residuals do **not** survive the executable next-session test. For every ETF, the feasible retail direction—long ETF and short the NSE future—had negative mean net P&L, negative cumulative P&L, and a hit rate from **0.0% to 20.0%** after the modeled round-trip cost.
- ETF-versus-ETF and ETF-versus-COMEX screens did not clear their cost hurdles at the 95th percentile.
- The India-versus-COMEX gap is a structural import-duty/GST/local-market wedge, not a free lunch. COMEX is also not an ordinary Indian-retail execution leg.

Thus, the honest answer is: **no tradeable edge after costs**. The ETF/future residuals are best described as carry, NAV, contract, tracking, and asynchronous-close statistical spreads—not arbitrage.

## 1. Data and exact windows

All figures in this report come from the run above and the sources in [S1]–[S10]. The script prints the same figures when rerun.

| Data | Source / exact range | Observations used |
|---|---|---:|
| Six NSE gold ETFs, 5-minute | Project `market_data.fetch_candles` where the current mapping exists; Upstox V3 direct instrument-key fallback for `AXISGOLD`; 25-Aug-2026 through 23-Sep-2026, NSE session bars only | 1,575 bars per ETF |
| Six NSE gold ETFs, daily | Same project/Upstox path; 23-Sep-2025 through 23-Sep-2026 | 248 daily bars per ETF |
| COMEX gold | `yfinance` `GC=F`, 5-minute and daily; same dates above | 5,719 5-minute; 252 daily |
| USD/INR | `yfinance` `INR=X`, 5-minute and daily; same dates above | 1,928 5-minute; 260 daily |
| NSE gold future | Official NSE `GOLD10G` 30-Sep-2026 contract, identifier `FUTBLNGOLD10G30-09-2026XX0.0000`; daily history 26-Aug-2026 through 23-Sep-2026 | 21 traded daily rows |
| NSE Indian gold spot | Official NSE `GOLD1G` historical spot endpoint; daily window above | 238 dates common with COMEX and FX |
| NSE future order book | Official NSE live bullion quote/depth snapshot, 24-Sep-2026 18:04:20 IST | One two-sided snapshot |
| Local instrument database | Read-only SQLite URI; no database writes | `NSE_COM=37,807`; `MCX=0` |

The six ETF symbols and DB keys were:

- `AXISGOLD` — `NSE_EQ|INF846K01W80`
- `GOLDBEES` — `NSE_EQ|INF204KB17I5`
- `GOLDIETF` — `NSE_EQ|INF109KC1NT3`
- `HDFCGOLD` — `NSE_EQ|INF179KC1981`
- `QGOLDHALF` — `NSE_EQ|INF082J01408`
- `SETFGOLD` — `NSE_EQ|INF200KA16D8`

`AXISGOLD` is no longer present in the current Upstox symbol cache, so the project lookup printed a missing-symbol message and the script used its DB instrument key directly. The other five used `market_data.fetch_candles`.

### NSE commodity-data limitation

The project DB has **zero MCX rows**. This is not an inference from a missing API response: the read-only query returned `MCX=0`. Therefore:

- No MCX gold future was backtested.
- No MCX option chain or MCX historical series was inferred.
- The classic MCX contract is a material missing candidate, not a zero-return observation.

The DB does contain NSE commodity rows, including the user-supplied `NSE_COM|127514` option and multiple `GOLD FUT` rows. Its `GOLD10G` rows are `NSE_COM|22=GOLD10G`, `NSE_COM|124953=GOLD10G FUT 29 MAY 26`, `NSE_COM|121852=GOLD10G FUT 30 JUN 26`, and `NSE_COM|121663=GOLD10G FUT 31 JUL 26`; the September contract used below is absent. However, direct Upstox historical probes returned zero candles for all of these:

```text
NSE_COM|134849 = 0 candles
NSE_COM|127514 = 0 candles
NSE_COM|22     = 0 candles
```

The active `GOLD10G` September contract used below is available from NSE's official public historical endpoint, but it is not present as a current contract in the May-2026 DB snapshot. This is why the report does not claim a complete NSE/MCX options study.

## 2. Method

### ETF versus ETF

For each of the 15 ETF pairs:

1. Join the real 5-minute closes during 09:15–15:30 IST.
2. Form `log(price_A / price_B)`.
3. Use the **full-sample median log ratio** as the in-sample center.
4. Report the 95th percentile and maximum absolute deviation from that center in bps.
5. Count threshold episodes only after the deviation exceeds total modeled cost, with a **30-minute cooldown** so adjacent 5-minute bars are not counted as independent opportunities.
6. Report both 5-minute return correlation and one-year daily return correlation.

This is a normalized ratio/return study, not a claim that every ETF unit represents the same number of grams. ETF units, NAV, cash components, expense ratios, and tracking mechanisms differ.

### ETF versus NSE future

The NSE contract is quoted per **10 grams** under the NSE bullion specification. The script converts its close to `₹/gram` by dividing by 10 for the basis check. For the ETF/future screen, it compares returns rather than dividing ETF unit prices by an assumed gram amount.

For each ETF:

- Fit an in-sample beta of ETF daily log returns on `GOLD10G` daily log returns.
- Measure the absolute residual in bps.
- Compare its 95th percentile with the full round-trip cost.
- For the executable event test, signal at day `t` close and enter at day `t+1` open, exit at day `t+1` close.
- Test only the ordinary-retail direction: long ETF, short NSE future. A positive residual would require shorting the ETF; that direction is not assumed to be available or borrowable.
- Subtract the full modeled pair cost on every event.

This next-open test is deliberately conservative about signal timing: it does not use the entry day's close to decide whether to enter.

### India versus COMEX

The requested reference is:

```text
COMEX implied INR/g = GC=F (USD/oz) × INR=X (₹/USD) / 32.1507
```

The script uses 5-minute, no-lookahead `merge_asof` alignment: the latest GC/FX bar at or before each NSE bar, with a five-minute tolerance. It resets returns at each NSE session, so an overnight COMEX move is not mislabeled as an Indian-session arbitrage.

For the structural domestic spot comparison, the script uses official NSE `GOLD1G` spot rather than pretending that every ETF market price is a clean ₹/gram quote:

```text
basis bps = (NSE GOLD1G spot / COMEX implied INR per gram − 1) × 10,000
```

The ETF-versus-COMEX table remains a return-residual screen because ETF market prices can contain NAV, cash, expense, and tracking effects.

## 3. Cost model

The default is **₹150,000 equal notional per leg**, approximately one current NSE `GOLD10G` contract. All bps are expressed per one-leg notional; a pair round trip trades two legs.

These are discount-broker intraday assumptions, not universal broker quotes. The script makes the notional an explicit CLI argument.

### One ETF leg, buy plus sell

| Component | Calculation | ₹ per ETF leg | bps |
|---|---:|---:|---:|
| Brokerage | 2 × min(0.03% × ₹150,000, ₹20) | ₹40.00 | 2.667 |
| NSE cash exchange charge | 2 × 0.00307% × ₹150,000 | ₹9.21 | 0.614 |
| SEBI turnover | 2 × 0.0001% × ₹150,000 | ₹0.30 | 0.020 |
| STT | Gold ETFs are exempt | ₹0.00 | 0.000 |
| Stamp duty | 0.003% buyer, intraday/non-delivery | ₹4.50 | 0.300 |
| GST | 18% × (brokerage + exchange + SEBI) | ₹8.91 | 0.594 |
| **Total** |  | **₹62.92** | **4.19** |

### One NSE gold-future leg, buy plus sell

| Component | Calculation | ₹ per future leg | bps |
|---|---:|---:|---:|
| Brokerage | 2 × min(0.03% × ₹150,000, ₹20) | ₹40.00 | 2.667 |
| NSE commodity exchange charge | 2 × 0.0001% × ₹150,000 | ₹0.30 | 0.020 |
| SEBI turnover | 2 × 0.0001% × ₹150,000 | ₹0.30 | 0.020 |
| CTT | 0.01% non-agri seller | ₹15.00 | 1.000 |
| Stamp duty | 0.002% buyer | ₹3.00 | 0.200 |
| GST | 18% × (brokerage + exchange + SEBI) | ₹7.31 | 0.488 |
| **Total** |  | **₹65.91** | **4.39** |

The cash exchange rate of 0.00307% is the NSE total transaction/IPFT outflow effective 1-Mar-2026 under FA73061. Gold-ETF STT exemption and the broker-specific brokerage/CTT assumptions are cited in [S7]–[S9]. Gold ETF transactions do not attract ordinary equity STT; the NSE commodity future uses CTT rather than equity STT.

If a position is held overnight and delivery stamp duty applies instead of the intraday rate, the ETF-pair cost rises by approximately **2.4 bps** for two ETF legs. That would only worsen the ETF/ETF conclusions.

### Spread and impact inputs

The script does not assume a one-penny ETF spread. It measures the median 5-minute high-low range from real OHLC bars and charges it twice per leg (entry and exit). This is a conservative bar-level **spread-plus-impact proxy**, not a quoted bid/ask spread.

| Instrument | Measured proxy | Source / meaning |
|---|---:|---|
| AXISGOLD | 9.40 bps | Median 5-minute high-low range |
| GOLDBEES | 10.22 bps | Median 5-minute high-low range |
| GOLDIETF | 9.95 bps | Median 5-minute high-low range |
| HDFCGOLD | 9.23 bps | Median 5-minute high-low range |
| QGOLDHALF | 6.27 bps | Median 5-minute high-low range |
| SETFGOLD | 9.33 bps | Median 5-minute high-low range |
| NSE GOLD10G | 21.63 bps | Actual live best bid/ask spread snapshot |
| GC=F | 8.76 bps | Median aligned 5-minute high-low proxy |
| INR=X | 2.33 bps | Median aligned 5-minute high-low proxy |

The NSE future live order book at 18:04:20 IST showed:

```text
best bid 150,522 × 1 lot
best ask 150,848 × 1 lot
spread 21.63 bps
day volume 42 contracts
open interest 214 contracts
```

Only one lot was shown at the best bid and ask. Impact beyond one lot is not observable from this snapshot, so the one-contract test is the most defensible size-specific interpretation. The NSE daily high-low proxy was **148.69 bps**, but that is daily trading range, not a quoted spread, and was not used as the current execution spread.

As a deliberately conservative sensitivity, replacing the 21.63-bps live future spread with the 148.69-bps daily high-low proxy makes the ETF/future pair cost approximately **306.0 bps**. All six raw residual p95 values (164.5–199.4 bps) would then fail. This sensitivity is not presented as a quoted spread; it shows that the null result is not rescued by choosing a favorable current quote.

For COMEX, the modeled cost is an explicit **lower bound**: it includes the measured ETF/GC/FX bar ranges and Indian ETF statutory charges, but does not invent overseas broker, regulatory, clearing, FX funding, or transfer fees.

## 4. ETF versus ETF results

The measured deviation is `p95 / maximum` absolute bps from the full-sample median log-ratio center. `Independent opportunities` are threshold episodes with a 30-minute cooldown.

| Pair | Relationship (ρ5m; ρ1d) | Measured deviation bps | Round-trip cost bps | p95 / cost | Independent opportunities | Verdict |
|---|---:|---:|---:|---:|---:|---|
| AXISGOLD/GOLDBEES | 0.8722; 0.9905 | 28.3 / 51.7 | 47.6 | 0.59x | 1 | **FAIL** |
| AXISGOLD/GOLDIETF | 0.8439; 0.9800 | 20.5 / 40.3 | 47.1 | 0.44x | 0 | **FAIL** |
| AXISGOLD/HDFCGOLD | 0.8452; 0.9862 | 35.7 / 62.7 | 45.6 | 0.78x | 1 | **FAIL** |
| AXISGOLD/QGOLDHALF | 0.6635; 0.9771 | 37.0 / 68.2 | 39.7 | 0.93x | 12 | **FAIL** |
| AXISGOLD/SETFGOLD | 0.8406; 0.9880 | 30.6 / 52.1 | 45.9 | 0.67x | 2 | **FAIL** |
| GOLDBEES/GOLDIETF | 0.9148; 0.9892 | 10.6 / 23.8 | 48.7 | 0.22x | 0 | **FAIL** |
| GOLDBEES/HDFCGOLD | 0.9071; 0.9960 | 11.0 / 27.2 | 47.3 | 0.23x | 0 | **FAIL** |
| GOLDBEES/QGOLDHALF | 0.6603; 0.9892 | 17.4 / 52.9 | 41.4 | 0.42x | 3 | **FAIL** |
| GOLDBEES/SETFGOLD | 0.9191; 0.9931 | 5.8 / 24.7 | 47.5 | 0.12x | 0 | **FAIL** |
| GOLDIETF/HDFCGOLD | 0.8797; 0.9881 | 19.0 / 41.3 | 46.7 | 0.41x | 0 | **FAIL** |
| GOLDIETF/QGOLDHALF | 0.6521; 0.9844 | 21.5 / 60.5 | 40.8 | 0.53x | 4 | **FAIL** |
| GOLDIETF/SETFGOLD | 0.8872; 0.9879 | 11.5 / 35.6 | 47.0 | 0.24x | 0 | **FAIL** |
| HDFCGOLD/QGOLDHALF | 0.6545; 0.9844 | 18.4 / 48.2 | 39.4 | 0.47x | 1 | **FAIL** |
| HDFCGOLD/SETFGOLD | 0.9037; 0.9883 | 11.7 / 19.9 | 45.5 | 0.26x | 0 | **FAIL** |
| QGOLDHALF/SETFGOLD | 0.6542; 0.9887 | 17.6 / 53.1 | 39.6 | 0.45x | 2 | **FAIL** |

No ETF/ETF pair has a 95th-percentile deviation above its round-trip cost. The largest p95/cost ratio is only **0.93x** (`AXISGOLD/QGOLDHALF`). The `QGOLDHALF` pairs have lower 5-minute correlation because its unit/NAV structure differs, but that does not turn the ratio difference into free convergence.

The script observed a 100% median 30-minute direction-reversion rate among the few cost-threshold episodes. This is **not** a profitability claim: the episodes are defined using an in-sample center, are few, and do not cover the full cost hurdle at p95. Overlapping 5-minute observations also inflate apparent significance.

### ETF/ETF tradeability

An equal-risk ETF/ETF trade normally requires buying one ETF and shorting the other. Indian spot short selling is intraday and borrow/eligibility dependent; it is not a frictionless, universally available ETF short. Therefore even a cost-passing ratio would be a statistical relative-value trade, not a pure arbitrage. Here none passed the robust p95/cost rule.

## 5. ETF versus NSE `GOLD10G` future

The raw residual screen is unusually large. The following table reports that screen first, then the executable next-open result. A `COST-PASS*` label means only that the in-sample p95 residual exceeds cost; it is **not** a validated trade.

The `GOLD10G` future's official NSE basis versus official NSE `GOLD1G` spot over the same available daily dates was:

- **20** common observations.
- Median basis: **10.0 bps**.
- 5th percentile: **−92.1 bps**.
- 95th percentile: **141.3 bps**.
- Median annualized log carry: **340.9 bps**.

This is a small, noisy near-expiry basis around a large annualized carry figure; it is not a risk-free 340.9-bps annual return. It includes contract/settlement differences, timing, financing, storage, duties, and liquidity.

| Pair | Relationship ρ1d | Residual p95 / max bps | Cost bps | p95 / cost | Raw independent residual episodes | Executable next-open events | Next-open net result |
|---|---:|---:|---:|---:|---:|---:|---:|
| AXISGOLD/GOLD10G | 0.5830 | 199.4 / 204.9 | 51.9 | 3.85x | 14 | 7 | **−68.6 bps/event; 14.3% hit; −4.71% cumulative** |
| GOLDBEES/GOLD10G | 0.5833 | 181.4 / 188.7 | 51.9 | 3.50x | 11 | 6 | **−57.5 bps/event; 16.7% hit; −3.40% cumulative** |
| GOLDIETF/GOLD10G | 0.5788 | 195.2 / 199.8 | 51.9 | 3.76x | 12 | 7 | **−87.6 bps/event; 14.3% hit; −5.99% cumulative** |
| HDFCGOLD/GOLD10G | 0.5656 | 176.0 / 187.6 | 51.9 | 3.39x | 11 | 6 | **−142.4 bps/event; 0.0% hit; −8.28% cumulative** |
| QGOLDHALF/GOLD10G | 0.6159 | 164.5 / 171.2 | 51.9 | 3.17x | 10 | 5 | **−48.5 bps/event; 20.0% hit; −2.40% cumulative** |
| SETFGOLD/GOLD10G | 0.5810 | 178.0 / 189.0 | 51.9 | 3.43x | 11 | 6 | **−113.2 bps/event; 16.7% hit; −6.65% cumulative** |

**Interpretation:** the raw residuals clear cost, but the next-session open-to-close test does not. This is precisely why correlation, a p95 spread, or a threshold count is not enough to call an arbitrage. The result is consistent with a persistent ETF/NAV/contract mismatch, different close and settlement mechanics, and a short illiquid future rather than a converging trade.

The NSE traditional 1-kg `GOLD` 05-Oct-2026 contract showed **zero volume and zero open interest** in the live snapshot, so it was not used as a tradable substitute. The 10-gram contract was the only live/traded NSE bullion future found by the script.

## 6. ETF versus COMEX and USD/INR

The COMEX comparison uses `GC=F × INR=X / 32.1507`, with no import-duty adjustment added to the formula. The domestic NSE spot comparison below shows the actual structural wedge separately.

There were **1,400 common 5-minute return bars** for each ETF/COMEX screen. The measured deviation is the p95/max absolute residual of ETF log returns versus beta-scaled COMEX-implied log returns.

| Pair | Relationship ρ5m | Measured deviation bps | Lower-bound cost bps | p95 / cost | Independent opportunities | Verdict |
|---|---:|---:|---:|---:|---:|---|
| AXISGOLD/GC=F × INR=X | 0.6343 | 11.6 / 72.4 | 45.2 | 0.26x | 2 | **FAIL** |
| GOLDBEES/GC=F × INR=X | 0.6936 | 8.8 / 63.6 | 46.8 | 0.19x | 2 | **FAIL** |
| GOLDIETF/GC=F × INR=X | 0.6861 | 9.3 / 62.9 | 46.3 | 0.20x | 2 | **FAIL** |
| HDFCGOLD/GC=F × INR=X | 0.6756 | 9.2 / 65.2 | 44.8 | 0.21x | 2 | **FAIL** |
| QGOLDHALF/GC=F × INR=X | 0.4518 | 12.8 / 53.4 | 38.9 | 0.33x | 3 | **FAIL** |
| SETFGOLD/GC=F × INR=X | 0.6719 | 9.2 / 67.6 | 45.0 | 0.20x | 2 | **FAIL** |

All six fail even against a lower-bound cost. In addition, a standard Indian retail account cannot execute the COMEX and USD/INR legs as assumed. The conclusion is therefore stronger than “the spread was too small”: the candidate is structurally inaccessible as a retail arbitrage.

## 7. Structural India/COMEX and triangular tests

### Official NSE spot versus COMEX implied price

The official NSE `GOLD1G` spot is the appropriate domestic spot reference for the duty wedge. NSE's bullion specification describes its price quote as inclusive of import/customs taxes and levies but excluding GST; that is a source of a persistent domestic wedge, not a temporary mispricing. The raw Indian premium over COMEX implied INR/g was:

- Median: **993.6 bps**.
- 5th percentile: **743.2 bps**.
- 95th percentile: **1,860.4 bps**.
- Standard deviation: **412.1 bps**.
- **238** common daily observations.

The 95th-percentile deviation from the full-sample median basis was **866.8 bps** (maximum **1,310.4 bps**). This looks large relative to a 46.8-bps GOLDBEES/GC-FX lower-bound proxy cost, but the spot leg is not an independently tradable order book. The wedge is precisely the import-duty/GST/local-market structure one should expect to persist; it is not a convergence deviation.

| Reference pair | Relationship | Measured deviation bps | Cost shown | Independent threshold episodes | Verdict |
|---|---:|---:|---:|---:|---|
| NSE `GOLD1G` spot / `GC=F × INR=X` | ρ1d = 0.4930 | 866.8 / 1,310.4 | 46.8 bps ETF/GC-FX proxy | 176* | **STRUCTURAL** |

\*The 176 count is a 100-bps daily-threshold diagnostic with a one-day cooldown, not 176 executable trades. The NSE spot reference itself is not an order-book leg.

The low daily relationship and the large raw basis also reflect asynchronous closes: COMEX is nearly 24-hour, while NSE cash trading is 09:15–15:30 IST. The 5-minute study resets returns at each NSE session specifically to avoid treating an overnight gap as a same-session trade.

### NSE spot / NSE future / COMEX triangle

The triangle used 19 common daily dates. The residual was the in-sample median-centered log difference between the NSE future per gram and the COMEX implied INR/g:

- p95 deviation: **182.4 bps**.
- Maximum deviation: **219.0 bps**.
- Independent threshold episodes: **2**.
- Lower-bound future-plus-COMEX/FX cost: **69.8 bps**.

| Triangle | Relationship | Measured deviation bps | Cost bps | Independent opportunities | Verdict |
|---|---:|---:|---:|---:|---|
| NSE spot / `GOLD10G` future / COMEX × FX | 19 common daily dates | 182.4 / 219.0 | 69.8 lower bound | 2 | **STRUCTURAL** |

The triangle does not survive as a parity trade: one leg is a reference spot, the NSE future is near expiry and thin, COMEX/FX hours differ, and the India price includes duties/taxes. The two threshold episodes are not independent arbitrage opportunities.

## 8. What is arbitrage versus what is only a spread?

| Candidate | Classification | Reason |
|---|---|---|
| ETF versus ETF | **Statistical relative-value only** | Different unit/NAV/expense/tracking structures; no p95 cost clearance; ETF short access/borrow is not frictionless |
| ETF versus NSE future | **Statistical carry/NAV spread** | Raw residual clears cost, but every executable next-open event loses after cost; future is thin and near expiry |
| Indian spot/ETF versus COMEX | **Structural spread** | Import duty, GST, local premium, market hours, taxes, and inaccessible execution |
| NSE spot/future/COMEX triangle | **Structural carry spread** | Reference spot, asynchronous hours, near-expiry contract, no parity convergence |
| MCX gold | **Untested** | Zero MCX rows in the project DB; no honest data-based verdict possible |

## 9. Limitations and confidence

1. **Short sample:** only 21 traded NSE future rows and 20 future/spot basis rows. There is no meaningful independent out-of-sample period.
2. **In-sample centers:** ETF ratio medians, residual betas, structural basis median, and triangle center all use the observed sample. No claim of validation is made.
3. **Overlapping observations:** 1,400 common 5-minute return bars are not 1,400 independent trials. Episode counts use a 30-minute cooldown, but dependence remains.
4. **No historical order-book depth:** ETF spreads are OHLC high-low proxies. NSE future spread is one live snapshot, not a historical depth series.
5. **COMEX costs are incomplete by design:** no overseas broker, clearing, regulatory, FX funding, or transfer fees were invented. The reported COMEX costs are lower bounds.
6. **MCX blocker:** zero MCX instruments in the DB is the largest data limitation. No MCX conclusion is made.
7. **ETF shorting:** standard retail execution does not provide a frictionless, universally available overnight ETF short. The executable backtest intentionally uses only long ETF/short NSE future.

**Confidence:** moderate that no robust ETF/ETF or ETF/NSE-future edge is demonstrated in this sample; lower for the COMEX conclusion because that leg is inaccessible and incompletely costed. The strongest supported statement is the null result for the executable Indian-instrument setup, not a universal claim that gold markets never contain relative-value opportunities.

## Sources

- **[S1] Reproducible run:** `scripts/gold_arb_study.py`, run command at the top of this report. The script prints data counts, ranges, cost arithmetic, episode counts, and the next-open event backtest.
- **[S2] Upstox V3 historical candles:** `https://api.upstox.com/v3/historical-candle/`; Indian ETF data were obtained through the project fetcher/direct-key path.
- **[S3] yfinance:** `https://github.com/ranaroussi/yfinance`; symbols `GC=F` and `INR=X`. `XAUUSD=X` was not used.
- **[S4] NSE historical commodity derivatives:** `https://www.nseindia.com/api/historicalOR/com/derivatives` (official `GOLD10G` 30-Sep-2026 identifier and daily rows).
- **[S5] NSE live bullion quote/depth:** `https://www.nseindia.com/api/quotes-commodity-derivatives-main` (best bid/ask snapshot used for the 21.63-bps future spread).
- **[S6] NSE historical spot:** `https://www.nseindia.com/api/historical-spot-price` (official `GOLD1G` reference prices).
- **[S7] NSE transaction charges:** [FA73061](https://nsearchives.nseindia.com/content/circulars/FA73061.pdf), effective 1-Mar-2026; NSE total cash-market outflow 0.00307% per side.
- **[S8] NSE statutory charges:** [SEBI turnover fees, STT, stamp duty and other levies](https://www.nseindia.com/static/invest/first-time-investor-sebi-turnover-fees-stt-other-levies) and [stamp duty](https://www.nseindia.com/static/invest/first-time-investor-stamp-duty-charges-taxes).
- **[S9] Broker reference for the explicit default assumptions:** [Zerodha charges](https://zerodha.com/charges/) (brokerage, NSE commodity transaction charge, CTT, GST, and stamp examples).
- **[S10] Gold-ETF STT exemption and NSE contract details:** [gold-ETF STT reference](https://support.zerodha.com/category/account-opening/resident-individual/ri-charges/articles/stt-etfs), [NSE bullion contract specifications](https://www.nseindia.com/static/products-services/commodity-derivatives-contract-specifications-bullion), and [NSE intraday short-selling reference](https://zerodha.com/varsity/chapter/shorting/).

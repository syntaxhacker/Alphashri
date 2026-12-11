# NSE Bulk/Block Deals — forward-move EDA (2026-09-30)

*Generated 2026-10-01 02:21 IST · window **2026-09-17 → 2026-09-30** (10 sessions) · institutional threshold **₹20 Cr**.*

**This is a descriptive study of what already happened, not investment advice and not evidence of a tradable edge.**

## Headline

- Deals fetched: **866** deduped (from 783 raw rows; archive caps at ~70 rows/day → **partial coverage**).
- Events evaluated: **46** (BUY 38 · SELL 8).
- Unique symbols: **118** · unresolved by yfinance: **26**.
- Last available price session: **2026-09-30** (latest session close is an *intraday proxy* — daily bar not settled).

- Best BUY since deal: **AARTIPHARM** +12.68% (entry 2026-09-21) · worst: **AVALON** -8.93%.

## Method

1. **Deals** — NSE archive API, **day by day** (`from=D&to=D`), both `bulk_deals` and `block_deals`, for the last N weekdays. The latest session is topped up with the full `snapshot-capital-market-largedeal` list and `archives.nseindia.com/.../bulk.csv`.
2. **Normalize / dedupe** — one record per `(deal_date, symbol, client, side, qty, watp)` so a trade appearing in both the bulk and block feeds is counted once. `value_cr = qty × watp / 1e7`.
3. **Classify** — `india_board/scripts/bulk_deals.py::classify_client` (mutual_fund / insurance / pms / aif / fpi / trust / corporate / individual / unknown) and `_instrument_type` (equity / invit / etf).
4. **Prices** — `yfinance` daily bars for `<SYMBOL>.NS`; entry = **close on the deal date** (if the deal date has no bar, the next session is used and flagged). Benchmark = `^NSEI` over the *same* windows.
5. **Cohorts** — institutional BUY ≥ ₹20 Cr; large BUY ≥ ₹50 Cr (subset); institutional SELL ≥ ₹20 Cr (contrast). Only **equity** instruments (InvIT/ETF excluded).

### Data caveats (read before citing any number)

- **Archive cap:** the NSE archive endpoint returns at most ~70 rows per day, so the deal list is a **partial** view; the latest day is partially corrected by the snapshot/CSV supplement.
- **Deal date ≠ price-impact start:** disclosures are end-of-day and may lag the trade; the deal price (`watp`) can differ from the close.
- **Volumes/values are as disclosed** by NSE; no adjustment is applied.
- **Survivorship / listing:** newly listed or thinly traded names may lack 30 usable rows and are excluded (see `unresolved.csv`).
- **Current session close is a proxy:** the 2026-09-30 daily bar's `Close` was not yet settled in yfinance, so the **last intraday 5-minute close** of that session is used and marked `intraday_proxy`. It can differ slightly from the official close.
- **No advice / no edge claim.** Small samples dominate; every statistic prints its `n`.

## Cohort & value-bucket aggregates

Means/medians/excess with `n<20` are shown as **insufficient sample (n<20)**. Returns are in %; `excess` is the paired event return minus the NIFTY return over the *same* window.

| Scope | n | +1 mean | +2 mean | +5 mean | since mean | since median | since %pos | NIFTY since | since excess | mean vol_z |
|---|---|---|---|---|---|---|---|---|---|---|
| institutional_buy | 38 | +3.24% | +3.56% | insufficient sample (n<20) | +2.60% | +3.69% | 65.8% | -1.50% | +4.10% | 18.02 |
| large_buy (≥₹50 Cr BUY) | 29 | +2.46% | +3.37% | insufficient sample (n<20) | +1.62% | +1.71% | 58.6% | -1.64% | +3.26% | 22.08 |
| institutional_sell | 8 | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) | 75.0% | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) |
| BUY 20-50 Cr | 9 | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) | 88.9% | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) |
| BUY 50-100 Cr | 14 | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) | 57.1% | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) |
| BUY 100+ Cr | 15 | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) | 60.0% | insufficient sample (n<20) | insufficient sample (n<20) | insufficient sample (n<20) |

Horizon-level `n` (events with that many forward sessions elapsed):

| Scope | n(since) | n(+1) | n(+2) | n(+5) | scope n |
|---|---|---|---|---|---|
| institutional_buy | 38 | 35 | 23 | 9 | 38 |
| large_buy (≥₹50 Cr BUY) | 29 | 27 | 20 | 8 | 29 |
| institutional_sell | 8 | 8 | 6 | 0 | 8 |
| BUY 20-50 Cr | 9 | 8 | 3 | 1 | 9 |
| BUY 50-100 Cr | 14 | 13 | 10 | 4 | 14 |
| BUY 100+ Cr | 15 | 14 | 10 | 4 | 15 |

## Top events by deal value

| Date | Symbol | Client | Type | Side | ₹ Cr | Entry | Since | +1 | +2 | +5 | vol_z |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-09-29 | BSE | UTI MUTUAL FUND | mutual_fund | BUY | 868.14 | 2026-09-29 | -3.37% | -3.37% | – | – | 13.92 |
| 2026-09-29 | BSE | NIPPON INDIA MUTUAL FUND | mutual_fund | BUY | 809.46 | 2026-09-29 | -3.37% | -3.37% | – | – | 13.92 |
| 2026-09-29 | BSE | GOLDMAN SACHS INVESTMENTS  | fpi | SELL | 762.10 | 2026-09-29 | -3.37% | -3.37% | – | – | 13.92 |
| 2026-09-22 | RHIM | SBI MUTUAL FUND | mutual_fund | BUY | 600.00 | 2026-09-22 | +1.71% | +2.54% | +1.21% | +3.69% | 89.17 |
| 2026-09-24 | SEDEMAC | A91 EMERGING FUND II LLP | mutual_fund | SELL | 484.87 | 2026-09-24 | +5.32% | +3.96% | +7.07% | – | 5.46 |
| 2026-09-29 | AXISCADES | KOTAK MAHINDRA MUTUAL FUND | mutual_fund | BUY | 380.00 | 2026-09-29 | +7.92% | +7.92% | – | – | 5.88 |
| 2026-09-24 | SEDEMAC | GOVERNMENT OF SINGAPORE | fpi | BUY | 308.01 | 2026-09-24 | +5.32% | +3.96% | +7.07% | – | 5.46 |
| 2026-09-24 | SEDEMAC | XPONENTIA OPPORTUNITIES FU | mutual_fund | SELL | 298.72 | 2026-09-24 | +5.32% | +3.96% | +7.07% | – | 5.46 |
| 2026-09-18 | ENTERO | HDFC MUTUAL FUND | mutual_fund | BUY | 235.60 | 2026-09-18 | -1.45% | +3.65% | +6.32% | +5.17% | -0.40 |
| 2026-09-24 | SEDEMAC | INVESCO MUTUAL FUND | mutual_fund | BUY | 200.32 | 2026-09-24 | +5.32% | +3.96% | +7.07% | – | 5.46 |
| 2026-09-24 | SEDEMAC | SBI MUTUAL FUND | mutual_fund | BUY | 200.00 | 2026-09-24 | +5.32% | +3.96% | +7.07% | – | 5.46 |
| 2026-09-29 | AXISCADES | KOTAK MAHINDRA MUTUAL FUND | mutual_fund | BUY | 166.00 | 2026-09-29 | +7.92% | +7.92% | – | – | 5.88 |
| 2026-09-28 | CLEANMAX | ICICI PRUDENTIAL LIFE INSU | insurance | BUY | 143.71 | 2026-09-28 | -3.36% | +0.68% | -3.36% | – | 36.92 |
| 2026-09-30 | EBGNG | UNIFI CAPITAL PRIVATE LIMI | pms | BUY | 135.79 | 2026-09-30 | +0.00% | – | – | – | 0.10 |
| 2026-09-28 | ELECTCAST | BELGRAVE INVESTMENT FUND | mutual_fund | SELL | 133.74 | 2026-09-28 | +2.53% | +5.78% | +2.53% | – | 11.69 |
| 2026-09-24 | SEDEMAC | HDFC LIFE INSURANCE COMPAN | insurance | BUY | 121.00 | 2026-09-24 | +5.32% | +3.96% | +7.07% | – | 5.46 |
| 2026-09-29 | HONASA | SEQUOIA CAPITAL GLOBAL GRO | mutual_fund | SELL | 112.60 | 2026-09-29 | -2.33% | -2.33% | – | – | 66.29 |
| 2026-09-24 | SEDEMAC | HDFC LIFE INSURANCE COMPAN | insurance | SELL | 109.41 | 2026-09-24 | +5.32% | +3.96% | +7.07% | – | 5.46 |
| 2026-09-21 | ANURAS | 360 ONE PIPE FUND | mutual_fund | BUY | 104.85 | 2026-09-21 | +1.74% | +3.20% | +2.81% | +2.27% | 34.77 |
| 2026-09-28 | CLEANMAX | HSBC INDIA INFRASTRUCTURE  | mutual_fund | BUY | 101.53 | 2026-09-28 | -3.36% | +0.68% | -3.36% | – | 36.92 |
| 2026-09-22 | RHIM | BANDHAN MUTUAL FUND | mutual_fund | BUY | 100.00 | 2026-09-22 | +1.71% | +2.54% | +1.21% | +3.69% | 89.17 |
| 2026-09-28 | CLEANMAX | GOLDMAN SACHS INVESTMENTS  | fpi | BUY | 92.62 | 2026-09-28 | -3.36% | +0.68% | -3.36% | – | 36.92 |
| 2026-09-18 | AVALON | VANGUARD TOTAL INTERNATION | fpi | BUY | 90.14 | 2026-09-18 | -8.93% | -2.04% | -2.73% | -8.24% | 10.94 |
| 2026-09-24 | SEDEMAC | ADITYA BIRLA SUN LIFE MUTU | mutual_fund | BUY | 90.00 | 2026-09-24 | +5.32% | +3.96% | +7.07% | – | 5.46 |
| 2026-09-22 | RHIM | NIPPON INDIA MUTUAL FUND | mutual_fund | BUY | 89.88 | 2026-09-22 | +1.71% | +2.54% | +1.21% | +3.69% | 89.17 |
| 2026-09-18 | AVALON | VANGUARD EMERGING MARKETS  | fpi | BUY | 87.31 | 2026-09-18 | -8.93% | -2.04% | -2.73% | -8.24% | 10.94 |
| 2026-09-29 | HONASA | ICICI PRUDENTIAL LIFE INSU | insurance | BUY | 80.00 | 2026-09-29 | -2.33% | -2.33% | – | – | 66.29 |
| 2026-09-21 | AARTIPHARM | UNIFI CAPITAL PRIVATE LIMI | pms | BUY | 75.03 | 2026-09-21 | +12.68% | +4.41% | +11.06% | +7.98% | 5.19 |
| 2026-09-28 | ELECTCAST | BELGRAVE INVESTMENT FUND | mutual_fund | SELL | 73.41 | 2026-09-28 | +2.53% | +5.78% | +2.53% | – | 11.69 |
| 2026-09-24 | SEDEMAC | MONETARY AUTHORITY OF SING | fpi | BUY | 71.31 | 2026-09-24 | +5.32% | +3.96% | +7.07% | – | 5.46 |

*Showing top 30 of 46 events — full list in `events.csv`.*

## Proven vs suggestive

**Proven (mechanical facts from this run):**
- Which clients/symbols were disclosed, on which dates, and at what value/qty/price (partial coverage: archive cap).
- Realised close-to-close moves since each entry, with explicit `n`.
- Excess return vs NIFTY over each event's own window.

**Suggestive only (do not over-read):**
- Cross-sectional patterns by client type / value bucket / volume z-score — confounded by market beta, sector moves, and sample size.
- Any single-name result; events are not independent (same symbol can appear multiple times).
- Causality: the deal did not necessarily cause the move.

### Largest symbols excluded (unresolved by yfinance)

| Symbol | Max deal ₹ Cr | Why |
|---|---|---|
| GLASSWALL | 118.76 | insufficient history (11 usable rows < 30) |
| HEROMOTORS | 75.81 | insufficient history (6 usable rows < 30) |
| ELEVATE | 65.80 | insufficient history (1 usable rows < 30) |
| KANOHAR | 63.04 | insufficient history (11 usable rows < 30) |
| SSRETAIL | 57.77 | insufficient history (6 usable rows < 30) |
| NDRINVIT | 50.32 | yfinance: no data (delisted / unsupported symbol) |
| CAPINVIT | 49.99 | yfinance: no data (delisted / unsupported symbol) |
| ARCIL | 38.88 | insufficient history (10 usable rows < 30) |

## Limitations

- Archive API caps at ~70 rows/day → the deal universe is incomplete.
- Prices are `yfinance` close-based; a deal's `watp` may differ from the close used as entry.
- 26 symbol(s) unresolved / <30 usable rows (see `unresolved.csv`). yfinance tickers are **not** substituted: if `<NSE_SYMBOL>.NS` is wrong or thinly traded, the event is dropped.
- Deal date is the *disclosure* date, which can trail the actual trade.
- No transaction-cost, liquidity, or borrow assumptions are modelled.

## Re-run

```bash
cd /home/mysyntax/Documents/Alphashri/stock-screener-ui
source .venv/bin/activate
python india_board/scripts/bulk_deal_eda.py --days 10 --min-cr 20 --out reports/bulk_deals_eda
```

*Files: `EDA.md`, `eda_report.html`, `events.csv`, `aggregates.csv`, `unresolved.csv`, and 4 chart PNG(s).*

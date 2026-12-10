# Intraday correlation EDA

Answers: which stocks move most closely with their index on a **5-minute** basis —
Nasdaq Composite (^IXIC), Nifty 50 (^NSEI), Sensex (^BSESN) and Bank Nifty (^NSEBANK).

`index.html` is self-contained (base64 charts, no network needed) and registered in
`reports/index.html` as "Intraday correlation EDA".

## Primary results

| Index | #1 | #2 | #3 |
|---|---|---|---|
| ^IXIC | NVDA 0.757 | TSM 0.754 | AVGO 0.735 |
| ^NSEI | JIOFIN.NS 0.657 | HDFCBANK.NS 0.622 | ICICIBANK.NS 0.607 |
| ^BSESN | HDFCBANK.NS 0.579 | ICICIBANK.NS 0.577 | LT.NS 0.529 |
| ^NSEBANK | HDFCBANK.NS 0.658 | ICICIBANK.NS 0.653 | SBIN.NS 0.648 |

## Method

- yfinance 5-minute bars, roughly 60 sessions to 23 Nov 2026 (~4,300–4,600 aligned returns per name).
- Returns computed **within each trading day only**; the first bar of every session is dropped,
  so no overnight gap enters the sample. Exact timestamp joins, native exchange timezone.
- Pearson r on aligned 5m returns, plus |return| correlation, intraday beta, last-30-day r,
  per-session r median/stability, and a placebo correlation after shifting the index by 1–5 sessions.
- Hard gate: n >= 1500, top-3 full-window, top-10 in at least 2 of (full / 30d / session-median),
  placebo gap >= 0.2. Disclosed variant counts per lane.

## Durable loop state

- Ledger: `/tmp/opencode/nasdaq_corr_loop/LEDGER.md`
- State: `/tmp/opencode/nasdaq_corr_loop/STATE.md`
- Per-item JSONs in the same folder (`us_intraday.json`, `nifty_intraday.json`, `sensex_intraday.json`,
  `banknifty_intraday.json`, `verify_*.json`, `lead_lag.json`, `time_of_day.json`, `one_minute.json`)

Rebuild the report after any lane update:

```bash
.venv/bin/python scripts/market/build_corr_eda_report.py
.venv/bin/python scripts/market/reports_index.py
```

## Caveats

Correlation is co-movement, not prediction. Leaders are typically large index weights with the
same sector exposure. One 60-day regime; 1-minute data is only available in 8-day chunks from
yfinance; the US #1/#2 gap (NVDA vs TSM, 0.003) is fragile at 15-minute granularity. The original
Sensex lane was DISPUTED (it computed pct_change after joining price levels, stretching bars across
missing timestamps); the corrected within-session values above were reproduced by two independent
recomputations. RELIANCE's correct 0.512 ranks #5, not #3.

# Nasdaq 1h / 4h candle EDA

Offline, self-contained EDA of Nasdaq-100 hourly and 4-hourly candles built from the
cached Dukascopy 1-minute series. `index.html` embeds all charts as base64 PNGs and
works without a network connection.

Every section and example is shown twice: a short **plain-English** explanation first,
with the technical detail available behind a "Show the technical detail" toggle. The
example charts follow the SNDK gallery style — 1-minute candlesticks, a tick-volume
subplot, shaded example/next-bar regions and H/L/O/C level lines.

## Files

| File | Purpose |
|---|---|
| `index.html` | The report (overview, 1h + 4h sections, 10 charted examples, validation, caveats) |
| `analysis_1h.json` | Research output for the 1-hour bars (5 sections + key findings) |
| `analysis_4h.json` | Research output for the 4-hour bars (5 sections + key findings) |
| `examples.json` | 10 curated examples with subsampled 1-minute series and H/L/O/C markers |
| `validation.md` | Adversarial data audit and the verdict |
| `plain_1h.json` / `plain_4h.json` / `plain_notes.json` | Plain-English rewrites of the findings, example notes, validation summary and glossary |
| `data/manifest.json` | Window, session definition, source and bar counts |
| `data/minute_1m.parquet` | Windowed 1-minute source bars (UTC) |
| `data/bars_1h.parquet` / `data/bars_4h.parquet` | Canonical resampled bars with high/low timing and next-bar fields |

## Data window

- Source: `experiments/data/duka_cache/usatechidxusd_1m.parquet`
- Instrument: `usatechidxusd` — Nasdaq-100 **cash index CFD**, used as an NQ futures proxy
- Window: 2026-03-02 04:00 UTC → 2026-09-15 03:59 UTC (155 sessions)
- Bars: 2,839 × 1h and 663 × 4h; 172,005 × 1m source bars
- Session: 04:00 UTC → 03:59 UTC next day; 4h bars align to 00/04/08/12/16/20 UTC
- **Feed gap**: the Dukascopy series has almost no 20:00–21:59 UTC data, so the 20:00 4h bar and most 20:00/21:00 1h bars are absent. `has_next = 0` marks bars whose following bar is not contiguous/in-session; those rows are excluded from next-bar statistics.

## Rebuild

```bash
.venv/bin/python scripts/market/prepare_nasdaq_bar_data.py
# research lanes rewrite analysis_1h.json, analysis_4h.json, examples.json, validation.md
.venv/bin/python scripts/market/build_nasdaq_hourly_eda_report.py
.venv/bin/python scripts/market/reports_index.py
```

## Limitations

No true exchange volume (the `vol` field is derived from the CFD feed), a single
6.5-month regime, cash-index-vs-futures basis, and descriptive rather than predictive
statistics. See the validation section of the report for the full list.

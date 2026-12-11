# NIFTY 2026-11-17 — session reports

Expiry-day session (2026-11-17), built from the local recorders. Every page is a standalone
HTML file with no build step and no live calls. 01–04 load D3 v7 from CDN, 05 inlines D3
(offline), 06 loads Plotly for WebGL 3D, and 07 loads both for the assembled research page.

## Files

| File | Size | What it is |
|---|---|---|
| `01-flow.html` | 0.05 MB | Flow — premium flow by minute, the 11:55–12:05 surge and the 12:15 unwind |
| `02-positioning.html` | 0.10 MB | Positioning — OI build by strike, walls, max pain and the PCR path |
| `03-futures.html` | 0.09 MB | Futures — price, open interest and volume, long buildup vs unwind |
| `04-volatility.html` | 0.09 MB | Volatility — IV surface / term structure and the premium decay |
| `05-replay.html` | 0.86 MB | Session replay / strike ladder — heatmap, 25500 PE focus, small multiples, event annotations |
| `06-3d.html` | 0.09 MB | 3D positioning surface — rotatable time × strike × PE/CE volume/OI/IV terrain + futures 3D path (Plotly CDN) |
| `07-research.html` | 0.87 MB | Research — pin/gamma, participant flow, vol/decay, futures/cross-market, 17-leg anatomy, quant verdict with n_eff and CI caveats |
| `index.html` | 5 kB | Report index, links all seven pages with one-line descriptions |
| `data/futures_1m.json` | 41 kB | NIFTY futures 1-minute candles, 2026-11-17 (price, volume, OI) |
| `data/context.json` | 1 kB | Session facts + pointers to the raw recorder files |

`05-replay.html` embeds its data inline (about 0.9 MB including the
inlined D3 v7 runtime), so it opens offline.

## Data windows

| Source | File | Window | Rows |
|---|---|---|---|
| 10-second option chain | `experiments/data/nifty_chain10s/2026-11-17.jsonl` | 09:15:31 → 14:09:03 | 4,456 |
| 1-minute tape | `experiments/data/nifty_tape/2026-11-17.jsonl` | 09:15 → 14:07:49 | 290 |
| 1-minute futures | `reports/nifty_2026-11-17/data/futures_1m.json` | 09:15 → 15:39:00 | 385 candles |

Chain rows are `[strike, ce_ltp, ce_oi, ce_vol, pe_ltp, pe_oi, pe_vol]` (the slim projection written by
`api/reports_api/chain10s.py`), limited to strikes within ±750 points of spot at capture time.

## Limitations — read before quoting a number

- **Nothing after 14:09:03 exists in this report.** The chain10s recorder stopped at
  14:09:03 and the tape at 14:07:49; the futures file runs to 15:39 but every
  series here is clipped at 14:09:03. No value is extrapolated or fabricated.
- **Volume and OI are the exchange feed's cumulative quantity in units, not contracts.** Volume in the
  heatmap and small multiples is the increment between consecutive 10-second snapshots, summed per
  minute; a feed reset would show as a dropped (clamped) increment rather than a negative one.
- **Premium is a traded-notional proxy** (Δqty × LTP, ₹ Cr). It is not margin, not P&L, and not
  comparable to a cash-market turnover number.
- **The heatmap is bucketed to 1 minute.** A 100-point squeeze that starts and ends inside one minute
  is visible in the 25500 PE panel (10-second series) but shows as a single bright column in the
  heatmap.
- **One minute is missing from the recorder** (10:51) and a few minutes hold only two snapshots
  (10:56, 11:14, 11:52). OI and premium carry the previous value forward; volume for the gap minute is
  merged into the next observed minute.
- **Strike coverage moves with spot.** Rows appear only once a strike enters the ±750-point window, so
  a strike's row can start or end mid-session; that is a capture artefact, not a data change.
- **Events are described, not predicted.** The 11:10 / 11:55 / 12:00 / 12:15 annotations are readings
  of the futures tape and the chain; they are not a signal, a target or advice.
- **The 25500 focus is one strike.** It was the highest-OI call strike for most of the session and the
  put strike that carried the afternoon build; a different strike would tell a different (equally
  true) story.

## Rebuild

```bash
.venv/bin/python scripts/market/nifty_report_flow.py --date 2026-11-17
.venv/bin/python scripts/market/nifty_report_positioning.py
.venv/bin/python scripts/market/nifty_report_futures.py
.venv/bin/python scripts/market/nifty_report_volatility.py --date 2026-11-17
.venv/bin/python scripts/market/nifty_report_replay.py --date 2026-11-17 --write-index --write-readme
.venv/bin/python scripts/market/nifty_report_3d.py
.venv/bin/python scripts/market/nifty_research_build.py
```

Generated 2026-11-17 16:57.

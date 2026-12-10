# NIFTY 2026-10-27 — session reports

Expiry-day session (2026-10-27), built from the local recorders. One standalone research page plus its
four section fragments and a report index. No build step, no live calls.

This is the session in the archive with a **real closing print**: 22,749.75 at 15:29 (flagged `cas`),
**0.25 pts** from the last max pain of 22,750. It is also the session with **no futures and no SENSEX
archive**, so nothing on this page estimates basis, futures OI or cross-market divergence.

## Files

| File | Size | What it is |
|---|---|---|
| `07-research.html` | 0.81 MB | Research — pin/gamma, participant flow, vol/decay, 24-leg anatomy, quant verdict with n_eff and CI caveats (D3 + Plotly once) |
| `index.html` | 8 kB | Report index: the one card, coverage limits, fragment links, rebuild commands |
| `research/pin_gamma.html` | 0.12 MB | Max pain, walls and net GEX across 308 minutes |
| `research/participant_flow.html` | 0.22 MB | Strike × time flow classification on a 5-minute grid |
| `research/vol_decay.html` | 0.21 MB | IV smile, straddle bleed, per-contract spot/theta/IV attribution |
| `research/intraday_anatomy.html` | 0.20 MB | All 24 legs with six drivers each and a falsifier |
| `research/quant_review.{md,json}` | 0.10 MB | Statistical review: effective sample, tests, pin counts, flows, rubric |
| `research/quant_lab.{md,json}` | 0.05 MB | Hypothesis generation: distributions, surface factors, regime, microstructure |

Each fragment is self-contained and is inserted **byte-for-byte** into `07-research.html` by the
assembler — the page never rewrites section content.

## Data windows

| Source | File | Window | Rows |
|---|---|---|---|
| 1-minute tape | `experiments/data/nifty_tape/2026-10-27.jsonl` | 10:04:15 → 15:29:36 | 308 |
| 10-second option chain | `experiments/data/nifty_chain10s/2026-10-27.jsonl` | 10:04:12 → 15:29:59 | 4,400 |
| Snapshots | `experiments/data/nifty_snapshots/2026-10-27.jsonl` | 10:04:15 → 15:29:36 | 308 |
| 1-minute futures | `reports/nifty_2026-10-27/data/futures_1m.json` | — | **absent** |

Chain rows are `[strike, ce_ltp, ce_oi, ce_vol, pe_ltp, pe_oi, pe_vol]`.

## What the page concludes

- **Pin:** the close printed 0.25 pts from max pain (22,749.75 vs 22,750). Excluding the one session that
  stops before 15:25, **2 of 4** genuine closes sit within 25 pts (Wilson 15.0%–85.0%). Counts, not
  probabilities.
- **Flow:** all three flow families clear the Bonferroni threshold but every one sits at a **negative
  lag** (−1, −1, −4) — a reporting lag, not a forecast.
- **Triggers:** 0 of 12 trigger × horizon cells clear α=0.05; the smallest shift p is 0.179.
- **IV surface:** PC1 45.1% / PC2 34.1%, PC1 linear in moneyness — two factors, a rotation rather than a
  level shift.
- **Regime:** CUSUM peaks at 14:15 with permutation p=0.238; no break detected (and the block null has
  little power at n=307).
- **OI persistence:** median ΔOI/Δvolume −0.059 — the afternoon retires OI faster than volume
  accumulates.

## Limitations — read before quoting a number

- **No futures archive.** `data/futures_1m.json` is absent. Basis, futures OI and cross-instrument
  lead–lag are *not measurable*; they are not proxied from another date.
- **No SENSEX archive.** No SENSEX tape or chain was recorded, so no cross-market lane exists.
- **The recording starts at 10:04:15**, 49 minutes after the 09:15 open: 18 chain calls failed with
  HTTP 401 between 09:46:14 and 10:03:14. The opening range and first-hour OI book are outside the data.
- **19.3-minute blackout at 12:18–12:37** in both tape and chain. Forward returns spanning it are
  dropped, not interpolated; charts break the line.
- **Stale spot before the close.** The tape repeats 22,760.75 from 15:15 through 15:27, then prints
  22,749.75 at 15:28–15:29. Do not read the last quarter-hour as a live path.
- **The chain's cumulative volume is not a clean counter.** 23.3% of consecutive per-strike reads
  decrease (30,706 of 132,004 cells); minute flow is built from the tape after differencing each strike.
- **Volume and OI are the feed's cumulative quantity in units, not contracts**, and premium is a
  traded-notional proxy (Δqty × LTP, ₹ Cr) — not margin, not P&L.
- **Participant identity and aggressor side are not observable.** “Who bought” is never claimed.
- **One session.** No out-of-sample period, no costs, no execution model. Every forward-looking claim is
  a hypothesis, not investment advice.

## Rebuild

```bash
.venv/bin/python scripts/market/nifty_research_pin_gamma.py --session 2026-10-27
.venv/bin/python scripts/market/nifty_research_participant_flow.py --session 2026-10-27
.venv/bin/python scripts/market/nifty_research_vol_decay.py --session 2026-10-27
.venv/bin/python scripts/market/nifty_research_intraday_anatomy.py --session 2026-10-27
.venv/bin/python scripts/market/nifty_research_quant_review.py --session 2026-10-27
.venv/bin/python scripts/market/nifty_research_build.py --session 2026-10-27
```

`nifty_research_build.py` defaults to `2026-11-17`; pass `--session 2026-10-27` (or `--out`) to build this
page. `--check` verifies the on-disk page is current apart from the assembly timestamp.

Generated 2026-11-18.

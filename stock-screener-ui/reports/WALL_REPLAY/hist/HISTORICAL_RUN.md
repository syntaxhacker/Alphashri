# Wall book on the LENOVO USB archive — 162 sessions (2025-04 → 2026-03)

**Verdict: the wall book does not hold up out-of-sample, and the +₹16,327 /
PF 10.38 in-sample figure is an artifact of a bug in the backtest engine.**

The USB archive is real, clean enough to run, and large enough to matter. It
says the opposite of the 13-day live tape.

---

## 1. What was found

| item | detail |
|---|---|
| USB | `/media/mysyntax/LENOVO_USB_1/Archives/` (1.9 T, mounted) |
| archive A | `nifty-20260627T130953Z-3-001/nifty/` — 78 expiry folders, 4.1 G |
| archive B | `nifty-20260627T130953Z-3-002/nifty/` — 44 expiry folders, 2.6 G (more contracts on the early dates) |
| format | `NIFTY_<STRIKE>_<CE\|PE>_<DD>_<MMM>_<YY>.csv`, 1-min OHLC + volume + OI, whole contract life |
| expiries | 2024-10-03 → 2026-03-24 (weekly; Thursday → Tuesday from 2025-09) |
| sessions converted | **340** |
| sessions with a complete 50-pt chain near spot | **162** (2025-04-01 → 2026-03-24) |

There is **no spot file** in the archive. Spot is rebuilt from put-call parity
(`F = median(K + C − P)` over the 5 cheapest straddles, `S = F·e^{−rT}`).
Validated against the project's daily OHLC: expiry days are exact (0 pts), other
days carry **−21 … +47 pts** of level error (median ≈ +14).

The early folders (2024-10 → 2025-06) are a **sparse strike sample** (gaps of
100–400 pts near the money), so the wall ranking there is meaningless. Only the
2025-04+ folders are a 50-pt grid; the run is restricted to those.

Project copy: the repo has `experiments/data/nifty_spot_daily.csv` (daily only,
2024-10 → 2026-02) and `experiments/data/nifty_tape/` (13 live sessions, Oct
2026). The USB archive is **not** duplicated in the project.

## 2. Method

- `scripts/wall_replay/hist_convert.py` — CSV archive → tape rows
  (`spot`, `chain`, `walls`, `max_pain`), forward-filled prices/OI, cumulative
  volume, one row per minute.
- `scripts/wall_replay/hist_rewalls.py` — wall recompute.
- `scripts/wall_replay/hist_batch.py` — the shipped `batch.run()` + sweep.
- `scripts/wall_replay/hist_fixed.py` — corrected engine (see §4).
- Costs: `options_paper/costs.py` round trip, ₹65 lot.

## 3. Results

| run | sessions | n | win | net | PF | max DD | gross | costs |
|---|---|---|---|---|---|---|---|---|
| hist — shipped engine | 162 | 243 | 31% | **−14,401** | 0.86 | −26,989 | +8,583 | 22,984 |
| hist — corrected engine | 162 | 297 | 39% | **−55,492** | 0.75 | −59,654 | −22,075 | 33,416 |
| live tape — shipped | 13 | 14 | 43% | +16,327 | 10.38 | −1,144 | +17,746 | 1,418 |
| live tape — corrected | 13 | 20 | 45% | +3,562 | 1.21 | −5,308 | +5,893 | 2,331 |

**The shipped historical run is gross-positive (+₹8,583) but costs (₹22,984)
turn it negative.** Average gross is +₹35/trade; the round trip costs ₹95. The
raw edge is roughly one third of the friction.

Monthly (shipped): positive in Jul (+3.3k), Oct (+9.9k), Feb (+2.3k); negative
in the other eight months, including −11.4k in Mar 2026.

Sensitivity (shipped, net): break 1/2/3/5 = −14.4k / −20.8k / −11.4k / −17.8k;
OI 100k/300k/500k = −14.4k / **+4.4k** / +1.3k; stop 15/20/25% all negative;
give 10/20/30% all negative; hold 0/10/20 = −19.9k / −13.5k / −14.4k; strike
wall instead of ITM = −8.5k. **No robust config clears costs.**

## 4. The bug that produced +₹16,327

`batch.run()` has two assumptions that only happen to hold on the live tape:

1. **Walls are not side-filtered.** The live recorder ranks the top-3 OI inside
   ±300 pts with no side filter, so `puts[0]` can sit **above** spot. The
   opposite-break exit tests `spot < w` — true by construction when the put wall
   is above spot — and fires on the next bar. On the live tape this scratched
   **7 of 14 trades at ≈ entry (−₹74 total)**; the 6 real winners made +₹16.5k.
   **That is where PF 10.38 comes from: a spurious scratch exit, not an edge.**
2. **The break compares spot to the current bar's wall.** With side-filtered
   walls the crossed strike drops out of the list at the crossing bar, so the
   break can never fire. The shipped code only fires when the top-OI strike
   happens to be exactly at spot — an accidental, much tighter filter.

`hist_fixed.py` fixes both (side-filtered walls, previous-bar wall for the
break, fresh opposite cross for the exit). On the live tape it produces
**+₹3,562 / PF 1.21**, and on the 162 historical sessions **−₹55,492 / PF 0.75**.

The live book's winners are real (10-26 +8,056, 10-22 fade +5,188, 10-30
+1,531/+867), but they are 6 trades. The 7 scratches were the bug.

## 5. What this means

- The **+₹16,327 / PF 10.38** headline must be withdrawn. It is not a
  cost-adjusted edge; it is a stop-at-entry artifact on half the book.
- The honest live-tape number is **+₹3,562 over 13 sessions (PF 1.21)** — a
  modest, unproven edge.
- The historical out-of-sample is **negative under both engines**. Even the
  gross edge is below the cost line.
- The fade side is the only component that was positive in the shipped
  historical run (+₹7,570 over 42 trades) — consistent with the "the opposite
  of the loss is the trade" observation — but it is also the component most
  affected by the wall-side bug, so it is not yet a validated book.
- **Do not size up.** The 30-forward-trade PF ≥ 1.3 gate now starts from a much
  lower base. Monday should be paper-only, 1 lot, with the corrected exit
  logic — or skipped.

## 6. Caveats on the historical test

- Spot is parity-derived (±20–45 pts), not the index. A ±25 pt shift moves the
  shipped result from −14.4k to −44.7k — the signal is sensitive to the level,
  so the historical P&L is noisy.
- Only the **front expiry** chain is used (weekly), and only the 50-pt-grid
  period. Expiry-week dynamics differ from mid-week.
- 1-min bars, last-traded option prices (stale on illiquid strikes), no IV.
- Early folders are a sparse strike sample; excluded.
- The 13-day live tape is the only exact-spot sample, and it is small.

## 7. Reproduce

```bash
.venv/bin/python scripts/wall_replay/hist_convert.py --workers 2
.venv/bin/python scripts/wall_replay/hist_rewalls.py
.venv/bin/python scripts/wall_replay/hist_batch.py          # shipped + sweep
.venv/bin/python scripts/wall_replay/hist_fixed.py          # corrected
```

Data: `experiments/data/nifty_hist/<date>.jsonl` (340 sessions).
Trades: `reports/WALL_REPLAY/hist/hist_shipped_trades.json`,
`hist_corrected_trades.json`, sweep in `hist_sweep.json`.
